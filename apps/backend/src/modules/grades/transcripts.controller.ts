import { BadRequestException, Body, Controller, Delete, Get, NotFoundException, Param, Post, Query, Res, StreamableFile } from '@nestjs/common';
import { IsIn, IsOptional, IsString, Length, MaxLength } from 'class-validator';
import { Response } from 'express';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { GPA_CONVERSION_RULES_FILENAME, ReplacementMode, Role } from '@zc/shared';
import { PrismaService } from '../../prisma/prisma.module';
import { ClientIp, CurrentUser, JwtUser, Roles } from '../../common/decorators';
import { assertStudentScope } from '../../common/utils/scope';
import { AcademicTranscriptService } from './academic-transcript.service';
import { GradeReplacementService } from './grade-replacement.service';

const CONVERSION_RULES_FILE = path.resolve(__dirname, '..', '..', '..', 'assets', 'dlufl-gpa-conversion-rules.docx');

class SubmitReplacementDto {
  @IsString() @Length(1, 100) targetGradeId!: string;
  @IsString() @Length(1, 100) sourceGradeId!: string;
  @IsString() @Length(5, 1000) reason!: string;
  @IsString() @Length(1, 100) proofFileId!: string;
}

class ReviewReplacementDto {
  @IsIn(['APPROVE', 'REJECT']) action!: 'APPROVE' | 'REJECT';
  @IsOptional() @IsIn([ReplacementMode.UPDATE_TARGET_DELETE_SOURCE, ReplacementMode.DELETE_TARGET_KEEP_SOURCE]) mode?: ReplacementMode;
  @IsOptional() @IsString() @MaxLength(500) reviewNote?: string;
}

class ManualReplaceDto {
  @IsString() @Length(1, 100) targetGradeId!: string;
  @IsString() @Length(1, 100) sourceGradeId!: string;
  @IsOptional() @IsIn([ReplacementMode.UPDATE_TARGET_DELETE_SOURCE, ReplacementMode.DELETE_TARGET_KEEP_SOURCE]) mode?: ReplacementMode;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}

@Controller('grades')
export class TranscriptsController {
  constructor(
    private prisma: PrismaService,
    private transcripts: AcademicTranscriptService,
    private replacements: GradeReplacementService,
  ) {}

  // ---------- 学生端成绩单与实时 GPA/均分 ----------

