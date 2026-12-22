import 'reflect-metadata';
import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AppStatus, PackageStatus, Role } from '@zc/shared';
import { RolesGuard } from '../src/common/guards/roles.guard';
import { JwtAuthGuard } from '../src/common/guards/jwt-auth.guard';
import { studentScope } from '../src/common/utils/scope';
import { AuthService } from '../src/modules/auth/auth.service';
import { BatchesController } from '../src/modules/batches/batches.module';
import { StudentsController } from '../src/modules/students/students.controller';
import { RulesController } from '../src/modules/rules/rules.module';
import { ApplicationsController } from '../src/modules/applications/applications.module';
import { ReviewsController } from '../src/modules/reviews/reviews.module';
import { ExportsController } from '../src/modules/exports/exports.module';
import { ImportsController } from '../src/modules/imports/imports.controller';
import { FilesController } from '../src/modules/files/files.controller';
import { GradesController } from '../src/modules/grades/grades.controller';
import { TranscriptsController } from '../src/modules/grades/transcripts.controller';
import { CalcController } from '../src/modules/calc/calc.module';
import { PublishController } from '../src/modules/publish/publish.module';
import { StatsController } from '../src/modules/stats/stats.module';
import { UsersController } from '../src/modules/users/users.module';
import { NotifyController } from '../src/modules/notify/notify.module';
import { ScholarshipsController } from '../src/modules/scholarships/scholarships.module';

const guard = new RolesGuard(new Reflector());
const checkRole = (controller: any, method: string, user: any) =>
  guard.canActivate({
    getHandler: () => controller.prototype[method],
    getClass: () => controller,
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
  } as any);

const reviewer = { id: 'rev', name: 'Reviewer', role: Role.SECOND_REVIEWER, grade: 2025, canSecondReview: false } as any;
const leaderCoexist = { id: 'lc', name: 'LeaderRev', role: Role.CLASS_LEADER, classId: 'class-a', grade: 2025, canSecondReview: true } as any;
const studentCoexist = { id: 'sc', name: 'StuRev', role: Role.STUDENT, classId: 'class-a', grade: 2025, canSecondReview: true } as any;
const plainLeader = { id: 'pl', name: 'Leader', role: Role.CLASS_LEADER, classId: 'class-a', grade: 2025, canSecondReview: false } as any;
const plainStudent = { id: 'ps', name: 'Student', role: Role.STUDENT, classId: 'class-a', grade: 2025, canSecondReview: false } as any;

