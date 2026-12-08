const orderIdPattern = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const checkoutAppLink = 'com.yingke.drama://payment/return';
export const checkoutResultPage = '/pages/purchases/index?checkout=1';

export function checkoutOrderId(value: string): string {
  return orderIdPattern.test(value) ? value.toLowerCase() : '';
}

export function checkoutReturnLink(id: string, cancelled: boolean): string {
  const orderId = checkoutOrderId(id);
  const params = orderId ? 'orderId=' + orderId : '';
  const query = params + (cancelled ? (params ? '&' : '') + 'cancelled=1' : '');
  return checkoutAppLink + (query ? '?' + query : '');
}

export function parseCheckoutReturn(link: string) {
  if (link !== checkoutAppLink && !link.startsWith(checkoutAppLink + '?'))
    return null;
  let orderId = '';
  let cancelled = false;
  for (const param of link.slice(checkoutAppLink.length + 1).split('&')) {
    if (param.startsWith('orderId=')) orderId = checkoutOrderId(param.slice(8));
    if (param === 'cancelled=1') cancelled = true;
  }
  return { orderId, cancelled };
}
