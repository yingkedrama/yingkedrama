'use client';

import { useState } from 'react';
import {
  describeDramaPricing,
  productQuoteStatuses,
  productQuoteStatusLabels,
  proposedQuoteAccess,
} from '@shortvideo/contracts';
import type {
  Page,
  ProductQuote,
  ProductQuoteDecision,
  ProductQuoteDecisionResult,
  ProductQuoteStatus,
} from '@shortvideo/contracts';
import { api, dateText, errorText, useResource } from '../lib/client';
import { money } from './product-price-form';
import { Badge, Button, Field, Modal, Notice, State } from './ui';

const path = '/commerce/products/quotes';
const sale = (status: ProductQuote['currentSaleStatus']) =>
  status === 'active'
    ? '启用售卖'
    : status === 'disabled'
      ? '停用售卖'
      : '尚无商品';
const viewing = (policy: ProductQuote['accessPolicy']) =>
  policy === 'paid' ? '付费观看' : '免费观看';
const target = (quote: ProductQuote) =>
  quote.action === 'schedule'
    ? '剧目付费规则'
    : quote.episodeNo === null
      ? '整剧'
      : '第 ' + quote.episodeNo + ' 集';

function proposal(quote: ProductQuote) {
  if (quote.pricing) return describeDramaPricing(quote.pricing);
  const policy =
    quote.status === 'pending'
      ? proposedQuoteAccess(quote)
      : quote.accessPolicy;
  const values = [
    quote.amountMinor === null || !quote.currency
      ? null
      : money(quote.amountMinor, quote.currency),
    sale(quote.saleStatus),
    policy ? viewing(policy) : null,
  ];
  return values.filter(Boolean).join(' · ');
}

