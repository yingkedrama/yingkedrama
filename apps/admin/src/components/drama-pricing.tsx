'use client';

import { useState } from 'react';
import {
  currencyDigits,
  describeDramaPricing,
  maxEpisodeNo,
  parseProductAmount,
  productCurrencies,
} from '@shortvideo/contracts';
import type { DramaPricing, DramaPricingInput } from '@shortvideo/contracts';
import { api, errorText, useResource } from '../lib/client';
import { Button, Field, Notice, State } from './ui';

type Currency = (typeof productCurrencies)[number];

export const dramaPricingPath = (id: string) =>
  '/commerce/products/dramas/' + id + '/pricing';

export function DramaPricingForm({
  dramaId,
  pricing,
  paymentsEnabled,
  onSaved,
}: {
  dramaId: string;
  pricing: DramaPricing | null;
  paymentsEnabled: boolean;
  onSaved: () => void;
}) {
  const [paid, setPaid] = useState(
    !pricing || pricing.paidFromEpisode !== null,
  );
  const [from, setFrom] = useState(String(pricing?.paidFromEpisode ?? ''));
  const [currency, setCurrency] = useState<Currency>(
    pricing?.currency ?? 'CNY',
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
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
  const digits = currencyDigits(currency);
  const start = Number(from);
  const range = Number.isInteger(start) && start >= 1 && start <= maxEpisodeNo;

  return (
    <form
      className="form-stack"
      onSubmit={async (event) => {
        event.preventDefault();
        if (busy || (paid && !paymentsEnabled)) return;
        setError('');
        let next: DramaPricingInput = {
          paidFromEpisode: null,
          currency: null,
          episodeAmountMinor: null,
          dramaAmountMinor: null,
        };
        if (paid) {
          const episodeAmountMinor = parseProductAmount(single, currency);
          const dramaAmountMinor = parseProductAmount(whole, currency);
          if (!range || !episodeAmountMinor || !dramaAmountMinor) {
            setError('请填写有效的起始集号、单集价格和整剧买断价。');
            return;
          }
          next = {
            paidFromEpisode: start,
            currency,
            episodeAmountMinor,
            dramaAmountMinor,
          };
        }
        setBusy(true);
        try {
          await api(dramaPricingPath(dramaId), {
            method: 'PUT',
            body: { pricing: next, rowVersion: pricing?.rowVersion ?? null },
          });
          onSaved();
        } catch (failure) {
          setError(errorText(failure));
        } finally {
          setBusy(false);
        }
      }}
    >
      <Field label="观看方式">
        <select
          value={paid ? 'paid' : 'free'}
          disabled={busy}
          onChange={(e) => setPaid(e.target.value === 'paid')}
        >
          <option value="paid">从指定集开始付费</option>
          <option value="free">全剧免费观看</option>
        </select>
      </Field>
      {paid && (
        <>
          <div className="form-row">
            <Field label="付费起始集">
              <input
                type="number"
                min={1}
                max={maxEpisodeNo}
                step={1}
                placeholder="例如 11"
                required
                disabled={busy}
                value={from}
                onChange={(e) => setFrom(e.target.value)}
              />
            </Field>
            <Field label="币种">
              <select
                value={currency}
                disabled={busy}
                onChange={(e) => setCurrency(e.target.value as Currency)}
              >
                {productCurrencies.map((item) => (
                  <option key={item}>{item}</option>
                ))}
              </select>
            </Field>
          </div>
          <p className="muted">
            {range
              ? start === 1
                ? '从第 1 集起全部付费。'
                : `前 ${start - 1} 集免费，从第 ${start} 集起付费。`
              : '例如填写 11，则前 10 集免费。'}{' '}
            后续新增分集按集号自动应用。
          </p>
          <div className="form-row">
            <Field label="单集统一价">
              <input
                inputMode={digits ? 'decimal' : 'numeric'}
                required
                disabled={busy}
                value={single}
                onChange={(e) => setSingle(e.target.value)}
              />
            </Field>
            <Field label="整剧买断价">
              <input
                inputMode={digits ? 'decimal' : 'numeric'}
                required
                disabled={busy}
                value={whole}
                onChange={(e) => setWhole(e.target.value)}
              />
            </Field>
          </div>
          {!paymentsEnabled && <Notice>请先启用至少一种支付渠道。</Notice>}
        </>
      )}
      <p className="muted">
        保存后本剧统一应用此规则，已创建订单仍按原价结算。
      </p>
      {error && <Notice error>{error}</Notice>}
      <div className="actions">
        <Button type="submit" disabled={busy || (paid && !paymentsEnabled)}>
          {busy ? '正在保存…' : '保存付费规则'}
        </Button>
      </div>
    </form>
  );
}

export function DramaPricingPanel({
  dramaId,
  paymentsEnabled,
  onSaved,
}: {
  dramaId: string;
  paymentsEnabled: boolean;
  onSaved: () => void;
}) {
  const pricing = useResource<DramaPricing>(dramaPricingPath(dramaId));
  const [saved, setSaved] = useState(false);
  return (
    <section className="panel drama-pricing" aria-label="剧目付费设置">
      <div className="panel-heading">
        <div>
          <h2>剧目付费设置</h2>
          <p className="muted">
            单集按统一价格购买，买断覆盖本剧后续发布的分集。
          </p>
        </div>
        <Button variant="ghost" onClick={pricing.reload}>
          刷新
        </Button>
      </div>
      {saved && <Notice>付费规则已保存。</Notice>}
      <State
        loading={pricing.loading}
        error={pricing.error}
        retry={pricing.reload}
      >
        <p>
          <strong>当前规则</strong>　{describeDramaPricing(pricing.data)}
        </p>
        <DramaPricingForm
          key={pricing.data?.rowVersion ?? 'initial'}
          dramaId={dramaId}
          pricing={pricing.data}
          paymentsEnabled={paymentsEnabled}
          onSaved={() => {
            setSaved(true);
            pricing.reload();
            onSaved();
          }}
        />
      </State>
    </section>
  );
}
