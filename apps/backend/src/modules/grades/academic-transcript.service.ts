import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { GradeRecordStatus, ReplacementMode, TRANSCRIPT_DISCLAIMER } from '@zc/shared';
import { PrismaService } from '../../prisma/prisma.module';
import { AuditService } from '../audit/audit.service';
import { JwtUser } from '../../common/decorators';
import { assertStudentScope, studentScope } from '../../common/utils/scope';
import {
  TranscriptGradeInput,
  TranscriptRow,
  buildTranscript,
  normalizeCourseName,
  rankAcademicSummaries,
} from '../calc/gpa';

const ALL_TERM = 'ALL';

const GRADE_SELECT = {
  id: true,
  batchId: true,
  studentId: true,
  termKey: true,
  courseCode: true,
  courseName: true,
  courseNature: true,
  courseAttr: true,
  credit: true,
  hours: true,
  scoreText: true,
  scoreValue: true,
  scoreFlag: true,
  examType: true,
  makeupTerm: true,
  isPublicElective: true,
  rowNo: true,
  status: true,
  createdAt: true,
  originalScoreText: true,
  originalScoreValue: true,
  originalScoreFlag: true,
  replacedByCourseCode: true,
  replacedByCourseName: true,
  replacedByTermKey: true,
  replacedNote: true,
  replacedAt: true,
} as const;

export function serializeGradeSnapshot(g: any) {
  return {
    id: g.id,
    batchId: g.batchId,
    studentId: g.studentId,
    termKey: g.termKey,
    courseCode: g.courseCode,
    courseName: g.courseName,
    courseNature: g.courseNature,
    courseAttr: g.courseAttr,
    credit: g.credit !== null && g.credit !== undefined ? Number(g.credit) : 0,
    hours: g.hours ?? null,
    scoreText: g.scoreText ?? '',
    scoreValue: g.scoreValue !== null && g.scoreValue !== undefined ? Number(g.scoreValue) : null,
    scoreFlag: g.scoreFlag ?? '',
    examType: g.examType ?? '期末考试',
    makeupTerm: g.makeupTerm ?? null,
    isPublicElective: Boolean(g.isPublicElective),
    status: g.status ?? GradeRecordStatus.ACTIVE,
    rowNo: g.rowNo ?? 0,
    originalScoreText: g.originalScoreText ?? null,
    originalScoreValue: g.originalScoreValue !== null && g.originalScoreValue !== undefined ? Number(g.originalScoreValue) : null,
    originalScoreFlag: g.originalScoreFlag ?? null,
    replacedByCourseCode: g.replacedByCourseCode ?? null,
    replacedByCourseName: g.replacedByCourseName ?? null,
    replacedByTermKey: g.replacedByTermKey ?? null,
    replacedNote: g.replacedNote ?? null,
    replacedAt: g.replacedAt instanceof Date ? g.replacedAt.toISOString() : g.replacedAt ?? null,
  };
}

function toInput(g: any): TranscriptGradeInput {
  return {
    id: g.id,
    termKey: g.termKey,
    courseCode: g.courseCode,
    courseName: g.courseName,
    courseNature: g.courseNature ?? '',
    courseAttr: g.courseAttr ?? '',
    credit: Number(g.credit ?? 0),
    hours: g.hours ?? null,
    scoreText: g.scoreText ?? '',
    scoreValue: g.scoreValue === null || g.scoreValue === undefined ? null : Number(g.scoreValue),
    scoreFlag: g.scoreFlag ?? '',
    examType: g.examType ?? '期末考试',
    makeupTerm: g.makeupTerm ?? null,
    isPublicElective: Boolean(g.isPublicElective),
    rowNo: g.rowNo ?? 0,
    createdAt: g.createdAt,
    originalScoreText: g.originalScoreText ?? null,
    originalScoreValue: g.originalScoreValue === null || g.originalScoreValue === undefined ? null : Number(g.originalScoreValue),
    originalScoreFlag: g.originalScoreFlag ?? null,
    replacedByCourseCode: g.replacedByCourseCode ?? null,
    replacedByCourseName: g.replacedByCourseName ?? null,
    replacedByTermKey: g.replacedByTermKey ?? null,
    replacedNote: g.replacedNote ?? null,
    replacedAt: g.replacedAt ?? null,
  };
}

