'use client';

import { useCallback, useEffect, useState } from 'react';
import type {
  CreatorOption,
  CreatorOverview,
  CreatorSale,
  CreatorWork,
  Page,
} from '@shortvideo/contracts';
import { message, PortalError, request } from '../lib/client';
import { Brand, Login } from './login';

const count = new Intl.NumberFormat('zh-CN');
const signed = new Intl.NumberFormat('zh-CN', { signDisplay: 'exceptZero' });
const date = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
});

function money({ currency, netMinor }: CreatorSale) {
  const amount = BigInt(netMinor);
  if (currency === 'JPY') return count.format(amount) + ' JPY';
  return (
    count.format(amount / 100n) +
    '.' +
    (amount % 100n).toString().padStart(2, '0') +
    ' ' +
    currency
  );
}

function Sales({ sales }: { sales: CreatorSale[] }) {
  return sales.length ? (
    <ul className="sales">
      {sales.map((sale) => (
        <li key={sale.currency}>{money(sale)}</li>
      ))}
    </ul>
  ) : (
    <span className="muted">暂无销售</span>
  );
}

function Icon({ name }: { name: string }) {
  return <img width={18} height={18} src={'/icons/' + name + '.svg'} alt="" />;
}

type View = 'overview' | 'works';
type Result =
  | { tab: 'overview'; data: CreatorOverview }
  | { tab: 'works'; data: Page<CreatorWork> };

