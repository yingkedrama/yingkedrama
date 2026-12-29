# GitHub 公开仓库与 Vercel 部署

呼拉圈六个入口和藕吧五个业务子域已通过[香港代理](edge-proxy.md)回源各自的 Vercel 项目。[藕吧生产部署](brand-isolation-plan.md)使用独立项目和数据服务，保留根域介绍站。下文为历次配置记录。

本文件保留历次接入过程，2026-12-02 数据区域重建与切换以[新加坡迁移记录](cloud-data-migration.md)为准；早期美国数据服务、ALB/CORS 阻断记录为当时状态。

## 部署目标校验

`pnpm infra:cloud --service <service> --context <目录> deploy` 要求构建目录中的 `.vercel/project.json` 与该服务既有 `.local/cloud/<service>/.vercel/project.json` 的项目、团队 ID 一致；缺失或不一致会在调用 Vercel 前退出。新生成的构建目录须先显式关联正确项目，禁止依赖 CLI 根据目录名自动创建项目。首次配置服务通过受控 `link` 完成，部署命令不负责创建新项目。

## App 网页版

2026-12-06 将呼拉圈 App 的 uni-app x 页面发布至独立 Vercel 项目 `yingkedrama/yingkedrama-app`。生产入口为 `https://app.hulaquan.tv`，平台域名为 `https://yingkedrama-app.vercel.app`。Cloudflare 在 `hulaquan.tv` 中配置 `app` 的 CNAME，目标为 Vercel 为该域名返回的 `ac33aa0d1bea58d1.vercel-dns-016.com`，代理状态为 DNS only。Vercel 管理 HTTPS 证书。

网页构建复用 `apps/mobile` 的页面、样式、资源与控制器。网页入口和平台桥接在 `apps/mobile/web`。Vercel 将同源 `/api/v1/*` 转发至既有公开 API `https://api.hulaquan.tv/api/v1/*`，沿用服务端的登录、权益及设备校验。网页提供邮箱账号和持久会话、加密 HLS 播放及浏览器收银台，具体见[用户账号](user-auth.md)、[媒体交付](video-playback-performance.md)与[购买专题](commerce.md)。正式网页的媒体跨域许可随网关部署，支付返回入口随 API 部署。

用户站 `/s/:id` 及 `/s/:id/cover` 通过 Web 构建生成的重写映射到本品牌 API `/api/v1/share/:id` 及 `/api/v1/share/:id/cover`。API 为已发布剧目输出包含 Open Graph 数据的 HTML 和稳定的 JPEG 封面入口，两个请求各自核对当前发布状态并返回 `Cache-Control: no-store`。封面读操作复用现有素材和缩略图，缺图时回退到品牌图标。无效、未发布或下架的剧目返回 404 页面。分享预览沿用公开 API 限流，元数据查询与封面处理分别限制并发。浏览器用同品牌网页详情承接访问，关闭 JavaScript 时可见简介和详情按钮。

在已安装 HBuilderX 5.34 的发布机从根目录执行下面的命令。Web 发行目录仅包含编译后的公开文件与路由配置。使用 `pnpm mobile:web` 输出的路径设置 `web_context`，关联信息只复制项目元数据文件。

```sh
pnpm mobile:web
web_context=.local/vercel/web-实际生成后缀
pnpm infra:cloud --service web link --yes --project yingkedrama-app
mkdir -p "$web_context/.vercel"
cp .local/cloud/web/.vercel/project.json "$web_context/.vercel/project.json"
pnpm infra:cloud --service web --context "$web_context" deploy --prod --yes
```

验收通过自定义域名检查 HTTPS、首页、公开分类和真实首页接口，并使用移动视口确认邮箱登录入口。若出现 API 错误，可比较同源路径和既有 API 的状态码。签到和榜单随 API 项目发布，需先应用 `0030_hulahoop_engagement.sql` 并刷新 API 数据库角色权限，再推送 `main` 触发 Vercel 构建。在自定义域名核对匿名签到拒绝、邮箱账号签到及同日重复领取不累加，并核对三种榜单。

网页版在 iPhone 和 iPad 的「发现」显示可关闭的主屏幕引导，并在「我的」保留入口。从主屏幕以独立模式打开时隐藏引导。Safari 中通过「分享 → 添加到主屏幕 → 添加」完成操作，系统提供「作为网页 App 打开」选项时保持开启。微信等内置浏览器先引导至 Safari。主屏幕启动路径、显示模式和品牌图标由 `/static/web/home-screen.webmanifest` 和 `apple-touch-icon` 配置。验收时分别检查发现页关闭、我的入口、独立模式和非 iOS 浏览器；系统分享菜单与添加后的实际启动使用 iPhone 或 iPad 真机验收。

## 范围与账号

2026-11-27 将本仓库远程改为 `https://github.com/yingkedrama/yingkedrama.git`。GitHub CLI 使用获得写权限的 `otoTree` 推送；只设置本仓库的作者为 `ototree <160241347+otoTree@users.noreply.github.com>`，不改全局身份，不冒用仓库所有者。首次提交前检查 Git 索引，排除本地环境、签名证书、原生包、部署元数据和生成秘密。再次发布前执行 `git add <本次文件>` 和 `pnpm publish:check`；扫描器检查暂存版本而非仅工作区。

GitHub 推送权限、Git 提交作者、Vercel 项目账号和 Vercel GitHub App 安装授权分别配置。仓库所有者应将 Vercel GitHub App 的访问限制为本仓库，导入 `yingkedrama/yingkedrama`。公开仓库不需要伪造作者绕过部署限制；若 Vercel 仍要求作者授权，在目标团队中正确关联 otoTree 的 GitHub 身份并按平台提示处理。不能把修改 `user.name` 当作获得 GitHub 或 Vercel 权限。

2026-11-27 提交部署入口、生成工具和本地验证结果时尚未执行云部署。2026-12-01 已在 `yingkedrama` Hobby 账号创建 `yingkedrama-admin` 和 `yingkedrama-api`，分别导入应用根目录。修复并推送 `ad7ac39` 后，确认 `otoTree` 的推送能自动触发两个项目的生产构建，无需改提交作者。当前结果：

| 服务        | 云端结果                                 | 业务边界                                                                                             |
| ----------- | ---------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| admin       | `https://yingkedrama-admin.vercel.app`   | 已配置独立生产秘密；实际登录、会话、分类与运营账号查询返回 200                                       |
| 创作者网站  | `https://yingkedrama-creator.vercel.app` | 独立 Next.js；网页登录、作品与概览查询、关闭身份和退出撤销实测通过                                   |
| API         | `https://yingkedrama-api.vercel.app`     | 已连接受限 Neon 事务池和 TLS Redis；分类、测试剧目/分集写入及云端 multipart 初始化成功；支付保持关闭 |
| 媒体 Worker | Hobby 2 GiB Daemon 已部署                | 小视频和四块原片真实转码成功，加密 HLS 及浏览器播放通过；仍受免费 CPU/内存时数约束                   |
| 媒体网关    | `https://yingkedrama-gateway.vercel.app` | 健康 200、公共 API 200、无凭证列表 401 / 分片 403、内部路径 404；没有重定向源站                      |
| 支付维护    | 未部署                                   | 免费阶段不启用真实支付；不会以已部署媒体 Worker 代替支付恢复进程                                     |

API 首次发布发现共享包的 TypeScript 运行引用缺失，已按下述预打包方式修复。后续实际接入发现 Neon PgBouncer 拒绝旧启动参数（08P01），现已使用下述事务模式并在线验证业务读写；API 固定 iad1。没有上传开发凭证或升级套餐。早期构建和本地验收与后续云接入应分开理解，以下记录保留具体边界。

同日继续按免费范围开通，用户确认 Marketplace 条款及数据共享后，已创建 Neon Free PostgreSQL（iad1，1 GB、100 CU 小时/月）、Redis Cloud Free（30 MB、100 操作/秒、30 连接、5 GB 流量/月、无持久化/高可用），供应商控制台确认 Redis TLS 开启且策略为 `noeviction`。完成 Neon 邮箱激活，并创建原片、成片两个 Private S3 兼容桶；没有另建 Blob，没有绑卡或升级。资源开通阶段尚未接入业务，随后已完成 CLI 授权、受限数据库角色、迁移与四服务部署，最新验收见下节。Neon 当前凭证文档按 branch 的 `storage:read` / `storage:write` 授权，不能把它描述成已经具备桶/前缀级 IAM；已按两个同级分支隔离存储身份，真实存储拒绝矩阵仍待入口问题恢复后验证。免费资源用于开发验收，不能据此宣称已经达到生产支付与视频安全目标。

本次准备代码的本地验收：类型及仓库检查、5 项上下文/逐层审计测试、`FFMPEG_THREADS=1` 下 5 项真实媒体测试通过。网关镜像重新构建、逐层审计及只读非 root 启动通过；分别验证文件秘密的 Docker 模式和运行时环境秘密的 Vercel 模式，后者覆盖缺失平台 IP、伪造普通转发头、非法地址、多地址链、IPv4、IPv6 与映射地址。完整隔离容器检查通过：分片逐次鉴权、缓存后撤权、Range、源站错误隐藏、真实加密 HLS 及序号 IV 解密、独立支付身份。报告在 `.local/image-reports/2026-11-30T21-48-37-000Z/`（目录为 UTC 时间）。生成的 Hobby Worker 与 HTTP 网关配置经当前 Vercel schema 校验通过；没有因此执行云部署。

## admin 与 API

App 的构建默认地址为 `https://api.hulaquan.tv/api/v1`，用户启动后直接连接，无需输入或保存链接。旧版保存地址不再使用；媒体继续使用 API 授权返回的统一网关。此变更需要重新生成 App 安装包，不要求更改服务器环境或重新开通资源，支付仍关闭，构建与验证边界见 [App 运行与验收](mobile.md)。

### 免费存储链路复验（2026-12-01）

存储继续使用既有 Neon Free 的两个私有分支，没有增加付费项目、绑卡或升级，Vercel API 再次确认团队套餐为 Hobby。本机直达存储仍受 ALB 403 阻断，云端 `PutBucketCors` 仍不能成功，因此正式上传改走现有免费 Nginx 网关的精确 Origin 转发；不是公开源站或扩大 CORS。API 设置 `UPLOAD_RELAY_PUBLIC_BASE_URL` 与 `UPLOAD_RELAY_CHUNK_BYTES=3145728`，后台上传/CSP 来源加入网关。

实测 Vercel 大请求上限与 Neon 原生 multipart 最小分片不兼容：3 MiB 上传成功但原生合并返回 `EntityTooSmall`。新增 0011、0012 加法迁移，保留旧会话协议；新视频每片保存为独立对象，Worker 只读、按 ETag 和字节核验后流式拼接。完成接口只冻结清单和创建任务，不能直接发布；处理与失败恢复边界见[媒体流水线](media-pipeline.md)。迁移前各有一致性事务读取的加密快照并核验认证解密，非完整恢复演练；12 个迁移哈希和三个受限角色均复核通过。

