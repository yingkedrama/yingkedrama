'use client';
import { useRef, useState } from 'react';
import type { AppRelease } from '@shortvideo/contracts';
import { api, useResource, errorText, dateText } from '../../lib/client';
import { Button, Field, Notice, PageHeader, State, Badge } from '../ui';
const CHUNK = 3 * 1024 * 1024;
const hex = (b: ArrayBuffer) =>
  Array.from(new Uint8Array(b), (n) => n.toString(16).padStart(2, '0')).join(
    '',
  );
export function AppReleases() {
  const configuration = useResource<{ configured: boolean }>(
    '/app-releases/notifications/configuration',
  );
  const data = useResource<AppRelease[]>('/app-releases'),
    input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null),
    [name, setName] = useState(''),
    [code, setCode] = useState(''),
    [notes, setNotes] = useState(''),
    [busy, setBusy] = useState(false),
    [progress, setProgress] = useState(0),
    [error, setError] = useState(''),
    [message, setMessage] = useState(''),
    [draft, setDraft] = useState<{
      id: string;
      sha256: string;
      partCount: number;
    } | null>(null);
  async function upload() {
    if (!file) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      if (
        file.size > 64 * 1024 * 1024 ||
        !file.name.toLowerCase().endsWith('.apk')
      )
        throw new Error('请选择不超过 64 MiB 的 APK');
      const sha256 = hex(
        await crypto.subtle.digest('SHA-256', await file.arrayBuffer()),
      );
      const ticket =
        draft ??
        (await api<{ id: string; partCount: number }>('/app-releases', {
          method: 'POST',
          key: crypto.randomUUID(),
          body: {
            versionName: name,
            versionCode: Number(code),
            notes,
            sizeBytes: file.size,
            sha256,
          },
        }));
      if (draft && draft.sha256 !== sha256)
        throw new Error('继续上传时请选择同一个 APK');
      setDraft({ ...ticket, sha256 });
      for (let i = 0; i < ticket.partCount; i++) {
        const { url } = await api<{ url: string }>(
          `/app-releases/${ticket.id}/parts/${i + 1}`,
        );
        const r = await fetch(url, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: file.slice(i * CHUNK, (i + 1) * CHUNK),
          redirect: 'error',
          signal: AbortSignal.timeout(60000),
        });
        if (!r.ok) throw new Error('安装包分片上传失败，可重试');
        setProgress(Math.round(((i + 1) / ticket.partCount) * 90));
      }
      await api<AppRelease>(`/app-releases/${ticket.id}/complete`, {
        method: 'POST',
        body: {},
      });
      setProgress(100);
      setMessage('安装包签名与版本已验证，确认更新说明后发布。');
      setDraft(null);
      setFile(null);
      if (input.current) input.current.value = '';
      data.reload();
    } catch (e) {
      setError(errorText(e));
      data.reload();
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <PageHeader
        title="应用版本"
        subtitle="管理 Android 安装包、更新说明和最低支持版本。发布后发送更新通知，App 收到后检查并提示升级。"
      />
      <Notice error={!configuration.data?.configured}>
        {configuration.error
          ? '暂时无法读取推送配置，请刷新重试。'
          : configuration.loading
            ? '正在读取推送配置…'
            : configuration.data?.configured
              ? '已配置 Vercel 直连个推。发布后查看通知受理结果；实际送达取决于设备通知权限和厂商通道。'
              : '个推直连推送尚未配置。版本仍可发布，App 启动或回到前台时会检查更新。'}
      </Notice>
      {error && <Notice error>{error}</Notice>}
      {message && <Notice>{message}</Notice>}
      <form
        className="panel form-stack"
        onSubmit={(e) => {
          e.preventDefault();
          void upload();
        }}
      >
        <h2>上传 Android 版本</h2>
        <fieldset className="form-stack" disabled={busy || draft !== null}>
          <div className="form-row">
            <Field label="版本名称">
              <input
                required
                pattern="[0-9]+\.[0-9]+\.[0-9]+"
                placeholder="0.1.2"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </Field>
            <Field label="版本号">
              <input
                type="number"
                min="1"
                max="2147483647"
                required
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="102"
              />
            </Field>
          </div>
          <Field label="更新说明">
            <textarea
              required
              maxLength={5000}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          </Field>
        </fieldset>
        <Field label="APK 文件（最大 64 MiB）">
          <input
            ref={input}
            type="file"
            accept=".apk"
            disabled={busy}
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
          />
        </Field>
        {(busy || progress > 0) && (
          <p role="status">
            {progress < 90
              ? `上传进度 ${progress}%`
              : progress < 100
                ? '正在核验安装包签名…'
                : '核验完成'}
          </p>
        )}
        <div className="actions">
          <Button type="submit" disabled={busy || !file}>
            {busy ? '正在处理…' : draft ? '重试上传与核验' : '上传并核验'}
          </Button>
          {draft && (
            <Button
              variant="secondary"
              type="button"
              disabled={busy}
              onClick={() => {
                setDraft(null);
                setProgress(0);
              }}
            >
              重新选择版本
            </Button>
          )}
        </div>
      </form>
      <State loading={data.loading} error={data.error} retry={data.reload}>
        {data.data?.map((r) => (
          <ReleaseCard
            key={r.id + ':' + r.rowVersion}
            release={r}
            busy={busy}
            pushConfigured={configuration.data?.configured === true}
            onChange={data.reload}
          />
        ))}
      </State>
    </>
  );
}
function ReleaseCard({
  release: r,
  busy,
  onChange,
  pushConfigured,
}: {
  release: AppRelease;
  busy: boolean;
  pushConfigured: boolean;
  onChange: () => void;
}) {
  const [notes, setNotes] = useState(r.notes),
    [minimum, setMinimum] = useState(r.minSupportedVersionCode),
    [saving, setSaving] = useState(false),
    [error, setError] = useState('');
  async function change(status: 'published' | 'revoked') {
    if (
      status === 'published' &&
      !window.confirm(
        `发布 ${r.versionName}？低于 ${minimum} 的用户必须升级。若已启用强制最新版本，所有符合安装条件的旧版用户都必须升级。新发布或提高最低版本时会发送通知。`,
      )
    )
      return;
    setSaving(true);
    setError('');
    try {
      await api(`/app-releases/${r.id}`, {
        method: 'PATCH',
        body: {
          rowVersion: r.rowVersion,
          status,
          minSupportedVersionCode: minimum,
          notes,
        },
      });
      onChange();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSaving(false);
    }
  }
  async function retryNotification() {
    setSaving(true);
    setError('');
    try {
      await api(`/app-releases/${r.id}/notifications/retry`, {
        method: 'POST',
        body: { rowVersion: r.rowVersion },
      });
      onChange();
    } catch (error) {
      setError(errorText(error));
    } finally {
      setSaving(false);
    }
  }
  async function cancelUpload() {
    setSaving(true);
    setError('');
    try {
      await api('/app-releases/' + r.id, {
        method: 'DELETE',
        body: { rowVersion: r.rowVersion },
      });
      onChange();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSaving(false);
    }
  }
  const ready = ['ready', 'published', 'revoked'].includes(r.status);
  return (
    <section className="panel form-stack">
      <div className="panel-heading">
        <h2>
          {r.versionName} · {r.versionCode}
        </h2>
        <Badge
          status={r.status}
          label={
            r.status === 'revoked'
              ? '停止分发'
              : r.status === 'uploading'
                ? '待上传'
                : r.status === 'verifying'
                  ? '校验中'
                  : undefined
          }
        />
      </div>
      <p className="muted">
        {(r.sizeBytes / 1048576).toFixed(1)} MiB · {dateText(r.createdAt)} ·{' '}
        {r.packageName}
      </p>
      {error && <Notice error>{error}</Notice>}
      {r.status === 'published' && (
        <div className="form-stack" role="status">
          <p>
            {!r.notification
              ? '更新通知：尚未发送'
              : {
                  pending: '更新通知：等待发送',
                  sending: '更新通知：正在发送',
                  sent: '更新通知：推送服务已受理',
                  failed: '更新通知：发送失败，可重试',
                  skipped: '更新通知：已停止发送（版本失效或通知过期）',
                }[r.notification.status]}
            {r.notification?.sentAt
              ? ' · ' + dateText(r.notification.sentAt)
              : ''}
          </p>
          {r.notification?.status !== 'sent' &&
            r.notification?.status !== 'sending' &&
            r.notification?.status !== 'skipped' && (
              <Button
                variant="secondary"
                disabled={
                  saving ||
                  busy ||
                  !pushConfigured ||
                  (r.notification?.attempts ?? 0) >= 8
                }
                onClick={() => void retryNotification()}
              >
                重试更新通知
              </Button>
            )}
        </div>
      )}
      <Field label="更新说明">
        <textarea
          value={notes}
          maxLength={5000}
          disabled={saving || busy || !ready}
          onChange={(e) => setNotes(e.target.value)}
        />
      </Field>
      <Field
        label="最低支持版本号"
        hint="低于此版本的用户必须升级。运营启用强制最新版本后，所有符合安装条件的旧版用户都必须升级。"
      >
        <input
          type="number"
          min={1}
          max={r.versionCode}
          value={minimum}
          disabled={saving || busy || !ready}
          onChange={(e) => setMinimum(Number(e.target.value))}
        />
      </Field>
      {!ready && r.status !== 'cancelled' && (
        <Button
          variant="secondary"
          disabled={saving || busy}
          onClick={() => void cancelUpload()}
        >
          取消上传
        </Button>
      )}
      {ready && (
        <div className="actions">
          <Button
            disabled={saving || busy}
            onClick={() => void change('published')}
          >
            {r.status === 'published' ? '保存发布设置' : '发布此版本'}
          </Button>
          {r.status === 'published' && (
            <Button
              variant="danger"
              disabled={saving || busy}
              onClick={() => void change('revoked')}
            >
              停止分发
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
