/**
 * 成绩单、实时 GPA、加权均分与排名计算（纯函数，无 Nest 依赖）。
 *
 * 绩点换算严格依据《大连外国语大学成绩和学分绩点换算证明》：
 * - 表1 百分制：90 <= X <= 100 -> 4.0；60 <= X < 90 -> 0.1X - 5；0 <= X < 60 -> 0
 * - 表2 五级制：优秀/优(A)=4.0；良好/良(B)=3.0；中等/中(C)=2.0；及格(D)=1.0；不及格(F)=0
 * - 课程学分绩点 = 课程绩点 × 课程学分数
 * - GPA = Σ课程学分绩点 ÷ Σ课程学分（ROUND_HALF_UP 精确到 2 位小数）
 *
 * 成绩单与综测差异：
 * - 同开课编号（courseCode）出现补考成绩时，GPA 与均分用补考替换原分数，原分数条目划死（STRUCK_OUT）不计入；
 * - 已审核通过的分数替代（replacedAt 非空）优先级最高，压过同开课编号旧行；
 * - 同课程名不同开课编号标注为「重修」，两条均正常参与 GPA 与均分计算。
 */
import { EXAM_TYPES, GRADE_CHAR_MAP, SCORE_FLAGS } from '@zc/shared';
import { Decimal, round2, toNum } from '../../common/utils/decimal';

/** 大外官方五级制 → 绩点（优先于库内预折算的 scoreValue，避免 良=85 被误算为 3.5） */
export const FIVE_LEVEL_GPA_MAP: Record<string, number> = {
  优秀: 4.0,
  优: 4.0,
  A: 4.0,
  a: 4.0,
  良好: 3.0,
  良: 3.0,
  B: 3.0,
  b: 3.0,
  中等: 2.0,
  中: 2.0,
  C: 2.0,
  c: 2.0,
  及格: 1.0,
  D: 1.0,
  d: 1.0,
  不及格: 0,
  F: 0,
  f: 0,
};

/** 均分计算用的等级制 → 数值兜底映射 */
const NUMERIC_LEVEL_MAP: Record<string, number> = {
  ...GRADE_CHAR_MAP,
  优秀: 95,
  良好: 85,
  中等: 75,
  A: 95,
  a: 95,
  B: 85,
  b: 85,
  C: 75,
  c: 75,
  D: 65,
  d: 65,
  F: 55,
  f: 55,
};

export interface TranscriptGradeInput {
  id: string;
  termKey: string;
  courseCode: string;
  courseName: string;
  courseNature: string;
  courseAttr: string;
  credit: number;
  hours?: number | null;
  scoreText: string;
  scoreValue: number | null;
  scoreFlag: string;
  examType: string;
  makeupTerm?: string | null;
  isPublicElective?: boolean;
  rowNo: number;
  createdAt?: Date | string;
  originalScoreText?: string | null;
  originalScoreValue?: number | null;
  originalScoreFlag?: string | null;
  replacedByCourseCode?: string | null;
  replacedByCourseName?: string | null;
  replacedByTermKey?: string | null;
  replacedNote?: string | null;
  replacedAt?: Date | string | null;
}

export interface TranscriptRow extends TranscriptGradeInput {
  gradePoint: number | null;
  creditGradePoint: number | null;
  numericScore: number | null;
  transcriptStatus: 'ACTIVE' | 'STRUCK_OUT';
  struckByGradeId: string | null;
  struckReason: string | null;
  isRetake: boolean;
  hasRetakeSibling: boolean;
  countedInGpa: boolean;
  countedInAvg: boolean;
  excludeReason: string | null;
}

export interface TranscriptSummary {
  gpa: number | null;
  weightedAvg: number | null;
  simpleAvg: number | null;
  totalCredits: number;
  courseCount: number;
  hasRetake: boolean;
  retakeCourseCount: number;
}

export interface TranscriptResult {
  rows: TranscriptRow[];
  summary: TranscriptSummary;
}

/** 百分比分数 → 大外绩点（表1） */
export function percentageToGradePoint(score: Decimal): Decimal {
  if (score.gte(90)) return new Decimal(4);
  if (score.gte(60)) return score.times('0.1').minus(5);
  return new Decimal(0);
}