/** 构造事务内执行的替代更新（供手动替换和申请通过共用） */
export async function executeReplacementInTx(
  tx: any,
  opts: {
    target: any;
    source: any;
    mode: ReplacementMode;
    operatorId: string;
    operatorName: string;
    note?: string | null;
    requestId?: string | null;
  },
) {
  const { target, source, mode, operatorId, operatorName, note, requestId } = opts;
  const now = new Date();
  const targetSnapshot = serializeGradeSnapshot(target);
  const sourceSnapshot = serializeGradeSnapshot(source);
  const cleanNote = (note ?? '').trim().slice(0, 255) || null;

  if (mode === ReplacementMode.DELETE_TARGET_KEEP_SOURCE) {
    const claimedTarget = await tx.courseGrade.updateMany({
      where: { id: target.id, status: GradeRecordStatus.ACTIVE },
      data: {
        status: GradeRecordStatus.DELETED,
        deletedAt: now,
        deletedBy: operatorId.slice(0, 64),
        replacedNote: (cleanNote ?? `已由 ${source.termKey} ${source.courseCode} ${source.courseName} 替代`).slice(0, 255),
      },
    });
    if (claimedTarget.count !== 1) throw new BadRequestException('原课程状态已变更，请刷新重试');
    const claimedSource = await tx.courseGrade.updateMany({
      where: { id: source.id, status: GradeRecordStatus.ACTIVE },
      data: {
        replacedByCourseCode: target.courseCode,
        replacedByCourseName: target.courseName,
        replacedByTermKey: target.termKey,
        replacedNote: (cleanNote ?? `替代原课程 ${target.termKey} / ${target.courseCode} ${target.courseName}（原成绩：${target.scoreFlag || target.scoreText || '-'}）`).slice(0, 255),
        replacedAt: now,
      },
    });
    if (claimedSource.count !== 1) throw new BadRequestException('替代课程状态已变更，请刷新重试');
    await tx.gradeIssue.updateMany({
      where: { courseGradeId: target.id, resolution: 'PENDING' },
      data: { resolution: 'EXCLUDED', resolvedBy: operatorId, resolvedAt: now, note: '原课程已通过分数替代删除归档' },
    });
  } else {
    // 默认：先原子抢占归档来源条目，再更新原条目并备份首次原始成绩
    const claimedSource = await tx.courseGrade.updateMany({
      where: { id: source.id, status: GradeRecordStatus.ACTIVE },
      data: {
        status: GradeRecordStatus.REPLACED_SOURCE,
        deletedAt: now,
        deletedBy: operatorId.slice(0, 64),
        replacedNote: `已用于替代 ${target.termKey} / ${target.courseCode} ${target.courseName}`.slice(0, 255),
      },
    });
    if (claimedSource.count !== 1) throw new BadRequestException('替代课程状态已变更，请刷新重试');
    const claimedTarget = await tx.courseGrade.updateMany({
      where: { id: target.id, status: GradeRecordStatus.ACTIVE },
      data: {
        originalScoreText: target.originalScoreText ?? target.scoreText,
        originalScoreValue: target.originalScoreValue ?? target.scoreValue,
        originalScoreFlag: target.originalScoreFlag ?? target.scoreFlag,
        scoreText: source.scoreText,
        scoreValue: source.scoreValue,
        scoreFlag: source.scoreFlag,
        replacedByCourseCode: source.courseCode,
        replacedByCourseName: source.courseName,
        replacedByTermKey: source.termKey,
        replacedNote: (cleanNote ?? `已由 ${source.termKey} / ${source.courseCode}（${source.scoreFlag || source.scoreText || '-'}）替代`).slice(0, 255),
        replacedAt: now,
      },
    });
    if (claimedTarget.count !== 1) throw new BadRequestException('原课程状态已变更，请刷新重试');
    await tx.gradeIssue.updateMany({
      where: { courseGradeId: source.id, resolution: 'PENDING' },
      data: { resolution: 'EXCLUDED', resolvedBy: operatorId, resolvedAt: now, note: '已用于分数替代并归档' },
    });
  }

  const log = await tx.gradeEditLog.create({
    data: {
      studentId: target.studentId,
      action: 'REPLACE',
      mode,
      targetGradeId: target.id,
      sourceGradeId: source.id,
      requestId: requestId ?? null,
      targetSnapshot,
      sourceSnapshot,
      operatorId,
      operatorName: (operatorName ?? '').slice(0, 64),
      note: cleanNote ? cleanNote.slice(0, 500) : null,
    },
  });

  return { log, targetSnapshot, sourceSnapshot };
}

@Injectable()
export class AcademicTranscriptService {
  private readonly logger = new Logger(AcademicTranscriptService.name);
  private rebuildPromise: Promise<{ students: number; terms: string[]; rows: number }> | null = null;

  constructor(private prisma: PrismaService, private audit: AuditService) {}

  /** 冷启动兜底：若已有 ACTIVE 成绩但物化表为空，单飞重建一次 */
  private async ensureInitialized() {
    const existing = await this.prisma.studentAcademicSummary.findFirst({ where: { termKey: ALL_TERM }, select: { id: true } });
    if (existing) return;
    const hasGrade = await this.prisma.courseGrade.findFirst({ where: { status: GradeRecordStatus.ACTIVE }, select: { id: true } });
    if (!hasGrade) return;
    await this.recomputeAll();
  }

  /** 全量重建 GPA/均分/三维度排名（用于批量导入后、冷启动或管理员手动重建） */
  async recomputeAll(onlyTerms?: string[]): Promise<{ students: number; terms: string[]; rows: number }> {
    if (this.rebuildPromise) {
      const result = await this.rebuildPromise;
      // 若前一次在途任务未覆盖本次显式要求的学期，补跑一次避免漏算
      if (onlyTerms?.length && onlyTerms.some((t) => t && !result.terms.includes(t))) {
        return this.recomputeAll(onlyTerms);
      }
      return result;
    }
    this.rebuildPromise = this.doRecomputeAll(onlyTerms).finally(() => {
      this.rebuildPromise = null;
    });
    return this.rebuildPromise;
  }

