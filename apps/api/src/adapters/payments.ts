import { readFileSync } from 'node:fs';
import {
  createSign,
  createVerify,
  createDecipheriv,
  randomBytes,
} from 'node:crypto';
import { z } from 'zod';
import Stripe from 'stripe';
import { limitedBody } from '@shortvideo/runtime/security';
import { downloadBill, unzipBill, parseTradeBill } from './bills';
import type { BillRow } from './bills';
import { AlipaySdk } from 'alipay-sdk';
import type { Checkout, PaymentMethod } from '@shortvideo/contracts';
import { ApiError } from '../errors';
export type ProviderName = 'stripe' | 'wechat' | 'alipay' | 'zpay';
export interface GatewayOrder {
  id: string;
  amountMinor: number;
  currency: string;
  title: string;
  method: PaymentMethod;
  expiresAt: string;
}
export interface VerifiedPayment {
  state: 'pending' | 'paid' | 'closed';
  transactionId?: string;
  amountMinor: number;
  currency: string;
  fullyRefunded: boolean;
}
export interface RefundResult {
  id: string;
  completed: boolean;
}
export interface PaymentGateway {
  name: ProviderName;
  environment: 'test' | 'live';
  merchantId: string;
  configurationId?: string;
  enabledMethods?: readonly PaymentMethod[];
  supportsStatements?: boolean;
  resolveOrder?(transactionId: string): Promise<string | undefined>;
  statement(date: string): Promise<BillRow[]>;
  create(order: GatewayOrder): Promise<Checkout>;
  lookup(order: GatewayOrder, transactionId?: string): Promise<VerifiedPayment>;
  refund(
    order: GatewayOrder,
    refundId: string,
    transactionId: string,
    providerRefundId?: string,
  ): Promise<RefundResult>;
  hook(raw: string, headers: Headers): Promise<PaymentNotification | null>;
}
export interface PaymentNotification {
  eventId: string;
  payment?: { amountMinor: number; currency: string; method: PaymentMethod };
  orderId?: string;
  transactionId?: string;
  fullRefund?: { transactionId: string; amountMinor: number; currency: string };
}
export type Gateways = Partial<Record<ProviderName, PaymentGateway>>;
export interface GatewaySelection {
  provider?: ProviderName;
  merchantId?: string;
  environment?: string;
  configurationId?: string;
  hook?: boolean;
}
export type GatewaySource =
  | Gateways
  | ((selection?: GatewaySelection) => Promise<Gateways>);
export const resolveGateways = (
  source: GatewaySource,
  selection?: GatewaySelection,
): Promise<Gateways> =>
  typeof source === 'function' ? source(selection) : Promise.resolve(source);
export const providerFor = (method: PaymentMethod): ProviderName => {
  if (method === 'app_store' || method === 'google_play')
    throw new ApiError(409, 'STORE_CHECKOUT_REQUIRED', '请使用商店购买流程');
  return method.startsWith('zpay_')
    ? 'zpay'
    : method === 'wechat'
      ? 'wechat'
      : method === 'alipay'
        ? 'alipay'
        : 'stripe';
};
const configuration = () =>
  new ApiError(503, 'PAYMENT_NOT_CONFIGURED', '该支付方式尚未开通');
