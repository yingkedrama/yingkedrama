# 开发实现与验证

## 适用范围与当前状态

创作者首版已连通现有正式登录、后台身份开通、剧目归属、原片上传校验和 App 作品统计接口。净销售额及增长口径见[创作者专题](creators.md)，分成结算尚未实现。

独立 Next.js 创作者平台提供网页登录、账号级概览与作品报表，使用既有 Hono API。通过 `pnpm dev:creator` 独立启动，生产地址须按[创作者专题](creators.md)配置。

本轮把[设计稿](design.md)落为 Next.js 后台、Hono 业务服务、独立媒体 Worker 和 uni-app x App 源码。后台与服务端已在本项目隔离的 PostgreSQL、Redis、MinIO 上运行；Android App 已通过 HBuilderX 5.34 云打包并下载、核验 APK；Android/iOS 真机与 iOS 编译尚未验收，不能视为已在商店发行的应用。

| 工作区              | 已实现                                                                                                                                                            | 验证边界                                                                                           |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `apps/admin`        | 登录、权限导航、工作台、剧目资料与分集、题材管理、上传与处理、预览验收发布、下架、轮播排期、推荐位、素材、运营账号、分析与趋势 CSV                                | TypeScript、Next.js 生产构建、本地浏览器；统计来自实际播放事件                                     |
| `apps/api`          | 环境变量管理员、Argon2id 运营账号、CSRF/Origin、Redis 会话、资源授权、幂等、乐观锁、事务审计/outbox、签名上传、加密 HLS 与播放租约、设备身份、收藏/历史/进度/事件 | 本项目基础设施上的集成行为测试                                                                     |
| `apps/media-worker` | 数据库补投、BullMQ、FFprobe/FFmpeg、租约、有限重试、独立临时目录、版本化输出、过期 multipart 清理、outbox 补偿                                                    | 真实转码、重复领取、过期租约、损坏文件、进程超时测试                                               |
| `apps/mobile`       | 发现、剧场、搜索、详情、追剧、历史、我的、设置、单播放器、选集、上下滑切集、自动下一集、进度保存、重试、默认直连 Vercel API，无手动地址设置                       | 独立控制器/会话测试、uvue 检查与 Android 云打包通过；APK 签名和完整性已核验；真机与 iOS 编译待验收 |
| `packages/runtime`  | Redis、S3、BullMQ 适配和公共缓存                                                                                                                                  | 双实例热点合并、锁所有权/版本不回退、Redis 故障回源预算测试                                        |

已实现单集/整剧商品、订单、权威播放权益、全额退款和支付补偿；账号支持邮箱密码、手机号验证码、注册/找回、多设备及注销，正式登录可迁移游客片单，见[用户账号](user-auth.md)。后台新增商品价格、订单退款与用户管理，App 新增登录、安全、购买和订单页。微信/支付宝/Stripe 适配和经 Stripe 的 Apple Pay / Google Pay 钱包入口已编写，本地行为与签名测试通过；真实商户、短信/邮件、本轮安全存储插件真机验收、StoreKit / Play Billing 和恢复购买的沙箱与真机验收仍未完成，不能称为完整可上线支付系统。大陆与海外的发行策略见[购买专题](commerce.md)，支付默认关闭；会员与广告未实现。

ZPAY 微信/支付宝浏览器收银台及系统管理员专用“支付配置”页已实现，包含商户密钥加密保存、GET 通知、查单补偿、历史商户隔离及全额退款；退款不明禁止自动重发，不支持渠道后台退款自动同步及 ZPAY 日账单，具体边界与验证见 [ZPAY 专题](zpay.md)。真实商户与原生桥接尚待验收。

后台“支付渠道”已统一覆盖微信直连、支付宝直连、Stripe、Apple Pay / Google Pay、ZPAY 及商店内购，并在商品与价格提供直达入口；秘密加密、启停即时读取、订单/通知/账单保留历史配置版本。部署级总开关和商店发行限制保留，详见 [后台支付渠道管理](payment-settings.md)。

## 呼拉圈 App 与社区

品牌、App 导航、社区评论与粉丝群、入驻审批、有效已购列表和客服工单的实现及验收入口见[呼拉圈 App 与社区验收](hulahoop.md)。App 由原生流式桥接收取群聊 SSE，PostgreSQL 保存消息，Redis 通知实例。已有订单和播放授权继续沿用。移动端浏览器预览使用固定工程测试数据，原生端真机验收另行记录。

## 本地启动

需要 Node.js 24、pnpm 10.28.0、Docker Compose v2、可执行的 FFmpeg 和 FFprobe。先按[基础设施手册](infrastructure.md)初始化：

```bash
pnpm install --frozen-lockfile
pnpm infra:init
pnpm infra:up
pnpm infra:env
pnpm db:migrate
```

