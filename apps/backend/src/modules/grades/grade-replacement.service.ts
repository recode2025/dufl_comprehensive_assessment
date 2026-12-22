import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { GradeRecordStatus, ReplacementMode, ReplacementStatus } from '@zc/shared';
import { PrismaService } from '../../prisma/prisma.module';
import { AuditService } from '../audit/audit.service';
import { JwtUser } from '../../common/decorators';
import { assertStudentScope, studentScope } from '../../common/utils/scope';
import { buildTranscript } from '../calc/gpa';
import { AcademicTranscriptService, executeReplacementInTx, serializeGradeSnapshot } from './academic-transcript.service';

const ALLOWED_PROOF_EXTS = ['pdf', 'jpg', 'jpeg', 'png', 'webp'];

@Injectable()
export class GradeReplacementService {
  constructor(
    private prisma: PrismaService,
    private audit: AuditService,
    private transcript: AcademicTranscriptService,
  ) {}

  /** 学生提交分数替代申请（须附教务处证明材料） */
  async submit(
    user: JwtUser,
    dto: { targetGradeId: string; sourceGradeId: string; reason: string; proofFileId: string },
    ip?: string,
  ) {
    const student = await this.prisma.student.findUnique({ where: { userId: user.id } });
    if (!student) throw new BadRequestException('非学生账号');
    if (!dto.targetGradeId || !dto.sourceGradeId) throw new BadRequestException('请选择原课程与替代课程');
    if (dto.targetGradeId === dto.sourceGradeId) throw new BadRequestException('原课程与替代课程不能为同一条记录');
    const reason = String(dto.reason ?? '').trim();
    if (reason.length < 5) throw new BadRequestException('请说明替代原因（至少 5 个字）');
    if (!dto.proofFileId) throw new BadRequestException('请上传教务处相关证明材料');

    const [target, source, proofFile] = await Promise.all([
      this.prisma.courseGrade.findFirst({ where: { id: dto.targetGradeId, studentId: student.id, status: GradeRecordStatus.ACTIVE } }),
      this.prisma.courseGrade.findFirst({ where: { id: dto.sourceGradeId, studentId: student.id, status: GradeRecordStatus.ACTIVE } }),
      this.prisma.fileObject.findFirst({
        where: { id: dto.proofFileId, uploaderId: user.id, kind: 'FILE', ext: { in: ALLOWED_PROOF_EXTS } },
      }),
    ]);
    if (!target) throw new BadRequestException('原课程不存在或不可操作');
    if (!source) throw new BadRequestException('替代课程不存在或不可操作');
    if (!proofFile) throw new BadRequestException('证明材料不存在、格式不支持或无权引用（仅支持 PDF/图片）');

    // 防止直接通过 API 提交已经被补考划死的历史行
    const allActive = await this.prisma.courseGrade.findMany({
      where: { studentId: student.id, status: GradeRecordStatus.ACTIVE },
      select: {
        id: true, termKey: true, courseCode: true, courseName: true, courseNature: true, courseAttr: true,
        credit: true, scoreText: true, scoreValue: true, scoreFlag: true, examType: true, makeupTerm: true,
        rowNo: true, createdAt: true, replacedAt: true,
      },
    });
    const tr = buildTranscript(allActive.map((g) => ({
      ...g,
      credit: Number(g.credit),
      scoreValue: g.scoreValue === null ? null : Number(g.scoreValue),
    })));
    const targetTr = tr.rows.find((r) => r.id === target.id);
    const sourceTr = tr.rows.find((r) => r.id === source.id);
    if (!targetTr || targetTr.transcriptStatus !== 'ACTIVE' || !sourceTr || sourceTr.transcriptStatus !== 'ACTIVE') {
      throw new BadRequestException('请选择当前有效（未被补考划死）的课程记录');
    }

    const dup = await this.prisma.gradeReplacementRequest.findFirst({
      where: {
        studentId: student.id,
        status: ReplacementStatus.PENDING,
        OR: [
          { targetGradeId: target.id },
          { sourceGradeId: source.id },
        ],
      },
      select: { id: true },
    });
    if (dup) throw new ConflictException('所选课程已存在待审核的分数替代申请，请勿重复提交');

    const created = await this.prisma.gradeReplacementRequest.create({
      data: {
        studentId: student.id,
        targetGradeId: target.id,
        sourceGradeId: source.id,
        mode: ReplacementMode.UPDATE_TARGET_DELETE_SOURCE,
        reason: reason.slice(0, 1000),
        status: ReplacementStatus.PENDING,
        proofFileId: proofFile.id,
        targetSnapshot: serializeGradeSnapshot(target),
        sourceSnapshot: serializeGradeSnapshot(source),
      },
      include: { proofFile: { select: { id: true, uuid: true, originalName: true, ext: true, size: true } } },
    });

    await this.audit.log({
      operatorId: user.id,
      operatorName: user.name,
      action: 'GRADE_REPLACE_SUBMIT',
      resourceType: 'gradeReplacementRequest',
      resourceId: created.id,
      detail: { targetCode: target.courseCode, sourceCode: source.courseCode },
      ip,
    });
    return created;
  }

