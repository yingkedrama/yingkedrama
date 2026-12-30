import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { pool, query, transaction } from '@shortvideo/database';
import { closeRuntime, connectRuntime, digest } from '@shortvideo/runtime';
import { castInput } from '@shortvideo/contracts';
import type { CreatorDramaDetail, Drama, Page } from '@shortvideo/contracts';
import { createApp } from '../src/app';
import { saveDramaCast } from '../src/services/drama-cast';

test('a character needs only a name, with bounded introduction and unique links', () => {
  const role = { id: randomUUID(), characterName: '  林澈  ' };
  assert.deepEqual(castInput.parse([role]), [
    {
      ...role,
      characterName: '林澈',
      introduction: '',
      relatedDramaIds: [],
      imageAssetId: null,
    },
  ]);
  const target = randomUUID();
  for (const invalid of [
    { characterName: '  ' },
    { actorName: '旧字段' },
    { introduction: '长'.repeat(501) },
    { relatedDramaIds: [target, target.toUpperCase()] },
    { relatedDramaIds: Array.from({ length: 11 }, () => randomUUID()) },
  ])
    assert.equal(castInput.safeParse([{ ...role, ...invalid }]).success, false);
});

test('creator search and role links respect ownership, preserve managed links and roll back invalid changes', async () => {
  await connectRuntime();
  const app = createApp({ gateways: {} });
  const owner = randomUUID(),
    source = randomUUID(),
    target = randomUUID(),
    other = randomUUID();
  const token = 'ykcw.' + randomUUID().replaceAll('-', '').repeat(2);
  const drafts = Array.from({ length: 13 }, () => randomUUID())
    .sort()
    .reverse();
  const role = { id: randomUUID(), characterName: '林澈' };
  const partner = { id: randomUUID(), characterName: '云帆' };
  const foreignRole = { id: randomUUID(), characterName: '他剧角色' };
  const headers = {
    authorization: 'Bearer ' + token,
    'content-type': 'application/json',
  };
  const base = '/api/v1/creator/studio/dramas';
  const read = async <T>(suffix: string) => {
    const response = await app.request(base + suffix, { headers });
    assert.equal(response.status, 200);
    return (await response.json()) as T;
  };
  const edit = async (rowVersion: string, cast: object[], status: number) => {
    const response = await app.request(base + '/' + source, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({
        title: '新剧名',
        coverAssetId: null,
        rowVersion,
        cast,
      }),
    });
    assert.equal(response.status, status, await response.text());
  };
  try {
    await transaction(async (db) => {
      await db.query(
        "INSERT INTO users(id,account_kind,creator_enabled) VALUES($1,'registered',true)",
        [owner],
      );
      await db.query(
        "INSERT INTO user_sessions(user_id,access_hash,refresh_hash,label,access_expires_at,expires_at) VALUES($1,$2,$3,'cast test',now()+interval '1 hour',now()+interval '1 hour')",
        [owner, digest(token), digest(randomUUID())],
      );
      await db.query(
        `INSERT INTO dramas(id,title,creator_user_id,creator_bound_at) VALUES
        ($1,'原剧名',$4,now()),($2,'续作',$4,now()),($3,'秘密续作',NULL,NULL)`,
        [source, target, other, owner],
      );
      await db.query(
        `INSERT INTO dramas(id,title,creator_user_id,creator_bound_at)
         SELECT id, '分页剧', $2, now() FROM unnest($1::uuid[]) AS id`,
        [drafts, owner],
      );
      await saveDramaCast(db, other, castInput.parse([foreignRole]));
      await saveDramaCast(
        db,
        source,
        castInput.parse([{ ...role, relatedDramaIds: [other] }, partner]),
      );
      await db.query(
        'UPDATE dramas SET cp_first_cast_id=$2,cp_second_cast_id=$3 WHERE id=$1',
        [source, role.id, partner.id],
      );
    });
    const matches = await read<Page<Drama>>('?q=' + encodeURIComponent('续作'));
    assert.deepEqual(
      matches.items.map((item) => item.id),
      [target],
    );
    const search = '?q=' + encodeURIComponent('分页剧');
    const first = await read<Page<Drama>>(search + '&status=draft');
    assert.deepEqual(
      first.items.map((item) => item.id),
      drafts.slice(0, 12),
    );
    assert.equal(first.nextCursor, drafts[11]);
    const last = await read<Page<Drama>>(
      search + '&status=draft&cursor=' + first.nextCursor,
    );
    assert.deepEqual(
      last.items.map((item) => item.id),
      drafts.slice(12),
    );
    assert.equal(last.nextCursor, null);
    assert.deepEqual((await read<Page<Drama>>('?status=published')).items, []);
    assert.deepEqual(
      (await read<Page<Drama>>('?status=draft&q=续作')).items.map(
        (item) => item.id,
      ),
      [target],
    );
    assert.equal(
      (await app.request(base + '?status=unknown', { headers })).status,
      400,
    );
    const before = await read<CreatorDramaDetail>('/' + source);
    assert.equal(before.drama.cast?.[0]?.managedCount, 1);
    assert.deepEqual(before.drama.cast?.[0]?.relatedDramas, []);
    assert.ok(!JSON.stringify(before).includes(other));
    for (const invalid of [other, source, randomUUID()]) {
      await edit('1', [{ ...role, relatedDramaIds: [invalid] }], 400);
    }
    await edit('1', [foreignRole], 400);
    await transaction(async (db) => {
      await db.query('SELECT id FROM dramas WHERE id=$1 FOR UPDATE', [target]);
      await edit('1', [{ ...role, relatedDramaIds: [target] }], 409);
    });
    assert.equal(
      (await read<CreatorDramaDetail>('/' + source)).drama.title,
      '原剧名',
    );
    await edit(
      '1',
      [partner, { ...role, introduction: '记者', relatedDramaIds: [target] }],
      200,
    );
    await edit('1', [], 409);
    const saved = await read<CreatorDramaDetail>('/' + source);
    assert.deepEqual(
      saved.drama.cast?.map((member) => member.id),
      [partner.id, role.id],
    );
    assert.equal(saved.drama.cast?.[1]?.introduction, '记者');
    assert.deepEqual(saved.drama.cast?.[1]?.relatedDramas, [
      { id: target, title: '续作' },
    ]);
    assert.deepEqual(
      await query(
        'SELECT related_drama_id FROM cast_related_dramas WHERE cast_id=$1 ORDER BY sort_order',
        [role.id],
      ),
      [{ related_drama_id: other }, { related_drama_id: target }],
    );
    assert.deepEqual(
      await query('SELECT cp_first_cast_id FROM dramas WHERE id=$1', [source]),
      [{ cp_first_cast_id: role.id }],
    );
    await assert.rejects(
      query('INSERT INTO cast_related_dramas VALUES ($1,$2,$1,2)', [
        source,
        role.id,
      ]),
      { code: '23514' },
    );
    await edit('2', [partner], 200);
    assert.deepEqual(
      await query('SELECT cast_id FROM cast_related_dramas WHERE cast_id=$1', [
        role.id,
      ]),
      [],
    );
    assert.deepEqual(
      await query(
        'SELECT cp_first_cast_id,cp_second_cast_id FROM dramas WHERE id=$1',
        [source],
      ),
      [{ cp_first_cast_id: null, cp_second_cast_id: null }],
    );
  } finally {
    await query('DELETE FROM admin_audit_logs WHERE creator_user_id=$1', [
      owner,
    ]);
    await query('DELETE FROM dramas WHERE id=ANY($1::uuid[])', [
      [source, target, other, ...drafts],
    ]);
    await query('DELETE FROM users WHERE id=$1', [owner]);
    await Promise.all([pool.end(), closeRuntime()]);
  }
});