  private async doRecomputeAll(onlyTerms?: string[]) {
    const [students, grades] = await Promise.all([
      this.prisma.student.findMany({
        select: { id: true, grade: true, classId: true, major: true, enrollStatus: true },
      }),
      this.prisma.courseGrade.findMany({
        where: { status: GradeRecordStatus.ACTIVE },
        select: {
          id: true,
          studentId: true,
          termKey: true,
          courseCode: true,
          courseName: true,
          courseNature: true,
          courseAttr: true,
          credit: true,
          scoreText: true,
          scoreValue: true,
          scoreFlag: true,
          examType: true,
          makeupTerm: true,
          rowNo: true,
          createdAt: true,
          replacedAt: true,
        },
      }),
    ]);

    const byStudent = new Map<string, any[]>();
    const discoveredTerms = new Set<string>();
    for (const g of grades) {
      discoveredTerms.add(g.termKey);
      const arr = byStudent.get(g.studentId);
      if (arr) arr.push(g);
      else byStudent.set(g.studentId, [g]);
    }

    const terms = onlyTerms?.length
      ? [...new Set([ALL_TERM, ...onlyTerms.filter(Boolean)])]
      : [ALL_TERM, ...[...discoveredTerms].sort()];

    const studentMap = new Map(students.map((s) => [s.id, s]));
    const summaryRows: any[] = [];

    for (const termKey of terms) {
      const rankInputs: {
        studentId: string;
        grade: number;
        classId: string;
        major: string;
        enrollStatus: string;
        gpa: number | null;
        weightedAvg: number | null;
        simpleAvg: number | null;
        totalCredits: number;
        courseCount: number;
        hasRetake: boolean;
      }[] = [];

      for (const s of students) {
        const all = byStudent.get(s.id) ?? [];
        const subset = termKey === ALL_TERM ? all : all.filter((g) => g.termKey === termKey);
        if (!subset.length) continue;
        const { summary } = buildTranscript(subset.map(toInput));
        rankInputs.push({
          studentId: s.id,
          grade: s.grade,
          classId: s.classId,
          major: s.major ?? '',
          enrollStatus: s.enrollStatus,
          gpa: summary.gpa,
          weightedAvg: summary.weightedAvg,
          simpleAvg: summary.simpleAvg,
          totalCredits: summary.totalCredits,
          courseCount: summary.courseCount,
          hasRetake: summary.hasRetake,
        });
      }

      const ranks = rankAcademicSummaries(rankInputs);
      for (const row of rankInputs) {
        const rk = ranks.get(row.studentId)!;
        summaryRows.push({
          studentId: row.studentId,
          termKey,
          gpa: row.gpa,
          weightedAvg: row.weightedAvg,
          simpleAvg: row.simpleAvg,
          totalCredits: row.totalCredits,
          courseCount: row.courseCount,
          gpaRankGrade: rk.gpaRankGrade,
          gpaRankClass: rk.gpaRankClass,
          gpaRankMajor: rk.gpaRankMajor,
          avgRankGrade: rk.avgRankGrade,
          avgRankClass: rk.avgRankClass,
          avgRankMajor: rk.avgRankMajor,
          simpleAvgRankGrade: rk.simpleAvgRankGrade,
          simpleAvgRankClass: rk.simpleAvgRankClass,
          simpleAvgRankMajor: rk.simpleAvgRankMajor,
          cohortGrade: row.grade,
          cohortClassId: row.classId,
          cohortMajor: row.major,
          hasRetake: row.hasRetake,
        });
      }
    }

    // 增量 diff 写入：避免无关行无意义 UPDATE
    const existing = await this.prisma.studentAcademicSummary.findMany({
      where: { termKey: { in: terms } },
    });
    const keyOf = (x: { studentId: string; termKey: string }) => `${x.studentId}|${x.termKey}`;
    const existingMap = new Map(existing.map((e) => [keyOf(e), e]));
    const nextKeys = new Set(summaryRows.map(keyOf));

    const toDeleteIds = existing.filter((e) => !nextKeys.has(keyOf(e))).map((e) => e.id);
    const toCreate: any[] = [];
    const toUpdate: { id: string; data: any }[] = [];

    for (const r of summaryRows) {
      const prev = existingMap.get(keyOf(r));
      if (!prev) {
        toCreate.push(r);
        continue;
      }
      if (summaryChanged(prev, r)) {
        const { studentId: _s, termKey: _t, ...data } = r;
        toUpdate.push({ id: prev.id, data });
      }
    }

    const CHUNK = 500;
    if (toDeleteIds.length) {
      for (let i = 0; i < toDeleteIds.length; i += CHUNK) {
        await this.prisma.studentAcademicSummary.deleteMany({ where: { id: { in: toDeleteIds.slice(i, i + CHUNK) } } });
      }
    }
    if (toCreate.length) {
      for (let i = 0; i < toCreate.length; i += CHUNK) {
        await this.prisma.studentAcademicSummary.createMany({ data: toCreate.slice(i, i + CHUNK) });
      }
    }
    const UPD_CHUNK = 50;
    for (let i = 0; i < toUpdate.length; i += UPD_CHUNK) {
      await this.prisma.$transaction(
        toUpdate.slice(i, i + UPD_CHUNK).map((u) => this.prisma.studentAcademicSummary.update({ where: { id: u.id }, data: u.data })),
      );
    }

    this.logger.log(`Academic summaries rebuilt: students=${studentMap.size}, terms=${terms.length}, created=${toCreate.length}, updated=${toUpdate.length}, deleted=${toDeleteIds.length}`);
    return { students: studentMap.size, terms, rows: summaryRows.length };
  }

