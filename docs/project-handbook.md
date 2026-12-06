# 项目开发、部署与支付运维手册

整理日期：2026-12-07，北京时间。适用于当前仓库的开发交接、服务发布、内容运营和支付排障。

本文汇总现有代码、配置与部署验收记录，不替代 [AGENT.md](../AGENT.md) 的开发规范。发生冲突时先核对当前代码、实际生产配置与最近验收记录；专题文档中的早期“免费阶段”“支付关闭”“美国区域”等段落属于历史记录，不能直接作为当前状态。

本文不包含密码、私钥、Token、数据库连接串或完整媒体凭证。本次编写未执行部署、迁移、真实扣款或退款，也未重新巡检全部生产实例。

## 1. 当前项目与验收状态

项目是一套短剧内容与交易平台，包含 Android/iOS App、用户网页版、运营后台、创作者平台、业务 API、媒体处理、播放分发和支付维护。

| 项目                | 当前依据与边界                                                                                                   |
| ------------------- | ---------------------------------------------------------------------------------------------------------------- |
| 开发架构            | pnpm monorepo，Node.js 24，TypeScript；核心业务由 Hono 承担                                                      |
| 云端计算            | 已有部署记录统一使用新加坡 `sin1`；Vercel 的接入节点不等于计算实例区域                                           |
| 大陆入口            | 六个业务域名已接入香港野草云 Nginx，Cloudflare 对这些域名只提供 DNS                                              |
| 数据服务            | 已有新加坡 PostgreSQL、Redis 与私有存储迁移记录；本次未重新核验所有资源的实时状态                                |
| 视频链路            | 已有真实原片上传、Worker 转码、AES-128 HLS 播放及撤销后拒绝取片的记录                                            |
| 最近上传验收        | 2026-12-07，后台约 159 MB 原片补传成功并完成转码，相关六集均进入待验收                                           |
| 当前可选外部支付    | 2026-12-07 01:52，公开方式接口返回 `enabled: true`、`methods: ["zpay_alipay"]`                                   |
| 支付可靠性          | 代码包含通知 inbox、查单、幂等记账、权益、全额退款、维护和部分渠道日账单对账；不能据此宣布真实商户全链路已经验收 |
| Apple / Google 商店 | 已有内购、服务端核验与恢复代码；现有记录尚无开发者账号及真实商店沙箱、真机验收                                   |
| Android 发布        | 已有 DCloud 完整 APK 云构建、签名核验和后台版本发布记录；最新批准版本须另查“应用版本”                            |
| 费用                | 最近部署记录使用 Vercel Pro；历史“免费接入”不代表当前所有服务、存储或流量免费                                    |

支付方式接口只说明当前配置派生出的可选方式，不证明真实收款、退款、商户结算或客户端回跳已经完成验收。

## 2. 代码结构和职责

| 目录 / 组件          | 技术及职责                                                                        | 不应承担的工作                             |
| -------------------- | --------------------------------------------------------------------------------- | ------------------------------------------ |
| `apps/mobile`        | uni-app x；发现、播放、账号、购买、社区和 App 更新；`web/` 是网页版桥接与构建入口 | 决定价格、确认付款、持有存储或支付长期密钥 |
| `apps/admin`         | Next.js 运营后台、同源 BFF、内容与交易操作界面                                    | 绕过 API 授权、直接操作账本                |
| `apps/creator`       | 独立 Next.js 创作者工作台；本人剧目、上传、报表、报价申请                         | 管理其他创作者作品或直接批准自己的报价     |
| `apps/api`           | Node.js 24 + Hono；身份、权限、上传签名、播放授权、订单与财务事务                 | 在请求中执行视频转码或启动常驻维护循环     |
| `apps/media-worker`  | BullMQ + FFmpeg/FFprobe；读取受信任任务、处理原片、写入加密成片                   | 发布内容、决定购买权益、读取支付凭证       |
| 支付维护进程         | 复用 API 代码，独立进程 / 部署；处理通知、查单、退款、商店恢复及对账              | 执行转码或持有媒体存储密钥                 |
| `packages/contracts` | 输入输出契约、枚举及前后端共享协议                                                | 引入数据库或服务端秘密到客户端             |
| `packages/database`  | SQL 迁移、连接与事务                                                              | 在每个业务实例启动时自动修改生产 schema    |
| `packages/runtime`   | 服务端环境、存储、缓存、密钥及运行适配                                            | 被客户端间接打包                           |
| `infra/`、`scripts/` | 隔离基础设施、镜像、Vercel 上下文与发布工具                                       | 将整个工作区连同本地秘密上传构建           |

业务代码按 `routes → services → repositories` 分层。路由校验输入，service 决定业务规则和事务边界，repository 执行参数化查询。更详细要求见[开发规范](development.md)与[系统架构](architecture.md)。

### 2.1 数据责任

- PostgreSQL 保存订单、支付事实、权益、媒体版本和持久任务，是事实来源。
- Redis 保存会话、限流、公共缓存和 BullMQ 调度信息，不能作为永久账本。
- 私有 Blob 接收当前新视频原片；存量 S3 / 独立分片 / Blob multipart 会话仍按各自协议处理。
- 私有 S3 保存加密视频成片及部分素材、安装包；对象存储是否存在文件不能直接决定内容是否发布。
- 网关的 `/tmp` 分片与 APK 缓存可以丢失，不承担授权或持久数据责任。

## 3. 网站入口和实际请求路径

