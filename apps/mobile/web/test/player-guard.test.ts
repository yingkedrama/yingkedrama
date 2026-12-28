import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PlaybackMark, traceLabel } from '../../common/playback-mark';
import { inspectShortcut } from '../player-guard';

test('a flash preserves the full server UUID, moves, fades and resets on pause', (t) => {
  const id = '01234567-89ab-4000-8000-00000000000a';
  assert.equal(traceLabel(id), '0123456789AB4000\n800000000000000A');
  t.mock.method(Math, 'random', () => 0);
  const schedule = new PlaybackMark();
  let now = 1;
  const next = () => schedule.tick((now += 400));
  assert.equal(next(), undefined);
  now += 60000;
  assert.equal(next(), undefined);
  assert.equal(next(), undefined);
  assert.deepEqual(next(), { x: 0.1, y: 0.2 });
  assert.equal(next(), undefined);
  assert.equal(next(), undefined);
  assert.equal(next(), null);
  for (let i = 0; i < 22; i++) assert.equal(next(), undefined);
  assert.ok(next());
  schedule.pause();
  assert.equal(next(), undefined);
});

test('viewer shortcuts target inspector keys and leave copy, search and editing alone', () => {
  const shortcut = (key: string, options: Partial<KeyboardEvent> = {}) =>
    inspectShortcut({
      key,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      ...options,
    } as KeyboardEvent);
  assert.ok(shortcut('F12'));
  assert.ok(shortcut('I', { ctrlKey: true, shiftKey: true }));
  assert.ok(shortcut('ç', { code: 'KeyC', altKey: true, metaKey: true }));
  assert.ok(shortcut('u', { ctrlKey: true }));
  assert.equal(shortcut('c', { ctrlKey: true }), false);
  assert.equal(shortcut('f', { metaKey: true }), false);
  assert.equal(shortcut('F11'), false);
});
