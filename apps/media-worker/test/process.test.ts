import { test } from 'node:test';
import assert from 'node:assert/strict';
import { command, MediaError } from '../src/process';

test('progress streams across chunk boundaries without accumulating long-running stdout', async () => {
  const seen: number[] = [];
  const output = await command(
    process.execPath,
    [
      '-e',
      `
    process.stdout.write('out_time_');
    setTimeout(() => {
      process.stdout.write('us=1000000\\r\\ninvalid=1\\nout_time_us=N/A\\n');
      const block = 'out_time_us=2000000\\n'.repeat(100000);
      process.stdout.write(block);
    }, 10);
  `,
    ],
    10000,
    undefined,
    (value) => seen.push(value),
  );
  assert.equal(output, '');
  assert.equal(seen[0], 1000);
  assert.equal(seen.length, 100001);
  assert.equal(seen.at(-1), 2000);
});

test('progress subprocess remains abortable and oversized partial lines are rejected', async () => {
  const abort = new AbortController();
  const running = command(
    process.execPath,
    ['-e', 'setInterval(()=>{},1000)'],
    10000,
    abort.signal,
    () => {},
  );
  abort.abort();
  await assert.rejects(running, MediaError);
  await assert.rejects(
    command(
      process.execPath,
      ['-e', 'process.stdout.write("x".repeat(100000))'],
      10000,
      undefined,
      () => {},
    ),
    MediaError,
  );
});
