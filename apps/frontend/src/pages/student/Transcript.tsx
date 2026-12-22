import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  App,
  Button,
  Card,
  Empty,
  Form,
  Grid,
  Input,
  List,
  Modal,
  Select,
  Space,
  Table,
  Tag,
  Tooltip,
  Typography,
  Upload,
} from 'antd';
import {
  BookOutlined,
  CrownOutlined,
  DownloadOutlined,
  ExclamationCircleOutlined,
  FileImageOutlined,
  FileTextOutlined,
  PaperClipOutlined,
  ReadOutlined,
  SwapOutlined,
  TrophyOutlined,
  UploadOutlined,
} from '@ant-design/icons';
import {
  REPLACEMENT_STATUS_LABEL,
  ReplacementStatus,
  TRANSCRIPT_ACK_STATEMENT,
  TRANSCRIPT_DISCLAIMER,
  TRANSCRIPT_FEEDBACK_TITLE,
  TRANSCRIPT_FEEDBACK_URL,
} from '@zc/shared';
import {
  TranscriptPayload,
  TranscriptRowItem,
  downloadFile,
  downloadGpaConversionRules,
  fetchMyReplacements,
  fetchMyTranscript,
  openFileOnline,
  submitGradeReplacement,
  uploadMaterial,
  withdrawGradeReplacement,
} from '../../api';
import { errMsg } from '../../api/client';
import { fileSize, fmtTime } from '../../components/common';
import ConversionRulesModal from '../../components/ConversionRulesModal';
import { renderTranscriptImage } from '../../components/transcriptImage';
import { CountUp } from '../../components/motion';
import { useAuth } from '../../store/auth';

const REP_COLOR: Record<string, string> = {
  PENDING: 'processing',
  APPROVED: 'success',
  REJECTED: 'error',
  WITHDRAWN: 'default',
};

const fmtNum = (v: number | null | undefined, digits = 2) =>
  v !== null && v !== undefined && Number.isFinite(Number(v)) ? Number(v).toFixed(digits) : '-';

const fmtRank = (r: number | null | undefined, total: number | null | undefined) => {
  if (r == null) return '未参与';
  return total ? `第 ${r} / ${total} 名` : `第 ${r} 名`;
};

const semesterLabel = (k: string) => {
  if (k === 'ALL') return '全部学期累计';
  const m = /^(\d{4})-(\d{4})-([12])$/.exec(k);
  return m ? `${m[1]}-${m[2]} 第${m[3] === '1' ? '一' : '二'}学期` : k;
};

const scoreDisplay = (r: TranscriptRowItem) => {
  if (r.scoreFlag) return r.scoreText ? `${r.scoreText}（${r.scoreFlag}）` : r.scoreFlag;
  return r.scoreText || (r.scoreValue != null ? String(r.scoreValue) : '-');
};

/** 渲染课程状态标签（桌面表格与手机卡片共用） */
function RowStatusTags({ r }: { r: TranscriptRowItem }) {
  return (
    <Space size={4} wrap>
      {r.examType === '补考' && <Tag color="orange" style={{ marginInlineEnd: 0 }}>补考</Tag>}
      {r.isRetake && <Tag color="volcano" style={{ marginInlineEnd: 0 }}>重修</Tag>}
      {r.hasRetakeSibling && !r.isRetake && <Tag color="gold" style={{ marginInlineEnd: 0 }}>有重修</Tag>}
      {r.transcriptStatus === 'STRUCK_OUT' && (
        <Tag color="default" style={{ marginInlineEnd: 0 }}>
          {r.struckReason || '已替代划死'}
        </Tag>
      )}
      {r.replacedByCourseCode && (
        <Tooltip
          title={
            r.originalScoreFlag || r.originalScoreText
              ? `原成绩 ${r.originalScoreFlag || r.originalScoreText}；来源 ${r.replacedByTermKey ?? ''} ${r.replacedByCourseCode} ${r.replacedByCourseName ?? ''}${r.replacedNote ? `（${r.replacedNote}）` : ''}`
              : r.replacedNote || `关联原课程 ${r.replacedByTermKey ?? ''} ${r.replacedByCourseCode}`
          }
        >
          <Tag color="blue" style={{ marginInlineEnd: 0 }}>
            已分数替代
          </Tag>
        </Tooltip>
      )}
      {r.transcriptStatus === 'ACTIVE' && r.excludeReason && (
        <Tag color="default" style={{ marginInlineEnd: 0 }}>
          {r.excludeReason}
        </Tag>
      )}
    </Space>
  );
}

