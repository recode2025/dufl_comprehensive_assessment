import type { TranscriptPayload, TranscriptRowItem } from '../api';

const FONT = '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif';
const MONO = 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function fmtNum(v: number | null | undefined, digits = 2): string {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return '-';
  return Number(v).toFixed(digits);
}

function fmtRank(rank: number | null | undefined, total: number | null | undefined): string {
  if (rank == null) return '未参与';
  return total ? `第 ${rank} / ${total} 名` : `第 ${rank} 名`;
}

function scoreLabel(r: TranscriptRowItem): string {
  if (r.scoreFlag) return r.scoreText ? `${r.scoreText}(${r.scoreFlag})` : r.scoreFlag;
  return r.scoreText || (r.scoreValue != null ? String(r.scoreValue) : '-');
}

function statusText(r: TranscriptRowItem): string {
  const parts: string[] = [];
  if (r.transcriptStatus === 'STRUCK_OUT') parts.push(r.struckReason || '已划死');
  if (r.isRetake) parts.push('重修');
  if (r.hasRetakeSibling) parts.push('存在重修');
  if (r.replacedByCourseCode) {
    parts.push(
      r.originalScoreFlag || r.originalScoreText
        ? `已替代(原${r.originalScoreFlag || r.originalScoreText})`
        : r.replacedNote || '已替代',
    );
  }
  if (r.transcriptStatus === 'ACTIVE' && r.excludeReason) parts.push(r.excludeReason);
  return parts.join(' · ') || '计入';
}

function ellipsize(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  const str = String(text ?? '');
  if (ctx.measureText(str).width <= maxWidth) return str;
  let out = str;
  while (out.length > 1 && ctx.measureText(`${out}…`).width > maxWidth) out = out.slice(0, -1);
  return `${out}…`;
}

function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const ch of text) {
    const next = line + ch;
    if (ctx.measureText(next).width > maxWidth && line) {
      lines.push(line);
      line = ch;
    } else {
      line = next;
    }
  }
  if (line) lines.push(line);
  return lines;
}

/**
 * 纯 Canvas 渲染非正式电子成绩查询单（2x DPR PNG data URL）。
 * 无第三方依赖，移动端/桌面端离线可用，包含水印、删除线、课程编号及免责声明。
 */
