'use client';
import { brand, brandIcon } from '../lib/brand';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import type { Session, Permission } from '@shortvideo/contracts';
import { api, setSession, errorText } from '../lib/client';
import { Button, Icon, Notice, State } from './ui';
import { Dashboard, Dramas } from './pages/content';
import { DramaEditor } from './pages/drama-workspace';
import { CpRankings } from './pages/cp-rankings';
import { Categories } from './pages/categories';
import { Uploads, Review, Assets } from './pages/media';
import { TranscodeQueue } from './transcode-queue';
import { AppReleases } from './pages/app-releases';
import { PaymentSettings } from './pages/payment-channels';
import { VerificationSettingsPage } from './pages/verification-settings';
import {
  CreatorApplications,
  SupportDesk,
  DiscussionReports,
} from './pages/community';
import { Operations, Accounts, Analytics } from './pages/operations';
import { CommerceUsers } from './pages/commerce-users';
import {
  CommerceProducts,
  CommerceOrders,
  CommerceFinance,
} from './pages/commerce';

export const dramaPermissions: Permission[] = [
  'content:write',
  'content:publish',
  'media:upload',
  'commerce:write',
];

const navigation: {
  path: string;
  label: string;
  icon: string;
  permissions: Permission[];
}[] = [
  { path: '/', label: '工作台', icon: 'house', permissions: [] },
  {
    path: '/dramas',
    label: '剧集管理',
    icon: 'clapperboard',
    permissions: dramaPermissions,
  },
  {
    path: '/cp-rankings',
    label: 'CP 榜管理',
    icon: 'chart-no-axes-combined',
    permissions: ['cp:manage'],
  },
  {
    path: '/categories',
    label: '题材管理',
    icon: 'list-video',
    permissions: ['content:write'],
  },
  {
    path: '/uploads',
    label: '上传与处理',
    icon: 'cloud-upload',
    permissions: ['media:upload'],
  },
  {
    path: '/review',
    label: '验收发布',
    icon: 'clipboard-check',
    permissions: ['content:publish'],
  },
  {
    path: '/processing',
    label: '处理队列',
    icon: 'list-video',
    permissions: ['media:upload', 'content:write', 'content:publish'],
  },
  {
    path: '/operations',
    label: '运营资源',
    icon: 'images',
    permissions: ['banner:write', 'recommendation:write'],
  },
  {
    path: '/assets',
    label: '素材库',
    icon: 'file-video',
    permissions: ['asset:write'],
  },
  {
    path: '/analytics',
    label: '数据分析',
    icon: 'chart-no-axes-combined',
    permissions: ['analytics:read'],
  },
  {
    path: '/commerce-products',
    label: '商品与价格',
    icon: 'clapperboard',
    permissions: ['commerce:write'],
  },
  {
    path: '/commerce-orders',
    label: '订单与退款',
    icon: 'clipboard-check',
    permissions: ['orders:read'],
  },
  {
    path: '/payment-settings',
    label: '支付渠道',
    icon: 'settings',
    permissions: [],
  },
  {
    path: '/commerce-finance',
    label: '财务对账',
    icon: 'clipboard-check',
    permissions: ['finance:reconcile'],
  },
  {
    path: '/commerce-users',
    label: '用户管理',
    icon: 'users-round',
    permissions: ['users:write'],
  },
  {
    path: '/creator-applications',
    label: '创作者入驻',
    icon: 'users-round',
    permissions: ['users:write'],
  },
  {
    path: '/support-desk',
    label: '客服工单',
    icon: 'circle-alert',
    permissions: ['support:write'],
  },
  {
    path: '/community-reports',
    label: '社区内容管理',
    icon: 'shield-check',
    permissions: ['community:moderate'],
  },
  {
    path: '/app-releases',
    label: '应用版本',
    icon: 'cloud-upload',
    permissions: [],
  },
  {
    path: '/accounts',
    label: '账号与权限',
    icon: 'users-round',
    permissions: [],
  },
  {
    path: '/verification-settings',
    label: '验证码渠道',
    icon: 'settings',
    permissions: [],
  },
];
const systemPages = new Set([
  '/accounts',
  '/payment-settings',
  '/app-releases',
  '/verification-settings',
]);
const dramaSubpages = new Set(['/uploads', '/review']);
export const can = (s: Session, p: Permission) =>
  s.actor.permissions.includes(p);