分别在四个终端运行：

```bash
pnpm dev:api
pnpm dev:worker
pnpm dev:admin
pnpm dev:payments
```

默认后台 `http://localhost:3000`，API `http://127.0.0.1:4017`，健康检查 `/health`。本地密码在被忽略的 `infra/docker/.env` 与根 `.env.local`，不写入文档或客户端；登录使用其中的 `ADMIN_USERNAME` / `ADMIN_PASSWORD`。

`4017` 用于避开开发宿主上其他项目已占用的 `4000`。启动冲突会报错，不自动杀进程。需要临时调整时：

```bash
API_PORT=4027 pnpm dev:api
API_INTERNAL_URL=http://127.0.0.1:4027 pnpm dev:admin
```

修改后台端口还需修改本项目 `infra/docker/.env` 的 `ADMIN_ORIGIN`、执行 `pnpm infra:bootstrap` 和 `pnpm infra:env`，并在启动后台时指定相同端口。不得把 CORS 放开为 `*`。生成的环境文件不是生产配置；生产必须独立注入所有密钥和 endpoint。

开发环境可选择执行：

```bash
pnpm seed:demo
```

该命令限本地开发存储，创建四部演示剧、各两集。封面使用已有设计资产，视频是 FFmpeg 生成的 8 秒色块网格与测试音，简介明确标识内部演示。原片经真实 multipart 上传、核验、Worker 转码和验收服务发布。命令不伪造成片，不填充播放量；需先启动 Worker，可重复执行以继续未完成的演示准备。

## 后台与上传流程

1. 系统管理员添加运营账号，分别授予资料编辑、原片上传、验收发布、轮播、素材、推荐、分析权限。运营账号不具备账号管理权限。
2. 从「剧集管理」新建后直接进入剧目详情。有素材权限时可在资料表单上传并选用新封面；已有素材也可直接选择。封面为空可保存草稿。
3. 绑定创作者后，可在添加分集时同时提交原片，也可在分集行上传或替换 MP4/MOV。处理进度、失败原因和重试操作显示在同一行。图片上限 20 MB（转发模式见[媒体流水线](media-pipeline.md)），视频 2 GB，浏览器显示上传进度。
4. 完成通知核验大小，图片还核验真实格式/尺寸/像素上限与哈希。核验后的图片复制到含 SHA-256 的独立对象，原上传签名不能改写已经引用的图片。
5. 视频核验完成后事务创建原片、版本、任务，并写入 `episodes.pending_media_asset_id`。Worker 转码成功只进入待验收，保留已上线的原片/成片引用。
6. 有商品管理权限的账号在详情页设置整剧或单集价格及分集观看规则。发布人员从分集行打开 30 分钟 HLS 预览，核对画面、声音、字幕和集号，并在同一窗口确认发布。发布事务再次验证版本关联与 ready 状态，校验封面和对象存在；切换分集引用、审计、缓存版本事件一并提交。
7. 下架后新的 HLS 请求立即拒绝；已缓冲内容不能追回。上传失败时保留已添加的分集并允许重试。页面按职责显示操作，各项写入由 Hono 独立校验。跨剧目处理和验收队列可从剧集列表及工作台进入。

列表使用有限条数：剧目默认 20、最大 100 并按 UUID 倒序游标；分集最多 500，素材/轮播/片单最多 100，推荐位最多 20。剧目详情按剧目查询分集和价格，跨剧目上传队列及部分运营表单的选择器最多加载 100 个剧目或素材。

## 接口契约

请求类型与校验见 `packages/contracts/src/index.ts`；App 数据类型单独保持为无服务端依赖的 DTO。错误结构为 `{ error: { code, message }, requestId }`，使用 400/401/403/404/409/429/503。管理、签名与用户态响应均 `no-store`。

| 管理入口 `/admin/api/v1`                                                      | 用途                                       |
| ----------------------------------------------------------------------------- | ------------------------------------------ |
| `GET /auth/csrf`、`POST /auth/login`、`GET /session`、`POST /auth/logout`     | 登录双提交 CSRF、会话和退出                |
| `GET/POST /dramas`、`GET/PATCH /dramas/:id`                                   | 剧目查询、创建与乐观锁编辑                 |
| `GET /episodes`、`POST /dramas/:id/episodes`                                  | 查询与添加分集                             |
| `POST /uploads`、`GET /uploads/:id/parts/:part`、`POST /uploads/:id/complete` | 服务端确定对象键，签名直传，核验与任务创建 |
| `GET /versions/:id/preview`、`POST /episodes/:id/publish`                     | 独立预览与验收发布                         |
| `POST /jobs/:id/retry`、`POST /dramas/:id/offline`                            | 有限重试与下架                             |
| `GET /assets`、`POST /assets/:id/archive`                                     | 素材查询和无引用归档                       |
| `GET/POST /banners`、`PATCH /banners/:id`                                     | 轮播、时间排期、启停                       |
| `GET /recommendations`、`PATCH /recommendations/:id`                          | 精选内容与顺序                             |
| `GET/POST /operators`、`PATCH /operators/:id`、`GET /audit`                   | 系统管理员专用账号与审计                   |
| `GET /overview`、`GET /analytics?days=7`、`GET /categories`                   | 实际内容/播放统计与已启用题材              |
| `GET /categories/manage`、`POST /categories`、`PATCH /categories/:id`         | 题材分页、新增、改名、排序、启停           |