  /** 单生/少量学生成绩变更后的快速增量刷新：重算受影响学生 + 重排所在年级 */
  async recomputeForStudents(studentIds: string[], termKeys: string[] = []) {
    const uniqIds = [...new Set(studentIds.filter(Boolean))];
    if (!uniqIds.length) return;

    const students = await this.prisma.student.findMany({
      where: { id: { in: uniqIds } },
      select: { id: true, grade: true, classId: true, major: true, enrollStatus: true },
    });
    if (!students.length) return;

    const grades = await this.prisma.courseGrade.findMany({
      where: { studentId: { in: uniqIds }, status: GradeRecordStatus.ACTIVE },
      select: {
        id: true, studentId: true, termKey: true, courseCode: true, courseName: true, courseNature: true,
        courseAttr: true, credit: true, scoreText: true, scoreValue: true, scoreFlag: true,
        examType: true, makeupTerm: true, rowNo: true, createdAt: true, replacedAt: true,
      },
    });

    const terms = [...new Set([ALL_TERM, ...termKeys.filter(Boolean), ...grades.map((g) => g.termKey)])];
    const byStudent = new Map<string, any[]>();
    for (const g of grades) {
      const arr = byStudent.get(g.studentId);
      if (arr) arr.push(g);
      else byStudent.set(g.studentId, [g]);
    }

    for (const s of students) {
      const list = byStudent.get(s.id) ?? [];
      for (const termKey of terms) {
        const subset = termKey === ALL_TERM ? list : list.filter((g) => g.termKey === termKey);
        if (!subset.length) {
          await this.prisma.studentAcademicSummary.deleteMany({ where: { studentId: s.id, termKey } });
          continue;
        }
        const { summary } = buildTranscript(subset.map(toInput));
        await this.prisma.studentAcademicSummary.upsert({
          where: { studentId_termKey: { studentId: s.id, termKey } },
          create: {
            studentId: s.id,
            termKey,
            gpa: summary.gpa,
            weightedAvg: summary.weightedAvg,
            simpleAvg: summary.simpleAvg,
            totalCredits: summary.totalCredits,
            courseCount: summary.courseCount,
            cohortGrade: s.grade,
            cohortClassId: s.classId,
            cohortMajor: s.major ?? '',
            hasRetake: summary.hasRetake,
          },
          update: {
            gpa: summary.gpa,
            weightedAvg: summary.weightedAvg,
            simpleAvg: summary.simpleAvg,
            totalCredits: summary.totalCredits,
            courseCount: summary.courseCount,
            cohortGrade: s.grade,
            cohortClassId: s.classId,
            cohortMajor: s.major ?? '',
            hasRetake: summary.hasRetake,
          },
        });
      }
    }

    const affectedGrades = [...new Set(students.map((s) => s.grade))];
    for (const grade of affectedGrades) {
      await this.rerankGrade(grade, terms);
    }
  }

  /** 仅重算指定年级在指定学期下的 GPA/均分排名（diff 更新） */
  private async rerankGrade(grade: number, terms: string[]) {
    const [cohortStudents, existingRows] = await Promise.all([
      this.prisma.student.findMany({
        where: { grade },
        select: { id: true, grade: true, classId: true, major: true, enrollStatus: true },
      }),
      this.prisma.studentAcademicSummary.findMany({
        where: { cohortGrade: grade, termKey: { in: terms } },
      }),
    ]);
    const studentMap = new Map(cohortStudents.map((s) => [s.id, s]));
    const rowsByTerm = new Map<string, any[]>();
    for (const r of existingRows) {
      const arr = rowsByTerm.get(r.termKey);
      if (arr) arr.push(r);
      else rowsByTerm.set(r.termKey, [r]);
    }

    const updates: { id: string; data: any }[] = [];
    for (const termKey of terms) {
      const list = rowsByTerm.get(termKey) ?? [];
      if (!list.length) continue;
      const inputs = list.map((r) => {
        const s = studentMap.get(r.studentId);
        return {
          studentId: r.studentId,
          grade: s?.grade ?? r.cohortGrade,
          classId: s?.classId ?? r.cohortClassId,
          major: s?.major ?? r.cohortMajor ?? '',
          enrollStatus: s?.enrollStatus ?? 'NORMAL',
          gpa: r.gpa === null ? null : Number(r.gpa),
          weightedAvg: r.weightedAvg === null ? null : Number(r.weightedAvg),
          simpleAvg: r.simpleAvg === null || r.simpleAvg === undefined ? null : Number(r.simpleAvg),
        };
      });
      const ranks = rankAcademicSummaries(inputs);
      for (const r of list) {
        const rk = ranks.get(r.studentId)!;
        const s = studentMap.get(r.studentId);
        const cohortClassId = s?.classId ?? r.cohortClassId;
        const cohortMajor = s?.major ?? r.cohortMajor ?? '';
        if (
          r.gpaRankGrade !== rk.gpaRankGrade ||
          r.gpaRankClass !== rk.gpaRankClass ||
          r.gpaRankMajor !== rk.gpaRankMajor ||
          r.avgRankGrade !== rk.avgRankGrade ||
          r.avgRankClass !== rk.avgRankClass ||
          r.avgRankMajor !== rk.avgRankMajor ||
          r.simpleAvgRankGrade !== rk.simpleAvgRankGrade ||
          r.simpleAvgRankClass !== rk.simpleAvgRankClass ||
          r.simpleAvgRankMajor !== rk.simpleAvgRankMajor ||
          r.cohortClassId !== cohortClassId ||
          r.cohortMajor !== cohortMajor
        ) {
          updates.push({
            id: r.id,
            data: {
              gpaRankGrade: rk.gpaRankGrade,
              gpaRankClass: rk.gpaRankClass,
              gpaRankMajor: rk.gpaRankMajor,
              avgRankGrade: rk.avgRankGrade,
              avgRankClass: rk.avgRankClass,
              avgRankMajor: rk.avgRankMajor,
              simpleAvgRankGrade: rk.simpleAvgRankGrade,
              simpleAvgRankClass: rk.simpleAvgRankClass,
              simpleAvgRankMajor: rk.simpleAvgRankMajor,
              cohortClassId,
              cohortMajor,
            },
          });
        }
      }
    }

    const CHUNK = 50;
    for (let i = 0; i < updates.length; i += CHUNK) {
      await this.prisma.$transaction(
        updates.slice(i, i + CHUNK).map((u) => this.prisma.studentAcademicSummary.update({ where: { id: u.id }, data: u.data })),
      );
    }
  }