const rejected = () => new ApiError(400, 'PAYMENT_INVALID', '支付校验失败');
function paymentConfiguration(
  values: NodeJS.ProcessEnv,
  configurationId?: string,
) {
  const required = (name: string) => {
    const value = values[name + '_FILE']
      ? readFileSync(values[name + '_FILE'] ?? '', 'utf8').trim()
      : values[name];
    if (!value) throw configuration();
    return value;
  };
  const file = (name: string) =>
    values[name.replace(/_FILE$/, '')] ?? readFileSync(required(name), 'utf8');
  const base = () => {
    const url = new URL(required('PAYMENT_PUBLIC_BASE_URL'));
    if (url.protocol !== 'https:') throw configuration();
    return url.origin;
  };
  const hookUrl = (provider: string) =>
    base() +
    '/payments/hooks/' +
    provider +
    (configurationId ? '?config=' + configurationId : '');
  return { required, file, base, hookUrl };
}
export function createGateways(
  values: NodeJS.ProcessEnv = process.env,
  configurationId?: string,
): Gateways {
  const gateways: Gateways = {};
  const configured = (names: string[]) =>
    names.every(
      (name) =>
        !!(
          values[name] ||
          values[name + '_FILE'] ||
          (name.endsWith('_FILE') && values[name.slice(0, -5)])
        ),
    );
  if (
    configured([
      'STRIPE_ACCOUNT_ID',
      'STRIPE_SECRET_KEY',
      'STRIPE_WEBHOOK_SECRET',
      'PAYMENT_PUBLIC_BASE_URL',
    ])
  )
    gateways.stripe = stripeGateway(values, configurationId);
  if (
    configured([
      'WECHAT_MCH_ID',
      'WECHAT_APP_ID',
      'WECHAT_PRIVATE_KEY_FILE',
      'WECHAT_CERT_SERIAL',
      'WECHAT_PLATFORM_PUBLIC_KEY_FILE',
      'WECHAT_PLATFORM_KEY_ID',
      'WECHAT_API_V3_KEY',
      'PAYMENT_PUBLIC_BASE_URL',
    ])
  )
    gateways.wechat = wechatGateway(values, configurationId);
  if (
    configured([
      'ALIPAY_APP_ID',
      'ALIPAY_SELLER_ID',
      'ALIPAY_PRIVATE_KEY_FILE',
      'ALIPAY_PUBLIC_KEY_FILE',
      'PAYMENT_PUBLIC_BASE_URL',
    ])
  )
    gateways.alipay = alipayGateway(values, configurationId);
  return gateways;
}
function stripeGateway(
  values: NodeJS.ProcessEnv,
  configurationId?: string,
): PaymentGateway {
  const { required, file, base, hookUrl } = paymentConfiguration(
    values,
    configurationId,
  );
  const client = new Stripe(required('STRIPE_SECRET_KEY'), {
    timeout: 10000,
    maxNetworkRetries: 1,
  });
  const environment = required('STRIPE_SECRET_KEY').startsWith('sk_live_')
    ? 'live'
    : 'test';
  if (values.NODE_ENV === 'production' && environment !== 'live')
    throw configuration();
  let accountCheck: Promise<void> | undefined;
  const verifyAccount = () => {
    if (!accountCheck)
      accountCheck = (async () => {
        const account = z
          .object({ id: z.string() })
          .parse(await client.rawRequest('GET', '/v1/account'));
        if (account.id !== required('STRIPE_ACCOUNT_ID')) throw rejected();
      })().catch((error) => {
        accountCheck = undefined;
        throw error;
      });
    return accountCheck;
  };
  const sessionId = async (order: GatewayOrder) => {
    const { query } = await import('@shortvideo/database');
    const [row] = await query<{ checkout: Checkout | null }>(
      'SELECT checkout FROM purchase_orders WHERE id=$1',
      [order.id],
    );
    const id = row?.checkout?.payload?.sessionId;
    if (!id)
      throw new ApiError(
        409,
        'CHECKOUT_PENDING',
        '支付请求仍在准备，请稍后查单',
      );
    return id;
  };
  return {
    name: 'stripe',
    ...(configurationId ? { configurationId } : {}),
    merchantId: required('STRIPE_ACCOUNT_ID'),
    async resolveOrder(transactionId) {
      await verifyAccount();
      const pi = await client.paymentIntents.retrieve(transactionId);
      if (pi.livemode !== (environment === 'live')) throw rejected();
      return pi.metadata.orderId
        ? z.uuid().parse(pi.metadata.orderId)
        : undefined;
    },
    async statement(date) {
      const account = z
        .object({ id: z.string() })
        .parse(await client.rawRequest('GET', '/v1/account'));
      if (account.id !== required('STRIPE_ACCOUNT_ID')) throw rejected();
      const start = Math.floor(Date.parse(date + 'T00:00:00Z') / 1000);
      const rows: BillRow[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < 100; page++) {
        const list = await client.balanceTransactions.list({
          created: { gte: start, lt: start + 86400 },
          limit: 100,
          expand: ['data.source'],
          ...(cursor ? { starting_after: cursor } : {}),
        });
        for (const item of list.data) {
          if (
            !['charge', 'payment', 'refund', 'payment_refund'].includes(
              item.type,
            )
          )
            continue;
          if (!item.source || typeof item.source === 'string') throw rejected();
          let charge: Stripe.Charge;
          let refundAmount: number | undefined,
            refundCurrency: string | undefined;
          if (item.source.object === 'charge') charge = item.source;
          else if (item.source.object === 'refund') {
            refundAmount = item.source.amount;
            refundCurrency = item.source.currency;
            const ref = item.source.charge;
            if (!ref) throw rejected();
            charge =
              typeof ref === 'string'
                ? await client.charges.retrieve(ref)
                : ref;
          } else throw rejected();
          const intent = charge.payment_intent;
          const txn = typeof intent === 'string' ? intent : intent?.id;
          if (!txn) throw rejected();
          const id = charge.metadata.orderId;
          rows.push({
            reference: item.id,
            ...(id ? { orderId: z.uuid().parse(id) } : {}),
            transactionId: txn,
            amountMinor: refundAmount ?? charge.amount,
            currency: (refundCurrency ?? charge.currency).toUpperCase(),
            kind: item.amount < 0 ? 'refund' : 'payment',
          });
        }
        if (!list.has_more) return rows;
        cursor = list.data.at(-1)?.id;
        if (!cursor) throw rejected();
      }
      throw new ApiError(
        409,
        'BILL_TOO_LARGE',
        '账单超过单次处理预算，需人工分批核对',
      );
    },
    environment,
    async create(order) {
      await verifyAccount();
      const returnUrl = base() + '/payments/return?orderId=' + order.id;
      const createSession = (cancelUrl: string) =>
        client.checkout.sessions.create(
          {
            mode: 'payment',
            client_reference_id: order.id,
            metadata: { orderId: order.id },
            payment_intent_data: { metadata: { orderId: order.id } },
            allowed_payment_method_types: ['card'],
            line_items: [
              {
                quantity: 1,
                price_data: {
                  currency: order.currency.toLowerCase(),
                  unit_amount: order.amountMinor,
                  product_data: { name: order.title },
                },
              },
            ],
            success_url: returnUrl,
            cancel_url: cancelUrl,
            expires_at: Math.floor(Date.parse(order.expiresAt) / 1000) + 1800,
          },
          { idempotencyKey: 'checkout:' + order.id },
        );
      const session = await createSession(returnUrl + '&cancelled=1').catch(
        (error: unknown) => {
          // Recover a session already created by the previous checkout request.
          if (!(error instanceof Stripe.errors.StripeIdempotencyError))
            throw error;
          return createSession(returnUrl);
        },
      );
      if (!session.url) throw configuration();
      return {
        kind: 'redirect',
        url: session.url,
        payload: { sessionId: session.id },
      };
    },
    async lookup(order, transactionId) {
      await verifyAccount();
      if (transactionId) {
        const intent = await client.paymentIntents.retrieve(transactionId, {
          expand: ['latest_charge'],
        });
        if (
          intent.metadata.orderId !== order.id ||
          intent.livemode !== (environment === 'live')
        )
          throw rejected();
        const charge = intent.latest_charge;
        return {
          state:
            intent.status === 'succeeded'
              ? 'paid'
              : intent.status === 'canceled'
                ? 'closed'
                : 'pending',
          transactionId: intent.id,
          amountMinor: intent.amount,
          currency: intent.currency.toUpperCase(),
          fullyRefunded:
            typeof charge === 'object' &&
            charge !== null &&
            charge.refunded &&
            charge.amount_refunded === charge.amount,
        };
      }
      const session = await client.checkout.sessions.retrieve(
        await sessionId(order),
        { expand: ['payment_intent.latest_charge'] },
      );
      if (
        session.client_reference_id !== order.id ||
        session.metadata?.orderId !== order.id ||
        session.livemode !== (environment === 'live')
      )
        throw rejected();
      const pi = session.payment_intent;
      const intent = typeof pi === 'object' ? pi : null;
      const charge = intent?.latest_charge;
      const amount = session.amount_total ?? 0;
      const currency = (session.currency ?? '').toUpperCase();
      return {
        state:
          session.payment_status === 'paid'
            ? 'paid'
            : session.status === 'expired'
              ? 'closed'
              : 'pending',
        ...(intent ? { transactionId: intent.id } : {}),
        amountMinor: amount,
        currency,
        fullyRefunded:
          typeof charge === 'object' &&
          charge !== null &&
          charge.refunded &&
          charge.amount_refunded === charge.amount,
      };
    },
    async refund(order, refundId, transactionId, providerRefundId) {
      await verifyAccount();
      const result = providerRefundId
        ? await client.refunds.retrieve(providerRefundId)
        : await client.refunds.create(
            {
              payment_intent: transactionId,
              amount: order.amountMinor,
              metadata: { orderId: order.id },
            },
            { idempotencyKey: 'refund:' + refundId },
          );
      if (
        result.payment_intent !== transactionId ||
        result.amount !== order.amountMinor ||
        result.currency.toUpperCase() !== order.currency ||
        result.metadata?.orderId !== order.id
      )
        throw rejected();
      if (['failed', 'canceled'].includes(result.status ?? ''))
        throw new ApiError(409, 'REFUND_FAILED', '退款失败，需人工核对');
      return { id: result.id, completed: result.status === 'succeeded' };
    },
    async hook(raw, headers) {
      let event: Stripe.Event;
      try {
        event = client.webhooks.constructEvent(
          raw,
          headers.get('stripe-signature') ?? '',
          required('STRIPE_WEBHOOK_SECRET'),
        );
      } catch {
        throw rejected();
      }
      if (
        event.livemode !== (environment === 'live') ||
        (event.account && event.account !== required('STRIPE_ACCOUNT_ID'))
      )
        throw rejected();
      if (
        ![
          'checkout.session.completed',
          'checkout.session.expired',
          'checkout.session.async_payment_succeeded',
          'payment_intent.succeeded',
          'charge.refunded',
          'refund.created',
          'refund.updated',
          'refund.failed',
        ].includes(event.type)
      )
        return null;
      const value = z
        .object({
          metadata: z.record(z.string(), z.string()).nullable().optional(),
          payment_intent: z.string().nullable().optional(),
        })
        .parse(event.data.object);
      const orderId = value.metadata?.orderId;
      const object = event.data.object as { id?: string };
      const transactionId =
        value.payment_intent ??
        (event.type === 'payment_intent.succeeded' ? object.id : undefined);
      return {
        eventId: event.id,
        ...(orderId ? { orderId: z.uuid().parse(orderId) } : {}),
        ...(transactionId ? { transactionId } : {}),
      };
    },
  };
}
export function minorFromDecimal(value: string): number {
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(value)) throw rejected();
  const [whole = '0', fraction = ''] = value.split('.');
  const amount = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  if (!Number.isSafeInteger(amount) || amount < 0) throw rejected();
  return amount;
}
export const decimalFromMinor = (value: number) =>
  `${Math.floor(value / 100)}.${String(value % 100).padStart(2, '0')}`;
