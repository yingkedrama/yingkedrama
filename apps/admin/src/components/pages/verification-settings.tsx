'use client';

import { useState } from 'react';
import { verificationProviders } from '@shortvideo/contracts';
import type {
  VerificationChannel,
  VerificationProvider,
  VerificationSettings,
  VerificationSettingsItem,
} from '@shortvideo/contracts';
import { api, errorText, useResource } from '../../lib/client';
import { Badge, Button, Notice, PageHeader, State } from '../ui';

const path = '/verification-settings';
const channelNames: Record<VerificationChannel, string> = {
  email: '邮箱',
  'china-sms': '中国大陆短信（+86）',
  'international-sms': '其他区号短信',
};
const providers = {
  resend: {
    name: 'Resend',
    fields: { from: '发件邮箱' },
    secret: 'Resend API Key',
    hint: '发件地址需属于 Resend 已验证的域名。',
  },
  aliyun: {
    name: '阿里云短信',
    fields: {
      accessKeyId: 'AccessKey ID',
      signName: '短信签名',
      templateCode: '短信模板编码',
    },
    secret: 'AccessKey Secret',
    hint: '使用已审核的签名和包含 code 变量的模板。发送 API 需要中国内地出口 IP。',
  },
  'twilio-messaging': {
    name: 'Twilio Messaging',
    fields: {
      accountSid: 'Account SID',
      sender: '发件号码或 Messaging Service SID',
    },
    secret: 'Auth Token',
    hint: '需要在 Twilio 开通目标国家或地区的短信投递。',
  },
  'twilio-verify': {
    name: 'Twilio Verify',
    fields: { accountSid: 'Account SID', serviceSid: 'Verify Service SID' },
    secret: 'Auth Token',
    hint: '在 Verify Service 启用 Custom Verification Code，并开通目标地区。中国大陆号码需实际测试收信。',
  },
};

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
  const [provider, setProvider] = useState(saved.provider);
  const [fields, setFields] = useState(saved.fields);
  const [enabled, setEnabled] = useState(saved.enabled);
  const [secret, setSecret] = useState('');
  const [recipient, setRecipient] = useState('');
  const [busy, setBusy] = useState<'save' | 'test' | null>(null);
  const [feedback, setFeedback] = useState<{
    error: boolean;
    text: string;
  } | null>(null);
  const details = providers[provider];
  const endpoint = path + '/' + saved.channel;
  const keptSecret =
    saved.hasSecret &&
    provider === saved.provider &&
    fields.accountSid === saved.fields.accountSid &&
    fields.accessKeyId === saved.fields.accessKeyId;

  async function save() {
    setBusy('save');
    setFeedback(null);
    try {
      const result = await api<VerificationSettingsItem>(endpoint, {
        method: 'PUT',
        body: {
          rowVersion: saved.rowVersion,
          provider,
          enabled,
          fields: Object.fromEntries(
            Object.entries(fields).filter(([, value]) => value.trim()),
          ),
          ...(secret.trim() ? { secret } : {}),
        },
      });
      setSecret('');
      setFields(result.fields);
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
        text: '服务商已接受测试请求，请检查手机或邮箱是否实际收到。',
      });
    } catch (error) {
      setFeedback({ error: true, text: errorText(error) });
    } finally {
      setBusy(null);
    }
  }

  return (
    <section
      className="panel form-stack"
      aria-label={channelNames[saved.channel]}
    >
      <div className="row">
        <h2>{channelNames[saved.channel]}</h2>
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
            服务商
            <select
              value={provider}
              onChange={(event) => {
                const selected = event.target.value as VerificationProvider;
                setProvider(selected);
                setFields(selected === saved.provider ? saved.fields : {});
                setSecret('');
                setEnabled(false);
              }}
            >
              {verificationProviders[saved.channel].map((item) => (
                <option key={item} value={item}>
                  {providers[item].name}
                </option>
              ))}
            </select>
          </label>
          <p className="muted">{details.hint}</p>
          <div className="form-row">
            {Object.entries(details.fields).map(([key, label]) => (
              <label key={key}>
                {label}
                <input
                  type={key === 'from' ? 'email' : 'text'}
                  value={fields[key] ?? ''}
                  onChange={(event) =>
                    setFields({ ...fields, [key]: event.target.value })
                  }
                  maxLength={254}
                  required={enabled}
                />
              </label>
            ))}
          </div>
          <label>
            {details.secret}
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
            {saved.channel === 'email'
              ? '测试收件邮箱'
              : '测试手机号（含区号）'}
            <input
              type={saved.channel === 'email' ? 'email' : 'tel'}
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
  const [current, setCurrent] = useState<VerificationChannel>('email');
  const [updated, setUpdated] = useState<
    Partial<Record<VerificationChannel, VerificationSettingsItem>>
  >({});
  const [editorVersion, setEditorVersion] = useState(0);
  const loaded = resource.data?.channels.find(
    (channel) => channel.channel === current,
  );
  const selected = updated[current] ?? loaded;
  const reload = () => {
    setUpdated({});
    setEditorVersion((version) => version + 1);
    resource.reload();
  };
  return (
    <>
      <PageHeader
        title="验证码渠道"
        subtitle="配置邮箱和手机验证码的投递服务。"
      />
      <State loading={resource.loading} error={resource.error} retry={reload}>
        <div
          className="payment-channel-tabs"
          role="group"
          aria-label="验证码渠道选择"
        >
          {resource.data?.channels.map(({ channel }) => (
            <Button
              key={channel}
              type="button"
              variant={current === channel ? 'primary' : 'secondary'}
              aria-pressed={current === channel}
              onClick={() => setCurrent(channel)}
            >
              {channelNames[channel]}
            </Button>
          ))}
        </div>
        {selected && resource.data && (
          <ChannelEditor
            key={current + ':' + editorVersion + ':' + loaded?.rowVersion}
            saved={selected}
            encryptionReady={resource.data.encryptionReady}
            onSaved={(channel) =>
              setUpdated((previous) => ({
                ...previous,
                [channel.channel]: channel,
              }))
            }
            onReload={reload}
          />
        )}
      </State>
    </>
  );
}
