# App Store / Google Play 内购

## 范围与状态

接入单集/整剧永久购买：StoreKit 2 非消耗型商品与 Play Billing 单次购买商品，服务端确认后共用现有订单、交易和权益表。后台“支付渠道”中的 App Store / Google Play 标签可保存应用配置、加密凭证和 SKU 映射；“订单与退款”显示商店来源，“对账与恢复”提供积压查看及受权限控制的重试。

当前尚未开通 Apple Developer / App Store Connect 或 Google Play Console，不能配置真实商店商品、完成 Sandbox/许可测试或真实扣款。保持 `PAYMENTS_ENABLED=false`、`STORE_MAINTENANCE_READY=false`；保存草稿不会开放购买。本轮本地验证及原生编译情况见[App 验收](mobile.md)。不支持订阅、消耗型商品、家庭共享、租赁、预售和零金额促销。部分退款进入人工待处理，不按全额退款自动撤权。

## 责任与正常流程

1. 运营创建本站单集或整剧商品，在商店创建对应永久商品。后台保存 Bundle ID / Package Name，并绑定商店 Product ID；绑定身份不可变，停售使用开关，不能挪用已售商品。
2. 正式账号请求 `GET /api/v1/commerce/store/catalog/:dramaId`。服务端只返回已发布、付费、售卖中且已绑定的内容；App 从 StoreKit / Billing 获取本地化展示价，按包内发行策略验证渠道一致。
3. App 调用 `POST /api/v1/commerce/store/intents`，携带 `Idempotency-Key` 与 `skuId`。服务端检查账号、已有权益及售卖状态，生成 30 分钟意向。Apple 使用独立随机 UUID `appAccountToken`；Google 使用随机账号绑定的 SHA-256，作为 `obfuscatedExternalAccountId`。不使用可逆用户资料。
4. 原生 SDK 拉起购买面板。App 只提交商店引用与意向 ID 到 `POST /api/v1/commerce/store/verify`，不提交可采信的金额、币种、用户 ID 或付款成功标志。
5. Apple 服务端用固定官方 API origin 查询，官方 Server Library 验证 JWS 的证书链、固定信任根、应用和环境；核对非消耗型、数量、本人账户绑定和价格。Google OAuth 调用固定 Android Publisher `productsv2` 与 Orders API，交叉核对购买 token、交易号、单件商品、账号、环境、状态以及 Orders `total` 的实际金额。请求限定超时、大小，拒绝重定向；不接受调用方提供源地址或证书。
6. 短事务锁定来源与交易，保存商店核验的非活动价格快照、订单、交易事实及对应权益。数据库唯一键与延迟约束使并发重放只产生一笔事实。不得从付款面板返回直接授予播放权限。
7. 数据库提交后，iOS 才调用 `Transaction.finish()`；Google 由服务端 acknowledge，失败保留持久化重试。永久商品永不 consume。断网、进程退出或记账失败时，未完成交易仍可从商店恢复。

价格按 ISO 币种最小单位精确缩放，使用 SIX ISO 4217 单位表与整数/BigInt，显示取整规则不决定账本精度，拒绝不能精确表示、零值、未知币种及超上限金额。外部钱包配置不会被用来代替商店内购。原生 Play SDK 固定 `8.3.0`，Node 验证依赖固定在锁文件。

## 恢复、通知与退款

`GET /api/v1/commerce/store/context/:provider` 和核验接口在停售/总开关关闭后仍能恢复已有购买，不能将历史付款丢弃。App 的“恢复商店购买”从本机商店获取引用，按本人账号分批核验；账号中途切换不提交旧身份结果、不 finish。Google acknowledge 只在后端进行。未曾绑定本站账号的购买不能被任意登录用户认领。商品、应用与账号绑定不可改写；历史配置保留给旧订单和旧回调。当前历史核验继续使用该版本凭证；删除或吊销旧密钥前需要单独制定历史核验迁移并验收，后台保存新版本不等于完成旧凭证轮换。

通知入口为 `POST /payments/store/:provider/:configurationId`：

