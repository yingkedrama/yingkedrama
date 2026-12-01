'use client';
import { StoreSettingsPanel } from './store-settings';
import { useState } from 'react';
import { paymentConfigFields } from '@shortvideo/contracts';
import type {
  PaymentChannelName,
  PaymentChannelSettings,
  PaymentSettingsOverview,
} from '@shortvideo/contracts';
import { api, useResource, errorText } from '../../lib/client';
import { Button, PageHeader, State, Notice, Field } from '../ui';
import { ZpaySettingsPanel } from './payment-settings';

const names = {
  app_store: 'App Store 内购',
  google_play: 'Google Play 内购',
  wechat: '微信直连',
  alipay: '支付宝直连',
  stripe: 'Stripe / Apple Pay / Google Pay',
  zpay: 'ZPAY 聚合支付',
};
const distributions: Record<string, string> = {
  unconfigured: '尚未设置',
  web: '网页发行',
  direct_android: 'Android 直接发行',
  app_store: 'App Store 发行',
  google_play: 'Google Play 发行',
};
function ChannelForm({
  initial,
  encryptionReady,
  updated,
}: {
  initial: PaymentChannelSettings;
  encryptionReady: boolean;
  updated: (data: PaymentSettingsOverview) => void;
}) {
  const [form, setForm] = useState(initial);
  const [credentials, setCredentials] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [message, setMessage] = useState('');
  const fields = paymentConfigFields[form.provider];
  const reload = async () => {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const overview = await api<PaymentSettingsOverview>('/commerce/settings');
      const fresh = overview.channels.find((c) => c.provider === form.provider);
      if (fresh) {
        setForm(fresh);
        setCredentials({});
      }
      updated(overview);
    } catch (error) {
      setError(errorText(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="panel form-stack"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError('');
        setMessage('');
        try {
          const overview = await api<PaymentSettingsOverview>(
            '/commerce/settings/channels/' + form.provider,
            {
              method: 'PUT',
              body: {
                rowVersion: form.rowVersion,
                enabled: form.enabled,
                environment: form.environment,
                publicBaseUrl: form.publicBaseUrl,
                fields: {
                  ...form.fields,
                  ...Object.fromEntries(
                    Object.entries(credentials).filter(([, value]) =>
                      value.trim(),
                    ),
                  ),
                },
                applePayEnabled: form.applePayEnabled,
                googlePayEnabled: form.googlePayEnabled,
              },
            },
          );
          const fresh = overview.channels.find(
            (c) => c.provider === form.provider,
          );
          if (fresh) setForm(fresh);
          setCredentials({});
          updated(overview);
          setMessage('渠道配置已保存，将用于后续请求。');
        } catch (error) {
          setError(errorText(error));
        } finally {
          setBusy(false);
        }
      }}
    >
      <div>
        <h2>{names[form.provider]}</h2>
        <p className="muted">
          {form.source === 'admin'
            ? '使用后台保存的配置'
            : '尚未在后台保存；当前读取部署配置'}{' '}
          ·{' '}
          {form.configured
            ? form.enabled
              ? '已配置并启用'
              : '已配置，已停用'
            : '配置未完成'}
        </p>
      </div>
      {error && <Notice error>{error}</Notice>}
      {message && <Notice>{message}</Notice>}
      {!encryptionReady && (
        <Notice>
          请先由部署管理员配置支付加密主密钥，商户凭证将加密保存。
        </Notice>
      )}
      <fieldset disabled={busy} className="form-stack">
        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={form.enabled}
            onChange={(e) => setForm({ ...form, enabled: e.target.checked })}
          />
          启用{names[form.provider]}
        </label>
        <div className="form-row">
          <Field label="支付环境">
            <select
              value={form.environment}
              disabled={form.provider === 'wechat'}
              onChange={(e) =>
                setForm({
                  ...form,
                  environment: e.target.value === 'live' ? 'live' : 'test',
                })
              }
            >
              <option value="live">正式环境</option>
              {form.provider !== 'wechat' && (
                <option value="test">测试环境</option>
              )}
            </select>
          </Field>
          <Field label="支付回调公网域名">
            <input
              type="url"
              required={form.enabled}
              placeholder="https://pay.example.com"
              value={form.publicBaseUrl}
              onChange={(e) =>
                setForm({ ...form, publicBaseUrl: e.target.value })
              }
            />
          </Field>
        </div>
        {fields.map((field) => (
          <Field
            key={field.key}
            label={
              field.label +
              (field.secret
                ? form.configuredSecrets.includes(field.key)
                  ? '（已配置；留空保留）'
                  : '（尚未配置）'
                : '')
            }
          >
            {field.multiline ? (
              <textarea
                rows={5}
                autoComplete="off"
                spellCheck={false}
                placeholder="粘贴完整 PEM 内容；保存后不回显"
                value={credentials[field.key] ?? ''}
                onChange={(e) =>
                  setCredentials({
                    ...credentials,
                    [field.key]: e.target.value,
                  })
                }
              />
            ) : (
              <input
                type={field.secret ? 'password' : 'text'}
                autoComplete={field.secret ? 'new-password' : 'off'}
                required={form.enabled && !field.secret}
                maxLength={field.secret ? 16384 : 200}
                value={
                  field.secret
                    ? (credentials[field.key] ?? '')
                    : (form.fields[field.key] ?? '')
                }
                onChange={(e) =>
                  field.secret
                    ? setCredentials({
                        ...credentials,
                        [field.key]: e.target.value,
                      })
                    : setForm({
                        ...form,
                        fields: { ...form.fields, [field.key]: e.target.value },
                      })
                }
              />
            )}
          </Field>
        ))}
        {form.provider === 'stripe' && (
          <>
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={form.applePayEnabled}
                onChange={(e) =>
                  setForm({ ...form, applePayEnabled: e.target.checked })
                }
              />
              启用 Apple Pay 入口
            </label>
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={form.googlePayEnabled}
                onChange={(e) =>
                  setForm({ ...form, googlePayEnabled: e.target.checked })
                }
              />
              启用 Google Pay 入口
            </label>
            <p className="muted">
              Apple Pay / Google Pay 共用 Stripe
              商户和收银台。是否实际展示由商户资格、设备及地区决定。
            </p>
          </>
        )}
      </fieldset>
      <Notice>
        凭证只在输入时提交，保存后不回显。修改商户号、APP ID
        或支付环境时，需重新填写该渠道全部密钥。旧配置保留给历史订单核对。
      </Notice>
      {form.webhookUrl && (
        <div>
          <strong>异步通知地址</strong>
          <p className="muted" style={{ overflowWrap: 'anywhere' }}>
            {form.webhookUrl}
          </p>
          <p className="muted">
            {form.provider === 'stripe'
              ? '保存后请将此地址配置到对应 Stripe 账户的 Webhook Endpoint，并填写该 Endpoint 的 Signing Secret。'
              : '服务端下单时自动携带此通知地址；该公网域名需路由到业务 API。'}
          </p>
        </div>
      )}
      <div className="modal-actions">
        <Button
          type="button"
          variant="secondary"
          disabled={busy}
          onClick={() => void reload()}
        >
          重新加载配置
        </Button>
        <Button disabled={busy || !encryptionReady}>
          {busy ? '保存中…' : '保存渠道配置'}
        </Button>
      </div>
    </form>
  );
}
export function PaymentSettings() {
  const data = useResource<PaymentSettingsOverview>('/commerce/settings');
  const [current, setCurrent] = useState<
    PaymentChannelName | 'zpay' | 'app_store' | 'google_play'
  >('wechat');
  const [latest, setLatest] = useState<PaymentSettingsOverview | null>(null);
  const overview = latest ?? data.data;
  const selected = overview?.channels.find((c) => c.provider === current);
  return (
    <>
      <PageHeader
        title="支付渠道"
        subtitle="统一管理微信、支付宝、Stripe、Apple Pay、Google Pay、ZPAY 与商店内购；仅系统管理员可修改。"
      />
      <State loading={data.loading} error={data.error} retry={data.reload}>
        {overview && (
          <>
            <Notice>
              支付总开关：{overview.paymentsEnabled ? '已开启' : '未开启'} ·
              发行策略：
              {distributions[overview.distribution] ??
                overview.distribution} ·{' '}
              {current === 'app_store' || current === 'google_play'
                ? '商店内购需匹配相应发行策略'
                : overview.distributionAllowsPayments
                  ? '允许外部收款'
                  : '此发行策略禁止外部收款'}
            </Notice>
            {current !== 'app_store' &&
              current !== 'google_play' &&
              (!overview.paymentsEnabled ||
                !overview.distributionAllowsPayments) && (
                <Notice>
                  商户信息可以先保存。实际收款还需部署配置
                  PAYMENTS_ENABLED=true，且 PAYMENT_DISTRIBUTION 为 web 或
                  direct_android。App Store / Google Play
                  发行策略不会被渠道开关覆盖。
                </Notice>
              )}
            <div
              className="payment-channel-tabs"
              role="group"
              aria-label="支付渠道选择"
            >
              {(
                [
                  'wechat',
                  'alipay',
                  'stripe',
                  'zpay',
                  'app_store',
                  'google_play',
                ] as const
              ).map((provider) => (
                <Button
                  key={provider}
                  type="button"
                  variant={current === provider ? 'primary' : 'secondary'}
                  aria-pressed={current === provider}
                  onClick={() => setCurrent(provider)}
                >
                  {names[provider]}
                </Button>
              ))}
            </div>
            {current === 'app_store' || current === 'google_play' ? (
              <StoreSettingsPanel key={current} provider={current} />
            ) : current === 'zpay' ? (
              <ZpaySettingsPanel />
            ) : (
              selected && (
                <ChannelForm
                  key={selected.provider}
                  initial={selected}
                  encryptionReady={overview.encryptionReady}
                  updated={setLatest}
                />
              )
            )}
          </>
        )}
      </State>
    </>
  );
}
