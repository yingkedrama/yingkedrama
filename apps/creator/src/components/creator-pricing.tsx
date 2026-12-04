'use client';

import { useState } from 'react';
import {
  currencyDigits,
  formatProductAmount,
  parseProductAmount,
  productCurrencies,
  productQuoteStatusLabels,
  proposedQuoteAccess,
} from '@shortvideo/contracts';
import type {
  CreatorDramaDetail,
  CreatorPricing,
  ProductQuoteInput,
} from '@shortvideo/contracts';
import { request } from '../lib/client';
import { studioError, useRequestKey, useStudioData } from '../lib/studio-state';
import type { Exit } from '../lib/studio-state';

type Currency = (typeof productCurrencies)[number];

export function CreatorPricingPanel({
  path,
  episodes,
  onExit,
}: {
  path: string;
  episodes: CreatorDramaDetail['episodes'];
  onExit: Exit;
}) {
  const [cursors, setCursors] = useState<string[]>([]);
  const [episodeId, setEpisodeId] = useState('');
  const [currency, setCurrency] = useState<Currency>('CNY');
  const [amount, setAmount] = useState('');
  const [saleStatus, setSaleStatus] = useState<'active' | 'disabled' | null>(
    null,
  );
  const [accessPolicy, setAccessPolicy] = useState<'' | 'free' | 'paid'>('');
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const requestKey = useRequestKey();
  const pricingPath = path + '/pricing';
  const cursor = cursors.at(-1);
  const {
    data,
    busy,
    error: loadError,
    refresh,
  } = useStudioData<CreatorPricing>(
    pricingPath + (cursor ? '?cursor=' + cursor : ''),
    onExit,
  );
  const selection = episodeId || null;
  const currentPolicy = selection
    ? data?.episodePolicies[selection]
    : undefined;
  const product = data?.products.find((item) => item.episodeId === selection);
  const proposedStatus = saleStatus ?? product?.status ?? 'active';
  const pending = data?.quotes.items.some(
    (quote) => quote.episodeId === selection && quote.status === 'pending',
  );
  const disabled = busy || saving || !!loadError || !data;
  const digits = currencyDigits(currency);

  async function mutate(input: ProductQuoteInput | { withdraw: string }) {
    if (saving) return;
    setSaving(true);
    setNotice('');
    setError('');
    try {
      if ('withdraw' in input) {
        await request(
          pricingPath + '/' + input.withdraw + '/withdraw',
          {},
          undefined,
          { key: requestKey.forInput(input) },
        );
        setNotice('申请已撤回。');
      } else {
        await request(pricingPath, input, undefined, {
          key: requestKey.forInput(input),
        });
        setAmount('');
        setAccessPolicy('');
        setSaleStatus(null);
        setNotice('已提交，等待运营审核。');
      }
      requestKey.reset();
      setCursors([]);
      refresh();
    } catch (failure) {
      setError(studioError(failure, onExit));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section
      className="panel studio-form"
      aria-labelledby="creator-pricing-title"
    >
      <div className="studio-section-heading">
        <div>
          <h2 id="creator-pricing-title">商品与报价</h2>
          <p>价格、售卖状态和观看规则在运营审核通过后生效。</p>
        </div>
        <button
          className="secondary"
          disabled={busy || saving}
          onClick={refresh}
        >
          刷新
        </button>
      </div>
      {loadError && (
        <p className="notice error" role="alert">
          {loadError}
        </p>
      )}
      {error && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="studio-success" role="status">
          {notice}
        </p>
      )}
      {busy && !data && <p role="status">正在加载商品与报价…</p>}
      {data && (
        <>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (disabled || pending) return;
              const amountMinor = parseProductAmount(amount, currency);
              if (!amountMinor) {
                setError(
                  digits
                    ? '请输入有效金额，最多保留两位小数。'
                    : '请输入有效的日元整数金额。',
                );
                return;
              }
              void mutate({
                action: 'price',
                episodeId: selection,
                saleStatus: proposedStatus,
                currency,
                amountMinor,
                ...(selection && proposedStatus === 'disabled' && accessPolicy
                  ? { accessPolicy }
                  : {}),
              });
            }}
          >
            <fieldset disabled={disabled}>
              <label>
                报价对象
                <select
                  value={episodeId}
                  onChange={(event) => {
                    const id = event.target.value;
                    setEpisodeId(id);
                    setAmount('');
                    setAccessPolicy('');
                    setSaleStatus(null);
                    setError('');
                  }}
                >
                  <option value="">整剧</option>
                  {episodes.map((item) => (
                    <option key={item.id} value={item.id}>
                      第 {item.episodeNo} 集 · {item.title}
                    </option>
                  ))}
                </select>
              </label>
              <p>
                {product
                  ? [
                      product.status === 'active' ? '已启用售卖' : '已停用售卖',
                      ...product.prices.map((price) =>
                        formatProductAmount(price.amountMinor, price.currency),
                      ),
                    ].join(' · ')
                  : '尚未创建商品'}
                {currentPolicy &&
                  ' · 当前观看规则 ' +
                    (currentPolicy === 'paid' ? '付费' : '免费')}
              </p>
              <div className="studio-fields">
                <label>
                  报价金额
                  <input
                    value={amount}
                    required
                    inputMode={digits ? 'decimal' : 'numeric'}
                    onChange={(event) => setAmount(event.target.value)}
                  />
                </label>
                <label>
                  币种
                  <select
                    value={currency}
                    onChange={(event) =>
                      setCurrency(event.target.value as Currency)
                    }
                  >
                    {productCurrencies.map((code) => (
                      <option key={code}>{code}</option>
                    ))}
                  </select>
                </label>
                <label>
                  审核后的售卖状态
                  <select
                    value={proposedStatus}
                    onChange={(event) =>
                      setSaleStatus(
                        event.target.value === 'active' ? 'active' : 'disabled',
                      )
                    }
                  >
                    <option value="active">
                      {selection ? '启用售卖并设为付费观看' : '启用售卖'}
                    </option>
                    <option value="disabled">停用售卖</option>
                  </select>
                </label>
                {selection && proposedStatus === 'disabled' && (
                  <label>
                    审核后的观看规则
                    <select
                      value={accessPolicy}
                      onChange={(event) => {
                        const value = event.target.value;
                        setAccessPolicy(
                          value === 'free' || value === 'paid' ? value : '',
                        );
                      }}
                    >
                      <option value="">沿用当前规则</option>
                      <option value="free">免费</option>
                      <option value="paid">付费</option>
                    </select>
                  </label>
                )}
              </div>
              <div className="studio-actions">
                <button type="submit" className="primary" disabled={pending}>
                  提交报价
                </button>
                {product && (
                  <button
                    type="button"
                    className="secondary"
                    disabled={pending}
                    onClick={() =>
                      void mutate({
                        action: 'sale',
                        episodeId: selection,
                        saleStatus:
                          product.status === 'active' ? 'disabled' : 'active',
                      })
                    }
                  >
                    {product.status === 'active'
                      ? '申请停用售卖'
                      : selection
                        ? '申请启用付费售卖'
                        : '申请启用售卖'}
                  </button>
                )}
                {pending && <small>该商品有待审核申请，可在下方撤回。</small>}
              </div>
            </fieldset>
          </form>
          <h3>报价与售卖申请记录</h3>
          {!data.quotes.items.length && <p>暂无申请记录。</p>}
          <ul className="studio-episodes">
            {data.quotes.items.map((quote) => {
              const policy =
                quote.status === 'pending'
                  ? proposedQuoteAccess(quote)
                  : quote.accessPolicy;
              return (
                <li key={quote.id}>
                  <div className="studio-episode-title">
                    <strong>
                      {quote.episodeNo === null
                        ? '整剧'
                        : '第 ' + quote.episodeNo + ' 集'}
                      {' · '}
                      {quote.amountMinor !== null && quote.currency
                        ? formatProductAmount(
                            quote.amountMinor,
                            quote.currency,
                          ) + ' · '
                        : ''}
                      {quote.saleStatus === 'active' ? '启用售卖' : '停用售卖'}
                      {policy &&
                        (policy === 'paid' ? ' · 付费观看' : ' · 免费观看')}
                    </strong>
                    <small>
                      {new Date(quote.createdAt).toLocaleString('zh-CN')} ·{' '}
                      {productQuoteStatusLabels[quote.status]}
                    </small>
                    {quote.resolutionNote && (
                      <p>驳回原因：{quote.resolutionNote}</p>
                    )}
                  </div>
                  {quote.status === 'pending' && (
                    <button
                      className="secondary"
                      disabled={disabled}
                      onClick={() => void mutate({ withdraw: quote.id })}
                    >
                      撤回申请
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
          {(cursor || data.quotes.nextCursor) && (
            <div className="studio-actions">
              <button
                className="secondary"
                disabled={disabled || !cursor}
                onClick={() => {
                  setCursors(cursors.slice(0, -1));
                  refresh();
                }}
              >
                上一页
              </button>
              <button
                className="secondary"
                disabled={disabled || !data.quotes.nextCursor}
                onClick={() => {
                  if (data.quotes.nextCursor) {
                    setCursors([...cursors, data.quotes.nextCursor]);
                    refresh();
                  }
                }}
              >
                下一页
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
