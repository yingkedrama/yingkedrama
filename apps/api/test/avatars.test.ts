import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import sharp from 'sharp';
import { pool, query } from '@shortvideo/database';
import { closeRuntime, connectRuntime, digest } from '@shortvideo/runtime';
import { maxAvatarBytes } from '@shortvideo/contracts';
import { createApp } from '../src/app';

test('avatars are shared by App and creator sessions and replaced atomically', async () => {
  const users: string[] = [];
  const ip = 'avatar-test:' + randomUUID();
  let code = '';
  const app = createApp({
    delivery: {
      async send(_kind, _email, value) {
        code = value;
      },
    },
  });
  const auth = '/api/v1/auth/';
  const web = '/api/v1/creator/web/';
  const images = '/api/v1/avatars/';

  function call(path: string, token?: string, body?: FormData | object) {
    const headers = new Headers(
      token ? { Authorization: 'Bearer ' + token } : {},
    );
    if (body && !(body instanceof FormData))
      headers.set('Content-Type', 'application/json');
    return app.fetch(
      new Request('http://avatars.local' + path, {
        method: body ? 'POST' : 'GET',
        headers,
        ...(body
          ? { body: body instanceof FormData ? body : JSON.stringify(body) }
          : {}),
      }),
      { remoteAddress: ip },
    );
  }
  function upload(bytes: Uint8Array, extra = false) {
    const form = new FormData();
    form.set(
      'avatar',
      new Blob([new Uint8Array(bytes)], { type: 'image/png' }),
      'avatar.png',
    );
    if (extra) form.set('userId', users[1] ?? 'other');
    return form;
  }
  async function createUser(creator = false) {
    const id = randomUUID();
    await query(
      "INSERT INTO users(id,account_kind,creator_enabled) VALUES($1,'registered',$2)",
      [id, creator],
    );
    users.push(id);
    return id;
  }
  async function session(id: string, prefix = '') {
    const token = prefix + randomBytes(32).toString('hex');
    await query(
      `INSERT INTO user_sessions(user_id,access_hash,refresh_hash,label,access_expires_at,expires_at)
      VALUES($1,$2,$3,'Avatar test',now()+interval '15 minutes',now()+interval '1 hour')`,
      [id, digest(token), digest(randomUUID())],
    );
    return token;
  }
  const makeImage = (background: string) =>
    sharp({ create: { width: 520, height: 420, channels: 3, background } })
      .png({ compressionLevel: 0 })
      .toBuffer();

  await connectRuntime();
  try {
    const owner = await createUser(true);
    const email = owner + '@example.test';
    await query(
      "INSERT INTO user_identities(user_id,kind,identifier) VALUES($1,'email',$2)",
      [owner, email],
    );
    const other = await createUser();
    const appToken = await session(owner);
    const webToken = await session(owner, 'ykcw.');
    const otherToken = await session(other);
    const otherWebToken = await session(other, 'ykcw.');
    const first = await makeImage('#ee5599');
    const second = await makeImage('#224466');
    assert.ok(first.length > 512 * 1024);

    assert.equal(
      (await call(auth + 'avatar', undefined, upload(first))).status,
      401,
    );
    assert.equal(
      (await call(auth + 'avatar', webToken, upload(first))).status,
      401,
    );
    assert.equal(
      (await call(web + 'avatar', appToken, upload(first))).status,
      401,
    );
    assert.equal(
      (await call(web + 'avatar', otherWebToken, upload(first))).status,
      403,
    );
    assert.equal(
      (await (await call(auth + 'profile', appToken)).json()).avatarId,
      null,
    );
    assert.equal(
      (await call(auth + 'avatar', appToken, upload(first, true))).status,
      400,
    );
    assert.equal(
      (await call(auth + 'avatar', appToken, upload(Buffer.from('<svg/>'))))
        .status,
      400,
    );
    assert.equal(
      (
        await call(
          auth + 'avatar',
          appToken,
          upload(new Uint8Array(maxAvatarBytes + 1)),
        )
      ).status,
      413,
    );

    const result = await call(auth + 'avatar', appToken, upload(first));
    assert.equal(result.status, 200);
    const { avatarId } = await result.json();
    const picture = await call(images + avatarId);
    assert.equal(picture.status, 200);
    assert.equal(picture.headers.get('Content-Type'), 'image/webp');
    assert.equal(picture.headers.get('Cache-Control'), 'no-store');
    const info = await sharp(await picture.arrayBuffer()).metadata();
    assert.deepEqual(
      [info.format, info.width, info.height],
      ['webp', 256, 256],
    );
    assert.equal(
      (await (await call(web + 'session', webToken)).json()).avatarId,
      avatarId,
    );
    assert.equal(
      (await (await call('/api/v1/community/creators/' + owner)).json())
        .avatarId,
      avatarId,
    );
    const repeated = await call(auth + 'avatar', appToken, upload(first));
    assert.equal((await repeated.json()).avatarId, avatarId);

    const replaced = await call(web + 'avatar', webToken, upload(second));
    assert.equal(replaced.status, 200);
    const { avatarId: updated } = await replaced.json();
    assert.notEqual(updated, avatarId);
    assert.equal((await call(images + avatarId)).status, 404);
    assert.equal(
      (await (await call(auth + 'profile', appToken)).json()).avatarId,
      updated,
    );
    assert.equal(
      (await (await call(auth + 'profile', otherToken)).json()).avatarId,
      null,
    );

    await query('UPDATE users SET creator_enabled=false WHERE id=$1', [owner]);
    assert.equal(
      (await call(web + 'avatar', webToken, upload(first))).status,
      403,
    );
    const challenge = await call(auth + 'challenges', appToken, {
      kind: 'email',
      identifier: email,
      purpose: 'close',
    });
    assert.equal(challenge.status, 200);
    const { challengeId } = await challenge.json();
    const closed = await call(auth + 'close', appToken, { challengeId, code });
    assert.equal(closed.status, 200);
    assert.equal((await call(images + updated)).status, 404);
    assert.equal(
      (await call(auth + 'avatar', appToken, upload(first))).status,
      401,
    );
    const [row] = await query(
      'SELECT avatar_id,avatar_image FROM users WHERE id=$1',
      [owner],
    );
    assert.deepEqual(row, { avatar_id: null, avatar_image: null });
  } finally {
    await query('DELETE FROM users WHERE id=ANY($1::uuid[])', [users]);
    await Promise.all([pool.end(), closeRuntime()]);
  }
});