/** 单条成绩是否属于「无成绩的缓考占位行」（不能用它去划死旧成绩） */
function isEmptyDeferred(r: Pick<TranscriptGradeInput, 'scoreFlag' | 'scoreValue' | 'scoreText'>): boolean {
  if (r.scoreFlag !== SCORE_FLAGS.DEFERRED) return false;
  if (r.scoreValue !== null && r.scoreValue !== undefined && Number.isFinite(r.scoreValue)) return false;
  const trimmed = String(r.scoreText ?? '').trim();
  if (!trimmed) return true;
  return !(trimmed in FIVE_LEVEL_GPA_MAP) && !(trimmed in NUMERIC_LEVEL_MAP) && !Number.isFinite(Number(trimmed));
}

/** 计算单条成绩的绩点（优先表2 五级制，再表1 百分制） */
export function scoreToGradePoint(scoreText: string, scoreValue: number | null, scoreFlag: string): Decimal | null {
  if (scoreFlag === SCORE_FLAGS.MISSING || scoreFlag === SCORE_FLAGS.DISQUALIFIED) return new Decimal(0);
  if (isEmptyDeferred({ scoreFlag, scoreValue, scoreText })) return null;

  const trimmed = String(scoreText ?? '').trim();
  if (trimmed && Object.prototype.hasOwnProperty.call(FIVE_LEVEL_GPA_MAP, trimmed)) {
    return new Decimal(FIVE_LEVEL_GPA_MAP[trimmed]);
  }
  if (scoreValue !== null && scoreValue !== undefined && Number.isFinite(scoreValue)) {
    return percentageToGradePoint(new Decimal(scoreValue));
  }
  if (trimmed) {
    const n = Number(trimmed);
    if (Number.isFinite(n)) return percentageToGradePoint(new Decimal(n));
    if (Object.prototype.hasOwnProperty.call(NUMERIC_LEVEL_MAP, trimmed)) {
      return percentageToGradePoint(new Decimal(NUMERIC_LEVEL_MAP[trimmed]));
    }
  }
  return null;
}

/** 计算单条成绩用于加权均分的数值分数 */
export function scoreToNumeric(scoreText: string, scoreValue: number | null, scoreFlag: string): Decimal | null {
  if (scoreFlag === SCORE_FLAGS.MISSING || scoreFlag === SCORE_FLAGS.DISQUALIFIED) return new Decimal(0);
  if (isEmptyDeferred({ scoreFlag, scoreValue, scoreText })) return null;
  if (scoreValue !== null && scoreValue !== undefined && Number.isFinite(scoreValue)) {
    return new Decimal(scoreValue);
  }
  const trimmed = String(scoreText ?? '').trim();
  if (trimmed) {
    const n = Number(trimmed);
    if (Number.isFinite(n)) return new Decimal(n);
    if (Object.prototype.hasOwnProperty.call(NUMERIC_LEVEL_MAP, trimmed)) {
      return new Decimal(NUMERIC_LEVEL_MAP[trimmed]);
    }
  }
  return null;
}

/** 跨学期同名递增的专项/体能通修课，非「重修」考试性质时不自动标为重修（实测 909 人 PE1201+PE1202） */
const SEQUENTIAL_SAME_NAME_COURSES = new Set(['体育与健康']);

/** 归一化课程名用于识别跨开课编号的同科重修 */
export function normalizeCourseName(name: string): string {
  return String(name ?? '')
    .trim()
    .replace(/[\s\u3000]+/g, '')
    .replace(/（/g, '(')
    .replace(/）/g, ')')
    .toLowerCase();
}

function rowPriority(r: TranscriptGradeInput): number {
  if (r.replacedAt) return 4;
  if (r.examType === EXAM_TYPES.MAKEUP && !isEmptyDeferred(r)) return 3;
  if (r.examType === EXAM_TYPES.RETAKE && !isEmptyDeferred(r)) return 2;
  if (!isEmptyDeferred(r)) return 1;
  return 0;
}

function timestamp(v?: Date | string | null): number {
  if (!v) return 0;
  const t = v instanceof Date ? v.getTime() : Date.parse(v);
  return Number.isFinite(t) ? t : 0;
}