export function AdminApp() {
  const [session, updateSession] = useState<Session | null>(null),
    [loading, setLoading] = useState(true),
    [error, setError] = useState('');
  const pathname = usePathname(),
    router = useRouter();
  useEffect(() => {
    api<Session>('/session')
      .then((s) => {
        setSession(s);
        updateSession(s);
      })
      .catch((e) => {
        if (e.status !== 401) setError(errorText(e));
      })
      .finally(() => setLoading(false));
    const expire = () => {
      updateSession(null);
      setError('登录已过期或账号权限发生变化，请重新登录');
    };
    window.addEventListener('session-expired', expire);
    return () => window.removeEventListener('session-expired', expire);
  }, []);
  const loggedIn = (s: Session) => {
    setSession(s);
    updateSession(s);
    setError('');
    router.refresh();
  };
  if (loading) return <State loading />;
  if (!session) return <Login onLogin={loggedIn} initialError={error} />;
  const visible = navigation.filter(
    (n) =>
      !dramaSubpages.has(n.path) &&
      (!systemPages.has(n.path) || session.actor.role === 'system_admin') &&
      (!n.permissions.length || n.permissions.some((p) => can(session, p))),
  );
  const current = navigation.find(
    (n) =>
      pathname === n.path ||
      (n.path !== '/' && pathname.startsWith(n.path + '/')),
  );
  const selectedPath =
    current && dramaSubpages.has(current.path) ? '/dramas' : current?.path;
  const allowed =
    current &&
    (!systemPages.has(current.path) || session.actor.role === 'system_admin') &&
    (!current.permissions.length ||
      current.permissions.some((p) => can(session, p)));
  const logout = async () => {
    try {
      await api('/auth/logout', { method: 'POST' });
      updateSession(null);
    } catch (e) {
      setError(errorText(e));
    }
  };
  let page = (
    <div className="panel empty">
      <Icon name="shield-check" size={48} />
      <h2>{current ? '当前账号没有此页面权限' : '页面不存在'}</h2>
      <p>请联系系统管理员分配对应操作权限。</p>
      <Link href="/" className="button secondary">
        返回工作台
      </Link>
    </div>
  );
  if (allowed)
    switch (current.path) {
      case '/':
        page = <Dashboard session={session} />;
        break;
      case '/dramas':
        page = pathname.split('/')[2] ? (
          <DramaEditor
            key={pathname}
            id={pathname.split('/')[2] ?? ''}
            session={session}
          />
        ) : (
          <Dramas session={session} />
        );
        break;
      case '/cp-rankings':
        page = <CpRankings permissions={session.actor.permissions} />;
        break;
      case '/categories':
        page = <Categories />;
        break;
      case '/processing':
        page = <TranscodeQueue standalone />;
        break;
      case '/creator-applications':
        page = <CreatorApplications />;
        break;
      case '/support-desk':
        page = <SupportDesk />;
        break;
      case '/community-reports':
        page = <DiscussionReports />;
        break;
      case '/app-releases':
        page = <AppReleases />;
        break;
      case '/uploads':
        page = <Uploads />;
        break;
      case '/review':
        page = <Review />;
        break;
      case '/assets':
        page = <Assets />;
        break;
      case '/operations':
        page = <Operations session={session} />;
        break;
      case '/accounts':
        page = <Accounts />;
        break;
      case '/commerce-products':
        page = <CommerceProducts session={session} />;
        break;
      case '/commerce-orders':
        page = <CommerceOrders session={session} />;
        break;
      case '/payment-settings':
        page = <PaymentSettings />;
        break;
      case '/verification-settings':
        page = <VerificationSettingsPage />;
        break;
      case '/commerce-finance':
        page = <CommerceFinance />;
        break;
      case '/commerce-users':
        page = <CommerceUsers />;
        break;
      case '/analytics':
        page = <Analytics />;
    }
  return (
    <div className="admin-shell">
      <aside className="sidebar">
        <Link href="/" className="brand">
          <span className="brand-mark">
            <img src={brandIcon} alt="" width={38} height={38} />
          </span>
          <span>
            <strong>{brand.name}</strong>
            <small>运营管理平台</small>
          </span>
        </Link>
        <p className="nav-caption">内容工作区</p>
        <nav aria-label="主导航">
          {visible.map((n) => (
            <Link
              key={n.path}
              href={n.path}
              className={selectedPath === n.path ? 'selected' : ''}
            >
              <Icon name={n.icon} />
              {n.label}
            </Link>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <div className="publish-tip">
            <b>内容发布须知</b>
            <p>
              上传完成后需先验收，
              <br />
              确认无误再发布。
            </p>
          </div>
          <div className="identity">
            <span className="avatar">
              {session.actor.username.slice(0, 1).toUpperCase()}
            </span>
            <span>
              <b>{session.actor.username}</b>
              <small>
                {session.actor.role === 'system_admin'
                  ? '全部管理权限'
                  : '运营账号'}
              </small>
            </span>
            <button
              className="icon-button"
              onClick={logout}
              aria-label="退出登录"
            >
              <Icon name="log-out" size={18} />
            </button>
          </div>
        </div>
      </aside>
      <div className="main-area">
        <header className="topbar">
          <div>
            内容工作区 <Icon name="chevron-right" size={14} />{' '}
            <b>{current?.label ?? '页面'}</b>
          </div>
          <span className="topbar-account">
            <span className="live-dot" />
            运营管理平台
            <span className="divider" />
            {session.actor.username}
          </span>
        </header>
        <main>
          {error && <Notice error>{error}</Notice>}
          {page}
        </main>
      </div>
    </div>
  );
}
function Login({
  onLogin,
  initialError,
}: {
  onLogin: (s: Session) => void;
  initialError: string;
}) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(initialError);
  return (
    <main className="login">
      <section className="login-story">
        <div className="brand">
          <span className="brand-mark">
            <img src={brandIcon} alt="" width={40} height={40} />
          </span>
          <strong>{brand.name} · 内容工作区</strong>
        </div>
        <div className="story-copy">
          <span className="eyebrow">让每个好故事，都有自己的舞台</span>
          <h1>
            好故事，
            <br />
            从这里开始。
          </h1>
          <p>
            从原片上传到每一次精彩播放，
            <br />
            有序管理内容，让创作抵达观众。
          </p>
        </div>
        <img src="/design/night.jpg" alt="" className="login-poster" />
        <small>{brand.title} · 运营管理平台</small>
      </section>
      <section className="login-form">
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setError('');
            const data = new FormData(e.currentTarget);
            try {
              const csrf = await api<{ csrfToken: string }>('/auth/csrf');
              const response = await fetch('/api/admin/auth/login', {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  'x-csrf-token': csrf.csrfToken,
                },
                body: JSON.stringify({
                  username: data.get('username'),
                  password: data.get('password'),
                }),
              });
              const result = await response.json();
              if (!response.ok)
                throw new Error(result.error?.message ?? '登录失败');
              onLogin(result as Session);
            } catch (e) {
              setError(errorText(e));
            } finally {
              setBusy(false);
            }
          }}
        >
          <span className="eyebrow">WELCOME BACK</span>
          <h2>登录运营工作台</h2>
          <p>使用管理员或运营账号继续</p>
          {error && <Notice error>{error}</Notice>}
          <label className="field">
            <span>账号</span>
            <input
              name="username"
              required
              autoComplete="username"
              maxLength={64}
              placeholder="请输入账号"
            />
          </label>
          <label className="field">
            <span>密码</span>
            <input
              name="password"
              type="password"
              required
              autoComplete="current-password"
              maxLength={128}
              placeholder="请输入密码"
            />
          </label>
          <Button type="submit" disabled={busy}>
            {busy ? '正在登录…' : '登录工作台'}
            <Icon name="arrow-up-right" size={18} />
          </Button>
          <small>账号由系统管理员分配。如需开通权限，请联系管理员。</small>
        </form>
        <footer>{brand.name} · 好故事，随时入戏。</footer>
      </section>
    </main>
  );
}
