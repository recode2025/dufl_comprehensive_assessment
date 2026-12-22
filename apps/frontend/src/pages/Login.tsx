import { Suspense, lazy, useState } from 'react';
import { Spin } from 'antd';
import { RightOutlined, TeamOutlined, UserOutlined } from '@ant-design/icons';
import { casAuthorizeUrl } from '../api';

// 管理员密语弹窗与账号表单合并在同一懒加载模块：学生首屏不下载 Form/Input/Typography/校验器
const loadLoginAdmin = () => import('./LoginAdmin');
const AdminGateModal = lazy(() => loadLoginAdmin().then((m) => ({ default: m.AdminGateModal })));
const AdminLoginForm = lazy(() => loadLoginAdmin().then((m) => ({ default: m.AdminLoginForm })));

/** 密语口令通过记录（sessionStorage，9 分钟；管理员表单刷新/返回重进免重输） */
const GATE_KEY = 'zc:gate';

type Stage = 'main' | 'admin';

function loadGate(): string | null {
  try {
    const g = JSON.parse(sessionStorage.getItem(GATE_KEY) ?? 'null');
    if (g?.token && g.exp > Date.now()) return g.token as string;
  } catch {
    /* 解析失败按未验证处理 */
  }
  sessionStorage.removeItem(GATE_KEY);
  return null;
}

function saveGate(token: string) {
  sessionStorage.setItem(GATE_KEY, JSON.stringify({ token, exp: Date.now() + 9 * 60 * 1000 }));
}

/**
 * 登录页（瑞士网格：12 栏非对称；左标题 + 按比例分栏的满分构成，右身份选择面板）：
 * 学生 = 「学生数字大外登录」直接跳转 CAS（无需密语）；
 * 管理员 = 点击后弹窗验证密语口令 → 通过进入本地账号表单（后端 /auth/login 强制校验 gateToken）。
 */
export default function Login() {
  const [stage, setStage] = useState<Stage>('main');
  const [gateToken, setGateToken] = useState<string | null>(() => loadGate());
  const [gateOpen, setGateOpen] = useState(false);
  const [gateMounted, setGateMounted] = useState(false);

  // ---- 数字大外：直接跳转学校统一认证（学生无需密语） ----
  const goCas = () => {
    window.location.href = casAuthorizeUrl();
  };

  // ---- 管理员：已验证直进表单；否则先弹密语口令 ----
  const goAdmin = () => {
    if (gateToken) {
      setStage('admin');
      return;
    }
    setGateMounted(true);
    setGateOpen(true);
  };

  const openGate = () => {
    setGateMounted(true);
    setGateOpen(true);
  };

  const handleGateVerified = (token: string) => {
    saveGate(token);
    setGateToken(token);
    setGateOpen(false);
    setStage('admin');
  };

  const handleGateExpired = () => {
    // 门过期：清掉本地令牌重新弹窗验证
    sessionStorage.removeItem(GATE_KEY);
    setGateToken(null);
    openGate();
  };

  const d = (ms: number) => ({ '--d': `${ms}ms` }) as React.CSSProperties;

  return (
    <div className="zc-login">
      <header className="zc-login-top zc-in" style={d(0)}>
        <img className="zc-login-logo" src="/dlufl-logo.png" alt="大连外国语大学" />
        <span className="zc-login-org">软件学院</span>
      </header>

      <div className="zc-login-main">
        {/* 左（第 1–7 栏）：标题 + 满分构成。构成按 15 / 75 / 10 的真实比例分栏，数字本身就是主视觉 */}
        <section className="zc-login-intro">
          <h1 className="zc-login-title zc-in" style={d(40)}>
            综合素质测评平台
          </h1>
          <p className="zc-login-lead zc-in" style={d(100)}>
            提交加分材料，跟进审核，核对成绩与排名。每一分都有来源可查。
          </p>
          <div className="zc-comp zc-in" style={d(160)}>
            <p className="zc-comp-cap">满分 100 分，按三项计</p>
            <dl className="zc-comp-cols">
              {[
                { k: 'moral', name: '品德', w: 15 },
                { k: 'academic', name: '学业', w: 75 },
                { k: 'sports', name: '文体', w: 10 },
              ].map((c, i) => (
                <div key={c.k} className={`zc-comp-col ${c.k}`} style={{ '--w': c.w, ...d(240 + i * 80) } as React.CSSProperties}>
                  <dt>{c.name}</dt>
                  <dd className="zc-num">{c.w}</dd>
                </div>
              ))}
            </dl>
          </div>
        </section>

        {/* 右：登录面板 */}
        <section className="zc-login-panel zc-in" style={d(140)} aria-label="登录">
          {/* key=阶段：选身份 ↔ 管理员表单切换时内容淡入，标明状态已变化 */}
          <div key={stage} className="zc-swap">
            {stage === 'main' && (
              <>
                <h2 className="zc-login-h2">登录</h2>
                <p className="zc-login-sub">请选择你的身份</p>
                <div className="zc-login-entries">
                  <button type="button" className="zc-login-entry primary" onClick={goCas}>
                    <span className="zc-login-entry-ico">
                      <TeamOutlined />
                    </span>
                    <span className="zc-login-entry-text">
                      <b>我是学生</b>
                      <small>使用数字大外统一身份认证</small>
                    </span>
                    <RightOutlined className="zc-login-entry-go" />
                  </button>
                  <button
                    type="button"
                    className="zc-login-entry"
                    onClick={goAdmin}
                    onMouseEnter={() => void loadLoginAdmin()}
                    onFocus={() => void loadLoginAdmin()}
                  >
                    <span className="zc-login-entry-ico">
                      <UserOutlined />
                    </span>
                    <span className="zc-login-entry-text">
                      <b>我是教师 / 管理员</b>
                      <small>使用平台账号和密码</small>
                    </span>
                    <RightOutlined className="zc-login-entry-go" />
                  </button>
                </div>
              </>
            )}

            {stage === 'admin' && (
              <Suspense fallback={<div style={{ padding: '48px 0', textAlign: 'center' }}><Spin /></div>}>
                <AdminLoginForm
                  gateToken={gateToken}
                  onBack={() => setStage('main')}
                  onGateRequired={openGate}
                  onGateExpired={handleGateExpired}
                />
              </Suspense>
            )}
          </div>
        </section>
      </div>

      <footer className="zc-login-foot">
        <span>大连外国语大学 软件学院</span>
        <a href="https://beian.miit.gov.cn/" target="_blank" rel="noopener noreferrer">
          辽ICP备2026000633号-1
        </a>
      </footer>

      {gateMounted && (
        <Suspense fallback={null}>
          <AdminGateModal open={gateOpen} onClose={() => setGateOpen(false)} onVerified={handleGateVerified} />
        </Suspense>
      )}
    </div>
  );
}