describe('复审审核员权限与班级负责人共存', () => {
  test.each([
    [BatchesController, 'list'],
    [StudentsController, 'list'],
    [StudentsController, 'patch'],
    [StudentsController, 'classes'],
    [StudentsController, 'bindLeader'],
    [RulesController, 'unifiedTemplate'],
    [RulesController, 'unifiedImport'],
    [ApplicationsController, 'list'],
    [ApplicationsController, 'detail'],
    [ApplicationsController, 'listPackages'],
    [ReviewsController, 'firstReview'],
    [ReviewsController, 'packageFirst'],
    [ReviewsController, 'secondReview'],
    [ReviewsController, 'stats'],
    [ExportsController, 'create'],
    [ExportsController, 'history'],
    [ImportsController, 'job'],
  ])('%s.%s 放行独立复审审核员及叠加复审审核权的班委/学生', (controller, method) => {
    expect(checkRole(controller, method, reviewer)).toBe(true);
    expect(checkRole(controller, method, leaderCoexist)).toBe(true);
    expect(checkRole(controller, method, studentCoexist)).toBe(true);
    expect(() => checkRole(controller, method, plainStudent)).toThrow(ForbiddenException);
  });

  test.each([
    [BatchesController, 'create'],
    [BatchesController, 'remove'],
    [BatchesController, 'activateRules'],
    [BatchesController, 'transition'],
    [BatchesController, 'getApplySwitch'],
    [BatchesController, 'setApplySwitch'],
    [RulesController, 'createItem'],
    [RulesController, 'updateItem'],
    [RulesController, 'addWhitelist'],
    [RulesController, 'removeWhitelist'],
    [ImportsController, 'template'],
    [ImportsController, 'preview'],
    [ImportsController, 'confirm'],
    [ImportsController, 'registration'],
    [ImportsController, 'listJobs'],
    [GradesController, 'issues'],
    [GradesController, 'resolve'],
    [TranscriptsController, 'manageList'],
    [CalcController, 'run'],
    [CalcController, 'versions'],
    [CalcController, 'results'],
    [PublishController, 'release'],
    [PublishController, 'objections'],
    [StatsController, 'overview'],
    [UsersController, 'list'],
    [UsersController, 'update'],
    [NotifyController, 'createAnnouncement'],
    [ScholarshipsController, 'evaluate'],
    [ScholarshipsController, 'setAward'],
    [ScholarshipsController, 'export'],
  ])('%s.%s 拒绝独立复审审核员及叠加复审审核权的班委/学生', (controller, method) => {
    expect(() => checkRole(controller, method, reviewer)).toThrow(ForbiddenException);
    expect(() => checkRole(controller, method, leaderCoexist)).toThrow(ForbiddenException);
    expect(() => checkRole(controller, method, studentCoexist)).toThrow(ForbiddenException);
  });

  test('班委共存账号保留个人学生接口，独立复审审核员被拒绝', () => {
    for (const [ctrl, method] of [
      [ApplicationsController, 'submit'],
      [ApplicationsController, 'mine'],
      [ApplicationsController, 'submitPackage'],
      [PublishController, 'myScore'],
      [FilesController, 'upload'],
    ] as const) {
      expect(checkRole(ctrl, method, leaderCoexist)).toBe(true);
      expect(checkRole(ctrl, method, studentCoexist)).toBe(true);
      expect(() => checkRole(ctrl, method, reviewer)).toThrow(ForbiddenException);
    }
  });

  test('数据范围：复审审核员与共存班委按管辖年级过滤，缺年级拒绝访问', () => {
    expect(studentScope(reviewer)).toEqual({ grade: 2025 });
    expect(studentScope(reviewer, 'class-b')).toEqual({ classId: 'class-b', grade: 2025 });
    expect(studentScope(leaderCoexist, 'class-b')).toEqual({ classId: 'class-b', grade: 2025 });
    expect(studentScope(studentCoexist)).toEqual({ grade: 2025 });
    expect(() => studentScope({ ...reviewer, grade: null })).toThrow(ForbiddenException);
    expect(() => studentScope({ ...leaderCoexist, grade: null })).toThrow(ForbiddenException);
    expect(() => studentScope(plainLeader, 'class-b')).toThrow(ForbiddenException);
    expect(studentScope(plainLeader)).toEqual({ classId: 'class-a' });
  });

  test('初审与材料包初审：共存班委可审本年级其他班，普通班委仍限本班', async () => {
    const appRow = { id: 'a1', title: 't', classId: 'class-b', student: { id: 's1', classId: 'class-b', userId: null, name: '乙' } };
    const pkgRow = { id: 'p1', student: { id: 's1', classId: 'class-b', userId: null } };
    const prisma: any = {
      application: { findMany: jest.fn().mockResolvedValue([appRow]), update: jest.fn() },
      materialPackage: { findMany: jest.fn().mockResolvedValue([pkgRow]), update: jest.fn() },
      reviewLog: { createMany: jest.fn() },
      $transaction: jest.fn().mockResolvedValue([]),
    };
    const ctrl = new ReviewsController(prisma, { log: jest.fn() } as any);

    const r1 = await ctrl.firstReview({ ids: ['a1'], action: 'PASS' }, leaderCoexist);
    expect(r1).toEqual({ processed: 1, status: AppStatus.FIRST_PASSED });
    expect(prisma.application.findMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: expect.objectContaining({ status: AppStatus.SUBMITTED, student: { grade: 2025 } }),
    }));

    const r2 = await ctrl.packageFirst({ ids: ['p1'], action: 'PASS' }, leaderCoexist);
    expect(r2).toEqual({ processed: 1, status: PackageStatus.FIRST_PASSED });

    await expect(ctrl.firstReview({ ids: ['a1'], action: 'PASS' }, plainLeader)).rejects.toThrow('非本班');
    await expect(ctrl.packageFirst({ ids: ['p1'], action: 'PASS' }, plainLeader)).rejects.toThrow('非本班');
  });

  test('导出历史对复审审核员按 operatorId 隔离', async () => {
    const prisma: any = { importJob: { findMany: jest.fn().mockResolvedValue([]) } };
    const ctrl = new ExportsController(prisma, {} as any, {} as any, {} as any);
    await ctrl.history('b1', reviewer);
    expect(prisma.importJob.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { kind: 'EXPORT', batchId: 'b1', operatorId: 'rev' },
    }));
  });

  test('非复审班委接口不被 canSecondReview 扩权至本年级其他班', async () => {
    const gradesPrisma: any = {
      student: { findFirst: jest.fn().mockResolvedValue(null) },
    };
    const gradesCtrl = new GradesController(gradesPrisma, {} as any, {} as any);
    await expect(gradesCtrl.studentGrades(leaderCoexist, 'other-stu', 'b1')).rejects.toThrow('无权查看');
    expect(gradesPrisma.student.findFirst).toHaveBeenCalledWith({
      where: { id: 'other-stu', classId: 'class-a' },
      select: { classId: true, grade: true },
    });

    const transcriptsPrisma: any = {
      student: { findUnique: jest.fn().mockResolvedValue({ id: 'other-stu', classId: 'class-b', grade: 2025 }) },
    };
    const transcriptsCtrl = new TranscriptsController(transcriptsPrisma, {} as any, {} as any);
    await expect(transcriptsCtrl.studentTranscript(leaderCoexist, 'other-stu')).rejects.toThrow(ForbiddenException);

    const calcPrisma: any = {
      calcResult: { findFirst: jest.fn().mockResolvedValue({ student: { classId: 'class-b', grade: 2025 } }) },
    };
    const calcCtrl = new CalcController({} as any, calcPrisma);
    await expect(calcCtrl.resultDetail('b1', '', 'other-stu', leaderCoexist)).rejects.toThrow(ForbiddenException);
  });

  test('文件访问控制放行复审审核员（限管辖年级）', async () => {
    const prisma: any = {
      student: { findFirst: jest.fn().mockResolvedValue(null) },
      applicationAttachment: { findFirst: jest.fn().mockResolvedValue({ id: 'att' }) },
      materialPackage: { findFirst: jest.fn().mockResolvedValue(null) },
      gradeReplacementRequest: { findFirst: jest.fn().mockResolvedValue(null) },
      fileObject: { findFirst: jest.fn().mockResolvedValue(null) },
    };
    const ctrl = new FilesController(prisma, {} as any, {} as any, {} as any);
    await expect((ctrl as any).assertAccess(leaderCoexist, 'other', 'f1')).resolves.toBeUndefined();
    expect(prisma.applicationAttachment.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { fileId: 'f1', application: { student: { grade: 2025 } } },
    }));
  });

  test('更换班委时保留原班委附加的复审审核权', async () => {
    const tx: any = {
      user: { updateMany: jest.fn().mockResolvedValue({ count: 1 }), update: jest.fn().mockResolvedValue({}) },
      clazz: { update: jest.fn().mockResolvedValue({}) },
    };
    const prisma: any = {
      clazz: { findFirst: jest.fn().mockResolvedValue({ id: 'class-a', grade: 2025, leaderId: 'old-leader' }) },
      student: { findFirst: jest.fn().mockResolvedValue({ userId: 'new-leader', classId: 'class-a', grade: 2025, user: { role: Role.STUDENT } }) },
      $transaction: jest.fn((fn: any) => fn(tx)),
    };
    const ctrl = new StudentsController(prisma, { log: jest.fn() } as any, {} as any);
    await ctrl.bindLeader('class-a', { studentNo: '20250002' }, reviewer, '127.0.0.1');
    expect(tx.user.updateMany).toHaveBeenCalledWith({
      where: { id: 'old-leader', role: Role.CLASS_LEADER },
      data: { role: Role.STUDENT },
    });
    expect(tx.user.updateMany.mock.calls[0][0].data).not.toHaveProperty('canSecondReview');
  });

  test('JwtAuthGuard：canSecondReview 变更后旧令牌失效，独立审核员不从学生记录继承年级', async () => {
    const baseUser = { id: 'u1', username: 'u1', name: 'U1', role: Role.CLASS_LEADER, canSecondReview: false, status: 'ACTIVE', grade: null, student: { id: 's1', classId: 'c1', grade: 2025 } };
    const prisma: any = {
      user: { findUnique: jest.fn().mockResolvedValue(baseUser) },
      refreshToken: { findFirst: jest.fn().mockResolvedValue({ id: 'rt' }) },
    };
    const jwt: any = { verifyAsync: jest.fn().mockResolvedValue({ id: 'u1', sid: 'sid', role: Role.CLASS_LEADER, canSecondReview: true, mustChangePwd: false }) };
    const authGuard = new JwtAuthGuard({ getAllAndOverride: () => false } as any, jwt, prisma);
    const req: any = { url: '/api/v1/reviews/second', path: '/api/v1/reviews/second', method: 'POST', headers: { authorization: 'Bearer t' } };
    const ctx: any = { getHandler: () => null, getClass: () => null, switchToHttp: () => ({ getRequest: () => req }) };
    await expect(authGuard.canActivate(ctx)).rejects.toBeInstanceOf(UnauthorizedException);

    // 独立 SECOND_REVIEWER 不从学生记录继承年级
    const standalone = { ...baseUser, role: Role.SECOND_REVIEWER, canSecondReview: false, grade: null };
    prisma.user.findUnique.mockResolvedValueOnce(standalone);
    jwt.verifyAsync.mockResolvedValueOnce({ id: 'u1', sid: 'sid', role: Role.SECOND_REVIEWER, canSecondReview: false, mustChangePwd: false });
    await authGuard.canActivate(ctx);
    expect(req.user.grade).toBeNull();
    const auth = new AuthService({} as any, {} as any, {} as any, {} as any, {} as any);
    expect(auth.toJwtUser(standalone).grade).toBeNull();

    // 班委叠加 canSecondReview 时默认继承学生所在年级
    const coexist = { ...baseUser, role: Role.CLASS_LEADER, canSecondReview: true, grade: null };
    prisma.user.findUnique.mockResolvedValueOnce(coexist);
    jwt.verifyAsync.mockResolvedValueOnce({ id: 'u1', sid: 'sid', role: Role.CLASS_LEADER, canSecondReview: true, mustChangePwd: false });
    await authGuard.canActivate(ctx);
    expect(req.user.grade).toBe(2025);
    expect(auth.toJwtUser(coexist).grade).toBe(2025);
  });

  test('UsersController：切换 canSecondReview 撤销会话，按 SECOND_REVIEWER 筛选同时包含共存账号', async () => {
    const tx = { user: { update: jest.fn() }, refreshToken: { updateMany: jest.fn() } };
    const prisma: any = {
      user: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
      $transaction: jest.fn((arg: any) => (typeof arg === 'function' ? arg(tx) : Promise.all(arg))),
    };
    const ctrl = new UsersController(prisma, { log: jest.fn() } as any);
    await ctrl.update('u1', { canSecondReview: true }, 'root', '127.0.0.1');
    expect(tx.user.update).toHaveBeenCalledWith({ where: { id: 'u1' }, data: { canSecondReview: true } });
    expect(tx.refreshToken.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { userId: 'u1', revokedAt: null } }));

    await ctrl.list(Role.SECOND_REVIEWER, '张', 1, 20);
    expect(prisma.user.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        AND: [
          { OR: [{ role: Role.SECOND_REVIEWER }, { canSecondReview: true }] },
          { OR: [{ username: { contains: '张' } }, { name: { contains: '张' } }] },
        ],
      },
    }));
  });
});