| 地址                          | 用途 / Vercel 项目                                           |
| ----------------------------- | ------------------------------------------------------------ |
| `https://app.hulaquan.tv`     | 用户网页版，`yingkedrama-app`                                |
| `https://admin.hulaquan.tv`   | 运营后台，`yingkedrama-admin`                                |
| `https://api.hulaquan.tv`     | 业务 API 与支付回调，`yingkedrama-api`                       |
| `https://media.hulaquan.tv`   | 加密视频、素材及 APK 网关，`yingkedrama-gateway`             |
| `https://hulaquan.tv`         | 创作者平台，`yingkedrama-creator`                            |
| `https://creator.hulaquan.tv` | 创作者入口别名，跳转到主站                                   |
| `https://www.hulaquan.tv`     | 独立 Cloudflare Pages 导航站，不在这六个业务域名的代理范围内 |

常用后台页面为 `/dramas`、`/payment-settings`、`/commerce-products`、`/commerce-orders`、`/commerce-finance`、`/app-releases`；菜单展示不代替服务端权限校验。

普通业务公网路径是：客户端 → 香港 Nginx → 对应 Vercel 服务 → PostgreSQL / Redis。

媒体路径是：播放器 → 香港 Nginx → Vercel 媒体网关 → 权限校验及私有缓存 / 存储。新原片 Blob 直传则由浏览器按短期凭证直接请求存储入口，不经过香港代理传输整片正文。

后台和创作者的内部 API 请求使用 API 的稳定 Vercel origin，例如 `https://yingkedrama-api.vercel.app`，避免新加坡内部请求再绕香港。网页版当前使用同源 `/api/v1` rewrite，不能将其误认为与原生 App 完全相同的业务网络路径。

### 3.1 两个 Nginx 的区别

| 组件            | 责任                                                                     |
| --------------- | ------------------------------------------------------------------------ |
| 香港入口代理    | 终止公网 HTTPS、覆盖身份转发头、基础限流、固定域名回源；不做共享响应缓存 |
| Vercel 媒体网关 | 媒体授权、精确 CORS、私有成片回源、分片与 APK 缓存、Range                |

香港主机不存应用源码、数据库、支付或 S3 长期凭证，只持 TLS 私钥与网关身份。当前是单入口主机，没有自动备用切换。具体配置、证书定时器和回滚见[香港入口代理](edge-proxy.md)。

## 4. 核心业务流程

### 4.1 账号与创作者

游客可浏览和观看免费内容；购买要求可恢复的正式账号。验证码、密码校验、会话刷新和撤销由服务端处理。网页创作者会话限定在创作者业务，不能直接当作普通 App bearer 使用。创作者上传前必须具备有效身份和剧目归属，运营负责验收发布。

验证码渠道在后台统一配置，不能把后台表单保存成功当作实际邮件投递成功；需验收注册、找回、限流和失效。详见[账号与登录](user-auth.md)和[创作者平台](creators.md)。

### 4.2 上传、处理、发布

1. 运营创建剧目、绑定创作者并创建分集。
2. API 决定上传会话、对象位置、大小、MIME 和短期凭证。
3. 浏览器传原片；当前新 Blob 原片采用整文件 PUT，其他会话保持既有协议。
4. 完成接口核对存储实际大小与 ETag，创建持久媒体资源及转码任务。
5. Worker 重新读取任务，下载原片、核验字节、转码、封装加密 HLS、写入新媒体版本。
6. 运营预览、核对画面声音和集号，验收后发布；“处理完成”本身不会公开内容。

网络中断后，后台整文件恢复最多追加两轮：先让服务端检查存储是否已经收完整，明确未完成才重新签名并重传。沿用创建与完成幂等键；预算耗尽后可在同一弹窗手动重试。关闭弹窗后从原分集行补传，不要重复添加分集。94% 表示等待存储确认。详见[媒体流水线](media-pipeline.md)。

### 4.3 播放与防护

API 检查账号、登录会话、内容发布状态、媒体版本和权益，再发放 HLS 租约。普通路径初始 180 秒，每 60 秒续租，绝对上限 2 小时；同账号最多两份按登录会话 / 游客身份计数的播放设备租约。它不能等同于可靠识别两台物理硬件。

HLS 成片使用每版本随机 AES-128 密钥；服务端主密钥封装这些内容密钥。普通列表、密钥、分片都重新授权，分片缓存命中也不能绕过权限撤销。源站、桶名、对象路径与 S3 签名不返回播放器。

网页支持 MSE 时优先使用 HLS.js，前向缓冲目标 45 秒；不支持时回退原生 HLS。缓冲增加不能补足持续低于码率的线路吞吐。本机有代理的播放结果不能代替大陆直连测试，详见[播放性能排查](video-playback-performance.md)。

另有设备证明 / 本地租约付费播放试点，见[付费播放试点](protected-playback.md)。当前是否启用必须核对 `MEDIA_DEVICE_POLICY` 等实际配置，不能把试点路径描述为全量默认。基础 HLS 加密不是 DRM，无法阻止所有授权用户提取、录屏或翻拍。

## 5. 本地开发与验证

工具链以 `package.json` 和 lockfile 为准：Node.js 24、pnpm 10.28.0；原生构建使用已有 HBuilderX，独立控制器的 TypeScript 检查不等于 UTS / 原生编译。

首次准备：

```bash
pnpm install --frozen-lockfile
pnpm infra:init
pnpm infra:check
pnpm infra:up
pnpm infra:env
pnpm db:migrate
pnpm infra:smoke
```

`infra:init` 不覆盖现有配置；`.env.local` 由项目工具生成且不提交。开发基础设施端口绑定 loopback，并按 checkout 路径隔离。端口变化后重新运行 `pnpm infra:env`。禁止全局 Docker prune、删除其他项目卷或杀死占用端口的进程。

