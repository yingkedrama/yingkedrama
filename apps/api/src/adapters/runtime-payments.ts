import { createGateways } from './payments';
import type {
  GatewaySource,
  PaymentGateway,
  GatewaySelection,
  Gateways,
} from './payments';
import { zpayGateway } from './zpay';
import {
  zpayConfig,
  channelConfigs,
  channelConfigVersion,
} from '../repositories/payment-settings';
import { decryptPaymentKey } from '../services/payment-settings';
import { channelSecrets, channelValues } from '../services/payment-channels';
import { ApiError } from '../errors';

export function runtimeGateways(): GatewaySource {
  const base = createGateways({ ...process.env });
  return async (selection?: GatewaySelection) => {
    const records = await channelConfigs();
    const gateways: Gateways = { ...base };
    const selected = selection?.configurationId
      ? await channelConfigVersion(selection.configurationId)
      : undefined;
    if (
      selection?.configurationId &&
      (!selected ||
        (selection.provider && selected.provider !== selection.provider))
    )
      throw new ApiError(409, 'MERCHANT_MISMATCH', '支付配置版本不匹配');
    for (const active of records) {
      if (selection?.provider && selection.provider !== active.provider)
        continue;
      const record = selected?.provider === active.provider ? selected : active;
      const wanted = selection?.provider === active.provider;
      // Existing environment orders/hooks keep their original deployment credentials.
      if (
        wanted &&
        !selection?.configurationId &&
        base[active.provider] &&
        (selection?.hook ||
          (base[active.provider]?.merchantId === selection?.merchantId &&
            base[active.provider]?.environment === selection?.environment))
      ) {
        const legacy = base[active.provider];
        if (legacy) {
          const allowed =
            active.enabled &&
            active.merchant_id === legacy.merchantId &&
            active.environment === legacy.environment;
          gateways[active.provider] = {
            ...legacy,
            enabledMethods: allowed
              ? [
                  active.provider,
                  ...(active.provider === 'stripe' &&
                  active.public_config.applePayEnabled
                    ? ['apple_pay' as const]
                    : []),
                  ...(active.provider === 'stripe' &&
                  active.public_config.googlePayEnabled
                    ? ['google_pay' as const]
                    : []),
                ]
              : [],
          };
        }
        continue;
      }
      const data = record.public_config;
      if (
        record.environment === 'test' &&
        process.env.NODE_ENV === 'production' &&
        !selected
      ) {
        delete gateways[record.provider];
        continue;
      }
      const gateway: PaymentGateway | undefined = createGateways(
        channelValues(record.provider, data, channelSecrets(record)),
        record.id,
      )[record.provider];
      if (!gateway) {
        delete gateways[record.provider];
        continue;
      }
      const methods: import('@shortvideo/contracts').PaymentMethod[] = [];
      if (
        active.enabled &&
        active.merchant_id === record.merchant_id &&
        active.environment === record.environment
      ) {
        methods.push(record.provider);
        if (record.provider === 'stripe') {
          if (active.public_config.applePayEnabled) methods.push('apple_pay');
          if (active.public_config.googlePayEnabled) methods.push('google_pay');
        }
      }
      gateway.enabledMethods = methods;
      gateways[record.provider] = gateway;
    }
    if (selected && !records.some((r) => r.provider === selected.provider))
      throw new ApiError(409, 'MERCHANT_MISMATCH', '渠道配置不存在');
    const config =
      !selection || selection.provider === 'zpay'
        ? await zpayConfig(
            selection?.provider === 'zpay' ? selection.merchantId : undefined,
          )
        : undefined;
    if (config)
      gateways.zpay = zpayGateway({
        pid: config.pid,
        key: decryptPaymentKey(config.pid, config.encrypted_key),
        publicBaseUrl: config.public_base_url,
        enabled: config.enabled,
        alipayEnabled: config.alipay_enabled,
        wechatEnabled: config.wechat_enabled,
        alipayCid: config.alipay_cid,
        wechatCid: config.wechat_cid,
      });
    return gateways;
  };
}