  /** 获取单个学生的实时成绩单、GPA、均分与三维度排名 */
  async getStudentTranscript(studentId: string, requestedTermKey?: string) {
    await this.ensureInitialized();
    const student = await this.prisma.student.findUnique({
      where: { id: studentId },
      select: { id: true, studentNo: true, name: true, classId: true, className: true, major: true, college: true, grade: true, enrollStatus: true },
    });
    if (!student) throw new BadRequestException('学生不存在');

    const termKey = requestedTermKey && requestedTermKey.trim() ? requestedTermKey.trim() : ALL_TERM;
    const allGrades = await this.prisma.courseGrade.findMany({
      where: { studentId, status: GradeRecordStatus.ACTIVE },
      select: GRADE_SELECT,
    });

    const availableTerms = [...new Set(allGrades.map((g) => g.termKey))].sort((a, b) => b.localeCompare(a));
    // 用全量成绩识别跨学期的同科重修标记，再在当前选择范围内计算 GPA/均分
    const fullTranscript = buildTranscript(allGrades.map(toInput));
    const fullFlagMap = new Map(fullTranscript.rows.map((r) => [r.id, { isRetake: r.isRetake, hasRetakeSibling: r.hasRetakeSibling }]));

    const activeTranscript = termKey === ALL_TERM
      ? fullTranscript
      : buildTranscript(allGrades.filter((g) => g.termKey === termKey).map(toInput));

    const rows: TranscriptRow[] = activeTranscript.rows.map((r) => {
      const ff = fullFlagMap.get(r.id);
      return ff ? { ...r, isRetake: r.isRetake || ff.isRetake, hasRetakeSibling: r.hasRetakeSibling || ff.hasRetakeSibling } : r;
    });

    // 若缺少汇总记录（如新建学生刚导入），补齐该生汇总与年级排名
    let summaryRow = await this.prisma.studentAcademicSummary.findUnique({
      where: { studentId_termKey: { studentId, termKey } },
    });
    if (!summaryRow && activeTranscript.rows.length > 0) {
      await this.recomputeForStudents([studentId], termKey === ALL_TERM ? [] : [termKey]);
      summaryRow = await this.prisma.studentAcademicSummary.findUnique({
        where: { studentId_termKey: { studentId, termKey } },
      });
    }

    const [totalInGrade, totalInClass, totalInMajor] = await Promise.all([
      this.prisma.studentAcademicSummary.count({
        where: { termKey, cohortGrade: student.grade, gpa: { not: null }, student: { enrollStatus: 'NORMAL' } },
      }),
      this.prisma.studentAcademicSummary.count({
        where: { termKey, cohortClassId: student.classId, gpa: { not: null }, student: { enrollStatus: 'NORMAL' } },
      }),
      student.major
        ? this.prisma.studentAcademicSummary.count({
            where: { termKey, cohortGrade: student.grade, cohortMajor: student.major, gpa: { not: null }, student: { enrollStatus: 'NORMAL' } },
          })
        : Promise.resolve(0),
    ]);

    // 推荐可申请替代的同名不同开课编号课程组（前端快捷预填用，排除非重修的「体育与健康」跨学期课程）
    const activeByName = new Map<string, TranscriptRow[]>();
    for (const r of fullTranscript.rows) {
      if (r.transcriptStatus !== 'ACTIVE' || (!r.isRetake && !r.hasRetakeSibling)) continue;
      const norm = normalizeCourseName(r.courseName);
      if (!norm) continue;
      const arr = activeByName.get(norm);
      if (arr) arr.push(r);
      else activeByName.set(norm, [r]);
    }
    const retakePairs = [...activeByName.values()]
      .filter((list) => new Set(list.map((x) => x.courseCode)).size >= 2)
      .map((list) => list.map((x) => ({ id: x.id, termKey: x.termKey, courseCode: x.courseCode, courseName: x.courseName, scoreText: x.scoreFlag || x.scoreText || '-' })));

    const termSummaries = [
      {
        termKey: ALL_TERM,
        gpa: fullTranscript.summary.gpa,
        weightedAvg: fullTranscript.summary.weightedAvg,
        simpleAvg: fullTranscript.summary.simpleAvg,
        totalCredits: fullTranscript.summary.totalCredits,
        courseCount: fullTranscript.summary.courseCount,
      },
      ...availableTerms.map((tk) => {
        const ts = tk === termKey ? activeTranscript.summary : buildTranscript(allGrades.filter((g) => g.termKey === tk).map(toInput)).summary;
        return {
          termKey: tk,
          gpa: ts.gpa,
          weightedAvg: ts.weightedAvg,
          simpleAvg: ts.simpleAvg,
          totalCredits: ts.totalCredits,
          courseCount: ts.courseCount,
        };
      }),
    ];

    return {
      student,
      termKey,
      availableTerms,
      termSummaries,
      summary: {
        gpa: activeTranscript.summary.gpa,
        weightedAvg: activeTranscript.summary.weightedAvg,
        simpleAvg: activeTranscript.summary.simpleAvg,
        totalCredits: activeTranscript.summary.totalCredits,
        courseCount: activeTranscript.summary.courseCount,
        hasRetake: rows.some((r) => r.isRetake || r.hasRetakeSibling),
        retakeCourseCount: rows.filter((r) => r.transcriptStatus === 'ACTIVE' && r.isRetake).length,
        gpaRankGrade: summaryRow?.gpaRankGrade ?? null,
        gpaRankClass: summaryRow?.gpaRankClass ?? null,
        gpaRankMajor: summaryRow?.gpaRankMajor ?? null,
        avgRankGrade: summaryRow?.avgRankGrade ?? null,
        avgRankClass: summaryRow?.avgRankClass ?? null,
        avgRankMajor: summaryRow?.avgRankMajor ?? null,
        simpleAvgRankGrade: summaryRow?.simpleAvgRankGrade ?? null,
        simpleAvgRankClass: summaryRow?.simpleAvgRankClass ?? null,
        simpleAvgRankMajor: summaryRow?.simpleAvgRankMajor ?? null,
        totalInGrade,
        totalInClass,
        totalInMajor,
        updatedAt: summaryRow?.updatedAt ?? new Date(),
      },
      rows,
      retakePairs,
      disclaimer: TRANSCRIPT_DISCLAIMER,
    };
  }

