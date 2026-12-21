import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { AdminUser, Page, UserTokens } from '@shortvideo/contracts';
import { pool, query, transaction } from '@shortvideo/database';
import { closeRuntime, connectRuntime, env } from '@shortvideo/runtime';
import { createApp } from '../src/app';
import {
  hashPassword,
  initializeAuth,
  login,
  logout,
} from '../src/services/auth';

test('admin accounts require verified email to sign in and preserve orders on closure', async () => {
  const path = '/admin/api/v1/commerce/users';
  const suffix = randomUUID();
  const displayName = '用户-' + suffix;
  const email = `test+${suffix}@long-email-for-account-management.example.test`;
  const password = 'example-test-password';
  const operatorId = randomUUID();
  const dramaId = randomUUID();
  const productId = randomUUID();
  const priceId = randomUUID();
  const orderId = randomUUID();
  const users: string[] = [];
  const adminTokens: string[] = [];
  let deliveredCode = '';
  const app = createApp({
    delivery: {
      async send(_kind, identifier, code) {
        assert.equal(identifier, email);
        deliveredCode = code;
      },
    },
  });
  const request = (url: string, init?: RequestInit) =>
    app.request(url, init, { remoteAddress: suffix });
  const json = (body: object) => JSON.stringify(body);
  const accountSearch = (value: string, headers: HeadersInit) =>
    request(`${path}/search`, {
      method: 'POST',
      headers,
      body: json({ q: value }),
    });

  await connectRuntime();
  try {
    await initializeAuth();
    const operatorName = 'users-' + suffix;
    await query(
      'INSERT INTO admin_users(id,username,password_hash) VALUES($1,$2,$3)',
      [operatorId, operatorName, await hashPassword(password)],
    );
    const operator = await login(operatorName, password, suffix);
    const admin = await login(env.ADMIN_USERNAME, env.ADMIN_PASSWORD, suffix);
    adminTokens.push(operator.token, admin.token);
    function adminHeaders(session: typeof admin) {
      return {
        cookie: 'yk_admin=' + session.token,
        'x-csrf-token': session.session.csrfToken,
        'Content-Type': 'application/json',
        Origin: env.ADMIN_ORIGIN,
      };
    }
    const input = { displayName, email: ` ${email.toUpperCase()} ` };
    assert.equal((await request(path)).status, 401);
    assert.equal(
      (await accountSearch(email, adminHeaders(operator))).status,
      403,
    );
    assert.equal(
      (
        await request(path, {
          method: 'POST',
          headers: adminHeaders(operator),
          body: json(input),
        })
      ).status,
      403,
    );
    const headers = adminHeaders(admin);
    const create = { method: 'POST', headers, body: json(input) };
    const created = await Promise.all([
      request(path, create),
      request(path, create),
    ]);
    assert.deepEqual(created.map((r) => r.status).sort(), [201, 409]);
    const responses = await Promise.all(created.map((r) => r.json()));
    const { id } = responses[created.findIndex((r) => r.status === 201)] as {
      id: string;
    };
    users.push(id);
    assert.equal(
      responses[created.findIndex((r) => r.status === 409)].error.code,
      'EMAIL_IN_USE',
    );
    assert.equal(deliveredCode, '');

    async function search(value: string) {
      const response = await accountSearch(value, headers);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('Cache-Control'), 'no-store');
      return ((await response.json()) as Page<AdminUser>).items;
    }
    const [user] = await search(input.email);
    assert.ok(user);
    assert.deepEqual(user, {
      id,
      displayName,
      email,
      emailVerified: false,
      status: 'active',
      creatorEnabled: false,
      createdAt: user.createdAt,
    });
    assert.equal((await search(displayName))[0]?.id, id);
    assert.equal((await search(id))[0]?.id, id);

    const auth = (route: string, body: object) =>
      request('/api/v1/auth/' + route, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: json(body),
      });
    assert.equal((await auth('login', { email, password })).status, 401);
    const challenge = await auth('challenges', {
      kind: 'email',
      identifier: email,
      purpose: 'reset',
    });
    assert.equal(challenge.status, 200);
    const { challengeId } = (await challenge.json()) as { challengeId: string };
    assert.equal(
      (await auth('reset', { challengeId, code: deliveredCode, password }))
        .status,
      200,
    );
    const signedIn = await auth('login', { email, password });
    assert.equal(signedIn.status, 200);
    const tokens = (await signedIn.json()) as UserTokens;
    assert.equal(tokens.user.id, id);
    assert.equal((await search(email))[0]?.emailVerified, true);

    const close = { method: 'POST', headers };
    const closePath = `${path}/${id}/close`;
    assert.equal(
      (await request(closePath, { ...close, headers: adminHeaders(operator) }))
        .status,
      403,
    );
    assert.equal(
      (
        await request(closePath, {
          ...close,
          headers: { ...headers, 'x-csrf-token': '' },
        })
      ).status,
      403,
    );
    await transaction(async (db) => {
      await db.query('INSERT INTO dramas(id,title) VALUES($1,$2)', [
        dramaId,
        suffix,
      ]);
      await db.query(
        "INSERT INTO commerce_products(id,kind,drama_id) VALUES($1,'drama',$2)",
        [productId, dramaId],
      );
      await db.query(
        "INSERT INTO product_prices(id,product_id,amount_minor,currency) VALUES($1,$2,100,'USD')",
        [priceId, productId],
      );
      await db.query(
        `INSERT INTO purchase_orders(id,user_id,product_id,price_id,method,amount_minor,currency,snapshot,idempotency_key,request_hash)
         VALUES($1,$2,$3,$4,'stripe',100,'USD','{}',$1,repeat('a',64))`,
        [orderId, id, productId, priceId],
      );
    });
    const rejected = await request(closePath, close);
    assert.equal(rejected.status, 409);
    assert.equal((await rejected.json()).error.code, 'ORDER_PENDING');
    const profile = (accessToken: string) =>
      request('/api/v1/auth/profile', {
        headers: { Authorization: 'Bearer ' + accessToken },
      });
    assert.equal((await profile(tokens.accessToken)).status, 200);

    await query("UPDATE purchase_orders SET status='cancelled' WHERE id=$1", [
      orderId,
    ]);
    assert.equal(
      (
        await request(`${path}/${id}/creator`, {
          method: 'PUT',
          headers,
          body: json({ enabled: true }),
        })
      ).status,
      200,
    );
    const setStatus = (status: 'active' | 'disabled') =>
      request(`${path}/${id}`, {
        method: 'PUT',
        headers,
        body: json({ status }),
      });
    assert.equal((await setStatus('disabled')).status, 200);
    assert.equal((await profile(tokens.accessToken)).status, 401);
    assert.equal((await setStatus('active')).status, 200);
    const signedInAgain = await auth('login', { email, password });
    assert.equal(signedInAgain.status, 200);
    const freshTokens = (await signedInAgain.json()) as UserTokens;
    assert.equal((await profile(freshTokens.accessToken)).status, 200);
    const closed = await Promise.all([
      request(closePath, close),
      request(closePath, close),
    ]);
    assert.deepEqual(
      closed.map((r) => r.status),
      [200, 200],
    );
    assert.equal((await profile(freshTokens.accessToken)).status, 401);
    assert.equal((await setStatus('active')).status, 409);
    assert.deepEqual(await search(email), []);
    const [closedUser] = await search(id);
    assert.equal(closedUser?.status, 'closed');
    assert.equal(closedUser.email, null);
    assert.equal(closedUser.creatorEnabled, false);
    assert.deepEqual(
      await query('SELECT user_id,status FROM purchase_orders WHERE id=$1', [
        orderId,
      ]),
      [{ user_id: id, status: 'cancelled' }],
    );
    assert.deepEqual(
      await query(
        "SELECT action,changes FROM admin_audit_logs WHERE resource_id=$1 AND action IN ('user.create','user.close') ORDER BY created_at",
        [id],
      ),
      [
        { action: 'user.create', changes: {} },
        { action: 'user.close', changes: {} },
      ],
    );
    const recreated = await request(path, create);
    assert.equal(recreated.status, 201);
    const replacement = (await recreated.json()) as { id: string };
    users.push(replacement.id);
    assert.notEqual(replacement.id, id);
    assert.equal(
      (
        await request(`${path}/${replacement.id}`, {
          method: 'PUT',
          headers,
          body: json({ status: 'disabled' }),
        })
      ).status,
      200,
    );
    assert.equal(
      (await request(`${path}/${replacement.id}/close`, close)).status,
      200,
    );
  } finally {
    await query('DELETE FROM purchase_orders WHERE id=$1', [orderId]);
    await query('DELETE FROM product_prices WHERE id=$1', [priceId]);
    await query('DELETE FROM commerce_products WHERE id=$1', [productId]);
    await query('DELETE FROM dramas WHERE id=$1', [dramaId]);
    await query('DELETE FROM identity_challenges WHERE identifier=$1', [email]);
    await query(
      'DELETE FROM admin_audit_logs WHERE resource_id=ANY($1::text[])',
      [users],
    );
    await query('DELETE FROM users WHERE id=ANY($1::uuid[])', [users]);
    await query('DELETE FROM admin_users WHERE id=$1', [operatorId]);
    await Promise.all(adminTokens.map(logout));
    await closeRuntime();
    await pool.end();
  }
});
