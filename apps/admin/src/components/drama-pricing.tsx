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
import { api, errorText, RequestError, useResource } from '../lib/client';
import { HlsPreview } from './hls-preview';
import { Button, Field, Notice, State } from './ui';

type Currency = (typeof productCurrencies)[number];

export const dramaPricingPath = (id: string) =>
  '/commerce/products/dramas/' + id + '/pricing';
export const paidTransitionPath = (id: string) =>
  '/commerce/products/dramas/' + id + '/paid-media-transition';
type PendingTransition = {
  id: string;
  automatic?: boolean;
  episodes: {
    id: string;
    episodeNo: number;
    versionId: string;
    status: string;
    jobStatus: string;
  }[];
};

export function DramaPricingForm({
  dramaId,
  pricing,
  paymentsEnabled,
  onSaved,
  onPrepared,
}: {
  dramaId: string;
  pricing: DramaPricing | null;
  paymentsEnabled: boolean;
  onSaved: () => void;
  onPrepared?: () => void;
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
          if (
            failure instanceof RequestError &&
            failure.code === 'PAID_MEDIA_TRANSITION_REQUIRED'
          ) {
            try {
              await api(paidTransitionPath(dramaId), {
                method: 'POST',
                body: {
                  kind: 'rule',
                  pricing: next,
                  rowVersion: pricing?.rowVersion ?? null,
                },
              });
              if (onPrepared) onPrepared();
              else setError('已准备新成片，请在运营商品管理中验收后确认。');
            } catch (prepareFailure) {
              setError(errorText(prepareFailure));
            }
          } else setError(errorText(failure));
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
  const pricing = useResource<DramaPricing>(dramaPricingPath(dramaId), 15000);
  const [saved, setSaved] = useState(false);
  const transition = useResource<PendingTransition>(
    paidTransitionPath(dramaId),
    15000,
  );
  return (
    <section className="panel drama-pricing" aria-label="剧目付费设置">
      <div className="panel-heading">
        <div>
          <h2>剧目付费设置</h2>
          <p className="muted">
            单集按统一价格购买，买断覆盖本剧后续发布的分集。
          </p>
        </div>
        <Button
          variant="ghost"
          onClick={() => {
            pricing.reload();
            transition.reload();
          }}
        >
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
          onPrepared={transition.reload}
          onSaved={() => {
            setSaved(true);
            pricing.reload();
            onSaved();
          }}
        />
      </State>
      {transition.error && <Notice error>{transition.error}</Notice>}
      {transition.data && (
        <PaidTransitionReview
          key={transition.data.id}
          dramaId={dramaId}
          value={transition.data}
          reload={transition.reload}
          onApplied={() => {
            transition.reload();
            pricing.reload();
            onSaved();
          }}
        />
      )}
    </section>
  );
}

const reviewPoints = ['画面与画质', '声音与同步', '字幕与内容', '拖动与续播'];
function PaidTransitionReview({
  dramaId,
  value,
  reload,
  onApplied,
}: {
  dramaId: string;
  value: PendingTransition;
  reload: () => void;
  onApplied: () => void;
}) {
  const [preview, setPreview] = useState<{ id: string; url: string } | null>(
    null,
  );
  const [checks, setChecks] = useState<Record<string, boolean[]>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const path = paidTransitionPath(dramaId) + '/' + value.id;
  const ready =
    !value.automatic &&
    value.episodes.every(
      (item) =>
        item.status === 'ready' && checks[item.versionId]?.every(Boolean),
    );
  const act = async (action: 'apply' | 'cancel') => {
    if (busy || (action === 'apply' && !ready)) return;
    setBusy(true);
    setError('');
    try {
      if (action === 'cancel') await api(path, { method: 'DELETE' });
      else
        await api(path + '/confirm', {
          method: 'POST',
          body: {
            reviews: value.episodes.map(({ id, versionId }) => ({
              id,
              versionId,
              checks: checks[versionId],
            })),
          },
        });
      onApplied();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="form-stack">
      <h3>待切换付费成片</h3>
      <p className="muted">
        {value.automatic
          ? '创作者的报价将在所有成片通过校验后自动生效。切换前原成片继续免费播放。'
          : '验收完成并确认前，原成片继续免费播放。'}
      </p>
      {error && <Notice error>{error}</Notice>}
      {value.episodes.map((item) => (
        <fieldset key={item.versionId}>
          <legend>第 {item.episodeNo} 集</legend>
          <p>
            {item.status === 'ready'
              ? value.automatic
                ? '已转码'
                : '待验收'
              : item.jobStatus === 'failed'
                ? '处理失败，请取消后重试'
                : '正在准备新成片'}
          </p>
          {item.status === 'ready' && !value.automatic && (
            <Button
              variant="ghost"
              onClick={async () => {
                setError('');
                try {
                  const { url } = await api<{ url: string }>(
                    '/versions/' + item.versionId + '/preview',
                  );
                  setPreview({ id: item.versionId, url });
                  setChecks((old) => ({
                    ...old,
                    [item.versionId]: old[item.versionId] ?? [
                      false,
                      false,
                      false,
                      false,
                    ],
                  }));
                } catch (failure) {
                  setError(errorText(failure));
                }
              }}
            >
              预览新版
            </Button>
          )}
          {preview?.id === item.versionId && (
            <div className="video-preview">
              <HlsPreview
                url={preview.url}
                onError={() => {
                  setError('预览失败，请重新获取预览。');
                  setChecks((old) => ({
                    ...old,
                    [item.versionId]: [false, false, false, false],
                  }));
                }}
              />
            </div>
          )}
          {checks[item.versionId] &&
            reviewPoints.map((label, index) => (
              <label key={label}>
                <input
                  type="checkbox"
                  checked={checks[item.versionId]?.[index] === true}
                  onChange={(event) => {
                    const checked = event.target.checked;
                    setChecks((old) => ({
                      ...old,
                      [item.versionId]: (old[item.versionId] ?? []).map(
                        (entry, i) => (i === index ? checked : entry),
                      ),
                    }));
                  }}
                />
                {label}
              </label>
            ))}
        </fieldset>
      ))}
      <div className="row">
        <Button variant="ghost" onClick={reload} disabled={busy}>
          刷新处理状态
        </Button>
        <Button
          variant="ghost"
          onClick={() => void act('cancel')}
          disabled={busy}
        >
          取消准备
        </Button>
        {!value.automatic && (
          <Button onClick={() => void act('apply')} disabled={busy || !ready}>
            确认切换并启用付费
          </Button>
        )}
      </div>
    </div>
  );
}
