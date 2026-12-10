'use strict';
const { createHmac, timingSafeEqual } = require('node:crypto');
const appId = '__UNI__117FC0E';
function reply(statusCode, data) {
  return {
    mpserverlessComposedResponse: true,
    isBase64Encoded: false,
    statusCode,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    },
    body: JSON.stringify(data),
  };
}
async function handleUpdatePush(event, pushManager, secret, now = Date.now()) {
  if (event.httpMethod !== 'POST') return reply(405, { ok: false });
  if (typeof secret !== 'string' || secret.length < 32 || secret.length > 256)
    return reply(503, { ok: false });
  const headers = {};
  for (const [name, value] of Object.entries(event.headers ?? {}))
    headers[name.toLowerCase()] = value;
  const timestamp = headers['x-hula-update-timestamp'];
  const signature = headers['x-hula-update-signature'];
  const body = event.body;
  if (
    event.isBase64Encoded ||
    typeof body !== 'string' ||
    body.length > 2048 ||
    typeof timestamp !== 'string' ||
    !/^\d{13}$/.test(timestamp) ||
    Math.abs(now - Number(timestamp)) > 300000 ||
    typeof signature !== 'string' ||
    !/^[a-f0-9]{64}$/.test(signature)
  )
    return reply(401, { ok: false });
  const expected = createHmac('sha256', secret)
    .update(timestamp + '.' + body)
    .digest();
  if (!timingSafeEqual(expected, Buffer.from(signature, 'hex')))
    return reply(401, { ok: false });
  let input;
  try {
    input = JSON.parse(body);
  } catch {
    return reply(400, { ok: false });
  }
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    Object.keys(input).some(
      (key) =>
        !['requestId', 'releaseId', 'versionCode', 'versionName'].includes(key),
    ) ||
    !/^[a-f0-9]{32}$/.test(input.requestId ?? '') ||
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(
      input.releaseId ?? '',
    ) ||
    !Number.isSafeInteger(input.versionCode) ||
    input.versionCode < 1 ||
    input.versionCode > 2147483647 ||
    typeof input.versionName !== 'string' ||
    !/^\d+\.\d+\.\d+(?:[.-][A-Za-z0-9.-]+)?$/.test(input.versionName) ||
    input.versionName.length > 40
  )
    return reply(400, { ok: false });
  try {
    const result = await pushManager.sendMessage({
      // No user/CID selector intentionally targets this application's registered devices.
      request_id: input.requestId,
      group_name: 'HulaHoopAppUpdates',
      title: '呼拉圈发现新版本',
      content: ('版本 ' + input.versionName + ' 已发布，点击查看更新。').slice(
        0,
        49,
      ),
      payload: {
        type: 'app_update',
        channel: 'direct_android',
        releaseId: input.releaseId,
        versionCode: input.versionCode,
      },
      force_notification: true,
      settings: { ttl: 86400000 },
    });
    const taskId = result?.data?.taskid ?? result?.data?.['$taskid'];
    if (
      result?.errCode !== 0 ||
      typeof taskId !== 'string' ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(taskId)
    )
      return reply(502, { ok: false });
    return reply(200, { ok: true, taskId });
  } catch {
    return reply(502, { ok: false });
  }
}
exports.handleUpdatePush = handleUpdatePush;
exports.main = async (event) => {
  try {
    return await handleUpdatePush(
      event,
      uniCloud.getPushManager({ appId }),
      process.env.UPDATE_PUSH_SECRET,
    );
  } catch {
    return reply(503, { ok: false });
  }
};