创建剧目/分集、申请/完成上传、发布请求携带 UUID `Idempotency-Key`；同一 actor/scope/key 在数据库 advisory lock 下合并，输入哈希变化返回 409。记录保留 7 天。账号/轮播创建仍依赖唯一约束或界面禁用重复提交，不能声称所有写操作都已通用幂等。

题材管理与写入要求 `content:write`。新增请求也使用 `Idempotency-Key`，编辑提交 `rowVersion` 并在版本冲突时返回 409。题材修改、审计和缓存失效事件在同一事务提交。剧目保存时校验新关联题材是否启用，已有的停用关联可保留。

| App 入口 `/api/v1`                                               | 用途                                                                      |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `GET /home`、`GET /categories`、`GET /dramas`、`GET /dramas/:id` | 公共展示与有界搜索                                                        |
| `POST /devices`                                                  | 创建设备会话；客户端持久保存随机 token                                    |
| `GET /me/library`、`PUT /me/favorites/:id`、`GET /me/history`    | 收藏与续看                                                                |
| `POST /me/playback/:episodeId`                                   | 权威验证后返回不透明加密 HLS 网关地址、到期时间、版本、播放会话与续播位置 |
| `PUT /me/progress`                                               | 同会话序号递增；不同会话按服务端创建时间比较，旧会话不能覆盖新会话        |
| `POST /me/events`                                                | 每批最多 20 条，按事件 UUID 去重，限制本人会话及时间窗口                  |

账号 `/api/v1/auth/*`、消费端 `/api/v1/commerce/*`、管理 `/admin/api/v1/commerce/*` 与三渠道通知 `/payments/hooks/*` 的详细接口、权限和状态边界见[用户账号](user-auth.md)与[购买专题](commerce.md)。通知使用原始字节验签，没有公开标记已支付接口。

Next.js 同源 BFF `/api/admin/*` 只代理固定内部 Hono 路径，不接受客户端传入任意 upstream。只转发明确允许的请求头和响应头，不把数据库/存储凭证返回浏览器。

## 缓存、恢复与预算

- 首页、分类、剧目详情和分集展示使用公共快照；签名在取出原始公开元数据后生成，不放入 Redis。
- 普通快照默认 fresh 30 秒，详情/分类 120 秒，TTL 抖动 ±20%，公开陈旧窗口 60 秒；不存在的记录随机缓存 5—15 秒，没有陈旧延长。
- 进程内 singleflight、3 秒所有权锁、50/100/200ms 加抖动有限等待、单调 revision CAS。首页/分集读取在 repeatable-read 只读事务中取得数据与集合 revision。
- Redis 不可用时仅使用最多 128 个未超 staleUntil 的本地快照；无快照时公共回源最多 4 并发/20 次每秒。搜索另设 4 并发/20 次每秒。API 连接池最大 10，Worker 最大 3。
- 会话/公共限流依赖 Redis，不能验证时失败关闭。因此公共接口整体的 Redis 故障策略比独立 `PublicCache` 更保守，不能承诺断连时仍可对外完整播放。
- 每个 API 实例的预算分别计数，水平扩容前重算总数据库连接与回源预算。当前尚未完成压力测试、熔断冷却和完整监控告警，不能据默认预算宣称吞吐容量。
- Worker 每 3 秒扫描待补投和过期租约，数据库 task ID + attempts 作为 BullMQ delivery ID；数据库条件领取确保重复消费不重复提交。手动重试保留 attempts，增加三次允许尝试，避免复用旧 delivery ID。
- outbox 具有尝试 token、30 秒租约、指数退避与最多 10 次自动尝试。耗尽后记录保留，需要人工重投和告警；TTL 仍限制展示陈旧期。
- 原始播放事件保留 60 天以支持创作者的两期 30 天对比，上传过期 24 小时。对象孤儿回收、终态任务/outbox 归档和匿名 users 回收尚未形成完整机制，生产前必须完成引用核验、分批回收与监控。

## 验证命令与未完成事项

```bash
pnpm check
pnpm typecheck
pnpm test
pnpm build
pnpm infra:check
pnpm db:migrate
pnpm infra:smoke
```

