import { brand } from '../brand';
import { createHash } from 'node:crypto';

export interface UpdatePushMessage {
  requestId: string;
  releaseId: string;
  versionCode: number;
  versionName: string;
}

export function updatePushConfiguration() {
  const appId = process.env.GETUI_APP_ID ?? '';
  const appKey = process.env.GETUI_APP_KEY ?? '';
  const masterSecret = process.env.GETUI_MASTER_SECRET ?? '';
  if (
    [appId, appKey, masterSecret].every((v) =>
      /^[A-Za-z0-9_-]{10,128}$/.test(v),
    )
  )
    return { appId, appKey, masterSecret };
  return null;
}

type Configuration = NonNullable<ReturnType<typeof updatePushConfiguration>>;
type Token = { value: string; expiresAt: number };
type Authentication = {
  key: string;
  token: Token | null;
  pending: Promise<Token> | null;
  retryAt: number;
};
const failed = () => new Error('UPDATE_PUSH_DELIVERY_FAILED');
// Leave six seconds of the 30s lease for DB work and the admin response.
const deliveryBudgetMs = 24_000;
const requestLimitMs = 11_000;
function remainingMs(deadline: number) {
  const remaining = Math.floor(deadline - performance.now());
  if (remaining <= 0) throw new DOMException('Deadline', 'TimeoutError');
  return remaining;
}
function requestSignal(deadline: number) {
  return AbortSignal.timeout(Math.min(requestLimitMs, remainingMs(deadline)));
}
// A waiter can expire without cancelling a later job's shared authentication.
async function waitForToken(pending: Promise<Token>, deadline: number) {
  const remaining = remainingMs(deadline);
  if (remaining >= requestLimitMs) return pending;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new DOMException('Deadline', 'TimeoutError')),
        remaining,
      );
    });
    return await Promise.race([pending, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

// Only fixed labels may reach logs. Fetch errors can contain URLs and credentials.
class ProviderRejected extends Error {}
class HttpFailure extends Error {}
function failureKind(error: unknown) {
  if (!(error instanceof Error)) return 'unknown';
  if (error instanceof ProviderRejected) return 'provider_rejected';
  if (error instanceof HttpFailure) return 'http_error';
  if (error.name === 'TimeoutError' || error.name === 'AbortError')
    return 'timeout';
  const cause = error.cause;
  if (cause && typeof cause === 'object' && 'code' in cause) {
    if (cause.code === 'UND_ERR_CONNECT_TIMEOUT') return 'connect_timeout';
    if (cause.code === 'ETIMEDOUT') return 'timeout';
    if (cause.code === 'ENOTFOUND' || cause.code === 'EAI_AGAIN') return 'dns';
    return 'network';
  }
  return 'invalid_response';
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw failed();
  return value as Record<string, unknown>;
}
async function receipt(response: Response) {
  // Getui returns an expired token as HTTP 401 with code 10001.
  if (!response.ok && response.status !== 401) throw new HttpFailure();
  if (!response.body) throw failed();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      length += chunk.value.byteLength;
      if (length > 8192) throw failed();
      chunks.push(chunk.value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  const result = record(JSON.parse(Buffer.concat(chunks).toString('utf8')));
  if (typeof result.code !== 'number') throw failed();
  if (!response.ok && result.code !== 10001) throw new HttpFailure();
  return result;
}

// One application/token per API instance; concurrent cold requests share auth.
// Reconfiguring credentials invalidates the cache without retaining old secrets.
export function createUpdatePushSender(
  request: typeof fetch,
  configuration = updatePushConfiguration,
) {
  let authentication: Authentication | null = null;
  async function token(
    config: Configuration,
    state: Authentication,
    deadline: number,
  ): Promise<Token> {
    if (state.token && state.token.expiresAt > Date.now() + 60000)
      return state.token;
    if (state.pending) return waitForToken(state.pending, deadline);
    if (state.retryAt > Date.now()) throw failed();
    state.pending = (async () => {
      try {
        const timestamp = String(Date.now());
        const result = await receipt(
          await request(
            'https://restapi.getui.com/v2/' + config.appId + '/auth',
            {
              method: 'POST',
              redirect: 'error',
              signal: requestSignal(deadline),
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                appkey: config.appKey,
                timestamp,
                sign: createHash('sha256')
                  .update(config.appKey + timestamp + config.masterSecret)
                  .digest('hex'),
              }),
            },
          ),
        );
        if (result.code !== 0) throw new ProviderRejected();
        const data = record(result.data);
        const expiresAt = Number(data.expire_time);
        if (
          typeof data.token !== 'string' ||
          !/^[A-Za-z0-9_-]{1,512}$/.test(data.token) ||
          !Number.isSafeInteger(expiresAt) ||
          expiresAt <= Date.now() + 60000
        )
          throw failed();
        state.token = { value: data.token, expiresAt };
        return state.token;
      } catch (error) {
        state.retryAt = Date.now() + 5000;
        throw error;
      }
    })().finally(() => {
      state.pending = null;
    });
    return state.pending;
  }
  return async (message: UpdatePushMessage): Promise<string> => {
    const config = configuration();
    if (!config) throw new Error('UPDATE_PUSH_NOT_CONFIGURED');
    if (
      !/^[a-f0-9]{32}$/.test(message.requestId) ||
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(
        message.releaseId,
      ) ||
      !Number.isSafeInteger(message.versionCode) ||
      message.versionCode < 1 ||
      message.versionCode > 2147483647 ||
      !/^\d+\.\d+\.\d+(?:[.-][A-Za-z0-9.-]+)?$/.test(message.versionName) ||
      message.versionName.length > 40
    )
      throw failed();
    const key = createHash('sha256')
      .update(JSON.stringify(config))
      .digest('hex');
    if (authentication?.key !== key)
      authentication = { key, token: null, pending: null, retryAt: 0 };
    const state = authentication;
    const body = JSON.stringify({
      request_id: message.requestId,
      group_name: brand.id === 'ouba' ? 'OubaAppUpdates' : 'HulaHoopAppUpdates',
      audience: 'all',
      settings: { ttl: 86400000 },
      push_message: {
        notification: {
          title: brand.name + '发现新版本',
          body: (
            '版本 ' +
            message.versionName +
            ' 已发布，点击查看更新。'
          ).slice(0, 49),
          click_type: 'payload',
          payload: JSON.stringify({
            type: 'app_update',
            channel: 'direct_android',
            releaseId: message.releaseId,
            versionCode: message.versionCode,
          }),
        },
      },
    });
    const deadline = performance.now() + deliveryBudgetMs;
    let stage: 'auth' | 'send' = 'auth';
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        stage = 'auth';
        const credential = await token(config, state, deadline);
        stage = 'send';
        const result = await receipt(
          await request(
            'https://restapi.getui.com/v2/' + config.appId + '/push/all',
            {
              method: 'POST',
              redirect: 'error',
              signal: requestSignal(deadline),
              headers: {
                'Content-Type': 'application/json',
                token: credential.value,
              },
              body,
            },
          ),
        );
        // Only an explicit expired-token response retries inside this attempt.
        // A timeout or unknown receipt must never be retried as a new task.
        if (result.code === 10001 && attempt === 0) {
          if (state.token === credential) state.token = null;
          continue;
        }
        if (result.code !== 0) throw new ProviderRejected();
        const taskId = record(result.data).taskid;
        if (
          typeof taskId !== 'string' ||
          !/^[A-Za-z0-9_-]{1,128}$/.test(taskId)
        )
          throw failed();
        return taskId;
      }
      throw failed();
    } catch (error) {
      console.warn('UPDATE_PUSH_FAILED', stage, failureKind(error));
      throw failed();
    }
  };
}

export const sendUpdatePush = createUpdatePushSender((url, init) =>
  fetch(url, init),
);
