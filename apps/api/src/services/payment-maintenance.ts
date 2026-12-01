import { processStoreMaintenance } from './store-maintenance';
import { processPaymentInbox } from './payment-inbox';
import { query } from '@shortvideo/database';
import { commerceService } from './commerce';
import type { GatewaySource } from '../adapters/payments';
export async function maintainPayments(gateways: GatewaySource) {
  await processPaymentInbox(gateways);
  await processStoreMaintenance();
  const service = commerceService(gateways);
  const orders = await query<{ id: string; reconcile_token: string }>(
    `WITH candidates AS (SELECT id FROM purchase_orders WHERE status IN ('pending','expired','cancelled') AND reconcile_at<=now() AND created_at>now()-interval '7 days' AND reconcile_attempts<100 ORDER BY reconcile_at,id LIMIT 3 FOR UPDATE SKIP LOCKED) UPDATE purchase_orders o SET reconcile_token=gen_random_uuid(),reconcile_at=now()+interval '120 seconds',reconcile_attempts=reconcile_attempts+1 FROM candidates c WHERE o.id=c.id RETURNING o.id,o.reconcile_token`,
  );
  for (const order of orders)
    try {
      await service.reconcile(order.id, undefined, {
        kind: 'order',
        id: order.id,
        token: order.reconcile_token,
      });
      await query(
        `UPDATE purchase_orders SET reconcile_at=now()+LEAST(3600,power(2,LEAST(12,reconcile_attempts))::int)*interval '1 second' WHERE id=$1 AND reconcile_token=$2`,
        [order.id, order.reconcile_token],
      );
    } catch {
      console.error(
        JSON.stringify({
          component: 'payments',
          action: 'reconcile',
          orderId: order.id,
          status: 'retry_required',
        }),
      );
    }
  const refunds = await query<{
    id: string;
    reconcile_token: string;
    order_id: string;
  }>(
    `WITH candidates AS (SELECT id FROM refunds WHERE status='pending' AND reconcile_at<=now() AND reconcile_attempts<100 ORDER BY reconcile_at,id LIMIT 3 FOR UPDATE SKIP LOCKED) UPDATE refunds r SET reconcile_token=gen_random_uuid(),reconcile_at=now()+interval '120 seconds',reconcile_attempts=reconcile_attempts+1 FROM candidates c WHERE r.id=c.id RETURNING r.id,r.order_id,r.reconcile_token`,
  );
  for (const refund of refunds)
    try {
      await service.retryRefund(refund.order_id, {
        kind: 'refund',
        id: refund.id,
        token: refund.reconcile_token,
      });
    } catch {
      console.error(
        JSON.stringify({
          component: 'payments',
          action: 'refund',
          refundId: refund.id,
          status: 'retry_required',
        }),
      );
    }
  await query(
    `INSERT INTO security_alerts(code,reference) SELECT 'PAYMENT_INBOX_BACKLOG',to_char(min(received_at),'YYYY-MM-DD') FROM payment_inbox WHERE status IN ('pending','processing') AND received_at<now()-interval '10 minutes' HAVING count(*)>0 ON CONFLICT DO NOTHING`,
  );
  await query(
    `INSERT INTO security_alerts(code,reference) SELECT 'PAYMENT_INBOX_ATTENTION',id::text FROM payment_inbox WHERE status='attention' ON CONFLICT DO NOTHING`,
  );
  await query(
    'DELETE FROM media_preview_sessions WHERE id IN (SELECT id FROM media_preview_sessions WHERE expires_at<now() LIMIT 500)',
  );
  await query(
    `INSERT INTO security_alerts(code,reference) SELECT 'PAYMENT_RECOVERY_EXHAUSTED',id::text FROM purchase_orders WHERE status IN ('pending','expired','cancelled') AND (reconcile_attempts>=100 OR created_at<now()-interval '7 days') AND created_at>now()-interval '8 days' ON CONFLICT(code,reference) DO NOTHING`,
  );
  await query(
    `INSERT INTO security_alerts(code,reference) SELECT 'REFUND_RECOVERY_EXHAUSTED',id::text FROM refunds WHERE status='pending' AND reconcile_attempts>=100 ON CONFLICT(code,reference) DO NOTHING`,
  );
  await query(
    "DELETE FROM identity_challenges WHERE id IN(SELECT id FROM identity_challenges WHERE expires_at<now()-interval '1 day' ORDER BY expires_at,id LIMIT 500)",
  );
  await query(
    "DELETE FROM user_sessions WHERE id IN(SELECT id FROM user_sessions WHERE expires_at<now()-interval '1 day' ORDER BY expires_at,id LIMIT 100)",
  );
}
