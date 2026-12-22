import 'reflect-metadata';
import { ForbiddenException } from '@nestjs/common';
import { GradeRecordStatus, ReplacementMode, ReplacementStatus, Role } from '@zc/shared';
import { ROLES_KEY, IS_PUBLIC_KEY } from '../src/common/decorators';
import { AcademicTranscriptService, executeReplacementInTx } from '../src/modules/grades/academic-transcript.service';
import { GradeReplacementService } from '../src/modules/grades/grade-replacement.service';
import { TranscriptsController } from '../src/modules/grades/transcripts.controller';

const admin2025 = { id: 'adm1', name: '辅导员', role: Role.GRADE_ADMIN, grade: 2025 } as any;
const studentUser = { id: 'u1', name: '张三', role: Role.STUDENT } as any;

describe('成绩单编辑与分数替代（权限与原子性）', () => {
  test('学生提交替代申请：拒绝引用他人上传的证明文件或同课程自替换', async () => {
    const prisma = {
      student: { findUnique: jest.fn().mockResolvedValue({ id: 's1' }) },
      courseGrade: { findFirst: jest.fn().mockResolvedValue({ id: 'g1', studentId: 's1', status: GradeRecordStatus.ACTIVE }) },
      fileObject: { findFirst: jest.fn().mockResolvedValue(null) },
    };
    const svc = new GradeReplacementService(prisma as any, { log: jest.fn() } as any, {} as any);
    await expect(
      svc.submit(studentUser, { targetGradeId: 'g1', sourceGradeId: 'g1', reason: '重修分数替代申请', proofFileId: 'f1' }),
    ).rejects.toThrow(/不能为同一条记录/);

    await expect(
      svc.submit(studentUser, { targetGradeId: 'g1', sourceGradeId: 'g2', reason: '重修分数替代申请', proofFileId: 'f-other' }),
    ).rejects.toThrow(/无权引用/);
    expect(prisma.fileObject.findFirst).toHaveBeenCalledWith({
      where: { id: 'f-other', uploaderId: 'u1', kind: 'FILE', ext: { in: ['pdf', 'jpg', 'jpeg', 'png', 'webp'] } },
    });
  });

  test('学生提交替代申请：拒绝选择已被补考划死的历史行', async () => {
    const prisma = {
      student: { findUnique: jest.fn().mockResolvedValue({ id: 's1' }) },
      courseGrade: {
        findFirst: jest.fn().mockResolvedValue({ id: 'g-old', studentId: 's1', status: GradeRecordStatus.ACTIVE }),
        findMany: jest.fn().mockResolvedValue([
          { id: 'g-old', termKey: '2025-2026-1', courseCode: 'JA101', courseName: '日语', courseNature: '必修', courseAttr: '必修', credit: 4, scoreText: '45', scoreValue: 45, scoreFlag: '', examType: '期末考试', makeupTerm: null, rowNo: 1, createdAt: new Date(), replacedAt: null },
          { id: 'g-makeup', termKey: '2025-2026-1', courseCode: 'JA101', courseName: '日语', courseNature: '必修', courseAttr: '必修', credit: 4, scoreText: '65', scoreValue: 65, scoreFlag: '', examType: '补考', makeupTerm: '2025-2026-2', rowNo: 2, createdAt: new Date(), replacedAt: null },
          { id: 'g-retake', termKey: '2026-2027-1', courseCode: 'JA101R', courseName: '日语', courseNature: '必修', courseAttr: '必修', credit: 4, scoreText: '85', scoreValue: 85, scoreFlag: '', examType: '重修', makeupTerm: null, rowNo: 3, createdAt: new Date(), replacedAt: null },
        ]),
      },
      fileObject: { findFirst: jest.fn().mockResolvedValue({ id: 'f1', uploaderId: 'u1', kind: 'FILE', ext: 'pdf' }) },
    };
    const svc = new GradeReplacementService(prisma as any, { log: jest.fn() } as any, {} as any);
    await expect(
      svc.submit(studentUser, { targetGradeId: 'g-old', sourceGradeId: 'g-retake', reason: '申请替代原课程', proofFileId: 'f1' }),
    ).rejects.toThrow(/当前有效/);
  });

  test('年级管理员不能审核/删除/替换跨年级学生的成绩或替代申请', async () => {
    const prisma = {
      gradeReplacementRequest: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'r1',
          status: ReplacementStatus.PENDING,
          student: { id: 's-other', classId: 'c1', grade: 2024 },
          targetGrade: { id: 'g1', status: GradeRecordStatus.ACTIVE },
          sourceGrade: { id: 'g2', status: GradeRecordStatus.ACTIVE },
        }),
      },
      courseGrade: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'g1',
          status: GradeRecordStatus.ACTIVE,
          student: { id: 's-other', classId: 'c1', grade: 2024, studentNo: '24001' },
        }),
      },
    };
    const audit = { log: jest.fn() };
    const transcript = new AcademicTranscriptService(prisma as any, audit as any);
    const replacement = new GradeReplacementService(prisma as any, audit as any, transcript);

    await expect(replacement.review(admin2025, 'r1', { action: 'APPROVE' })).rejects.toBeInstanceOf(ForbiddenException);
    await expect(transcript.deleteGrade(admin2025, 'g1')).rejects.toBeInstanceOf(ForbiddenException);
    await expect(transcript.replaceGrade(admin2025, { targetGradeId: 'g1', sourceGradeId: 'g2' })).rejects.toBeInstanceOf(ForbiddenException);
  });

  test('替代事务：默认覆盖原科目并备份原分数，同时归档删除新条目并写编辑日志', async () => {
    const tx = {
      courseGrade: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      gradeIssue: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      gradeEditLog: { create: jest.fn().mockResolvedValue({ id: 'log1' }) },
    };
    const target = {
      id: 'g-old', batchId: 'b1', studentId: 's1', termKey: '2025-2026-1',
      courseCode: 'MA101', courseName: '高数', courseNature: '必修', courseAttr: '必修',
      credit: 4, scoreText: '45', scoreValue: 45, scoreFlag: '', examType: '期末考试',
      isPublicElective: false, status: 'ACTIVE', rowNo: 1,
      originalScoreText: null, originalScoreValue: null, originalScoreFlag: null,
    };
    const source = {
      id: 'g-new', batchId: 'b2', studentId: 's1', termKey: '2026-2027-1',
      courseCode: 'MA101R', courseName: '高数', courseNature: '必修', courseAttr: '必修',
      credit: 4, scoreText: '85', scoreValue: 85, scoreFlag: '', examType: '重修',
      isPublicElective: false, status: 'ACTIVE', rowNo: 2,
    };

    await executeReplacementInTx(tx, {
      target,
      source,
      mode: ReplacementMode.UPDATE_TARGET_DELETE_SOURCE,
      operatorId: 'adm1',
      operatorName: '辅导员',
      note: '教务处同意替代',
      requestId: 'req1',
    });

    expect(tx.courseGrade.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'g-old', status: GradeRecordStatus.ACTIVE },
      data: expect.objectContaining({
        originalScoreText: '45',
        originalScoreValue: 45,
        scoreText: '85',
        scoreValue: 85,
        replacedByCourseCode: 'MA101R',
        replacedByTermKey: '2026-2027-1',
      }),
    }));
    expect(tx.courseGrade.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'g-new', status: GradeRecordStatus.ACTIVE },
      data: expect.objectContaining({ status: GradeRecordStatus.REPLACED_SOURCE }),
    }));
    expect(tx.gradeEditLog.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        action: 'REPLACE',
        mode: ReplacementMode.UPDATE_TARGET_DELETE_SOURCE,
        targetGradeId: 'g-old',
        sourceGradeId: 'g-new',
        requestId: 'req1',
      }),
    }));
  });

  test('并发双审：当申请已被抢先处理（updateMany count=0）时拒绝重复执行替代', async () => {
    const tx = {
      gradeReplacementRequest: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
      courseGrade: { update: jest.fn() },
    };
    const prisma = {
      gradeReplacementRequest: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'r1',
          studentId: 's1',
          targetGradeId: 'g1',
          sourceGradeId: 'g2',
          status: ReplacementStatus.PENDING,
          student: { id: 's1', userId: 'u1', studentNo: '25001', name: '张三', classId: 'c1', grade: 2025 },
          targetGrade: { id: 'g1', studentId: 's1', status: GradeRecordStatus.ACTIVE, termKey: '2025-2026-1', courseCode: 'MA101', courseName: '高数' },
          sourceGrade: { id: 'g2', studentId: 's1', status: GradeRecordStatus.ACTIVE, termKey: '2026-2027-1', courseCode: 'MA101R', courseName: '高数' },
        }),
      },
      $transaction: jest.fn((fn) => fn(tx)),
    };
    const svc = new GradeReplacementService(prisma as any, { log: jest.fn() } as any, { recomputeForStudents: jest.fn() } as any);
    await expect(svc.review(admin2025, 'r1', { action: 'APPROVE' })).rejects.toThrow(/已变更/);
    expect(tx.courseGrade.update).not.toHaveBeenCalled();
  });

  test('恢复日志：拒绝重复恢复与乱序恢复覆盖更新操作', async () => {
    const tx = {
      gradeEditLog: {
        findFirst: jest.fn()
          .mockResolvedValueOnce({ id: 'already' })
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce({ id: 'newer' }),
      },
      courseGrade: { update: jest.fn() },
    };
    const prisma = {
      gradeEditLog: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'log1',
          studentId: 's1',
          action: 'DELETE',
          targetGradeId: 'g1',
          sourceGradeId: null,
          targetSnapshot: { termKey: '2025-2026-1' },
          sourceSnapshot: null,
          createdAt: new Date('2026-10-01'),
          student: { id: 's1', classId: 'c1', grade: 2025, studentNo: '25001' },
        }),
      },
      $transaction: jest.fn((fn) => fn(tx)),
    };
    const svc = new AcademicTranscriptService(prisma as any, { log: jest.fn() } as any);
    await expect(svc.restoreFromLog(admin2025, 'log1')).rejects.toThrow(/已恢复过/);
    await expect(svc.restoreFromLog(admin2025, 'log1')).rejects.toThrow(/逆序恢复/);
    expect(tx.courseGrade.update).not.toHaveBeenCalled();
  });

  test('换算证明下载接口必须登录且限定合法角色，响应头防嗅探与禁公共缓存', () => {
    const handler = TranscriptsController.prototype.downloadConversionRules;
    const isPublic = Reflect.getMetadata(IS_PUBLIC_KEY, handler);
    const roles = Reflect.getMetadata(ROLES_KEY, handler);
    expect(isPublic).toBeUndefined();
    expect(roles).toEqual([Role.STUDENT, Role.CLASS_LEADER, Role.GRADE_ADMIN, Role.SUPER_ADMIN]);

    const headers = new Map<string, string>();
    const res = { setHeader: jest.fn((k: string, v: string) => headers.set(k, v)) };
    const controller = new TranscriptsController({} as any, {} as any, {} as any);
    const file = controller.downloadConversionRules(res as any);
    expect(file).toBeDefined();
    expect(headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(headers.get('Cache-Control')).toBe('private, max-age=3600');
    expect(headers.get('Content-Type')).toBe('application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    expect(headers.get('Content-Disposition')).toContain('attachment;');
    file.getStream().destroy();
  });

  test('提交替代申请：拒绝同一目标课程重复存在待审核申请', async () => {
    const prisma = {
      student: { findUnique: jest.fn().mockResolvedValue({ id: 's1' }) },
      courseGrade: {
        findFirst: jest.fn()
          .mockResolvedValueOnce({ id: 'g1', studentId: 's1', status: GradeRecordStatus.ACTIVE })
          .mockResolvedValueOnce({ id: 'g2', studentId: 's1', status: GradeRecordStatus.ACTIVE }),
        findMany: jest.fn().mockResolvedValue([
          { id: 'g1', termKey: '2025-2026-1', courseCode: 'MA101', courseName: '高数', courseNature: '必修', courseAttr: '必修', credit: 4, scoreText: '45', scoreValue: 45, scoreFlag: '', examType: '期末考试', makeupTerm: null, rowNo: 1, createdAt: new Date(), replacedAt: null },
          { id: 'g2', termKey: '2026-2027-1', courseCode: 'MA101R', courseName: '高数', courseNature: '必修', courseAttr: '必修', credit: 4, scoreText: '85', scoreValue: 85, scoreFlag: '', examType: '重修', makeupTerm: null, rowNo: 2, createdAt: new Date(), replacedAt: null },
        ]),
      },
      fileObject: { findFirst: jest.fn().mockResolvedValue({ id: 'f1', uploaderId: 'u1', kind: 'FILE', ext: 'pdf' }) },
      gradeReplacementRequest: { findFirst: jest.fn().mockResolvedValue({ id: 'dup-req' }) },
    };
    const svc = new GradeReplacementService(prisma as any, { log: jest.fn() } as any, {} as any);
    await expect(
      svc.submit(studentUser, { targetGradeId: 'g1', sourceGradeId: 'g2', reason: '申请替代原课程', proofFileId: 'f1' }),
    ).rejects.toThrow(/待审核/);
  });
});
