'use client';

import { useState } from 'react';
import type {
  VerificationSettings,
  VerificationSettingsItem,
} from '@shortvideo/contracts';
import { api, errorText, useResource } from '../../lib/client';
import { Badge, Button, Notice, PageHeader, State } from '../ui';

const path = '/verification-settings';
function ChannelEditor({
  saved,
  encryptionReady,
  onSaved,
  onReload,
}: {
  saved: VerificationSettingsItem;
  encryptionReady: boolean;
  onSaved: (channel: VerificationSettingsItem) => void;
  onReload: () => void;
}) {
  const [from, setFrom] = useState(saved.fields.from ?? '');
  const [enabled, setEnabled] = useState(saved.enabled);
  const [secret, setSecret] = useState('');
  const [recipient, setRecipient] = useState('');
  const [busy, setBusy] = useState<'save' | 'test' | null>(null);
  const [feedback, setFeedback] = useState<{
    error: boolean;
    text: string;
  } | null>(null);
  const endpoint = path + '/email';
  const keptSecret = saved.hasSecret;

  async function save() {
    setBusy('save');
    setFeedback(null);
    try {
      const result = await api<VerificationSettingsItem>(endpoint, {
        method: 'PUT',
        body: {
          rowVersion: saved.rowVersion,
          provider: 'resend',
          enabled,
          fields: from.trim() ? { from } : {},
          ...(secret.trim() ? { secret } : {}),
        },
      });
      setSecret('');
      setFrom(result.fields.from ?? '');
      onSaved(result);
      setFeedback({
        error: false,
        text: result.enabled ? '已保存并启用' : '已保存，渠道处于停用状态',
      });
    } catch (error) {
      setFeedback({ error: true, text: errorText(error) });
    } finally {
      setBusy(null);
    }
  }

  async function sendTest() {
    setBusy('test');
    setFeedback(null);
    try {
      await api(endpoint + '/test', {
        method: 'POST',
        body: { rowVersion: saved.rowVersion, recipient },
      });
      setFeedback({
        error: false,
        text: '服务商已接受测试请求，请检查测试邮箱是否实际收到。',
      });
    } catch (error) {
      setFeedback({ error: true, text: errorText(error) });
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="panel form-stack" aria-label="邮箱">
      <div className="row">
        <h2>邮箱 · Resend</h2>
        <Badge
          status={saved.enabled ? 'enabled' : 'disabled'}
          label={
            saved.rowVersion === '0'
              ? '未在后台配置'
              : saved.enabled
                ? '已启用'
                : '已停用'
          }
        />
      </div>
      {feedback && <Notice error={feedback.error}>{feedback.text}</Notice>}
      {!encryptionReady && (
        <Notice error>
          服务端加密主密钥不可用，暂时无法保存密钥或发送测试。
        </Notice>
      )}
      <form
        className="form-stack"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <fieldset className="form-stack" disabled={busy !== null}>
          <label>
            发件邮箱
            <input
              type="email"
              value={from}
              onChange={(event) => setFrom(event.target.value)}
              maxLength={254}
              required={enabled}
            />
          </label>
          <p className="muted">发件地址需属于 Resend 已验证的域名。</p>
          <label>
            Resend API Key
            <input
              type="password"
              autoComplete="new-password"
              value={secret}
              onChange={(event) => setSecret(event.target.value)}
              placeholder={keptSecret ? '已配置，留空保留' : '请输入服务商密钥'}
              maxLength={256}
              required={enabled && !keptSecret}
            />
          </label>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(event) => setEnabled(event.target.checked)}
            />
            启用此渠道
          </label>
          {saved.rowVersion === '0' && (
            <p className="muted">首次保存后，业务投递以本页的启停状态为准。</p>
          )}
        </fieldset>
        <div className="actions">
          <Button
            type="button"
            variant="secondary"
            disabled={busy !== null}
            onClick={onReload}
          >
            重新加载
          </Button>
          <Button
            type="submit"
            disabled={
              busy !== null || (!encryptionReady && (enabled || !!secret))
            }
          >
            {busy === 'save' ? '正在保存…' : '保存配置'}
          </Button>
        </div>
      </form>
      <form
        className="form-stack"
        onSubmit={(event) => {
          event.preventDefault();
          void sendTest();
        }}
      >
        <h3>测试投递</h3>
        <p className="muted">使用已保存的配置，停用状态也可以测试。</p>
        <fieldset
          disabled={busy !== null || !saved.configured || !encryptionReady}
          className="form-row"
        >
          <label>
            测试收件邮箱
            <input
              type="email"
              required
              value={recipient}
              onChange={(event) => setRecipient(event.target.value)}
              maxLength={254}
            />
          </label>
          <div className="actions">
            <Button type="submit" variant="secondary">
              {busy === 'test' ? '正在发送…' : '发送测试验证码'}
            </Button>
          </div>
        </fieldset>
      </form>
    </section>
  );
}

export function VerificationSettingsPage() {
  const resource = useResource<VerificationSettings>(path);
  const [updated, setUpdated] = useState<VerificationSettingsItem | null>(null);
  const [editorVersion, setEditorVersion] = useState(0);
  const loaded = resource.data?.channels.find(
    (channel) => channel.channel === 'email',
  );
  const selected = updated ?? loaded;
  const reload = () => {
    setUpdated(null);
    setEditorVersion((version) => version + 1);
    resource.reload();
  };
  return (
    <>
      <PageHeader title="验证码渠道" subtitle="配置邮箱验证码的投递服务。" />
      <State loading={resource.loading} error={resource.error} retry={reload}>
        {selected && resource.data && (
          <ChannelEditor
            key={editorVersion + ':' + loaded?.rowVersion}
            saved={selected}
            encryptionReady={resource.data.encryptionReady}
            onSaved={setUpdated}
            onReload={reload}
          />
        )}
      </State>
    </>
  );
}
