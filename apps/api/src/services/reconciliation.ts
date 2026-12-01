import { query, transaction } from '@shortvideo/database';
import type { Db } from '@shortvideo/database';
import { resolveGateways } from '../adapters/payments';
import type {
  Gateways,
  GatewaySource,
  ProviderName,
} from '../adapters/payments';
import type { BillRow } from '../adapters/bills';
import { assertFence, commerceService } from './commerce';
import type { PaymentFence } from './commerce';
import { paymentError } from './payment-inbox';
import { ApiError } from '../errors';

// WeChat/Alipay use Asia/Shanghai business days; Stripe Balance Transaction created uses UTC.
export function billDays(provider: ProviderName, now = new Date()): string[] {
  const shifted = new Date(now.getTime() + 8 * 3600000);
  if (shifted.getUTCHours() < 11) return [];
  const date = new Date(
    now.getTime() + (provider === 'stripe' ? 0 : 8 * 3600000),
  );
  date.setUTCHours(0, 0, 0, 0);
  return Array.from({ length: 7 }, (_, i) =>
    new Date(date.getTime() - (i + 1) * 86400000).toISOString().slice(0, 10),
  );
}
export async function enqueueStatements(gateways: Gateways) {
  for (const provider of Object.values(gateways))
    for (const date of provider.supportsStatements === false
      ? []
      : billDays(provider.name))
      await query(
        `INSERT INTO reconciliation_runs(provider,environment,merchant_id,bill_date,payment_config_id) VALUES($1,$2,$3,$4,$5) ON CONFLICT(provider,environment,merchant_id,bill_date) DO UPDATE SET status='pending',attempts=0,next_attempt_at=now(),last_scheduled_on=CURRENT_DATE WHERE reconciliation_runs.status='succeeded' AND reconciliation_runs.last_scheduled_on<CURRENT_DATE`,
        [
          provider.name,
          provider.environment,
          provider.merchantId,
          date,
          provider.configurationId ?? null,
        ],
      );
}
async function issue(db: Db, run: string, row: BillRow, code: string) {
  await db.query(
    `INSERT INTO security_alerts(code,reference) VALUES('BILL_DIFFERENCE',$1) ON CONFLICT DO NOTHING`,
    [run],
  );
  await db.query(
    `INSERT INTO reconciliation_issues(run_id,reference,code) VALUES($1,$2,$3) ON CONFLICT DO NOTHING`,
    [run, row.reference, code],
  );
}
export async function processStatements(source: GatewaySource) {
  await query(
    "UPDATE reconciliation_runs SET status='attention',error_code='RECOVERY_EXHAUSTED',updated_at=now() WHERE status='processing' AND attempts>=10 AND locked_until<=now()",
  );
  await query(
    `INSERT INTO security_alerts(code,reference) SELECT 'BILL_MISSING',id::text FROM reconciliation_runs WHERE status='attention' ON CONFLICT DO NOTHING`,
  );
  await enqueueStatements(await resolveGateways(source));
  const [run] = await query<{
    id: string;
    provider: ProviderName;
    environment: string;
    merchant_id: string;
    bill_date: string;
    lease_token: string;
    payment_config_id: string | null;
  }>(`
    WITH due AS (SELECT id FROM reconciliation_runs WHERE status IN ('pending','processing') AND next_attempt_at<=now() AND (locked_until IS NULL OR locked_until<=now()) AND attempts<10 ORDER BY bill_date,id LIMIT 1 FOR UPDATE SKIP LOCKED)
    UPDATE reconciliation_runs r SET status='processing',attempts=attempts+1,lease_token=gen_random_uuid(),locked_until=now()+interval '120 seconds',updated_at=now() FROM due WHERE r.id=due.id RETURNING r.id,r.provider,r.environment,r.merchant_id,r.bill_date::text,r.lease_token,r.payment_config_id`);
  if (!run) return;
  const fence: PaymentFence = {
    kind: 'bill',
    id: run.id,
    token: run.lease_token,
  };
  let lost = false;
  const heartbeat = setInterval(() => {
    void query(
      "UPDATE reconciliation_runs SET locked_until=now()+interval '120 seconds' WHERE id=$1 AND lease_token=$2 AND locked_until>now() RETURNING id",
      [run.id, run.lease_token],
    )
      .then((rows) => {
        if (!rows.length) lost = true;
      })
      .catch(() => {
        lost = true;
      });
  }, 30000);
  try {
    const provider = (
      await resolveGateways(source, {
        provider: run.provider,
        merchantId: run.merchant_id,
        environment: run.environment,
        ...(run.payment_config_id
          ? { configurationId: run.payment_config_id }
          : {}),
      })
    )[run.provider];
    if (
      !provider ||
      provider.environment !== run.environment ||
      provider.merchantId !== run.merchant_id
    )
      throw new ApiError(409, 'MERCHANT_MISMATCH', '账单商户不匹配');
    const rows = await provider.statement(run.bill_date);
    const service = commerceService(source);
    for (const row of rows) {
      if (lost) throw new ApiError(409, 'STALE_PAYMENT_TASK', '任务租约已失效');
      try {
        let id = row.orderId;
        if (!id) {
          const [known] = await query<{ order_id: string }>(
            `SELECT t.order_id FROM payment_transactions t JOIN purchase_orders o ON o.id=t.order_id WHERE t.provider=$1 AND t.environment=$2 AND t.transaction_id=$3 AND o.merchant_id=$4`,
            [
              provider.name,
              provider.environment,
              row.transactionId,
              provider.merchantId,
            ],
          );
          id =
            known?.order_id ??
            (await provider.resolveOrder?.(row.transactionId));
        }
        if (!id) throw new ApiError(409, 'UNKNOWN_ORDER', '账单订单未知');
        const [order] = await query<{ amount_minor: number; currency: string }>(
          'SELECT amount_minor,currency FROM purchase_orders WHERE id=$1',
          [id],
        );
        if (!order) throw new ApiError(409, 'UNKNOWN_ORDER', '账单订单未知');
        if (
          order.amount_minor !== row.amountMinor ||
          order.currency !== row.currency
        )
          throw new ApiError(
            409,
            row.kind === 'refund' ? 'ABNORMAL_REFUND' : 'BILL_AMOUNT_MISMATCH',
            '账单金额不匹配',
          );
        await service.reconcile(
          id,
          {
            eventId: 'bill:' + run.bill_date + ':' + row.reference,
            orderId: id,
            transactionId: row.transactionId,
            provider: provider.name,
            ...(row.kind === 'refund'
              ? {
                  fullRefund: {
                    transactionId: row.transactionId,
                    amountMinor: row.amountMinor,
                    currency: row.currency,
                  },
                }
              : {}),
          },
          fence,
        );
        await transaction(async (db) => {
          await assertFence(db, fence);
          const [fact] = await query(
            `SELECT id FROM payment_transactions WHERE order_id=$1 AND transaction_id=$2 AND ($3='payment' OR refunded)`,
            [id, row.transactionId, row.kind],
            db,
          );
          if (!fact) await issue(db, run.id, row, 'BILL_NOT_CONFIRMED');
          else
            await db.query(
              "UPDATE reconciliation_issues SET status='resolved',updated_at=now() WHERE run_id=$1 AND reference=$2",
              [run.id, row.reference],
            );
        });
      } catch (error) {
        await transaction(async (db) => {
          await assertFence(db, fence);
          await issue(db, run.id, row, paymentError(error));
        });
      }
    }
    // A failed download must never be treated as a successful empty day.
    await transaction(async (db) => {
      await assertFence(db, fence);
      await db.query(
        "UPDATE reconciliation_runs SET status='succeeded',row_count=$3,locked_until=NULL,error_code=NULL,updated_at=now() WHERE id=$1 AND lease_token=$2",
        [run.id, run.lease_token, rows.length],
      );
    });
  } catch (error) {
    await query(
      `UPDATE reconciliation_runs SET status=CASE WHEN attempts>=10 THEN 'attention' ELSE 'pending' END,error_code=$3,locked_until=NULL,next_attempt_at=now()+LEAST(21600,300*power(2,LEAST(attempts,6))::int)*interval '1 second',updated_at=now() WHERE id=$1 AND lease_token=$2 AND locked_until>now()`,
      [run.id, run.lease_token, paymentError(error)],
    );
    await query(
      `INSERT INTO security_alerts(code,reference) SELECT 'BILL_MISSING',id::text FROM reconciliation_runs WHERE id=$1 AND (attempts>=3 OR status='attention') ON CONFLICT DO NOTHING`,
      [run.id],
    );
  } finally {
    clearInterval(heartbeat);
  }
}
