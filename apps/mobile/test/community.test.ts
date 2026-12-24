import test from 'node:test';
import assert from 'node:assert/strict';
import { discoverySwipe, playbackSwipe } from '../common/gesture';
import { GroupEventDecoder } from '../common/group-events';
import { GroupEventBytes } from '../common/group-event-bytes';
import type { GroupEvent } from '../common/group-events';

test('tab changes respect the requested direction and ignore edges and diagonal drags', () => {
  assert.equal(
    discoverySwipe({ x: 65, y: 300 }, { x: 260, y: 305 }, 393, -1),
    true,
  );
  assert.equal(
    discoverySwipe({ x: 10, y: 300 }, { x: 260, y: 305 }, 393, -1),
    false,
  );
  assert.equal(
    discoverySwipe({ x: 65, y: 300 }, { x: 260, y: 540 }, 393, -1),
    false,
  );
  assert.equal(
    discoverySwipe({ x: 330, y: 300 }, { x: 100, y: 338 }, 393),
    true,
  );
  assert.equal(
    discoverySwipe({ x: 390, y: 300 }, { x: 100, y: 338 }, 393),
    false,
  );
  assert.equal(discoverySwipe({ x: 9, y: 300 }, { x: 0, y: 338 }, 393), false);
  assert.equal(
    discoverySwipe({ x: 260, y: 300 }, { x: 110, y: 480 }, 393),
    false,
  );
  assert.equal(
    discoverySwipe({ x: 100, y: 300 }, { x: 260, y: 315 }, 393),
    false,
  );
});

test('playback swipes change one item in the dominant vertical direction', () => {
  const start = { x: 190, y: 350 };
  assert.equal(playbackSwipe(start, { x: 200, y: 190 }), 1);
  assert.equal(playbackSwipe(start, { x: 200, y: 510 }), -1);
  assert.equal(playbackSwipe(start, { x: 45, y: 230 }), 0);
  assert.equal(playbackSwipe(start, { x: 200, y: 330 }), 0);
});

test('real-time frames decode across native chunk boundaries and preserve Unicode', () => {
  const decoder = new GroupEventDecoder();
  const output: GroupEvent[] = [];
  const text =
    'event: ready\ndata: {}\n\nevent: message\r\nid: 2\r\ndata: {"body":"追剧🎬"}\r\n\r\n';
  for (let index = 0; index < text.length; index++)
    decoder.push(text.slice(index, index + 1), (item) => output.push(item));
  assert.deepEqual(output, [
    { event: 'ready', data: '{}' },
    { event: 'message', data: '{"body":"追剧🎬"}' },
  ]);
  assert.throws(
    () => decoder.push('x'.repeat(17000), () => {}),
    /群聊消息响应过大/,
  );
});

test('native SSE waits for complete frames before decoding multibyte characters', () => {
  const parser = new GroupEventBytes();
  const events = new GroupEventDecoder();
  const result: GroupEvent[] = [];
  const ready = 'event: ready\ndata: {}\n\n';
  const message = 'event: message\r\ndata: {"body":"追剧🌈"}\r\n\r\n';
  for (const byte of Buffer.from(ready + message, 'utf8')) {
    parser.push(Uint8Array.of(byte).buffer, (frame) => {
      events.push(Buffer.from(frame).toString('utf8'), (event) =>
        result.push(event),
      );
    });
  }
  assert.deepEqual(result, [
    { event: 'ready', data: '{}' },
    { event: 'message', data: '{"body":"追剧🌈"}' },
  ]);
  assert.throws(
    () => parser.push(new Uint8Array(17_000).fill(65).buffer, () => {}),
    /群聊消息响应过大/,
  );
});