function alipayGateway(
  values: NodeJS.ProcessEnv,
  configurationId?: string,
): PaymentGateway {
  const { required, file, base, hookUrl } = paymentConfiguration(
    values,
    configurationId,
  );
  const environment = values.ALIPAY_ENV === 'live' ? 'live' : 'test';
  if (values.NODE_ENV === 'production' && environment !== 'live')
    throw configuration();
  const sdk = new AlipaySdk({
    appId: required('ALIPAY_APP_ID'),
    privateKey: file('ALIPAY_PRIVATE_KEY_FILE'),
    alipayPublicKey: file('ALIPAY_PUBLIC_KEY_FILE'),
    keyType: 'PKCS8',
    signType: 'RSA2',
    camelcase: false,
    timeout: 10000,
    gateway:
      environment === 'live'
        ? 'https://openapi.alipay.com/gateway.do'
        : 'https://openapi-sandbox.dl.alipaydev.com/gateway.do',
  });
  async function call(method: string, bizContent: Record<string, unknown>) {
    const response: unknown = await sdk.exec(
      method,
      { bizContent },
      { validateSign: true },
    );
    return z.object({ code: z.string() }).passthrough().parse(response);
  }
  return {
    name: 'alipay',
    ...(configurationId ? { configurationId } : {}),
    merchantId: required('ALIPAY_SELLER_ID'),
    async statement(date) {
      const response = await call(
        'alipay.data.dataservice.bill.downloadurl.query',
        { billType: 'trade', billDate: date },
      );
      const result = z
        .object({ code: z.literal('10000'), bill_download_url: z.string() })
        .parse(response);
      const url = new URL(result.bill_download_url);
      // Older responses use HTTP for this known host; require TLS for the actual request.
      if (
        url.hostname === 'dwbillcenter.alipay.com' ||
        url.hostname === 'dwbillcenter.alipaydev.com'
      )
        url.protocol = 'https:';
      const data = await downloadBill(
        url.toString(),
        environment === 'live'
          ? ['dwbillcenter.alipay.com']
          : ['dwbillcenter.alipaydev.com'],
      );
      const files = await unzipBill(data);
      if (files.length !== 1) throw rejected();
      return parseTradeBill(files[0] ?? Buffer.alloc(0), 'alipay');
    },
    environment,
    async create(order) {
      if (order.currency !== 'CNY')
        throw new ApiError(
          400,
          'CURRENCY_UNSUPPORTED',
          '支付宝仅支持本站人民币商品',
        );
      return {
        kind: 'alipay_app',
        orderInfo: sdk.sdkExec('alipay.trade.app.pay', {
          notifyUrl: hookUrl('alipay'),
          bizContent: {
            outTradeNo: order.id,
            subject: order.title,
            totalAmount: decimalFromMinor(order.amountMinor),
            productCode: 'QUICK_MSECURITY_PAY',
            timeoutExpress: '30m',
          },
        }),
      };
    },
    async lookup(order) {
      const response = await call('alipay.trade.query', {
        outTradeNo: order.id,
      });
      if (response.code === '40004')
        return {
          state: 'pending',
          amountMinor: order.amountMinor,
          currency: 'CNY',
          fullyRefunded: false,
        };
      const data = z
        .object({
          code: z.literal('10000'),
          out_trade_no: z.string(),
          trade_no: z.string(),
          total_amount: z.string(),
          trade_status: z.string(),
          buyer_pay_amount: z.string().optional(),
          refund_fee: z.string().optional(),
        })
        .parse(response);
      if (data.out_trade_no !== order.id) throw rejected();
      return {
        state:
          (data.refund_fee !== undefined &&
            minorFromDecimal(data.refund_fee) === order.amountMinor) ||
          ['TRADE_SUCCESS', 'TRADE_FINISHED'].includes(data.trade_status)
            ? 'paid'
            : data.trade_status === 'TRADE_CLOSED'
              ? 'closed'
              : 'pending',
        transactionId: data.trade_no,
        amountMinor: minorFromDecimal(data.total_amount),
        currency: 'CNY',
        fullyRefunded:
          data.refund_fee !== undefined &&
          minorFromDecimal(data.refund_fee) === order.amountMinor,
      };
    },
    async refund(order, refundId, transactionId) {
      const response = await call('alipay.trade.refund', {
        tradeNo: transactionId,
        outTradeNo: order.id,
        outRequestNo: refundId,
        refundAmount: decimalFromMinor(order.amountMinor),
      });
      const data = z
        .object({ code: z.literal('10000'), trade_no: z.string() })
        .parse(response);
      if (data.trade_no !== transactionId) throw rejected();
      return { id: refundId, completed: true };
    },
    async hook(raw) {
      const params = Object.fromEntries(new URLSearchParams(raw));
      if (
        params.app_id !== required('ALIPAY_APP_ID') ||
        params.seller_id !== required('ALIPAY_SELLER_ID') ||
        !sdk.checkNotifySignV2(params)
      )
        throw rejected();
      const full =
        params.trade_status === 'TRADE_CLOSED' &&
        params.refund_fee &&
        params.total_amount &&
        minorFromDecimal(params.refund_fee) ===
          minorFromDecimal(params.total_amount) &&
        params.trade_no;
      return {
        eventId: z.string().min(1).max(200).parse(params.notify_id),
        orderId: z.uuid().parse(params.out_trade_no),
        ...(full
          ? {
              fullRefund: {
                transactionId: full,
                amountMinor: minorFromDecimal(params.total_amount ?? ''),
                currency: 'CNY',
              },
            }
          : {}),
      };
    },
  };
}
function wechatGateway(
  values: NodeJS.ProcessEnv,
  configurationId?: string,
): PaymentGateway {
  const { required, file, base, hookUrl } = paymentConfiguration(
    values,
    configurationId,
  );
  const privateKey = file('WECHAT_PRIVATE_KEY_FILE'),
    publicKey = file('WECHAT_PLATFORM_PUBLIC_KEY_FILE');
  const mch = required('WECHAT_MCH_ID'),
    appId = required('WECHAT_APP_ID'),
    serial = required('WECHAT_CERT_SERIAL'),
    platformSerial = required('WECHAT_PLATFORM_KEY_ID');
  const sign = (value: string) => {
    const signer = createSign('RSA-SHA256');
    signer.update(value);
    return signer.sign(privateKey, 'base64');
  };
  function verifyResponse(raw: string, headers: Headers) {
    const timestamp = headers.get('wechatpay-timestamp') ?? '',
      nonce = headers.get('wechatpay-nonce') ?? '',
      signature = headers.get('wechatpay-signature') ?? '';
    if (
      !/^\d+$/.test(timestamp) ||
      Math.abs(Date.now() / 1000 - Number(timestamp)) > 300 ||
      headers.get('wechatpay-serial') !== platformSerial
    )
      throw rejected();
    const verifier = createVerify('RSA-SHA256');
    verifier.update(timestamp + '\n' + nonce + '\n' + raw + '\n');
    if (!verifier.verify(publicKey, signature, 'base64')) throw rejected();
  }
  async function call(
    method: 'GET' | 'POST',
    path: string,
    body?: Record<string, unknown>,
  ) {
    const data = body ? JSON.stringify(body) : '',
      nonce = randomBytes(16).toString('hex'),
      timestamp = String(Math.floor(Date.now() / 1000));
    const signature = sign(
      method +
        '\n' +
        path +
        '\n' +
        timestamp +
        '\n' +
        nonce +
        '\n' +
        data +
        '\n',
    );
    const response = await fetch('https://api.mch.weixin.qq.com' + path, {
      method,
      headers: {
        Authorization: `WECHATPAY2-SHA256-RSA2048 mchid="${mch}",nonce_str="${nonce}",timestamp="${timestamp}",serial_no="${serial}",signature="${signature}"`,
        'content-type': 'application/json',
        Accept: 'application/json',
        'Wechatpay-Serial': platformSerial,
      },
      ...(body ? { body: data } : {}),
      signal: AbortSignal.timeout(10000),
    });
    const raw = new TextDecoder('utf-8', { fatal: true }).decode(
      await limitedBody(response, 1024 * 1024, 10000),
    );
    verifyResponse(raw, response.headers);
    if (!response.ok) {
      const error = z.object({ code: z.string() }).safeParse(JSON.parse(raw));
      if (
        error.success &&
        ['ORDER_NOT_EXIST', 'RESOURCE_NOT_EXISTS'].includes(error.data.code)
      )
        return null;
      throw new ApiError(503, 'WECHAT_UNAVAILABLE', '微信支付暂不可用');
    }
    return JSON.parse(raw) as unknown;
  }
  return {
    name: 'wechat',
    ...(configurationId ? { configurationId } : {}),
    merchantId: mch,
    async statement(date) {
      const response = z
        .object({
          download_url: z.string(),
          hash_type: z.literal('SHA1'),
          hash_value: z.string().regex(/^[a-f0-9]{40}$/i),
        })
        .parse(
          await call(
            'GET',
            '/v3/bill/tradebill?bill_date=' + date + '&bill_type=ALL',
          ),
        );
      const url = new URL(response.download_url);
      if (
        url.origin !== 'https://api.mch.weixin.qq.com' ||
        !url.pathname.startsWith('/v3/billdownload/')
      )
        throw rejected();
      const nonce = randomBytes(16).toString('hex'),
        timestamp = String(Math.floor(Date.now() / 1000));
      const signature = sign(
        'GET\n' +
          url.pathname +
          url.search +
          '\n' +
          timestamp +
          '\n' +
          nonce +
          '\n\n',
      );
      const data = await downloadBill(
        response.download_url,
        ['api.mch.weixin.qq.com'],
        {
          Authorization: `WECHATPAY2-SHA256-RSA2048 mchid="${mch}",nonce_str="${nonce}",timestamp="${timestamp}",serial_no="${serial}",signature="${signature}"`,
        },
      );
      const { createHash } = await import('node:crypto');
      if (
        createHash('sha1').update(data).digest('hex') !==
        response.hash_value.toLowerCase()
      )
        throw rejected();
      return parseTradeBill(data, 'wechat');
    },
    environment: 'live',
    async create(order) {
      if (order.currency !== 'CNY')
        throw new ApiError(
          400,
          'CURRENCY_UNSUPPORTED',
          '微信支付仅支持本站人民币商品',
        );
      const response = z.object({ prepay_id: z.string() }).parse(
        await call('POST', '/v3/pay/transactions/app', {
          appid: appId,
          mchid: mch,
          description: order.title,
          out_trade_no: order.id.replace(/-/g, ''),
          notify_url: hookUrl('wechat'),
          amount: { total: order.amountMinor, currency: 'CNY' },
        }),
      );
      const timestamp = String(Math.floor(Date.now() / 1000)),
        nonce = randomBytes(16).toString('hex');
      return {
        kind: 'wechat_app',
        payload: {
          appid: appId,
          partnerid: mch,
          prepayid: response.prepay_id,
          package: 'Sign=WXPay',
          noncestr: nonce,
          timestamp,
          sign: sign(
            appId +
              '\n' +
              timestamp +
              '\n' +
              nonce +
              '\n' +
              response.prepay_id +
              '\n',
          ),
        },
      };
    },
    async lookup(order) {
      const response = await call(
        'GET',
        '/v3/pay/transactions/out-trade-no/' +
          encodeURIComponent(order.id.replace(/-/g, '')) +
          '?mchid=' +
          encodeURIComponent(mch),
      );
      if (response === null)
        return {
          state: 'pending',
          amountMinor: order.amountMinor,
          currency: order.currency,
          fullyRefunded: false,
        };
      const data = z
        .object({
          appid: z.literal(appId),
          mchid: z.literal(mch),
          out_trade_no: z.literal(order.id.replace(/-/g, '')),
          trade_state: z.string(),
          transaction_id: z.string().optional(),
          amount: z.object({ total: z.number().int(), currency: z.string() }),
        })
        .parse(response);
      return {
        state: ['SUCCESS', 'REFUND'].includes(data.trade_state)
          ? 'paid'
          : ['CLOSED', 'REVOKED', 'PAYERROR'].includes(data.trade_state)
            ? 'closed'
            : 'pending',
        ...(data.transaction_id ? { transactionId: data.transaction_id } : {}),
        amountMinor: data.amount.total,
        currency: data.amount.currency,
        fullyRefunded: false,
      };
    },
    async refund(order, refundId, transactionId) {
      let response = await call(
        'GET',
        '/v3/refund/domestic/refunds/' + encodeURIComponent(refundId),
      );
      if (!response)
        response = await call('POST', '/v3/refund/domestic/refunds', {
          transaction_id: transactionId,
          out_refund_no: refundId,
          notify_url: hookUrl('wechat'),
          amount: {
            refund: order.amountMinor,
            total: order.amountMinor,
            currency: order.currency,
          },
        });
      const data = z
        .object({
          refund_id: z.string(),
          status: z.string(),
          out_refund_no: z.literal(refundId),
          transaction_id: z.literal(transactionId),
          amount: z.object({
            refund: z.literal(order.amountMinor),
            total: z.literal(order.amountMinor),
          }),
        })
        .parse(response);
      if (['CLOSED', 'ABNORMAL'].includes(data.status))
        throw new ApiError(409, 'REFUND_FAILED', '微信退款需人工核对');
      return { id: data.refund_id, completed: data.status === 'SUCCESS' };
    },
    async hook(raw, headers) {
      verifyResponse(raw, headers);
      const event = z
        .object({
          id: z.string().max(200),
          resource: z.object({
            algorithm: z.literal('AEAD_AES_256_GCM'),
            ciphertext: z.string(),
            nonce: z.string(),
            associated_data: z.string().optional(),
          }),
        })
        .parse(JSON.parse(raw));
      const encrypted = Buffer.from(event.resource.ciphertext, 'base64'),
        secret = Buffer.from(required('WECHAT_API_V3_KEY'));
      if (secret.length !== 32) throw configuration();
      let decrypted: string;
      try {
        const decipher = createDecipheriv(
          'aes-256-gcm',
          secret,
          event.resource.nonce,
        );
        decipher.setAuthTag(encrypted.subarray(-16));
        decipher.setAAD(Buffer.from(event.resource.associated_data ?? ''));
        decrypted = Buffer.concat([
          decipher.update(encrypted.subarray(0, -16)),
          decipher.final(),
        ]).toString('utf8');
      } catch {
        throw rejected();
      }
      const value = z
        .object({
          mchid: z.literal(mch),
          out_trade_no: z.string().regex(/^[a-f0-9]{32}$/),
          transaction_id: z.string().optional(),
          refund_status: z.string().optional(),
          amount: z
            .object({
              refund: z.number().int().optional(),
              total: z.number().int(),
              currency: z.literal('CNY').default('CNY'),
            })
            .optional(),
        })
        .parse(JSON.parse(decrypted));
      const n = value.out_trade_no;
      return {
        eventId: event.id,
        ...(value.refund_status === 'SUCCESS' &&
        value.transaction_id &&
        value.amount &&
        value.amount.refund === value.amount.total
          ? {
              fullRefund: {
                transactionId: value.transaction_id,
                amountMinor: value.amount.total,
                currency: value.amount.currency,
              },
            }
          : {}),
        orderId: z
          .uuid()
          .parse(
            n.slice(0, 8) +
              '-' +
              n.slice(8, 12) +
              '-' +
              n.slice(12, 16) +
              '-' +
              n.slice(16, 20) +
              '-' +
              n.slice(20),
          ),
      };
    },
  };
}