  /** 管理端：分页索引查询全量有效成绩条目（高性能，禁止全表加载） */
  async manageList(
    user: JwtUser,
    q: {
      studentKeyword?: string;
      classId?: string;
      termKey?: string;
      courseCode?: string;
      courseName?: string;
      examType?: string;
      onlyRetake?: string;
      page?: number;
      pageSize?: number;
    },
  ) {
    const scope = studentScope(user, q.classId);
    const studentWhere: any = { ...scope };
    if (q.studentKeyword?.trim()) {
      const kw = q.studentKeyword.trim();
      studentWhere.OR = [{ studentNo: { contains: kw } }, { name: { contains: kw } }];
    }
    if (q.onlyRetake === 'true') {
      studentWhere.academicSummaries = { some: { termKey: ALL_TERM, hasRetake: true } };
    }
    const where: any = { status: GradeRecordStatus.ACTIVE };
    if (Object.keys(studentWhere).length) where.student = studentWhere;
    if (q.termKey?.trim()) where.termKey = q.termKey.trim();
    if (q.courseCode?.trim()) where.courseCode = { contains: q.courseCode.trim() };
    if (q.courseName?.trim()) where.courseName = { contains: q.courseName.trim() };
    if (q.examType?.trim()) where.examType = q.examType.trim();

    const page = Math.min(10000, Math.max(1, Number(q.page) || 1));
    const pageSize = Math.min(100, Math.max(1, Number(q.pageSize) || 30));

    const [total, items, termGroups] = await this.prisma.$transaction([
      this.prisma.courseGrade.count({ where }),
      this.prisma.courseGrade.findMany({
        where,
        select: {
          ...GRADE_SELECT,
          student: {
            select: {
              id: true,
              studentNo: true,
              name: true,
              className: true,
              major: true,
              grade: true,
              academicSummaries: { where: { termKey: ALL_TERM }, select: { gpa: true, weightedAvg: true, hasRetake: true }, take: 1 },
            },
          },
        },
        orderBy: [{ termKey: 'desc' }, { studentId: 'asc' }, { courseCode: 'asc' }, { rowNo: 'asc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.courseGrade.groupBy({
        by: ['termKey'],
        where: { status: GradeRecordStatus.ACTIVE, ...(Object.keys(scope).length ? { student: scope } : {}) },
        orderBy: { termKey: 'desc' },
      }),
    ]);

    return {
      total,
      page,
      pageSize,
      terms: termGroups.map((t) => t.termKey),
      items: items.map((g) => ({
        ...serializeGradeSnapshot(g),
        student: {
          id: g.student.id,
          studentNo: g.student.studentNo,
          name: g.student.name,
          className: g.student.className,
          major: g.student.major,
          grade: g.student.grade,
          gpa: g.student.academicSummaries[0]?.gpa != null ? Number(g.student.academicSummaries[0].gpa) : null,
          weightedAvg: g.student.academicSummaries[0]?.weightedAvg != null ? Number(g.student.academicSummaries[0].weightedAvg) : null,
          hasRetake: Boolean(g.student.academicSummaries[0]?.hasRetake),
        },
      })),
    };
  }

  /** 管理端：软删除归档单条成绩（不动已发布综测历史快照，保留备份日志与防复活） */
  async deleteGrade(user: JwtUser, id: string, note?: string, ip?: string) {
    const grade = await this.prisma.courseGrade.findUnique({
      where: { id },
      include: { student: { select: { id: true, classId: true, grade: true, studentNo: true } } },
    });
    if (!grade || grade.status !== GradeRecordStatus.ACTIVE) throw new BadRequestException('成绩记录不存在或已删除');
    assertStudentScope(user, grade.student);

    const now = new Date();
    const snapshot = serializeGradeSnapshot(grade);
    await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.courseGrade.updateMany({
        where: { id, status: GradeRecordStatus.ACTIVE },
        data: { status: GradeRecordStatus.DELETED, deletedAt: now, deletedBy: user.id.slice(0, 64) },
      });
      if (!claimed.count) throw new BadRequestException('成绩记录不存在或已删除');
      await tx.gradeIssue.updateMany({
        where: { courseGradeId: id, resolution: 'PENDING' },
        data: { resolution: 'EXCLUDED', resolvedBy: user.id, resolvedAt: now, note: '管理员删除成绩条目归档' },
      });
      await tx.gradeEditLog.create({
        data: {
          studentId: grade.studentId,
          action: 'DELETE',
          targetGradeId: id,
          targetSnapshot: snapshot,
          operatorId: user.id,
          operatorName: (user.name ?? '').slice(0, 64),
          note: note?.trim().slice(0, 500) || null,
        },
      });
    });

    await this.recomputeForStudents([grade.studentId], [grade.termKey]);
    await this.audit.log({
      operatorId: user.id,
      operatorName: user.name,
      action: 'GRADE_DELETE',
      resourceType: 'courseGrade',
      resourceId: id,
      detail: { studentNo: grade.student.studentNo, courseCode: grade.courseCode, courseName: grade.courseName, termKey: grade.termKey, note },
      ip,
    });
    return { success: true };
  }

