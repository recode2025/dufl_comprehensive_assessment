import {
  TranscriptGradeInput,
  buildTranscript,
  rankAcademicSummaries,
  scoreToGradePoint,
} from '../src/modules/calc/gpa';

const row = (o: Partial<TranscriptGradeInput> & { id: string; courseCode: string; courseName: string }): TranscriptGradeInput => ({
  termKey: '2025-2026-1',
  courseNature: '专业必修课',
  courseAttr: '必修',
  credit: 2,
  scoreText: '80',
  scoreValue: 80,
  scoreFlag: '',
  examType: '期末考试',
  rowNo: 1,
  ...o,
});

describe('GPA / 均分 / 成绩单与排名（大外换算证明口径）', () => {
  test('表1 百分制绩点换算边界', () => {
    expect(scoreToGradePoint('100', 100, '')?.toNumber()).toBe(4);
    expect(scoreToGradePoint('90', 90, '')?.toNumber()).toBe(4);
    expect(scoreToGradePoint('89.9', 89.9, '')?.toNumber()).toBeCloseTo(3.99, 6);
    expect(scoreToGradePoint('85', 85, '')?.toNumber()).toBeCloseTo(3.5, 6);
    expect(scoreToGradePoint('60', 60, '')?.toNumber()).toBeCloseTo(1, 6);
    expect(scoreToGradePoint('59.9', 59.9, '')?.toNumber()).toBe(0);
    expect(scoreToGradePoint('0', 0, '')?.toNumber()).toBe(0);
  });

  test('表2 五级制绩点换算优先于库内预折算数值（避免 良=85 被误算为 3.5）', () => {
    expect(scoreToGradePoint('优秀', 95, '')?.toNumber()).toBe(4);
    expect(scoreToGradePoint('优', 95, '')?.toNumber()).toBe(4);
    expect(scoreToGradePoint('A', 95, '')?.toNumber()).toBe(4);
    expect(scoreToGradePoint('良好', 85, '')?.toNumber()).toBe(3);
    expect(scoreToGradePoint('良', 85, '')?.toNumber()).toBe(3);
    expect(scoreToGradePoint('B', 85, '')?.toNumber()).toBe(3);
    expect(scoreToGradePoint('中等', 75, '')?.toNumber()).toBe(2);
    expect(scoreToGradePoint('中', 75, '')?.toNumber()).toBe(2);
    expect(scoreToGradePoint('C', 75, '')?.toNumber()).toBe(2);
    expect(scoreToGradePoint('及格', 65, '')?.toNumber()).toBe(1);
    expect(scoreToGradePoint('D', 65, '')?.toNumber()).toBe(1);
    expect(scoreToGradePoint('不及格', 55, '')?.toNumber()).toBe(0);
    expect(scoreToGradePoint('F', 55, '')?.toNumber()).toBe(0);
    // 非五级制「合格」按正常数值 85 折算
    expect(scoreToGradePoint('合格', 85, '')?.toNumber()).toBeCloseTo(3.5, 6);
  });

  test('同开课编号补考替代原分数（原行划死不计入），公选课正常计入', () => {
    const tr = buildTranscript([
      row({ id: 'f1', courseCode: 'JA101', courseName: '基础日语1', credit: 4, scoreText: '45', scoreValue: 45, examType: '期末考试', rowNo: 1 }),
      row({ id: 'm1', courseCode: 'JA101', courseName: '基础日语1', credit: 4, scoreText: '62', scoreValue: 62, examType: '补考', makeupTerm: '2025-2026-2', rowNo: 2 }),
      row({ id: 'e1', courseCode: 'PUB01', courseName: '通识选修', credit: 2, scoreText: '90', scoreValue: 90, courseNature: '公共选修课', courseAttr: '公选', isPublicElective: true, rowNo: 3 }),
    ]);
    const f1 = tr.rows.find((r) => r.id === 'f1')!;
    const m1 = tr.rows.find((r) => r.id === 'm1')!;
    expect(f1.transcriptStatus).toBe('STRUCK_OUT');
    expect(f1.struckReason).toBe('已被补考替代');
    expect(m1.transcriptStatus).toBe('ACTIVE');
    // GPA = (1.2*4 + 4.0*2) / (4 + 2) = 12.8 / 6 = 2.1333 -> 2.13
    expect(tr.summary.gpa).toBe(2.13);
    // 加权均分 = (62*4 + 90*2) / 6 = 428 / 6 = 71.3333 -> 71.33
    expect(tr.summary.weightedAvg).toBe(71.33);
    // 算术均分（不加权）= (62 + 90) / 2 = 76
    expect(tr.summary.simpleAvg).toBe(76);
    expect(tr.summary.totalCredits).toBe(6);
    expect(tr.summary.courseCount).toBe(2);
  });

  test('缺考/取消考试资格按 0 分计入分母；空缓考占位不划死已有分数', () => {
    const tr = buildTranscript([
      row({ id: 'a1', courseCode: 'C1', courseName: '高数', credit: 2, scoreText: '', scoreValue: null, scoreFlag: '缺考' }),
      row({ id: 'b1', courseCode: 'C2', courseName: '线代', credit: 2, scoreText: '80', scoreValue: 80 }),
      row({ id: 'b2', courseCode: 'C2', courseName: '线代', credit: 2, scoreText: '', scoreValue: null, scoreFlag: '缓考', examType: '补考' }),
      row({ id: 'd1', courseCode: 'C3', courseName: '物理', credit: 2, scoreText: '', scoreValue: null, scoreFlag: '缓考' }),
    ]);
    expect(tr.rows.find((r) => r.id === 'b1')!.transcriptStatus).toBe('ACTIVE');
    expect(tr.rows.find((r) => r.id === 'd1')!.countedInGpa).toBe(false);
    // 计入 C1(0, 2学分) + C2(80/3.0, 2学分)
    expect(tr.summary.gpa).toBe(1.5);
    expect(tr.summary.weightedAvg).toBe(40);
    expect(tr.summary.totalCredits).toBe(4);
  });

  test('同课程名不同开课编号标注为重修，两条均计入 GPA 与均分', () => {
    const tr = buildTranscript([
      row({ id: 'old', termKey: '2025-2026-1', courseCode: 'MA101', courseName: '高等数学（一）', credit: 4, scoreText: '50', scoreValue: 50 }),
      row({ id: 'new', termKey: '2026-2027-1', courseCode: 'MA101R', courseName: '高等数学(一)', credit: 4, scoreText: '80', scoreValue: 80, examType: '期末考试' }),
    ]);
    expect(tr.summary.hasRetake).toBe(true);
    expect(tr.rows.find((r) => r.id === 'old')!.hasRetakeSibling).toBe(true);
    expect(tr.rows.find((r) => r.id === 'new')!.isRetake).toBe(true);
    expect(tr.summary.courseCount).toBe(2);
    expect(tr.summary.totalCredits).toBe(8);
    expect(tr.summary.gpa).toBe(1.5); // (0*4 + 3.0*4) / 8
    expect(tr.summary.weightedAvg).toBe(65); // (50*4 + 80*4) / 8
  });

  test('体育与健康跨学期不同编号不误标为重修；显式「重修」性质仍正常标注', () => {
    const tr = buildTranscript([
      row({ id: 'pe1', termKey: '2025-2026-1', courseCode: 'PE1201', courseName: '体育与健康', credit: 1, scoreText: '61', scoreValue: 61 }),
      row({ id: 'pe2', termKey: '2025-2026-2', courseCode: 'PE1202', courseName: '体育与健康', credit: 1, scoreText: '87', scoreValue: 87 }),
    ]);
    expect(tr.summary.hasRetake).toBe(false);
    expect(tr.rows.every((r) => !r.isRetake && !r.hasRetakeSibling)).toBe(true);

    const explicitRetake = buildTranscript([
      row({ id: 'pe3', termKey: '2025-2026-2', courseCode: 'PE1201R', courseName: '体育与健康', credit: 1, scoreText: '75', scoreValue: 75, examType: '重修' }),
    ]);
    expect(explicitRetake.summary.hasRetake).toBe(true);
    expect(explicitRetake.rows[0].isRetake).toBe(true);
  });

  test('跨学期同编号常规课程（如 体育-特长1 JW0349）各自保留计入，不互划死', () => {
    const tr = buildTranscript([
      row({ id: 'sp1', termKey: '2025-2026-1', courseCode: 'JW0349', courseName: '体育-特长1', credit: 1, scoreText: '95', scoreValue: 95 }),
      row({ id: 'sp2', termKey: '2025-2026-2', courseCode: 'JW0349', courseName: '体育-特长1', credit: 1, scoreText: '97', scoreValue: 97 }),
    ]);
    expect(tr.rows.every((r) => r.transcriptStatus === 'ACTIVE')).toBe(true);
    expect(tr.summary.courseCount).toBe(2);
    expect(tr.summary.totalCredits).toBe(2);
    expect(tr.summary.hasRetake).toBe(false);
  });

  test('已审批分数替代（replacedAt）优先级高于旧补考/期末行', () => {
    const tr = buildTranscript([
      row({ id: 'f', courseCode: 'CS101', courseName: '数据结构', credit: 4, scoreText: '40', scoreValue: 40, examType: '期末考试' }),
      row({ id: 'm', courseCode: 'CS101', courseName: '数据结构', credit: 4, scoreText: '60', scoreValue: 60, examType: '补考', replacedAt: new Date('2026-10-01') }),
    ]);
    expect(tr.rows.find((r) => r.id === 'f')!.transcriptStatus).toBe('STRUCK_OUT');
    expect(tr.rows.find((r) => r.id === 'f')!.struckReason).toBe('已被分数替代');
    expect(tr.rows.find((r) => r.id === 'm')!.transcriptStatus).toBe('ACTIVE');
  });

  test('GPA、加权均分与算术均分分别按年级 / 班级 / 专业做 dense rank（排除非 NORMAL 学籍）', () => {
    const ranks = rankAcademicSummaries([
      { studentId: 's1', grade: 2025, classId: 'c1', major: '软件工程', enrollStatus: 'NORMAL', gpa: 3.5, weightedAvg: 82, simpleAvg: 89 },
      { studentId: 's2', grade: 2025, classId: 'c1', major: '软件工程', enrollStatus: 'NORMAL', gpa: 3.5, weightedAvg: 88, simpleAvg: 84 },
      { studentId: 's3', grade: 2025, classId: 'c2', major: '软件工程', enrollStatus: 'NORMAL', gpa: 3.8, weightedAvg: 85, simpleAvg: 89 },
      { studentId: 's4', grade: 2025, classId: 'c2', major: '大数据', enrollStatus: 'SUSPENDED', gpa: 4.0, weightedAvg: 95, simpleAvg: 98 },
    ]);
    expect(ranks.get('s3')!.gpaRankGrade).toBe(1);
    expect(ranks.get('s1')!.gpaRankGrade).toBe(2);
    expect(ranks.get('s2')!.gpaRankGrade).toBe(2);
    expect(ranks.get('s2')!.avgRankGrade).toBe(1);
    expect(ranks.get('s3')!.avgRankGrade).toBe(2);
    expect(ranks.get('s1')!.avgRankGrade).toBe(3);
    expect(ranks.get('s1')!.simpleAvgRankGrade).toBe(1);
    expect(ranks.get('s3')!.simpleAvgRankGrade).toBe(1);
    expect(ranks.get('s2')!.simpleAvgRankGrade).toBe(2);
    expect(ranks.get('s1')!.simpleAvgRankClass).toBe(1);
    expect(ranks.get('s2')!.simpleAvgRankMajor).toBe(2);
    expect(ranks.get('s1')!.gpaRankClass).toBe(1);
    expect(ranks.get('s2')!.gpaRankMajor).toBe(2);
    expect(ranks.get('s4')!.gpaRankGrade).toBeNull();
    expect(ranks.get('s4')!.avgRankGrade).toBeNull();
    expect(ranks.get('s4')!.simpleAvgRankGrade).toBeNull();
  });
});
