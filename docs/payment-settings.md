# 后台支付渠道管理

## 范围与职责

后台“支付渠道”（`/payment-settings`）统一管理微信直连、支付宝直连、Stripe、通过 Stripe Checkout 的 Apple Pay / Google Pay，以及 [ZPAY 聚合支付](zpay.md)。商品与价格页为系统管理员提供“配置支付渠道”直达入口。Apple Pay / Google Pay 共用 Stripe 商户凭证，拥有独立入口开关；StoreKit / Play Billing 使用独立商店标签、应用配置和 SKU 绑定，真实购买待开发者账号及沙箱验收，见[商店内购](store-purchases.md)。

Next.js 展示表单及同源 BFF，Hono 执行最终系统管理员权限、Origin、CSRF、输入及配置版本校验。商户凭证在 PostgreSQL 加密保存；API 与支付维护进程按请求读取当前配置，不修改进程环境变量。支付协议、签名验签、订单、退款和权益仍由现有渠道适配与财务事务负责，见[购买专题](commerce.md)。

## 配置流程

1. 执行数据库迁移并更新受限运行账号授权；API 与支付维护进程共用 `PAYMENT_CONFIG_ENCRYPTION_KEY`（64 位十六进制）或 `_FILE`。本地 `pnpm infra:env` 生成的主密钥文件可复用。主密钥必须独立持久备份，不能随意更换。
2. 系统管理员进入“支付渠道”，选择微信直连、支付宝直连、Stripe 或 ZPAY。未后台保存的直连渠道会显示可见的部署字段及凭证是否已配置，密钥不回显；来源标识为“来自部署配置”。
3. 直连微信配置商户号、APP ID、证书序列号、平台公钥 ID、PKCS8 RSA 商户私钥、平台 RSA 公钥及 32 字节 API v3 密钥。直连支付宝配置 APP ID、Seller ID、PKCS8 RSA 应用私钥、支付宝 RSA 公钥及 test/live 环境。Stripe 配置 Account ID、Secret Key、Webhook Signing Secret、test/live 环境及钱包开关。各渠道分别设置 HTTPS 回调公网域名。
4. 可关闭渠道后保存未完成的草稿；启用时必须字段完整、密钥格式及环境匹配。生产不能启用支付宝/Stripe 测试环境；微信仅支持 live。秘密字段留空保留已有秘密；商户身份、证书标识或环境变化时必须重新提供全部秘密，防止不同商户误复用密钥。保存后来源改为“使用后台保存的配置”，对该渠道优先于部署环境变量，包含明确停用的状态。
5. 直连微信/支付宝下单自动携带版本化通知 URL。Stripe 保存后，把页面显示的最终 `/payments/hooks/stripe?config=<version UUID>` 设置为对应账户 Webhook Endpoint 地址，并填写该 Endpoint 的 Signing Secret。首次可先停用并保存草稿，创建 Endpoint 获取 secret 后保存，再更新 Endpoint URL；编辑已有 Endpoint URL 时保留其对应的 Signing Secret。公网域名必须将 `/payments/hooks/*` 和 `/payments/return` 路由到 Hono。
6. 实际新下单仍要求部署级 `PAYMENTS_ENABLED=true` 且 `PAYMENT_DISTRIBUTION=web|direct_android`；页面明确显示两项阻断状态。渠道开关不能绕过 `app_store` / `google_play` 发行策略。保留这一服务端限制，避免后台误启商店发行的外部收款。配置完毕后按真实商户和设备完成实付、通知、查单、退款与回跳验收。

## 数据与历史订单

[0010_payment_channel_settings.sql](../packages/database/migrations/0010_payment_channel_settings.sql) 新增 `payment_config_versions` 与 `payment_channel_settings`。每次保存新增不可变版本，当前渠道通过配置指针与 `row_version` 更新。公开字段与秘密分开存储：秘密 JSON 使用 AES-256-GCM、随机 IV 和版本专属附加认证数据加密；读接口只返回公开字段及已配置秘密字段名。

新直连订单、支付 inbox 和账单任务持久化 `payment_config_id`。订单配置引用不可改写，数据库还验证版本的渠道、商户与环境必须匹配订单快照。切换商户后，旧订单查单、退款和版本化通知继续加载原版本，不自动迁往新商户。当前渠道停用或商户已切换时，旧收银台不能从 App 继续拉起，但已打开的收银台仍可能收款，通知和维护继续核对。

没有配置版本的历史环境订单保留原部署凭证与商户/环境核验；未带 `config` 的旧直连通知仍优先走原部署凭证。替换或删除这些部署凭证之前，必须先处理历史订单。版本化凭证需要在渠道侧仍有效；若渠道主动撤销旧密钥，不会自动用另一个商户兜底，应走受控凭证轮换与财务核对流程。

## 接口、权限与失败处理

- `GET /admin/api/v1/commerce/settings`：支付总开关、发行策略、加密主密钥可用状态、三个直连渠道的脱敏配置及状态。
- `PUT /admin/api/v1/commerce/settings/channels/:provider`：`provider=wechat|alipay|stripe`，提交 `rowVersion`、启停、环境、域名、字段及钱包开关。
- ZPAY 保留 `GET/PUT /admin/api/v1/commerce/settings/zpay`；其商户切换、退款不明和账单限制仍见 [ZPAY 专题](zpay.md)。

全部配置接口只允许系统管理员。运营账号即使拥有商品、订单或退款权限仍返回 403；写操作沿用 Cookie、Origin、CSRF 校验。未知字段、任意服务器文件路径、非 HTTPS 域名、非法 PEM、环境不一致和缺少必须字段均拒绝。版本冲突返回 409，需“重新加载配置”后重改；重新加载会清除未保存输入与秘密字段。

保存和审计同一短事务，不持有事务调用支付渠道。审计只含渠道、开关、环境、版本 ID 和被更新的秘密字段名，不含秘密值、签名或收银台 URL。运行时明确加载保存版本，不全局改写环境变量；数据库/解密失败时拒绝支付，不能回退成其他商户或视为已付款。关闭渠道不阻止已存在订单的查单、通知和退款。

支付维护账号只需要配置两表 SELECT，API 保存配置需要版本表 INSERT 和当前配置表写权限，迁移 DDL 仍由独立账号执行。角色授权脚本已覆盖新增两表；部署后需重新执行对应项目的授权流程。

## 验证

运行 `pnpm db:migrate`（重复执行验证迁移）、`pnpm typecheck`、`pnpm test`、`pnpm build`、`pnpm check`。`apps/api/test/payment-channels.test.ts` 验证三种直连凭证注入、密钥不回显/不进审计、未知字段拒绝、版本并发冲突、普通运营越权拒绝、钱包开关即时读取、订单绑定不可变版本、停用及切商户后的签名通知/查单/退款与商店发行限制。外部支付调用注入本地测试网关，不向真实渠道扣款或退款。

后台可用不等于商户与原生验收通过。真实支付资质、Stripe 钱包显示、微信/支付宝 APP 绑定、实际通知/查单/退款及 Android/iOS 真机回跳仍需按[购买专题](commerce.md)验收。

## 商店内购

App Store 和 Google Play 已与其他渠道集成在同一个选择器。选择后编辑商店应用/环境、服务端加密凭证、版本化通知地址和商品 SKU 绑定；默认保持关闭。恢复与退款由商店事实驱动，共用订单和权益。开发者账号尚未开通，启用条件及验收边界见[商店内购](store-purchases.md)。
