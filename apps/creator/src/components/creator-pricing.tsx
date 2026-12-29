'use client';

import { useState } from 'react';
import {
  currencyDigits,
  describeDramaPricing,
  formatProductAmount,
  maxEpisodeNo,
  parseProductAmount,
  productCurrencies,
  productQuoteStatusLabels,
  proposedQuoteAccess,
} from '@shortvideo/contracts';
import type {
  CreatorPricing,
  DramaPricing,
  ProductQuote,
  ProductQuoteInput,
} from '@shortvideo/contracts';
import { request } from '../lib/client';
import { studioError, useRequestKey, useStudioData } from '../lib/studio-state';
import type { Exit } from '../lib/studio-state';

type Currency = (typeof productCurrencies)[number];

function ScheduleForm({
  pricing,
  disabled,
  onSubmit,
}: {
  pricing: DramaPricing | null;
  disabled: boolean;
  onSubmit: (input: ProductQuoteInput) => void;
}) {
  const [paid, setPaid] = useState(
    !pricing || pricing.paidFromEpisode !== null,
  );
  const [from, setFrom] = useState(String(pricing?.paidFromEpisode ?? ''));
  const [currency, setCurrency] = useState<Currency>(
    pricing?.currency ?? 'CNY',
  );
  const digits = currencyDigits(currency);
  const initialDigits = currencyDigits(pricing?.currency ?? 'CNY');
  const [single, setSingle] = useState(
    pricing?.episodeAmountMinor
      ? (pricing.episodeAmountMinor / 10 ** initialDigits).toFixed(
          initialDigits,
        )
      : '',
  );
  const [whole, setWhole] = useState(
    pricing?.dramaAmountMinor
      ? (pricing.dramaAmountMinor / 10 ** initialDigits).toFixed(initialDigits)
      : '',
  );
  const [error, setError] = useState('');
  const start = Number(from);
  const range = Number.isInteger(start) && start >= 1 && start <= maxEpisodeNo;

  return (
    <form
      className="studio-pricing-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (disabled) return;
        setError('');
        if (!paid) {
          onSubmit({
            action: 'schedule',
            pricing: {
              paidFromEpisode: null,
              currency: null,
              episodeAmountMinor: null,
              dramaAmountMinor: null,
            },
          });
          return;
        }
        const episodeAmountMinor = parseProductAmount(single, currency);
        const dramaAmountMinor = parseProductAmount(whole, currency);
        if (!range || !episodeAmountMinor || !dramaAmountMinor) {
          setError('请填写有效的起始集号、单集价格和整剧买断价。');
          return;
        }
        onSubmit({
          action: 'schedule',
          pricing: {
            paidFromEpisode: start,
            currency,
            episodeAmountMinor,
            dramaAmountMinor,
          },
        });
      }}
    >
      <div className="studio-pricing-fields">
        <label>
          观看方式
          <select
            value={paid ? 'paid' : 'free'}
            disabled={disabled}
            onChange={(e) => setPaid(e.target.value === 'paid')}
          >
            <option value="paid">从指定集开始付费</option>
            <option value="free">全剧免费观看</option>
          </select>
        </label>
        {paid && (
          <label>
            付费起始集
            <input
              type="number"
              min={1}
              max={maxEpisodeNo}
              step={1}
              placeholder="例如 11"
              required
              disabled={disabled}
              value={from}
              onChange={(e) => setFrom(e.target.value)}
            />
          </label>
        )}
      </div>
      {paid && (
        <>
          <p>
            {range
              ? start === 1
                ? '从第 1 集起全部付费。'
                : `前 ${start - 1} 集免费，从第 ${start} 集起付费。`
              : '例如填写 11，则前 10 集免费。'}{' '}
            后续新增分集按集号自动应用。
          </p>
          <div className="studio-pricing-fields">
            <label>
              币种
              <select
                value={currency}
                disabled={disabled}
                onChange={(e) => setCurrency(e.target.value as Currency)}
              >
                {productCurrencies.map((item) => (
                  <option key={item}>{item}</option>
                ))}
              </select>
            </label>
            <label>
              单集统一价
              <input
                inputMode={digits ? 'decimal' : 'numeric'}
                required
                disabled={disabled}
                value={single}
                onChange={(e) => setSingle(e.target.value)}
              />
            </label>
            <label>
              整剧买断价
              <input
                inputMode={digits ? 'decimal' : 'numeric'}
                required
                disabled={disabled}
                value={whole}
                onChange={(e) => setWhole(e.target.value)}
              />
            </label>
          </div>
          <p>
            观众可按统一价格购买任一付费集，也可一次买断整剧。买断包含后续发布的分集。
          </p>
        </>
      )}
      {error && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}
      <div className="studio-actions">
        <button className="primary" disabled={disabled}>
          提交运营审核
        </button>
      </div>
    </form>
  );
}

