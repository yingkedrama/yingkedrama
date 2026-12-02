import { randomInt } from 'node:crypto';
import { transaction } from '@shortvideo/database';
import { digest, rateLimit } from '@shortvideo/runtime';
import {
  email,
  phone,
  verificationChannel,
  verificationProviders,
  verificationPublicFields,
} from '@shortvideo/contracts';
import type {
  Actor,
  VerificationChannel,
  VerificationProvider,
  VerificationSettings,
  VerificationSettingsInput,
  VerificationSettingsItem,
} from '@shortvideo/contracts';
import { ApiError } from '../errors';
import {
  sendUsingVerificationChannel,
  verificationChannelFor,
} from '../adapters/delivery';
import {
  verificationKey,
  encryptVerificationSecret,
  verificationCredential,
} from '../security/verification-secrets';
import { audit } from '../repositories/auth';
import {
  findVerificationChannel,
  listVerificationChannels,
  writeVerificationChannel,
} from '../repositories/verification-channels';
import type { VerificationChannelRecord } from '../repositories/verification-channels';

function summarize(
  channel: VerificationChannel,
  row?: VerificationChannelRecord,
): VerificationSettingsItem {
  const provider = row?.provider ?? verificationProviders[channel][0];
  const fields = row?.fields ?? {};
  return {
    channel,
    provider,
    rowVersion: row?.rowVersion ?? '0',
    enabled: row?.enabled ?? false,
    fields,
    hasSecret: !!row?.encrypted_secret,
    configured:
      !!row?.encrypted_secret &&
      verificationPublicFields[provider].safeParse(fields).success,
  };
}

export async function readVerificationSettings(): Promise<VerificationSettings> {
  const rows = await listVerificationChannels();
  let encryptionReady = false;
  try {
    verificationKey();
    encryptionReady = true;
  } catch {
    // The admin can see the settings even if the deployment key is unavailable.
  }
  return {
    encryptionReady,
    channels: verificationChannel.options.map((channel) =>
      summarize(
        channel,
        rows.find((row) => row.channel === channel),
      ),
    ),
  };
}

export const verificationConflict = () =>
  new ApiError(409, 'VERSION_CONFLICT', '验证码渠道已更新，请重新加载');

export async function saveVerificationSettings(
  actor: Actor,
  requestId: string,
  channel: VerificationChannel,
  input: VerificationSettingsInput,
) {
  const providers: readonly VerificationProvider[] =
    verificationProviders[channel];
  if (!providers.includes(input.provider))
    throw new ApiError(
      400,
      'INVALID_VERIFICATION_PROVIDER',
      '该渠道不支持此服务商',
    );
  const schema = verificationPublicFields[input.provider];
  const parsed = (input.enabled ? schema : schema.partial()).parse(
    input.fields,
  );
  const fields: Record<string, string> = {};
  for (const [name, value] of Object.entries(parsed)) {
    if (typeof value === 'string') fields[name] = value;
  }
  const saved = await transaction(async (db) => {
    const current = await findVerificationChannel(channel, db);
    if ((current?.rowVersion ?? '0') !== input.rowVersion)
      throw verificationConflict();
    const mayKeepSecret =
      current?.provider === input.provider &&
      current.fields.accountSid === fields.accountSid &&
      current.fields.accessKeyId === fields.accessKeyId;
    const encrypted = input.secret
      ? encryptVerificationSecret(channel + ':' + input.provider, input.secret)
      : mayKeepSecret
        ? current.encrypted_secret
        : null;
    const row = {
      channel,
      provider: input.provider,
      fields,
      encrypted_secret: encrypted,
      enabled: input.enabled,
      rowVersion: input.rowVersion,
    };
    if (input.enabled) {
      if (!encrypted)
        throw new ApiError(
          400,
          'VERIFICATION_SECRET_REQUIRED',
          '启用前请填写服务商密钥',
        );
      verificationCredential(row);
    }
    if (!(await writeVerificationChannel(db, row)))
      throw verificationConflict();
    await audit(
      db,
      actor,
      requestId,
      'verification.settings',
      'verification_channel',
      channel,
      {
        provider: input.provider,
        enabled: input.enabled,
        secretChanged:
          !!input.secret || (!!current?.encrypted_secret && !mayKeepSecret),
      },
    );
    return { ...row, rowVersion: String(BigInt(input.rowVersion) + 1n) };
  });
  return summarize(channel, saved);
}

export async function testVerificationSettings(
  actor: Actor,
  requestId: string,
  channel: VerificationChannel,
  input: { rowVersion: string; recipient: string },
) {
  const kind = channel === 'email' ? 'email' : 'phone';
  const recipient = (kind === 'email' ? email : phone).parse(input.recipient);
  if (verificationChannelFor(kind, recipient) !== channel)
    throw new ApiError(
      400,
      'INVALID_TEST_RECIPIENT',
      '收件号码不属于所选渠道覆盖的区号',
    );
  const row = await findVerificationChannel(channel);
  if (!row || row.rowVersion !== input.rowVersion) throw verificationConflict();
  if (!summarize(channel, row).configured)
    throw new ApiError(
      400,
      'VERIFICATION_NOT_CONFIGURED',
      '请先保存完整的渠道配置',
    );
  verificationKey();
  await rateLimit('verification:test:recipient:' + digest(recipient), 1, 60);
  await rateLimit('verification:test:global', 10, 3600);
  await transaction((db) =>
    audit(
      db,
      actor,
      requestId,
      'verification.test_requested',
      'verification_channel',
      channel,
      {
        provider: row.provider,
        rowVersion: row.rowVersion,
      },
    ),
  );
  const code = String(randomInt(0, 1000000)).padStart(6, '0');
  await sendUsingVerificationChannel(row, recipient, code);
  return { accepted: true };
}