| 命令                                        | 用途                                             |
| ------------------------------------------- | ------------------------------------------------ |
| `pnpm dev:api`                              | 本地 API                                         |
| `pnpm dev:admin`                            | 本地运营后台                                     |
| `pnpm dev:creator`                          | 本地创作者平台                                   |
| `pnpm dev:worker`                           | 本地转码消费与恢复                               |
| `pnpm dev:payments`                         | 本地持续支付维护，使用开发配置，不可误连生产商户 |
| `pnpm mobile:web`                           | HBuilderX 编译网页版，并生成白名单静态部署目录   |
| `pnpm typecheck`、`pnpm test`、`pnpm check` | 类型、行为、格式、仓库及移动页面静态检查         |
| `pnpm --filter @shortvideo/admin build`     | 运营后台生产构建                                 |
| `pnpm build:creator`                        | 创作者生产构建                                   |
| `pnpm test:images`、`pnpm test:vercel`      | 构建上下文与 Vercel API 产物检查                 |

API / Worker 集成测试需要本项目 PostgreSQL、Redis、存储和 FFmpeg。缺少条件应明确记录，不能跳过后写成全部通过。当前根 `pnpm build` 主要构建运营后台，不是全项目、APK 或所有镜像的一键发布。

## 6. 部署单元与服务隔离

### 6.1 七个云项目

| 服务         | 项目名                     | 运行方式 / 区域                                 |
| ------------ | -------------------------- | ----------------------------------------------- |
| API          | `yingkedrama-api`          | Hono Functions，`apps/api`，`sin1`              |
| admin        | `yingkedrama-admin`        | Next.js Functions，`apps/admin`，`sin1`         |
| creator      | `yingkedrama-creator`      | Next.js Functions，`apps/creator`，`sin1`       |
| web          | `yingkedrama-app`          | HBuilderX 导出的静态用户网页版                  |
| gateway      | `yingkedrama-gateway`      | HTTP Container Service；Nginx 监听 8080，`sin1` |
| media-worker | `yingkedrama-media-worker` | 常驻 Daemon；BullMQ + FFmpeg，`sin1`            |
| payments     | `yingkedrama-payments`     | 常驻 Daemon；财务维护与恢复，`sin1`             |

数据库迁移是按需执行的独立身份 / target，不是第八个常驻业务服务。API 另有认证的上传清理 Cron；它不代替转码或支付维护。

支付维护必须独立持续运行，不能寄希望于 API 请求结束后继续执行。转码 Worker、支付维护和 HTTP 网关也不能互相替代：前两者处理后台任务，网关接收入站请求。

表中的服务角色、项目名与区域有配置和部署记录依据，本次未重新证明每个实例此刻都存活。验收时同时检查生产别名、Ready 状态、区域、Daemon 实例、启动日志和真实任务，不能只看项目存在。

### 6.2 权限与秘密分配

| 组件            | 应配置的能力                                                            | 应隔离的秘密                         |
| --------------- | ----------------------------------------------------------------------- | ------------------------------------ |
| API             | 受限数据库 DML、Redis、身份、上传 / 成片读取、媒体密钥、渠道核验        | 不用数据库 owner 或存储 root         |
| media-worker    | 媒体 / 任务表、Redis、原片读取、成片写入、媒体主密钥；Blob 原片读取凭证 | 无管理员密码、会话或支付主密钥       |
| payments        | 财务及必要身份清理权限、支付配置主密钥、渠道历史凭证                    | 无媒体主密钥、S3 或 Redis 的运行要求 |
| admin / creator | 私有 API origin、网关身份、精确媒体 / 上传 origin                       | 无数据库、支付和存储长期密钥         |
| gateway         | 固定 API 上游、网关身份、媒体规则；设备试点另需专用受限读取身份         | 无管理员密码、数据库和支付凭证       |
| 香港入口        | 六域名 TLS 证书、网关身份、固定回源                                     | 无业务源码及数据库、存储、支付秘密   |
| migration       | 受控 schema owner，临时执行迁移和授权                                   | 不作为业务运行账号                   |

私有 Blob 的 `BLOB_READ_WRITE_TOKEN` 是桶级服务端凭证，不能将“Worker 只执行读取”描述成该 Token 本身只有读取权限。当前可用 OIDC / 桶专用秘密的能力与边界见[媒体流水线](media-pipeline.md)。

### 6.3 关键配置

完整清单以 [.env.example](../.env.example) 和运行时校验为准，下表用于检查归属。

| 配置组       | 关键项及要求                                                                                          |
| ------------ | ----------------------------------------------------------------------------------------------------- |
| 数据库       | `DATABASE_URL` / `_FILE`、`DB_POOL_MODE`、`DB_POOL_MAX`；Neon API 使用事务池，Worker 使用对应受限连接 |
| 连接预算     | `SERVICE_MAX_INSTANCES`、`DB_CONNECTION_ALLOCATION`；各角色总额加运维余量不得超过实际数据库容量       |
| Redis / 队列 | `REDIS_URL`、`CACHE_NAMESPACE`、`BULLMQ_PREFIX`；队列使用 `noeviction`，环境之间不共用命名空间        |
| 站点身份     | `ADMIN_ORIGIN`、`CREATOR_WEB_ORIGIN`、`GATEWAY_AUTH_SECRET`，API、网页、网关与香港入口相互匹配        |
| 内部回源     | admin 的 `API_INTERNAL_URL`、creator 的 `CREATOR_API_INTERNAL_URL` 指向稳定 API origin                |
| 媒体         | `MEDIA_PUBLIC_BASE_URL`、`MEDIA_KEYRING_FILE` / `MEDIA_KEYRING_JSON`、受限 S3 身份                    |
| 原片         | `UPLOAD_BLOB_STORE_ID`、相应 Blob 凭证；存量协议还需要既有 S3 / 上传网关配置                          |
| 支付主密钥   | `PAYMENT_CONFIG_ENCRYPTION_KEY` / `_FILE`；API 与 payments 必须使用同一份，独立备份                   |
| 支付通知     | `PAYMENT_PUBLIC_BASE_URL` 及后台保存的版本化回调 origin；始终使用 HTTPS                               |
| 维护         | 独立 `CRON_SECRET`；公网香港入口封锁 `/internal`，不能用公开域名路径直接调用维护                      |
| Vercel       | 按角色设置 `SERVICE_ROLE`、`RUNTIME_SECRETS_FROM_ENV=vercel`；网关另设平台模式和固定上游              |