function quoteSummary(quote: ProductQuote) {
  if (quote.pricing) return describeDramaPricing(quote.pricing);
  const policy =
    quote.status === 'pending'
      ? proposedQuoteAccess(quote)
      : quote.accessPolicy;
  return [
    quote.episodeNo === null ? '整剧' : `第 ${quote.episodeNo} 集`,
    quote.amountMinor !== null && quote.currency
      ? formatProductAmount(quote.amountMinor, quote.currency)
      : null,
    quote.saleStatus === 'active' ? '启用售卖' : '停用售卖',
    policy === 'paid' ? '付费观看' : policy === 'free' ? '免费观看' : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

export function CreatorPricingPanel({
  path,
  onExit,
}: {
  path: string;
  onExit: Exit;
}) {
  const [cursors, setCursors] = useState<string[]>([]);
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
  const pending = data?.quotes.items.find(
    (quote) => quote.episodeId === null && quote.status === 'pending',
  );
  const disabled = busy || saving || !!loadError;

  async function mutate(input: ProductQuoteInput | { withdraw: string }) {
    if (disabled) return;
    setSaving(true);
    setNotice('');
    setError('');
    try {
      if ('withdraw' in input) {
        await request(
          pricingPath + '/' + input.withdraw + '/withdraw',
          {},
          undefined,
          {
            key: requestKey.forInput(input),
          },
        );
        setNotice('申请已撤回。');
      } else {
        await request(pricingPath, input, undefined, {
          key: requestKey.forInput(input),
        });
        setNotice('已提交付费规则，等待运营审核。');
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
          <h2 id="creator-pricing-title">剧目付费设置</h2>
          <p>
            一次设置付费起始集、单集统一价和整剧买断价，运营审核通过后生效。
          </p>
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
      {busy && !data && <p role="status">正在加载付费设置…</p>}
      {data && (
        <>
          <p>
            <strong>当前规则</strong>　{describeDramaPricing(data.pricing)}
          </p>
          {pending ? (
            <p>
              {pending.mediaPreparation
                ? '运营已确认，付费成片正在转码，全部校验通过后价格自动生效。'
                : '已有待审核申请。可在下方撤回，再提交新规则。'}
            </p>
          ) : (
            <ScheduleForm
              key={data.pricing?.rowVersion ?? 'initial'}
              pricing={data.pricing}
              disabled={disabled}
              onSubmit={(input) => void mutate(input)}
            />
          )}
          <h3>申请记录</h3>
          {!data.quotes.items.length && <p>暂无申请记录。</p>}
          <ul className="studio-episodes">
            {data.quotes.items.map((quote) => (
              <li key={quote.id}>
                <div className="studio-episode-title">
                  <strong>{quoteSummary(quote)}</strong>
                  <small>
                    {new Date(quote.createdAt).toLocaleString('zh-CN')} ·{' '}
                    {quote.mediaPreparation
                      ? '付费成片处理中'
                      : productQuoteStatusLabels[quote.status]}
                  </small>
                  {quote.resolutionNote && (
                    <p>驳回原因：{quote.resolutionNote}</p>
                  )}
                </div>
                {quote.status === 'pending' && !quote.mediaPreparation && (
                  <button
                    className="secondary"
                    disabled={disabled}
                    onClick={() => void mutate({ withdraw: quote.id })}
                  >
                    撤回申请
                  </button>
                )}
              </li>
            ))}
          </ul>
          {(cursor || data.quotes.nextCursor) && (
            <div className="studio-actions">
              <button
                className="secondary"
                disabled={disabled || !cursor}
                onClick={() => setCursors(cursors.slice(0, -1))}
              >
                上一页
              </button>
              <button
                className="secondary"
                disabled={disabled || !data.quotes.nextCursor}
                onClick={() => {
                  if (data.quotes.nextCursor)
                    setCursors([...cursors, data.quotes.nextCursor]);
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