export async function renderTranscriptImage(data: TranscriptPayload): Promise<string> {
  const logo = await loadImage('/favicon-32x32.png');

  const W = 1240;
  const PAD = 48;
  const TABLE_W = W - PAD * 2;
  const ROW_H = 44;
  const HEADER_H = 148;
  const INFO_H = 92;
  const KPI_H = 128;
  const TH_H = 46;
  const DISCLAIMER_H = 122;
  const rows = data.rows;
  const tableH = TH_H + Math.max(1, rows.length) * ROW_H;
  const H = PAD + HEADER_H + INFO_H + 18 + KPI_H + 26 + tableH + 28 + DISCLAIMER_H + PAD;

  // 动态限制画布总像素 <= 1400 万，避免长成绩单在 iOS Safari 上超出 Canvas 上限出现白图
  const dpr = Math.max(1, Math.min(2, Math.sqrt(14_000_000 / (W * H))));
  const canvas = document.createElement('canvas');
  canvas.width = W * dpr;
  canvas.height = H * dpr;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('浏览器不支持生成图片');
  ctx.scale(dpr, dpr);

  // 背景
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, W, H);

  // 顶部深色页眉（与平台 zc-report-hero 风格一致）
  const ink = '#10243e';
  ctx.fillStyle = ink;
  ctx.fillRect(PAD, PAD, TABLE_W, HEADER_H);
  ctx.fillStyle = '#d9bf86';
  ctx.fillRect(PAD, PAD + HEADER_H - 5, TABLE_W, 5);

  if (logo) {
    ctx.drawImage(logo, PAD + 28, PAD + 36, 56, 56);
  }
  const titleX = logo ? PAD + 100 : PAD + 32;
  ctx.fillStyle = 'rgba(255,255,255,0.72)';
  ctx.font = `500 18px ${FONT}`;
  ctx.fillText('大连外国语大学 · 软件学院', titleX, PAD + 56);
  ctx.fillStyle = '#ffffff';
  ctx.font = `700 32px ${FONT}`;
  ctx.fillText('电子成绩查询单（非正式查询专用）', titleX, PAD + 100);

  ctx.textAlign = 'right';
  ctx.fillStyle = '#d9bf86';
  ctx.font = `600 15px ${FONT}`;
  ctx.fillText('无正式法律效力 · 仅限系统内查询', PAD + TABLE_W - 28, PAD + 62);
  ctx.fillStyle = 'rgba(255,255,255,0.68)';
  ctx.font = `400 14px ${FONT}`;
  ctx.fillText(`生成时间：${new Date().toLocaleString('zh-CN')}`, PAD + TABLE_W - 28, PAD + 94);
  ctx.textAlign = 'left';

  // 学生基本信息
  let y = PAD + HEADER_H;
  ctx.fillStyle = '#f6f8fb';
  ctx.fillRect(PAD, y, TABLE_W, INFO_H);
  ctx.strokeStyle = '#e3e8f0';
  ctx.lineWidth = 1;
  ctx.strokeRect(PAD, y, TABLE_W, INFO_H);

  const termLabel = data.termKey === 'ALL' ? '全部已导入学期（累计）' : data.termKey;
  const infoCols = [
    ['姓　名', data.student.name],
    ['学　号', data.student.studentNo],
    ['班　级', data.student.className],
    ['专　业', data.student.major || '-'],
    ['年　级', `${data.student.grade}级`],
    ['统计范围', termLabel],
  ];
  infoCols.forEach(([k, v], i) => {
    const col = i % 3;
    const row = Math.floor(i / 3);
    const ix = PAD + 28 + col * (TABLE_W / 3 - 10);
    const iy = y + 34 + row * 36;
    ctx.fillStyle = '#64748b';
    ctx.font = `400 15px ${FONT}`;
    ctx.fillText(k, ix, iy);
    ctx.fillStyle = '#0f172a';
    ctx.font = `600 16px ${FONT}`;
    ctx.fillText(ellipsize(ctx, v, TABLE_W / 3 - 110), ix + 78, iy);
  });

  // KPI 与排名卡片行（3 张宽卡：GPA / 加权均分 / 算术均分不加权，各含年级/班级/专业排名）
  y += INFO_H + 18;
  const gap = 16;
  const cardW = (TABLE_W - gap * 2) / 3;
  const s = data.summary;
  const cards = [
    {
      label: '实时 GPA（满分 4.00）',
      value: fmtNum(s.gpa),
      sub: `计入 ${s.courseCount} 门 · ${fmtNum(s.totalCredits, 1)} 学分`,
      ranks: `年 ${fmtRank(s.gpaRankGrade, s.totalInGrade)} · 班 ${fmtRank(s.gpaRankClass, s.totalInClass)} · 专 ${fmtRank(s.gpaRankMajor, s.totalInMajor)}`,
      accent: '#2f5aa8',
    },
    {
      label: '加权均分',
      value: fmtNum(s.weightedAvg),
      sub: s.hasRetake ? `含 ${s.retakeCourseCount} 门重修标记` : '无重修标记',
      ranks: `年 ${fmtRank(s.avgRankGrade, s.totalInGrade)} · 班 ${fmtRank(s.avgRankClass, s.totalInClass)} · 专 ${fmtRank(s.avgRankMajor, s.totalInMajor)}`,
      accent: '#b87316',
    },
    {
      label: '算术均分（不加权）',
      value: fmtNum(s.simpleAvg),
      sub: '各计入课程分值等权平均',
      ranks: `年 ${fmtRank(s.simpleAvgRankGrade, s.totalInGrade)} · 班 ${fmtRank(s.simpleAvgRankClass, s.totalInClass)} · 专 ${fmtRank(s.simpleAvgRankMajor, s.totalInMajor)}`,
      accent: '#2e7d5b',
    },
  ];
  cards.forEach((c, idx) => {
    const cx = PAD + idx * (cardW + gap);
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#dbe3ee';
    ctx.lineWidth = 1;
    ctx.fillRect(cx, y, cardW, KPI_H);
    ctx.strokeRect(cx, y, cardW, KPI_H);
    ctx.fillStyle = c.accent;
    ctx.fillRect(cx, y, cardW, 4);

    ctx.fillStyle = '#64748b';
    ctx.font = `500 14px ${FONT}`;
    ctx.fillText(c.label, cx + 18, y + 30);
    ctx.fillStyle = '#0f172a';
    ctx.font = `700 34px ${FONT}`;
    ctx.fillText(ellipsize(ctx, c.value, cardW - 36), cx + 18, y + 72);
    ctx.fillStyle = '#64748b';
    ctx.font = `400 12px ${FONT}`;
    ctx.fillText(ellipsize(ctx, c.sub, cardW - 36), cx + 18, y + 95);
    ctx.fillStyle = '#334155';
    ctx.font = `500 12px ${FONT}`;
    ctx.fillText(ellipsize(ctx, c.ranks, cardW - 36), cx + 18, y + 115);
  });

  // 表格区域
  y += KPI_H + 26;
  const cols: { title: string; w: number; align: CanvasTextAlign }[] = [
    { title: '课程编号', w: 145, align: 'left' },
    { title: '课程名称', w: 265, align: 'left' },
    { title: '学期', w: 120, align: 'center' },
    { title: '学分', w: 68, align: 'right' },
    { title: '考核性质', w: 92, align: 'center' },
    { title: '成绩', w: 100, align: 'right' },
    { title: '绩点', w: 72, align: 'right' },
    { title: '学分绩点', w: 88, align: 'right' },
    { title: '状态说明', w: TABLE_W - (145 + 265 + 120 + 68 + 92 + 100 + 72 + 88), align: 'left' },
  ];

  // 表头
  ctx.fillStyle = '#edf2f7';
  ctx.fillRect(PAD, y, TABLE_W, TH_H);
  ctx.strokeStyle = '#cbd5e1';
  ctx.strokeRect(PAD, y, TABLE_W, TH_H);
  ctx.fillStyle = '#1e293b';
  ctx.font = `600 14px ${FONT}`;
  let cx = PAD;
  cols.forEach((col) => {
    ctx.textAlign = col.align;
    const tx = col.align === 'left' ? cx + 10 : col.align === 'right' ? cx + col.w - 10 : cx + col.w / 2;
    ctx.fillText(col.title, tx, y + 29);
    cx += col.w;
  });

  // 表体（含斜向水印）
  const bodyTop = y + TH_H;
  const bodyH = Math.max(1, rows.length) * ROW_H;
  ctx.save();
  ctx.beginPath();
  ctx.rect(PAD, bodyTop, TABLE_W, bodyH);
  ctx.clip();

  if (rows.length === 0) {
    ctx.fillStyle = '#64748b';
    ctx.textAlign = 'center';
    ctx.font = `400 16px ${FONT}`;
    ctx.fillText('暂无有效课程成绩记录', PAD + TABLE_W / 2, bodyTop + 28);
  }

  rows.forEach((r, idx) => {
    const ry = bodyTop + idx * ROW_H;
    const struck = r.transcriptStatus === 'STRUCK_OUT';
    ctx.fillStyle = struck ? '#f8fafc' : idx % 2 === 1 ? '#fafcff' : '#ffffff';
    ctx.fillRect(PAD, ry, TABLE_W, ROW_H);
    ctx.strokeStyle = '#e2e8f0';
    ctx.beginPath();
    ctx.moveTo(PAD, ry + ROW_H);
    ctx.lineTo(PAD + TABLE_W, ry + ROW_H);
    ctx.stroke();

    const vals = [
      r.courseCode || '-',
      r.courseName || '-',
      r.termKey,
      fmtNum(r.credit, 1),
      r.examType || '期末考试',
      scoreLabel(r),
      struck ? '-' : fmtNum(r.gradePoint),
      struck ? '-' : fmtNum(r.creditGradePoint),
      statusText(r),
    ];

    let colX = PAD;
    cols.forEach((col, ci) => {
      ctx.textAlign = col.align;
      const padX = col.align === 'left' ? colX + 10 : col.align === 'right' ? colX + col.w - 10 : colX + col.w / 2;
      ctx.font = ci === 0 ? `500 13px ${MONO}` : `${ci === 5 ? 600 : 400} 14px ${FONT}`;
      if (struck) ctx.fillStyle = '#94a3b8';
      else if (ci === 8 && r.isRetake) ctx.fillStyle = '#c05621';
      else if (ci === 8 && r.replacedByCourseCode) ctx.fillStyle = '#1b5e96';
      else ctx.fillStyle = '#1e293b';

      const display = ellipsize(ctx, vals[ci], col.w - 18);
      ctx.fillText(display, padX, ry + 28);

      // 老成绩划死效果（贯穿成绩单元格绘制删除线）
      if (struck && (ci === 5 || ci === 1)) {
        const tw = ctx.measureText(display).width;
        const lx = col.align === 'right' ? padX - tw : col.align === 'center' ? padX - tw / 2 : padX;
        ctx.strokeStyle = '#dc2626';
        ctx.lineWidth = ci === 5 ? 2 : 1.2;
        ctx.beginPath();
        ctx.moveTo(lx - 2, ry + 23);
        ctx.lineTo(lx + tw + 2, ry + 23);
        ctx.stroke();
      }
      colX += col.w;
    });
  });

  // 叠加斜向半透明水印
  ctx.translate(W / 2, bodyTop + bodyH / 2);
  ctx.rotate((-18 * Math.PI) / 180);
  ctx.textAlign = 'center';
  ctx.fillStyle = 'rgba(180, 40, 40, 0.08)';
  ctx.font = `700 38px ${FONT}`;
  const stepY = 170;
  for (let wy = -bodyH; wy <= bodyH; wy += stepY) {
    for (let wx = -W; wx <= W; wx += 480) {
      ctx.fillText('查询系统专用 · 无正式法律效力', wx, wy);
    }
  }
  ctx.restore();

  // 表格外框
  ctx.strokeStyle = '#cbd5e1';
  ctx.lineWidth = 1;
  ctx.strokeRect(PAD, y, TABLE_W, tableH);

  // 底部免责声明框
  const dy = y + tableH + 28;
  ctx.fillStyle = '#fff5f5';
  ctx.strokeStyle = '#feb2b2';
  ctx.lineWidth = 1.5;
  ctx.fillRect(PAD, dy, TABLE_W, DISCLAIMER_H);
  ctx.strokeRect(PAD, dy, TABLE_W, DISCLAIMER_H);
  ctx.fillStyle = '#c53030';
  ctx.font = `700 17px ${FONT}`;
  ctx.textAlign = 'center';
  const disclaimerLines = wrapText(ctx, `重要声明：${data.disclaimer}`, TABLE_W - 60);
  disclaimerLines.slice(0, 3).forEach((ln, i) => {
    ctx.fillText(ln, W / 2, dy + 34 + i * 24);
  });
  ctx.fillStyle = '#742a2a';
  ctx.font = `400 13px ${FONT}`;
  ctx.fillText('绩点换算标准：大连外国语大学百分制（90-100→4.0，60≤X<90→0.1X-5，<60→0）及五级制（优4/良3/中2/及格1/不及格0）', W / 2, dy + 106);

  return canvas.toDataURL('image/png');
}