不能将示例值、开发密码或不存在的 `/run/secrets` 路径直接填入生产。正式客户端变量不得含服务端秘密。Preview 必须隔离生产数据库、队列前缀与支付商户。

## 7. 发布、构建与回滚操作

### 7.1 通用发布顺序

1. 明确本次变更影响哪些服务，检查工作区和并行改动，冻结可追溯源码。
2. 记录当前生产部署和回滚目标；涉及 schema、数据或密钥时先备份并验证可读。
3. 先应用向后兼容的新增迁移，再刷新受限角色权限。仓库目前有 32 个迁移文件，最新为 `0032_blob_single_put.sql`；文件存在不代表目标库已应用。
4. 需要新上传协议时先部署能读取该协议的 Worker，再让 API 签发新会话。
5. 发布 API 和依赖它的网关 / 网页；更新支付能力前先确保维护进程和历史核验凭证就绪。
6. 核对生产别名、区域、实例和日志，再执行有界真实业务验收。
7. 记录源码、上下文、部署 ID、迁移、验收结果与回滚边界。

Git 自动部署只覆盖已关联项目和相应文件变更。推送仓库不能代替 Worker、payments、gateway 和 HBuilderX 静态网页的独立发布。已有 Git 路径与白名单 CLI 路径并存，发布前必须确认目标项目、输入源码与触发方式。

### 7.2 Vercel 白名单发布

以下生成命令只准备目录，不自动部署：

```bash
pnpm infra:vercel --service api --region sin1
pnpm infra:vercel --service admin --region sin1
pnpm infra:vercel --service creator --region sin1
pnpm infra:vercel --service gateway --region sin1
pnpm infra:vercel --service payments --region sin1
```

媒体 Worker 要先选择资源配置：默认 `standard` 生成 4 GiB；`--profile hobby` 生成 2 GiB 并限制 FFmpeg 为 1 线程。payments 生成 1 GiB。生成值不等于当前已部署规格，`hobby` 名称也不代表当前账号运行免费；部署前比较实际实例和费用预算。

```bash
pnpm infra:vercel --service media-worker --region sin1 --profile hobby
```

使用命令输出的真实目录替换下例中的 `admin-REPLACE`，关联正确项目后才发布：

```bash
pnpm infra:cloud --service admin --context .local/vercel/admin-REPLACE link --yes --project yingkedrama-admin
pnpm infra:cloud --service admin --context .local/vercel/admin-REPLACE deploy --prod --yes
```

其他服务对应替换 `--service`、目录和项目名；web 上下文由 `pnpm mobile:web` 生成。`infra:cloud` 固定团队和允许的工作目录，不能通过传额外 `--cwd`、`--scope` 绕开隔离。不在仓库根直接运行泛化上传整个 monorepo 的部署命令。

本机必须使用 Clash 时，仅对该命令设置代理，例如已有 HTTP 代理确实位于 `127.0.0.1:7897` 时：

```bash
HTTPS_PROXY=http://127.0.0.1:7897 HTTP_PROXY=http://127.0.0.1:7897 NODE_USE_ENV_PROXY=1 pnpm infra:cloud --service admin --context .local/vercel/admin-REPLACE deploy --prod --yes
```

代理地址不是通用默认值。不要关闭 TLS 验证，也不要用经过代理的结果代表大陆直连性能。CLI 身份与项目关联文件独立保管，不写进仓库。

### 7.3 一键镜像

```bash
pnpm infra:security
pnpm image:build --service api
pnpm image:build --service admin
pnpm image:build --service media-worker
pnpm image:build --service gateway
pnpm image:build --service all
```

此入口覆盖上列四种服务，`all` 同时包含 API 的 migration target；不是 creator、web 或 APK 的全量构建命令。支付维护复用 API 运行镜像，以 `node payments.mjs` 启动。构建默认完成白名单上下文生成、逐层内容审计、依赖清单和本地无源码挂载启动检查，不推送或部署生产。

构建上下文本身就排除无关应用、环境文件、密钥、测试、源码映射和越界符号链接；最终镜像只带必要运行产物及生产依赖。运行 JavaScript 仍可被镜像持有者读取。检查报告位于 `.local/image-reports/`；没有 RepoDigest 时记录真实 image ID，不虚构仓库摘要。详见[安全部署与镜像](security-deployment.md)。

### 7.4 回滚

- 应用回退到已验收部署，并检查其能否读取当前 schema、上传协议和支付配置版本。
- 已应用的迁移不通过修改历史 SQL 或删除生产数据回退；使用兼容代码或新增修正迁移。
- 香港入口故障可按私有切换记录将六域名恢复至原 Vercel CNAME，保留 HTTPS 与业务鉴权。
- 媒体回滚不能恢复公开桶、明文 MP4 或将授权缓存变成公共缓存。
- 支付回滚不得丢失已收通知、改写交易事实、换商户认领旧订单或撤销尚需历史核验的凭证。

## 8. 支付业务规则与渠道区别

### 8.1 业务规则

当前销售单集和整剧的永久购买，不按播放次数消耗。整剧覆盖同一剧目的后续发布集，续作是另一个剧目。已购单集升级整剧不自动抵扣，需在购买界面明确展示。

