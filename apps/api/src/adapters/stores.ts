import { createSign, X509Certificate } from 'node:crypto';
import {
  SignedDataVerifier,
  Environment,
  Type,
  InAppOwnershipType,
} from '@apple/app-store-server-library';
import { JWT, OAuth2Client } from 'google-auth-library';
import { z } from 'zod';
import { limitedBody } from '@shortvideo/runtime/security';
import { currencyDigits } from '@shortvideo/contracts';
import type { StoreConfig } from '../repositories/stores';
import {
  storeCredentials,
  storeFieldsComplete,
} from '../services/store-settings';
import { ApiError } from '../errors';
import { appleRootCertificates } from './apple-roots';

export interface StoreFact {
  state: 'paid' | 'pending' | 'cancelled';
  transactionId: string;
  sku: string;
  accountToken: string;
  amountMinor: number;
  currency: string;
  revoked: boolean;
  acknowledged: boolean;
}
export interface StoreEvent {
  eventId: string;
  reference: string | null;
  expectRevoked: boolean;
  signedRevocation: boolean;
}
export interface StoreGateway {
  verify(reference: string): Promise<StoreFact>;
  notification(raw: string, headers: Headers): Promise<StoreEvent>;
  acknowledge(reference: string, sku: string): Promise<void>;
}
export type StoreGatewayFactory = (config: StoreConfig) => StoreGateway;
const invalid = () =>
  new ApiError(400, 'STORE_PURCHASE_INVALID', '商店购买验证失败');
