'use client';
import Link from 'next/link';
import { currencyDigits } from '@shortvideo/contracts';
import { useState } from 'react';
import type {
  Session,
  Product,
  PurchaseOrder,
  Drama,
  Episode,
  Page,
  PaymentMethod,
  CreatorOption,
} from '@shortvideo/contracts';
import { api, useResource, errorText, dateText } from '../../lib/client';
import { Button, PageHeader, State, Notice, Modal, Field, Badge } from '../ui';
const methodNames: Record<PaymentMethod, string> = {
  app_store: 'App Store 内购',
  google_play: 'Google Play 内购',
  wechat: '微信支付',
  zpay_wechat: '微信支付（ZPAY）',
  zpay_alipay: '支付宝（ZPAY）',
  alipay: '支付宝',
  stripe: 'Stripe / 银行卡',
  apple_pay: 'Apple Pay',
  google_pay: 'Google Pay',
};
const money = (n: number, currency: string) =>
  new Intl.NumberFormat('zh-CN', {
    style: 'currency',
    currency,
    minimumFractionDigits: currencyDigits(currency),
    maximumFractionDigits: currencyDigits(currency),
  }).format(n / 10 ** currencyDigits(currency));
export function CommerceProducts({ session }: { session: Session }) {
  const list = useResource<Product[]>('/commerce/products'),
    dramas = useResource<Page<Drama>>('/dramas?limit=100');
  const capabilities = useResource<{
    enabled: boolean;
    distribution: string;
    methods: PaymentMethod[];
  }>('/commerce/products/capabilities');
  const [editing, setEditing] = useState<Product | null | undefined>(),
    [dramaId, setDrama] = useState(''),
    [episodeId, setEpisode] = useState(''),
    [kind, setKind] = useState<'episode' | 'drama'>('episode'),
    [amount, setAmount] = useState(''),
    [currency, setCurrency] = useState('CNY'),
    [status, setStatus] = useState<'active' | 'disabled'>('disabled'),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [message, setMessage] = useState('');
  const episodes = useResource<Episode[]>(
    dramaId ? '/episodes?dramaId=' + dramaId : null,
  );
  const open = (p: Product | null) => {
    setEditing(p);
    setDrama(p?.dramaId ?? '');
    setEpisode(p?.episodeId ?? '');
    setKind(p?.kind ?? 'episode');
    setCurrency(p?.prices[0]?.currency ?? 'CNY');
    setAmount(String(p?.prices[0]?.amountMinor ?? ''));
    setStatus(p?.status ?? 'disabled');
    setError('');
  };
  return (
    <>
      <PageHeader
        title="商品与价格"
        subtitle="管理单集与整剧购买，历史订单保留原价格。"
      >
        {session.actor.role === 'system_admin' && (
          <Link className="button secondary" href="/payment-settings">
            配置支付渠道
          </Link>
        )}
        <Button onClick={() => open(null)}>新增商品</Button>
      </PageHeader>
      {!capabilities.data?.enabled && (
        <Notice>
          支付尚未启用，当前不能收款或将分集改为付费。请先完成渠道配置与沙箱验收。
        </Notice>
      )}
      {capabilities.data?.enabled && (
        <Notice>
          当前发行渠道：{capabilities.data.distribution} · 已配置：
          {capabilities.data.methods.map((m) => methodNames[m]).join('、') ||
            '无'}
        </Notice>
      )}
      {message && <Notice>{message}</Notice>}
      {error && editing === undefined && <Notice error>{error}</Notice>}
      <section className="panel">
        <State
          loading={list.loading}
          error={list.error}
          retry={list.reload}
          empty={!list.data?.length}
          emptyTitle="还没有商品"
          emptyText="先创建单集或整剧商品，配置价格和售卖状态。"
        >
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>商品</th>
                  <th>类型</th>
                  <th>当前价格</th>
                  <th>状态</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {list.data?.map((p) => (
                  <tr key={p.id}>
                    <td>{p.title}</td>
                    <td>{p.kind === 'drama' ? '整剧' : '单集'}</td>
                    <td>
                      {p.prices.map((r) => (
                        <p key={r.id}>{money(r.amountMinor, r.currency)}</p>
                      ))}
                    </td>
                    <td>
                      <Badge status={p.status} />
                    </td>
                    <td>
                      <Button variant="ghost" onClick={() => open(p)}>
                        编辑价格
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </State>
      </section>
      {editing !== undefined && (
        <Modal
          title={editing ? '编辑商品价格' : '新增商品'}
          onClose={() => setEditing(undefined)}
        >
          <form
            className="form-stack"
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy(true);
              setError('');
              try {
                await api('/commerce/products', {
                  method: 'POST',
                  body: {
                    kind,
                    dramaId,
                    episodeId: kind === 'episode' ? episodeId : null,
                    status,
                    amountMinor: Number(amount),
                    currency,
                    ...(editing ? { rowVersion: editing.rowVersion } : {}),
                  },
                });
                setEditing(undefined);
                setMessage('商品已保存，价格变更不影响既有订单。');
                list.reload();
              } catch (e) {
                setError(errorText(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            {error && <Notice error>{error}</Notice>}
            <Field label="剧目">
              <select
                required
                value={dramaId}
                disabled={!!editing}
                onChange={(e) => {
                  setDrama(e.target.value);
                  setEpisode('');
                }}
              >
                <option value="">选择剧目</option>
                {dramas.data?.items.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.title}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="购买范围">
              <select
                value={kind}
                disabled={!!editing}
                onChange={(e) => setKind(e.target.value as 'episode' | 'drama')}
              >
                <option value="episode">单集</option>
                <option value="drama">整剧（包含本剧后续更新）</option>
              </select>
            </Field>
            {kind === 'episode' && (
              <Field label="分集">
                <select
                  required
                  value={episodeId}
                  disabled={!!editing}
                  onChange={(e) => setEpisode(e.target.value)}
                >
                  <option value="">选择分集</option>
                  {episodes.data?.map((ep) => (
                    <option key={ep.id} value={ep.id}>
                      第 {ep.episodeNo} 集 · {ep.title}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            <div className="form-row">
              <Field label="币种">
                <select
                  value={currency}
                  onChange={(e) => setCurrency(e.target.value)}
                >
                  {['CNY', 'USD', 'EUR', 'GBP', 'HKD', 'JPY'].map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
              </Field>
              <Field
                label={
                  currency === 'JPY'
                    ? '价格（日元整数）'
                    : '价格（最小货币单位，如 299 分）'
                }
              >
                <input
                  required
                  type="number"
                  min="1"
                  max="100000000"
                  step="1"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                />
              </Field>
            </div>
            <Field label="售卖状态">
              <select
                value={status}
                onChange={(e) =>
                  setStatus(e.target.value as 'active' | 'disabled')
                }
              >
                <option value="disabled">停用</option>
                <option value="active">启用</option>
              </select>
            </Field>
            <Notice>
              单集商品启用后，仍需在下方独立设置免费/付费。整剧已购用户不重复购买分集；已购单集购买整剧暂不抵扣。
            </Notice>
            <div className="modal-actions">
              <Button
                type="button"
                variant="secondary"
                onClick={() => setEditing(undefined)}
              >
                取消
              </Button>
              <Button disabled={busy}>{busy ? '保存中…' : '保存商品'}</Button>
            </div>
          </form>
        </Modal>
      )}
      <section className="panel">
        <div className="panel-heading">
          <h2>分集观看规则</h2>
        </div>
        <Field label="选择剧目">
          <select value={dramaId} onChange={(e) => setDrama(e.target.value)}>
            <option value="">选择剧目</option>
            {dramas.data?.items.map((d) => (
              <option key={d.id} value={d.id}>
                {d.title}
              </option>
            ))}
          </select>
        </Field>
        {dramaId && (
          <State
            loading={episodes.loading}
            error={episodes.error}
            retry={episodes.reload}
          >
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>分集</th>
                    <th>规则</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {episodes.data?.map((ep) => (
                    <tr key={ep.id}>
                      <td>
                        第 {ep.episodeNo} 集 · {ep.title}
                      </td>
                      <td>{ep.accessPolicy === 'paid' ? '付费' : '免费'}</td>
                      <td>
                        <Button
                          variant="ghost"
                          disabled={busy}
                          onClick={async () => {
                            setBusy(true);
                            setError('');
                            try {
                              await api(
                                '/commerce/products/episodes/' + ep.id,
                                {
                                  method: 'PUT',
                                  body: {
                                    policy:
                                      ep.accessPolicy === 'paid'
                                        ? 'free'
                                        : 'paid',
                                  },
                                },
                              );
                              episodes.reload();
                            } catch (e) {
                              setError(errorText(e));
                            } finally {
                              setBusy(false);
                            }
                          }}
                        >
                          {ep.accessPolicy === 'paid' ? '设为免费' : '设为付费'}
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </State>
        )}
      </section>
    </>
  );
}
export function CommerceOrders({ session }: { session: Session }) {
  const [cursor, setCursor] = useState('');
  const list = useResource<Page<PurchaseOrder>>(
    '/commerce/orders' + (cursor ? '?cursor=' + cursor : ''),
  );
  const [selected, setSelected] = useState<PurchaseOrder | null>(null),
    [reason, setReason] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [message, setMessage] = useState('');
  const statusNames: Record<string, string> = {
    pending: '待付款',
    paid: '已付款',
    expired: '已过期',
    cancelled: '已取消',
    refunded: '已退款',
  };
  return (
    <>
      <PageHeader
        title="订单与退款"
        subtitle="收款由支付渠道核验，退款仅撤销对应订单授予的权益。"
      />
      {error && !selected && <Notice error>{error}</Notice>}
      {message && <Notice>{message}</Notice>}
      <section className="panel">
        <State
          loading={list.loading}
          error={list.error}
          retry={list.reload}
          empty={!list.data?.items.length}
          emptyTitle="还没有购买订单"
          emptyText="用户购买单集或整剧后，订单会显示在这里。"
        >
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>商品 / 订单</th>
                  <th>金额</th>
                  <th>支付方式</th>
                  <th>状态</th>
                  <th>时间</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {list.data?.items.map((o) => (
                  <tr key={o.id}>
                    <td>
                      {o.title}
                      <p className="muted">{o.id}</p>
                      <small>用户 {o.userId}</small>
                    </td>
                    <td>{money(o.amountMinor, o.currency)}</td>
                    <td>{methodNames[o.method]}</td>
                    <td>{statusNames[o.status]}</td>
                    <td>{dateText(o.createdAt)}</td>
                    <td>
                      <Button
                        variant="ghost"
                        disabled={busy}
                        onClick={async () => {
                          setBusy(true);
                          try {
                            await api(
                              '/commerce/orders/' + o.id + '/reconcile',
                              { method: 'POST' },
                            );
                            list.reload();
                          } catch (e) {
                            setError(errorText(e));
                          } finally {
                            setBusy(false);
                          }
                        }}
                      >
                        核对支付状态
                      </Button>
                      {o.status === 'paid' &&
                        (o.method === 'app_store' ||
                          o.method === 'google_play') && (
                          <span className="muted">通过商店申请退款</span>
                        )}
                      {o.status === 'paid' &&
                        o.method !== 'app_store' &&
                        o.method !== 'google_play' &&
                        session.actor.permissions.includes('refunds:write') && (
                          <Button
                            variant="ghost"
                            onClick={() => {
                              setSelected(o);
                              setReason('');
                              setError('');
                            }}
                          >
                            全额退款
                          </Button>
                        )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </State>
        <div className="pagination">
          <Button
            variant="secondary"
            onClick={() => setCursor('')}
            disabled={!cursor}
          >
            回到第一页
          </Button>
          <Button
            variant="secondary"
            disabled={!list.data?.nextCursor}
            onClick={() => setCursor(list.data?.nextCursor ?? '')}
          >
            下一页
          </Button>
        </div>
      </section>
      {selected && (
        <Modal title="确认全额退款" onClose={() => setSelected(null)}>
          <form
            className="form-stack"
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy(true);
              try {
                await api('/commerce/orders/' + selected.id + '/refund', {
                  method: 'POST',
                  body: { reason },
                });
                setSelected(null);
                setMessage('退款已提交，完成状态以渠道核对结果为准。');
                list.reload();
              } catch (e) {
                setError(errorText(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            <p>
              {selected.title} ·{' '}
              {money(selected.amountMinor, selected.currency)}
            </p>
            <Notice>
              退款成功后会撤销本次交易的观看权益，其他有效购买权益保留。
            </Notice>
            {error && <Notice error>{error}</Notice>}
            <Field label="退款原因">
              <textarea
                required
                maxLength={500}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            </Field>
            <div className="modal-actions">
              <Button
                type="button"
                variant="secondary"
                onClick={() => setSelected(null)}
              >
                取消
              </Button>
              <Button variant="danger" disabled={busy}>
                确认退款
              </Button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
export function CommerceUsers() {
  const [cursor, setCursor] = useState('');
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const list = useResource<
    Page<
      CreatorOption & {
        status: string;
        createdAt: string;
        creatorEnabled: boolean;
      }
    >
  >(
    '/commerce/users?' +
      new URLSearchParams({
        ...(search ? { q: search } : {}),
        ...(cursor ? { cursor } : {}),
      }).toString(),
  );
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  return (
    <>
      <PageHeader
        title="用户管理"
        subtitle="禁用会撤销该用户全部登录会话，注销用户的财务记录保留。"
      />
      {error && <Notice error>{error}</Notice>}
      <section className="panel">
        <form
          className="filters"
          onSubmit={(e) => {
            e.preventDefault();
            setCursor('');
            setSearch(query.trim());
          }}
        >
          <div className="search-input">
            <input
              aria-label="用户昵称或 ID"
              placeholder="完整昵称或用户 ID"
              value={query}
              maxLength={80}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <Button type="submit" variant="secondary">
            查找用户
          </Button>
        </form>
        <State
          loading={list.loading}
          error={list.error}
          retry={list.reload}
          empty={!list.data?.items.length}
          emptyTitle={search ? '未找到匹配账号' : '还没有注册用户'}
          emptyText="用户完成邮箱注册或手机号登录后，可在这里开通创作者身份。"
        >
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>用户</th>
                  <th>状态</th>
                  <th>创作者</th>
                  <th>注册时间</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {list.data?.items.map((u) => (
                  <tr key={u.id}>
                    <td>
                      {u.displayName}
                      <p className="muted">{u.id}</p>
                    </td>
                    <td>
                      {u.status === 'closed' ? (
                        '已注销'
                      ) : (
                        <Badge status={u.status} />
                      )}
                    </td>
                    <td>{u.creatorEnabled ? '已开通' : '未开通'}</td>
                    <td>{dateText(u.createdAt)}</td>
                    <td>
                      {u.status === 'active' && (
                        <Button
                          disabled={busy}
                          variant="ghost"
                          onClick={async () => {
                            setBusy(true);
                            setError('');
                            try {
                              await api(
                                '/commerce/users/' + u.id + '/creator',
                                {
                                  method: 'PUT',
                                  body: { enabled: !u.creatorEnabled },
                                },
                              );
                              list.reload();
                            } catch (e) {
                              setError(errorText(e));
                            } finally {
                              setBusy(false);
                            }
                          }}
                        >
                          {u.creatorEnabled
                            ? '关闭创作者身份'
                            : '开通创作者身份'}
                        </Button>
                      )}
                      {u.status !== 'closed' && (
                        <Button
                          disabled={busy}
                          variant="ghost"
                          onClick={async () => {
                            setBusy(true);
                            try {
                              await api('/commerce/users/' + u.id, {
                                method: 'PUT',
                                body: {
                                  status:
                                    u.status === 'active'
                                      ? 'disabled'
                                      : 'active',
                                },
                              });
                              list.reload();
                            } catch (e) {
                              setError(errorText(e));
                            } finally {
                              setBusy(false);
                            }
                          }}
                        >
                          {u.status === 'active' ? '禁用用户' : '启用用户'}
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </State>
        <div className="pagination">
          <Button
            variant="secondary"
            onClick={() => setCursor('')}
            disabled={!cursor}
          >
            回到第一页
          </Button>
          <Button
            variant="secondary"
            disabled={!list.data?.nextCursor}
            onClick={() => setCursor(list.data?.nextCursor ?? '')}
          >
            下一页
          </Button>
        </div>
      </section>
    </>
  );
}

interface FinanceRun {
  id: string;
  provider: string;
  bill_date: string;
  status: string;
  attempts: number;
  row_count: number;
  error_code: string | null;
}
interface FinanceIssue {
  id: string;
  reference: string;
  code: string;
  status: string;
}
interface FinanceInbox {
  id: string;
  provider: string;
  status: string;
  attempts: number;
  error_code: string | null;
}
export function CommerceFinance() {
  const stores = useResource<{
    inbox: {
      id: string;
      status: string;
      attempts: number;
      error_code: string | null;
    }[];
    purchases: {
      order_id: string;
      acknowledged: boolean;
      attention: boolean;
      error_code: string | null;
    }[];
  }>('/commerce/finance/stores');
  const runs = useResource<FinanceRun[]>('/commerce/finance/runs');
  const issues = useResource<FinanceIssue[]>('/commerce/finance/issues');
  const inbox = useResource<FinanceInbox[]>('/commerce/finance/inbox');
  const alerts = useResource<{ id: string; code: string; reference: string }[]>(
    '/commerce/finance/alerts',
  );
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [provider, setProvider] = useState('stripe'),
    [date, setDate] = useState('');
  const execute = async (path: string, body: object) => {
    setBusy(true);
    setError('');
    try {
      await api(path, { method: 'POST', body });
      runs.reload();
      issues.reload();
      inbox.reload();
      alerts.reload();
      stores.reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <PageHeader
        title="财务对账"
        subtitle="仅根据渠道查单核验交易；重试不会直接标记付款。"
      />
      {error && <Notice error>{error}</Notice>}
      <div className="form-row">
        <select value={provider} onChange={(e) => setProvider(e.target.value)}>
          <option value="stripe">Stripe</option>
          <option value="wechat">微信</option>
          <option value="alipay">支付宝</option>
        </select>
        <input
          type="date"
          value={date}
          onChange={(e) => setDate(e.target.value)}
        />
        <Button
          disabled={busy || !date}
          onClick={() =>
            void execute('/commerce/finance/runs', { provider, date })
          }
        >
          发起账日核对
        </Button>
      </div>
      <h2>运行记录</h2>
      <State loading={runs.loading} error={runs.error} />
      <table>
        <thead>
          <tr>
            <th>渠道 / 账日</th>
            <th>状态</th>
            <th>行数 / 尝试</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          {runs.data?.map((r) => (
            <tr key={r.id}>
              <td>
                {r.provider} / {r.bill_date}
              </td>
              <td>
                {r.status} {r.error_code}
              </td>
              <td>
                {r.row_count} / {r.attempts}
              </td>
              <td>
                <Button
                  disabled={busy || r.status === 'processing'}
                  onClick={() =>
                    void execute('/commerce/finance/retry/runs/' + r.id, {})
                  }
                >
                  重试
                </Button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <h2>待处理差异</h2>
      <table>
        <thead>
          <tr>
            <th>交易引用</th>
            <th>原因</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          {issues.data?.map((r) => (
            <tr key={r.id}>
              <td>{r.reference}</td>
              <td>
                {r.code} / {r.status}
              </td>
              <td>
                <Button
                  disabled={busy}
                  onClick={() =>
                    void execute('/commerce/finance/retry/issues/' + r.id, {})
                  }
                >
                  重新核验
                </Button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <h2>通知积压</h2>
      <table>
        <thead>
          <tr>
            <th>渠道</th>
            <th>状态</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          {inbox.data?.map((r) => (
            <tr key={r.id}>
              <td>{r.provider}</td>
              <td>
                {r.status} / {r.attempts} {r.error_code}
              </td>
              <td>
                <Button
                  disabled={busy || r.status === 'processing'}
                  onClick={() =>
                    void execute('/commerce/finance/retry/inbox/' + r.id, {})
                  }
                >
                  重试
                </Button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <h2>商店购买恢复</h2>
      <State
        loading={stores.loading}
        error={stores.error}
        retry={stores.reload}
      >
        {!stores.data?.inbox.length && !stores.data?.purchases.length && (
          <p className="muted">暂无待处理商店交易。</p>
        )}
        {stores.data?.inbox.map((r) => (
          <div className="panel" key={r.id}>
            <p>
              {r.id} · {r.status} / {r.attempts} · {r.error_code}
            </p>
            <Button
              disabled={busy || r.status === 'processing'}
              onClick={() =>
                void execute('/commerce/finance/stores/retry/inbox/' + r.id, {})
              }
            >
              重试通知核验
            </Button>
          </div>
        ))}
        {stores.data?.purchases.map((r) => (
          <div className="panel" key={r.order_id}>
            <p>
              {r.order_id} · {r.acknowledged ? '已确认' : '待商店确认'} ·{' '}
              {r.error_code}
            </p>
            <Button
              disabled={busy}
              onClick={() =>
                void execute(
                  '/commerce/finance/stores/retry/purchase/' + r.order_id,
                  {},
                )
              }
            >
              重新核验交易
            </Button>
          </div>
        ))}
      </State>
      <h2>运维告警</h2>
      {alerts.data?.map((r) => (
        <Notice key={r.id}>
          {r.code} · {r.reference}
        </Notice>
      ))}
    </>
  );
}