本次实际验收：294,593 字节的 5 秒样片与 10,485,883 字节的有效填充样片，经后台 BFF 申请、网关 OPTIONS/PUT 上传；后者分为 3 个 3 MiB 块和 1 个 1,048,699 字节块，全部返回 ETag。Worker 真实读取、转码并回写实际总字节，任务均 succeeded。两组 HLS 的主/子列表、16 字节临时密钥和两个分片均取到，AES-CBC 解密检查 TS 同步字节通过；响应没有源站、桶名或存储签名。封面经网关返回 PNG，真实解码为 128×192。无凭证分片 403、网关内部入口 404；云端退出测试会话后，原预览列表 401、分片 403，测试会话文件已清空。

Chrome 后台两集均实际播放至约 5 秒结束，播放器 `readyState=4`；补齐 `crossOrigin="anonymous"`，优先 HLS.js，原生 HLS 作为不支持 MSE 时的回退，修复浏览器原生加载失败。浏览器保留验收页，一部明确标记 `[存储验收]` 的私有草稿及两集样片保留供运营检查，没有公开发布或改变实际商品。失败的原生 multipart 测试由认证云维护接口终止，返回 expired=1、pending=0，业务审计保留。

API/后台/创作者网站仍通过 Git 构建；媒体 Worker 使用独立上下文 `.local/vercel/media-worker-jiXgzV`，网关使用 `.local/vercel/gateway-x4yo6t`，均已 Ready，未上传整个工作区。独立上下文包含本次对应服务代码；平台记录的 Git metadata 可能是生成上下文时的前一提交，不能据此代替上下文清单核验。代码发布记录为 `591c0f3`、`8b32ead` 及后续维护文档/兼容拒绝提交，生产域名按部署别名复核，不能把 monorepo 的“无相关变更而取消构建”当作线上故障。

本地 83 项行为测试、类型、格式/仓库/移动静态检查、基础设施检查、Vercel API 打包与 5 项镜像边界测试通过。新增覆盖 3 MiB 网关实传、图片改签/到期/状态撤销、独立分块清单幂等、缺片/替换拒绝及过期删除游标恢复；旧协议重启提示补测通过。API/迁移镜像报告 `.local/image-reports/2026-12-01T07-17-24-177Z/`、网关 `2026-12-01T07-04-49-219Z/`、Worker `2026-12-01T07-04-51-345Z/`，均完成逐层审计与只读非 root 启动；隔离真实 Worker/HLS 和网关检查通过。收尾已停止本项目本地业务容器，基础设施和数据卷保留。

这次只完成免费开发环境的上传、处理和后台加密预览闭环，不是无限免费托管承诺。Hobby Daemon 的空闲内存也消耗共享额度，耗尽会停机；没有开启付费扩展或真实支付。四个云存储身份的完整拒绝矩阵、外层日志凭证脱敏、原生 Android/iOS 和真实商户验收仍待完成。

### 免费资源接入维护（2026-12-01）

本机 Vercel CLI 67.0.0 已获得 `yingkedrama` 授权。所有云操作通过根命令 `pnpm infra:cloud --service api|admin|creator|media-worker|payments|gateway ...`；默认目录是 `.local/cloud/<service>`，只保存项目关联元数据。API/后台/创作者网站从 Git 构建；本地 `deploy` 必须显式提供 `--context .local/vercel/<对应服务>-<后缀>`，禁止上传整个工作区。CLI 的 `env add --environment production --sensitive --force --yes` 通过 stdin 接收秘密，不把值放进参数或日志。需要本机网络代理时仅对本次命令设置标准代理环境变量，不改变系统配置或关闭 TLS 校验。

### 创作者网站与支付配置更新

创作者网站使用独立项目 `yingkedrama-creator`，项目根目录 `apps/creator`，Node.js 24、iad1 和冻结依赖构建。通过 Git 获取源码，构建允许读取必要共享包；不通过 CLI 上传本地工作区。运行环境仅包含 `CREATOR_WEB_ORIGIN`、`CREATOR_API_INTERNAL_URL` 和 `GATEWAY_AUTH_SECRET`，没有数据库、支付或存储长期凭证。正式入口配置为 `https://yingkedrama-creator.vercel.app`，会话和 POST 来源验证见[创作者专题](creators.md)。

本次服务更新需要依次执行云数据库 0008–0010 加法迁移、受限角色重新授权、API/后台/创作者网站发布和媒体 Worker 更新。迁移前已在本机忽略目录保存一致性事务读取的加密逻辑快照，包含旧表记录和序列值；这不是 `pg_dump` 完整恢复演练。独立备份密钥与数据均不进入 Git 或构建上下文。API 新增独立生产 `PAYMENT_CONFIG_ENCRYPTION_KEY`，供后台加密保存商户配置；不复用本地开发主密钥。真实收款总开关继续关闭，支付维护进程仍不部署。

2026-12-01 更新已发布，Git 业务版本为 `9e5f1c7`。上述云迁移已应用并重复核验，三个受限角色复核通过。API、后台、创作者网站均为 Ready；Worker 使用新生成的独立上下文 `.local/vercel/media-worker-tABIsK` 发布，Daemon 日志确认 `Media worker ready (concurrency 1).`。现有网关保留，重新验证公共 API 与拒绝无凭证媒体请求。

| 服务        | 本次部署 ID                        |
| ----------- | ---------------------------------- |
| API         | `dpl_2WveYZqvB6uqTV2ZHpRgEuMK72pA` |
| 后台        | `dpl_APXLmuj3px3gxX4LeTwdCf5DSaKu` |
| 创作者网站  | `dpl_Fco9yqXqPXVrrnrEJxPV7PX6SkiE` |
| 媒体 Worker | `dpl_9fQwNismL2ndRKHmSo53oYsnCgV5` |

线上验收覆盖后台登录、会话、新增创作者搜索/用户列表、支付渠道与 ZPAY 配置读取；确认加密主密钥就绪、支付总开关关闭、可用支付方式为空。创作者网站首页 200、匿名会话 401、跨站登录 403；临时正式创作者账号登录与概览/作品查询 200，Cookie 为域名专用 HttpOnly/Secure/SameSite=Lax，响应不含访问令牌且禁止缓存。网页凭证调用普通 App 账号接口返回 401；关闭创作者身份后查询 403；退出后原会话 401。测试账号及其会话已删除，管理员测试会话已退出。记录位于忽略目录 `.local/cloud/update-acceptance.json`。

本地 76 项行为测试、类型、格式/仓库/uvue、隔离基础设施 smoke、基础与业务 Compose 检查、5 项镜像边界测试、Vercel API 打包测试、两个 Next.js 生产构建通过。API/迁移镜像报告在 `.local/image-reports/2026-12-01T05-49-40-904Z/`，Worker 在 `.local/image-reports/2026-12-01T05-47-53-227Z/`，均完成构建、逐层审计和无源码挂载启动检查。Git 暂存 447 个文件经发布扫描，并与当前云秘密比对通过。API 集成测试文件改为串行，避免全局 inbox 扫描互相领取测试任务，测试内的并发断言保留。

这次更新未解除原有 Neon S3 入口/CORS 阻断，未完成浏览器原片直传、云转码到 HLS 播放、真实商户或 Android/iOS 真机验收。创作者账号仍由运营开通，原片上传新增归属要求不会自动把历史作品分配给账号。

Neon 主业务分支已应用并重复核验 0001–0007；`pnpm infra:cloud-db` 校验当前迁移文件 SHA-256 后创建或复核 API、媒体、支付三个独立数据库角色。它读取忽略目录中单独的云迁移配置，不加载开发 Docker 环境。API 连接池为 2，媒体角色不能访问订单，支付角色不能访问媒体，三者均无 schema CREATE 或迁移表权限。API 自动扩容仍须由托管数据库的实际连接预算约束，`SERVICE_MAX_INSTANCES` 只做配置一致性校验。

存储使用两个同级 Neon 分支隔离原片/素材与成片，不能使用共同祖先分支的凭证。经用户确认创建四枚 90 天凭证：API 上传读写、API 成片只读、Worker 原片只读、Worker 成片读写；Neon 写权限隐含读取，不提供桶/前缀级 IAM。凭证于 2027-03-01 过期，生产管理员需在过期前按同范围更新对应服务并验证。首次创建遇到浏览器中断的一枚未使用写凭证已撤销，用同范围、同期限凭证替换。

`S3_MEDIA_ENDPOINT` 显式指定成片 origin 时必须同时配置独立 `S3_MEDIA_ACCESS_KEY_ID` 及 `S3_MEDIA_SECRET_ACCESS_KEY` 或秘密文件。`videos/` 的读写和流式分片输出走该 origin/身份；原片及运营素材走上传 origin/身份。成片失败不能回退到上传写身份。Worker 设置 `WORKER_UPLOAD_CLEANUP=false`，保留原片只读；API 的 `/internal/maintenance/uploads` 由独立 `CRON_SECRET` Bearer 验证，每次最多处理 5 个过期上传、每个 S3 abort 最多 2 秒，失败保留持久记录供重试，不持事务等待 S3。Hobby Cron 每天 UTC 02:00（北京时间 10:00）执行，单日清理吞吐有限；有积压时运维可在一小时预算后认证调用，不能假设它能清理无限上传攻击。网关不公开内部维护入口。

`pnpm infra:cloud-storage` 从 `.local/cloud/storage-layout.json` 和各服务已下载的私有凭证文件读取受控配置，验证读写、同级分支、匿名拒绝、流式输出、签名 PUT 与 multipart，并将上传桶 CORS 限为指定后台 HTTPS origin。只操作随机测试对象，结束清理自身对象，不开放桶匿名权限。当前本机对实际存储入口的直连及代理请求均得到 ALB HTML 403，尚未完成存储读写、CORS 和上传转码云验收；不能将这个结果写成权限验证通过。托管 Redis 已实测验证 TLS PING 与 Lua；角色连接、11 项 runtime 测试及完整 64 项本地行为测试通过（新增事务池与受控 CORS 初始化行为）。

云初始化产生的 owner/BOOTSTRAP Development 集成变量仅用于受控迁移和取回配置，已解除两项资源临时关联并确认 API Development 无环境变量。运行服务不使用 owner。凭证和运行主密钥只保存在忽略且权限 0600 的文件及对应 Vercel Secret 环境变量中。管理员登录信息单独保存在本机 `.local/cloud/admin/access.txt`，不要分享包含主密钥的汇总文件。

