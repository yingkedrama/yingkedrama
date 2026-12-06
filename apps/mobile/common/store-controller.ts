export interface StoreProduct {
  sku: string;
  title: string;
  displayPrice: string;
}
export interface StoreReceipt {
  reference: string;
  sku: string;
  accountToken: string;
}
export interface StoreResult {
  error?: string;
  products?: StoreProduct[];
  purchase?: StoreReceipt;
  purchases?: StoreReceipt[];
  ok?: boolean;
  nextCursor?: number;
}
export interface StoreBridge {
  provider(): string;
  call(request: string, callback: (result: string) => void): void;
}
export interface StoreClient {
  user(): string;
  context(
    provider: string,
  ): Promise<{ provider: string; accountToken: string }>;
  verify(
    provider: string,
    reference: string,
    intentId?: string,
  ): Promise<{ status: string; amountMinor?: number; currency?: string }>;
  intent(
    skuId: string,
    key: string,
  ): Promise<{
    provider: string;
    sku: string;
    intentId: string;
    accountToken: string;
  }>;
}
const errors: Record<string, string> = {
  STORE_PENDING: '购买等待商店确认，完成后请恢复购买。',
  STORE_CANCELLED: '已取消购买。',
  STORE_ALREADY_OWNED: '商店显示已拥有，请点击恢复购买。',
  STORE_UNAVAILABLE: '商店暂不可用，请确认安装来源与商店账号。',
  STORE_TIMEOUT: '商店响应超时，已付款请稍后恢复购买。',
  STORE_PRODUCTS_UNAVAILABLE: '商店商品尚未上架或当前地区不可购买。',
};
export function createStoreController(
  bridge: StoreBridge,
  client: StoreClient,
) {
  let busy = false;
  let restoreUser = '',
    restoreCursor = 0;
  const native = (input: object) =>
    new Promise<StoreResult>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new Error(errors.STORE_TIMEOUT));
      }, 120000);
      try {
        bridge.call(JSON.stringify(input), (raw) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          try {
            const value = JSON.parse(raw) as StoreResult;
            if (value.error)
              reject(
                new Error(
                  errors[value.error] ?? '商店操作未完成，请稍后恢复购买。',
                ),
              );
            else resolve(value);
          } catch {
            reject(new Error('商店返回无效结果'));
          }
        });
      } catch (error) {
        settled = true;
        clearTimeout(timer);
        reject(error);
      }
    });
  const identity = () => {
    const id = client.user();
    if (!id) throw new Error('请先登录购买时的账号');
    return id;
  };
  const sameUser = (id: string) => {
    if (client.user() !== id)
      throw new Error('账号已切换，请使用购买时的账号恢复购买');
  };
  async function exclusive<T>(action: () => Promise<T>): Promise<T> {
    if (busy) throw new Error('商店正在处理，请稍后再试');
    busy = true;
    try {
      return await action();
    } finally {
      busy = false;
    }
  }
  async function verify(
    receipt: StoreReceipt,
    provider: string,
    user: string,
    accountToken: string,
    intentId?: string,
  ) {
    sameUser(user);
    if (
      !receipt.reference ||
      receipt.accountToken.toLowerCase() !== accountToken.toLowerCase()
    )
      throw new Error('此商店购买绑定了另一个本站账号');
    const order = await client.verify(provider, receipt.reference, intentId);
    sameUser(user);
    if (order.status !== 'paid' && order.status !== 'refunded')
      throw new Error('购买结果尚未确认，请稍后恢复购买');
    if (provider === 'app_store')
      await native({ op: 'finish', reference: receipt.reference });
    return order;
  }
  return {
    provider: () => bridge.provider(),
    products: (skus: string[]) =>
      exclusive(async () => {
        if (!skus.length) return [];
        return (await native({ op: 'products', skus })).products ?? [];
      }),
    purchase: (skuId: string, key: string) =>
      exclusive(async () => {
        const user = identity(),
          intent = await client.intent(skuId, key);
        sameUser(user);
        if (intent.provider !== bridge.provider())
          throw new Error('安装包与服务端商店渠道不一致');
        const result = await native({
          op: 'purchase',
          sku: intent.sku,
          accountToken: intent.accountToken,
          intentId: intent.intentId,
        });
        if (!result.purchase || result.purchase.sku !== intent.sku)
          throw new Error('商店未返回有效购买');
        return verify(
          result.purchase,
          intent.provider,
          user,
          intent.accountToken,
          intent.intentId,
        );
      }),
    restore: (explicit = true) =>
      exclusive(async () => {
        const user = identity(),
          provider = bridge.provider(),
          context = await client.context(provider);
        sameUser(user);
        if (context.provider !== provider) throw new Error('恢复渠道不匹配');
        if (restoreUser !== user) {
          restoreUser = user;
          restoreCursor = 0;
        }
        const result = await native({
          op: explicit ? 'restore' : 'pending',
          cursor: restoreCursor,
          accountToken: context.accountToken,
        });
        const purchases = result.purchases ?? [];
        let restored = 0,
          failed = 0;
        // Do not let a device with hundreds of purchases bypass the API's recovery budget.
        for (const receipt of purchases.slice(0, 20)) {
          sameUser(user);
          if (
            receipt.accountToken.toLowerCase() !==
            context.accountToken.toLowerCase()
          )
            continue;
          try {
            await verify(receipt, provider, user, context.accountToken);
            restored++;
          } catch {
            sameUser(user);
            failed++;
          }
        }
        restoreCursor = result.nextCursor ?? 0;
        return {
          restored,
          failed,
          remaining: result.nextCursor ? 1 : Math.max(0, purchases.length - 20),
        };
      }),
  };
}