/** 比较同开课编号下两行成绩，返回 <0 表示 a 更优（应胜出） */
function compareSameCodeRows(a: TranscriptGradeInput, b: TranscriptGradeInput): number {
  const pa = rowPriority(a);
  const pb = rowPriority(b);
  if (pa !== pb) return pb - pa;
  const ta = a.makeupTerm || a.termKey;
  const tb = b.makeupTerm || b.termKey;
  if (ta !== tb) return tb.localeCompare(ta);
  const na = scoreToNumeric(a.scoreText, a.scoreValue, a.scoreFlag)?.toNumber() ?? -1;
  const nb = scoreToNumeric(b.scoreText, b.scoreValue, b.scoreFlag)?.toNumber() ?? -1;
  if (na !== nb) return nb - na;
  const da = timestamp(a.createdAt);
  const db = timestamp(b.createdAt);
  if (da !== db) return db - da;
  return (b.rowNo ?? 0) - (a.rowNo ?? 0);
}

/**
 * 构建学生成绩单与实时 GPA / 均分（按传入行集：全学期累计或单学期均可）。
 * 注意：公选课、不及格、缺考/取消资格均按正常科目一样参与计算（不做综测式特判）。
 */
export function buildTranscript(grades: TranscriptGradeInput[]): TranscriptResult {
  const groups = new Map<string, TranscriptGradeInput[]>();
  for (const g of grades) {
    // 按「开课学期 + 开课编号」分组：补考行与原期末行同 termKey+courseCode，
    // 而跨学期同编号的常规课程（如 体育-特长1 JW0349 上下学期均开课）应各自保留
    const key = `${g.termKey}|${g.courseCode || g.courseName}`;
    const arr = groups.get(key);
    if (arr) arr.push(g);
    else groups.set(key, [g]);
  }

  const winnerByCode = new Map<string, TranscriptGradeInput>();
  const struckMeta = new Map<string, { byId: string; reason: string }>();

  for (const [key, list] of groups) {
    if (list.length === 1) {
      winnerByCode.set(key, list[0]);
      continue;
    }
    const sorted = [...list].sort(compareSameCodeRows);
    const winner = sorted[0];
    winnerByCode.set(key, winner);
    const reason = winner.replacedAt
      ? '已被分数替代'
      : winner.examType === EXAM_TYPES.MAKEUP
        ? '已被补考替代'
        : '同开课编号已有更新成绩';
    for (let i = 1; i < sorted.length; i++) {
      struckMeta.set(sorted[i].id, { byId: winner.id, reason });
    }
  }

  // 重修识别：同归一化课程名对应多个不同开课编号（排除「体育与健康」跨学期递增课），或 examType === '重修'
  const codesByName = new Map<string, Map<string, { code: string; earliestTerm: string; earliestRow: number }>>();
  for (const winner of winnerByCode.values()) {
    const norm = normalizeCourseName(winner.courseName);
    if (!norm || SEQUENTIAL_SAME_NAME_COURSES.has(norm)) continue;
    const codeKey = winner.courseCode || winner.courseName;
    let map = codesByName.get(norm);
    if (!map) {
      map = new Map();
      codesByName.set(norm, map);
    }
    const prev = map.get(codeKey);
    if (!prev || winner.termKey.localeCompare(prev.earliestTerm) < 0 || (winner.termKey === prev.earliestTerm && (winner.rowNo ?? 0) < prev.earliestRow)) {
      map.set(codeKey, { code: codeKey, earliestTerm: winner.termKey, earliestRow: winner.rowNo ?? 0 });
    }
  }

  const retakeCodes = new Set<string>();
  const hasRetakeSiblingCodes = new Set<string>();
  for (const map of codesByName.values()) {
    const list = [...map.values()];
    if (list.length < 2) continue;
    list.sort((a, b) => a.earliestTerm.localeCompare(b.earliestTerm) || a.earliestRow - b.earliestRow || a.code.localeCompare(b.code));
    hasRetakeSiblingCodes.add(list[0].code);
    for (let i = 1; i < list.length; i++) {
      retakeCodes.add(list[i].code);
    }
  }

  let sumCreditGP = new Decimal(0);
  let sumCreditGPA = new Decimal(0);
  let sumCreditScore = new Decimal(0);
  let sumCreditAvg = new Decimal(0);
  let sumSimpleScore = new Decimal(0);
  let countSimpleAvg = 0;
  let courseCount = 0;
  let retakeCourseCount = 0;

  const rows: TranscriptRow[] = grades.map((g) => {
    const codeKey = g.courseCode || g.courseName;
    const struck = struckMeta.get(g.id);
    const gp = scoreToGradePoint(g.scoreText, g.scoreValue, g.scoreFlag);
    const numScore = scoreToNumeric(g.scoreText, g.scoreValue, g.scoreFlag);
    const credit = new Decimal(g.credit || 0);
    const creditGP = gp !== null && credit.gt(0) ? toNum(round2(gp.times(credit))) : null;

    const isRetake = g.examType === EXAM_TYPES.RETAKE || retakeCodes.has(codeKey);
    const hasRetakeSibling = hasRetakeSiblingCodes.has(codeKey) && !retakeCodes.has(codeKey);

    let countedInGpa = false;
    let countedInAvg = false;
    let excludeReason: string | null = null;

    if (struck) {
      excludeReason = struck.reason;
    } else if (credit.lte(0)) {
      excludeReason = credit.lt(0) ? '学分无效(≤0)' : '学分为0';
    } else if (isEmptyDeferred(g)) {
      excludeReason = '缓考未出成绩，暂不计入';
    } else {
      if (gp !== null) {
        sumCreditGP = sumCreditGP.plus(gp.times(credit));
        sumCreditGPA = sumCreditGPA.plus(credit);
        countedInGpa = true;
      }
      if (numScore !== null) {
        sumCreditScore = sumCreditScore.plus(numScore.times(credit));
        sumCreditAvg = sumCreditAvg.plus(credit);
        sumSimpleScore = sumSimpleScore.plus(numScore);
        countSimpleAvg++;
        countedInAvg = true;
      }
      if (countedInGpa || countedInAvg) courseCount++;
      else excludeReason = `无法识别成绩（${g.scoreText || '空'}）`;
      if (isRetake) retakeCourseCount++;
    }

    return {
      ...g,
      gradePoint: gp !== null ? toNum(round2(gp)) : null,
      creditGradePoint: creditGP,
      numericScore: numScore !== null ? toNum(round2(numScore)) : null,
      transcriptStatus: struck ? 'STRUCK_OUT' : 'ACTIVE',
      struckByGradeId: struck?.byId ?? null,
      struckReason: struck?.reason ?? null,
      isRetake,
      hasRetakeSibling,
      countedInGpa,
      countedInAvg,
      excludeReason,
    };
  });

  // 展示顺序：学期倒序 → 课程编号升序 → 期末原行在前、补考替代行紧随其后（划死与替代直观对照）
  const examOrder = (t: string) => (t === EXAM_TYPES.FINAL ? 0 : t === EXAM_TYPES.MAKEUP ? 1 : 2);
  rows.sort((a, b) => {
    if (a.termKey !== b.termKey) return b.termKey.localeCompare(a.termKey);
    if (a.courseCode !== b.courseCode) return a.courseCode.localeCompare(b.courseCode);
    const ea = examOrder(a.examType);
    const eb = examOrder(b.examType);
    if (ea !== eb) return ea - eb;
    return (a.rowNo ?? 0) - (b.rowNo ?? 0);
  });

  const gpa = sumCreditGPA.gt(0) ? toNum(round2(sumCreditGP.div(sumCreditGPA))) : null;
  const weightedAvg = sumCreditAvg.gt(0) ? toNum(round2(sumCreditScore.div(sumCreditAvg))) : null;
  const simpleAvg = countSimpleAvg > 0 ? toNum(round2(sumSimpleScore.div(countSimpleAvg))) : null;
  const totalCredits = toNum((sumCreditGPA.gte(sumCreditAvg) ? sumCreditGPA : sumCreditAvg).toDecimalPlaces(1, Decimal.ROUND_HALF_UP));

  return {
    rows,
    summary: {
      gpa,
      weightedAvg,
      simpleAvg,
      totalCredits,
      courseCount,
      hasRetake: retakeCourseCount > 0 || hasRetakeSiblingCodes.size > 0,
      retakeCourseCount,
    },
  };
}

