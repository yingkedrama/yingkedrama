import { createHmac } from 'node:crypto';

export interface UpdatePushMessage {
  requestId: string;
  releaseId: string;
  versionCode: number;
  versionName: string;
}
export function updatePushConfiguration() {
  const endpoint = process.env.UPDATE_PUSH_ENDPOINT ?? '';
  const secret = process.env.UPDATE_PUSH_SECRET ?? '';
  try {
    const url = new URL(endpoint);
    if (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.hash &&
      !url.search &&
      secret.length >= 32 &&
      secret.length <= 256
    )
      return { endpoint, secret };
  } catch {
    /* Push is unavailable until its transport is configured. */
  }
  return null;
}
export async function sendUpdatePush(
  message: UpdatePushMessage,
  request: typeof fetch = fetch,
): Promise<string> {
  const config = updatePushConfiguration();
  if (!config) throw new Error('UPDATE_PUSH_NOT_CONFIGURED');
  const body = JSON.stringify(message);
  const timestamp = String(Date.now());
  const signature = createHmac('sha256', config.secret)
    .update(timestamp + '.' + body)
    .digest('hex');
  const response = await request(config.endpoint, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(6000),
    headers: {
      'Content-Type': 'application/json',
      'X-Hula-Update-Timestamp': timestamp,
      'X-Hula-Update-Signature': signature,
    },
    body,
  });
  if (!response.ok) throw new Error('UPDATE_PUSH_DELIVERY_FAILED');
  const reader = response.body?.getReader();
  if (!reader) throw new Error('UPDATE_PUSH_DELIVERY_FAILED');
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      length += chunk.value.byteLength;
      if (length > 8192) throw new Error('UPDATE_PUSH_DELIVERY_FAILED');
      chunks.push(chunk.value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  const text = Buffer.concat(chunks).toString('utf8');
  const result = JSON.parse(text) as { ok?: unknown; taskId?: unknown };
  if (
    result.ok !== true ||
    typeof result.taskId !== 'string' ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(result.taskId)
  )
    throw new Error('UPDATE_PUSH_DELIVERY_FAILED');
  return result.taskId;
}