金额使用最小货币单位整数及币种；价格变更新增版本，订单保存价格、范围、标题、商户、环境与配置快照。历史订单不能被新价格或新商户覆盖。商品停售不删除已购权益；内容下架仍阻止新播放授权。

当前后台价格支持 CNY、USD、EUR、GBP、HKD、JPY；微信、支付宝和 ZPAY 当前只按人民币处理，Stripe 还受其账户与币种能力约束。例如 CNY 的 `amountMinor=100` 表示 1 元，JPY 的 `amountMinor=100` 表示 100 日元。不得把界面小数、前端折算或收银台展示价直接当作可采信账本金额。

启用单集售卖与该集付费规则在同一事务生效；未就绪支付渠道不能把原免费内容直接切成可售付费。恢复免费应先停用该集售卖，再改观看规则。整剧商品不会自动把所有分集改成付费，可保留免费试看。

### 8.2 渠道矩阵

| 入口                   | 实现方式                                              | 当前验收边界                                                    |
| ---------------------- | ----------------------------------------------------- | --------------------------------------------------------------- |
| 微信直连               | API v3 APP 下单、平台验签、查单与全额退款             | 代码及本地测试存在；真实商户、APP 绑定和真机需另验收            |
| 支付宝直连             | APP 支付、RSA2 验签、查单与全额退款                   | 商户、正式环境及 SDK 联调需另验收                               |
| Stripe                 | Checkout、Webhook、查单、退款                         | 代码存在；真实商户 / 沙箱与实际钱包展示需另验收                 |
| Apple Pay / Google Pay | Stripe 收银台按设备、地区、商户资格展示的钱包         | 不等于 App Store / Google Play 内购                             |
| ZPAY 微信 / 支付宝     | 系统浏览器收银台、GET 通知、查单与全额退款            | 当前公开接口只提供 ZPAY 支付宝；真实支付 / 退款闭环仍需专门记录 |
| App Store              | StoreKit 2 非消耗型商品，服务端验证、通知和恢复       | 现有记录无开发者账号、商店沙箱及真机验收                        |
| Google Play            | Billing 单次购买，服务端验证、acknowledge、通知和恢复 | 同上；永久商品不 consume                                        |

同一个 API 同时支持配置完整的多个渠道，不按单一地区 / 发行策略排他选择，也不靠支付总开关控制。旧 `PAYMENTS_ENABLED`、`PAYMENT_DISTRIBUTION` 等值不再决定可用性。

ZPAY 的支付宝 / 微信子方式仍按商户实际开通情况选择；商品和 SKU 也有独立售卖状态。这些不是全局支付开关。正式商店发行的支付资格和政策需在提交前核对，本文不提供地区例外或政策合规保证。

## 9. 支付配置与开通步骤

### 9.1 主密钥和后台权限

先为 API 与 payments 注入同一份 `PAYMENT_CONFIG_ENCRYPTION_KEY` 或 `_FILE`，持久、独立备份。数据库保存的是加密渠道秘密，丢失该主密钥后不能仅靠数据库恢复。不要把生成新随机密钥当作修复解密失败的方法。

仅系统管理员可读写渠道凭证。普通运营即使有商品、查单或退款权限，也不能修改商户秘密。后台保存秘密后不回显；同一身份下留空可以保留原值，切商户 / 应用 / 环境后不能继承旧秘密。`rowVersion` 冲突返回 409，应刷新并重新输入未保存秘密。

直连渠道未在后台保存时可使用部署凭证；保存后以后台版本为准。保存不完整草稿不会提供付款，不完整的新版本也不会偷偷退回旧商户。字段完整后会自动提供真实购买入口，因此应先确保维护进程、回调与验收安排就绪，再保存完整正式配置。

### 9.2 各渠道配置清单

| 渠道        | 核心配置                                                                     | 配置后的检查                                                       |
| ----------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| ZPAY        | PID、商户密钥、HTTPS 回调 origin、已开通子方式、可选渠道 ID                  | 固定官方收银台；GET 参数原样保留；商户、方式与人民币金额一致       |
| 微信        | 商户号、APP ID、商户私钥、证书序列号、平台公钥 / ID、API v3 密钥、HTTPS 通知 | APP 与商户绑定、包签名、平台验签、公钥轮换和真机支付               |
| 支付宝      | APP ID、seller ID、PKCS8 私钥、支付宝公钥、环境、HTTPS 通知                  | 正式 / 测试环境匹配、RSA2 验签及原生 SDK                           |
| Stripe      | 账户 ID、secret key、webhook signing secret、HTTPS 通知                      | 先保存草稿取得配置 ID，再登记版本化 Endpoint 并保存 signing secret |
| App Store   | 应用身份、API P8、issuer / key ID、生产应用数字 ID、商品映射                 | 商店应用、环境、账户绑定、JWS 与恢复购买                           |
| Google Play | 包名、Publisher 凭证、Pub/Sub 推送身份及 audience、商品映射                  | Publisher / Orders 核验、OIDC、账户绑定、acknowledge               |

商店 Product ID 与本站商品映射由服务端决定，不能相信客户端提交的金额、币种、账号或成功状态。正式凭证不放客户端、镜像、Git 或环境示例。详见[支付渠道管理](payment-settings.md)、[ZPAY](zpay.md)与[商店内购](store-purchases.md)。

### 9.3 回调与回跳

| 路径                                            | 方式与用途                                       |
| ----------------------------------------------- | ------------------------------------------------ |
| `/payments/hooks/wechat`                        | POST，微信通知                                   |
| `/payments/hooks/alipay`                        | POST，支付宝通知                                 |
| `/payments/hooks/stripe?config=<UUID>`          | POST，Stripe 版本化通知；使用后台显示的准确地址  |
| `/payments/hooks/zpay`                          | GET，ZPAY 异步通知，不能丢查询参数或重复参数校验 |
| `/payments/store/app_store/<configurationId>`   | POST，Apple Server Notifications V2              |
| `/payments/store/google_play/<configurationId>` | POST，Google Pub/Sub push                        |
| `/payments/return`                              | 用户同步回跳，不能据此将订单改为已支付           |

