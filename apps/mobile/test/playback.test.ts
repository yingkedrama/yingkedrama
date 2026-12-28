import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PlaybackController } from '../common/playback-controller';
import type { Playback } from '../common/types';
const authorization = (id: string): Playback => ({
  protocol: 'hls',
  renewAfterSeconds: 60,
  url: 'https://media.example/' + id,
  expiresAt: new Date().toISOString(),
  versionId: id,
  episodeId: id,
  durationMs: 10000,
  playbackSessionId: 'session-' + id,
  positionMs: 0,
});
test('late authorization and old video callbacks never replace the selected episode', async () => {
  const resolvers = new Map<string, (p: Playback) => void>(),
    writes: { session: string; sequence: number; position: number }[] = [];
  const controller = new PlaybackController({
    playback: (id) => new Promise((resolve) => resolvers.set(id, resolve)),
    progress: async (session, sequence, position) => {
      writes.push({ session, sequence, position });
    },
  });
  const first = controller.select('first'),
    second = controller.select('second');
  resolvers.get('second')?.(authorization('second'));
  const active = await second;
  assert.ok(active);
  controller.update(active.generation, 4000);
  resolvers.get('first')?.(authorization('first'));
  assert.equal(await first, null);
  assert.equal(controller.active?.episodeId, 'second');
  controller.update(active.generation - 1, 9000);
  await controller.flush();
  await controller.flush();
  assert.deepEqual(
    writes.map((w) => w.position),
    [4000, 4000],
  );
  assert.deepEqual(
    writes.map((w) => w.sequence),
    [1, 2],
  );
});
test('hiding during authorization invalidates it and disposal blocks callbacks', async () => {
  let resolve: ((p: Playback) => void) | undefined;
  const controller = new PlaybackController({
    playback: () =>
      new Promise((r) => {
        resolve = r;
      }),
    progress: async () => {},
  });
  const pending = controller.select('first');
  controller.hide();
  resolve?.(authorization('first'));
  assert.equal(await pending, null);
  controller.show();
  const next = controller.select('second');
  resolve?.(authorization('second'));
  const active = await next;
  assert.ok(active);
  controller.dispose();
  assert.equal(controller.current(active.generation), false);
  assert.equal(controller.active, null);
});

test('leases renew, retry only within expiry and notify the view on expiry', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  let renews = 0;
  const released: string[] = [],
    ended: string[] = [];
  const controller = new PlaybackController(
    {
      playback: async (id) => ({
        ...authorization(id),
        expiresAt: new Date(Date.now() + 180000).toISOString(),
      }),
      progress: async () => {},
      renew: async () => {
        renews++;
        if (renews > 1) throw new Error('network lost');
        return { expiresAt: new Date(Date.now() + 180000).toISOString() };
      },
      release: async (id) => {
        released.push(id);
      },
    },
    (_generation, message) => ended.push(message),
  );
  await controller.select('first');
  t.mock.timers.tick(60000);
  await Promise.resolve();
  assert.equal(renews, 1);
  t.mock.timers.tick(60000);
  await Promise.resolve();
  assert.equal(ended.length, 0);
  t.mock.timers.tick(115000);
  await Promise.resolve();
  assert.equal(ended.length, 1);
  assert.equal(released[0], 'session-first');
  t.mock.timers.tick(60000);
  await Promise.resolve();
  assert.equal(renews, 3);
  await controller.select('second');
  controller.hide();
  assert.ok(!released.includes('session-second'));
  const before = renews;
  t.mock.timers.tick(60000);
  await Promise.resolve();
  assert.equal(renews, before);
  controller.dispose();
});

