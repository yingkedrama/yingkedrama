'use client';
import { useState } from 'react';
import type { ZpaySettings } from '@shortvideo/contracts';
import { api, useResource, errorText } from '../../lib/client';
import { Button, State, Notice, Field } from '../ui';

function ZpayForm({ initial }: { initial: ZpaySettings }) {
  const [form, setForm] = useState(initial);
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const change = <K extends keyof ZpaySettings>(
    key: K,
    value: ZpaySettings[K],
  ) => {
    setForm((previous) => ({ ...previous, [key]: value }));
    setMessage('');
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
          const saved = await api<ZpaySettings>('/commerce/settings/zpay', {
            method: 'PUT',
            body: {
              rowVersion: form.rowVersion,
              enabled: form.enabled,
              pid: form.pid,
              publicBaseUrl: form.publicBaseUrl,
              alipayEnabled: form.alipayEnabled,
              wechatEnabled: form.wechatEnabled,
              alipayCid: form.alipayCid,
              wechatCid: form.wechatCid,
              ...(secret ? { key: secret } : {}),
            },
          });
          setForm(saved);
          setSecret('');
          setMessage('ZPAY 配置已保存，将用于后续支付请求。');
        } catch (error) {
          setError(errorText(error));
        } finally {
          setBusy(false);
        }
      }}
    >
      {!form.encryptionReady && (
        <Notice>
          服务端尚未设置
          PAYMENT_CONFIG_ENCRYPTION_KEY，配置完成后才能保存商户密钥。
        </Notice>
      )}
      <Notice>
        仅支持人民币。收银台通过系统浏览器打开，付款结果以服务端查单为准。服务端支付总开关及发行策略仍需允许外部支付。
      </Notice>
      {error && <Notice error>{error}</Notice>}
      {message && <Notice>{message}</Notice>}
      <fieldset disabled={busy} className="form-stack">
        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={form.enabled}
            onChange={(e) => change('enabled', e.target.checked)}
          />
          启用 ZPAY
        </label>
        <Field label="商户 PID">
          <input
            required
            autoComplete="off"
            maxLength={64}
            pattern="[A-Za-z0-9]+"
            value={form.pid}
            onChange={(e) => change('pid', e.target.value)}
          />
        </Field>
        <Field
          label={
            form.hasKey
              ? '商户密钥（已保存；留空保留，切换到新商户需填写）'
              : '商户密钥'
          }
        >
          <input
            type="password"
            autoComplete="new-password"
            required={!form.hasKey}
            maxLength={256}
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
          />
        </Field>
        <Field label="支付回调公网域名">
          <input
            required
            type="url"
            placeholder="https://pay.example.com"
            value={form.publicBaseUrl}
            onChange={(e) => change('publicBaseUrl', e.target.value)}
          />
        </Field>
        <p className="muted">
          该域名需将 /payments/hooks/zpay 与 /payments/return 路由到
          API。异步通知地址：{form.publicBaseUrl.replace(/\/$/, '')}
          /payments/hooks/zpay
        </p>
        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={form.alipayEnabled}
            onChange={(e) => change('alipayEnabled', e.target.checked)}
          />
          支付宝（ZPAY）
        </label>
        <Field label="支付宝渠道 ID（可选，多个用英文逗号分隔）">
          <input
            autoComplete="off"
            maxLength={200}
            value={form.alipayCid}
            onChange={(e) => change('alipayCid', e.target.value)}
          />
        </Field>
        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={form.wechatEnabled}
            onChange={(e) => change('wechatEnabled', e.target.checked)}
          />
          微信支付（ZPAY）
        </label>
        <Field label="微信渠道 ID（可选，多个用英文逗号分隔）">
          <input
            autoComplete="off"
            maxLength={200}
            value={form.wechatCid}
            onChange={(e) => change('wechatCid', e.target.value)}
          />
        </Field>
      </fieldset>
      <p className="muted">
        商户密钥加密保存且不回显。切换商户保留旧商户凭证供历史订单核对；关闭
        ZPAY 后仍处理已经付款的订单通知。
      </p>
      <p className="muted">
        退款接口响应不明时将停止重复提交，需在 ZPAY 商户后台人工核对。当前未接入
        ZPAY 账单下载及渠道后台主动退款同步。
      </p>
      <div className="modal-actions">
        <Button
          type="button"
          variant="secondary"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setError('');
            try {
              setForm(await api<ZpaySettings>('/commerce/settings/zpay'));
              setSecret('');
              setMessage('');
            } catch (error) {
              setError(errorText(error));
            } finally {
              setBusy(false);
            }
          }}
        >
          重新加载配置
        </Button>
        <Button disabled={busy || !form.encryptionReady}>
          {busy ? '保存中…' : '保存配置'}
        </Button>
      </div>
    </form>
  );
}
export function ZpaySettingsPanel() {
  const settings = useResource<ZpaySettings>('/commerce/settings/zpay');
  return (
    <>
      <State
        loading={settings.loading}
        error={settings.error}
        retry={settings.reload}
      >
        {settings.data && (
          <ZpayForm
            key={settings.data.rowVersion + ':' + settings.data.pid}
            initial={settings.data}
          />
        )}
      </State>
    </>
  );
}