配置回调的 origin 必须真实将这些路径送到 Hono。平台登录保护、香港入口规则、方法限制与限流不能阻断渠道通知。必须保留验签所需的原始正文 / 参数；日志不记录完整通知查询串、签名或支付凭据。普通用户限流预算与通知预算分开，但仍要验收共享连接预算下的表现。

## 10. 付款、记账与权益闭环

### 10.1 正常流程

1. 正式账号选本站商品；API 核对发布、售卖、价格和已有权益。
2. 使用 `Idempotency-Key` 创建订单，保存购买范围、价格及渠道身份快照；重复点击不重复记账。
3. API 生成受信任收银台地址或原生支付参数。客户端只负责拉起和展示结果。
4. 渠道通知经过签名、商户和环境核验，最小事件持久化到 PostgreSQL inbox。
5. inbox 提交成功后才向渠道确认接收；数据库失败应返回可重试错误。
6. payments 领取任务并主动查单，核对订单号、渠道交易号、金额和币种。
7. 同一短事务写入支付事实、订单状态、来源权益、事件 / inbox 成功状态及审计。
8. 客户端刷新本人订单和权益；播放接口继续执行权威授权。

客户端“支付成功”、同步回跳、截图或签名 URL 都不能代替查单事实。通知返回成功只表示已可靠接收，不表示整个入账事务已经完成。订单待确认时应查单和排查恢复队列，不能手工改数据库状态。

### 10.2 核心表和状态

| 表                                                                | 作用                                   |
| ----------------------------------------------------------------- | -------------------------------------- |
| `commerce_products`、`product_prices`                             | 商品、售卖与不可覆盖的价格版本         |
| `purchase_orders`                                                 | 本人订单、快照、幂等键、到期和补偿进度 |
| `payment_transactions`                                            | 渠道核验后的支付事实及唯一交易号       |
| `entitlement_grants`                                              | 按来源交易授予的单集 / 整剧权益        |
| `payment_inbox`、`payment_events`                                 | 可靠通知接收与已核验事件去重           |
| `refunds`、`zpay_refund_attempts`                                 | 全额退款及防止未知结果重复发送         |
| `payment_config_versions`、`payment_channel_settings`             | 直连渠道历史版本及当前配置指针         |
| `zpay_accounts`、`zpay_settings`                                  | ZPAY 历史商户与当前配置                |
| `store_purchases`、`store_revocations`、`store_inbox`             | 商店来源、撤销事实与通知恢复           |
| `reconciliation_runs`、`reconciliation_issues`、`security_alerts` | 对账任务、差异与持久告警               |

订单状态为 `pending / paid / expired / cancelled / refunded`。外部通知 inbox 状态为 `pending / processing / succeeded / attention`。订单过期或本地取消不等于渠道未收款，迟到的真实收款仍须入账。退款事实优先于旧的“已购买”结果，不能用旧回调重新授予已撤销权益。

数据库唯一键、不可变快照及延迟一致性约束共同保护账本。渠道网络调用在事务外执行，不能持数据库锁等待支付接口。详见[购买专题](commerce.md)和[数据库规范](database.md)。

### 10.3 持续维护与恢复预算

进程入口为 [payment-worker.ts](../apps/api/scripts/payment-worker.ts)，本地命令 `pnpm dev:payments`，生产是独立 `yingkedrama-payments`。它启动时先执行实际维护路径，随后运行独立的支付和账单循环，每约 30 秒一轮。

| 工作                | 当前代码预算                                                         |
| ------------------- | -------------------------------------------------------------------- |
| 外部通知 inbox      | 每轮最多 10 个，工作前逐个领取；120 秒租约，随机领取令牌，最多 20 次 |
| 普通订单            | 每轮最多 3 个，追查最近 7 天未确认订单，最多 100 次                  |
| 普通退款            | 每轮最多 3 个，最多 100 次；仍受渠道退款能力与未知结果规则约束       |
| 商店通知 / 历史来源 | 各有界领取；租约和有限重试，具体见商店专题                           |
| 日账单任务          | 每次有界处理；120 秒租约、30 秒续租，最多 10 次                      |

最终提交再次核验领取令牌及有效租约，防止旧进程在崩溃恢复后提交过时结果。Redis 丢失不应抹掉支付恢复记录；PostgreSQL、主密钥或渠道不可用时，不伪造付款成功。

`attention`、超过恢复窗口或达到重试上限需要人工跟进。重启进程不会自动解决错误商户、主密钥丢失、金额不符或权限不足。告警表和后台查看已实现，实际外部告警投递仍需接入和验收。

## 11. 退款、对账和商户轮换

### 11.1 全额退款

有 `refunds:write` 权限的人员从本人授权范围内的订单发起全额退款。系统先持久化退款请求，再在事务外调用渠道；渠道明确成功后，同一财务事务记录退款并撤销对应来源权益。

已购单集与整剧可能重叠，退一笔只能撤销该笔来源，不能删除其他有效权益。当前不提供通用部分退款、拒付或争议管理。商店订单退款从商店渠道发起，不能用外部支付退款入口处理。

**ZPAY 是例外边界：** 已有适配缺少可依赖的退款幂等 / 查询 / 通知能力。超时、进程中断或异常响应可能意味着退款已执行，系统保留不明状态并告警，后续维护和人工“重试”都不能再次发送同一笔退款。应先在渠道后台核实；不得通过修改状态或换退款号盲目补退。渠道后台直接退款和部分退款也未形成自动同步闭环。