/** 学生端：实时成绩单、GPA/均分与三类排名、图片成绩单导出、分数替代申请 */
export default function MyTranscript() {
  const { message, modal } = App.useApp();
  const { user } = useAuth();
  const screens = Grid.useBreakpoint();
  const isDesktop = !!screens.md;

  const ackKey = `zc:transcript-ack:v1:${user?.id ?? 'anon'}`;
  const [ackOpen, setAckOpen] = useState(() => {
    try {
      return localStorage.getItem(ackKey) !== '1';
    } catch {
      return true;
    }
  });
  const [rulesOpen, setRulesOpen] = useState(false);
  const [rulesDownloading, setRulesDownloading] = useState(false);

  const confirmAck = () => {
    try {
      localStorage.setItem(ackKey, '1');
    } catch {
      // 忽略受限环境存储异常，仍放行当前会话阅读
    }
    setAckOpen(false);
  };

  const handleDownloadRules = async () => {
    setRulesDownloading(true);
    try {
      await downloadGpaConversionRules();
    } catch (e) {
      message.error(errMsg(e));
    } finally {
      setRulesDownloading(false);
    }
  };

  const [termKey, setTermKey] = useState<string>('ALL');
  const [data, setData] = useState<TranscriptPayload | null>(null);
  const [allData, setAllData] = useState<TranscriptPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');

  const [requests, setRequests] = useState<any[]>([]);
  const [applyOpen, setApplyOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [proofFile, setProofFile] = useState<{ id: string; uuid: string; originalName: string; ext: string; size: number } | null>(null);
  const [form] = Form.useForm<{ targetGradeId: string; sourceGradeId: string; reason: string }>();

  const [imgOpen, setImgOpen] = useState(false);
  const [imgUrl, setImgUrl] = useState('');
  const [imgLoading, setImgLoading] = useState(false);

  const loadRequests = useCallback(() => {
    fetchMyReplacements().then(setRequests).catch(() => setRequests([]));
  }, []);

  const cacheRef = useRef(new Map<string, TranscriptPayload>());
  const loadTranscript = useCallback(async (term: string, force = false) => {
    if (!force) {
      const hit = cacheRef.current.get(term);
      if (hit) {
        setData(hit);
        setErr('');
        return;
      }
    }
    setLoading(true);
    setErr('');
    try {
      const res = await fetchMyTranscript(term);
      cacheRef.current.set(term, res);
      setData(res);
      if (term === 'ALL') setAllData(res);
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadTranscript(termKey);
  }, [termKey, loadTranscript]);

  useEffect(() => {
    loadRequests();
  }, [loadRequests]);

  // 申请弹窗打开时确保拿到全学期 ACTIVE 课程供选择
  const openApplyModal = async (presetTarget?: string, presetSource?: string) => {
    setApplyOpen(true);
    setProofFile(null);
    form.resetFields();
    if (!allData) {
      try {
        const res = await fetchMyTranscript('ALL');
        cacheRef.current.set('ALL', res);
        setAllData(res);
      } catch (e) {
        message.error(errMsg(e));
      }
    }
    if (presetTarget || presetSource) {
      form.setFieldsValue({ targetGradeId: presetTarget, sourceGradeId: presetSource });
    }
  };

  const courseOptions = useMemo(() => {
    const src = allData ?? data;
    if (!src) return [];
    return src.rows
      .filter((r) => r.transcriptStatus === 'ACTIVE')
      .map((r) => ({
        value: r.id,
        label: `[${r.courseCode}] ${r.courseName} · ${r.termKey} · ${scoreDisplay(r)}${r.isRetake ? '（重修）' : ''}`,
      }));
  }, [allData, data]);

  const handleUploadProof = async (file: File) => {
    setUploading(true);
    try {
      const saved = await uploadMaterial(file);
      setProofFile({
        id: saved.id,
        uuid: saved.uuid,
        originalName: file.name,
        ext: saved.ext,
        size: saved.size,
      });
      message.success('证明材料已上传');
    } catch (e) {
      message.error(errMsg(e));
    } finally {
      setUploading(false);
    }
    return false;
  };

  const handleSubmitReplacement = async () => {
    let values: { targetGradeId: string; sourceGradeId: string; reason: string };
    try {
      values = await form.validateFields();
    } catch {
      return;
    }
    if (values.targetGradeId === values.sourceGradeId) {
      message.warning('原课程与用来替代的新课程不能相同');
      return;
    }
    if (!proofFile) {
      message.warning('请先上传教务处相关证明材料');
      return;
    }
    setSubmitting(true);
    try {
      await submitGradeReplacement({
        targetGradeId: values.targetGradeId,
        sourceGradeId: values.sourceGradeId,
        reason: values.reason.trim(),
        proofFileId: proofFile.id,
      });
      message.success('分数替代申请已提交，等待后台审核');
      setApplyOpen(false);
      loadRequests();
    } catch (e) {
      message.error(errMsg(e));
    } finally {
      setSubmitting(false);
    }
  };

  const handleGenerateImage = async () => {
    if (!data) return;
    setImgLoading(true);
    try {
      const url = await renderTranscriptImage(data);
      setImgUrl(url);
      setImgOpen(true);
    } catch (e) {
      message.error(errMsg(e));
    } finally {
      setImgLoading(false);
    }
  };

  const handleDownloadImage = () => {
    if (!imgUrl || !data) return;
    const a = document.createElement('a');
    a.href = imgUrl;
    a.download = `${data.student.studentNo}_${data.student.name}_电子成绩查询单_${data.termKey}.png`;
    a.click();
  };

  const confirmWithdraw = (id: string) => {
    modal.confirm({
      title: '撤回分数替代申请？',
      content: '撤回后可重新提交。',
      okText: '撤回',
      okButtonProps: { danger: true },
      onOk: async () => {
        try {
          await withdrawGradeReplacement(id);
          message.success('已撤回');
          loadRequests();
        } catch (e) {
          message.error(errMsg(e));
        }
      },
    });
  };

  const terms = useMemo(() => ['ALL', ...(data?.availableTerms ?? [])], [data?.availableTerms]);
  const s = data?.summary;

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      {/* 永久声明与换算规则/反馈入口（顶部必见） */}
      <Alert
        type="warning"
        showIcon
        icon={<ExclamationCircleOutlined />}
        message={<b>{TRANSCRIPT_ACK_STATEMENT}</b>}
        description={
          <Space direction="vertical" size={6} style={{ width: '100%', marginTop: 4 }}>
            <Typography.Text style={{ fontSize: 12 }}>
              如果成绩与学校教务系统成绩单不一致，请填写反馈表单（收到通知后会第一时间处理）：
              <a href={TRANSCRIPT_FEEDBACK_URL} target="_blank" rel="noopener noreferrer" style={{ wordBreak: 'break-all' }}>
                {TRANSCRIPT_FEEDBACK_TITLE}
              </a>
            </Typography.Text>
            <Space wrap size={8}>
              <Button size="small" icon={<BookOutlined />} onClick={() => setRulesOpen(true)}>
                查看 GPA 换算规则
              </Button>
              <Button size="small" icon={<DownloadOutlined />} loading={rulesDownloading} onClick={handleDownloadRules}>
                下载换算证明（.docx）
              </Button>
            </Space>
          </Space>
        }
      />

      {/* 学期切换（复用查分页 zc-sc-batches，手机可横滑） */}
      {data && terms.length > 0 && (
        <nav className="zc-sc-batches" aria-label="选择成绩单统计范围">
          {terms.map((t) => (
            <button
              key={t}
              type="button"
              aria-pressed={t === termKey}
              className={`zc-sc-batch ${t === termKey ? 'active' : ''}`}
              onClick={() => setTermKey(t)}
            >
              <span>{semesterLabel(t)}</span>
              {t === termKey && <b className="zc-num">{fmtNum(s?.gpa)}</b>}
            </button>
          ))}
        </nav>
      )}

      {loading && !data && <Card size="small" loading />}
      {err && !data && (
        <Card size="small">
          <Empty description={err} image={Empty.PRESENTED_IMAGE_SIMPLE} />
        </Card>
      )}

      {data && s && (
        <>
          {/* 顶部深色成绩单概览（复用 zc-report-hero） */}
          <section className="zc-report-hero">
            <div className="zc-report-top">
              <div className="zc-report-main">
                <div className="zc-report-label">实时平均学分绩点（GPA）</div>
                <div className="zc-report-score zc-num">
                  {s.gpa != null ? <CountUp value={s.gpa} /> : '-'}
                </div>
                <div className="zc-report-who">
                  {data.student.className} · {data.student.name}（{data.student.studentNo}）
                </div>
              </div>
              <div className="zc-report-side">
                <div className="zc-report-ranks">
                  <span className="zc-rank-chip gold">
                    <CrownOutlined /> GPA 年级 {fmtRank(s.gpaRankGrade, s.totalInGrade)}
                  </span>
                  <span className="zc-rank-chip">均分 {fmtNum(s.weightedAvg)}</span>
                  <span className="zc-rank-chip">学分 {s.totalCredits}</span>
                </div>
                <div className="zc-report-meta">
                  <span>{semesterLabel(data.termKey)} · 计入 {s.courseCount} 门</span>
                  <span>更新于 {fmtTime(s.updatedAt)}</span>
                </div>
              </div>
            </div>
          </section>

          {/* 均分与三维度排名（复用 zc-dim2-grid / zc-dim2） */}
          <div className="zc-dim2-grid">
            <section className="zc-dim2 academic">
              <div className="zc-dim2-head">
                <span className="zc-dim2-ico"><ReadOutlined /></span>
                <span className="zc-dim2-name">GPA 排名</span>
                <span className="zc-dim2-score zc-num">{fmtNum(s.gpa)}</span>
              </div>
              <div>
                <div className="zc-dim2-row"><span>年级排名</span><b className="zc-num">{fmtRank(s.gpaRankGrade, s.totalInGrade)}</b></div>
                <div className="zc-dim2-row"><span>班级排名</span><b className="zc-num">{fmtRank(s.gpaRankClass, s.totalInClass)}</b></div>
                <div className="zc-dim2-row"><span>专业排名</span><b className="zc-num">{fmtRank(s.gpaRankMajor, s.totalInMajor)}</b></div>
              </div>
            </section>

            <section className="zc-dim2 sports">
              <div className="zc-dim2-head">
                <span className="zc-dim2-ico"><TrophyOutlined /></span>
                <span className="zc-dim2-name">加权均分排名</span>
                <span className="zc-dim2-score zc-num">{fmtNum(s.weightedAvg)}</span>
              </div>
              <div>
                <div className="zc-dim2-row"><span>年级排名</span><b className="zc-num">{fmtRank(s.avgRankGrade, s.totalInGrade)}</b></div>
                <div className="zc-dim2-row"><span>班级排名</span><b className="zc-num">{fmtRank(s.avgRankClass, s.totalInClass)}</b></div>
                <div className="zc-dim2-row"><span>专业排名</span><b className="zc-num">{fmtRank(s.avgRankMajor, s.totalInMajor)}</b></div>
              </div>
            </section>
          </div>

          {/* 重修与分数替代提示 + 申请入口 + 导出图片按钮 */}
          <Alert
            type={s.hasRetake ? 'warning' : 'info'}
            showIcon
            message={
              s.hasRetake
                ? `检测到重修课程（同名不同开课编号会分别计入 GPA 与均分）。如需分数替代，请联系教务处。`
                : '如需办理重修等课程分数替代，请联系教务处并提交相关证明材料。'
            }
            action={
              <Space wrap size={8}>
                <Button size="small" type="primary" icon={<SwapOutlined />} onClick={() => openApplyModal()}>
                  申请分数替代
                </Button>
                <Button size="small" icon={<FileImageOutlined />} loading={imgLoading} onClick={handleGenerateImage}>
                  生成图片成绩单
                </Button>
              </Space>
            }
          />

          {/* 科目成绩明细 */}
          <Card
            size="small"
            className="zc-list-card"
            title={
              <span className="zc-card-title">
                <FileTextOutlined className="zc-card-ticon" /> 课程成绩明细（含课程编号）
              </span>
            }
            extra={
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                补考按原编号替代旧分（已划死）
              </Typography.Text>
            }
          >
            {data.rows.length === 0 ? (
              <Empty description="暂无课程成绩记录" image={Empty.PRESENTED_IMAGE_SIMPLE} />
            ) : isDesktop ? (
              <Table
                size="small"
                rowKey="id"
                pagination={false}
                dataSource={data.rows}
                scroll={{ x: 'max-content' }}
                rowClassName={(r: TranscriptRowItem) => (r.transcriptStatus === 'STRUCK_OUT' ? 'zc-tr-row-struck' : '')}
                columns={[
                  {
                    title: '课程编号',
                    dataIndex: 'courseCode',
                    width: 128,
                    render: (v: string, r: TranscriptRowItem) => (
                      <Typography.Text code className={r.transcriptStatus === 'STRUCK_OUT' ? 'zc-tr-struck' : undefined} style={{ whiteSpace: 'nowrap' }}>
                        {v}
                      </Typography.Text>
                    ),
                  },
                  {
                    title: '课程名称',
                    dataIndex: 'courseName',
                    width: 220,
                    render: (v: string, r: TranscriptRowItem) => (
                      <div className="zc-gr-cell2">
                        <b className={r.transcriptStatus === 'STRUCK_OUT' ? 'zc-tr-struck' : undefined}>{v}</b>
                        <span>{r.termKey} · {r.courseNature || r.courseAttr || '课程'}</span>
                      </div>
                    ),
                  },
                  { title: '学分', dataIndex: 'credit', width: 68, align: 'right', className: 'zc-num', render: (v: number) => fmtNum(v, 1) },
                  { title: '性质', dataIndex: 'examType', width: 84, align: 'center', render: (v: string) => v || '期末考试' },
                  {
                    title: '成绩',
                    width: 120,
                    align: 'right',
                    className: 'zc-num',
                    render: (_, r: TranscriptRowItem) => (
                      <span className={r.transcriptStatus === 'STRUCK_OUT' ? 'zc-tr-struck' : undefined}>
                        <b>{scoreDisplay(r)}</b>
                      </span>
                    ),
                  },
                  {
                    title: '绩点',
                    width: 72,
                    align: 'right',
                    className: 'zc-num',
                    render: (_, r: TranscriptRowItem) => (r.transcriptStatus === 'STRUCK_OUT' ? '-' : fmtNum(r.gradePoint)),
                  },
                  {
                    title: '学分绩点',
                    width: 84,
                    align: 'right',
                    className: 'zc-num',
                    render: (_, r: TranscriptRowItem) => (r.transcriptStatus === 'STRUCK_OUT' ? '-' : fmtNum(r.creditGradePoint)),
                  },
                  {
                    title: '状态标注',
                    width: 180,
                    render: (_, r: TranscriptRowItem) => <RowStatusTags r={r} />,
                  },
                ]}
              />
            ) : (
              <div className="zc-tr-mob-list">
                {data.rows.map((r) => {
                  const struck = r.transcriptStatus === 'STRUCK_OUT';
                  return (
                    <div key={r.id} className={`zc-tr-mob-item ${struck ? 'struck' : ''}`}>
                      <div className="zc-tr-mob-top">
                        <div style={{ minWidth: 0 }}>
                          <div className={struck ? 'zc-tr-struck' : undefined} style={{ fontWeight: 600, fontSize: 14 }}>
                            {r.courseName}
                          </div>
                          <Typography.Text code style={{ fontSize: 11 }}>{r.courseCode}</Typography.Text>
                        </div>
                        <div className={`zc-tr-mob-score zc-num ${struck ? 'zc-tr-struck' : ''}`}>{scoreDisplay(r)}</div>
                      </div>
                      <div className="zc-tr-mob-meta">
                        <span>{r.termKey}</span>
                        <span>{r.examType || '期末考试'}</span>
                        <span>学分 {fmtNum(r.credit, 1)}</span>
                        <span>绩点 {struck ? '-' : fmtNum(r.gradePoint)}</span>
                        <span>学分绩点 {struck ? '-' : fmtNum(r.creditGradePoint)}</span>
                      </div>
                      {(r.isRetake || r.hasRetakeSibling || struck || r.replacedByCourseCode || r.examType === '补考' || r.excludeReason) && (
                        <div style={{ marginTop: 6 }}>
                          <RowStatusTags r={r} />
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            <Typography.Paragraph type="secondary" style={{ fontSize: 12, marginTop: 12, marginBottom: 0 }}>
              {data.disclaimer || TRANSCRIPT_DISCLAIMER}
            </Typography.Paragraph>
          </Card>
        </>
      )}

      {/* 我的分数替代申请 */}
      <Card
        size="small"
        className="zc-list-card"
        title={
          <span className="zc-card-title">
            <SwapOutlined className="zc-card-ticon" /> 我的分数替代申请
          </span>
        }
        extra={
          <Button size="small" onClick={() => openApplyModal()}>
            发起申请
          </Button>
        }
      >
        {requests.length === 0 ? (
          <Empty description="暂无分数替代申请记录" image={Empty.PRESENTED_IMAGE_SIMPLE} />
        ) : (
          <List
            size="small"
            dataSource={requests}
            renderItem={(req) => {
              const t = req.targetSnapshot ?? {};
              const src = req.sourceSnapshot ?? {};
              return (
                <List.Item
                  actions={[
                    ...(req.proofFile
                      ? [
                          <Button
                            key="dl"
                            type="link"
                            size="small"
                            icon={<PaperClipOutlined />}
                            onClick={() => openFileOnline(req.proofFile.uuid, req.proofFile.ext).catch(() => downloadFile(req.proofFile.uuid, req.proofFile.originalName))}
                          >
                            证明
                          </Button>,
                        ]
                      : []),
                    ...(req.status === ReplacementStatus.PENDING
                      ? [
                          <Button key="wd" type="link" danger size="small" onClick={() => confirmWithdraw(req.id)}>
                            撤回
                          </Button>,
                        ]
                      : []),
                  ]}
                >
                  <List.Item.Meta
                    title={
                      <Space size={6} wrap>
                        <Tag color={REP_COLOR[req.status] ?? 'default'}>
                          {REPLACEMENT_STATUS_LABEL[req.status as ReplacementStatus] ?? req.status}
                        </Tag>
                        <span>
                          {t.courseName}（{t.courseCode}：{t.scoreFlag || t.scoreText || '-'}）
                          {' ← '}
                          {src.courseName}（{src.courseCode}：{src.scoreFlag || src.scoreText || '-'}）
                        </span>
                      </Space>
                    }
                    description={
                      <Space direction="vertical" size={2} style={{ width: '100%' }}>
                        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                          申请原因：{req.reason} · {fmtTime(req.createdAt)}
                        </Typography.Text>
                        {req.reviewNote && (
                          <Typography.Text style={{ fontSize: 12 }}>
                            审核意见：{req.reviewNote}（{req.reviewerName || '管理员'}）
                          </Typography.Text>
                        )}
                      </Space>
                    }
                  />
                </List.Item>
              );
            }}
          />
        )}
      </Card>

      {/* 申请分数替代弹窗（手机适配全宽） */}
      <Modal
        title="申请课程分数替代"
        open={applyOpen}
        width="min(560px, 100vw)"
        onCancel={() => setApplyOpen(false)}
        onOk={handleSubmitReplacement}
        confirmLoading={submitting}
        okText="提交申请"
      >
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 12 }}
          message="请联系教务处开具分数替代证明材料后上传。后台审核通过后自动完成替换，并重新计算实时 GPA、均分与排名。"
        />

        {!!(allData?.retakePairs?.length) && (
          <div style={{ marginBottom: 12 }}>
            <Typography.Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 6 }}>
              检测到同名不同开课编号课程，点击快捷填入：
            </Typography.Text>
            <Space size={6} wrap>
              {allData.retakePairs.map((pair, idx) => {
                if (pair.length < 2) return null;
                const sorted = [...pair].sort((a, b) => a.termKey.localeCompare(b.termKey));
                return (
                  <Tag
                    key={idx}
                    color="orange"
                    style={{ cursor: 'pointer' }}
                    onClick={() => form.setFieldsValue({ targetGradeId: sorted[0].id, sourceGradeId: sorted[sorted.length - 1].id })}
                  >
                    {sorted[0].courseName}：{sorted[0].courseCode}({sorted[0].scoreText}) ← {sorted[sorted.length - 1].courseCode}({sorted[sorted.length - 1].scoreText})
                  </Tag>
                );
              })}
            </Space>
          </div>
        )}

        <Form form={form} layout="vertical">
          <Form.Item name="targetGradeId" label="原课程（被替代）" rules={[{ required: true, message: '请选择原课程' }]}>
            <Select showSearch optionFilterProp="label" placeholder="选择原课程（显示课程编号与学期）" options={courseOptions} />
          </Form.Item>
          <Form.Item name="sourceGradeId" label="用来替代的新课程（重修/对应课程）" rules={[{ required: true, message: '请选择替代课程' }]}>
            <Select showSearch optionFilterProp="label" placeholder="选择新课程（显示课程编号与学期）" options={courseOptions} />
          </Form.Item>
          <Form.Item name="reason" label="替代原因说明" rules={[{ required: true, min: 5, message: '请填写至少 5 个字的替代原因' }]}>
            <Input.TextArea rows={3} maxLength={1000} showCount placeholder="如：原课程挂科后重修，经教务处同意申请分数替代" />
          </Form.Item>
          <Form.Item label="教务处证明材料（必传）" required>
            <Space direction="vertical" style={{ width: '100%' }}>
              <Upload
                accept=".pdf,.jpg,.jpeg,.png,.webp"
                maxCount={1}
                showUploadList={false}
                beforeUpload={handleUploadProof}
              >
                <Button icon={<UploadOutlined />} loading={uploading}>
                  {proofFile ? '重新上传证明材料' : '上传 PDF / 图片证明材料'}
                </Button>
              </Upload>
              {proofFile && (
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  <PaperClipOutlined /> {proofFile.originalName}（{fileSize(proofFile.size)}）
                </Typography.Text>
              )}
            </Space>
          </Form.Item>
        </Form>
      </Modal>

      {/* 图片成绩单预览弹窗 */}
      <Modal
        title="电子成绩查询单（非正式）"
        open={imgOpen}
        width="min(860px, 100vw)"
        onCancel={() => setImgOpen(false)}
        footer={[
          <Button key="close" onClick={() => setImgOpen(false)}>关闭</Button>,
          <Button key="dl" type="primary" icon={<DownloadOutlined />} onClick={handleDownloadImage}>
            下载图片
          </Button>,
        ]}
      >
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 12 }}
          message={data?.disclaimer || TRANSCRIPT_DISCLAIMER}
        />
        {imgUrl && (
          <div style={{ maxHeight: '65vh', overflow: 'auto', border: '1px solid var(--zc-line)', borderRadius: 8 }}>
            <img src={imgUrl} alt="电子成绩查询单预览" style={{ width: '100%', display: 'block' }} />
          </div>
        )}
        <Typography.Text type="secondary" style={{ display: 'block', marginTop: 8, fontSize: 12 }}>
          手机端可直接长按图片保存，或点击「下载图片」。
        </Typography.Text>
      </Modal>

      {/* 首次进入必读确认声明 */}
      <Modal
        title="重要声明（请阅读后确认）"
        open={ackOpen}
        width="min(520px, 100vw)"
        closable={false}
        maskClosable={false}
        keyboard={false}
        footer={[
          <Button key="ack" type="primary" block onClick={confirmAck}>
            我已阅读并知晓
          </Button>,
        ]}
      >
        <Space direction="vertical" size="middle" style={{ width: '100%' }}>
          <Alert type="warning" showIcon message={<b>{TRANSCRIPT_ACK_STATEMENT}</b>} />
          <Typography.Paragraph style={{ marginBottom: 0, fontSize: 13 }}>
            此成绩单没有法律效力，为查询系统专用；正规官方成绩单请到教务处或学校自助打印机打印。
          </Typography.Paragraph>
          <Typography.Paragraph style={{ marginBottom: 0, fontSize: 13 }}>
            如成绩与学校成绩单系统不一致，请填写反馈表单（收到通知后会第一时间处理）：
            <br />
            <a href={TRANSCRIPT_FEEDBACK_URL} target="_blank" rel="noopener noreferrer" style={{ wordBreak: 'break-all' }}>
              {TRANSCRIPT_FEEDBACK_TITLE}
            </a>
          </Typography.Paragraph>
          <Space wrap size={8}>
            <Button size="small" icon={<BookOutlined />} onClick={() => setRulesOpen(true)}>
              查看换算规则
            </Button>
            <Button size="small" icon={<DownloadOutlined />} loading={rulesDownloading} onClick={handleDownloadRules}>
              下载换算证明（.docx）
            </Button>
          </Space>
        </Space>
      </Modal>

      <ConversionRulesModal open={rulesOpen} onClose={() => setRulesOpen(false)} />
    </Space>
  );
}
