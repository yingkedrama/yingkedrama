import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { pool, query } from '@shortvideo/database';
import { closeRuntime, connectRuntime, digest, env } from '@shortvideo/runtime';
import type {
  CpResult,
  CpVoteReceipt,
  RankingItem,
} from '@shortvideo/contracts';
import { createApp } from '../src/app';
import { initializeAuth, login, logout } from '../src/services/auth';
import { currentCpMonth } from '../src/repositories/cp-ranking';

test('CP votes, score adjustments, cast and monthly prize snapshot use the same totals', async () => {
  await connectRuntime();
  const app = createApp({ gateways: {} });
  await initializeAuth();
  const admin = await login(
    env.ADMIN_USERNAME,
    env.ADMIN_PASSWORD,
    'cp-ranking-test',
  );
  const ids = Array.from({ length: 6 }, () => randomUUID());
  const [dramaA, dramaB, asset, user, first, second] = ids as [
    string,
    string,
    string,
    string,
    string,
    string,
  ];
  const access = randomBytes(32).toString('hex');
  const realMonth = await currentCpMonth();
  const past = '2001-01';
  const date = past + '-01';
  const api = '/api/v1/community';
  const manager = '/admin/api/v1/cp-rankings';
  async function call<T>(
    path: string,
    status = 200,
    method = 'GET',
    body?: unknown,
    authorized = true,
  ) {
    const headers = new Headers({
      'Content-Type': 'application/json',
      origin: env.ADMIN_ORIGIN,
    });
    if (authorized) {
      headers.set('Authorization', 'Bearer ' + access);
      headers.set('Cookie', 'yk_admin=' + admin.token);
      headers.set('X-CSRF-Token', admin.session.csrfToken);
    }
    const response = await app.fetch(
      new Request('http://local.test' + path, {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      { remoteAddress: '198.51.100.74' },
    );
    const parsed =
      response.status === 204 ? await response.text() : await response.json();
    assert.equal(response.status, status, JSON.stringify(parsed));
    return parsed as T;
  }
  try {
    assert.equal(
      await call(api + '/cp-rankings/result?month=' + past, 204),
      '',
    );
    await query("INSERT INTO users(id,account_kind) VALUES($1,'registered')", [
      user,
    ]);
    await query(
      "INSERT INTO user_sessions(user_id,access_hash,refresh_hash,label,access_expires_at,expires_at) VALUES($1,$2,$3,'CP test',now()+interval '5 minutes',now()+interval '10 minutes')",
      [user, digest(access), digest(randomUUID())],
    );
    await query(
      'INSERT INTO rainbow_circle_balances(user_id,balance) VALUES($1,5)',
      [user],
    );
    await query(
      "INSERT INTO operation_assets(id,source,bucket,object_key,mime_type,size_bytes,width,height,sha256,created_by_actor) VALUES($1,'generated','fixture-covers',$2,'image/png',100,100,100,repeat('a',64),'test')",
      [asset, asset + '.png'],
    );
    await query(
      "INSERT INTO dramas(id,title,status,published_at,cover_asset_id,cp_name) VALUES($1,'A','published',now(),$3,'CP A'),($2,'B','published',now(),$3,'CP B')",
      [dramaA, dramaB, asset],
    );

    await call('/admin/api/v1/dramas/' + dramaA, 200, 'PATCH', {
      title: 'A',
      summary: '剧情简介',
      categoryId: null,
      coverAssetId: asset,
      rowVersion: '1',
      cast: [
        {
          id: first,
          introduction: '  独自追查旧案的记者。 ',
          relatedDramaIds: [dramaB],
          characterName: '角色甲',
          imageAssetId: asset,
        },
        {
          id: second,
          characterName: '角色乙',
          imageAssetId: asset,
        },
      ],
    });
    await call(manager + '/entries/' + dramaA, 200, 'PATCH', {
      name: 'CP A',
      enabled: true,
      firstCastId: first,
      secondCastId: second,
      rowVersion: '2',
    });
    const detail = await call<{
      cast: {
        characterName: string;
        introduction: string;
        relatedDramas: { id: string; title: string }[];
        imageUrl: string;
      }[];
    }>('/api/v1/dramas/' + dramaA);
    assert.equal(detail.cast[0]?.characterName, '角色甲');
    assert.equal(detail.cast[0]?.introduction, '独自追查旧案的记者。');
    assert.deepEqual(detail.cast[0]?.relatedDramas, [
      { id: dramaB, title: 'B' },
    ]);
    assert.deepEqual(detail.cast[1]?.relatedDramas, []);
    assert.equal(detail.cast[1]?.introduction, '');
    assert.ok(!Object.hasOwn(detail.cast[0], 'actorName'));
    assert.ok(!Object.hasOwn(detail.cast[0], 'imageAssetId'));
    await query("UPDATE dramas SET status='offline' WHERE id=$1", [dramaB]);
    const hidden = await call<typeof detail>('/api/v1/dramas/' + dramaA);
    assert.deepEqual(hidden.cast[0]?.relatedDramas, []);
    const editor = await call<typeof detail>('/admin/api/v1/dramas/' + dramaA);
    assert.deepEqual(editor.cast[0]?.relatedDramas, [
      { id: dramaB, title: 'B' },
    ]);
    await query("UPDATE dramas SET status='published' WHERE id=$1", [dramaB]);
    assert.ok(detail.cast[0]?.imageUrl);

    const vote = { month: realMonth, clientId: randomUUID(), circles: 3 };
    const votes = api + '/cp-rankings/' + dramaA + '/votes';
    await call(votes, 401, 'POST', vote, false);
    await call(votes, 409, 'POST', { ...vote, month: past });
    const [one, two] = await Promise.all([
      call<CpVoteReceipt>(votes, 201, 'POST', vote),
      call<CpVoteReceipt>(votes, 201, 'POST', vote),
    ]);
    assert.deepEqual(one, two);
    assert.equal(one.balance, 2);
    assert.equal(one.score, 3);
    await call(votes, 409, 'POST', { ...vote, circles: 1 });
    await call(votes, 409, 'POST', { ...vote, clientId: randomUUID() });
    const ledger = await call<{
      balance: number;
      items: { label: string; delta: number }[];
    }>(api + '/circles');
    assert.equal(ledger.balance, 2);
    assert.ok(
      ledger.items.some(
        (item) => item.label.includes('CP 打榜') && item.delta === -3,
      ),
    );

    const adjust = manager + '/' + realMonth + '/entries/' + dramaB;
    const preview = await call<{ rank: number }>(
      adjust + '/preview?score=100000',
    );
    assert.equal(preview.rank, 1);
    await call(adjust + '/score', 200, 'PATCH', {
      score: 100000,
      rowVersion: '0',
      reason: '调序验证',
    });
    await call(adjust + '/score', 409, 'PATCH', {
      score: 8,
      rowVersion: '0',
      reason: '过期表单',
    });
    const ranks = await call<RankingItem[]>(api + '/rankings/cp');
    assert.ok(
      ranks.findIndex((item) => item.id === dramaB) <
        ranks.findIndex((item) => item.id === dramaA),
    );
    assert.equal(
      ranks.find((item) => item.id === dramaA)?.cpAvatars?.length,
      2,
    );

    await query(
      'INSERT INTO cp_month_scores(month,drama_id,user_circles,score) VALUES($1,$2,9,9),($1,$3,3,3)',
      [date, dramaA, dramaB],
    );
    const pastAdjust = manager + '/' + past + '/entries/' + dramaB + '/score';
    await call(pastAdjust, 200, 'PATCH', {
      score: 12,
      rowVersion: '1',
      reason: '前期核定调整',
    });
    const settled = await call<CpResult>(
      manager + '/' + past + '/settle',
      200,
      'POST',
    );
    assert.equal(settled.winners[0]?.dramaId, dramaB);
    assert.equal(settled.winners[0]?.cashMinor, 300_000);
    assert.equal(settled.winners[1]?.dramaId, dramaA);
    assert.equal(settled.winners[1]?.banner, true);
    assert.deepEqual(
      await call(manager + '/' + past + '/settle', 200, 'POST'),
      settled,
    );
    assert.deepEqual(
      await call(api + '/cp-rankings/result?month=' + past),
      settled,
    );
    await call(pastAdjust, 409, 'PATCH', {
      score: 15,
      rowVersion: '2',
      reason: '已核定',
    });
    await call(manager + '/' + realMonth + '/settle', 409, 'POST');
  } finally {
    await query(
      'DELETE FROM admin_audit_logs WHERE resource_id=ANY($1::text[])',
      [[dramaA, dramaB, past]],
    );
    await query('DELETE FROM cp_month_results WHERE month=$1', [date]);
    await query('DELETE FROM cp_votes WHERE user_id=$1', [user]);
    await query(
      'DELETE FROM cp_score_adjustments WHERE drama_id=ANY($1::uuid[])',
      [[dramaA, dramaB]],
    );
    await query('DELETE FROM cp_month_scores WHERE drama_id=ANY($1::uuid[])', [
      [dramaA, dramaB],
    ]);
    await query('DELETE FROM dramas WHERE id=ANY($1::uuid[])', [
      [dramaA, dramaB],
    ]);
    await query('DELETE FROM operation_assets WHERE id=$1', [asset]);
    await query('DELETE FROM users WHERE id=$1', [user]);
    await logout(admin.token);
    await Promise.all([pool.end(), closeRuntime()]);
  }
});