### 11.2 日账单对账

微信、支付宝直连及 Stripe 已有账单适配。维护进程在北京时间 11:00 后扫描最近 7 个完整账日；微信 / 支付宝按上海日期，Stripe 按 UTC 账期。不是一个只在 11:00 整点触发一次的 Cron。

账单交易再次查单确认后走同一入账事务补记。未知订单、金额差异、异常退款、账单缺失进入差异 / 告警列表；无账单不能伪装为空账日。下载有固定目标、HTTPS、重定向、大小与解压上限。

ZPAY 没有该日账单接口，不生成虚假账单任务；现有漏通知主要依赖 7 天内订单主动追查，超出窗口与未知退款需人工处理。商店的购买状态轮询和 acknowledge 也不等于商店财务结算、税费或净到账报表。

后台“财务对账”需要 `finance:reconcile`，可查 runs、issues、alerts、inbox 并发起受控重试；人工账期补跑限制最近 90 天。该入口不提供“直接标记已支付”。

### 11.3 更换商户或密钥

1. 保存新配置版本，不覆盖已有订单和交易快照。
2. 旧订单、旧通知、退款和账单继续使用原商户 / 原配置版本。
3. 新商户不能继续为旧商户订单拉起付款；用户需要取消旧待付款订单后重新下单。
4. 已打开的旧收银台可能迟到收款，仍须按旧商户核验。
5. 吊销旧凭证前先评估历史核验和退款；保存新版本不代表已完成历史凭证迁移。
6. 支付配置主密钥和媒体主密钥分开管理；不因渠道换密钥而随意重建主密钥。

## 12. 商店内购、Android 云打包与更新

Apple Pay / Google Pay 是钱包；StoreKit / Play Billing 是数字内容内购，两套概念不能混用。商店购买使用服务端 SKU 和账号绑定意向，不能由客户端自报金额或认领他人交易。

Apple 在服务端核验并记账成功后才 finish；Google 由服务端 acknowledge，永久商品不 consume。中断或数据库失败保留未完成交易供恢复，账号切换不能提交旧身份结果。全额撤销需要持久记录，防止旧查询或通知重新授予权益。

当前记录未完成开发者账号、商店商品和真实沙箱验收。开通后依次验证：配置与 SKU → 原生签名包 → 购买 / 取消 / 待付款 → 重复通知与断网恢复 → 跨账号拒绝 → 退款与撤权。详见[商店内购](store-purchases.md)。

Android 直接发行流程：确认源码与版本号 → HBuilderX / DCloud 完整 APK 云构建 → 核验包名、签名、版本和摘要 → 后台“应用版本”上传 → 服务端重新验证 APK → 发布可选更新 → 真机安装通过后再考虑提高最低支持版本。

后台支持的 APK 目前上限 64 MiB，安装包用私有网关和独立缓存，支持单 Range 续传；同包名、同签名、更高版本号才能覆盖安装。安装“权限不足”先检查应用的未知来源安装授权和 FileProvider 路径；不是让用户开启无关的存储权限。锁屏下载由原生前台服务负责，不能用 JavaScript 进度条代表后台下载可靠性。

原生签名私钥不能进入 Git。DCloud 云打包与 uniCloud 网页托管是不同环节，本项目业务后端仍在现有 Vercel 服务中。原生与更新细节见[App 运行与验收](mobile.md)和[应用更新](app-updates.md)。

## 13. 常见故障处理

| 现象                         | 检查顺序                                                          | 处理边界                                                 |
| ---------------------------- | ----------------------------------------------------------------- | -------------------------------------------------------- |
| 网页能打开，接口失败         | 站点 origin、BFF 内部地址、网关身份、生产别名、API 依赖           | 不扩大 CORS 或信任所有转发头来掩盖错误                   |
| 上传停在 94%                 | 存储响应是否收到、完成接口是否已确认、临时凭证、网络 / CSP        | 当前弹窗重试；已关闭则从原分集行补传，不重复创建分集     |
| 原片已提交但不转码           | Daemon 实例、BullMQ、PG 任务与租约、原片读取权限、临时盘 / FFmpeg | API 健康不代表 Worker 工作；不直接把版本改 ready         |
| Android 快而网页慢           | 同网络同集、实际 HLS 分支、缓冲、CORS、网页业务 rewrite           | 先对比客户端；不能仅凭本机代理或 ping 归因线路           |
| API 返回 429                 | 原始可信 IP、账号 / 租约预算、共享公网 IP、`Retry-After`          | 不把 IP 并发 32 解释成只允许 32 个用户，也不直接移除防护 |
| 已付款但未解锁               | 本人订单、原商户查单、inbox、维护实例、金额 / 币种、来源权益      | 使用核验 / 恢复入口，不相信截图、不手改已支付            |
| 回调已返回成功但订单 pending | inbox 是否已提交且积压、payments 是否运行、渠道查单错误           | 接收成功与记账完成是两个阶段                             |
| 收不到回调                   | HTTPS、路径 / 方法、GET 参数、原始正文、版本配置、平台保护、限流  | 不要求用户重复支付；已知订单主动查单补偿                 |
| 退款一直 pending             | 查原渠道退款事实、退款 ID、领取租约和重试错误                     | ZPAY 不明退款禁止盲目重发                                |
| 商户切换后旧单失败           | 订单保存的商户、环境、配置版本及旧秘密是否保留                    | 不拿新商户凭证认领旧单                                   |
| 渠道全部不可选               | 主密钥、后台完整性、生产环境、对应商户能力                        | 不尝试旧支付总开关；直接渠道和 ZPAY 子方式分别核查       |
| Daemon 停止                  | 实际实例、部署错误、资源 / 配额 / 消费预算、启动维护路径          | Ready 页面或余额数字不能证明后台常驻恢复可用             |
| 域名故障                     | DNS、香港入口、TLS、固定回源解析与 Vercel 别名                    | 必要时按记录恢复原 CNAME，不开放源站或降级 HTTP          |

