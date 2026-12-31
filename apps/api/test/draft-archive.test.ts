import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { pool, query, transaction } from '@shortvideo/database';
import { connectRuntime, closeRuntime, digest, env } from '@shortvideo/runtime';
import { createApp } from '../src/app';
import {
  initializeAuth,
  login,
  logout,
  hashPassword,
} from '../src/services/auth';

test('draft archive and recovery preserve episodes and keep CP history separate', async () => {
  await connectRuntime();
  await initializeAuth();
  const app = createApp({ gateways: {} });
  const admin = await login(
    env.ADMIN_USERNAME,
    env.ADMIN_PASSWORD,
    'draft-admin',
  );
  const owner = randomUUID(),
    other = randomUUID(),
    draft = randomUUID(),
    operator = randomUUID();
  const episode = randomUUID(),
    removed = randomUUID(),
    upload = randomUUID();
  const published = randomUUID(),
    disabled = randomUUID(),
    offline = randomUUID(),
    asset = randomUUID();
  const ids = [draft, published, disabled, offline];
  const product = randomUUID(),
    price = randomUUID();
  const token = 'ykcw.' + randomUUID().replaceAll('-', '').repeat(2);
  const otherToken = 'ykcw.' + randomUUID().replaceAll('-', '').repeat(2);
  const base = '/admin/api/v1/dramas',
    studio = '/api/v1/creator/studio/dramas';
  const cp = '/admin/api/v1/cp-rankings?q=' + draft;
  const input = { rowVersion: '1', episodeCount: 1 };
  const password = randomUUID();
  let limited: typeof admin | undefined;
  async function call(
    path: string,
    status: number | null = 200,
    body?: object,
    actor: typeof admin | string = admin,
    key = randomUUID(),
  ) {
    const response = await app.request(path, {
      method: body ? 'POST' : 'GET',
      headers: {
        'content-type': 'application/json',
        'idempotency-key': key,
        ...(typeof actor === 'string'
          ? { authorization: 'Bearer ' + actor }
          : {
              cookie: 'yk_admin=' + actor.token,
              origin: env.ADMIN_ORIGIN,
              'x-csrf-token': actor.session.csrfToken,
            }),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const result = (await response.json()) as {
      items: { id: string; episodeCount: number }[];
      rowVersion: string;
      error: { code: string };
    };
    if (status !== null)
      assert.equal(
        response.status,
        status,
        path + ' ' + JSON.stringify(result),
      );
    return { ...result, status: response.status };
  }
  try {
    await query(
      'INSERT INTO admin_users(id,username,password_hash) VALUES($1,$2,$3)',
      [operator, 'draft-' + operator, await hashPassword(password)],
    );
    await query(
      "INSERT INTO admin_user_permissions(admin_user_id,permission) VALUES($1,'media:upload')",
      [operator],
    );
    limited = await login('draft-' + operator, password, 'draft-limited');
    for (const [id, access] of [
      [owner, token],
      [other, otherToken],
    ] as const) {
      await query(
        "INSERT INTO users(id,account_kind,creator_enabled) VALUES($1,'registered',true)",
        [id],
      );
      await query(
        "INSERT INTO user_sessions(user_id,access_hash,refresh_hash,label,access_expires_at,expires_at) VALUES($1,$2,$3,'studio',now()+interval '1 hour',now()+interval '1 hour')",
        [id, digest(access), digest(randomUUID())],
      );
    }
    await query(
      "INSERT INTO operation_assets(id,source,bucket,object_key,mime_type,size_bytes,width,height,sha256,created_by_actor) VALUES($1,'generated','fixture-covers',$2,'image/png',100,100,100,repeat('a',64),'test')",
      [asset, asset],
    );
    await query(
      `INSERT INTO dramas(id,title,cp_name,creator_user_id,creator_bound_at) VALUES($1,$2,'测试 CP',$3,now())`,
      [draft, draft, owner],
    );
    await query(
      `INSERT INTO dramas(id,title,status,published_at,cover_asset_id,cp_name,cp_enabled) VALUES
      ($1,$4,'published',now(),$5,'甲',true),($2,$4,'published',now(),$5,'乙',false),($3,$4,'offline',now(),$5,'丙',true)`,
      [published, disabled, offline, draft + '-other', asset],
    );
    await query(
      "INSERT INTO cp_month_scores(month,drama_id,score) VALUES('2002-01-01',$1,5)",
      [offline],
    );
    await query(
      `INSERT INTO episodes(id,drama_id,episode_no,title,status,deleted_at) VALUES($1,$3,1,'保留','review',NULL),($2,$3,1,'已删除','offline',now())`,
      [episode, removed, draft],
    );
    for (const [filter, expected] of [
      ['', [published, disabled]],
      ['&filter=enabled', [published]],
      ['&filter=disabled', [disabled]],
      ['&filter=history&month=2002-01', [offline]],
    ] as const) {
      assert.deepEqual(
        (await call(cp + filter)).items.map((row) => row.id).sort(),
        [...expected].sort(),
      );
    }
    await call(cp + '&filter=invalid', 400);
    const archive = '/' + draft + '/archive',
      recover = '/' + draft + '/recover';
    await call(studio + archive, 404, input, otherToken);
    await call(base + archive, 403, input, limited);
    await call(base + '?view=recycle', 403, undefined, limited);
    for (const id of [published, offline])
      await call(base + '/' + id + '/archive', 409, {
        ...input,
        episodeCount: 0,
      });
    await call(base + archive, 409, { ...input, rowVersion: '2' });
    await call(base + archive, 409, { ...input, episodeCount: 0 });
    await query(
      "INSERT INTO cp_month_scores(month,drama_id) VALUES('2002-01-01',$1)",
      [draft],
    );
    assert.equal(
      (await call(base + archive, 409, input)).error.code,
      'DRAFT_HAS_HISTORY',
    );
    await query('DELETE FROM cp_month_scores WHERE drama_id=$1', [draft]);
    await query(
      `INSERT INTO upload_sessions(id,kind,episode_id,bucket,object_key,expected_bytes,created_by_actor,expires_at) VALUES($1,'video',$2,'draft-test',$3,100,'test',now()+interval '1 hour')`,
      [upload, episode, upload],
    );
    assert.equal(
      (await call(studio + archive, 409, input, token)).error.code,
      'DRAFT_MEDIA_BUSY',
    );
    await query("UPDATE upload_sessions SET status='failed' WHERE id=$1", [
      upload,
    ]);
    await query(
      "INSERT INTO commerce_products(id,kind,drama_id) VALUES($1,'drama',$2)",
      [product, draft],
    );
    await query(
      "INSERT INTO product_prices(id,product_id,amount_minor,currency) VALUES($1,$2,100,'CNY')",
      [price, product],
    );
    await query(
      `INSERT INTO purchase_orders(user_id,product_id,price_id,method,amount_minor,currency,snapshot,idempotency_key,request_hash)
      VALUES($1,$2,$3,'stripe',100,'CNY','{}',$4,repeat('a',64))`,
      [owner, product, price, randomUUID()],
    );
    assert.equal(
      (await call(base + archive, 409, input)).error.code,
      'DRAFT_HAS_HISTORY',
    );
    await query('DELETE FROM purchase_orders WHERE product_id=$1', [product]);
    const key = randomUUID();
    const first = await call(studio + archive, 200, input, token, key);
    assert.equal(first.rowVersion, '2');
    assert.deepEqual(
      await call(studio + archive, 200, input, token, key),
      first,
    );
    await call(base + '/' + draft, 404);
    await call(studio + '/' + draft, 404, undefined, token);
    assert.equal(
      (await call(studio + '?q=' + draft, 200, undefined, token)).items.length,
      0,
    );
    assert.equal(
      (await call(base + '?status=draft&q=' + draft)).items.length,
      0,
    );
    const bin = await call(base + '?view=recycle&q=' + draft);
    assert.equal(bin.items[0]?.id, draft);
    assert.equal(bin.items[0]?.episodeCount, 1);
    await call(base + '/' + draft + '/episodes/batch', 404, {
      titles: ['新分集'],
    });
    const restore = { ...input, rowVersion: first.rowVersion };
    await call(base + recover, 403, restore, limited);
    await call(base + recover, 409, input);
    await call(base + recover, 200, restore);
    await call(studio + '/' + draft, 200, undefined, token);
    assert.deepEqual(
      await query(
        'SELECT id,status FROM episodes WHERE drama_id=$1 AND deleted_at IS NULL',
        [draft],
      ),
      [{ id: episode, status: 'review' }],
    );
    const concurrent = await Promise.all([
      call(base + archive, null, { ...input, rowVersion: '3' }),
      call(base + archive, null, { ...input, rowVersion: '3' }),
    ]);
    assert.deepEqual(concurrent.map((row) => row.status).sort(), [200, 409]);
    assert.equal(
      concurrent.find((row) => row.status === 409)?.error.code,
      'VERSION_CONFLICT',
    );
    assert.equal(
      (
        await query(
          'SELECT action FROM admin_audit_logs WHERE resource_id=$1',
          [draft],
        )
      ).length,
      3,
    );
  } finally {
    if (limited) await logout(limited.token);
    await logout(admin.token);
    await transaction(async (db) => {
      await db.query(
        'DELETE FROM admin_audit_logs WHERE resource_id=$1 OR admin_user_id=$2',
        [draft, operator],
      );
      await db.query(
        'DELETE FROM admin_user_permissions WHERE admin_user_id=$1',
        [operator],
      );
      await db.query('DELETE FROM admin_users WHERE id=$1', [operator]);
      await db.query(
        'DELETE FROM idempotency_records WHERE scope=ANY($1::text[])',
        [['drama.archive:' + draft, 'drama.recover:' + draft]],
      );
      await db.query(
        'DELETE FROM cp_month_scores WHERE drama_id=ANY($1::uuid[])',
        [ids],
      );
      await db.query('DELETE FROM purchase_orders WHERE product_id=$1', [
        product,
      ]);
      await db.query('DELETE FROM product_prices WHERE product_id=$1', [
        product,
      ]);
      await db.query('DELETE FROM commerce_products WHERE id=$1', [product]);
      await db.query('DELETE FROM upload_sessions WHERE id=$1', [upload]);
      await db.query('DELETE FROM episodes WHERE drama_id=$1', [draft]);
      await db.query('DELETE FROM dramas WHERE id=ANY($1::uuid[])', [ids]);
      await db.query('DELETE FROM operation_assets WHERE id=$1', [asset]);
      await db.query('DELETE FROM users WHERE id=ANY($1::uuid[])', [
        [owner, other],
      ]);
    });
    await Promise.all([pool.end(), closeRuntime()]);
  }
});