  /** 管理端：手动执行分数替代（A 替换 B 并归档备份） */
  async replaceGrade(
    user: JwtUser,
    dto: { targetGradeId: string; sourceGradeId: string; mode?: ReplacementMode; note?: string },
    ip?: string,
  ) {
    if (!dto.targetGradeId || !dto.sourceGradeId) throw new BadRequestException('请选择原课程与替代课程');
    if (dto.targetGradeId === dto.sourceGradeId) throw new BadRequestException('原课程与替代课程不能为同一条记录');
    const mode = dto.mode === ReplacementMode.DELETE_TARGET_KEEP_SOURCE
      ? ReplacementMode.DELETE_TARGET_KEEP_SOURCE
      : ReplacementMode.UPDATE_TARGET_DELETE_SOURCE;

    const [target, source] = await Promise.all([
      this.prisma.courseGrade.findUnique({ where: { id: dto.targetGradeId }, include: { student: { select: { id: true, classId: true, grade: true, studentNo: true } } } }),
      this.prisma.courseGrade.findUnique({ where: { id: dto.sourceGradeId }, include: { student: { select: { id: true, classId: true, grade: true, studentNo: true } } } }),
    ]);
    if (!target || target.status !== GradeRecordStatus.ACTIVE) throw new BadRequestException('原课程记录不存在或已归档');
    if (!source || source.status !== GradeRecordStatus.ACTIVE) throw new BadRequestException('替代课程记录不存在或已归档');
    if (target.studentId !== source.studentId) throw new BadRequestException('只能替换同一名学生的课程成绩');
    assertStudentScope(user, target.student);

    await this.prisma.$transaction(async (tx) => {
      // 事务内重新读取并核验 ACTIVE 状态，防止并发重复替换或删除竞态
      const [freshTarget, freshSource] = await Promise.all([
        tx.courseGrade.findFirst({ where: { id: dto.targetGradeId, status: GradeRecordStatus.ACTIVE } }),
        tx.courseGrade.findFirst({ where: { id: dto.sourceGradeId, status: GradeRecordStatus.ACTIVE } }),
      ]);
      if (!freshTarget || !freshSource) throw new BadRequestException('原课程或替代课程状态已变更，请刷新重试');
      await executeReplacementInTx(tx, {
        target: freshTarget,
        source: freshSource,
        mode,
        operatorId: user.id,
        operatorName: user.name ?? '',
        note: dto.note,
      });
    });

    await this.recomputeForStudents([target.studentId], [target.termKey, source.termKey]);
    await this.audit.log({
      operatorId: user.id,
      operatorName: user.name,
      action: 'GRADE_REPLACE',
      resourceType: 'courseGrade',
      resourceId: target.id,
      detail: { studentNo: target.student.studentNo, mode, targetCode: target.courseCode, sourceCode: source.courseCode, note: dto.note },
      ip,
    });
    return { success: true };
  }

