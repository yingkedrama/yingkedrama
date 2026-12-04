# 后台支付渠道管理

## 范围与职责

后台 `/payment-settings` 统一管理微信、支付宝、Stripe、Apple Pay / Google Pay、[ZPAY](zpay.md) 和[商店内购](store-purchases.md)。配置完整的直连渠道自动可用，ZPAY 子方式按商户配置分别启用。同一个 API 支持多个渠道，商品及 SKU 售卖状态控制对应内容是否可售。

Next.js 负责表单与同源 BFF，Hono 执行系统管理员权限、Origin、CSRF、输入与配置版本校验。凭证由服务端加密保存、核验，不发给 App。可用渠道不代表商户开户、渠道合同或真机验收已经完成。

## 配置流程

1. API 与支付维护进程配置同一个 `PAYMENT_CONFIG_ENCRYPTION_KEY` 或 `_FILE`，独立持久备份。迁移和受限角色授权沿用既有流程。
2. 系统管理员选择渠道，填写商户身份、对应私钥/公钥、正式或测试环境、HTTPS 通知域名。未后台保存的直连渠道使用部署凭证；保存后以后台版本为准。
3. 支持保存不完整草稿；只有字段、秘密和通知域名完整时才自动纳入支付方式。输入的密钥仍必须格式合法并匹配环境。微信仅支持 live，生产不接受 Stripe/支付宝测试配置。
4. 秘密留空保留原值。商户身份、证书标识或环境改变后不继承原秘密，需重新填写；不完整的新版本不会自动回退到旧商户收款。
5. Stripe 使用页面显示的 `/payments/hooks/stripe?config=<UUID>` 配置 Webhook Endpoint。首次先保存草稿，取得 Signing Secret 后保存完整版本，再更新 Endpoint URL。Apple Pay / Google Pay 共用 Stripe 配置，自动提供入口，实际钱包展示由收银台按商户、设备、地区决定。
6. ZPAY 保存 PID、密钥、通知域名及已开通的支付宝或微信，App 只展示勾选的 ZPAY 子方式。商店分别配置应用身份、凭证、通知域名和商品 SKU。
7. 持续支付维护进程负责持久化 inbox、确认、退款与对账恢复，不能以 Vercel 请求处理替代。上线需完成真实商户、通知、退款和原生验收。

## 数据与历史订单

沿用 `payment_config_versions` 与 `payment_channel_settings`，不修改历史迁移。每次保存新增不可变配置版本，当前指针用 `rowVersion` 防并发覆盖。秘密使用 AES-256-GCM、随机 IV、版本专属 AAD；读取只返回公开字段与已配置秘密名。

旧请求的 `enabled`、`applePayEnabled`、`googlePayEnabled` 字段仍可接受，值被忽略。ZPAY 的 `alipayEnabled`、`wechatEnabled` 控制各自的新订单和继续付款。同一商户修改其他字段时若省略子方式字段则沿用已保存的选择。旧环境变量 `PAYMENTS_ENABLED`、`PAYMENT_DISTRIBUTION`、`STRIPE_APPLE_PAY_ENABLED`、`STRIPE_GOOGLE_PAY_ENABLED`、`STORE_MAINTENANCE_READY` 不再影响渠道可用性。

订单、inbox 和账单保留原配置版本。商户切换后，旧订单不能用新商户继续付款，原版本通知、查单、退款继续核对。未版本化的历史订单仍使用原部署凭证，不得直接删除或撤销这些凭证。渠道解密/数据库故障拒绝付款与发权益，不回退到其他商户。

## 接口、权限与失败处理

- `GET /api/v1/commerce/methods` 返回 `{ enabled, methods }`，`enabled` 表示至少有一种配置完整的渠道，属于派生状态。响应无单一 `distribution`。
- `GET /admin/api/v1/commerce/settings` 返回加密就绪状态、直连配置及派生可用状态；`paymentsEnabled` 为直连配置完整性的汇总，不是控制开关。
- `PUT /admin/api/v1/commerce/settings/channels/:provider` 提交 `rowVersion`、环境、HTTPS 域名和字段；不需提交启停值。
- ZPAY 与商店沿用各自设置入口。商店目录通过 `?provider=app_store|google_play` 选择；购买意向从服务端 SKU 记录确定渠道，不相信客户端付款结果。

仅系统管理员可读写凭证设置；运营账号即使有商品/退款权限仍被拒绝。未知字段、任意文件路径、非法域名、PEM 或环境均拒绝；版本冲突返回 409，重新加载会清除未保存秘密。审计只记录配置状态、环境、版本、修改的秘密名，不记录密钥值。商品价格、渠道事实、金额币种、账号绑定及幂等事务规则保持不变。

## 验证

运行 `pnpm typecheck`、`pnpm test`、`pnpm check` 及后台构建。行为测试覆盖旧关闭值被忽略、多直连/两家商店同时可用、不完整草稿不能付款、商户切换后旧通知/查单/退款仍用原配置，以及签名、金额、账号和权益幂等。测试使用注入渠道，不发起真实扣款；商户沙箱、钱包实际展示和真机 SDK 仍需独立验收。

2026-12-02 本轮本地验收：118 项全仓行为测试、类型检查、格式/仓库检查、28 个 uvue 语法检查、基础设施隔离配置检查通过；API 与后台在隔离源码目录完成生产构建。补充的 21 项支付回归验证了省略开关字段、旧关闭值被忽略以及 Stripe/两家商店共存。没有修改数据库结构或发起真实扣款，App 仍需重新打包和真机验收。
