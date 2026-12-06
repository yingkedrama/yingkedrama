import type { PayCheckout } from './api';
import { NetworkError, shop } from './api';
import { webBuild } from './build-config';
import { openCheckout } from '../uni_modules/yingke-checkout';
export const paymentLabels: Record<string, string> = {
  app_store: 'App Store 内购',
  google_play: 'Google Play 内购',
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
export { formatPrice } from './money';
export const requestKey = () =>
  'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const n = Math.floor(Math.random() * 16);
    return (c === 'x' ? n : (n & 3) | 8).toString(16);
  });
export const browserCheckoutMethod = (method: string) =>
  ['zpay_wechat', 'zpay_alipay', 'stripe', 'apple_pay', 'google_pay'].includes(
    method,
  );
const checkoutOrderKey = 'yingke.browserCheckout';
export function rememberCheckout(user: string, id: string) {
  if (webBuild)
    uni.setStorageSync(checkoutOrderKey, JSON.stringify({ user, id }));
}
export function checkoutOrder(user: string): string {
  if (!webBuild || !user) return '';
  const raw = uni.getStorageSync(checkoutOrderKey);
  if (typeof raw !== 'string' || !raw) return '';
  try {
    const order = JSON.parse(raw) as { user: string; id: string };
    return order.user === user ? order.id : '';
  } catch {
    return '';
  }
}
export function forgetCheckout(user: string, id: string) {
  if (checkoutOrder(user) === id) uni.removeStorageSync(checkoutOrderKey);
}
export async function checkPayment(id: string) {
  const current = await shop.order(id);
  if (current.status !== 'pending') return current;
  try {
    return await shop.reconcile(id);
  } catch (error) {
    if (error instanceof NetworkError && error.code === 'ZPAY_ORDER_NOT_FOUND')
      return current;
    throw error;
  }
}
export async function launchCheckout(checkout: PayCheckout): Promise<void> {
  if (checkout.kind === 'redirect') {
    if (!checkout.url || !openCheckout(checkout.url))
      throw new Error('无法打开收银台，请从订单中重试');
    return;
  }
  if (webBuild) throw new Error('此支付方式需要在呼拉圈 App 中使用');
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