export function ProductQuoteReview({ onApproved }: { onApproved: () => void }) {
  const [filter, setFilter] = useState<ProductQuoteStatus | 'all'>('pending');
  const [cursors, setCursors] = useState<string[]>([]);
  const cursor = cursors.at(-1);
  const list = useResource<Page<ProductQuote>>(
    path + '?status=' + filter + (cursor ? '&cursor=' + cursor : ''),
    15000,
  );
  const [editing, setEditing] = useState<{
    quote: ProductQuote;
    decision: ProductQuoteDecision['decision'];
  } | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  function open(
    quote: ProductQuote,
    decision: ProductQuoteDecision['decision'],
  ) {
    setError('');
    setNotice('');
    setReason('');
    setEditing({ quote, decision });
  }

  return (
    <section className="panel" aria-labelledby="product-quotes-heading">
      <div className="panel-heading">
        <h2 id="product-quotes-heading">创作者付费申请</h2>
        <Field label="审核状态">
          <select
            value={filter}
            onChange={(event) => {
              setFilter(event.target.value as ProductQuoteStatus | 'all');
              setCursors([]);
            }}
          >
            {productQuoteStatuses.map((status) => (
              <option key={status} value={status}>
                {productQuoteStatusLabels[status]}
              </option>
            ))}
            <option value="all">全部</option>
          </select>
        </Field>
        <Button variant="secondary" onClick={list.reload}>
          刷新
        </Button>
      </div>
      {notice && <Notice>{notice}</Notice>}
      <State
        loading={list.loading}
        error={list.error}
        retry={list.reload}
        empty={!list.data?.items.length}
        emptyTitle="暂无报价申请"
        emptyText="创作者提交的报价及售卖申请会显示在这里。"
      >
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>创作者与商品</th>
                <th>当前设置</th>
                <th>申请内容</th>
                <th>审核状态</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {list.data?.items.map((quote) => (
                <tr key={quote.id}>
                  <td>
                    <strong>
                      {quote.dramaTitle} · {target(quote)}
                    </strong>
                    <p>
                      {quote.creatorName} · {dateText(quote.createdAt)}
                    </p>
                  </td>
                  <td>
                    {quote.pricing ? (
                      <p>{describeDramaPricing(quote.currentPricing)}</p>
                    ) : (
                      <>
                        <p>
                          {sale(quote.currentSaleStatus)}
                          {quote.currentAccessPolicy &&
                            ' · ' + viewing(quote.currentAccessPolicy)}
                        </p>
                        {quote.currentPrices.map((price) => (
                          <p key={price.currency}>
                            {money(price.amountMinor, price.currency)}
                          </p>
                        ))}
                      </>
                    )}
                  </td>
                  <td>{proposal(quote)}</td>
                  <td>
                    {quote.mediaPreparation ? (
                      <Badge
                        status="pending"
                        label={
                          quote.mediaPreparation.ready ===
                          quote.mediaPreparation.total
                            ? '正在校验并切换'
                            : `正在转码 ${quote.mediaPreparation.ready}/${quote.mediaPreparation.total}`
                        }
                      />
                    ) : (
                      <Badge
                        status={quote.status}
                        label={productQuoteStatusLabels[quote.status]}
                      />
                    )}
                    {quote.mediaFailure && <p>{quote.mediaFailure}</p>}
                    {quote.resolutionNote && <p>{quote.resolutionNote}</p>}
                  </td>
                  <td>
                    {quote.status === 'pending' && !quote.mediaPreparation && (
                      <>
                        <Button
                          variant="ghost"
                          onClick={() => open(quote, 'approve')}
                        >
                          通过
                        </Button>
                        <Button
                          variant="ghost"
                          onClick={() => open(quote, 'reject')}
                        >
                          驳回
                        </Button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </State>
      {(cursor || list.data?.nextCursor) && (
        <div className="pagination">
          <Button
            variant="secondary"
            disabled={list.loading || !cursor}
            onClick={() => setCursors(cursors.slice(0, -1))}
          >
            上一页
          </Button>
          <Button
            variant="secondary"
            disabled={list.loading || !list.data?.nextCursor}
            onClick={() => {
              if (list.data?.nextCursor)
                setCursors([...cursors, list.data.nextCursor]);
            }}
          >
            下一页
          </Button>
        </div>
      )}
      {editing && (
        <Modal
          title={
            editing.decision === 'approve' ? '通过商品申请' : '驳回商品申请'
          }
          onClose={() => {
            if (!busy) setEditing(null);
          }}
        >
          <form
            className="form-stack"
            onSubmit={async (event) => {
              event.preventDefault();
              if (busy || (editing.decision === 'reject' && !reason.trim()))
                return;
              const body: ProductQuoteDecision =
                editing.decision === 'approve'
                  ? { decision: 'approve' }
                  : { decision: 'reject', reason: reason.trim() };
              setBusy(true);
              setError('');
              try {
                const result = await api<ProductQuoteDecisionResult>(
                  path + '/' + editing.quote.id + '/decision',
                  {
                    method: 'POST',
                    body,
                  },
                );
                setEditing(null);
                setCursors([]);
                list.reload();
                if (body.decision === 'approve') {
                  if (result.preparing) {
                    setFilter('all');
                    setNotice(
                      '已提交付费成片转码，全部校验通过后价格自动生效。',
                    );
                  } else {
                    setNotice('申请已通过，商品设置已生效。');
                    onApproved();
                  }
                } else {
                  setNotice('申请已驳回，创作者可以查看原因。');
                }
              } catch (failure) {
                setError(errorText(failure));
                list.reload();
              } finally {
                setBusy(false);
              }
            }}
          >
            <p>
              <strong>
                {editing.quote.dramaTitle} · {target(editing.quote)}
              </strong>
            </p>
            <p>{proposal(editing.quote)}</p>
            {editing.decision === 'approve' ? (
              <p>
                {editing.quote.pricing
                  ? '通过后会统一更新各集观看规则及商品，新发布分集也按此规则执行。'
                  : '通过后会更新商品设置。'}{' '}
                需要从免费转为付费的成片会自动转码，全部校验通过后价格自动生效。已创建订单仍按原价结算。
              </p>
            ) : (
              <Field label="驳回原因">
                <textarea
                  required
                  disabled={busy}
                  maxLength={500}
                  rows={4}
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                />
              </Field>
            )}
            {error && <Notice error>{error}</Notice>}
            <Button
              disabled={
                busy || (editing.decision === 'reject' && !reason.trim())
              }
            >
              {busy
                ? '正在处理…'
                : editing.decision === 'approve'
                  ? '确认通过'
                  : '确认驳回'}
            </Button>
          </form>
        </Modal>
      )}
    </section>
  );
}
