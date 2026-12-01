import type { PayCheckout } from './api';
import { openCheckout } from '../uni_modules/yingke-checkout';
export const paymentLabels: Record<string, string> = {
  wechat: '微信支付',
  zpay_wechat: '微信支付（ZPAY）',
  zpay_alipay: '支付宝（ZPAY）',
  alipay: '支付宝',
  stripe: '银行卡 / Stripe',
  apple_pay: 'Apple Pay',
  google_pay: 'Google Pay',
};
export const purchaseStatus: Record<string, string> = {
  pending: '待确认付款',
  paid: '已购买',
  cancelled: '已取消（迟到付款仍会核对）',
  expired: '已过期',
  refunded: '已退款',
};
export const formatPrice = (amount: number, currency: string) =>
  currency +
  ' ' +
  (currency === 'JPY' ? String(amount) : (amount / 100).toFixed(2));
export const requestKey = () =>
  'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const n = Math.floor(Math.random() * 16);
    return (c === 'x' ? n : (n & 3) | 8).toString(16);
  });
export async function launchCheckout(checkout: PayCheckout): Promise<void> {
  if (checkout.kind === 'redirect') {
    if (!checkout.url || !openCheckout(checkout.url))
      throw new Error('无法打开系统浏览器，请检查设备设置后从订单中重试');
    return;
  }
  const provider = checkout.kind === 'wechat_app' ? 'wxpay' : 'alipay';
  const available = uni.getProviderSync({ service: 'payment' });
  if (!available.provider.includes(provider))
    throw new Error('当前安装包未配置对应支付模块，请使用正式签名包');
  await new Promise<void>((resolve, reject) =>
    uni.requestPayment({
      provider,
      orderInfo:
        checkout.kind === 'wechat_app'
          ? JSON.stringify(checkout.payload)
          : (checkout.orderInfo ?? ''),
      success: () => resolve(),
      fail: () => reject(new Error('支付已取消或未完成，可在订单中核对结果')),
    }),
  );
}