  /** 下载大外官方 GPA 换算证明（需登录且限合法角色，禁止匿名公开下载） */
  @Get('transcript/conversion-rules')
  @Roles(Role.STUDENT, Role.CLASS_LEADER, Role.GRADE_ADMIN, Role.SUPER_ADMIN)
  downloadConversionRules(@Res({ passthrough: true }) res: Response) {
    if (!fs.existsSync(CONVERSION_RULES_FILE)) throw new NotFoundException('换算规则文件暂不可用');
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(GPA_CONVERSION_RULES_FILENAME)}`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    return new StreamableFile(fs.createReadStream(CONVERSION_RULES_FILE));
  }

  @Get('transcript/mine')
  @Roles(Role.STUDENT, Role.CLASS_LEADER)
  async myTranscript(@CurrentUser() user: JwtUser, @Query('termKey') termKey?: string) {
    const student = await this.prisma.student.findUnique({ where: { userId: user.id }, select: { id: true } });
    if (!student) throw new BadRequestException('非学生账号');
    return this.transcripts.getStudentTranscript(student.id, termKey);
  }

  // ---------- 管理端查看学生实时成绩单 ----------

  @Get('transcript/student/:studentId')
  @Roles(Role.GRADE_ADMIN, Role.SUPER_ADMIN, Role.CLASS_LEADER)
  async studentTranscript(@CurrentUser() user: JwtUser, @Param('studentId') studentId: string, @Query('termKey') termKey?: string) {
    const student = await this.prisma.student.findUnique({ where: { id: studentId }, select: { id: true, classId: true, grade: true } });
    if (!student) throw new BadRequestException('学生不存在');
    assertStudentScope({ ...user, canSecondReview: false }, student);
    return this.transcripts.getStudentTranscript(student.id, termKey);
  }

  // ---------- 分数替代申请 ----------

  @Post('replacements')
  @Roles(Role.STUDENT, Role.CLASS_LEADER)
  submitReplacement(@CurrentUser() user: JwtUser, @Body() dto: SubmitReplacementDto, @ClientIp() ip: string) {
    return this.replacements.submit(user, dto, ip);
  }

  @Get('replacements/mine')
  @Roles(Role.STUDENT, Role.CLASS_LEADER)
  myReplacements(@CurrentUser() user: JwtUser) {
    return this.replacements.mine(user);
  }

  @Post('replacements/:id/withdraw')
  @Roles(Role.STUDENT, Role.CLASS_LEADER)
  withdrawReplacement(@CurrentUser() user: JwtUser, @Param('id') id: string) {
    return this.replacements.withdraw(user, id);
  }

  @Get('replacements')
  @Roles(Role.GRADE_ADMIN, Role.SUPER_ADMIN)
  listReplacements(
    @CurrentUser() user: JwtUser,
    @Query('status') status?: string,
    @Query('keyword') keyword?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    return this.replacements.list(user, {
      status,
      keyword,
      page: page ? Number(page) : undefined,
      pageSize: pageSize ? Number(pageSize) : undefined,
    });
  }

  @Post('replacements/:id/review')
  @Roles(Role.GRADE_ADMIN, Role.SUPER_ADMIN)
  reviewReplacement(@CurrentUser() user: JwtUser, @Param('id') id: string, @Body() dto: ReviewReplacementDto, @ClientIp() ip: string) {
    return this.replacements.review(user, id, dto, ip);
  }

  // ---------- 管理端成绩单管理（分页检索 / 删除 / 手动替换 / 恢复备份） ----------

  @Get('manage/list')
  @Roles(Role.GRADE_ADMIN, Role.SUPER_ADMIN)
  manageList(
    @CurrentUser() user: JwtUser,
    @Query('studentKeyword') studentKeyword?: string,
    @Query('classId') classId?: string,
    @Query('termKey') termKey?: string,
    @Query('courseCode') courseCode?: string,
    @Query('courseName') courseName?: string,
    @Query('examType') examType?: string,
    @Query('onlyRetake') onlyRetake?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    return this.transcripts.manageList(user, {
      studentKeyword,
      classId,
      termKey,
      courseCode,
      courseName,
      examType,
      onlyRetake,
      page: page ? Number(page) : undefined,
      pageSize: pageSize ? Number(pageSize) : undefined,
    });
  }

  @Delete('manage/:id')
  @Roles(Role.GRADE_ADMIN, Role.SUPER_ADMIN)
  deleteGrade(@CurrentUser() user: JwtUser, @Param('id') id: string, @Query('note') note: string | undefined, @ClientIp() ip: string) {
    return this.transcripts.deleteGrade(user, id, note, ip);
  }

  @Post('manage/replace')
  @Roles(Role.GRADE_ADMIN, Role.SUPER_ADMIN)
  replaceGrade(@CurrentUser() user: JwtUser, @Body() dto: ManualReplaceDto, @ClientIp() ip: string) {
    return this.transcripts.replaceGrade(user, dto, ip);
  }

  @Get('manage/logs')
  @Roles(Role.GRADE_ADMIN, Role.SUPER_ADMIN)
  editLogs(
    @CurrentUser() user: JwtUser,
    @Query('keyword') keyword?: string,
    @Query('action') action?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    return this.transcripts.editLogs(user, {
      keyword,
      action,
      page: page ? Number(page) : undefined,
      pageSize: pageSize ? Number(pageSize) : undefined,
    });
  }

  @Post('manage/restore/:logId')
  @Roles(Role.GRADE_ADMIN, Role.SUPER_ADMIN)
  restoreGrade(@CurrentUser() user: JwtUser, @Param('logId') logId: string, @ClientIp() ip: string) {
    return this.transcripts.restoreFromLog(user, logId, ip);
  }

  @Post('academic-summary/rebuild')
  @Roles(Role.SUPER_ADMIN)
  rebuildSummaries() {
    return this.transcripts.recomputeAll();
  }
}