手动初始化精确 CORS 使用 `POST /internal/maintenance/storage/cors`，同样要求独立 `CRON_SECRET` Bearer 和 Redis 每分钟一次预算。只读取服务端 `ADMIN_ORIGIN` 与两个上传分支桶配置，忽略请求体提供的 origin、bucket 或 URL；网关仍封锁整个 `/internal/`。该操作不开放匿名读取，不将 Worker 的媒体写凭证放入 API。真实云端调用已到达存储服务，但返回 `NoSuchBucket`，因此 CORS 初始化尚未成功；不能把接口存在写成 CORS 已配置。

存储排查使用 `GET /internal/maintenance/storage/status`，要求同一维护身份、每分钟最多一次，只检查服务端预设的原片、素材和成片桶。逐项读取桶列表、HEAD 和 CORS，每个上游请求最多 3 秒；只返回脱敏状态和白名单错误码，不返回源站、桶名、密钥或供应商错误正文，也不接受调用方指定目标。该入口用于区分本机网络和云服务错误，不以健康 200 代替实际视频验收。

实际云端 multipart 初始化成功，但本机原片 PUT、ListBuckets、匿名探测及 CDN 固定源站转发均得到 ALB HTML 403，且 Neon 业务日志只有云端成功请求，没有这些拒绝记录。当前证据说明本机到存储入口仍有网络/供应商入口阻断，不能归咎于 CORS、密钥或直接认定某个地区被禁止。临时 CDN 转发试验已撤回，生产网关只保留经 Nginx 鉴权的媒体路由。两个验收 multipart 已由云端认证维护接口成功终止（expired=2、pending=0），测试草稿、分集与上传记录已清理，审计记录保留。上传转码、浏览器预览、真实存储四身份拒绝矩阵尚未完成；不能将资源创建、启动日志或本地媒体测试替代完整云验收。

同一 Git 仓库导入两个 Vercel 项目，Node.js 使用 24.x，启用 monorepo 的项目根目录外共享源码访问。分别设置：

| 项目 | Root Directory | Framework | 配置                                               |
| ---- | -------------- | --------- | -------------------------------------------------- |
| 后台 | `apps/admin`   | Next.js   | `apps/admin/vercel.json`，冻结安装与 `pnpm build`  |
| API  | `apps/api`     | Hono      | `apps/api/vercel.json`，预打包为 `dist/server.mjs` |

两个应用 manifest 与项目设置均固定 Node.js 24.x，避免平台默认版本变化。API 的 `pnpm build:vercel` 用 esbuild 将 `server.ts` 与必要共享包代码打包为 `dist/server.mjs`，第三方依赖显式列于 API manifest，Vercel 从 `dist` 发现 Hono 入口并追踪运行依赖；不依赖部署后保留 workspace TypeScript 源码。构建元数据保存在忽略的 `.local/vercel-api-build-meta.json`，不进入公开产物。`pnpm test:vercel` 验证共享源码已打包、无跨应用输入，以及无生产配置时使用普通 Node 导入产物后的健康检查与业务拒绝行为。

API 的 `server.ts` 导出 Hono 应用，按实例合并初始化、失败后允许重试，接入 `attachDatabasePool`；业务模块在运行配置校验后加载，不调用 Node 监听器，不启动支付或转码循环。支付通知的冷启动验签及 inbox 提交不依赖 Redis；认证、下单和新播放仍在限流依赖失败时关闭。原 `src/index.ts` 继续供 Docker/本地服务使用。`/health` 只反映进程入口存活，不查询数据库，也不证明商户或存储已就绪。

所有部署环境都使用隔离的 PostgreSQL、Redis 和 S3，不能将 Preview 连到生产数据库、BullMQ 前缀或支付商户。Neon API 使用 pooled URL、`DB_POOL_MODE=transaction` 和 `DB_POOL_MAX=2`；由于 PgBouncer 拒绝 schema/超时启动参数，每次独立语句也包在短事务内，使用 `SET LOCAL` 固定 `app,public`、UTC、5 秒语句、3 秒锁及 10 秒空闲事务超时。设置不会泄漏到池中下一事务，失败先回滚。Worker 使用 direct URL 和默认 `DB_POOL_MODE=direct`；API、后台与创作者 Functions 当前按下文区域迁移记录使用 `sin1`，原有数据服务仍在美国；需验证跨区往返和数据库预算。用数据库池服务的实际 server connection 上限限制自动扩容总连接，而非把 `SERVICE_MAX_INSTANCES` 声明当成 Vercel 的扩容开关。Redis 必须支持 TCP/TLS、Lua 和 BullMQ，队列实例禁止淘汰；HTTP-only Redis 接口不能直接替代当前适配器。

运行配置至少包括：

| 组件  | 服务端变量                                                                                                                                                                                                            |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| admin | `API_INTERNAL_URL=https://<API域名>`，`GATEWAY_AUTH_SECRET`，`MEDIA_PUBLIC_BASE_URL`，`ADMIN_UPLOAD_ORIGINS`                                                                                                          |
| API   | `SERVICE_ROLE=api`，`RUNTIME_SECRETS_FROM_ENV=vercel`，数据库/Redis/缓存与队列命名空间，管理员/会话秘密，受限 S3 与媒体只读身份，`ADMIN_ORIGIN`，`MEDIA_PUBLIC_BASE_URL`，`MEDIA_KEYRING_JSON`，`GATEWAY_AUTH_SECRET` |
| 支付  | 沿用[支付专题](commerce.md)的配置；默认关闭，真实商户通过验收后启用                                                                                                                                                   |

`GATEWAY_AUTH_SECRET` 使用相同的独立随机值（至少 32 字符；与现有网关兼容时用 64 个小写十六进制字符）。密钥 JSON 格式沿用[安全部署](security-deployment.md)，通过 Vercel Sensitive Environment Variables 注入。不要填写示例中的 `/run/secrets/...` 路径：适配器只在运行时将已配置的秘密写入随机临时目录，目录 0700、文件 0600，并设置现有 `_FILE` 变量。已有文件挂载优先。媒体 Worker 不生成支付/管理员文件，支付进程不生成媒体文件。支持的支付 PEM 变量为 `WECHAT_PRIVATE_KEY`、`WECHAT_PLATFORM_PUBLIC_KEY`、`ALIPAY_PRIVATE_KEY`、`ALIPAY_PUBLIC_KEY`；内容使用真实多行 PEM，不能存入 Git 或镜像。

BFF 仅在平台设置 `VERCEL=1` 时使用 Vercel 覆盖的 `x-vercel-forwarded-for`；忽略普通客户端提交的 XFF/自报客户端 IP。跨项目调用时，BFF 将真实地址放入独立 `X-Gateway-Client-IP` 并附服务端网关秘密；API 验证秘密后才接受此地址。无可信平台 IP 时失败关闭，不把所有人归为同一伪造地址。自建 Docker 的 CIDR/网关校验继续保留。该边界依赖部署平台正确覆盖其系统头，不能在任意自建反向代理上仅设置 `VERCEL=1`。

API 直接入口也要配置 Vercel Firewall 的 IP 速率/连接预算；应用账号限流不替代边缘防护。后台 CSRF/Cookie 的 `ADMIN_ORIGIN` 必须等于实际后台 origin。配置 Vercel Deployment Protection 时，支付回调和网关必须仍能访问必要端点；应通过平台的受控访问配置实现，不能整体关闭业务鉴权。

## 媒体网关

Nginx 的 `auth_request` 和分片缓存仍由独立网关承担，不能把 S3 签名重定向给播放器。现有网关支持 HTTPS 回源到 Vercel API，启用 TLS 证书校验与 SNI：

```dotenv
API_UPSTREAM_HOST=api.example.com
API_UPSTREAM_PORT=443
API_UPSTREAM_SCHEME=https
ADMIN_UPSTREAM_HOST=admin.example.com
ADMIN_UPSTREAM_PORT=443
ADMIN_UPSTREAM_SCHEME=https
```

这些是运行时配置，只有纯主机名和端口；不接受任意请求参数作为回源目标。媒体域名解析到网关，`MEDIA_PUBLIC_BASE_URL` 指向它；API/BFF 直接访问各自 Vercel 域名。网关运行时秘密文件与 API/BFF 共享网关秘密。默认回源仍是隔离 Compose 的 `api:4017` 和 `admin:3000`。网关不能作为 Daemon 运行，因为 Daemons 不接收入站 HTTP/TCP；现可生成独立 HTTP 容器 Services 上下文：

```bash
pnpm infra:vercel --service gateway --region sin1
```

