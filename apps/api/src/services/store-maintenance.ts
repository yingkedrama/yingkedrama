import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { query, transaction } from '@shortvideo/database';
import { budget } from '@shortvideo/runtime/security';
import type { StoreProvider } from '@shortvideo/contracts';
import { storeVersion } from '../repositories/stores';
import { runtimeStoreGateway } from '../adapters/stores';
import type { StoreGatewayFactory } from '../adapters/stores';
import { encryptPaymentKey, decryptPaymentKey } from './payment-settings';
import {
  persistStoreRevocation,
  verifyStorePurchase,
  recheckStoreOrder,
} from './stores';
import { paymentError } from './payment-inbox';
import { ApiError, requireRow } from '../errors';
const eventSchema = z
  .object({
    eventId: z.string().min(1).max(200),
    reference: z.string().min(1).max(4096).nullable(),
    expectRevoked: z.boolean(),
    signedRevocation: z.boolean(),
  })
  .strict();
export async function receiveStoreNotification(
  provider: StoreProvider,
  configurationId: string,
  raw: string,
  headers: Headers,
  factory: StoreGatewayFactory = runtimeStoreGateway,
) {
  const config = requireRow(await storeVersion(configurationId));
  if (config.provider !== provider)
    throw new ApiError(400, 'STORE_CONFIG_MISMATCH', '商店通知配置不一致');
  const event = eventSchema.parse(
    await budget('store:notify', 2, () =>
      factory(config).notification(raw, headers),
    ),
  );
  const id = randomUUID();
  await transaction(async (db) => {
    if (event.signedRevocation && event.reference)
      await persistStoreRevocation(db, config, event.reference);
    await db.query(
      'INSERT INTO store_inbox(id,configuration_id,event_id,encrypted_event) VALUES($1,$2,$3,$4) ON CONFLICT(configuration_id,event_id) DO NOTHING',
      [
        id,
        config.id,
        event.eventId,
        JSON.stringify(
          encryptPaymentKey('store-event:' + id, JSON.stringify(event)),
        ),
      ],
    );
  });
}
export async function processStoreMaintenance(
  factory: StoreGatewayFactory = runtimeStoreGateway,
) {
  await query(
    "UPDATE store_inbox SET status='attention',error_code='RECOVERY_EXHAUSTED' WHERE status='processing' AND attempts>=20 AND locked_until<=now()",
  );
  await query(
    "UPDATE store_purchases SET attention=true,error_code='RECOVERY_EXHAUSTED' WHERE attempts>=20 AND locked_until<=now() AND NOT attention",
  );
  for (let i = 0; i < 3; i++) {
    const [job] = await query<{
      id: string;
      configuration_id: string;
      encrypted_event: unknown;
      lease_token: string;
    }>(
      `WITH due AS(SELECT id FROM store_inbox WHERE status IN ('pending','processing') AND next_attempt_at<=now() AND (locked_until IS NULL OR locked_until<=now()) AND attempts<20 ORDER BY next_attempt_at,id LIMIT 1 FOR UPDATE SKIP LOCKED) UPDATE store_inbox j SET status='processing',attempts=attempts+1,lease_token=gen_random_uuid(),locked_until=now()+interval '120 seconds' FROM due WHERE j.id=due.id RETURNING j.*`,
    );
    if (!job) break;
    try {
      const config = requireRow(await storeVersion(job.configuration_id));
      const event = eventSchema.parse(
        JSON.parse(
          decryptPaymentKey('store-event:' + job.id, job.encrypted_event),
        ),
      );
      if (event.reference)
        await verifyStorePurchase(
          config,
          event.reference,
          undefined,
          undefined,
          factory,
          { kind: 'inbox', id: job.id, token: job.lease_token },
          event.expectRevoked,
        );
      else
        await query(
          "UPDATE store_inbox SET status='succeeded',locked_until=NULL,error_code=NULL WHERE id=$1 AND lease_token=$2 AND locked_until>now()",
          [job.id, job.lease_token],
        );
    } catch (error) {
      await query(
        `UPDATE store_inbox SET status=CASE WHEN attempts>=20 THEN 'attention' ELSE 'pending' END,locked_until=NULL,next_attempt_at=now()+LEAST(3600,15*power(2,LEAST(attempts,8))::int)*interval '1 second',error_code=$3 WHERE id=$1 AND lease_token=$2 AND locked_until>now()`,
        [job.id, job.lease_token, paymentError(error)],
      );
    }
  }
  for (let i = 0; i < 3; i++) {
    const [job] = await query<{ order_id: string; lease_token: string }>(
      `WITH due AS(SELECT order_id FROM store_purchases WHERE NOT attention AND check_at<=now() AND (locked_until IS NULL OR locked_until<=now()) AND attempts<20 ORDER BY check_at,order_id LIMIT 1 FOR UPDATE SKIP LOCKED) UPDATE store_purchases s SET attempts=attempts+1,lease_token=gen_random_uuid(),locked_until=now()+interval '120 seconds' FROM due WHERE s.order_id=due.order_id RETURNING s.order_id,s.lease_token`,
    );
    if (!job) break;
    try {
      await recheckStoreOrder(job.order_id, factory, {
        kind: 'purchase',
        id: job.order_id,
        token: job.lease_token,
      });
      await query(
        "UPDATE store_purchases SET attempts=0,locked_until=NULL,error_code=CASE WHEN acknowledged THEN NULL ELSE 'STORE_ACK_PENDING' END WHERE order_id=$1 AND lease_token=$2 AND locked_until>now()",
        [job.order_id, job.lease_token],
      );
    } catch (error) {
      await query(
        `UPDATE store_purchases SET attention=attempts>=20,locked_until=NULL,check_at=now()+LEAST(3600,15*power(2,LEAST(attempts,8))::int)*interval '1 second',error_code=$3 WHERE order_id=$1 AND lease_token=$2 AND locked_until>now()`,
        [job.order_id, job.lease_token, paymentError(error)],
      );
    }
  }
  await query(
    `INSERT INTO security_alerts(code,reference) SELECT 'STORE_INBOX_ATTENTION',id::text FROM store_inbox WHERE status='attention' ON CONFLICT DO NOTHING`,
  );
  await query(
    `INSERT INTO security_alerts(code,reference) SELECT 'STORE_PURCHASE_ATTENTION',order_id::text FROM store_purchases WHERE attention ON CONFLICT DO NOTHING`,
  );
  await query(
    `INSERT INTO security_alerts(code,reference) SELECT 'STORE_INBOX_BACKLOG',to_char(min(created_at),'YYYY-MM-DD') FROM store_inbox WHERE status IN ('pending','processing') AND created_at<now()-interval '10 minutes' HAVING count(*)>0 ON CONFLICT DO NOTHING`,
  );
}
