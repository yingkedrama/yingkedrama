import { createHash, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { limitedBody } from '@shortvideo/runtime/security';
import { query } from '@shortvideo/database';
import type { PaymentMethod } from '@shortvideo/contracts';
import type { GatewayOrder, PaymentGateway } from './payments';
import { minorFromDecimal } from './payments';
import { ApiError } from '../errors';

export interface ZpayConfig {
  pid: string;
  key: string;
  publicBaseUrl: string;
  alipayEnabled: boolean;
  wechatEnabled: boolean;
  alipayCid: string;
  wechatCid: string;
}
const invalid = () => new ApiError(400, 'PAYMENT_INVALID', 'ZPAY 支付校验失败');
const invalidResponse = () =>
  new ApiError(502, 'ZPAY_INVALID_RESPONSE', 'ZPAY 响应格式异常，请稍后重试');
const unavailable = () =>
  new ApiError(503, 'ZPAY_UNAVAILABLE', 'ZPAY 暂不可用，请稍后核对');
const successCode = z.union([z.literal(1), z.literal('1')]);
const resultSchema = z.object({
  code: z.union([z.number().int(), z.string().min(1).max(32)]),
  msg: z.string().optional(),
});
const scalar = z.union([
  z.string().min(1).max(200),
  z.number().int().safe().nonnegative().transform(String),
]);
const orderFields = z.object({
  code: successCode,
  pid: scalar,
  out_trade_no: z.string(),
  type: z.enum(['wxpay', 'alipay']),
  money: z.string(),
});
const orderSchema = z.discriminatedUnion('status', [
  orderFields.extend({
    status: z.literal([0, '0']),
    trade_no: scalar.nullable(),
  }),
  orderFields.extend({ status: successCode, trade_no: scalar }),
]);
export function zpaySign(values: Record<string, string>, key: string): string {
  const text = Object.keys(values)
    .filter((k) => k !== 'sign' && k !== 'sign_type' && values[k] !== '')
    .sort()
    .map((k) => k + '=' + values[k])
    .join('&');
  return createHash('md5')
    .update(text + key, 'utf8')
    .digest('hex');
}
export function zpayParameters(raw: string): Record<string, string> {
  if (Buffer.byteLength(raw) > 16384) throw invalid();
  const result: Record<string, string> = Object.create(null) as Record<
    string,
    string
  >;
  for (const [key, value] of new URLSearchParams(raw)) {
    if (Object.hasOwn(result, key) || key.length > 100 || value.length > 4096)
      throw invalid();
    result[key] = value;
  }
  return result;
}
const compact = (id: string) => z.uuid().parse(id).replaceAll('-', '');
const uuid = (id: string) => {
  if (!/^[a-f0-9]{32}$/.test(id)) throw invalid();
  return z
    .uuid()
    .parse(id.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5'));
};
export function zpayGateway(
  config: ZpayConfig,
  request: typeof fetch = fetch,
): PaymentGateway {
  const methodType = (method: PaymentMethod) => {
    if (method === 'zpay_wechat') return 'wxpay';
    if (method === 'zpay_alipay') return 'alipay';
    throw invalid();
  };
  const checkOrder = (order: GatewayOrder) => {
    if (
      order.currency !== 'CNY' ||
      !Number.isSafeInteger(order.amountMinor) ||
      order.amountMinor <= 0
    )
      throw invalid();
    return methodType(order.method);
  };
  const money = (amount: number) =>
    Math.floor(amount / 100) + '.' + String(amount % 100).padStart(2, '0');
  const call = async (
    params: Record<string, string>,
    post = false,
  ): Promise<unknown> => {
    const body = new URLSearchParams({
      pid: config.pid,
      key: config.key,
      ...params,
    });
    const response = await request(
      'https://zpayz.cn/api.php' + (post ? '?act=refund' : '?' + body),
      {
        method: post ? 'POST' : 'GET',
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
        ...(post ? { body } : {}),
        headers: { Accept: 'application/json' },
      },
    ).catch(() => {
      throw unavailable();
    });
    if (!response.ok) throw unavailable();
    try {
      const value: unknown = JSON.parse(
        new TextDecoder('utf-8', { fatal: true }).decode(
          await limitedBody(response, 65536, 10000),
        ),
      );
      // ZPAY can return the response object inside a JSON string.
      return typeof value === 'string' ? (JSON.parse(value) as unknown) : value;
    } catch {
      throw invalidResponse();
    }
  };
  const enabledMethods: PaymentMethod[] = [];
  if (config.wechatEnabled) enabledMethods.push('zpay_wechat');
  if (config.alipayEnabled) enabledMethods.push('zpay_alipay');
  return {
    name: 'zpay',
    merchantId: config.pid,
    environment: 'live',
    enabledMethods,
    supportsStatements: false,
    async statement() {
      throw new ApiError(
        409,
        'BILL_UNSUPPORTED',
        'ZPAY 文档未提供账单下载接口',
      );
    },
    async create(order) {
      const type = checkOrder(order);
      if (!enabledMethods.includes(order.method))
        throw new ApiError(
          503,
          'PAYMENT_NOT_CONFIGURED',
          '此 ZPAY 支付方式尚未启用',
        );
      const params: Record<string, string> = {
        pid: config.pid,
        type,
        out_trade_no: compact(order.id),
        money: money(order.amountMinor),
        name: Array.from(order.title).slice(0, 100).join(''),
        notify_url: new URL('/payments/hooks/zpay', config.publicBaseUrl).href,
        return_url: new URL('/payments/return', config.publicBaseUrl).href,
        cid: type === 'wxpay' ? config.wechatCid : config.alipayCid,
      };
      // A deterministic signed checkout avoids an uncertain server-side create retry.
      return {
        kind: 'redirect',
        url:
          'https://zpayz.cn/submit.php?' +
          new URLSearchParams({
            ...params,
            sign: zpaySign(params, config.key),
            sign_type: 'MD5',
          }),
      };
    },
    async lookup(order, transactionId) {
      const type = checkOrder(order);
      const response = await call({
        act: 'order',
        out_trade_no: compact(order.id),
      });
      const result = resultSchema.safeParse(response);
      if (!result.success) throw invalidResponse();
      if (!successCode.safeParse(result.data.code).success) {
        const reason = result.data.msg?.trim();
        if (reason === '请传入订单号或者交易号' || reason === '订单不存在')
          throw new ApiError(
            502,
            'ZPAY_ORDER_NOT_FOUND',
            'ZPAY 未识别该订单，请在商户后台核对订单号',
          );
        if (reason === '商户pid不存在或key错误，请检查')
          throw new ApiError(
            502,
            'ZPAY_CREDENTIALS_REJECTED',
            'ZPAY 拒绝了商户凭证，请核对 PID 和密钥',
          );
        throw new ApiError(
          502,
          'ZPAY_QUERY_REJECTED',
          'ZPAY 未能核对该订单，请在商户后台确认付款结果',
        );
      }
      const parsed = orderSchema.safeParse(response);
      if (!parsed.success) throw invalidResponse();
      const data = parsed.data;
      if (
        data.pid !== config.pid ||
        data.out_trade_no !== compact(order.id) ||
        data.type !== type ||
        (transactionId && data.trade_no !== transactionId)
      )
        throw invalid();
      const amountMinor = minorFromDecimal(data.money);
      if (amountMinor !== order.amountMinor) throw invalid();
      return {
        state: data.status === 1 || data.status === '1' ? 'paid' : 'pending',
        ...(data.trade_no === null ? {} : { transactionId: data.trade_no }),
        amountMinor,
        currency: 'CNY',
        fullyRefunded: false,
      };
    },
    async hook(raw) {
      const params = zpayParameters(raw);
      if (
        params.pid !== config.pid ||
        params.sign_type !== 'MD5' ||
        !/^[a-f0-9]{32}$/.test(params.sign ?? '') ||
        !timingSafeEqual(
          Buffer.from(params.sign ?? ''),
          Buffer.from(zpaySign(params, config.key)),
        )
      )
        throw invalid();
      if (!['alipay', 'wxpay'].includes(params.type ?? '')) throw invalid();
      if (params.trade_status !== 'TRADE_SUCCESS') throw invalid();
      const orderId = uuid(params.out_trade_no ?? '');
      const transactionId = z
        .string()
        .min(1)
        .max(128)
        .regex(/^[A-Za-z0-9_-]+$/)
        .parse(params.trade_no);
      const amountMinor = minorFromDecimal(params.money ?? '');
      return {
        eventId: transactionId + ':paid',
        orderId,
        transactionId,
        payment: {
          amountMinor,
          currency: 'CNY',
          method: params.type === 'wxpay' ? 'zpay_wechat' : 'zpay_alipay',
        },
      };
    },
    async refund(order, refundId, transactionId) {
      checkOrder(order);
      const [claim] = await query(
        `INSERT INTO zpay_refund_attempts(refund_id,status) VALUES($1,'submitting') ON CONFLICT DO NOTHING RETURNING refund_id`,
        [refundId],
      );
      if (!claim) {
        const [previous] = await query<{ status: string }>(
          'SELECT status FROM zpay_refund_attempts WHERE refund_id=$1',
          [refundId],
        );
        if (previous?.status === 'succeeded')
          return { id: refundId, completed: true };
        await query(
          "INSERT INTO security_alerts(code,reference) VALUES('ZPAY_REFUND_UNCERTAIN',$1) ON CONFLICT DO NOTHING",
          [refundId],
        );
        throw new ApiError(
          409,
          'ZPAY_REFUND_UNCERTAIN',
          'ZPAY 退款已发送，请人工核对，系统不会重复提交',
        );
      }
      try {
        z.object({ code: successCode }).parse(
          await call(
            {
              trade_no: transactionId,
              out_trade_no: compact(order.id),
              money: money(order.amountMinor),
            },
            true,
          ),
        );
      } catch {
        await query(
          "UPDATE zpay_refund_attempts SET status='attention',updated_at=now() WHERE refund_id=$1",
          [refundId],
        );
        await query(
          "INSERT INTO security_alerts(code,reference) VALUES('ZPAY_REFUND_UNCERTAIN',$1) ON CONFLICT DO NOTHING",
          [refundId],
        );
        throw new ApiError(
          409,
          'ZPAY_REFUND_UNCERTAIN',
          'ZPAY 退款结果未确认，请人工核对，系统不会重复提交',
        );
      }
      await query(
        "UPDATE zpay_refund_attempts SET status='succeeded',updated_at=now() WHERE refund_id=$1",
        [refundId],
      );
      return { id: refundId, completed: true };
    },
  };
}