test('showing the player reuses an unexpired URL, progress and generation', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  let authorizations = 0;
  const renewed: string[] = [];
  const released: string[] = [];
  const saved: number[] = [];
  const controller = new PlaybackController({
    playback: async (id) => {
      authorizations++;
      return {
        ...authorization(id),
        expiresAt: new Date(180000).toISOString(),
      };
    },
    progress: async (_session, _sequence, position) => {
      saved.push(position);
    },
    renew: async (session) => {
      renewed.push(session);
      return { expiresAt: new Date(Date.now() + 180000).toISOString() };
    },
    release: async (session) => {
      released.push(session);
    },
  });
  const active = await controller.select('first');
  assert.ok(active);
  controller.update(active.generation, 4250);
  controller.hide();
  controller.update(active.generation, 5000);
  t.mock.timers.tick(160000);
  assert.deepEqual(saved, [4250]);
  assert.deepEqual(renewed, []);
  assert.deepEqual(released, []);
  assert.equal(controller.show(), active);
  assert.equal(controller.current(active.generation), true);
  assert.equal(active.positionMs, 4250);
  assert.equal(authorizations, 1);
  t.mock.timers.tick(15000);
  assert.deepEqual(renewed, ['session-first']);
  await Promise.resolve();
  controller.dispose();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(released, ['session-first']);
});

test('returning after a lease expires requires fresh authorization', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  let authorizations = 0;
  const controller = new PlaybackController({
    playback: async (id) => ({
      ...authorization(id),
      url: 'https://media.example/' + ++authorizations,
      expiresAt: new Date(Date.now() + 180000).toISOString(),
    }),
    progress: async () => {},
  });
  const original = await controller.select('first');
  assert.ok(original);
  controller.hide();
  t.mock.timers.tick(180000);
  assert.equal(controller.show(), null);
  const refreshed = await controller.select('first');
  assert.ok(refreshed);
  assert.notEqual(refreshed.authorization.url, original.authorization.url);
  assert.equal(controller.current(original.generation), false);
  controller.dispose();
});

test('a dropped next-episode authorization retries once and permission denials never retry', async () => {
  let calls = 0;
  const dropped = new Error('connection dropped');
  const denied = new Error('purchase required');
  const controller = new PlaybackController({
    playback: async (id) => {
      calls++;
      if (id === 'paid') throw denied;
      if (calls === 1) throw dropped;
      return authorization(id);
    },
    retryPlayback: (error) => error === dropped,
    progress: async () => {},
  });
  assert.equal((await controller.select('next'))?.episodeId, 'next');
  assert.equal(calls, 2);
  await assert.rejects(controller.select('paid'), /purchase required/);
  assert.equal(calls, 3);
  controller.dispose();
});

test('changing episode during a pending authorization retry never starts the old episode again', async () => {
  const calls: string[] = [];
  const controller = new PlaybackController({
    playback: async (id) => {
      calls.push(id);
      if (id === 'old') throw new Error('dropped');
      return authorization(id);
    },
    retryPlayback: () => true,
    progress: async () => {},
  });
  const old = controller.select('old');
  await Promise.resolve();
  await controller.select('new');
  assert.equal(await old, null);
  assert.deepEqual(calls, ['old', 'new']);
  assert.equal(controller.active?.episodeId, 'new');
  controller.dispose();
});

test('an integrity failure revokes once and stops renewals, never resumes on show and cannot hit a later episode', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const releases: string[] = [];
  let renewed = 0;
  const controller = new PlaybackController({
    playback: async (id) => ({
      ...authorization(id),
      expiresAt: new Date(Date.now() + 180000).toISOString(),
    }),
    progress: async () => assert.fail('interrupted playback must not flush'),
    renew: async () => {
      renewed++;
      return { expiresAt: new Date(Date.now() + 180000).toISOString() };
    },
    release: async (session) => {
      releases.push(session);
    },
  });
  const first = await controller.select('one');
  assert.ok(first);
  assert.ok(controller.interrupt(first.generation));
  assert.equal(controller.interrupt(first.generation), false);
  controller.hide();
  assert.equal(controller.show(), null);
  assert.equal(controller.current(first.generation), false);
  t.mock.timers.tick(61000);
  await Promise.resolve();
  assert.deepEqual(releases, ['session-one']);
  const next = await controller.select('two');
  assert.ok(next);
  assert.equal(controller.interrupt(first.generation), false);
  assert.ok(controller.current(next.generation));
  assert.equal(renewed, 0);
  controller.interrupt(next.generation);
  controller.dispose();
  assert.deepEqual(releases, ['session-one', 'session-two']);
});
