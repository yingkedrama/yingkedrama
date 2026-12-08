import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  checkoutReturnLink,
  parseCheckoutReturn,
} from '../common/checkout-return';

const id = '1382993c-579c-428c-b94a-a594b6220317';

test('native checkout return carries a validated order ID and optional cancellation hint', () => {
  assert.deepEqual(
    parseCheckoutReturn(checkoutReturnLink(id.toUpperCase(), true)),
    {
      orderId: id,
      cancelled: true,
    },
  );
  assert.deepEqual(parseCheckoutReturn(checkoutReturnLink('', false)), {
    orderId: '',
    cancelled: false,
  });
});

test('checkout links cannot route to arbitrary screens or assign an order status', () => {
  assert.equal(
    parseCheckoutReturn('com.yingke.drama://payment/return/other'),
    null,
  );
  assert.equal(parseCheckoutReturn('com.yingke.drama://profile'), null);
  assert.deepEqual(
    parseCheckoutReturn(
      'com.yingke.drama://payment/return?orderId=bad&status=paid',
    ),
    {
      orderId: '',
      cancelled: false,
    },
  );
});
