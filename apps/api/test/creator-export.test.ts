import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { query, pool } from '@shortvideo/database';
import { digest, connectRuntime, closeRuntime } from '@shortvideo/runtime';
import type { CreatorExport } from '@shortvideo/contracts';
import { createApp } from '../src/app';

test('creator web export reads every page, rejects arbitrary scopes and honors revocation', async () => {
  await connectRuntime();
  const app = createApp();
  const owner = randomUUID(),
    other = randomUUID();
  const token = 'ykcw.' + randomUUID().replaceAll('-', '').repeat(2);
  const call = (params: string, credential = token) =>
    app.request('/api/v1/creator/export?' + params, {
      headers: { authorization: 'Bearer ' + credential },
    });
  try {
    await query(
      "INSERT INTO users(id,account_kind,creator_enabled) VALUES($1,'registered',true),($2,'registered',true)",
      [owner, other],
    );
    await query(
      `INSERT INTO user_sessions(user_id,access_hash,refresh_hash,label,access_expires_at,expires_at)
      VALUES($1,$2,$3,'creator-export',now()+interval '1 hour',now()+interval '1 hour')`,
      [owner, digest(token), digest(randomUUID())],
    );
    assert.equal((await call('days=7')).status, 404);
    assert.equal((await call('days=7&userId=' + other)).status, 400);
    assert.equal((await call('days=30&cursor=' + owner)).status, 400);
    assert.equal((await call('days=365')).status, 400);
    assert.equal((await call('days=7', '')).status, 401);
    await query(
      `INSERT INTO dramas(title,creator_user_id,creator_bound_at)
      SELECT '作品'||i, CASE WHEN i=204 THEN $2::uuid ELSE $1::uuid END,now()
      FROM generate_series(1,204) i`,
      [owner, other],
    );
    const result = await call('days=30');
    assert.equal(result.status, 200);
    assert.equal(result.headers.get('cache-control'), 'no-store');
    const data = (await result.json()) as CreatorExport;
    assert.equal(data.overview.workCount, 203);
    assert.equal(data.overview.salesDays.length, 30);
    assert.equal(data.works.length, 203);
    assert.equal(new Set(data.works.map((work) => work.id)).size, 203);
    assert.ok(
      data.works.every(
        (work) =>
          work.title !== '作品204' &&
          !('cover' in work) &&
          !('boundAt' in work),
      ),
    );
    await query('UPDATE users SET creator_enabled=false WHERE id=$1', [owner]);
    assert.equal((await call('days=7')).status, 403);
  } finally {
    await query('DELETE FROM dramas WHERE creator_user_id=ANY($1::uuid[])', [
      [owner, other],
    ]);
    await query('DELETE FROM user_sessions WHERE user_id=$1', [owner]);
    await query('DELETE FROM users WHERE id=ANY($1::uuid[])', [[owner, other]]);
    await closeRuntime();
    await pool.end();
  }
});
