import { test } from 'node:test';
import assert from 'node:assert/strict';
import { UpdateNoticeController, isUpdatePush } from '../common/update-notice';
import type { UpdateNotice, UpdateNoticePort } from '../common/update-notice';
const release: UpdateNotice = {
  id: 'release-1',
  versionCode: 123,
  versionName: '0.1.23',
  notes: '更新说明',
  required: false,
};
function fixture() {
  let current: UpdateNotice | null = { ...release },
    busy = false,
    now = 1000;
  let checks = 0,
    prompts = 0,
    opens = 0;
  const postponed = new Map<string, number>();
  const port: UpdateNoticePort = {
    check: async () => {
      checks++;
      return current;
    },
    prompt: async () => {
      prompts++;
      return false;
    },
    open: () => {
      opens++;
    },
    busy: () => busy,
    now: () => now,
    postponedUntil: (id) => postponed.get(id) ?? 0,
    postpone: (id, until) => {
      postponed.set(id, until);
    },
  };
  const controller = new UpdateNoticeController(port);
  controller.show();
  return {
    controller,
    port,
    postponed,
    current: (value: UpdateNotice | null) => {
      current = value;
    },
    busy: (value: boolean) => {
      busy = value;
    },
    time: (value: number) => {
      now = value;
    },
    stats: () => ({ checks, prompts, opens }),
  };
}
test('push payload is a hint and rejects unrelated or oversized input', () => {
  assert.equal(
    isUpdatePush({
      type: 'app_update',
      channel: 'direct_android',
      url: 'https://evil.test',
    }),
    true,
  );
  for (const value of [
    null,
    '{',
    'x'.repeat(5000),
    { type: 'app_update', channel: 'app_store' },
    {},
  ])
    assert.equal(isUpdatePush(value), false);
  assert.equal(
    isUpdatePush('{"type":"app_update","channel":"direct_android"}'),
    true,
  );
});
test('optional notice is shown once per process and postponed for 24 hours', async () => {
  const f = fixture();
  await f.controller.check();
  await f.controller.check();
  assert.equal(f.stats().prompts, 1);
  assert.equal(f.postponed.get(release.id), 86401000);
});
test('persisted postpone survives a new controller; notification click overrides it', async () => {
  const f = fixture();
  f.postponed.set(release.id, 5000);
  await f.controller.check();
  assert.equal(f.stats().prompts, 0);
  f.port.prompt = async () => true;
  await f.controller.check(true);
  assert.equal(f.stats().opens, 1);
});
test('a new release and a mandatory policy bypass old dismissal', async () => {
  const f = fixture();
  await f.controller.check();
  f.current({ ...release, id: 'release-2' });
  await f.controller.check();
  assert.equal(f.stats().prompts, 2);
  f.current({ ...release, required: true });
  await f.controller.check();
  assert.equal(f.stats().opens, 1);
});
test('background messages and clicks wait until resume', async () => {
  const f = fixture();
  f.controller.hide();
  await f.controller.check(true);
  assert.equal(f.stats().checks, 0);
  f.controller.show();
  f.port.prompt = async () => true;
  await f.controller.check();
  assert.equal(f.stats().opens, 1);
});
test('download or update page suppresses overlapping prompts', async () => {
  const f = fixture();
  f.busy(true);
  await f.controller.check(true);
  assert.equal(f.stats().checks, 0);
  f.busy(false);
  f.port.prompt = async () => true;
  await f.controller.check();
  assert.equal(f.stats().opens, 1);
});
test('withdrawal during confirmation prevents navigation', async () => {
  const f = fixture();
  f.port.prompt = async () => {
    f.current(null);
    return true;
  };
  await f.controller.check();
  assert.equal(f.stats().opens, 0);
});
test('superseding release is shown before proceeding', async () => {
  const f = fixture();
  let prompts = 0;
  f.port.prompt = async (notice) => {
    prompts++;
    if (notice.id === release.id) f.current({ ...release, id: 'new' });
    return true;
  };
  await f.controller.check();
  assert.equal(prompts, 2);
  assert.equal(f.stats().opens, 1);
});
test('modal errors and network failures remain retryable', async () => {
  const f = fixture();
  f.port.prompt = async () => {
    throw new Error('modal failed');
  };
  await assert.rejects(f.controller.check());
  f.port.prompt = async () => true;
  await f.controller.check();
  assert.equal(f.stats().opens, 1);
  const g = fixture();
  g.port.check = async () => {
    throw new Error('offline');
  };
  await assert.rejects(g.controller.check());
  g.port.check = async () => release;
  await g.controller.check();
  assert.equal(g.stats().prompts, 1);
});
test('hide during check invalidates stale work even after quick resume', async () => {
  const f = fixture();
  let resolve!: (value: UpdateNotice) => void;
  f.port.check = () =>
    new Promise((r) => {
      resolve = r;
    });
  const pending = f.controller.check();
  f.controller.hide();
  f.controller.show();
  resolve(release);
  await pending;
  assert.equal(f.stats().prompts, 0);
});
test('parallel hints serialize modal and revalidation', async () => {
  const f = fixture();
  let resolve!: (value: boolean) => void,
    prompts = 0;
  f.port.prompt = () => {
    prompts++;
    return new Promise((r) => {
      resolve = r;
    });
  };
  const first = f.controller.check();
  await Promise.resolve();
  await f.controller.check();
  await f.controller.check();
  assert.equal(prompts, 1);
  resolve(true);
  await first;
  assert.equal(f.stats().opens, 1);
});

test('a click arriving while the accepted modal is open cannot show a second modal', async () => {
  const f = fixture();
  let resolve!: (value: boolean) => void,
    prompts = 0;
  f.port.prompt = () => {
    prompts++;
    return new Promise((r) => {
      resolve = r;
    });
  };
  const first = f.controller.check();
  await Promise.resolve();
  await f.controller.check(true);
  resolve(true);
  await first;
  await Promise.resolve();
  assert.equal(prompts, 1);
  assert.equal(f.stats().opens, 1);
});
