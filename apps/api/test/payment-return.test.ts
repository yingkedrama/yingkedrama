import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Hono } from 'hono';
import { paymentReturn } from '../src/routes/payment-return';

const app = new Hono().route('/payments/return', paymentReturn);
const orderId = '1382993c-579c-428c-b94a-a594b6220317';
const target = 'https://app.hulaquan.tv/#/pages/purchases/index?checkout=1';

test('checkout success and cancellation return to the web order result', async () => {
  for (const query of [
    '?orderId=' + orderId,
    '?out_trade_no=' +
      orderId.replaceAll('-', '') +
      '&trade_status=TRADE_SUCCESS&sign=fixture',
  ]) {
    const response = await app.request('/payments/return' + query);
    assert.equal(response.status, 303);
    assert.equal(
      response.headers.get('Location'),
      target + '&orderId=' + orderId,
    );
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.equal(response.headers.get('Referrer-Policy'), 'no-referrer');
  }
  const cancelled = await app.request(
    '/payments/return?orderId=' + orderId + '&cancelled=1',
  );
  assert.equal(
    cancelled.headers.get('Location'),
    target + '&orderId=' + orderId + '&cancelled=1',
  );
});

test('the return page accepts no destination or proof of payment from the caller', async () => {
  const response = await app.request(
    '/payments/return?orderId=bad&redirect=https://evil.example&status=paid&cancelled=yes',
  );
  assert.equal(response.status, 303);
  assert.equal(response.headers.get('Location'), target);
});
