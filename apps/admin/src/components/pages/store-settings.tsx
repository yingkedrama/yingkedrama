'use client';
import { useState } from 'react';
import { storeFields } from '@shortvideo/contracts';
import type {
  StoreProvider,
  StoreSettings,
  StoreSku,
  Product,
} from '@shortvideo/contracts';
import { api, useResource, errorText } from '../../lib/client';
import { Button, Field, Notice, State } from '../ui';
const titles = { app_store: 'App Store 内购', google_play: 'Google Play 内购' };
export function StoreSettingsPanel({ provider }: { provider: StoreProvider }) {
  const path = '/commerce/settings/stores/' + provider;
  const data = useResource<StoreSettings>(path);
  return (
    <State loading={data.loading} error={data.error} retry={data.reload}>
      {data.data && (
        <StoreForm key={provider + data.data.rowVersion} initial={data.data} />
      )}
    </State>
  );
}
function StoreForm({ initial }: { initial: StoreSettings }) {
  const [form, setForm] = useState(initial),
    [secret, setSecret] = useState(''),
    [error, setError] = useState(''),
    [message, setMessage] = useState(''),
    [busy, setBusy] = useState(false);
  const path = '/commerce/settings/stores/' + form.provider;
  return (
    <>
      <form
        className="panel form-stack"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError('');
          setMessage('');
          try {
            setForm(
              await api<StoreSettings>(path, {
                method: 'PUT',
                body: {
                  rowVersion: form.rowVersion,
                  enabled: form.enabled,
                  environment: form.environment,
                  publicBaseUrl: form.publicBaseUrl,
                  fields: {
                    ...form.fields,
                    ...(secret.trim() ? { privateKey: secret } : {}),
                  },
                },
              }),
            );
            setSecret('');
            setMessage('商店配置已加密保存。');
          } catch (e) {
            setError(errorText(e));
          } finally {
            setBusy(false);
          }
        }}
      >
        <h2>{titles[form.provider]}</h2>
        <p className="muted">
          单集与整剧永久购买 ·{' '}
          {form.configured ? '配置完整' : '等待开发者账号及凭证'} ·{' '}
          {form.enabled ? '渠道已启用' : '渠道已停用'}
        </p>
        {error && <Notice error>{error}</Notice>}
        {message && <Notice>{message}</Notice>}
        {(!form.paymentsEnabled || !form.maintenanceReady) && (
          <Notice>
            当前未开放真实购买。开通开发者账号、配置商品并完成商店沙箱与原生验收后，由部署管理员启用支付与通知维护进程。
          </Notice>
        )}
        {!form.encryptionReady && (
          <Notice>需先配置服务端支付加密主密钥，才能保存凭证。</Notice>
        )}
        <fieldset className="form-stack" disabled={busy}>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={form.enabled}
              onChange={(e) => setForm({ ...form, enabled: e.target.checked })}
            />
            启用{titles[form.provider]}
          </label>
          <div className="form-row">
            <Field label="环境">
              <select
                value={form.environment}
                onChange={(e) =>
                  setForm({
                    ...form,
                    environment: e.target.value === 'live' ? 'live' : 'test',
                  })
                }
              >
                <option value="test">沙箱 / 测试</option>
                <option value="live">正式</option>
              </select>
            </Field>
            <Field label="通知公网域名">
              <input
                type="url"
                placeholder="https://api.example.com"
                value={form.publicBaseUrl}
                onChange={(e) =>
                  setForm({ ...form, publicBaseUrl: e.target.value })
                }
              />
            </Field>
          </div>
          {storeFields[form.provider].map((field) => (
            <Field
              key={field.key}
              label={
                field.label +
                ('secret' in field
                  ? form.configuredSecrets.includes(field.key)
                    ? '（已配置，留空保留）'
                    : '（尚未配置）'
                  : '')
              }
            >
              {'secret' in field ? (
                <textarea
                  rows={5}
                  autoComplete="off"
                  spellCheck={false}
                  value={secret}
                  onChange={(e) => setSecret(e.target.value)}
                />
              ) : (
                <input
                  autoComplete="off"
                  maxLength={200}
                  value={form.fields[field.key] ?? ''}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      fields: { ...form.fields, [field.key]: e.target.value },
                    })
                  }
                />
              )}
            </Field>
          ))}
        </fieldset>
        {form.webhookUrl && (
          <div>
            <strong>
              {form.provider === 'app_store'
                ? 'App Store Server Notifications V2'
                : 'Google Pub/Sub 认证推送'}
              地址
            </strong>
            <p className="muted" style={{ overflowWrap: 'anywhere' }}>
              {form.webhookUrl}
            </p>
            <p className="muted">
              历史通知地址继续有效。修改配置后请同步商店控制台；Google 推送 JWT
              的 audience 必须与此完整地址一致。
            </p>
          </div>
        )}
        <div className="modal-actions">
          <Button disabled={busy || !form.encryptionReady}>
            {busy ? '保存中…' : '保存商店配置'}
          </Button>
        </div>
      </form>
      <SkuForm
        key={form.configurationId}
        provider={form.provider}
        configured={!!form.configurationId}
      />
    </>
  );
}
function SkuForm({
  provider,
  configured,
}: {
  provider: StoreProvider;
  configured: boolean;
}) {
  const path = '/commerce/settings/stores/' + provider + '/skus';
  const list = useResource<StoreSku[]>(path),
    products = useResource<Product[]>('/commerce/products');
  const [productId, setProduct] = useState(''),
    [sku, setSku] = useState(''),
    [enabled, setEnabled] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const current = list.data?.find((s) => s.productId === productId);
  return (
    <section className="panel form-stack">
      <h2>商店商品绑定</h2>
      <p className="muted">
        先在商店控制台创建非消耗型单次购买商品，再绑定本站内容。价格由商店展示并由服务端核验；已绑定的商品不能改绑，停售请关闭开关。
      </p>
      {!configured && (
        <Notice>请先保存上方应用配置，再绑定商品；可以先保持渠道关闭。</Notice>
      )}
      <State
        loading={list.loading || products.loading}
        error={list.error || products.error}
        retry={() => {
          list.reload();
          products.reload();
        }}
      >
        <form
          className="form-stack"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setError('');
            try {
              await api(path, {
                method: 'PUT',
                body: {
                  productId,
                  sku: current?.sku ?? sku,
                  enabled,
                  rowVersion: current?.rowVersion ?? '0',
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
          {error && <Notice error>{error}</Notice>}
          <Field label="本站商品">
            <select
              required
              value={productId}
              onChange={(e) => {
                setProduct(e.target.value);
                const s = list.data?.find(
                  (x) => x.productId === e.target.value,
                );
                setSku(s?.sku ?? '');
                setEnabled(s?.enabled ?? false);
              }}
            >
              <option value="">选择单集 / 整剧</option>
              {products.data?.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title} · {p.kind === 'drama' ? '整剧' : '单集'}
                </option>
              ))}
            </select>
          </Field>
          <Field label="商店 Product ID / SKU">
            <input
              required
              pattern="[A-Za-z0-9][A-Za-z0-9._-]{0,149}"
              maxLength={150}
              disabled={!!current}
              value={current?.sku ?? sku}
              onChange={(e) => setSku(e.target.value)}
            />
          </Field>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
            />
            开放此商店商品
          </label>
          <Button disabled={busy || !configured || !productId}>
            保存商品绑定
          </Button>
        </form>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>内容</th>
                <th>商店商品 ID</th>
                <th>状态</th>
              </tr>
            </thead>
            <tbody>
              {list.data?.map((s) => (
                <tr key={s.id}>
                  <td>{s.title}</td>
                  <td>{s.sku}</td>
                  <td>{s.enabled ? '开放' : '关闭'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </State>
    </section>
  );
}