- Apple 配置 Server Notifications **V2**，外层及交易 JWS 均经官方验证。已签名的全额撤销先在同一事务写撤销标记、撤销已知来源权益、保存加密 inbox，再返回成功。即使后续查单暂时失败或旧查单显示已购，也不会重新授予已退款来源的权益。
- Google 使用带 OIDC 的 Pub/Sub push，JWT audience 必须与完整版本化回调地址一致，核对配置的推送服务账号邮箱及 verified 标记、包名。RTDN 只是核验提示；实际购买/退款始终再次调用 Publisher / Orders 确认，不把推送字段当作付款事实。
- 最小事件与购买 token 用支付主密钥 AES-GCM 加密，AAD 绑定各自记录 ID，日志/后台列表不返回原始凭据。落库失败返回错误，由渠道重试；同一配置和 event ID 只入队一次。历史通知地址不因停用而失效。
- `pnpm dev:payments` / API 镜像 payments 入口每轮各领取最多 3 个通知及 3 个历史来源。120 秒租约和随机令牌防旧进程提交，失败指数退避，最多 20 次后进入待处理并告警；崩溃后可再领取。只依赖 PostgreSQL 恢复，不以 Redis 保存账本。
- 已知购买每 6 小时核对；未 acknowledge 的 Google 交易尽早重试。商店退款从各自商店发起，后台外部渠道退款入口拒绝商店订单。全额退款只撤销对应来源，其余有效购买保留；未知账号、未知 SKU、缺价格、部分退款及核验耗尽显示待处理。渠道确认全额退款后即使原价已缺失，仍先持久化撤销标记并撤销已知来源；未知原价不凭空记账，旧查单也不能重新发权益。

“停止新购买”和“继续核验历史事实”是不同责任。禁用或注销账号后仍保留交易事实；账号和内容发布检查继续阻止播放。商店财务结算/税费报表尚未接入，不能把单笔 Orders 轮询称作财务对账。

## 配置和上线条件

商店秘密只在后台填写并加密保存，不放 App、Git、镜像或环境示例中。支付主密钥仍通过运行时受控配置提供，见[支付配置](payment-settings.md)。Google Publisher 账号需要 Play Console 的对应应用订单读取、购买核验与确认权限；推送账号仅负责 Pub/Sub 身份，二者可分开。Apple 需要内购 API P8 / issuer / key ID，生产另需应用数字 ID。配置字段不完整时不能启用渠道。

API 的 `PAYMENT_DISTRIBUTION=app_store|google_play` 固定发行身份，不采信客户端渠道。实际开放还必须 `PAYMENTS_ENABLED=true`、`STORE_MAINTENANCE_READY=true` 且该商店配置完整、已启用。生产运行中验证测试交易还需 `STORE_SANDBOX_USER_IDS` 明确允许该用户，默认拒绝；建议独立沙箱 origin 和数据库。

原生发行使用 `pnpm mobile:configure --api https://your-api.example/api/v1 --distribution app_store|google_play`，直接 Android 使用 `direct_android`。正式包无开发地址切换；不匹配服务器发行配置或 iOS 错连外部收款策略时关闭购买。Android 必须包含新增插件的自定义基座；iOS 最低 15.0。最终仍需匹配商店登记的 `com.yingke.drama` 及签名。

云端先应用新增迁移 `0013_store_purchases.sql` 并重新授予 API / payments 受限角色权限，再部署服务端与后台。媒体 Worker 无需商店凭证。Vercel Functions 不启动维护循环；目前 Hobby 只有上传清理 Cron，开店前必须另行启用持续支付维护，不能把 `STORE_MAINTENANCE_READY` 当成自动就绪探测。

开通账号后按顺序完成：商店商品与测试账号 → 服务端凭证和回调 → SKU → 原生签名包 → 沙箱购买/取消/待付款/重复提交/断网后恢复/跨账号拒绝/退款和通知丢失恢复 → 两端真机验收。完成后再开启真实购买；无需为当前开发提前开通收费服务。

## 验证

`apps/api/test/store-purchases.test.ts` 使用可注入商店替身在真实本地 PostgreSQL 上验证交易/权益幂等、账号绑定、加密配置、生产沙箱限制、退款先到与旧状态重放、租约失效、提交失败回滚、通知落库失败重送和 Google 确认恢复；伪造 Apple JWS 交给官方验证器拒绝。`apps/api/test/store-adapters.test.ts` 使用受控传输测试 Google 两份渠道事实的 token/订单/SKU/环境交叉核对、金额缩放及取消/退款状态；对 Google OIDC 使用本地签名与受控证书返回验证官方库确实拒绝错误签名、audience、issuer、推送邮箱和过期 token；`apps/mobile/test/store.test.ts` 验证提交后 finish、记账失败保留未完成交易及切账号竞态。

这些测试不连接真实商店，不替代商店账号、通知 OIDC/JWS 正样本、沙箱付款或真机 SDK 验收。Play Billing 依赖与 UTS 桥接应同时通过 HBuilderX 原生编译；单独 Kotlin 编译只作为补充。
