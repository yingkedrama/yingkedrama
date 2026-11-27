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

test('leases renew, retry only within expiry, notify the view and release on lifecycle changes', async (t) => {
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
  assert.ok(released.includes('session-second'));
  const before = renews;
  t.mock.timers.tick(60000);
  await Promise.resolve();
  assert.equal(renews, before);
  controller.dispose();
});
