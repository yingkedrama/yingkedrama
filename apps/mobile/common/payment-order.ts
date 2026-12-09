import { NetworkError, shop } from './api';
import type { PayCheckout, ShopOrder } from './api';

export async function checkPayment(id: string, recheckClosed = false) {
  const current = await shop.order(id);
  if (
    current.status !== 'pending' &&
    !(recheckClosed && ['cancelled', 'expired'].includes(current.status))
  )
    return current;
  try {
    return await shop.reconcile(id);
  } catch (error) {
    if (error instanceof NetworkError && error.code === 'ZPAY_ORDER_NOT_FOUND')
      return current;
    throw error;
  }
}

interface PaymentRetry {
  checkout: PayCheckout | null;
  order: ShopOrder | null;
}

export async function retryPayment(id: string): Promise<PaymentRetry> {
  try {
    return { checkout: await shop.checkout(id), order: null };
  } catch (error) {
    if (!(error instanceof NetworkError) || error.code !== 'ORDER_EXPIRED')
      throw error;
    // A callback may have settled the order just before the checkout request.
    const order = await shop.order(id);
    return {
      checkout: null,
      order:
        order.status === 'pending' ? { ...order, status: 'expired' } : order,
    };
  }
}