export function CreatorPortal() {
  const [creator, setCreator] = useState<CreatorOption | null>(null);
  const [checking, setChecking] = useState(true);
  const [notice, setNotice] = useState('');
  const expire = useCallback((value: string) => {
    setCreator(null);
    setNotice(value);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void request<CreatorOption>('session', undefined, controller.signal)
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
  return <Workspace creator={creator} onExit={expire} />;
}

function Workspace({
  creator,
  onExit,
}: {
  creator: CreatorOption;
  onExit: (message: string) => void;
}) {
  const [tab, setTab] = useState<View>('overview');
  const [days, setDays] = useState(7);
  const [cursors, setCursors] = useState<string[]>(['']);
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(true);
  const [exiting, setExiting] = useState(false);
  const [logoutError, setLogoutError] = useState('');
  const cursor = cursors.at(-1) ?? '';

  useEffect(() => {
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
        : request<Page<CreatorWork>>(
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

  return (
    <div className="shell">
      <aside className="sidebar">
        <Brand />
        <nav aria-label="创作者工作台">
          <button
            aria-current={tab === 'overview' ? 'page' : undefined}
            onClick={() => changeTab('overview')}
          >
            <Icon name="house" />
            数据概览
          </button>
          <button
            aria-current={tab === 'works' ? 'page' : undefined}
            onClick={() => changeTab('works')}
          >
            <Icon name="list-video" />
            我的作品
          </button>
        </nav>
        <div className="identity">
          <span className="avatar" aria-hidden="true">
            {creator.displayName.slice(0, 1)}
          </span>
          <div>
            <strong>{creator.displayName}</strong>
            <span>创作者账号</span>
          </div>
        </div>
      </aside>
      <div className="workspace">
        <header className="topbar">
          <span>
            创作者工作台{' '}
            <span className="breadcrumb">
              / {tab === 'overview' ? '数据概览' : '我的作品'}
            </span>
          </span>
          <button
            className="secondary logout"
            onClick={() => void logout()}
            disabled={exiting}
          >
            <Icon name="log-out" />
            退出登录
          </button>
        </header>
        <main className="content" aria-busy={busy}>
          <div className="page-heading">
            <div>
              <h1>{tab === 'overview' ? '数据概览' : '我的作品'}</h1>
              <p className="muted">
                {tab === 'overview'
                  ? '查看已绑定作品的净销售额与观看表现。'
                  : '查看每部作品的销售、影响力和周期变化。'}
              </p>
            </div>
            <div className="tools">
              <div className="segmented" role="group" aria-label="统计周期">
                <button aria-pressed={days === 7} onClick={() => changeDays(7)}>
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
                className="secondary refresh"
                onClick={reload}
                disabled={busy}
                aria-label="刷新数据"
              >
                <Icon name="refresh-cw" />
              </button>
            </div>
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
              <WorkTable works={result.data.items} days={days} />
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
          <details className="definition">
            <summary>统计口径</summary>
            <p>
              统计从剧目绑定后开始。净销售额按币种展示，仅计入已核验的真实交易并扣除成功退款。可结算分成、结算单和提现待上线。
            </p>
            <p>
              播放按开播会话去重，观看人数按账号或游客身份去重。累计追剧为绑定后仍有效的追剧记录。
            </p>
          </details>
        </main>
      </div>
    </div>
  );
}

function Overview({
  data,
  days,
  openWorks,
}: {
  data: CreatorOverview;
  days: number;
  openWorks: () => void;
}) {
  return (
    <>
      <section className="sales-panel panel" aria-label="作品净销售额">
        <div className="sales-heading">
          <h2>作品净销售额</h2>
          <span>最近 {days} 天</span>
        </div>
        <div className="total-money">
          <Sales sales={data.sales} />
        </div>
        <p>已扣除成功退款，按支付币种显示。</p>
      </section>
      <section className="metrics" aria-label="作品指标">
        {(
          [
            ['已绑定作品', data.workCount],
            ['播放次数', data.plays],
            ['观看人数', data.viewers],
            ['累计追剧', data.favorites],
          ] as const
        ).map(([label, value]) => (
          <div className="metric panel" key={label}>
            <span>{label}</span>
            <strong>{count.format(value)}</strong>
          </div>
        ))}
      </section>
      <section className="panel work-link">
        <div>
          <h2>作品表现</h2>
          <p className="muted">按作品查看销售、播放和上一周期对比。</p>
        </div>
        <button className="secondary" onClick={openWorks}>
          查看我的作品
        </button>
      </section>
    </>
  );
}

function growth(current: number, previous: number) {
  const difference = current - previous;
  return (
    <span
      className={difference > 0 ? 'gain' : difference < 0 ? 'loss' : 'muted'}
    >
      {signed.format(difference)}
    </span>
  );
}

function WorkTable({ works, days }: { works: CreatorWork[]; days: number }) {
  if (!works.length)
    return (
      <section className="panel empty">
        <Icon name="list-video" />
        <h2>暂无作品</h2>
        <p className="muted">请联系运营核对剧目归属。</p>
      </section>
    );
  return (
    <section className="panel table-panel">
      <header>
        <h2>作品数据</h2>
        <p className="muted">括号内为较前 {days} 天的变化量。</p>
      </header>
      <div className="table-scroll" tabIndex={0} aria-label="作品统计表">
        <table>
          <thead>
            <tr>
              <th scope="col">作品</th>
              <th scope="col">净销售额</th>
              <th scope="col">播放次数</th>
              <th scope="col">观看人数</th>
              <th scope="col">累计追剧</th>
            </tr>
          </thead>
          <tbody>
            {works.map((work) => (
              <tr key={work.id}>
                <th scope="row">
                  <strong>{work.title}</strong>
                  <span className="muted">
                    绑定于 {date.format(new Date(work.boundAt))}
                  </span>
                </th>
                <td>
                  <Sales sales={work.sales} />
                </td>
                <td>
                  {count.format(work.plays)}{' '}
                  {work.previousComplete && (
                    <>（{growth(work.plays, work.previousPlays)}）</>
                  )}
                </td>
                <td>
                  {count.format(work.viewers)}{' '}
                  {work.previousComplete && (
                    <>（{growth(work.viewers, work.previousViewers)}）</>
                  )}
                </td>
                <td>{count.format(work.favorites)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {works.some((work) => !work.previousComplete) && (
        <p className="table-note muted">
          绑定时间较短的作品将在累积完整上期数据后显示变化。
        </p>
      )}
    </section>
  );
}
