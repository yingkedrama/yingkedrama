import { brand } from '../brand';
import { Hono } from 'hono';
import { z } from 'zod';

export const paymentReturn = new Hono().get('/', (c) => {
  const compactId = (c.req.query('out_trade_no') ?? '').replace(
    /^([\da-f]{8})([\da-f]{4})([\da-f]{4})([\da-f]{4})([\da-f]{12})$/i,
    '$1-$2-$3-$4-$5',
  );
  const orderId = z.uuid().safeParse(c.req.query('orderId') ?? compactId);
  const result = new URLSearchParams({ checkout: '1' });
  if (orderId.success) result.set('orderId', orderId.data.toLowerCase());
  if (c.req.query('cancelled') === '1') result.set('cancelled', '1');
  c.header('Cache-Control', 'no-store');
  c.header('Referrer-Policy', 'no-referrer');
  return c.redirect(brand.web + '/#/pages/purchases/index?' + result, 303);
});
