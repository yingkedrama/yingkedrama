import { createStoreController } from './store-controller';
import type { StoreBridge } from './store-controller';
import { shop, accountSession } from './api';
let bridge: StoreBridge | null = null;
export function installStoreBridge(value: StoreBridge) {
  bridge = value;
}
export const nativeStore = createStoreController(
  {
    provider: () => bridge?.provider() ?? '',
    call: (request, callback) => {
      if (!bridge) throw new Error('商店插件尚未就绪');
      bridge.call(request, callback);
    },
  },
  {
    user: () => accountSession()?.user.id ?? '',
    context: (provider) => shop.storeContext(provider),
    intent: (skuId, key) => shop.storeIntent(skuId, key),
    verify: (provider, reference, intentId) =>
      shop.storeVerify(provider, reference, intentId),
  },
);