生成目录的 `services.gateway` 仅构建 `gateway/` 白名单目录，监听 8080，由顶层 rewrite 接收请求，保持 Nginx `auth_request` 与私有分片缓存。HTTP 容器沿用 Functions 的请求生命周期及临时磁盘，实例缩容后缓存可丢失；不能以缓存作为授权来源。使用平台默认的 2 GB 内存，不启动常驻 Daemon。配置依据见官方 [Container Runtime](https://vercel.com/docs/functions/runtimes/container) 和 [Services routing](https://vercel.com/docs/services/routing)。本地镜像验证不能替代真实云端头覆盖、网络、TLS 和取片验收。

该上下文显式设置 `GATEWAY_PLATFORM=vercel`、`RUNTIME_SECRETS_FROM_ENV=vercel`，运行时还必须有 Vercel 设置的 `VERCEL=1`。仅在此模式接收平台覆盖的 `x-vercel-forwarded-for`，通过 Nginx 地址解析器校验 IPv4/IPv6，用同一地址限流及转发给 API；缺失/异常时除 `/health` 外返回 503。普通 XFF 或 `X-Gateway-Client-IP` 不能替代。自建 Docker 默认 `GATEWAY_PLATFORM=docker`，继续只信 TCP 对端。不要在可绕过 Vercel 入口的容器上启用平台模式。DNS 从容器自身 `/etc/resolv.conf` 读取，不硬编码 Docker 内部 DNS。秘密文件优先；只有 Vercel 环境允许读取运行时 `GATEWAY_AUTH_SECRET`，配置渲染到权限 0600 的临时文件后从 Nginx 进程环境移除，不能通过构建参数注入。

## 媒体与支付 Worker：Daemons

发布整文件 PUT 时，先应用 0032 迁移并发布兼容的媒体 Worker，再部署 API 和两站，核验签名、私有存储 PUT 和转码。使用私有 Blob 接收新原片时，先为媒体 Worker 配置同一私有桶的服务端凭证并部署支持 Blob 的 Worker，再给 API 设置 `UPLOAD_BLOB_STORE_ID` 和 `DIRECT_VIDEO_UPLOAD=both`。优先使用项目关联的 OIDC，运行环境无法使用 OIDC 时配置桶专用 `BLOB_READ_WRITE_TOKEN`。网页项目仅需连接已在 CSP 声明的 Blob 上传入口。回滚新会话时撤下 `UPLOAD_BLOB_STORE_ID` 并重新部署 API，已有 Blob 会话仍按数据库中的桶继续上传、转码和清理。Blob 直传避免网页和媒体网关中转原片，桶存储、上传操作与 Worker 下载另按 [Blob 用量](https://vercel.com/docs/vercel-blob/usage-and-pricing)计费。

核对 2026-11-27 的官方文档，Vercel Daemons 已公开测试，支持从 Dockerfile 运行常驻 BullMQ 等消费者。当前媒体 Worker 可保留 FFmpeg 及数据库任务领取/恢复逻辑；支付维护也可独立运行，无需改成不可靠的请求结束后后台循环。

用根基础设施入口生成独立部署目录：

```bash
pnpm infra:vercel --service media-worker --region sin1
pnpm infra:vercel --service payments --region sin1
# Hobby 免费档：媒体 2 GiB，FFmpeg 解码/滤镜/编码各限制为 1 线程
pnpm infra:vercel --service media-worker --region sin1 --profile hobby
pnpm infra:vercel --service payments --region sin1 --profile hobby
# Pro：媒体单实例 4 vCPU / 8 GiB，四个任务并行，每任务一个 FFmpeg 线程
pnpm infra:vercel --service media-worker --region sin1 --profile pro
```

Vercel 计算服务统一使用 `sin1`（新加坡），生成工具固定为 `sin1` 并拒绝其他区域。每次生成新的 `.local/vercel/<service>-<随机后缀>/`，工具仅准备源码，不上传或部署。目录包含顶层 `vercel.json`、无秘密的静态占位页，以及 `worker/` 白名单构建上下文；daemon 的 `root` 固定为该 `worker` 子目录，Docker 不会收到整个 monorepo。API/后台 Git 导入不会自动发布这些生成目录。核对报告后，可以在该目录通过 Vercel CLI 67.0.0 或更新兼容版本关联专用项目，配置该角色的 Production 环境变量，再显式生产部署。

推荐分别关联媒体与支付两个专用 Vercel 项目，避免它们继承对方的秘密。媒体项目只给受限 Worker 数据库/S3、Redis、媒体主密钥；支付项目只给受限财务数据库及渠道秘密。按[安全部署](security-deployment.md)授予数据权限，不能复制本地开发管理员凭证。

生成配置默认单区域单实例，媒体 4 GiB/支付 1 GiB，媒体 3600 秒/支付 60 秒退出宽限；Daemon 构建目标是 Linux amd64。没有声明秘密 `ARG` 或将秘密写入 `ENV`；平台即使将部署变量传为 build arguments，Dockerfile 也不得引用它们。运行时媒体密钥文件由进程生成，工作文件只放临时盘。重新部署、崩溃或超出退出期限由持久任务及领取令牌恢复，不能假设本地盘持久。

默认 `standard` 配置需要支持 4 GiB 实例的套餐；`--profile hobby` 生成媒体 2 GiB/支付 1 GiB 的独立配置，不升级套餐。Hobby 仅支持 1/2 GiB，团队每月共享 5 CPU 小时、420 GiB 小时；长期空闲也占内存额度。单个 2 GiB 媒体实例即使空闲也只够约 210 小时（8.75 天），耗尽会停止 Daemon，不能作为全月持续生产转码或支付恢复保证。免费档适合有额度监测的开发验证与按需运行。公测当前不支持 Preview、自动扩容和持久盘；仍须实测临时磁盘、内存和实际原片。限制依据见官方 [Daemon 限制](https://vercel.com/docs/daemons/limits)。

### Pro 转码容量

`--profile pro` 为媒体 Worker 生成单个新加坡 8 GiB/4 vCPU 实例和四个任务槽位；支付维护仍为 1 GiB。单实例数据库连接池仍为 3，部署时按滚动更新可能并存的进程数预留连接，不能把任务槽位误当作连接数或实例数。Hobby/standard 不自动升到四并发；有显式生产变量时以变量为准。任务独立临时目录、领取令牌、幂等提交和租约恢复保持生效。媒体终止宽限为 3600 秒，滚动部署期间旧任务可继续完成，可能短暂出现超过四个运行任务并额外计费。

2026-12-08 核对官方限制：Pro 可用 1/2/4/8 GiB，CPU 分别为 1/1/2/4；团队同时运行默认上限为 16 vCPU 和 32 GiB。Pro 并非固定月费内无限转码，Daemon 按 Active CPU 与 Provisioned Memory 计费，空闲仍计算配置内存。官方起价为每 CPU 小时 $0.128、每 GB 小时 $0.0212；按 8 × 24 × 30 粗估仅该 Worker 内存约 $122.11/月（未扣额度、税费及区域价差，CPU/网络/存储另计），实际以团队账单为准。没有自动扩到团队上限，没有修改消费上限。依据：[Daemon 限制](https://vercel.com/docs/daemons/limits)、[配置](https://vercel.com/docs/daemons/config-reference)、[计费](https://vercel.com/pricing)。

2026-12-08 已将媒体 Worker 独立发布为 `dpl_Bj5No5i6i8Q6NUUYqPuBVC4R2NSv`，生产 Daemon 实际 `sin1`、8192 MiB、ready/desired 为 1/1，启动日志确认 `concurrency 4`。数据库池配置为 3，按滚动更新最多两个进程预留 6 个连接（`SERVICE_MAX_INSTANCES=2` 仅做预算校验，不增加常驻副本）。白名单上下文源文件摘要核验通过，未携带其他应用源码；没有发布同时编辑中的 App/API 业务修改。

北京时间 16:12:50–16:14:06 的连续六次生产队列快照中，四个新 Worker 任务的进度持续推进，并完成两项、继续领取下一项，等待数从 9 降到 7，失败/过期均为 0；旧实例的一项任务在滚动退出期间短暂并存。截图中的《养鱼翻车实录》第 25 集已核实任务 `succeeded`、进度 100、媒体 `ready`。这是并发与恢复机制的线上验收，不代表所有原片吞吐都固定提高四倍。私有运行记录位于 `.local/worker-pro-upgrade/`；本地 Worker 10 项、上下文与逐层扫描 8 项测试、类型与仓库检查通过。

16:18 已确认旧实例的第 42 集通过第二次领取恢复，动态进度继续推进。16:22:50 最终快照确认运行、等待、失败及过期任务均为 0；完成列表核验《养鱼翻车实录》第 42 集和 `111` 第 44 集均为 `succeeded`、进度 100、尝试次数 2。平台实例 ID 未改变，日志仅一次四并发启动，未发现进程重启证据；第二项任务的暂时中断具体原因未捕获，不能归因为 OOM。持久任务的有限恢复已成功，不存在遗留卡住任务。资源与完整验收摘要见忽略目录 `.local/worker-pro-upgrade/acceptance.json`。

## 验证与发布顺序

本地执行类型、行为、后台生产构建、构建上下文/逐层扫描测试、项目镜像构建和网关集成检查。Vercel 云构建、amd64 Worker、真实域名/TLS、平台 IP 覆盖、数据库总连接和实际商户另行验收，不能用本地通过代替。

继续遵循[视频切换](security-deployment.md)：已有内容先重转码/预览，发布支持 HLS 的 App，再切换服务；旧 MP4 没有静默回退。迁移通过独立身份执行，不在每个 Function 冷启动时执行 DDL。生产部署前完成备份恢复、秘密、回调和监控。

2026-11-27 本轮本地结果：`pnpm typecheck`、`pnpm check`、后台生产构建通过；60 项业务行为测试和 3 项构建/审计测试通过；生产依赖各级审计告警为 0。四个服务及迁移镜像均重新构建、逐层审计和启动通过，报告位于 `.local/image-reports/2026-11-27T15-51-31-779Z/`；更新后的网关、实际容器转码和受限支付进程集成检查通过。生成的配置按 Vercel 发布 schema 的约束校验通过（该 schema 声明 draft-04 但使用 draft-07 关键字，本地校验器按 draft-07 语义处理）。这不是 Vercel 云构建或线上验收；本项目业务测试容器已停止，基础设施和数据保留。

官方依据：[Hono](https://vercel.com/docs/frameworks/backend/hono)、[可信平台请求头](https://vercel.com/docs/headers/request-headers)、[数据库连接生命周期](https://vercel.com/docs/functions/functions-api-reference/vercel-functions-package)、[Daemons](https://vercel.com/docs/daemons)、[Daemon 配置](https://vercel.com/docs/daemons/config-reference)、[Daemon 限制](https://vercel.com/docs/daemons/limits)、[Git 协作与提交归属](https://vercel.com/docs/deployments/troubleshoot-project-collaboration)。

## 本次收尾验证

本地 `pnpm check`、`pnpm typecheck`、64 项业务行为、`test:vercel`、5 项镜像边界测试与 `infra:check` 通过。最新 API/迁移镜像报告位于 `.local/image-reports/2026-11-30T22-50-01-776Z/`，媒体 Worker 报告位于 `.local/image-reports/2026-11-30T22-50-24-291Z/`，均包含白名单上下文、依赖、逐层审计和启动结果。业务测试容器已停止；开发 PostgreSQL、Redis、MinIO 与数据卷保留。

Vercel 平台请求日志实测保留媒体请求路径（验收使用无效占位凭证）。应用与 Nginx 不记录凭证不代表平台日志也已脱敏；生产媒体切换前必须落实平台日志的路径处理、访问控制和保留期，并完成实际授权播放、撤销与跨域验收。此次四服务部署是免费开发验收环境，不是已完成真实支付、原生视频或整套生产安全验收。

## 商店内购部署

后台与 API 新增商店配置、SKU、核验和恢复接口，使用迁移 `0013_store_purchases.sql`。先做加密数据库快照、应用新增迁移、刷新受限角色，再发布 API 和后台；默认仍关闭真实付款，暂无开发者账号或商店凭证。持续支付维护未部署，`STORE_MAINTENANCE_READY` 保持 false，见[商店内购](store-purchases.md)。

`pnpm infra:vercel --service api|admin` 生成服务独立白名单上传目录，再由 `pnpm infra:cloud --service <service> --context <生成目录> deploy --prod` 部署已关联项目。仅复制该应用及必要共享包，不上传 `.env`、`.local`、其他应用、测试或密钥；运行时环境由现有项目注入，构建上下文不含秘密。

2026-12-01 已在云端完成迁移 0013（之前一致性读取的 47 表加密快照已认证解密核验），刷新 API / Worker / payments 受限角色，并分别部署 API、后台和网关。线上读取两种商店默认配置、SKU、恢复积压及匿名拒绝检查通过；支付和商店维护就绪仍为 false，没有新增付费计划或开发者账号。后台配置与财务恢复页面另在本地隔离会话完成浏览器验收。

## Android 应用内更新发布（2026-12-01）

已完成新增迁移 0014–0018、受限角色复核及 API / 后台 / 网关发布。迁移前保存并认证解密核验 55 表逻辑快照；兼容迁移 0015 只准备既有验证码配置表结构，本次独立部署源码不包含工作区未提交的验证码渠道业务实现。没有新建付费资源或启用真实支付。

发布 API 版本 `dbb5562`（`dpl_5qRgMWES83HDeDaiKcrfFP9sXvgr`）、后台 `e294607`（`dpl_CeL7xzRBWWtsoWepbHX4KhYWwrkW`）和独立网关 `dpl_6yPa5w56kUrZpF1Li458BfP4bHfd` 均为 Ready。API/后台从 Git 构建，网关使用白名单上下文 `.local/vercel/gateway-dmgZXl`；部署前用已验证提交隔离源码，保留工作区其他改动。

Android 0.1.2（102）完整 APK 已上传并设为可选更新，最低支持版本号为 1。真实 8 分片上传、服务端 v2 签名与清单校验、当前版本判断、网关完整下载摘要、撤回旧凭证 403 和恢复分发通过。API 设置批准的包名及公开证书摘要，不向客户端交付存储或签名私钥。线上报告 `.local/cloud/app-update-acceptance.json` 不包含会话或下载凭证；含临时 URL 的云打包原始日志仅在忽略目录保存。

独立发布源码共 114 项行为测试、类型、格式/仓库/18 个 uvue 检查通过；6 项构建上下文隔离和 Vercel 打包测试通过。最终 API/迁移镜像报告 `.local/image-reports/2026-12-01T10-46-20-446Z/`，后台及网关报告分别位于 `2026-12-01T10-26-45-982Z` 与 `2026-12-01T10-26-45-980Z`，均完成构建、逐层审计和只读启动检查。临时本地验收页面已退出并关闭，自己的本地预览进程已停止。真机覆盖安装与安装权限仍待验收，使用方法见 [应用更新](app-updates.md)。

## 呼拉圈 Android 0.1.3 配套发布（2026-12-02）

本次按当前 App 更新补齐社区依赖。发布前保存了 58 张表的一致性加密逻辑快照并核验认证解密（不代替完整恢复演练），应用并复核 0019/0020 迁移，通过根命令 `pnpm infra:cloud-db` 重新核验三个受限角色。API 与后台分别从独立白名单上下文 `.local/vercel/api-H2x39w`、`.local/vercel/admin-2Fphy1` 部署，没有上传整个工作区；上下文只包含对应应用及必要共享代码，本轮没有携带待发布的验证码渠道业务改动。源码快照与逐文件哈希保存在忽略目录，不能以平台自动生成的 Git metadata 代替实际发布源。

| 服务 | 部署 ID                            | 结果                  |
| ---- | ---------------------------------- | --------------------- |
| API  | `dpl_9Ekqaaiwe4nEHoLhSyCtuiA1ABiy` | Ready，生产域名已生效 |
| 后台 | `dpl_GkrhPDc9y52qtaAXCnwWf1MYAbjX` | Ready，生产域名已生效 |

线上验收覆盖社区公开接口、匿名拒绝、入驻审批、客服归属与后台回复、双账号 SSE 消息和退群发言拒绝；临时验收账号及数据已清理，审计保留。原有免费资源、媒体 Worker 和网关继续使用，没有开通付费服务或启用真实支付。

DCloud 免费云队列生成的 `0.1.3` / `103` APK 已通过旧版签名连续性检查和服务端核验，上传 9 分片后发布为可选更新。102 能获取 103，103 返回无更新，完整私有网关下载的 SHA-256 与 APK 一致，未返回存储回源头或重定向。报告位于 `.local/cloud/android-013-services-acceptance.json`、`.local/cloud/android-013-update-acceptance.json`。Android 覆盖安装及两端真机仍待验收，详见 [App 运行与验收](mobile.md)。

## 工作区统一 Git 发布（2026-12-02）

将工作区尚未提交的验证码渠道、社区与客服服务、呼拉圈 App/网页品牌和 Android 0.1.3 验收记录，按功能依赖拆为独立提交后一次推送 `main`。本次包含此前独立 APK 配套部署中排除的验证码业务实现与后台入口；沿用已核验的 0015、0019/0020 生产迁移和受限角色，未修改历史迁移，没有新增支付或媒体 Worker 变更。

提交前在隔离源码副本完成 118 项行为测试、API/后台/创作者网站生产构建；工作区类型、格式/仓库/28 个 uvue 检查、迁移完整性和基础设施检查通过。各提交分别检查 Git 索引中的公开文件，另核对已知云端凭证未进入待发布源码；`.local`、私有环境、构建日志、APK 和证书继续排除。

推送使用已有 GitHub → Vercel 集成触发 API、后台和创作者网站构建，不上传本地工作区，也不另建收费服务。以对应提交的 Vercel 构建终态和生产域名验收确认发布；不能仅凭 Git 推送成功认定已上线。验证码页面上线后仍需系统管理员在页面中保存服务商配置并完成真实收信测试，不能把权限和接口验收当作已成功发送邮件或短信。

## 2026-12-02 支付自动可用调整

本轮代码移除支付总开关和单一服务端发行策略；旧环境中的对应变量可保留但已无效。凭证、域名和商店商品未配置时没有可售渠道，不能据此认定真实商户已开通。上文关闭开关的记录为当时部署状态。持续支付维护仍需独立运行，本轮配置改动不会自动部署守护进程；不完整配置、真实渠道和原生验收边界见[支付渠道管理](payment-settings.md)。

## 2026-12-02 服务部署核查与支付维护补齐

通过已登录 Chrome 的 Vercel 团队面板及根 `pnpm infra:cloud` 核查：

| 组件                            | 部署与职责                                                          | 本轮状态                           |
| ------------------------------- | ------------------------------------------------------------------- | ---------------------------------- |
| `yingkedrama-api`               | Hono Functions、支付验签入 inbox、账号与业务授权                    | Git 生产部署 Ready                 |
| `yingkedrama-admin`             | 运营后台及同源 BFF                                                  | Git 生产部署 Ready                 |
| `yingkedrama-creator`           | 创作者网站及同源 BFF                                                | Git 生产部署 Ready                 |
| `yingkedrama-gateway`           | 独立 HTTP 容器、媒体鉴权与私有源站转发                              | 生产部署 Ready                     |
| `yingkedrama-media-worker`      | 2 GiB Daemon、FFmpeg、任务恢复、outbox 与临时业务记录清理           | 1/1 Ready，iad1                    |
| `yingkedrama-payments`          | 1 GiB Daemon、支付/商店 inbox、订单及退款补偿、日账单与过期会话清理 | 新增部署，1/1 Ready，iad1          |
| 上传 / APK 清理                 | API 的 `/internal/maintenance/uploads`，`0 2 * * *`                 | 生产部署配置已复核，不需要独立项目 |
| PostgreSQL、Redis、私有对象存储 | 沿用已接入的 Neon / Redis Cloud / 私有 S3 资源                      | 不重复创建、不升级付费套餐         |

支付使用既有 `yingke_payments` 受限数据库账号、两条连接预算，以及与 API 相同的支付配置加密主密钥。未复制管理员密码、会话密钥、Redis 或媒体存储凭证。三种数据库身份与 20 个迁移哈希已重新核验；没有新增迁移或手工改写交易状态。新增项目不连接公共仓库自动构建，继续使用白名单独立上下文，只上传 API 与必需共享包。当前构建上下文为 `.local/vercel/payments-WWMh3h`；部署 `dpl_5MHiVBCrXh7ihfuAX5CzHv1EQ3Ep`，运行镜像摘要 `sha256:b76dd3ad7a880ba4dc16e5e2461b446237bbce7a70aacdd5468cab98cdada686`。逐文件源哈希保存在忽略目录，平台 Git metadata 不能替代上下文清单。

支付入口现在先成功执行一次维护及账单扫描，才输出 `Payment reconciliation worker ready.`；启动权限/依赖失败不会报告就绪。已在云面板看到该日志及 Alive 实例，未发起真实下单、退款或商店扣款。工作区同期的其他开发改动没有进入本次支付镜像，也不纳入本次提交。

Hobby 仍有团队共享的常驻配额，闲置也计算 provisioned memory；官方文档当前列出 5 Active CPU 小时和 420 GB 小时/月，耗尽停止常驻实例，不自动转为收费。该账号 Usage 页面显示 CPU 上限为 10 小时，内存为 `55.1 GB-Hrs / -`，存在与文档显示差异，不能将横线推断为无限额度，亦不据此承诺持续整月运行。两实例总配置内存 3 GiB，按文档额度从零估算约 140 小时；实际以团队可用配额为准。未绑定付款方式或升级套餐。每日 Hobby Cron 也不能替代 30 秒级支付补偿。

本轮补齐的是部署进程，尚不等于正式商业上线验收：商户/验证码服务凭证与商店商品仍需配置并做真实联调；Android/iOS 的本轮购买页需要重新打包及真机验收；告警投递、完整备份恢复演练和持续运行配额方案仍待完成。部署状态检查与源码清单在 `.local/cloud/service-inventory.json`、`.local/cloud/payments/source-manifest.json`。

本轮验证：独立源码快照通过 `pnpm check`、全工作区类型检查及 7 项构建上下文/云操作边界测试；根 `pnpm infra:check` 通过。在线 13 项读写保护/配置检查通过，支付与三种验证码渠道均因缺少真实凭证而无可用方式。根目录同时有其他开发中的未提交改动，其格式检查未通过，因此本轮未将根目录全量检查记录为通过；只提交并验证本次支付部署改动。

## 2026-12-02 自有域名切换

当前生产域名如下；此前章节中的 Vercel 地址属于历史记录。

| 域名                                     | 应用                                 |
| ---------------------------------------- | ------------------------------------ |
| `https://hulaquan.tv`                    | 创作者网站，唯一网页登录 origin      |
| `https://admin.hulaquan.tv`              | 运营后台                             |
| `https://api.hulaquan.tv`                | Hono API，App 使用 `/api/v1`         |
| `https://media.hulaquan.tv`              | 私有媒体、上传和 APK 下载网关        |
| `www.hulaquan.tv`、`creator.hulaquan.tv` | 307 重定向到 `hulaquan.tv`，保留路径 |

Cloudflare 添加六条 DNS-only CNAME，分别使用 Vercel 对应项目返回的目标；根域名使用 Cloudflare 的 CNAME flattening。Vercel 域名均已核验，配置检查 `misconfigured=false`，HTTPS 验证通过，没有关闭证书验证或启用挑战代理。后台与创作者旧默认域名重定向到各自正式入口；旧 `yingkedrama-api.vercel.app` 保留 API 服务，供已安装 App 继续使用。媒体与支付维护进程不需要新增公众域名。

API 的 `ADMIN_ORIGIN`、`MEDIA_PUBLIC_BASE_URL`、`UPLOAD_RELAY_PUBLIC_BASE_URL`、`PAYMENT_PUBLIC_BASE_URL`，后台的 API/CSP 来源，创作者的精确 `CREATOR_WEB_ORIGIN` 与 API 上游，以及网关上传 Origin 均已同步。支付维护使用相同的公开 API origin。没有更换长期秘密、扩大存储身份或修改历史订单回调快照；历史订单仍按原渠道配置核验。网关内部使用原有平台 HTTPS 主机名作为服务上游；实测切换自有 API 上游时曾出现 502，因此保留可用的平台内部链路，客户端返回的媒体和 APK 地址仍为自有域名，不公开源站。网关的生产项目环境必须显式保存 `PORT=8080`：本次单纯 redeploy 曾丢失配置级端口，平台默认转发 80 而 Nginx 监听 8080；补齐项目环境后重新部署。以后重新发布必须实际请求 `/health`，不能只看部署 Ready。

API、后台和创作者使用既有 Git 构建版本重新部署并读取新环境；网关和支付维护重新部署各自既有独立产物，不上传整个工作区。资源仍沿用免费档，没有绑定付款方式、增加付费套餐或开启打包加速。域名与部署报告在忽略目录 `.local/domains/`；原始运行日志、云打包链接与秘密不进入公开仓库。免费时数、流量和实际商户/真机验收限制沿用上文。

Cloudflare Email Sending Beta 的当前免费收件范围及未接入原因见[用户账号](user-auth.md#cloudflare-邮件边界2026-12-02)。

支付维护新部署已输出就绪日志，未发现本轮错误日志。网关单独检查新后台上传 Origin 预检 204、非信任 Origin 403。

本轮新域名在线 22 项检查通过：六域名 HTTPS 与正确的重定向、旧 API 兼容、后台实际登录及分类/版本列表、跨站 POST 拒绝、创作者正确 Origin 接受与错误 Origin 拒绝、后台 CSP 的新媒体来源、匿名媒体拒绝。另用既有私有验收样片获取新域名 HLS，两个真实分片 AES-CBC 解密的 TS 同步字节通过；退出管理员后原列表 401、分片 403，响应未包含源站、桶名、对象路径或平台内部上游。报告为 `.local/domains/acceptance.json` 和 `.local/domains/hls-acceptance.json`；没有改变样片发布状态或购买权益。

Android `0.1.5` / `105` 已用新域名重新云打包并发布为可选更新，完成九分片上传、服务端签名校验和新媒体网关完整下载摘要核对；继续使用旧包名和证书，最低支持版本号为 `1`。构建、测试与真机边界见[App 运行与验收](mobile.md#android-015-自有域名云构建2026-12-02)。

## 2026-12-02 亚洲 Functions 与大陆访问检查

API、运营后台、创作者网站的仓库 `vercel.json` 和 Vercel 项目默认 Functions 区域最终统一选择 `sin1`（新加坡）。Hobby 保持一个区域，没有开启多区域、付费 failover 或升级套餐；以后从 Git 自动部署继续使用仓库区域配置。部署完成须从平台部署详情确认 `regions=["sin1"]` 并核验生产域名，不以控制台默认值已修改作为上线证明。

首次区域迁移覆盖三套 Node.js Functions，以及面向 App 的媒体网关容器 HTTP 服务；当时媒体 Worker、支付维护 Daemon 与 Neon PostgreSQL、Redis、私有 S3 保留原区域。随后按统一新加坡的要求迁移两个 Daemon，见下节。更改函数区域不会自动迁移存储、现有数据、Daemon 或用户接入的 Anycast/CDN 节点。API 到美国数据服务的跨区延迟须用登录、业务查询、加密 HLS 和更新下载验证，不能只测试无需数据库的 `/health`。

大陆可达性必须用大陆出口测试 DNS、TCP、TLS 和 HTTP。此次已打开 ITDOG 并填写 `https://hulaquan.tv`、选择大陆三网，但执行时要求点击式人机验证；未完成验证前页面自带的示例结果不能计为本站实测。所有含节点的后续结果需记录时间、地区、运营商、解析 IP、状态码和耗时；本机代理链路结果只用于功能及区域核验，不能代替大陆拨测。

函数位于香港或新加坡不等于大陆三网保证畅通。出现 DNS 污染、入口 IP 不通或 TLS 中断时，应根据实际线路报告排查 DNS/CDN 入口，不能仅以切换计算区域或无条件开启 Cloudflare 代理认定故障已修复；不得因此放宽媒体鉴权、信任任意转发头或关闭证书验证。仍使用自有域名，已安装 App 不需要因本次区域调整重新打包。

本轮验收中记录过一次业务请求 503，平台显示该次香港热实例执行约 8 ms。代码检查发现 Redis 自动重连或另一请求建连时，原逻辑会在未 ready 时立即 PING，而连接禁用离线队列，存在并发失败窗口。现将首次连接/重连合并为实例内同一 Promise；自动重连期间最多等待 3 秒，ready 后才 PING，失败/超时清理事件监听并拒绝请求，下一次可重试。不放宽限流、离线排队或数据库回源预算。四项连接状态行为测试、17 项 runtime 测试、工作区类型检查、7 项独立构建边界和 API 构建/无凭证启动检查通过。

区域选择以真实业务为准：香港 Functions 曾成功部署，但香港媒体网关虽可鉴权、取列表和密钥，私有源站分片及 APK 读取返回 503，已先恢复原可用网关。新加坡候选网关通过实际分片读取、AES 解密和会话撤销检查，因此最终把三套 Functions 和媒体网关统一为 `sin1`。网关仍使用四文件白名单上下文，不开放源站。曾执行回滚的项目需要显式 promote 后核验生产域名，不能仅因后续构建 Ready 就认定已切换。

本机取消显式 HTTP/HTTPS/ALL 代理变量后，Cloudflare 出口检查为 `CN`，Vercel CDN 日志也确认目标请求 `clientIpCountry=CN`。这是一条实际大陆出口，不代表全省份、全运营商或所有时段的保证；第三方三网测试仍被人机验证拦住。原始成功与失败状态、部署区域和业务验收报告保存在忽略目录 `.local/region-migration/`，不公开密码、验证码或媒体凭证。

新加坡冷缓存验收另记录到约 5.3 秒后返回 BUSY 的查询，原公共缓存重建租约仅 3 秒。已在不延长数据库超时或增加回源并发的前提下，将租约改为 15 秒，并用带真实到期语义的存储替身覆盖 5 秒冷回源成功提交、跨实例复用，以及旧所有者不得覆盖新锁/版本的场景；细节与进程崩溃等待边界见[缓存规范](cache.md)。

## 2026-12-02 计算服务统一新加坡

API、后台、创作者网站和媒体网关保持新加坡；转码与支付维护也已通过各自的白名单上下文重新部署。六个项目的默认 Functions 区域均为 `sin1`，两个 Daemon 的实际配置为 `instances={"sin1":1}`。不能仅检查部署的 `regions` 字段：还需查询项目 Daemon 的当前 production 部署、实例区域、ready/desired 数量及存活状态，确认没有美国实例继续运行。Vercel 滚动更新时短暂并存的新旧进程沿用数据库任务租约与领取令牌，终止宽限仍为 60 秒。

| 后台进程    | 新加坡生产部署                     | 实例                            |
| ----------- | ---------------------------------- | ------------------------------- |
| 媒体 Worker | `dpl_CYk9TWkytmRNo38eg3o59dSkWKTn` | 1/1 Ready，2 GiB，FFmpeg 单线程 |
| 支付维护    | `dpl_FU2WSQvDhvhLSG4s9mjPZhco5XNY` | 1/1 Ready，1 GiB                |

生成工具与帮助示例的默认区域均改为 `sin1`，以后不传 `--region` 也会生成新加坡上下文。Hobby 仍须传 `--profile hobby`，没有升级套餐、增加常驻实例或扩大运行身份权限。免费 Daemon 配额由团队共享，空闲也消耗 Provisioned Memory，耗尽后平台会暂停进程；本次区域统一不消除已有免费额度限制，见 [Vercel Daemons 限制](https://vercel.com/docs/daemons/limits)。

本轮核验两个进程的生产部署各有 1 个 `sin1` 存活实例，实例总数均为 1，美国旧实例已退出；新部署日志分别出现媒体与支付维护 ready 信息，支付的启动检查已访问其数据库维护路径。通过后台认证接口在既有未发布验收剧目新增样片，294593 字节原片经媒体网关上传，由新加坡 Worker 完成真实下载、转码及成片写入；新版本的两个 AES-128 HLS 分片均可解密为 MPEG-TS，列表和响应头不包含存储地址，管理员退出后取片返回 403。样片未发布，不涉及真实支付或原生设备验收。7 项构建上下文/镜像边界测试、`pnpm check` 和 `pnpm infra:check` 通过，私有验收记录保存在 `.local/region-migration/`。

数据层尚未迁移：现有 PostgreSQL、Redis 和私有对象存储继续在美国，不把“所有计算服务新加坡”写成“所有数据新加坡”。[Neon 区域规则](https://neon.com/docs/introduction/regions)支持新加坡 PostgreSQL 与对象存储，但现有项目不能原地改区域，需要新项目、数据库一致性迁移、对象复制校验与受限身份重建。[Redis Cloud 免费实例规则](https://redis.io/docs/latest/operate/rc/databases/create-database/create-essentials-database/)规定每账号仅一个免费实例，不能在保留现有免费实例的同时并行新建第二个免费实例完成切换。此次保留原数据和连接，没有删除重建、升级或引入另一家服务；数据迁移需要单独安排写入冻结、队列/会话处理、恢复验证和切换窗口。

## 2026-12-02 视频延迟定位与首轮优化

用户反馈开播、拖动与卡顿后，通过同一已发布免费分集、同一游客身份进行有界串行请求测量，播放会话在测量后释放。测试机取消显式代理变量，相关 Vercel 请求日志标识大陆出口。它只代表一条网络，不是全国三网或原生播放器首帧测试。私有报告在 `.local/performance/`，只记录请求类别、状态、字节数、耗时与平台请求 ID，不记录播放地址、凭证或密钥。

| 指标                        | 修改前                       | 上线后首次复测    | 上线后再次复测    |
| --------------------------- | ---------------------------- | ----------------- | ----------------- |
| 播放授权响应                | 4.53 秒                      | 2.87 秒           | 4.14 秒           |
| 取得播放列表                | 两次串行请求，1.17 + 1.21 秒 | 一次请求，1.74 秒 | 一次请求，1.19 秒 |
| 首片首字节 / 整片完成       | 1.27 / 1.89 秒               | 2.76 / 3.40 秒    | 1.32 / 1.70 秒    |
| 拖动目标片首字节 / 整片完成 | 1.28 / 2.95 秒               | 2.24 / 4.95 秒    | 1.24 / 3.54 秒    |

已经上线：单码率授权直接返回媒体列表，保留旧主列表；游客/正式身份以及播放/预览分支分别合并为一次权威查询；事务的固定初始化 SQL 合并一次往返；新播放在已有账号行锁内合并设备统计与进度读取，免费策略读取锁定的分集行；网关的 API 上游显式启用 HTTP/1.1、清除默认 `Connection: close`，允许复用连接。没有缓存媒体鉴权、密钥或付费权益，没有跳过退款、下架、账号禁用、会话撤销和两设备限制。实现细节见[媒体流水线](media-pipeline.md)和[数据库规范](database.md)。

上述样本确认少了一次串行列表请求，授权往返减少，但分片仍有明显波动，不能称为卡顿已解决，也不能把首次部署后的较慢样本排除后声称整体稳定提速。计算与数据库/Redis/视频原片及成片存储仍跨区，数据同区迁移和媒体传输线路是后续需要处理的主要方向。迁移须保留事实数据、加密主密钥、角色隔离和回滚路径，不能仅修改 endpoint、删除免费实例或开放源站。当前 App 无需因媒体列表 URL 变化重新打包；本工作区同步进行的原生播放器修改不包含在本次服务端提交中。

API 源码提交 `89d061c` 已由 Git 自动部署到新加坡，API 生产部署 `dpl_HgAmVLCCpDiPzvQAUzeHYn7zC98H`；四文件白名单网关部署 `dpl_afouCD1sM2MpTTfNDbbJEynzw6We` 也已切为新加坡 production。全部 76 项 API 行为测试、事务池设置/回滚测试、工作区类型检查、7 项构建隔离测试、API Vercel 产物启动检查、格式及基础设施检查通过；网关镜像已构建、逐层审计并启动检查。线上两个加密 HLS 分片解密及管理员退出后取片拒绝检查通过，仍未做本轮原生设备播放验收。没有升级免费套餐或变更数据区域。

## 2026-12-03 当前工作区发布与 Android 0.1.7 配套服务

当前工作区按服务端内容管理和 App 两层提交：`0aa76b2` 增加批量分集、顺序调整和明确的连载/完结状态；`fd09f35` 更新 App 登录、品牌素材、空状态与播放器，并将 Android 版本设为 `0.1.7` / `107`。两次提交通过本机 Clash HTTP 代理推送 `origin/main`；代理仅作用于本次命令，没有修改系统代理或关闭 TLS 验证。

推送前保存了生产 67 张表的一致性加密逻辑快照，并核验认证解密；它不能代替完整恢复演练。独立迁移入口在新加坡数据库应用并重复复核新增 `0021`、`0022`，再经 `pnpm infra:cloud-db` 复核 API、媒体和支付受限角色。没有修改历史迁移、扩大业务身份或迁移其他环境。

API、后台与创作者网站由 Git 自动构建，实际提交均为 `fd09f35`，部署 `READY` 且函数区域为 `sin1`；生产别名覆盖 `api.hulaquan.tv`、`admin.hulaquan.tv` 和 `hulaquan.tv`。媒体 Worker 因新增剧目 outbox 失效处理单独发布，使用 Hobby 白名单上下文及新加坡一个 2 GiB 实例；部署和实际实例均就绪，启动日志确认 `Media worker ready (concurrency 1).`。源代码逐文件摘要与已提交版本一致，其他应用源码没有进入 Worker 上传目录。支付维护与网关沿用本轮已核查的健康版本。

本轮工作区类型、格式、130 项行为测试、后台/创作者生产构建、Vercel 适配与 7 项镜像上下文测试通过；隔离基础设施检查和 PostgreSQL/Redis/S3 smoke 通过。媒体 Worker 镜像构建、逐层审计及启动检查通过，报告位于忽略目录 `.local/image-reports/2026-12-03T03-16-54-226Z/`。线上 28 项检查验证自有域名、管理员会话/Origin、创作者匿名拒绝、新增连载状态及分集查询；HLS 两个分片实际 AES 解密成功，退出会话后播放列表和分片分别拒绝，响应没有源站路径。

部署清单和验收报告保存在忽略目录 `.local/android-017-deployments.json`、`.local/android-017-production-inventory.json`、`.local/android-017-domain-acceptance.json`、`.local/android-017-hls-acceptance.json`；长期秘密及临时媒体凭证没有进入 Git。没有开通收费资源或付费打包加速，既有免费 Daemon 额度边界继续适用。APK 与原生验收以 [App 运行与验收](mobile.md) 为准。

## 2026-12-03 账号社区与封面优化发布

本轮将当前工作区分为服务端 `252a520` 与 App `9c84be2` 两个提交，通过本机 Clash HTTP 代理推送 `origin/main`。服务端增加本人消息列表/已读、评论点赞与回复、公开创作者主页、手机号双验证码换绑及 WebP 展示图；App 增加对应页面并修复 Android 更新下载进度。已有 0.1.8 构建仅覆盖先前的进度修复，因此本轮完整构建使用 `0.1.9` / `109`，避免相同版本号对应不同功能。

发布前对生产 67 张表和 22 项已应用迁移保存一致性加密逻辑快照并验证认证解密；该快照不能替代完整恢复演练。新加坡生产数据库应用并重复复核 `0023_asset_display_images.sql`、`0024_mobile_social.sql`，随后经根 `pnpm infra:cloud-db` 复核 API、媒体和支付三个受限角色。社区新表授权 API，媒体与支付角色没有新增社区访问权；原图和原有上传继续可用，历史图像批量回填按[媒体流水线](media-pipeline.md#发现页封面与轮播)另行运行。

API、后台和创作者网站均从 `9c84be2` 自动构建并就绪，函数区域为 `sin1`，生产自有域名已关联。网关和两个 Daemon 沿用已核验的正常版本；实际新加坡实例均健康。本次没有修改 Worker/支付处理入口，也没有扩大实例、启用付费队列或升级资源。

工作区类型、格式、136 项行为测试、API Vercel 构建及后台/创作者生产构建通过；本项目数据库迁移重复核验、隔离基础设施检查与 PostgreSQL/Redis/S3 smoke 通过。线上自有域名 28 项检查、两个加密 HLS 分片解密和退出后拒绝取片通过。使用仅供验收的两个临时账号验证公开创作者主页、关注、幂等点赞、本人消息隔离、已读时间不回退及无效换绑证明拒绝；临时账号和内容已清理，没有发送真实验证码或发起支付。

报告位于忽略目录 `.local/android-019-deployments.json`、`.local/android-019-production-inventory.json`、`.local/android-019-domain-acceptance.json`、`.local/android-019-hls-acceptance.json` 和 `.local/cloud/android-019-social-acceptance.json`。Android 构建、签名与真机边界以 [App 运行与验收](mobile.md) 为准。

## 2026-12-03 Android 更新下载链路

API 提交 `1340ed0` 已由 Git 自动构建为 `dpl_9xRy3Zeu7jz9QbwS7KtbtuCHb2Kb` 并就绪。网关使用独立白名单上下文 `.local/vercel/gateway-Iy41k8` 发布为 `dpl_C2NgiVo7ij3BxcdmDjTgJiNAaMfH`，新加坡 HTTP 容器已 Ready；没有上传移动端、其他应用或本地凭证。新增 APK 专用私有缓存和单 Range 续传，每次请求先重新检查分发状态；缓存身份仅在 API 与网关内部传递，外层 CDN 不缓存带凭证的下载。

本地网关/API/迁移镜像完成逐层审计与启动检查；真实 Nginx 集成覆盖首个 Range、换凭证后的缓存命中、字节一致、HEAD、非法/多 Range、过期及缓存后撤回；原视频鉴权/加密转码和支付维护检查通过。线上首个 1 MiB Range 已返回正确 `206` 与 `Content-Range`，此前同样请求返回约 26 MB 整包；完整 APK 摘要与原包一致，重复下载命中网关缓存。测量来自本机代理链路，不代表大陆终端带宽；缓存缩容丢失、首次回源及跨境链路波动仍存在。没有新增付费服务。详细线上验收报告 `.local/apk-cache-cloud-acceptance.json`，App 权限/锁屏修复构建另见[移动端验收](mobile.md)。

最新 App 提交 `414f931` 仅改变移动端，API/后台的相应自动构建被忽略，不影响生产。按自有域名实际绑定的部署复核，API、后台与网关均 Ready 并使用 `1340ed0`，创作者网站 Ready 并使用 `414f931`，四个域名响应均为 200；不能把最新列表中的 Canceled 项当作当前生产版本。报告 `.local/android-0111-domain-deployments.json`。Android 0.1.11 已完成十个分片上传、签名/清单核验及可选更新发布，完整网关下载摘要一致，111 不重复提示、109 得到 111，已缓存且凭证尚未到期的旧版下载返回 403；详见[App 发布记录](mobile.md#android-0111-邮箱账号与更新修复云构建2026-12-03)。

## 商业付费播放试点

新加坡单区、Pro 告警、设备租约、私有媒体源站与真机上线流程见 [付费播放试点](protected-playback.md)。

### 2026-12-04 兼容版本上线

Vercel 团队当前为 Pro。四份独立白名单上下文发布到生产，创作者网站和支付维护沿用现有部署。六个项目的生产部署与默认计算区域均为 `sin1`。媒体 Worker 和支付维护各有一个新加坡存活实例，分别为 2 GiB 和 1 GiB。网关以 Vercel 容器服务运行 Nginx，监听 `8080`，`media.hulaquan.tv` 已关联新部署。

| 服务   | 生产部署 ID                        | 上一生产部署 ID                    |
| ------ | ---------------------------------- | ---------------------------------- |
| API    | `dpl_5dETqkgnxfyN3QCE7cQCQ4z49Kkr` | `dpl_dfNKhsAKbem6GDE1bGmvpjoHBs1L` |
| 后台   | `dpl_Ba6PLz47yXCB35WCSwuS4TpucxXt` | `dpl_3XGeV8dr5RRKKEgkEENcdnwa2DB4` |
| 网关   | `dpl_7riGLax4GucGHTb4yE8bTjPcpPm6` | `dpl_C2NgiVo7ij3BxcdmDjTgJiNAaMfH` |
| Worker | `dpl_81XT9rfwrBfKuQC2rd2U7RqTNHGK` | `dpl_6qSF7a1L1jEtTZ1gw8QEBnHQQkg7` |

迁移前对新加坡生产库的 69 张表做了一致性加密逻辑快照，读回并通过认证解密。随后应用 `0025` 至 `0027`，重复核验全部 27 项迁移的摘要及三类受限角色。首次候选缺少已跟踪文件的改动，后续候选提前标记了直装 APK 强制更新，两次均回退 API。最终发布前逐文件核对构建输入，并用 `UPDATE_DIRECT_ANDROID_REQUIRE_LATEST` 控制启用时机。

线上验证了主要域名、后台登录、两个既有 HLS 分片的 AES 解密、注销后分片拒绝，以及新媒体路径匿名请求返回 403。Android 110 可选升级到 111，111 无更新，APK 单 Range 返回 206。匿名分类和首页均观察到 Vercel 缓存命中。独立的 `www.hulaquan.tv` DNS CNAME 在验收时指向含路径的目标，公开解析返回 NXDOMAIN。生产部署、上下文摘要及测试报告保存在 `.local/protected-playback-release/`。

付费租约试点和强制更新保持关闭。启用前需配置受限媒体回源身份及双端发行证明，完成发行真机验收与隔离环境容量复测。此次发布保留转码基准配置和既有资源规格。

### 创作者剧目管理部署

此功能上线先应用 `0028_creator_studio.sql`，再部署 API、网关和创作者站。在 API 与网关设置与创作者站相同的 `CREATOR_WEB_ORIGIN=https://hulaquan.tv`，并在创作者站设置 API 使用的 `UPLOAD_RELAY_PUBLIC_BASE_URL` 与 `MEDIA_PUBLIC_BASE_URL`。继续使用现有 3 MiB 对象分片和 Worker，通过网页验证封面上传、视频转码及运营验收入口。步骤见[创作者专题](creators.md)。

### Neon 原片直传试点

先部署 API 和两站的 CSP，并在两站设置与 API 一致的 Neon `S3_PUBLIC_ENDPOINT`。API 保留 `UPLOAD_RELAY_PUBLIC_BASE_URL` 和 `UPLOAD_RELAY_CHUNK_BYTES=3145728`。由生产 API 的认证维护入口 `/internal/maintenance/storage/cors` 从服务端配置读取 `ADMIN_ORIGIN=https://admin.hulaquan.tv` 和 `CREATOR_WEB_ORIGIN=https://hulaquan.tv`，写入并回读两站精确 CORS。原片和成片桶继续设为私有。该入口只调整上传分支的 CORS。

在两个实际浏览器来源验证 `OPTIONS`、签名 `PUT`、读取 ETag、完成上传和 Worker 转码，同时验证匿名列桶、匿名 GET、上传 URL 改用 GET、错误长度及创作者越权均被拒绝。API 设置 `DIRECT_VIDEO_UPLOAD=admin` 或 `creator` 可单站启用，`both` 为两站启用。直传遇到预检失败、连接中断或临时错误时，网页为当前分片重新签名，仍失败就将该文件切回原网关，保留已确认的分片和 ETag。清除开关后，同一分片协议继续走网关。关闭页面后需从分集行重新选择文件。

### 2026-12-07 运营后台整文件上传恢复

后台生产部署 `dpl_FnpKoSabs1rbAvJWWVeHUV97VaPg` 已就绪，修复范围和恢复预算见[媒体流水线](media-pipeline.md)。仅通过后台白名单上下文发布，沿用现有 API 的存储核验、幂等事务和 Worker。10 项后台行为测试、类型检查、仓库检查及 Vercel 生产构建通过；故障测试覆盖响应丢失但对象已存在、核验暂不可用、确实未完成后重签、完成接口 503、自动重试耗尽后的手动恢复，以及权限拒绝不重试。

经已登录 Chrome 从原第 25 集补传实际 `159253536` 字节、约 78 秒 H.264/AAC 原片。界面确认提交处理，随后 Worker 完成转码；该批第 25–30 集均显示处理完成、待验收，总集数保持 30。原先传输层断开的具体原因未捕获，本次实际补传没有人为注入网络故障；不能把行为测试当作公网故障注入验收。原片摘要、部署和验收记录保存在本机忽略目录 `.local/cloud/admin-upload-recovery-20261207.json`。

### 2026-12-08 运营实时处理队列

API `dpl_HfE4RErF4qWinACxYAK7BZpwvYQt`、后台 `dpl_B2AZBdvs4NVvXjnKNBkUWmEZTHjV` 均为生产 Ready，继续使用既有自有域名和新加坡配置。后台侧栏「处理队列」入口为 `https://admin.hulaquan.tv/processing`，上传页也嵌入同一看板。接口、阶段、真实 FIFO 排位和故障边界见[运营实时队列](media-pipeline.md#运营实时队列)。无需迁移、环境变量变更或 Worker 重启。

部署通过根 `pnpm infra:cloud` 和现有本机 Clash 代理完成。上下文分别为 `.local/vercel/api-ofzPBe`、`.local/vercel/admin-w4x3kq`，以 `8871cea` 为基线，只加入本轮队列接口、契约与页面；其他未提交的上传业务修改保留在工作区。未新建云资源或升级套餐。后续 Git 发布需包含队列新增文件，以免覆盖此本地独立发布。

类型、仓库检查、队列集成行为测试、10 项后台测试、API 打包和隔离后台生产构建通过。生产认证请求确认响应 `no-store`、队列可读，15:34 北京时间记录 1 个运行、26 个等待、0 个失败；随后已登录 Chrome 实际打开线上看板，显示 1 个运行、25 个等待、0 个失败、近 24 小时完成 82 个，包含分集链接、准确入队位置与尚待调度条目。快照时间从 15:35:18 自动更新至 15:35:39。此验收仅查询状态，没有重新转码、调整排队、发布分集或修改并发。部署及精简核验报告保存在忽略目录 `.local/queue-preview/`。

## 2026-12-10 视觉与封面功能同步发布

功能提交 `0c6c70d` 已使用 Clash 本地代理推送到 `main`，触发 API、运营工作台和创作者网站的 Git 自动部署，三个生产域名均已切换 Ready 产物。部署前完成生产 0044 加密备份、迁移及受限 API 字段权限核验。网页 App 由同一冻结提交经 HBuilderX 构建，使用现有 Web 项目发布，HTML 和 90 个资源摘要与构建一致，同源分类接口为 200。Android 工作台发布、完整下载与原生边界见[移动端发布记录](mobile.md#android-0122-与网页同步发布2026-12-10)。没有升级套餐、启用付费打包加速或改变服务区域。

## 2026-12-10 Android 布局、更新通知与 0.1.24 同步发布

提交 `b74ef37`、`364a603` 使用 Clash 代理推送至 `main`，触发原 API、运营工作台、创作者 Git 自动部署。`364a603` 对应部署分别为 `dpl_83JxNJBq8meAK2zyrqbSmR3haypg`、`dpl_3zFPTu7DecaFQQvPzNmPGRuZDAKL`、`dpl_WpGGYYhiByBh7TFGW32LetrxcT8G`，均 Ready 并完成别名分配。生产 0045/0046 在加密备份及 77 表读回核验后应用，可重复迁移检查通过，API 受限角色权限已刷新，Worker 与支付角色未扩大权限。

网页 App 按 `364a603` 冻结源码经 HBuilderX 构建并发布至原 Web 项目 `yingkedrama-app`，部署 `dpl_GibHFe7gcgGR5rdHg77JWZL4d8YF` Ready；HTML 与 91 个资源摘要匹配，同源分类和 API 首页为 200。云发布脚本新增 projectId/orgId 一致性检查，目标上下文不匹配会在网络部署前拒绝；不匹配用例已验证。

账号持有人授权后，仅采用免费支付宝云空间和免费云函数，保存签名 HTTPS 中转入口及共享服务端密钥。原 API 项目的生产 Secret 环境变量 `UPDATE_PUSH_ENDPOINT`、`UPDATE_PUSH_SECRET` 已配置，重部署 `dpl_5WPPoUqovF2KKsYWYTqVCNLc9F7U` Ready 并完成别名分配。405 / 401 / 正确签名空结构 400 探测通过，没有利用探测发送广播；正式 124 发布的首个通知获受理并在在线模拟器收到。厂商账号尚未申请，免费空间到期和默认测试域名边界见[更新通知](app-update-notifications.md)。

Android 最终为 `0.1.24` / `124`，`0.1.23` 候选因冷启动裁切未发布。安装包验签、工作台发布、完整下载摘要、模拟器与截图记录见[移动端发布记录](mobile.md#android-0124-与网页同步发布2026-12-10)。没有购买打包加速、升级套餐或改变业务服务区域。

## 更新通知直连个推（2026-12-10）

更新通知服务端改为原 Vercel Hono API 直接调用个推 REST V2，不经过 UniCloud。配置仅位于原 API 项目的 Production / Sensitive 环境变量：`GETUI_APP_ID`、`GETUI_APP_KEY`、`GETUI_MASTER_SECRET`；使用与既有 0.1.24 SDK 相同的个推应用身份。旧 `UPDATE_PUSH_ENDPOINT`、`UPDATE_PUSH_SECRET` 在新代码中不读取，已经从生产配置移除。没有给后台前端、网页、Worker 或支付服务增加密钥，也没有更换业务数据库或新建推送项目。部署和真实送达验收见[更新通知](app-update-notifications.md)。

直连提交 `98cf8ef` 已触发 Git 自动部署，原 API `dpl_oMqf24U9P7PmQ88L8zMR2evM6bWm`、后台 `dpl_2psBtMt7Bpenbm3A5Uw6ma3F5viu` 和创作者服务均 Ready 并绑定生产域名。线上配置接口与工作台直连提示已核验；未重发历史版本通知，定向设备测试与生产配置核验分别记录。后续修正个推实际 HTTP 401 / code 10001 的 token 失效响应。

## 2026-12-13 双比例封面发布

提交 `343751a` 经本机 Clash 代理推送到 `main`。Git 自动部署的 API、运营后台、创作者网站均为 Ready，生产域名分别为 `api.hulaquan.tv`、`admin.hulaquan.tv` 和 `hulaquan.tv`，已核对三者的生产提交。复用生产迁移 0044，无新增迁移。

`pnpm mobile:web` 使用 HBuilderX 5.34 构建同一份移动源码，独立发布至 `yingkedrama-app`。`app.hulaquan.tv` 指向 Ready 部署 `dpl_7p3q6dqgNPfNiUGYXxpKHYS4hxkq`，根路径 HTML 和 263 个产物文件的摘要均匹配，同源首页与分类接口返回 200。移动视口与 Android 下载验收见[0.1.25 发布记录](mobile.md#android-0125-与网页同步发布2026-12-13)。
