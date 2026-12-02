import test from 'node:test';
import assert from 'node:assert/strict';
import { discoverySwipe } from '../common/gesture';
import { GroupEventDecoder } from '../common/group-events';
import type { GroupEvent } from '../common/group-events';

test('discovery only opens the feed for an interior, clearly horizontal left swipe', () => {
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
