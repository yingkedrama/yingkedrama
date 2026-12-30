'use client';

import { useCallback, useEffect, useState } from 'react';
import type {
  AccountAvatar,
  CreatorWebProfile,
  CreatorOverview,
  CreatorWork,
  Page,
} from '@shortvideo/contracts';
import { maxAvatarBytes } from '@shortvideo/contracts';
import { message, PortalError, request } from '../lib/client';
import { Brand, Login } from './login';

import { ReportExport } from './report-export';
import { Overview, WorkTable } from './reports';
import { Publications } from './publications';
import { UploadProvider } from './batch-upload';
import { Studio } from './studio';

interface WorksPage extends Page<CreatorWork> {
  workCount?: number;
}

type View = 'overview' | 'works' | 'studio' | 'publications';
type Result =
  | { tab: 'overview'; data: CreatorOverview }
  | { tab: 'works'; data: WorksPage };

export function CreatorPortal() {
  const [creator, setCreator] = useState<CreatorWebProfile | null>(null);
  const [checking, setChecking] = useState(true);
  const [notice, setNotice] = useState('');
  const expire = useCallback((value: string) => {
    setCreator(null);
    setNotice(value);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void request<CreatorWebProfile>('session', undefined, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setCreator(result);
      })
      .catch((error: unknown) => {
        if (
          !controller.signal.aborted &&
          !(error instanceof PortalError && error.status === 401)
        )
          setNotice(message(error));
      })
      .finally(() => {
        if (!controller.signal.aborted) setChecking(false);
      });
    return () => controller.abort();
  }, []);

  if (checking)
    return (
      <main className="boot" role="status">
        <Brand />
        <p>正在检查登录状态…</p>
      </main>
    );
  if (!creator)
    return (
      <Login
        notice={notice}
        onLogin={(value) => {
          setNotice('');
          setCreator(value);
        }}
      />
    );
  return (
    <UploadProvider>
      <Workspace creator={creator} onExit={expire} />
    </UploadProvider>
  );
}