`pnpm test` 中 API/Worker 测试需要根 `.env.local`、本项目基础设施和 FFmpeg/FFprobe；测试使用随机 ID，不依赖演示种子，不触碰其他项目。测试覆盖鉴权、撤销、事务/幂等、并发上传完成、验收发布、进度乱序、下架授权、S3 Range、缓存击穿/所有权/故障预算、真实转码与恢复。它们不代替正式压测、CDN/TLS、备份恢复、Android/iOS 真机播放器与原生构建验收。

本地浏览器已实际验证登录态、工作台、剧目新增保存与列表刷新、添加分集、MinIO multipart 直传、Worker 转码到待验收、签名成片预览。1440px 工作台和 1280px 验收/运营页面已截图检查，后两页无整页横向溢出。验收页轮询保留视频节点与暂停位置，避免后台刷新打断预览。浏览器专用草稿与 2 秒测试片保留为待验收示例；演示片不代表真实内容质量验收，未在浏览器中将其发布。

账号与商业化补充验证：类型检查、API/移动会话行为测试与后台生产构建通过，0001—0004 迁移校验通过，项目 PostgreSQL/Redis/S3 smoke 通过；支付补偿进程已本地启动。1280px 浏览器验收了商品新增、保存后的价格/停用状态、订单与用户空白页，截图位于本地 `output/playwright/commerce-*.png`。草稿剧的整剧测试商品为 ¥9.99 且停用，分集仍免费；没有向真实渠道发送验证码、创建收款或发起退款。

原生工具链与发行步骤见 [App 运行与验收](mobile.md)。还需完善：批量/断点上传、大规模选择器、审核驳回状态、全量运维告警、对象生命周期回收、原生安全存储真机验收、商店内购/恢复、真实投递/收款验收、隐私协议与正式发行资料。已提供独立业务镜像和本地隔离启动检查；这不等于生产部署完成。

## 2026-11-26 安全加固

已增加加密 HLS、每次分片鉴权、两设备租约、可信代理 IP、原子限流、请求/并发预算、持久支付 inbox、领取令牌、日账单对账、财务待处理和延迟财务约束。镜像构建使用每服务白名单上下文、编译产物、逐层内容审计与只读非 root 启动检查，支付维护复用 API 镜像独立入口。详细配置、迁移和验证见[安全部署](security-deployment.md)与[安全验收记录](security-report.md)。

旧 Android APK 不包含本轮改动。新安全存储插件已通过 Android 原生编译和 iOS arm64 模拟器基座云构建；两端真机、真实商户账单和生产发布仍待验收。当前旧演示视频未批量转码/重新发布，HLS 覆盖率检查失败会阻止把统一切换写成已完成。

2026-11-27 补充公开 GitHub 发布检查和 Vercel API/BFF/Daemon 部署适配，配置及验证边界见[部署说明](vercel-deployment.md)。

2026-12-01 免费云资源已打通后台上传 → 私有独立分块 → 云 Worker 真转码 → 加密 HLS → Chrome 后台播放，封面网关解码通过。样片分别约 288 KiB 和 10 MiB，后者四块逐片上传与条件读取，实际字节由 Worker 成功事务写入。两集均保留在未发布的 `[存储验收]` 草稿，失败原生 multipart 已终止。新清单、清理恢复、图片网关及原生/MSE 预览兼容见[媒体流水线](media-pipeline.md)和[云部署验收](vercel-deployment.md)。没有升级免费套餐、开放真实支付或完成真机验收。

## 商店内购接入

新增 StoreKit 2 / Play Billing 原生桥接、商店价格展示、服务端购买核验、现有账本与权益事务、恢复购买、持久化通知和租约恢复、退款来源撤销。后台渠道配置与 SKU 绑定已集成，详见[商店内购](store-purchases.md)。未开通开发者账号、商店凭证与商品尚未配置，因此无可用内购渠道；本地替身测试与编译不能视为商店沙箱或真机验收。

## 验证码渠道

系统管理员可在同一页面保存、测试和启停 Resend 邮件与 Twilio、阿里云短信。已验证本地浏览器设置页、配置权限与并发保存、模拟 Resend 邮件注册和 Twilio Verify 手机登录。生产 0015 迁移与 API 受限角色授权已核验；完整验证码业务代码纳入本次统一 Git 发布，真实邮件与短信投递仍需配置服务商并验收，见 [用户账号](user-auth.md)。

## Android 应用更新

后台应用版本管理、服务端 APK 核验、App 自动/手动检查与下载校验安装已编写，使用既有 Vercel API 与媒体网关，详见 [Android 应用内更新](app-updates.md)。当前 Android 安装包为 0.1.3（103），已完成完整 DCloud 云打包及线上可选更新发布；0.1.1 无升级入口，需先手动安装一次。签名、下载与真机验收结果分别记录在 [App 运行与验收](mobile.md)。