export function minorUnits(
  value: bigint,
  decimals: number,
  currency: string,
): number {
  if (!Intl.supportedValuesOf('currency').includes(currency)) throw invalid();
  const digits = currencyDigits(currency);
  if (digits === undefined || digits > decimals || value <= 0n)
    throw new ApiError(
      409,
      'STORE_PRICE_UNAVAILABLE',
      '商店未返回可记账的价格',
    );
  const scale = 10n ** BigInt(decimals - digits);
  if (value % scale !== 0n || value / scale > 100000000n) throw invalid();
  return Number(value / scale);
}
async function jsonRequest(url: string, init: RequestInit = {}) {
  const response = await fetch(url, {
    ...init,
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
  });
  const raw = await limitedBody(response, 1024 * 1024, 10000);
  if (!response.ok)
    throw new ApiError(
      response.status === 404 ? 409 : 503,
      'STORE_LOOKUP_FAILED',
      '商店暂时未能确认购买，请稍后恢复购买',
    );
  return raw.length
    ? (JSON.parse(
        new TextDecoder('utf-8', { fatal: true }).decode(raw),
      ) as unknown)
    : {};
}
const clients = new Map<string, StoreGateway>();
export const runtimeStoreGateway: StoreGatewayFactory = (config) => {
  const cached = clients.get(config.id);
  if (cached) return cached;
  const secret = storeCredentials(config);
  if (
    !storeFieldsComplete(
      config.provider,
      config.public_config.fields,
      secret,
      config.environment,
    )
  )
    throw new ApiError(503, 'STORE_NOT_CONFIGURED', '商店凭证尚未配置完成');
  const client =
    config.provider === 'app_store'
      ? appleGateway(config, secret)
      : googleGateway(config, secret);
  if (clients.size >= 8) clients.delete(clients.keys().next().value ?? '');
  const guarded: StoreGateway = {
    verify: async (reference) => {
      try {
        return await client.verify(reference);
      } catch (error) {
        if (error instanceof z.ZodError || error instanceof SyntaxError)
          throw invalid();
        throw error;
      }
    },
    notification: async (raw, headers) => {
      try {
        return await client.notification(raw, headers);
      } catch (error) {
        if (error instanceof z.ZodError || error instanceof SyntaxError)
          throw invalid();
        throw error;
      }
    },
    acknowledge: (reference, sku) => client.acknowledge(reference, sku),
  };
  clients.set(config.id, guarded);
  return guarded;
};
export function appleGateway(
  config: StoreConfig,
  secret: Record<string, string>,
): StoreGateway {
  const fields = config.public_config.fields;
  const environment =
    config.environment === 'live'
      ? Environment.PRODUCTION
      : Environment.SANDBOX;
  const roots = appleRootCertificates.map((root) => {
    const bytes = Buffer.from(root.der, 'base64');
    if (new X509Certificate(bytes).fingerprint256 !== root.sha256)
      throw new Error('Apple anchor pin mismatch');
    return bytes;
  });
  const verifier = new SignedDataVerifier(
    roots,
    true,
    environment,
    config.app_identifier,
    fields.appAppleId ? Number(fields.appAppleId) : undefined,
  );
  function token() {
    const now = Math.floor(Date.now() / 1000),
      head = Buffer.from(
        JSON.stringify({ alg: 'ES256', kid: fields.keyId, typ: 'JWT' }),
      ).toString('base64url');
    const body = Buffer.from(
      JSON.stringify({
        iss: fields.issuerId,
        iat: now,
        exp: now + 300,
        aud: 'appstoreconnect-v1',
        bid: config.app_identifier,
      }),
    ).toString('base64url');
    const unsigned = head + '.' + body,
      signer = createSign('SHA256');
    signer.update(unsigned);
    signer.end();
    return (
      unsigned +
      '.' +
      signer.sign(
        { key: secret.privateKey ?? '', dsaEncoding: 'ieee-p1363' },
        'base64url',
      )
    );
  }
  return {
    async verify(reference) {
      if (!/^\d{1,40}$/.test(reference)) throw invalid();
      const host =
        environment === Environment.PRODUCTION
          ? 'https://api.storekit.itunes.apple.com'
          : 'https://api.storekit-sandbox.itunes.apple.com';
      const data = z
        .object({ signedTransactionInfo: z.string().max(32768) })
        .parse(
          await jsonRequest(host + '/inApps/v1/transactions/' + reference, {
            headers: { authorization: 'Bearer ' + token() },
          }),
        );
      const fact = await verifier
        .verifyAndDecodeTransaction(data.signedTransactionInfo)
        .catch(() => {
          throw invalid();
        });
      if (
        fact.transactionId !== reference ||
        fact.bundleId !== config.app_identifier ||
        fact.environment !== environment ||
        fact.type !== Type.NON_CONSUMABLE ||
        fact.quantity !== 1 ||
        fact.inAppOwnershipType !== InAppOwnershipType.PURCHASED ||
        !fact.productId ||
        !z.uuid().safeParse(fact.appAccountToken).success ||
        !Number.isSafeInteger(fact.price) ||
        !fact.currency ||
        !fact.purchaseDate ||
        fact.purchaseDate > Date.now() + 300000
      )
        throw invalid();
      if (
        fact.revocationPercentage !== undefined &&
        fact.revocationPercentage > 0 &&
        fact.revocationPercentage < 100000
      )
        throw new ApiError(
          409,
          'STORE_PARTIAL_REFUND_REVIEW',
          '商店部分退款需要人工核对',
        );
      return {
        state: 'paid',
        transactionId: reference,
        sku: fact.productId,
        accountToken: (fact.appAccountToken ?? '').toLowerCase(),
        amountMinor: minorUnits(BigInt(fact.price ?? 0), 3, fact.currency),
        currency: fact.currency,
        revoked: !!fact.revocationDate,
        acknowledged: true,
      };
    },
    async notification(raw) {
      const payload = z
        .object({ signedPayload: z.string().max(262144) })
        .strict()
        .parse(JSON.parse(raw));
      const event = await verifier
        .verifyAndDecodeNotification(payload.signedPayload)
        .catch(() => {
          throw invalid();
        });
      if (!event.notificationUUID) throw invalid();
      const data = event.data?.signedTransactionInfo
        ? await verifier
            .verifyAndDecodeTransaction(event.data.signedTransactionInfo)
            .catch(() => {
              throw invalid();
            })
        : null;
      if (
        data &&
        (data.bundleId !== config.app_identifier ||
          data.environment !== environment)
      )
        throw invalid();
      return {
        eventId: event.notificationUUID,
        reference: data?.transactionId ?? null,
        expectRevoked: !!data?.revocationDate,
        signedRevocation:
          !!data?.revocationDate &&
          !(
            data.revocationPercentage !== undefined &&
            data.revocationPercentage > 0 &&
            data.revocationPercentage < 100000
          ),
      };
    },
    async acknowledge() {
      /* StoreKit transaction is finished on-device only after server commit. */
    },
  };
}
export function googleGateway(
  config: StoreConfig,
  secret: Record<string, string>,
): StoreGateway {
  const fields = config.public_config.fields;
  const auth = new JWT({
    email: fields.serviceAccountEmail ?? '',
    key: secret.privateKey ?? '',
    scopes: ['https://www.googleapis.com/auth/androidpublisher'],
    transporterOptions: { timeout: 10000, retry: false },
  });
  const push = new OAuth2Client({
    transporterOptions: { timeout: 10000, retry: false },
  });
  const base =
    'https://androidpublisher.googleapis.com/androidpublisher/v3/applications/' +
    encodeURIComponent(config.app_identifier);
  const request = async (path: string, method = 'GET') => {
    const credential = await auth.authorize();
    if (!credential.access_token) throw invalid();
    return jsonRequest(base + path, {
      method,
      headers: {
        authorization: 'Bearer ' + credential.access_token,
        'content-type': 'application/json',
      },
      ...(method === 'POST' ? { body: '{}' } : {}),
    });
  };
  return {
    async verify(reference) {
      const data = z
        .object({
          orderId: z.string().max(200).optional(),
          obfuscatedExternalAccountId: z.string().regex(/^[a-f0-9]{64}$/),
          testPurchaseContext: z.unknown().optional(),
          acknowledgementState: z.string(),
          purchaseStateContext: z.object({
            purchaseState: z.enum(['PURCHASED', 'PENDING', 'CANCELLED']),
          }),
          productLineItem: z
            .array(
              z.object({
                productId: z.string(),
                productOfferDetails: z
                  .object({
                    quantity: z.number().int().optional(),
                    rentOfferDetails: z.unknown().optional(),
                    preorderOfferDetails: z.unknown().optional(),
                    consumptionState: z.string().optional(),
                  })
                  .optional(),
              }),
            )
            .length(1),
        })
        .parse(
          await request(
            '/purchases/productsv2/tokens/' + encodeURIComponent(reference),
          ),
        );
      const environment =
          data.testPurchaseContext !== undefined ? 'test' : 'live',
        line = data.productLineItem[0];
      if (
        environment !== config.environment ||
        !line ||
        (line.productOfferDetails?.quantity ?? 1) !== 1 ||
        line.productOfferDetails?.rentOfferDetails !== undefined ||
        line.productOfferDetails?.preorderOfferDetails !== undefined ||
        line.productOfferDetails?.consumptionState ===
          'CONSUMPTION_STATE_CONSUMED'
      )
        throw invalid();
      const common = {
        transactionId: data.orderId ?? '',
        sku: line.productId,
        accountToken: data.obfuscatedExternalAccountId,
        amountMinor: 0,
        currency: '',
        revoked: false,
        acknowledged:
          data.acknowledgementState === 'ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED',
      };
      if (data.purchaseStateContext.purchaseState === 'PENDING')
        return { ...common, state: 'pending' };
      if (!data.orderId) throw invalid();
      const order = z
        .object({
          orderId: z.string(),
          purchaseToken: z.string(),
          state: z.string(),
          total: z
            .object({
              currencyCode: z.string(),
              units: z.string().regex(/^\d+$/).default('0'),
              nanos: z.number().int().min(0).max(999999999).default(0),
            })
            .optional(),
          lineItems: z.array(z.object({ productId: z.string() })).length(1),
        })
        .parse(await request('/orders/' + encodeURIComponent(data.orderId)));
      if (
        order.orderId !== data.orderId ||
        order.purchaseToken !== reference ||
        order.lineItems[0]?.productId !== line.productId
      )
        throw invalid();
      if (order.state === 'PARTIALLY_REFUNDED')
        throw new ApiError(
          409,
          'STORE_PARTIAL_REFUND_REVIEW',
          '商店部分退款需要人工核对',
        );
      if (
        !['PROCESSED', 'REFUNDED', 'CANCELED', 'PENDING_REFUND'].includes(
          order.state,
        )
      )
        return { ...common, state: 'pending' };
      if (
        data.purchaseStateContext.purchaseState === 'CANCELLED' &&
        !['CANCELED', 'REFUNDED'].includes(order.state)
      )
        return { ...common, state: 'pending' };
      const revoked = order.state === 'REFUNDED' || order.state === 'CANCELED';
      const total = order.total,
        amount = total
          ? BigInt(total.units) * 1000000000n + BigInt(total.nanos)
          : 0n;
      if (!revoked && (!total || amount <= 0n))
        throw new ApiError(
          409,
          'STORE_PRICE_UNAVAILABLE',
          '商店未返回原始付款金额',
        );
      return {
        ...common,
        state: order.state === 'CANCELED' ? 'cancelled' : 'paid',
        amountMinor:
          total && amount > 0n ? minorUnits(amount, 9, total.currencyCode) : 0,
        currency: total?.currencyCode ?? '',
        revoked,
      };
    },
    async acknowledge(reference, sku) {
      await request(
        '/purchases/products/' +
          encodeURIComponent(sku) +
          '/tokens/' +
          encodeURIComponent(reference) +
          ':acknowledge',
        'POST',
      );
    },
    async notification(raw, headers) {
      const bearer = /^Bearer (\S+)$/.exec(
        headers.get('authorization') ?? '',
      )?.[1];
      if (!bearer || bearer.length > 16384) throw invalid();
      const audience =
        config.public_config.publicBaseUrl +
        '/payments/store/google_play/' +
        config.id;
      const ticket = await push
        .verifyIdToken({ idToken: bearer, audience })
        .catch(() => {
          throw invalid();
        });
      const identity = ticket.getPayload();
      if (
        !identity ||
        identity.email !== fields.pushServiceAccountEmail ||
        identity.email_verified !== true
      )
        throw invalid();
      const envelope = z
        .object({
          message: z.object({
            messageId: z.string().min(1).max(200),
            data: z.string().max(32768),
          }),
        })
        .parse(JSON.parse(raw));
      const event = z
        .object({
          packageName: z.literal(config.app_identifier),
          oneTimeProductNotification: z
            .object({ purchaseToken: z.string().min(1).max(4096) })
            .optional(),
          voidedPurchaseNotification: z
            .object({ purchaseToken: z.string().min(1).max(4096) })
            .optional(),
          testNotification: z.unknown().optional(),
        })
        .parse(
          JSON.parse(
            Buffer.from(envelope.message.data, 'base64').toString('utf8'),
          ),
        );
      const reference =
        event.oneTimeProductNotification?.purchaseToken ??
        event.voidedPurchaseNotification?.purchaseToken ??
        null;
      if (!reference && event.testNotification === undefined) throw invalid();
      return {
        eventId: envelope.message.messageId,
        reference,
        expectRevoked: !!event.voidedPurchaseNotification,
        signedRevocation: false,
      };
    },
  };
}