function Workspace({
  creator,
  onExit,
}: {
  creator: CreatorWebProfile;
  onExit: (message: string) => void;
}) {
  const [tab, setTab] = useState<View>('overview');
  const [initialDramaId, setInitialDramaId] = useState<string | null>(null);
  const [days, setDays] = useState(7);
  const [cursors, setCursors] = useState<string[]>(['']);
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(true);
  const [exiting, setExiting] = useState(false);
  const [logoutError, setLogoutError] = useState('');
  const [avatarId, setAvatarId] = useState(creator.avatarId);
  const [failedAvatarId, setFailedAvatarId] = useState<string | null>(null);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [avatarStatus, setAvatarStatus] = useState({ text: '', failed: false });
  const cursor = cursors.at(-1) ?? '';

  useEffect(() => {
    if (tab === 'studio' || tab === 'publications') return;
    const controller = new AbortController();
    const query =
      '?days=' +
      days +
      (tab === 'works' && cursor
        ? '&cursor=' + encodeURIComponent(cursor)
        : '');
    const load =
      tab === 'overview'
        ? request<CreatorOverview>(
            'overview' + query,
            undefined,
            controller.signal,
          ).then((data): Result => ({ tab, data }))
        : request<WorksPage>(
            'works' + query,
            undefined,
            controller.signal,
          ).then((data): Result => ({ tab, data }));
    void load
      .then((value) => {
        if (!controller.signal.aborted) setResult(value);
      })
      .catch((failure: unknown) => {
        if (controller.signal.aborted) return;
        if (
          failure instanceof PortalError &&
          (failure.status === 401 || failure.status === 403)
        ) {
          onExit(message(failure));
        } else {
          setError(message(failure));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, [tab, days, cursor, revision, onExit]);

  function resetView() {
    setResult(null);
    setBusy(true);
    setError('');
  }

  function changeTab(value: View) {
    if (value === tab) return;
    resetView();
    setCursors(['']);
    setInitialDramaId(null);
    setTab(value);
  }

  function changeDays(value: number) {
    if (value === days) return;
    resetView();
    setCursors(['']);
    setDays(value);
  }

  function reload() {
    resetView();
    setRevision((value) => value + 1);
  }

  function turnPage(next: string | null) {
    resetView();
    setCursors((values) => (next ? [...values, next] : values.slice(0, -1)));
  }

  async function logout() {
    setExiting(true);
    setLogoutError('');
    try {
      await request('logout', {});
      onExit('');
    } catch (failure) {
      setLogoutError(message(failure));
      setExiting(false);
    }
  }

  async function changeAvatar(file: File) {
    if (avatarBusy || exiting) return;
    if (file.size > maxAvatarBytes) {
      setAvatarStatus({ text: '头像图片最大 3 MB', failed: true });
      return;
    }
    const form = new FormData();
    form.set('avatar', file);
    setAvatarBusy(true);
    setAvatarStatus({ text: '', failed: false });
    try {
      const updated = await request<AccountAvatar>('avatar', form);
      setFailedAvatarId(null);
      setAvatarId(updated.avatarId);
      setAvatarStatus({ text: '头像已更新', failed: false });
    } catch (failure) {
      if (failure instanceof PortalError && failure.status === 401)
        onExit(message(failure));
      else setAvatarStatus({ text: message(failure), failed: true });
    } finally {
      setAvatarBusy(false);
    }
  }

  const title = {
    overview: '数据概览',
    works: '我的作品',
    studio: '剧目管理',
    publications: '主页与动态',
  }[tab];
  const isEmpty =
    (result?.tab === 'overview' && result.data.workCount === 0) ||
    (result?.tab === 'works' && !cursor && result.data.items.length === 0);

  return (
    <div className="shell">
      <aside className="sidebar">
        <Brand />
        <nav aria-label="创作者工作台">
          <button
            aria-current={tab === 'overview' ? 'page' : undefined}
            onClick={() => changeTab('overview')}
          >
            数据概览
          </button>
          <button
            aria-current={tab === 'works' ? 'page' : undefined}
            onClick={() => changeTab('works')}
          >
            我的作品
          </button>
          <button
            aria-current={tab === 'studio' ? 'page' : undefined}
            onClick={() => changeTab('studio')}
          >
            剧目管理
          </button>
          <button
            aria-current={tab === 'publications' ? 'page' : undefined}
            onClick={() => changeTab('publications')}
          >
            主页与动态
          </button>
        </nav>
        <div className="identity">
          <span className="avatar" aria-hidden="true">
            {avatarId && avatarId !== failedAvatarId ? (
              <img
                src={'/api/creator/avatar?id=' + encodeURIComponent(avatarId)}
                alt=""
                onError={() => setFailedAvatarId(avatarId)}
              />
            ) : (
              creator.displayName.slice(0, 1)
            )}
          </span>
          <div>
            <strong>{creator.displayName}</strong>
            <span>创作者账号</span>
          </div>
        </div>
      </aside>
      <div className="workspace">
        <header className="topbar">
          <div className="breadcrumb">
            <strong>创作者工作台</strong>
            <span aria-hidden="true">/</span>
            <span>{title}</span>
          </div>
          <div className="account-actions">
            <label className="secondary studio-picker">
              {avatarBusy ? '上传头像中…' : '更换头像'}
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp"
                disabled={avatarBusy || exiting}
                onChange={(event) => {
                  const file = event.currentTarget.files?.[0];
                  event.currentTarget.value = '';
                  if (file) void changeAvatar(file);
                }}
              />
            </label>
            <button
              className="secondary logout"
              onClick={() => void logout()}
              disabled={exiting || avatarBusy}
            >
              退出登录
            </button>
          </div>
        </header>
        {avatarStatus.text && (
          <p
            className="avatar-status"
            role={avatarStatus.failed ? 'alert' : 'status'}
          >
            {avatarStatus.text}
          </p>
        )}
        {logoutError && tab === 'studio' && (
          <div className="content">
            <div className="notice" role="alert">
              {logoutError}
            </div>
          </div>
        )}
        {tab === 'publications' ? (
          <Publications />
        ) : tab === 'studio' ? (
          <Studio onExit={onExit} initialDramaId={initialDramaId} />
        ) : (
          <main className="content" aria-busy={busy}>
            <div className="page-heading">
              <div>
                <h1>{title}</h1>
                <p className="muted">
                  {tab === 'overview'
                    ? '查看已绑定作品的净销售额与观看表现。'
                    : '按作品查看销售、观看与周期表现。'}
                </p>
              </div>
              {!isEmpty && (
                <div className="tools">
                  <div className="segmented" role="group" aria-label="统计周期">
                    <button
                      aria-pressed={days === 7}
                      onClick={() => changeDays(7)}
                    >
                      最近 7 天
                    </button>
                    <button
                      aria-pressed={days === 30}
                      onClick={() => changeDays(30)}
                    >
                      最近 30 天
                    </button>
                  </div>
                  <button
                    className="secondary"
                    onClick={reload}
                    disabled={busy}
                    aria-label="刷新数据"
                  >
                    刷新
                  </button>
                  {result && !exiting && (
                    <ReportExport
                      key={tab + days}
                      days={days}
                      onExit={onExit}
                      disabled={busy}
                    />
                  )}
                </div>
              )}
            </div>
            {(error || logoutError) && (
              <div className="notice" role="alert">
                {logoutError || error}
                {error && (
                  <button className="secondary" onClick={reload}>
                    重试
                  </button>
                )}
              </div>
            )}
            {busy && (
              <div className="panel empty" role="status">
                正在加载作品数据…
              </div>
            )}
            {result?.tab === 'overview' && (
              <Overview
                data={result.data}
                days={days}
                openWorks={() => changeTab('works')}
              />
            )}
            {result?.tab === 'works' && (
              <>
                <WorkTable
                  onManage={(id) => {
                    changeTab('studio');
                    setInitialDramaId(id);
                  }}
                  works={result.data.items}
                  workCount={result.data.workCount}
                  days={days}
                />
                {(cursors.length > 1 || result.data.nextCursor) && (
                  <div className="pagination">
                    <button
                      className="secondary"
                      disabled={cursors.length === 1 || busy}
                      onClick={() => turnPage(null)}
                    >
                      上一页
                    </button>
                    <span>第 {cursors.length} 页</span>
                    <button
                      className="secondary"
                      disabled={!result.data.nextCursor || busy}
                      onClick={() => {
                        if (result.data.nextCursor)
                          turnPage(result.data.nextCursor);
                      }}
                    >
                      下一页
                    </button>
                  </div>
                )}
              </>
            )}
            <footer className="definition">
              <strong>统计口径</strong>
              <p>
                {tab === 'overview'
                  ? '净销售额已扣除成功退款，按支付币种展示。观看人数按所选周期去重，累计追剧按当前总量展示。'
                  : '作品列表仅显示已绑定剧目。周期对比采用上一等长周期，净销售额按支付币种展示。'}
              </p>
            </footer>
          </main>
        )}
      </div>
    </div>
  );
}