排障记录只保留时间、request ID、订单 / 任务 ID、错误码、状态和阶段耗时。不复制 Cookie、验证码、签名参数、完整播放地址或渠道密钥。

## 14. 验收、备份和交接清单

### 14.1 每次发布的最低验收

- 类型、格式、受影响行为测试和对应构建通过；依赖环境不足时明确列出未运行项。
- 有迁移时确认目标库、应用记录、重复执行和受限角色权限；不把本地 `db:migrate` 当作生产迁移。
- 镜像 / Vercel 上下文只包含目标服务及必要共享包，不含 `.env`、证书、APK、工作区无关应用或 `.local`。
- 生产别名实际指向正确部署，Function 区域、Daemon 存活和真实任务均检查。
- 媒体验证真实列表 / 密钥 / 分片、Range、解密和撤销后拒绝；缓存命中不能绕过撤销。
- 支付验证签名篡改、错误商户 / 环境、重复与乱序通知、落库失败重送、崩溃恢复、退款先到和漏通知补偿。
- 真实商户验收另记录实际下单、金额币种、通知、查询、退款和账单；注入渠道测试不能替代。
- Android / iOS 真机验证支付 SDK、安装更新、拖动、弱网与后台恢复；不能用 tsc 或云构建成功替代。

### 14.2 必须独立保管的恢复材料

| 材料                                 | 用途                                                       |
| ------------------------------------ | ---------------------------------------------------------- |
| PostgreSQL 备份及迁移记录            | 恢复账本、权益、配置、媒体与任务事实                       |
| 支付配置主密钥与历史渠道凭证         | 解密配置、核对旧单和退款                                   |
| 媒体 keyring 的全部仍使用版本        | 解密存量 HLS 内容密钥                                      |
| 私有对象与引用清单                   | 恢复原片、成片、素材和安装包                               |
| Android 签名、DCloud 项目与构建身份  | 保证后续 APK 可覆盖安装                                    |
| DNS / 证书 / 上一生产部署与回滚记录  | 恢复入口和服务                                             |
| GitHub / Vercel / 数据服务的组织访问 | 接手发布与运维；CLI 登录用户、提交作者和仓库写权限分别核对 |

`.local` 和开发机不是唯一备份位置。现有加密逻辑快照及可解密核验不等于完整恢复演练；需要在隔离环境还原数据库、秘密和对象，验证旧单可核验、已购可播放及退款不复活。

### 14.3 后续重点

1. 对当前已提供的 ZPAY 支付宝完成并留存真实商户收款、回调丢失、退款和不明退款处置验收。
2. 持续监测 payments 实例、inbox 最老年龄、恢复耗尽、账单缺失及差异，安排人工处理责任人。
3. 开通商店开发者账号后，再完成 SKU、沙箱、通知正样本与两端真机内购验收。
4. 继续大陆同网络、同视频、同时间段的网页 / App 对比，按首帧、分片下载与卡顿率评估，不只看 ping。
5. 完成主密钥、原生签名和对象引用的独立备份及完整恢复演练；评估单香港入口的备用切换。
6. 按实际团队账单检查 Daemon、函数、Blob、S3、数据库、Redis 与传输用量；预算、告警和达到预算后的动作分别确认，不承诺当前架构永久免费。

## 15. 源码与专题导航

| 主题               | 首选入口                                                                                                                                                           |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 开发规范 / 架构    | [AGENT.md](../AGENT.md)、[系统架构](architecture.md)、[开发规范](development.md)                                                                                   |
| 云部署 / 香港代理  | [Vercel 部署](vercel-deployment.md)、[香港入口](edge-proxy.md)、[新加坡数据迁移](cloud-data-migration.md)                                                          |
| 构建隔离           | [安全部署](security-deployment.md)、[上下文生成](../scripts/image-context.mjs)、[Vercel 上下文](../scripts/vercel-context.mjs)                                     |
| 上传和媒体         | [媒体流水线](media-pipeline.md)、[API 上传](../apps/api/src/services/uploads.ts)、[后台上传](../apps/admin/src/lib/client.ts)                                      |
| 订单 / 权益 / 退款 | [购买专题](commerce.md)、[交易 service](../apps/api/src/services/commerce.ts)、[交易路由](../apps/api/src/routes/commerce.ts)                                      |
| 通知与持续维护     | [inbox](../apps/api/src/services/payment-inbox.ts)、[维护逻辑](../apps/api/src/services/payment-maintenance.ts)、[进程入口](../apps/api/scripts/payment-worker.ts) |
| 日账单             | [对账实现](../apps/api/src/services/reconciliation.ts)                                                                                                             |
| 渠道 / ZPAY        | [渠道配置](payment-settings.md)、[ZPAY 专题](zpay.md)、[ZPAY 适配](../apps/api/src/adapters/zpay.ts)                                                               |
| 商店内购           | [商店专题](store-purchases.md)、[核验 service](../apps/api/src/services/stores.ts)、[商店维护](../apps/api/src/services/store-maintenance.ts)                      |
| 原生发布与更新     | [移动端](mobile.md)、[应用更新](app-updates.md)                                                                                                                    |
| 数据和账号         | [数据库](database.md)、[缓存](cache.md)、[账号](user-auth.md)、[后台权限](admin-security.md)                                                                       |

交接时同时提供批准的源码版本、实际生产部署清单和私有恢复材料的保管方式。本文可进入仓库；真实秘密、原始支付参数和带凭证验收记录继续留在受控的非公开位置。
