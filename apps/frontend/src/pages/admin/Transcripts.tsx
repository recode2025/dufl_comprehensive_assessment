import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  App,
  Badge,
  Button,
  Card,
  Checkbox,
  Descriptions,
  Drawer,
  Empty,
  Grid,
  Input,
  Modal,
  Pagination,
  Radio,
  Select,
  Space,
  Table,
  Tabs,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import {
  BookOutlined,
  DeleteOutlined,
  DownloadOutlined,
  FileImageOutlined,
  PaperClipOutlined,
  ReloadOutlined,
  RollbackOutlined,
  SwapOutlined,
  SyncOutlined,
} from '@ant-design/icons';
import {
  REPLACEMENT_MODE_LABEL,
  REPLACEMENT_STATUS_LABEL,
  ReplacementMode,
  ReplacementStatus,
  TRANSCRIPT_ACK_STATEMENT,
  TRANSCRIPT_DISCLAIMER,
  TRANSCRIPT_FEEDBACK_TITLE,
  TRANSCRIPT_FEEDBACK_URL,
} from '@zc/shared';
import {
  TranscriptPayload,
  TranscriptRowItem,
  deleteManageGrade,
  downloadFile,
  downloadGpaConversionRules,
  fetchClasses,
  fetchGradeEditLogs,
  fetchGradeReplacements,
  fetchManageGrades,
  fetchStudentTranscript,
  fetchStudents,
  openFileOnline,
  rebuildAcademicSummary,
  replaceManageGrade,
  restoreGradeEditLog,
  reviewGradeReplacement,
} from '../../api';
import { errMsg } from '../../api/client';
import { fmtTime } from '../../components/common';
import ConversionRulesModal from '../../components/ConversionRulesModal';
import { renderTranscriptImage } from '../../components/transcriptImage';
import { useAuth } from '../../store/auth';

const REP_COLOR: Record<string, string> = {
  PENDING: 'processing',
  APPROVED: 'success',
  REJECTED: 'error',
  WITHDRAWN: 'default',
};

const ACTION_TAG: Record<string, { color: string; text: string }> = {
  REPLACE: { color: 'blue', text: '分数替代' },
  DELETE: { color: 'red', text: '删除归档' },
  RESTORE: { color: 'green', text: '已恢复' },
};

const fmtNum = (v: number | null | undefined, d = 2) =>
  v !== null && v !== undefined && Number.isFinite(Number(v)) ? Number(v).toFixed(d) : '-';

const fmtRank = (r: number | null | undefined, total?: number | null) => {
  if (r == null) return '-';
  return total ? `${r}/${total}` : String(r);
};

const snapScore = (s: any) => (s?.scoreFlag ? `${s.scoreText ? `${s.scoreText}(${s.scoreFlag})` : s.scoreFlag}` : s?.scoreText || s?.scoreValue || '-');

/** 管理端：成绩单管理与分数替代审核（复用既有 zc-gr-* / zc-list-card 样式，适配手机端） */
export default function TranscriptsAdmin() {
  const { message, modal } = App.useApp();
  const isSuper = useAuth().user?.role === 'SUPER_ADMIN';
  const [tab, setTab] = useState('review');
  const [pendingCount, setPendingCount] = useState(0);
  const [rebuilding, setRebuilding] = useState(false);
  const [rulesOpen, setRulesOpen] = useState(false);

  const handleRebuild = () => {
    modal.confirm({
      title: '重建全量 GPA / 均分排名索引？',
      content: '会重新汇总所有有效课程成绩并刷新学生实时 GPA、加权均分及年级/班级/专业排名，不会改动任何已发布的综测快照。',
      okText: '立即重建',
      onOk: async () => {
        setRebuilding(true);
        try {
          const r = await rebuildAcademicSummary();
          message.success(`重建完成：${r.students} 名学生，${r.terms.length} 个统计范围，${r.rows} 条汇总记录`);
        } catch (e) {
          message.error(errMsg(e));
        } finally {
          setRebuilding(false);
        }
      },
    });
  };

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <section className="zc-gr-head">
        <div className="zc-gr-batch" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 2 }}>
          <b style={{ fontSize: 15 }}>成绩单编辑与分数替代审核</b>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {TRANSCRIPT_ACK_STATEMENT} 编辑、替换、删除自动留存备份且不改动已发布综测快照。
          </Typography.Text>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            不一致反馈表单：
            <a href={TRANSCRIPT_FEEDBACK_URL} target="_blank" rel="noopener noreferrer">
              {TRANSCRIPT_FEEDBACK_TITLE}
            </a>
          </Typography.Text>
        </div>
        <Space wrap>
          <Button icon={<BookOutlined />} onClick={() => setRulesOpen(true)}>
            换算规则
          </Button>
          <Button icon={<DownloadOutlined />} onClick={() => downloadGpaConversionRules().catch((e) => message.error(errMsg(e)))}>
            下载证明
          </Button>
          {isSuper && (
            <Button icon={<SyncOutlined spin={rebuilding} />} loading={rebuilding} onClick={handleRebuild}>
              重建 GPA/均分排名
            </Button>
          )}
        </Space>
      </section>

      <ConversionRulesModal open={rulesOpen} onClose={() => setRulesOpen(false)} />

      <Tabs
        activeKey={tab}
        onChange={setTab}
        items={[
          {
            key: 'review',
            label: (
              <span className="zc-gr-tab">
                替代申请审核
                {pendingCount > 0 && <Badge count={pendingCount} size="small" overflowCount={999} />}
              </span>
            ),
            children: <ReplacementReviewTab onPendingCount={setPendingCount} />,
          },
          { key: 'student', label: '单生查改成绩单', children: <StudentTranscriptTab /> },
          { key: 'all', label: '全量成绩条目', children: <ManageListTab /> },
          { key: 'logs', label: '变更/备份记录', children: <EditLogsTab /> },
        ]}
      />
    </Space>
  );
}