export interface RankInputRow {
  studentId: string;
  grade: number;
  classId: string;
  major: string;
  enrollStatus: string;
  gpa: number | null;
  weightedAvg: number | null;
  simpleAvg?: number | null;
}

export interface RankOutput {
  gpaRankGrade: number | null;
  gpaRankClass: number | null;
  gpaRankMajor: number | null;
  avgRankGrade: number | null;
  avgRankClass: number | null;
  avgRankMajor: number | null;
  simpleAvgRankGrade: number | null;
  simpleAvgRankClass: number | null;
  simpleAvgRankMajor: number | null;
}

function denseRankBy<T extends { studentId: string }>(
  items: T[],
  valueOf: (x: T) => number | null,
  assign: (studentId: string, rank: number) => void,
) {
  const valid = items.filter((x) => valueOf(x) !== null && Number.isFinite(valueOf(x)!));
  valid.sort((a, b) => valueOf(b)! - valueOf(a)!);
  let lastVal: number | null = null;
  let rank = 0;
  for (const item of valid) {
    const v = valueOf(item)!;
    if (lastVal === null || v !== lastVal) {
      rank++;
      lastVal = v;
    }
    assign(item.studentId, rank);
  }
}

/** 分别计算 GPA 与均分的年级 / 班级 / 专业 dense rank（仅限 NORMAL 学籍） */
export function rankAcademicSummaries(rows: RankInputRow[]): Map<string, RankOutput> {
  const out = new Map<string, RankOutput>();
  for (const r of rows) {
    out.set(r.studentId, {
      gpaRankGrade: null,
      gpaRankClass: null,
      gpaRankMajor: null,
      avgRankGrade: null,
      avgRankClass: null,
      avgRankMajor: null,
      simpleAvgRankGrade: null,
      simpleAvgRankClass: null,
      simpleAvgRankMajor: null,
    });
  }

  const eligible = rows.filter((r) => r.enrollStatus === 'NORMAL');
  const byGrade = new Map<number, RankInputRow[]>();
  const byClass = new Map<string, RankInputRow[]>();
  const byMajor = new Map<string, RankInputRow[]>();

  for (const r of eligible) {
    const g = byGrade.get(r.grade);
    if (g) g.push(r);
    else byGrade.set(r.grade, [r]);

    const c = byClass.get(r.classId);
    if (c) c.push(r);
    else byClass.set(r.classId, [r]);

    if (r.major) {
      const mk = `${r.grade}|${r.major}`;
      const m = byMajor.get(mk);
      if (m) m.push(r);
      else byMajor.set(mk, [r]);
    }
  }

  for (const list of byGrade.values()) {
    denseRankBy(list, (x) => x.gpa, (id, rank) => { out.get(id)!.gpaRankGrade = rank; });
    denseRankBy(list, (x) => x.weightedAvg, (id, rank) => { out.get(id)!.avgRankGrade = rank; });
    denseRankBy(list, (x) => x.simpleAvg ?? null, (id, rank) => { out.get(id)!.simpleAvgRankGrade = rank; });
  }
  for (const list of byClass.values()) {
    denseRankBy(list, (x) => x.gpa, (id, rank) => { out.get(id)!.gpaRankClass = rank; });
    denseRankBy(list, (x) => x.weightedAvg, (id, rank) => { out.get(id)!.avgRankClass = rank; });
    denseRankBy(list, (x) => x.simpleAvg ?? null, (id, rank) => { out.get(id)!.simpleAvgRankClass = rank; });
  }
  for (const list of byMajor.values()) {
    denseRankBy(list, (x) => x.gpa, (id, rank) => { out.get(id)!.gpaRankMajor = rank; });
    denseRankBy(list, (x) => x.weightedAvg, (id, rank) => { out.get(id)!.avgRankMajor = rank; });
    denseRankBy(list, (x) => x.simpleAvg ?? null, (id, rank) => { out.get(id)!.simpleAvgRankMajor = rank; });
  }

  return out;
}