  /** 管理端：从编辑留痕日志恢复被删除/替代的成绩 */
  async restoreFromLog(user: JwtUser, logId: string, ip?: string) {
    const log = await this.prisma.gradeEditLog.findUnique({
      where: { id: logId },
      include: { student: { select: { id: true, classId: true, grade: true, studentNo: true } } },
    });
    if (!log) throw new BadRequestException('日志记录不存在');
    if (log.action === 'RESTORE') throw new BadRequestException('不能重复恢复一条恢复记录');
    assertStudentScope(user, log.student);

    const affectedTerms = new Set<string>();
    const targetSnap = log.targetSnapshot as any;
    const sourceSnap = log.sourceSnapshot as any;

    await this.prisma.$transaction(async (tx) => {
      const alreadyRestored = await tx.gradeEditLog.findFirst({
        where: { studentId: log.studentId, action: 'RESTORE', note: `恢复自日志 ${log.id}` },
        select: { id: true },
      });
      if (alreadyRestored) throw new BadRequestException('该变更记录已恢复过，请勿重复操作');

      const touchedIds = [log.targetGradeId, log.sourceGradeId].filter(Boolean) as string[];
      if (touchedIds.length) {
        const newerLog = await tx.gradeEditLog.findFirst({
          where: {
            studentId: log.studentId,
            createdAt: { gt: log.createdAt },
            OR: [{ targetGradeId: { in: touchedIds } }, { sourceGradeId: { in: touchedIds } }],
          },
          select: { id: true },
        });
        if (newerLog) throw new BadRequestException('相关课程后续已有更新操作，请先按逆序恢复最新变更');
      }

      if (log.action === 'DELETE' && log.targetGradeId && targetSnap) {
        await tx.courseGrade.update({
          where: { id: log.targetGradeId },
          data: { status: GradeRecordStatus.ACTIVE, deletedAt: null, deletedBy: null, replacedNote: null },
        });
        if (targetSnap.termKey) affectedTerms.add(targetSnap.termKey);
      } else if (log.action === 'REPLACE' && log.targetGradeId && log.sourceGradeId && targetSnap && sourceSnap) {
        await tx.courseGrade.update({
          where: { id: log.targetGradeId },
          data: {
            status: GradeRecordStatus.ACTIVE,
            scoreText: targetSnap.scoreText ?? '',
            scoreValue: targetSnap.scoreValue ?? null,
            scoreFlag: targetSnap.scoreFlag ?? '',
            originalScoreText: targetSnap.originalScoreText ?? null,
            originalScoreValue: targetSnap.originalScoreValue ?? null,
            originalScoreFlag: targetSnap.originalScoreFlag ?? null,
            replacedByCourseCode: targetSnap.replacedByCourseCode ?? null,
            replacedByCourseName: targetSnap.replacedByCourseName ?? null,
            replacedByTermKey: targetSnap.replacedByTermKey ?? null,
            replacedNote: targetSnap.replacedNote ?? null,
            replacedAt: targetSnap.replacedAt ? new Date(targetSnap.replacedAt) : null,
            deletedAt: null,
            deletedBy: null,
          },
        });
        await tx.courseGrade.update({
          where: { id: log.sourceGradeId },
          data: {
            status: GradeRecordStatus.ACTIVE,
            scoreText: sourceSnap.scoreText ?? '',
            scoreValue: sourceSnap.scoreValue ?? null,
            scoreFlag: sourceSnap.scoreFlag ?? '',
            replacedByCourseCode: sourceSnap.replacedByCourseCode ?? null,
            replacedByCourseName: sourceSnap.replacedByCourseName ?? null,
            replacedByTermKey: sourceSnap.replacedByTermKey ?? null,
            replacedNote: sourceSnap.replacedNote ?? null,
            replacedAt: sourceSnap.replacedAt ? new Date(sourceSnap.replacedAt) : null,
            deletedAt: null,
            deletedBy: null,
          },
        });
        if (targetSnap.termKey) affectedTerms.add(targetSnap.termKey);
        if (sourceSnap.termKey) affectedTerms.add(sourceSnap.termKey);
      } else {
        throw new BadRequestException('该日志缺少可恢复快照');
      }
      await tx.gradeEditLog.create({
        data: {
          studentId: log.studentId,
          action: 'RESTORE',
          mode: log.mode,
          targetGradeId: log.targetGradeId,
          sourceGradeId: log.sourceGradeId,
          targetSnapshot: targetSnap,
          sourceSnapshot: sourceSnap,
          operatorId: user.id,
          operatorName: (user.name ?? '').slice(0, 64),
          note: `恢复自日志 ${log.id}`,
        },
      });
    });

    await this.recomputeForStudents([log.studentId], [...affectedTerms]);
    await this.audit.log({
      operatorId: user.id,
      operatorName: user.name,
      action: 'GRADE_RESTORE',
      resourceType: 'gradeEditLog',
      resourceId: logId,
      detail: { studentNo: log.student.studentNo, originAction: log.action },
      ip,
    });
    return { success: true };
  }

  /** 管理端：分页查看成绩单变更/归档备份日志 */
  async editLogs(user: JwtUser, q: { keyword?: string; action?: string; page?: number; pageSize?: number }) {
    const scope = studentScope(user);
    const studentWhere: any = { ...scope };
    if (q.keyword?.trim()) {
      const kw = q.keyword.trim();
      studentWhere.OR = [{ studentNo: { contains: kw } }, { name: { contains: kw } }];
    }
    const where: any = {};
    if (Object.keys(studentWhere).length) where.student = studentWhere;
    if (q.action?.trim()) where.action = q.action.trim();
    const page = Math.min(10000, Math.max(1, Number(q.page) || 1));
    const pageSize = Math.min(100, Math.max(1, Number(q.pageSize) || 20));

    const [total, items] = await this.prisma.$transaction([
      this.prisma.gradeEditLog.count({ where }),
      this.prisma.gradeEditLog.findMany({
        where,
        include: { student: { select: { studentNo: true, name: true, className: true } } },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ]);
    return { total, page, pageSize, items };
  }
}

function sameNum(a: any, b: any): boolean {
  if (a === null || a === undefined) return b === null || b === undefined;
  if (b === null || b === undefined) return false;
  return Number(a) === Number(b);
}

function summaryChanged(prev: any, next: any): boolean {
  return (
    !sameNum(prev.gpa, next.gpa) ||
    !sameNum(prev.weightedAvg, next.weightedAvg) ||
    !sameNum(prev.simpleAvg, next.simpleAvg) ||
    !sameNum(prev.totalCredits, next.totalCredits) ||
    prev.courseCount !== next.courseCount ||
    prev.gpaRankGrade !== next.gpaRankGrade ||
    prev.gpaRankClass !== next.gpaRankClass ||
    prev.gpaRankMajor !== next.gpaRankMajor ||
    prev.avgRankGrade !== next.avgRankGrade ||
    prev.avgRankClass !== next.avgRankClass ||
    prev.avgRankMajor !== next.avgRankMajor ||
    prev.simpleAvgRankGrade !== next.simpleAvgRankGrade ||
    prev.simpleAvgRankClass !== next.simpleAvgRankClass ||
    prev.simpleAvgRankMajor !== next.simpleAvgRankMajor ||
    prev.cohortGrade !== next.cohortGrade ||
    prev.cohortClassId !== next.cohortClassId ||
    prev.cohortMajor !== next.cohortMajor ||
    Boolean(prev.hasRetake) !== Boolean(next.hasRetake)
  );
}