// ===================================================================== 替代申请审核

function ReplacementReviewTab({ onPendingCount }: { onPendingCount: (n: number) => void }) {
  const { message } = App.useApp();
  const isDesktop = !!Grid.useBreakpoint().md;
  const [status, setStatus] = useState<string | undefined>(ReplacementStatus.PENDING);
  const [keyword, setKeyword] = useState('');
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [items, setItems] = useState<any[]>([]);
  const [total, setTotal] = useState(0);

  const [active, setActive] = useState<any | null>(null);
  const [mode, setMode] = useState<ReplacementMode>(ReplacementMode.UPDATE_TARGET_DELETE_SOURCE);
  const [reviewNote, setReviewNote] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const load = useCallback(() => {
    setLoading(true);
    fetchGradeReplacements({ status, keyword: keyword.trim() || undefined, page, pageSize: 20 })
      .then((r) => {
        setItems(r.items);
        setTotal(r.total);
        onPendingCount(r.pendingCount ?? 0);
      })
      .catch((e) => message.error(errMsg(e)))
      .finally(() => setLoading(false));
  }, [status, keyword, page, message, onPendingCount]);

  useEffect(load, [load]);

  const openReview = (row: any) => {
    setActive(row);
    setMode(row.mode || ReplacementMode.UPDATE_TARGET_DELETE_SOURCE);
    setReviewNote(row.reviewNote || '');
  };

  const doReview = async (action: 'APPROVE' | 'REJECT') => {
    if (!active) return;
    setSubmitting(true);
    try {
      await reviewGradeReplacement(active.id, {
        action,
        mode,
        reviewNote: reviewNote.trim() || undefined,
      });
      message.success(action === 'APPROVE' ? '已审核通过并完成替代' : '已驳回申请');
      setActive(null);
      load();
    } catch (e) {
      message.error(errMsg(e));
    } finally {
      setSubmitting(false);
    }
  };

  const previewProof = (f: any) => {
    openFileOnline(f.uuid, f.ext).catch(() => downloadFile(f.uuid, f.originalName));
  };

  return (
    <Card size="small" className="zc-list-card">
      <div className="zc-gr-toolbar">
        <Space wrap>
          <Select
            style={{ width: 130 }}
            allowClear
            placeholder="全部状态"
            value={status}
            onChange={(v) => { setStatus(v); setPage(1); }}
            options={Object.entries(REPLACEMENT_STATUS_LABEL).map(([value, label]) => ({ value, label }))}
          />
          <Input.Search
            allowClear
            placeholder="搜学号 / 姓名"
            style={{ width: 190 }}
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            onSearch={() => setPage(1)}
          />
          <Button icon={<ReloadOutlined />} onClick={load}>刷新</Button>
        </Space>
      </div>

      {isDesktop ? (
        <Table
          size="small"
          rowKey="id"
          loading={loading}
          dataSource={items}
          scroll={{ x: 'max-content' }}
          pagination={{ current: page, pageSize: 20, total, onChange: setPage, showSizeChanger: false, showTotal: (n) => `共 ${n} 条` }}
          locale={{ emptyText: <Empty description="暂无替代申请" image={Empty.PRESENTED_IMAGE_SIMPLE} /> }}
          columns={[
            {
              title: '学生',
              width: 170,
              render: (_, r: any) => (
                <div className="zc-gr-cell2">
                  <b>{r.student?.name}</b>
                  <span>{r.student?.studentNo} · {r.student?.className}</span>
                </div>
              ),
            },
            {
              title: '原课程（被替代）',
              width: 220,
              render: (_, r: any) => {
                const t = r.targetSnapshot ?? {};
                return (
                  <div className="zc-gr-cell2">
                    <b>{t.courseName} · <span className="zc-num">{snapScore(t)}</span></b>
                    <span>{t.courseCode} · {t.termKey}</span>
                  </div>
                );
              },
            },
            {
              title: '替代课程（新）',
              width: 220,
              render: (_, r: any) => {
                const s = r.sourceSnapshot ?? {};
                return (
                  <div className="zc-gr-cell2">
                    <b>{s.courseName} · <span className="zc-num">{snapScore(s)}</span></b>
                    <span>{s.courseCode} · {s.termKey}</span>
                  </div>
                );
              },
            },
            {
              title: '证明',
              width: 84,
              render: (_, r: any) =>
                r.proofFile ? (
                  <Button type="link" size="small" icon={<PaperClipOutlined />} onClick={() => previewProof(r.proofFile)}>
                    查看
                  </Button>
                ) : '-',
            },
            {
              title: '状态',
              dataIndex: 'status',
              width: 90,
              render: (st: string) => <Tag color={REP_COLOR[st]}>{REPLACEMENT_STATUS_LABEL[st as ReplacementStatus] ?? st}</Tag>,
            },
            { title: '提交时间', dataIndex: 'createdAt', width: 145, render: (t: string) => fmtTime(t) },
            {
              title: '操作',
              width: 96,
              fixed: 'right',
              render: (_, r: any) => (
                <Button size="small" type={r.status === ReplacementStatus.PENDING ? 'primary' : 'link'} onClick={() => openReview(r)}>
                  {r.status === ReplacementStatus.PENDING ? '审核' : '详情'}
                </Button>
              ),
            },
          ]}
        />
      ) : (
        <Space direction="vertical" size="small" style={{ width: '100%' }}>
          <div className="zc-tr-mob-list">
            {items.length === 0 ? (
              <Empty description="暂无替代申请" image={Empty.PRESENTED_IMAGE_SIMPLE} />
            ) : (
              items.map((r) => {
                const t = r.targetSnapshot ?? {};
                const s = r.sourceSnapshot ?? {};
                return (
                  <div key={r.id} className="zc-tr-mob-item">
                    <div className="zc-tr-mob-top">
                      <div>
                        <b>{r.student?.name}</b>
                        <Typography.Text type="secondary" style={{ fontSize: 12, marginLeft: 6 }}>{r.student?.studentNo}</Typography.Text>
                      </div>
                      <Tag color={REP_COLOR[r.status]}>{REPLACEMENT_STATUS_LABEL[r.status as ReplacementStatus] ?? r.status}</Tag>
                    </div>
                    <div className="zc-tr-mob-meta" style={{ flexDirection: 'column', gap: 2 }}>
                      <span>原：{t.courseCode} {t.courseName}（{snapScore(t)}）</span>
                      <span>新：{s.courseCode} {s.courseName}（{snapScore(s)}）</span>
                    </div>
                    <div style={{ marginTop: 8, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      {r.proofFile ? (
                        <Button size="small" type="link" icon={<PaperClipOutlined />} onClick={() => previewProof(r.proofFile)}>
                          证明材料
                        </Button>
                      ) : <span />}
                      <Button size="small" type={r.status === ReplacementStatus.PENDING ? 'primary' : 'default'} onClick={() => openReview(r)}>
                        {r.status === ReplacementStatus.PENDING ? '审核' : '详情'}
                      </Button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
          {total > 20 && (
            <Pagination
              size="small"
              current={page}
              pageSize={20}
              total={total}
              onChange={setPage}
              showSizeChanger={false}
              style={{ textAlign: 'right' }}
            />
          )}
        </Space>
      )}

      <Drawer
        title="分数替代申请审核"
        open={!!active}
        width="min(620px, 100vw)"
        onClose={() => setActive(null)}
      >
        {active && (
          <Space direction="vertical" size="middle" style={{ width: '100%' }}>
            <Descriptions size="small" bordered column={1}>
              <Descriptions.Item label="学生">
                {active.student?.name}（{active.student?.studentNo} · {active.student?.className}）
              </Descriptions.Item>
              <Descriptions.Item label="原课程（被替代）">
                <Space wrap size={4}>
                  <Typography.Text code>{active.targetSnapshot?.courseCode}</Typography.Text>
                  <b>{active.targetSnapshot?.courseName}</b>
                  <span>· {active.targetSnapshot?.termKey}</span>
                  <span>· 成绩 {snapScore(active.targetSnapshot)}</span>
                  <span>· 学分 {active.targetSnapshot?.credit}</span>
                </Space>
              </Descriptions.Item>
              <Descriptions.Item label="替代课程（新）">
                <Space wrap size={4}>
                  <Typography.Text code>{active.sourceSnapshot?.courseCode}</Typography.Text>
                  <b>{active.sourceSnapshot?.courseName}</b>
                  <span>· {active.sourceSnapshot?.termKey}</span>
                  <span>· 成绩 {snapScore(active.sourceSnapshot)}</span>
                  <span>· 学分 {active.sourceSnapshot?.credit}</span>
                </Space>
              </Descriptions.Item>
              <Descriptions.Item label="申请原因">{active.reason}</Descriptions.Item>
              <Descriptions.Item label="证明材料">
                {active.proofFile ? (
                  <Space wrap>
                    <Button size="small" icon={<PaperClipOutlined />} onClick={() => previewProof(active.proofFile)}>
                      在线预览（{active.proofFile.originalName}）
                    </Button>
                    <Button size="small" icon={<DownloadOutlined />} onClick={() => downloadFile(active.proofFile.uuid, active.proofFile.originalName)}>
                      下载
                    </Button>
                  </Space>
                ) : '-'}
              </Descriptions.Item>
            </Descriptions>

            {active.status === ReplacementStatus.PENDING ? (
              <>
                <div>
                  <Typography.Text strong style={{ display: 'block', marginBottom: 8 }}>替换处理方式</Typography.Text>
                  <Radio.Group value={mode} onChange={(e) => setMode(e.target.value)} style={{ width: '100%' }}>
                    <Space direction="vertical">
                      <Radio value={ReplacementMode.UPDATE_TARGET_DELETE_SOURCE}>
                        {REPLACEMENT_MODE_LABEL[ReplacementMode.UPDATE_TARGET_DELETE_SOURCE]}（推荐，保留原编号及原始备份）
                      </Radio>
                      <Radio value={ReplacementMode.DELETE_TARGET_KEEP_SOURCE}>
                        {REPLACEMENT_MODE_LABEL[ReplacementMode.DELETE_TARGET_KEEP_SOURCE]}
                      </Radio>
                    </Space>
                  </Radio.Group>
                </div>
                <Input.TextArea
                  rows={3}
                  value={reviewNote}
                  onChange={(e) => setReviewNote(e.target.value)}
                  maxLength={500}
                  placeholder="审核意见（可选，驳回时建议写明原因）"
                />
                <Space style={{ width: '100%', justifyContent: 'flex-end' }} wrap>
                  <Button danger loading={submitting} onClick={() => doReview('REJECT')}>
                    驳回申请
                  </Button>
                  <Button type="primary" loading={submitting} onClick={() => doReview('APPROVE')}>
                    通过并执行替换
                  </Button>
                </Space>
              </>
            ) : (
              <Alert
                type={active.status === ReplacementStatus.APPROVED ? 'success' : 'info'}
                showIcon
                message={`状态：${REPLACEMENT_STATUS_LABEL[active.status as ReplacementStatus] ?? active.status}`}
                description={`审核人：${active.reviewerName || '-'} · ${fmtTime(active.reviewedAt)}${active.reviewNote ? ` · 意见：${active.reviewNote}` : ''}`}
              />
            )}
          </Space>
        )}
      </Drawer>
    </Card>
  );
}

// ===================================================================== 单生查改成绩单

function StudentTranscriptTab() {
  const { message, modal } = App.useApp();
  const isDesktop = !!Grid.useBreakpoint().md;
  const [studentOptions, setStudentOptions] = useState<{ value: string; label: string }[]>([]);
  const [searching, setSearching] = useState(false);
  const [studentId, setStudentId] = useState('');
  const [termKey, setTermKey] = useState('ALL');
  const [data, setData] = useState<TranscriptPayload | null>(null);
  const [loading, setLoading] = useState(false);

  const [replaceTarget, setReplaceTarget] = useState<TranscriptRowItem | null>(null);
  const [imgUrl, setImgUrl] = useState('');
  const [imgOpen, setImgOpen] = useState(false);

  const searchStudents = useCallback((kw: string) => {
    setSearching(true);
    fetchStudents({ keyword: kw || undefined, page: 1, pageSize: 30 })
      .then((r) => {
        setStudentOptions(
          (r.items ?? []).map((s: any) => ({
            value: s.id,
            label: `${s.name}（${s.studentNo} · ${s.className}）`,
          })),
        );
      })
      .catch(() => setStudentOptions([]))
      .finally(() => setSearching(false));
  }, []);

  useEffect(() => {
    searchStudents('');
  }, [searchStudents]);

  const load = useCallback((sid: string, term: string) => {
    if (!sid) return;
    setLoading(true);
    fetchStudentTranscript(sid, term)
      .then(setData)
      .catch((e) => message.error(errMsg(e)))
      .finally(() => setLoading(false));
  }, [message]);

  useEffect(() => {
    if (studentId) load(studentId, termKey);
  }, [studentId, termKey, load]);

  const handleDelete = (row: TranscriptRowItem) => {
    modal.confirm({
      title: `删除成绩「${row.courseName}（${row.courseCode}）」？`,
      content: '删除后该条目将归档备份（不从数据库物理抹除，防止重导复活），实时 GPA/均分与排名会立即刷新；不影响已发布综测快照。',
      okText: '确认删除',
      okButtonProps: { danger: true },
      onOk: async () => {
        try {
          await deleteManageGrade(row.id, '管理员单生成绩单删除');
          message.success('已删除归档并刷新 GPA/均分排名');
          load(studentId, termKey);
        } catch (e) {
          message.error(errMsg(e));
        }
      },
    });
  };

  const handlePreviewImage = async () => {
    if (!data) return;
    try {
      const url = await renderTranscriptImage(data);
      setImgUrl(url);
      setImgOpen(true);
    } catch (e) {
      message.error(errMsg(e));
    }
  };

  const s = data?.summary;
  const activeCandidates = useMemo(
    () => (data?.rows ?? []).filter((r) => r.transcriptStatus === 'ACTIVE'),
    [data?.rows],
  );

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <Card size="small" className="zc-list-card">
        <div className="zc-gr-toolbar">
          <Space wrap style={{ width: '100%' }}>
            <Select
              showSearch
              filterOption={false}
              onSearch={searchStudents}
              loading={searching}
              placeholder="输入学号或姓名查找学生"
              style={{ width: 'min(340px, 100%)', minWidth: 220 }}
              value={studentId || undefined}
              onChange={(v) => { setData(null); setStudentId(v); setTermKey('ALL'); }}
              options={studentOptions}
            />
            {data && (
              <Select
                style={{ width: 160 }}
                value={termKey}
                onChange={setTermKey}
                options={[
                  { value: 'ALL', label: '全部学期累计' },
                  ...data.availableTerms.map((t) => ({ value: t, label: t })),
                ]}
              />
            )}
            {data && (
              <Button icon={<FileImageOutlined />} onClick={handlePreviewImage}>
                生成图片成绩单
              </Button>
            )}
          </Space>
        </div>
      </Card>

      {!studentId && (
        <Card size="small">
          <Empty description="请先搜索并选择一名学生查看实时成绩单" image={Empty.PRESENTED_IMAGE_SIMPLE} />
        </Card>
      )}
      {studentId && loading && !data && <Card size="small" loading />}

      {data && s && (
        <>
          <div className="zc-dim2-grid">
            <section className="zc-dim2 academic">
              <div className="zc-dim2-head">
                <span className="zc-dim2-name">{data.student.name} · GPA</span>
                <span className="zc-dim2-score zc-num">{fmtNum(s.gpa)}</span>
              </div>
              <div className="zc-dim2-row"><span>年级 / 班级 / 专业排名</span><b className="zc-num">{fmtRank(s.gpaRankGrade, s.totalInGrade)} · {fmtRank(s.gpaRankClass, s.totalInClass)} · {fmtRank(s.gpaRankMajor, s.totalInMajor)}</b></div>
            </section>
            <section className="zc-dim2 sports">
              <div className="zc-dim2-head">
                <span className="zc-dim2-name">加权均分 · {s.totalCredits} 学分</span>
                <span className="zc-dim2-score zc-num">{fmtNum(s.weightedAvg)}</span>
              </div>
              <div className="zc-dim2-row"><span>年级 / 班级 / 专业排名</span><b className="zc-num">{fmtRank(s.avgRankGrade, s.totalInGrade)} · {fmtRank(s.avgRankClass, s.totalInClass)} · {fmtRank(s.avgRankMajor, s.totalInMajor)}</b></div>
            </section>
            <section className="zc-dim2 moral">
              <div className="zc-dim2-head">
                <span className="zc-dim2-name">算术均分（不加权）</span>
                <span className="zc-dim2-score zc-num">{fmtNum(s.simpleAvg)}</span>
              </div>
              <div className="zc-dim2-row"><span>年级 / 班级 / 专业排名</span><b className="zc-num">{fmtRank(s.simpleAvgRankGrade, s.totalInGrade)} · {fmtRank(s.simpleAvgRankClass, s.totalInClass)} · {fmtRank(s.simpleAvgRankMajor, s.totalInMajor)}</b></div>
            </section>
          </div>

          <Card size="small" className="zc-list-card">
            {isDesktop ? (
              <Table
                size="small"
                rowKey="id"
                loading={loading}
                pagination={false}
                dataSource={data.rows}
                scroll={{ x: 'max-content' }}
                rowClassName={(r: TranscriptRowItem) => (r.transcriptStatus === 'STRUCK_OUT' ? 'zc-tr-row-struck' : '')}
                columns={[
                  { title: '课程编号', dataIndex: 'courseCode', width: 120, render: (v: string) => <Typography.Text code>{v}</Typography.Text> },
                  {
                    title: '课程名称',
                    width: 210,
                    render: (_, r: TranscriptRowItem) => (
                      <div className="zc-gr-cell2">
                        <b className={r.transcriptStatus === 'STRUCK_OUT' ? 'zc-tr-struck' : undefined}>{r.courseName}</b>
                        <span>{r.termKey} · {r.examType} · {fmtNum(r.credit, 1)} 学分</span>
                      </div>
                    ),
                  },
                  {
                    title: '成绩 / 绩点',
                    width: 140,
                    align: 'right',
                    className: 'zc-num',
                    render: (_, r: TranscriptRowItem) => (
                      <span className={r.transcriptStatus === 'STRUCK_OUT' ? 'zc-tr-struck' : undefined}>
                        <b>{r.scoreFlag || r.scoreText || '-'}</b> / {r.transcriptStatus === 'STRUCK_OUT' ? '-' : fmtNum(r.gradePoint)}
                      </span>
                    ),
                  },
                  {
                    title: '标注',
                    width: 170,
                    render: (_, r: TranscriptRowItem) => (
                      <Space size={4} wrap>
                        {r.isRetake && <Tag color="volcano">重修</Tag>}
                        {r.transcriptStatus === 'STRUCK_OUT' && <Tag>{r.struckReason || '已划死'}</Tag>}
                        {r.replacedByCourseCode && (
                          <Tooltip title={`原成绩：${r.originalScoreFlag || r.originalScoreText || '-'}；来源：${r.replacedByCourseCode}`}>
                            <Tag color="blue">已替代</Tag>
                          </Tooltip>
                        )}
                      </Space>
                    ),
                  },
                  {
                    title: '操作',
                    width: 140,
                    fixed: 'right',
                    render: (_, r: TranscriptRowItem) => (
                      <Space size={0}>
                        <Button size="small" type="link" icon={<SwapOutlined />} onClick={() => setReplaceTarget(r)}>
                          替换
                        </Button>
                        <Button size="small" type="link" danger icon={<DeleteOutlined />} onClick={() => handleDelete(r)}>
                          删除
                        </Button>
                      </Space>
                    ),
                  },
                ]}
              />
            ) : (
              <div className="zc-tr-mob-list">
                {data.rows.map((r) => (
                  <div key={r.id} className={`zc-tr-mob-item ${r.transcriptStatus === 'STRUCK_OUT' ? 'struck' : ''}`}>
                    <div className="zc-tr-mob-top">
                      <div>
                        <b className={r.transcriptStatus === 'STRUCK_OUT' ? 'zc-tr-struck' : undefined}>{r.courseName}</b>
                        <div><Typography.Text code style={{ fontSize: 11 }}>{r.courseCode}</Typography.Text></div>
                      </div>
                      <span className={`zc-tr-mob-score zc-num ${r.transcriptStatus === 'STRUCK_OUT' ? 'zc-tr-struck' : ''}`}>
                        {r.scoreFlag || r.scoreText || '-'}
                      </span>
                    </div>
                    <div className="zc-tr-mob-meta">
                      <span>{r.termKey}</span>
                      <span>{r.examType}</span>
                      <span>学分 {fmtNum(r.credit, 1)}</span>
                      <span>绩点 {r.transcriptStatus === 'STRUCK_OUT' ? '-' : fmtNum(r.gradePoint)}</span>
                    </div>
                    <div style={{ marginTop: 6, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <Space size={4} wrap>
                        {r.isRetake && <Tag color="volcano">重修</Tag>}
                        {r.transcriptStatus === 'STRUCK_OUT' && <Tag>{r.struckReason || '已划死'}</Tag>}
                      </Space>
                      <Space size={4}>
                        <Button size="small" icon={<SwapOutlined />} onClick={() => setReplaceTarget(r)}>替换</Button>
                        <Button size="small" danger icon={<DeleteOutlined />} onClick={() => handleDelete(r)}>删除</Button>
                      </Space>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </>
      )}

      <ReplaceCourseModal
        target={replaceTarget}
        candidates={activeCandidates}
        onClose={() => setReplaceTarget(null)}
        onDone={() => {
          setReplaceTarget(null);
          load(studentId, termKey);
        }}
      />

      <Modal
        title="电子成绩查询单（非正式）"
        open={imgOpen}
        width="min(860px, 100vw)"
        onCancel={() => setImgOpen(false)}
        footer={[
          <Button key="c" onClick={() => setImgOpen(false)}>关闭</Button>,
          <Button
            key="d"
            type="primary"
            icon={<DownloadOutlined />}
            onClick={() => {
              if (!imgUrl || !data) return;
              const a = document.createElement('a');
              a.href = imgUrl;
              a.download = `${data.student.studentNo}_${data.student.name}_电子成绩查询单_${data.termKey}.png`;
              a.click();
            }}
          >
            下载图片
          </Button>,
        ]}
      >
        <Alert type="warning" showIcon style={{ marginBottom: 12 }} message={TRANSCRIPT_DISCLAIMER} />
        {imgUrl && <img src={imgUrl} alt="成绩单预览" style={{ width: '100%', display: 'block', border: '1px solid var(--zc-line)', borderRadius: 8 }} />}
      </Modal>
    </Space>
  );
}

// ===================================================================== 全量成绩条目（分页检索）

function ManageListTab() {
  const { message, modal } = App.useApp();
  const [classes, setClasses] = useState<any[]>([]);
  const [terms, setTerms] = useState<string[]>([]);
  const defaultFilters = {
    studentKeyword: '',
    classId: undefined as string | undefined,
    termKey: undefined as string | undefined,
    courseCode: '',
    courseName: '',
    examType: undefined as string | undefined,
    onlyRetake: false,
  };
  const [filters, setFilters] = useState(defaultFilters);
  const [applied, setApplied] = useState(defaultFilters);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [items, setItems] = useState<any[]>([]);
  const [total, setTotal] = useState(0);

  const [replaceTarget, setReplaceTarget] = useState<any | null>(null);
  const [replaceCandidates, setReplaceCandidates] = useState<any[]>([]);

  useEffect(() => {
    fetchClasses().then(setClasses).catch(() => setClasses([]));
  }, []);

  const load = useCallback((p = page, f = applied) => {
    setLoading(true);
    fetchManageGrades({
      studentKeyword: f.studentKeyword.trim() || undefined,
      classId: f.classId,
      termKey: f.termKey,
      courseCode: f.courseCode.trim() || undefined,
      courseName: f.courseName.trim() || undefined,
      examType: f.examType,
      onlyRetake: f.onlyRetake ? 'true' : undefined,
      page: p,
      pageSize: 30,
    })
      .then((r) => {
        setItems(r.items);
        setTotal(r.total);
        if (r.terms?.length) setTerms(r.terms);
      })
      .catch((e) => message.error(errMsg(e)))
      .finally(() => setLoading(false));
  }, [applied, page, message]);

  useEffect(() => {
    load(page, applied);
  }, [page, applied, load]);

  const applyPatch = (patch: Partial<typeof defaultFilters>) => {
    setFilters((prev) => {
      const next = { ...prev, ...patch };
      setApplied(next);
      return next;
    });
    setPage(1);
  };

  const triggerSearch = () => {
    setApplied(filters);
    setPage(1);
  };

  const openReplace = async (row: any) => {
    try {
      const tr = await fetchStudentTranscript(row.studentId, 'ALL');
      setReplaceCandidates(tr.rows.filter((x) => x.transcriptStatus === 'ACTIVE'));
      setReplaceTarget(row);
    } catch (e) {
      message.error(errMsg(e));
    }
  };

  const handleDelete = (row: any) => {
    modal.confirm({
      title: `删除 ${row.student?.name} 的「${row.courseName}（${row.courseCode}）」？`,
      content: '删除后自动备份至变更记录，不改动已发布的综测历史快照。',
      okText: '确认删除',
      okButtonProps: { danger: true },
      onOk: async () => {
        try {
          await deleteManageGrade(row.id, '管理员列表删除');
          message.success('已删除归档');
          load(page);
        } catch (e) {
          message.error(errMsg(e));
        }
      },
    });
  };

  return (
    <Card size="small" className="zc-list-card">
      <div className="zc-gr-toolbar">
        <Space wrap>
          <Input
            allowClear
            placeholder="学号 / 姓名"
            style={{ width: 140 }}
            value={filters.studentKeyword}
            onChange={(e) => setFilters((f) => ({ ...f, studentKeyword: e.target.value }))}
            onPressEnter={triggerSearch}
          />
          <Select
            allowClear
            placeholder="全部班级"
            style={{ width: 165 }}
            value={filters.classId}
            onChange={(v) => applyPatch({ classId: v })}
            options={classes.map((c) => ({ value: c.id, label: c.name }))}
          />
          <Select
            allowClear
            placeholder="全部学期"
            style={{ width: 140 }}
            value={filters.termKey}
            onChange={(v) => applyPatch({ termKey: v })}
            options={terms.map((t) => ({ value: t, label: t }))}
          />
          <Input
            allowClear
            placeholder="课程编号"
            style={{ width: 120 }}
            value={filters.courseCode}
            onChange={(e) => setFilters((f) => ({ ...f, courseCode: e.target.value }))}
            onPressEnter={triggerSearch}
          />
          <Input
            allowClear
            placeholder="课程名称"
            style={{ width: 140 }}
            value={filters.courseName}
            onChange={(e) => setFilters((f) => ({ ...f, courseName: e.target.value }))}
            onPressEnter={triggerSearch}
          />
          <Select
            allowClear
            placeholder="考核性质"
            style={{ width: 110 }}
            value={filters.examType}
            onChange={(v) => applyPatch({ examType: v })}
            options={[{ value: '期末考试', label: '期末考试' }, { value: '补考', label: '补考' }, { value: '重修', label: '重修' }]}
          />
          <Checkbox
            checked={filters.onlyRetake}
            onChange={(e) => applyPatch({ onlyRetake: e.target.checked })}
          >
            仅看含重修学生
          </Checkbox>
          <Button type="primary" onClick={triggerSearch}>查询</Button>
        </Space>
      </div>

      <Table
        size="small"
        rowKey="id"
        loading={loading}
        dataSource={items}
        scroll={{ x: 'max-content' }}
        pagination={{ current: page, pageSize: 30, total, onChange: setPage, showSizeChanger: false, showTotal: (n) => `共 ${n} 条` }}
        columns={[
          {
            title: '学生 / 实时指标',
            width: 190,
            render: (_, r: any) => (
              <div className="zc-gr-cell2">
                <b>
                  {r.student?.name}{' '}
                  {r.student?.hasRetake && <Tag color="volcano" style={{ marginInlineEnd: 0 }}>重修</Tag>}
                </b>
                <span>
                  {r.student?.studentNo} · GPA {fmtNum(r.student?.gpa)} · 均 {fmtNum(r.student?.weightedAvg)}
                </span>
              </div>
            ),
          },
          { title: '课程编号', dataIndex: 'courseCode', width: 120, render: (v: string) => <Typography.Text code>{v}</Typography.Text> },
          {
            title: '课程',
            width: 210,
            render: (_, r: any) => (
              <div className="zc-gr-cell2">
                <b>{r.courseName}</b>
                <span>{r.termKey} · {fmtNum(r.credit, 1)} 学分</span>
              </div>
            ),
          },
          { title: '性质', dataIndex: 'examType', width: 84, align: 'center' },
          {
            title: '成绩',
            width: 110,
            align: 'right',
            className: 'zc-num',
            render: (_, r: any) => (
              <Space size={4}>
                <b>{r.scoreFlag || r.scoreText || '-'}</b>
                {r.replacedByCourseCode && <Tag color="blue" style={{ marginInlineEnd: 0 }}>替</Tag>}
              </Space>
            ),
          },
          {
            title: '操作',
            width: 140,
            fixed: 'right',
            render: (_, r: any) => (
              <Space size={0}>
                <Button size="small" type="link" icon={<SwapOutlined />} onClick={() => openReplace(r)}>替换</Button>
                <Button size="small" type="link" danger icon={<DeleteOutlined />} onClick={() => handleDelete(r)}>删除</Button>
              </Space>
            ),
          },
        ]}
      />

      <ReplaceCourseModal
        target={replaceTarget}
        candidates={replaceCandidates}
        onClose={() => setReplaceTarget(null)}
        onDone={() => {
          setReplaceTarget(null);
          load(page);
        }}
      />
    </Card>
  );
}

// ===================================================================== 变更/备份记录

function EditLogsTab() {
  const { message, modal } = App.useApp();
  const [keyword, setKeyword] = useState('');
  const [action, setAction] = useState<string | undefined>();
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [items, setItems] = useState<any[]>([]);
  const [total, setTotal] = useState(0);

  const load = useCallback(() => {
    setLoading(true);
    fetchGradeEditLogs({ keyword: keyword.trim() || undefined, action, page, pageSize: 20 })
      .then((r) => { setItems(r.items); setTotal(r.total); })
      .catch((e) => message.error(errMsg(e)))
      .finally(() => setLoading(false));
  }, [keyword, action, page, message]);

  useEffect(load, [load]);

  const handleRestore = (log: any) => {
    modal.confirm({
      title: '恢复该次变更前的成绩记录？',
      content: '会将原条目和来源条目恢复到本次操作之前的快照状态，并重新计算实时 GPA/均分排名。',
      okText: '确认恢复',
      onOk: async () => {
        try {
          await restoreGradeEditLog(log.id);
          message.success('已恢复并刷新排名');
          load();
        } catch (e) {
          message.error(errMsg(e));
        }
      },
    });
  };

  return (
    <Card size="small" className="zc-list-card">
      <div className="zc-gr-toolbar">
        <Space wrap>
          <Select
            allowClear
            placeholder="全部操作"
            style={{ width: 130 }}
            value={action}
            onChange={(v) => { setAction(v); setPage(1); }}
            options={Object.entries(ACTION_TAG).map(([value, m]) => ({ value, label: m.text }))}
          />
          <Input.Search allowClear placeholder="搜学号 / 姓名" style={{ width: 190 }} value={keyword} onChange={(e) => setKeyword(e.target.value)} onSearch={() => setPage(1)} />
          <Button icon={<ReloadOutlined />} onClick={load}>刷新</Button>
        </Space>
      </div>

      <Table
        size="small"
        rowKey="id"
        loading={loading}
        dataSource={items}
        scroll={{ x: 'max-content' }}
        pagination={{ current: page, pageSize: 20, total, onChange: setPage, showSizeChanger: false, showTotal: (n) => `共 ${n} 条` }}
        columns={[
          {
            title: '操作',
            dataIndex: 'action',
            width: 96,
            render: (a: string) => <Tag color={ACTION_TAG[a]?.color}>{ACTION_TAG[a]?.text ?? a}</Tag>,
          },
          {
            title: '学生',
            width: 150,
            render: (_, r: any) => (
              <div className="zc-gr-cell2">
                <b>{r.student?.name}</b>
                <span>{r.student?.studentNo}</span>
              </div>
            ),
          },
          {
            title: '快照摘要',
            width: 340,
            render: (_, r: any) => {
              const t = r.targetSnapshot;
              const s = r.sourceSnapshot;
              return (
                <div className="zc-gr-cell2">
                  <span>原：{t ? `${t.courseCode} ${t.courseName}（${snapScore(t)}）` : '-'}</span>
                  {s && <span>新：{s.courseCode} {s.courseName}（{snapScore(s)}）</span>}
                </div>
              );
            },
          },
          { title: '操作人', dataIndex: 'operatorName', width: 96 },
          { title: '时间', dataIndex: 'createdAt', width: 145, render: (t: string) => fmtTime(t) },
          {
            title: '操作',
            width: 84,
            fixed: 'right',
            render: (_, r: any) =>
              r.action !== 'RESTORE' ? (
                <Button size="small" type="link" icon={<RollbackOutlined />} onClick={() => handleRestore(r)}>
                  恢复
                </Button>
              ) : '-',
          },
        ]}
      />
    </Card>
  );
}

// ===================================================================== 手动替换弹窗（单生与全量共用）

function ReplaceCourseModal({
  target,
  candidates,
  onClose,
  onDone,
}: {
  target: any | null;
  candidates: any[];
  onClose: () => void;
  onDone: () => void;
}) {
  const { message } = App.useApp();
  const [sourceId, setSourceId] = useState<string>('');
  const [mode, setMode] = useState<ReplacementMode>(ReplacementMode.UPDATE_TARGET_DELETE_SOURCE);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setSourceId('');
    setMode(ReplacementMode.UPDATE_TARGET_DELETE_SOURCE);
    setNote('');
  }, [target?.id]);

  const options = useMemo(
    () =>
      candidates
        .filter((c) => target && c.id !== target.id)
        .map((c) => ({
          value: c.id,
          label: `[${c.courseCode}] ${c.courseName} · ${c.termKey} · ${snapScore(c)}`,
        })),
    [candidates, target],
  );

  const submit = async () => {
    if (!target || !sourceId) {
      message.warning('请选择用来替换的新课程');
      return;
    }
    setSaving(true);
    try {
      await replaceManageGrade({
        targetGradeId: target.id,
        sourceGradeId: sourceId,
        mode,
        note: note.trim() || undefined,
      });
      message.success('已完成替换并刷新 GPA/均分排名');
      onDone();
    } catch (e) {
      message.error(errMsg(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      title="课程分数替换"
      open={!!target}
      width="min(560px, 100vw)"
      onCancel={onClose}
      onOk={submit}
      confirmLoading={saving}
      okText="执行替换"
    >
      {target && (
        <Space direction="vertical" size="middle" style={{ width: '100%' }}>
          <Alert
            type="info"
            showIcon
            message={`原课程：${target.courseCode} ${target.courseName}（${target.termKey}，当前成绩：${snapScore(target)}）`}
          />
          <div>
            <Typography.Text strong style={{ display: 'block', marginBottom: 6 }}>选择用来替换的课程（新成绩来源）</Typography.Text>
            <Select
              showSearch
              optionFilterProp="label"
              style={{ width: '100%' }}
              placeholder="选择同一学生的其他课程"
              value={sourceId || undefined}
              onChange={setSourceId}
              options={options}
            />
          </div>
          <Radio.Group value={mode} onChange={(e) => setMode(e.target.value)}>
            <Space direction="vertical">
              <Radio value={ReplacementMode.UPDATE_TARGET_DELETE_SOURCE}>
                {REPLACEMENT_MODE_LABEL[ReplacementMode.UPDATE_TARGET_DELETE_SOURCE]}（推荐）
              </Radio>
              <Radio value={ReplacementMode.DELETE_TARGET_KEEP_SOURCE}>
                {REPLACEMENT_MODE_LABEL[ReplacementMode.DELETE_TARGET_KEEP_SOURCE]}
              </Radio>
            </Space>
          </Radio.Group>
          <Input.TextArea rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} placeholder="备注说明（可选，记入审计与备份日志）" />
        </Space>
      )}
    </Modal>
  );
}
