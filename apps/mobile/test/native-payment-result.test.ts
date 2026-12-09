import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createNativePaymentResult } from '../common/native-payment-result';

test('returning without a provider callback releases the first checkout and ignores late callbacks', async () => {
  const flow = createNativePaymentResult();
  const first = flow.wait((finish) => {
    // A provider that never replies can still leave and return to the page.
    assert.equal(flow.show(), false);
    flow.hide();
    assert.equal(flow.show(), true);
    setImmediate(() => finish('returned'));
  });
  assert.equal(await first, 'unconfirmed');
  assert.equal(
    await flow.wait((finish) => setImmediate(() => finish('cancelled'))),
    'cancelled',
  );
});
