import { useState } from 'react';
import { App, Button, Modal, Space, Table, Typography } from 'antd';
import { DownloadOutlined } from '@ant-design/icons';
import { TRANSCRIPT_ACK_STATEMENT } from '@zc/shared';
import { downloadGpaConversionRules } from '../api';
import { errMsg } from '../api/client';

const TABLE1 = [
  { key: '1', score: '90 ≤ X ≤ 100', gp: '4.0' },
  { key: '2', score: '60 ≤ X < 90', gp: '0.1X - 5' },
  { key: '3', score: '0 ≤ X < 60', gp: '0' },
];

const TABLE2 = [
  { key: '1', level: '优秀 Distinction (A)', gp: '4.0' },
  { key: '2', level: '良好 Merit (B)', gp: '3.0' },
  { key: '3', level: '中等 Medium (C)', gp: '2.0' },
  { key: '4', level: '及格 Pass (D)', gp: '1.0' },
  { key: '5', level: '不及格 Fail (F)', gp: '0' },
];

/** 展示并下载《大连外国语大学成绩和学分绩点换算证明》（下载接口需登录鉴权） */
export default function ConversionRulesModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { message } = App.useApp();
  const [downloading, setDownloading] = useState(false);

  const handleDownload = async () => {
    setDownloading(true);
    try {
      await downloadGpaConversionRules();
    } catch (e) {
      message.error(errMsg(e));
    } finally {
      setDownloading(false);
    }
  };

  return (
    <Modal
      title="大连外国语大学成绩和学分绩点换算证明"
      open={open}
      width="min(620px, 100vw)"
      onCancel={onClose}
      footer={[
        <Button key="close" onClick={onClose}>关闭</Button>,
        <Button key="dl" type="primary" icon={<DownloadOutlined />} loading={downloading} onClick={handleDownload}>
          下载官方证明原件（.docx）
        </Button>,
      ]}
    >
      <Space direction="vertical" size="middle" style={{ width: '100%' }}>
        <Typography.Text strong>表 1：百分制分数与绩点换算表</Typography.Text>
        <Table
          size="small"
          pagination={false}
          bordered
          dataSource={TABLE1}
          columns={[
            { title: '百分制分数 (X)', dataIndex: 'score' },
            { title: '绩点数', dataIndex: 'gp', align: 'center', width: 140, className: 'zc-num' },
          ]}
        />

        <Typography.Text strong>表 2：五级制等级分与绩点换算表</Typography.Text>
        <Table
          size="small"
          pagination={false}
          bordered
          dataSource={TABLE2}
          columns={[
            { title: '五级制等级分', dataIndex: 'level' },
            { title: '绩点数', dataIndex: 'gp', align: 'center', width: 140, className: 'zc-num' },
          ]}
        />

        <Typography.Paragraph style={{ marginBottom: 0, fontSize: 13 }}>
          <b>计算公式：</b>课程学分绩点 = 课程绩点 × 课程学分数；平均学分绩点（GPA）= 所学课程学分绩点之和 ÷ 所学课程学分之和（原则上精确到小数点后两位，百分制与五级制计算方法相同）。
        </Typography.Paragraph>
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          说明：{TRANSCRIPT_ACK_STATEMENT}
        </Typography.Text>
      </Space>
    </Modal>
  );
}