  /** 学生查看本人替代申请 */
  async mine(user: JwtUser) {
    const student = await this.prisma.student.findUnique({ where: { userId: user.id }, select: { id: true } });
    if (!student) return [];
    return this.prisma.gradeReplacementRequest.findMany({
      where: { studentId: student.id },
      include: { proofFile: { select: { id: true, uuid: true, originalName: true, ext: true, size: true } } },
      orderBy: { createdAt: 'desc' },
    });
  }

  /** 学生撤回待审核申请 */
  async withdraw(user: JwtUser, id: string) {
    const student = await this.prisma.student.findUnique({ where: { userId: user.id }, select: { id: true } });
    if (!student) throw new BadRequestException('非学生账号');
    const updated = await this.prisma.gradeReplacementRequest.updateMany({
      where: { id, studentId: student.id, status: ReplacementStatus.PENDING },
      data: { status: ReplacementStatus.WITHDRAWN },
    });
    if (!updated.count) throw new BadRequestException('申请不存在或已进入审核结果，无法撤回');
    return { success: true };
  }

  /** 管理端：分页查看分数替代申请（按年级范围收敛） */
  async list(user: JwtUser, q: { status?: string; keyword?: string; page?: number; pageSize?: number }) {
    const scope = studentScope(user);
    const studentWhere: any = { ...scope };
    if (q.keyword?.trim()) {
      const kw = q.keyword.trim();
      studentWhere.OR = [{ studentNo: { contains: kw } }, { name: { contains: kw } }];
    }
    const where: any = {};
    if (Object.keys(studentWhere).length) where.student = studentWhere;
    if (q.status?.trim()) where.status = q.status.trim();

    const page = Math.min(10000, Math.max(1, Number(q.page) || 1));
    const pageSize = Math.min(100, Math.max(1, Number(q.pageSize) || 20));
    const [total, items, pendingCount] = await this.prisma.$transaction([
      this.prisma.gradeReplacementRequest.count({ where }),
      this.prisma.gradeReplacementRequest.findMany({
        where,
        include: {
          student: { select: { id: true, studentNo: true, name: true, className: true, major: true, grade: true } },
          proofFile: { select: { id: true, uuid: true, originalName: true, ext: true, size: true } },
        },
        orderBy: [{ status: 'asc' }, { createdAt: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.gradeReplacementRequest.count({
        where: { ...(Object.keys(scope).length ? { student: scope } : {}), status: ReplacementStatus.PENDING },
      }),
    ]);

    return { total, page, pageSize, pendingCount, items };
  }

  /** 管理端：审批分数替代申请（通过即事务执行替换 + 归档 + 刷新实时 GPA/均分/排名 + 通知学生） */
  async review(
    user: JwtUser,
    id: string,
    dto: { action: 'APPROVE' | 'REJECT'; mode?: ReplacementMode; reviewNote?: string },
    ip?: string,
  ) {
    if (dto.action !== 'APPROVE' && dto.action !== 'REJECT') {
      throw new BadRequestException('action 只能为 APPROVE 或 REJECT');
    }
    const req = await this.prisma.gradeReplacementRequest.findUnique({
      where: { id },
      include: {
        student: { select: { id: true, userId: true, studentNo: true, name: true, classId: true, grade: true } },
        targetGrade: true,
        sourceGrade: true,
      },
    });
    if (!req) throw new BadRequestException('替代申请不存在');
    assertStudentScope(user, req.student);
    if (req.status !== ReplacementStatus.PENDING) throw new BadRequestException('该申请已处理，请勿重复操作');

    const now = new Date();
    const reviewNote = dto.reviewNote?.trim().slice(0, 500) || null;
    const mode = dto.mode === ReplacementMode.DELETE_TARGET_KEEP_SOURCE
      ? ReplacementMode.DELETE_TARGET_KEEP_SOURCE
      : ReplacementMode.UPDATE_TARGET_DELETE_SOURCE;

    if (dto.action === 'REJECT') {
      const updated = await this.prisma.gradeReplacementRequest.updateMany({
        where: { id, status: ReplacementStatus.PENDING },
        data: {
          status: ReplacementStatus.REJECTED,
          reviewerId: user.id,
          reviewerName: (user.name ?? '').slice(0, 64),
          reviewedAt: now,
          reviewNote,
        },
      });
      if (!updated.count) throw new BadRequestException('申请状态已变更，请刷新重试');

      if (req.student.userId) {
        await this.prisma.notification.create({
          data: {
            userId: req.student.userId,
            title: '分数替代申请未通过',
            content: `你申请的「${req.targetGrade.courseName}」分数替代未通过审核。${reviewNote ? `原因：${reviewNote}` : ''}`,
            link: '/student/transcript',
          },
        });
      }
      await this.audit.log({
        operatorId: user.id,
        operatorName: user.name,
        action: 'GRADE_REPLACE_REJECT',
        resourceType: 'gradeReplacementRequest',
        resourceId: id,
        detail: { studentNo: req.student.studentNo, reviewNote },
        ip,
      });
      return { success: true, status: ReplacementStatus.REJECTED };
    }

    // 通过：原子锁定申请状态 + 校验两边条目仍为 ACTIVE 且归属同一学生 + 执行替代 + 备份
    if (req.targetGrade.status !== GradeRecordStatus.ACTIVE || req.sourceGrade.status !== GradeRecordStatus.ACTIVE) {
      throw new BadRequestException('原课程或替代课程已被删除/替代，请驳回此申请后核实成绩单');
    }
    if (req.targetGrade.studentId !== req.studentId || req.sourceGrade.studentId !== req.studentId || req.targetGradeId === req.sourceGradeId) {
      throw new BadRequestException('申请关联课程异常，请驳回后重新核实');
    }

    await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.gradeReplacementRequest.updateMany({
        where: { id, status: ReplacementStatus.PENDING },
        data: {
          status: ReplacementStatus.APPROVED,
          mode,
          reviewerId: user.id,
          reviewerName: (user.name ?? '').slice(0, 64),
          reviewedAt: now,
          reviewNote,
        },
      });
      if (!claimed.count) throw new BadRequestException('申请状态已变更，请刷新重试');

      // 事务内再次核验两行仍为 ACTIVE，防止与手动删除/替换并发冲突
      const [freshTarget, freshSource] = await Promise.all([
        tx.courseGrade.findFirst({ where: { id: req.targetGradeId, status: GradeRecordStatus.ACTIVE } }),
        tx.courseGrade.findFirst({ where: { id: req.sourceGradeId, status: GradeRecordStatus.ACTIVE } }),
      ]);
      if (!freshTarget || !freshSource) {
        throw new BadRequestException('原课程或替代课程状态已变更，请刷新后核实');
      }

      await executeReplacementInTx(tx, {
        target: freshTarget,
        source: freshSource,
        mode,
        operatorId: user.id,
        operatorName: user.name ?? '',
        note: reviewNote ?? req.reason,
        requestId: req.id,
      });
    });

    await this.transcript.recomputeForStudents([req.studentId], [req.targetGrade.termKey, req.sourceGrade.termKey]);

    if (req.student.userId) {
      await this.prisma.notification.create({
        data: {
          userId: req.student.userId,
          title: '分数替代申请已通过',
          content: `你申请的「${req.targetGrade.courseName}（${req.targetGrade.courseCode}）」分数替代已通过，实时 GPA、均分及排名已更新。`,
          link: '/student/transcript',
        },
      });
    }
    await this.audit.log({
      operatorId: user.id,
      operatorName: user.name,
      action: 'GRADE_REPLACE_APPROVE',
      resourceType: 'gradeReplacementRequest',
      resourceId: id,
      detail: {
        studentNo: req.student.studentNo,
        mode,
        targetCode: req.targetGrade.courseCode,
        sourceCode: req.sourceGrade.courseCode,
        reviewNote,
      },
      ip,
    });
    return { success: true, status: ReplacementStatus.APPROVED };
  }
}
