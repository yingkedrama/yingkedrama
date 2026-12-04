'use client';

import {
  currencyDigits,
  formatProductAmount,
  parseProductAmount,
  productCurrencies,
} from '@shortvideo/contracts';
import type { Product } from '@shortvideo/contracts';
import { useState } from 'react';
import type { ReactNode } from 'react';
import { api, errorText } from '../lib/client';
import { Button, Field, Notice } from './ui';

export const money = formatProductAmount;

export function ProductPriceForm({
  product,
  target,
  fields,
  disabled = false,
  initialCurrency,
  onSaved,
  onBusyChange,
}: {
  product: Product | null;
  target: Pick<Product, 'kind' | 'dramaId' | 'episodeId'>;
  fields?: ReactNode;
  disabled?: boolean;
  initialCurrency?: string | undefined;
  onSaved: (currency: string, status: Product['status']) => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const [currency, setCurrency] = useState(
    initialCurrency ?? product?.prices[0]?.currency ?? 'CNY',
  );
  const savedAmount = (code: string) => {
    const price = product?.prices.find((item) => item.currency === code);
    const digits = currencyDigits(code);
    return price ? (price.amountMinor / 10 ** digits).toFixed(digits) : '';
  };
  const [amount, setAmount] = useState(() => savedAmount(currency));
  const [status, setStatus] = useState(product?.status ?? 'disabled');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');
  const digits = currencyDigits(currency);
  return (
    <form
      className="form-stack"
      onSubmit={async (event) => {
        event.preventDefault();
        if (
          disabled ||
          saving ||
          saved ||
          !target.dramaId ||
          (target.kind === 'episode' && !target.episodeId)
        )
          return;
        const amountMinor = parseProductAmount(amount, currency);
        if (!amountMinor) {
          setError(
            digits
              ? '请输入有效金额，最多保留两位小数。'
              : '请输入有效的日元整数金额。',
          );
          return;
        }
        setSaving(true);
        onBusyChange(true);
        setError('');
        try {
          await api('/commerce/products', {
            method: 'POST',
            body: {
              ...target,
              amountMinor,
              currency,
              status,
              ...(product ? { rowVersion: product.rowVersion } : {}),
            },
          });
          setSaved(true);
          onSaved(currency, status);
        } catch (saveError) {
          setError(errorText(saveError));
        } finally {
          setSaving(false);
          onBusyChange(false);
        }
      }}
    >
      {error && <Notice error>{error}</Notice>}
      {fields}
      <div className="form-row">
        <Field label="币种">
          <select
            value={currency}
            disabled={disabled || saving || saved}
            onChange={(event) => {
              const selected = event.target.value;
              setCurrency(selected);
              setAmount(savedAmount(selected));
            }}
          >
            {productCurrencies.map((code) => (
              <option key={code}>{code}</option>
            ))}
          </select>
        </Field>
        <Field label={digits ? '价格（如 2.99）' : '价格（日元整数）'}>
          <input
            required
            value={amount}
            maxLength={12}
            inputMode={digits ? 'decimal' : 'numeric'}
            disabled={disabled || saving || saved}
            onChange={(event) => setAmount(event.target.value)}
          />
        </Field>
      </div>
      <Field label="售卖状态">
        <select
          value={status}
          disabled={disabled || saving || saved}
          onChange={(event) =>
            setStatus(event.target.value as Product['status'])
          }
        >
          <option value="disabled">停用</option>
          <option value="active">
            {target.kind === 'episode' ? '启用售卖并设为付费观看' : '启用售卖'}
          </option>
        </select>
      </Field>
      <div className="actions">
        <Button type="submit" disabled={disabled || saving || saved}>
          {saving ? '保存中…' : '保存商品'}
        </Button>
      </div>
    </form>
  );
}
