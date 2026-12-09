'use client';
import Link from 'next/link';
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
  DramaPricing,
} from '@shortvideo/contracts';
import {
  api,
  useResource,
  errorText,
  dateText,
  RequestError,
} from '../../lib/client';
import { Button, PageHeader, State, Notice, Modal, Field, Badge } from '../ui';
import { money, ProductPriceForm } from '../product-price-form';
import { ProductQuoteReview } from '../product-quote-review';
import {
  DramaPricingPanel,
  dramaPricingPath,
  paidTransitionPath,
} from '../drama-pricing';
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
export function CommerceProducts({ session }: { session: Session }) {
  const list = useResource<Product[]>('/commerce/products'),
    dramas = useResource<Page<Drama>>('/dramas?limit=100');
  const capabilities = useResource<{
    enabled: boolean;
    methods: PaymentMethod[];
  }>('/commerce/products/capabilities');
  const [editing, setEditing] = useState<Product | null | undefined>(),
    [dramaId, setDrama] = useState(''),
    [ruleDramaId, setRuleDrama] = useState(''),
    [episodeId, setEpisode] = useState(''),
    [kind, setKind] = useState<'episode' | 'drama'>('episode'),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [message, setMessage] = useState('');
  const [pricingRevision, setPricingRevision] = useState(0);
  const rulePricing = useResource<DramaPricing>(
    ruleDramaId ? dramaPricingPath(ruleDramaId) : null,
  );
  const episodes = useResource<Episode[]>(
    dramaId ? '/episodes?dramaId=' + dramaId : null,
  );
  const ruleEpisodes = useResource<Episode[]>(
    ruleDramaId ? '/episodes?dramaId=' + ruleDramaId : null,
  );
  const ruleProducts = useResource<Product[]>(
    ruleDramaId ? '/commerce/products?dramaId=' + ruleDramaId : null,
  );
  const ruleProductsByEpisode = new Map(
    ruleProducts.data?.map((product) => [product.episodeId, product]),
  );
  const open = (p: Product | null) => {
    setEditing(p);
    setDrama(p?.dramaId ?? '');
    setEpisode(p?.episodeId ?? '');
    setKind(p?.kind ?? 'episode');
    setError('');
  };
  return (
    <>
      <PageHeader
        title="商品与价格"
        subtitle="按剧目设置付费起始集、单集统一价和整剧买断价。"
      >
        {session.actor.role === 'system_admin' && (
          <Link className="button secondary" href="/payment-settings">
            配置支付渠道
          </Link>
        )}
      </PageHeader>
      {!capabilities.data?.enabled && (
        <Notice>
          暂无配置完整的支付渠道，请先填写商户凭证和通知地址。配置完成后自动可用。
        </Notice>
      )}
      {capabilities.data?.enabled && (
        <Notice>
          当前可用支付渠道：
          {capabilities.data.methods.map((m) => methodNames[m]).join('、') ||
            '无'}
        </Notice>
      )}
      <section className="panel">
        <Field label="选择剧目">
          <select
            value={ruleDramaId}
            onChange={(event) => setRuleDrama(event.target.value)}
          >
            <option value="">请选择要设置付费规则的剧目</option>
            {dramas.data?.items.map((drama) => (
              <option key={drama.id} value={drama.id}>
                {drama.title}
              </option>
            ))}
          </select>
        </Field>
        {dramas.error && <Notice error>{dramas.error}</Notice>}
      </section>
      {ruleDramaId && (
        <DramaPricingPanel
          key={ruleDramaId + ':' + pricingRevision}
          dramaId={ruleDramaId}
          paymentsEnabled={Boolean(capabilities.data?.enabled)}
          onSaved={() => {
            list.reload();
            ruleEpisodes.reload();
            ruleProducts.reload();
            rulePricing.reload();
          }}
        />
      )}
      <ProductQuoteReview
        onApproved={() => {
          list.reload();
          ruleProducts.reload();
          ruleEpisodes.reload();
          rulePricing.reload();
          setPricingRevision((revision) => revision + 1);
        }}
      />
      {message && <Notice>{message}</Notice>}
      {error && editing === undefined && <Notice error>{error}</Notice>}
      <details className="panel">
        <summary>商品明细与历史商品</summary>
        <div className="actions">
          <Button variant="secondary" onClick={() => open(null)}>
            新增历史模式商品
          </Button>
        </div>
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
                      <Badge
                        status={p.status}
                        label={p.status === 'active' ? '售卖启用' : '售卖停用'}
                      />
                    </td>
                    <td>
                      {p.managedPricing ? (
                        '按剧目规则生成'
                      ) : (
                        <Button variant="ghost" onClick={() => open(p)}>
                          编辑商品
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </State>
      </details>
      {editing !== undefined && (
        <Modal
          title={editing ? '编辑商品' : '新增商品'}
          onClose={() => {
            if (!busy) setEditing(undefined);
          }}
        >
          <ProductPriceForm
            product={editing}
            target={{
              kind,
              dramaId,
              episodeId: kind === 'episode' ? episodeId : null,
            }}
            onBusyChange={setBusy}
            onSaved={(_, status) => {
              setEditing(undefined);
              setMessage(
                kind === 'episode' && status === 'active'
                  ? '商品已保存，本集已设为付费观看。'
                  : '商品已保存。',
              );
              list.reload();
              if (dramaId === ruleDramaId) {
                ruleProducts.reload();
                ruleEpisodes.reload();
              }
            }}
            fields={
              <>
                <Field label="剧目">
                  <select
                    required
                    value={dramaId}
                    disabled={busy || !!editing}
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
                    disabled={busy || !!editing}
                    onChange={(e) =>
                      setKind(e.target.value as 'episode' | 'drama')
                    }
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
                      disabled={busy || !!editing}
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
              </>
            }
          />
        </Modal>
      )}
      {ruleDramaId && (
        <details className="panel">
          <summary>分集观看明细</summary>
          <State
            loading={
              ruleEpisodes.loading ||
              ruleProducts.loading ||
              rulePricing.loading
            }
            error={
              ruleEpisodes.error || ruleProducts.error || rulePricing.error
            }
            retry={() => {
              ruleEpisodes.reload();
              ruleProducts.reload();
              rulePricing.reload();
            }}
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
                  {ruleEpisodes.data?.map((ep) => {
                    const product = ruleProductsByEpisode.get(ep.id);
                    return (
                      <tr key={ep.id}>
                        <td>
                          第 {ep.episodeNo} 集 · {ep.title}
                        </td>
                        <td>{ep.accessPolicy === 'paid' ? '付费' : '免费'}</td>
                        <td>
                          {rulePricing.data ? (
                            '按剧目规则生效'
                          ) : product?.status === 'active' ? (
                            ep.accessPolicy === 'paid' ? (
                              '随单集售卖生效'
                            ) : (
                              <Button
                                variant="ghost"
                                onClick={() => open(product)}
                              >
                                更新售卖设置
                              </Button>
                            )
                          ) : (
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
                                  ruleEpisodes.reload();
                                } catch (e) {
                                  if (
                                    e instanceof RequestError &&
                                    e.code ===
                                      'PAID_MEDIA_TRANSITION_REQUIRED' &&
                                    ruleDramaId
                                  ) {
                                    try {
                                      await api(
                                        paidTransitionPath(ruleDramaId),
                                        {
                                          method: 'POST',
                                          body: {
                                            kind: 'episode',
                                            episodeId: ep.id,
                                          },
                                        },
                                      );
                                      setPricingRevision((value) => value + 1);
                                    } catch (failure) {
                                      setError(errorText(failure));
                                    }
                                  } else setError(errorText(e));
                                } finally {
                                  setBusy(false);
                                }
                              }}
                            >
                              {ep.accessPolicy === 'paid'
                                ? '设为免费'
                                : '设为付费'}
                            </Button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </State>
        </details>
      )}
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
                          setError('');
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
