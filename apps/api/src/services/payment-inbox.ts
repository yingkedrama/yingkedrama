import { query } from '@shortvideo/database';
import type {
  GatewaySource,
  PaymentNotification,
  ProviderName,
} from '../adapters/payments';
import { resolveGateways } from '../adapters/payments';
import { commerceService } from './commerce';
import { ApiError } from '../errors';

export function paymentError(error: unknown): string {
  return error instanceof ApiError ? error.code : 'DEPENDENCY_UNAVAILABLE';
}
export async function processPaymentInbox(gateways: GatewaySource) {
  await query(
    "UPDATE payment_inbox SET status='attention',error_code='RECOVERY_EXHAUSTED',updated_at=now() WHERE status='processing' AND attempts>=20 AND locked_until<=now()",
  );
  await query(
    `INSERT INTO reconciliation_issues(inbox_id,reference,code) SELECT id,event_id,COALESCE(error_code,'RECOVERY_EXHAUSTED') FROM payment_inbox WHERE status='attention' ON CONFLICT DO NOTHING`,
  );
  const service = commerceService(gateways);
  // Claim one immediately before work, so later batch members cannot expire while waiting.
  for (let count = 0; count < 10; count++) {
    const [job] = await query<{
      id: string;
      provider: ProviderName;
      environment: string;
      payment_config_id: string | null;
      merchant_id: string;
      notification: PaymentNotification;
      lease_token: string;
    }>(`
      WITH due AS (SELECT id FROM payment_inbox WHERE status IN ('pending','processing') AND next_attempt_at<=now()
        AND (locked_until IS NULL OR locked_until<=now()) AND attempts<20 ORDER BY next_attempt_at,id LIMIT 1 FOR UPDATE SKIP LOCKED)
      UPDATE payment_inbox j SET status='processing',attempts=attempts+1,lease_token=gen_random_uuid(),locked_until=now()+interval '120 seconds',updated_at=now()
        FROM due WHERE j.id=due.id RETURNING j.*`);
    if (!job) break;
    try {
      const provider = (
        await resolveGateways(gateways, {
          provider: job.provider,
          merchantId: job.merchant_id,
          environment: job.environment,
          ...(job.payment_config_id
            ? { configurationId: job.payment_config_id }
            : {}),
        })
      )[job.provider];
      if (
        !provider ||
        provider.environment !== job.environment ||
        provider.merchantId !== job.merchant_id
      )
        throw new ApiError(409, 'MERCHANT_MISMATCH', '商户配置不匹配');
      let id = job.notification.orderId;
      if (!id && job.notification.transactionId) {
        const [known] = await query<{ order_id: string }>(
          `SELECT t.order_id FROM payment_transactions t JOIN purchase_orders o ON o.id=t.order_id WHERE t.provider=$1 AND t.environment=$2 AND t.transaction_id=$3 AND o.merchant_id=$4`,
          [
            job.provider,
            job.environment,
            job.notification.transactionId,
            job.merchant_id,
          ],
        );
        id =
          known?.order_id ??
          (await provider.resolveOrder?.(job.notification.transactionId));
      }
      if (!id) throw new ApiError(409, 'UNKNOWN_ORDER', '交易尚未关联订单');
      await service.reconcile(
        id,
        { ...job.notification, provider: job.provider },
        { kind: 'inbox', id: job.id, token: job.lease_token },
      );
      await query(
        "UPDATE reconciliation_issues SET status='resolved',updated_at=now() WHERE inbox_id=$1",
        [job.id],
      );
    } catch (error) {
      await query(
        `UPDATE payment_inbox SET status=CASE WHEN attempts>=20 THEN 'attention' ELSE 'pending' END,
        locked_until=NULL,next_attempt_at=now()+LEAST(3600,15*power(2,LEAST(attempts,8))::int)*interval '1 second',error_code=$3,updated_at=now()
        WHERE id=$1 AND lease_token=$2 AND locked_until>now()`,
        [job.id, job.lease_token, paymentError(error)],
      );
      await query(
        `INSERT INTO reconciliation_issues(inbox_id,reference,code) SELECT id,event_id,error_code FROM payment_inbox WHERE id=$1 AND status='attention' ON CONFLICT DO NOTHING`,
        [job.id],
      );
    }
  }
}
