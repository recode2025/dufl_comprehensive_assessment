import { useCallback, useEffect, useState } from 'react';
import { App, Button, Form, Input, Modal, Typography } from 'antd';
import { ArrowLeftOutlined, LockOutlined, ReloadOutlined, SafetyOutlined, UserOutlined } from '@ant-design/icons';
import { useLocation, useNavigate } from 'react-router-dom';
import { errMsg } from '../api/client';
import { isMobileViewport } from '../utils/mobile';
import { fetchCaptcha, login, studentLanding, verifyPassphrase } from '../api';
import { useAuth } from '../store/auth';

interface AdminGateModalProps {
  open: boolean;
  onClose: () => void;
  onVerified: (gateToken: string) => void;
}

/** 密语口令弹窗（管理员入口第一道门，Input.Password 遮蔽输入） */
export function AdminGateModal({ open, onClose, onVerified }: AdminGateModalProps) {
  const { message } = App.useApp();
  const [passphrase, setPassphrase] = useState('');
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    if (open) setPassphrase('');
  }, [open]);

  const close = () => {
    if (!checking) onClose();
  };

  const confirm = async () => {
    if (!passphrase.trim()) {
      message.warning('请输入密语口令');
      return;
    }
    setChecking(true);
    try {
      const r = await verifyPassphrase(passphrase);
      setPassphrase('');
      onVerified(r.gateToken);
    } catch (e) {
      message.error(errMsg(e));
    } finally {
      setChecking(false);
    }
  };

  return (
    <Modal
      title="管理员验证"
      open={open}
      onOk={confirm}
      onCancel={close}
      okText="验证"
      cancelText="取消"
      okButtonProps={{ loading: checking }}
      destroyOnHidden
    >
      <Typography.Paragraph type="secondary" className="zc-gate-modal-hint">
        请输入学院统一发布的密语口令。口令不清楚的，请联系学院管理员。
      </Typography.Paragraph>
      <Input.Password
        size="large"
        prefix={<LockOutlined />}
        placeholder="密语口令"
        value={passphrase}
        onChange={(e) => setPassphrase(e.target.value)}
        onPressEnter={confirm}
        maxLength={64}
        autoFocus
      />
    </Modal>
  );
}

interface AdminLoginFormProps {
  gateToken: string | null;
  onBack: () => void;
  onGateRequired: () => void;
  onGateExpired: () => void;
}

/** 管理员本地账号表单（按需加载，避免学生首屏下载 Form/Input/校验器） */
export function AdminLoginForm({ gateToken, onBack, onGateRequired, onGateExpired }: AdminLoginFormProps) {
  const { message } = App.useApp();
  const nav = useNavigate();
  const loc = useLocation();
  const { setUser } = useAuth();

  const [loginLoading, setLoginLoading] = useState(false);
  const [captcha, setCaptcha] = useState<{ captchaId: string; svg: string } | null>(null);
  const [captchaInput, setCaptchaInput] = useState('');

  const refreshCaptcha = useCallback(() => {
    fetchCaptcha()
      .then((c) => {
        setCaptcha(c);
        setCaptchaInput('');
      })
      .catch(() => setCaptcha(null));
  }, []);

  useEffect(() => {
    if (!captcha) refreshCaptcha();
  }, [captcha, refreshCaptcha]);

  const onFinish = async (v: { username: string; password: string }) => {
    if (!captcha) {
      message.warning('验证码加载失败，请点击刷新');
      refreshCaptcha();
      return;
    }
    if (!gateToken) {
      onGateRequired();
      return;
    }
    const captchaPayload = { captchaId: captcha.captchaId, captchaCode: captchaInput.trim() };
    if (!captchaPayload.captchaCode) {
      message.warning('请输入验证码');
      return;
    }
    setLoginLoading(true);
    try {
      const user = await login(v.username.trim(), v.password, gateToken, captchaPayload);
      setUser(user);
      message.success(`欢迎，${user.name}`);
      const from = (loc.state as { from?: string } | null)?.from;
      // 首登强制改密由布局内弹框承担；手机端学生/班委（含叠加复审权）不跳转工作台
      const hasStudent = user.role === 'STUDENT' || user.role === 'CLASS_LEADER';
      const mobileStudent = hasStudent && isMobileViewport();
      const safeFrom = from && from !== '/login' && !(mobileStudent && from.startsWith('/admin')) ? from : null;
      const dest = safeFrom ?? ((user.role === 'STUDENT' && !user.canSecondReview) || mobileStudent ? await studentLanding() : '/admin');
      nav(dest, { replace: true });
    } catch (e) {
      const m = errMsg(e);
      message.error(m);
      refreshCaptcha(); // 验证码一次性：失败后必须刷新
      if (m.includes('密语')) onGateExpired();
    } finally {
      setLoginLoading(false);
    }
  };

  return (
    <>
      <button type="button" className="zc-login-back" onClick={onBack}>
        <ArrowLeftOutlined /> 重新选择身份
      </button>
      <h2 className="zc-login-h2">管理员登录</h2>
      <p className="zc-login-sub">忘记密码请联系学院管理员重置</p>
      <Form layout="vertical" onFinish={onFinish} requiredMark={false} className="zc-login-form">
        <Form.Item name="username" label="账号" rules={[{ required: true, message: '请输入账号' }]}>
          <Input size="large" prefix={<UserOutlined />} placeholder="工号 / 账号" autoComplete="username" autoFocus />
        </Form.Item>
        <Form.Item name="password" label="密码" rules={[{ required: true, message: '请输入密码' }]}>
          <Input.Password size="large" prefix={<LockOutlined />} placeholder="密码" autoComplete="current-password" />
        </Form.Item>
        <Form.Item required label="验证码">
          <div className="zc-captcha-row">
            <Input
              size="large"
              prefix={<SafetyOutlined />}
              placeholder="验证码"
              value={captchaInput}
              onChange={(e) => setCaptchaInput(e.target.value.toUpperCase())}
              maxLength={4}
              onPressEnter={() => document.querySelector<HTMLButtonElement>('.zc-login-form button[type=submit]')?.click()}
            />
            {captcha ? (
              <button type="button" className="zc-captcha-img" title="点击刷新验证码" onClick={refreshCaptcha} dangerouslySetInnerHTML={{ __html: captcha.svg }} />
            ) : (
              <button type="button" className="zc-captcha-img" title="点击重新获取" onClick={refreshCaptcha}>
                <ReloadOutlined /> 刷新
              </button>
            )}
          </div>
        </Form.Item>
        <Button type="primary" size="large" htmlType="submit" block loading={loginLoading}>
          登录
        </Button>
      </Form>
    </>
  );
}
