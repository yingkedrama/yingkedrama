# GitHub 公开仓库与 Vercel 部署

## 范围与账号

2026-11-27 将本仓库远程改为 `https://github.com/yingkedrama/yingkedrama.git`。GitHub CLI 使用获得写权限的 `otoTree` 推送；只设置本仓库的作者为 `ototree <160241347+otoTree@users.noreply.github.com>`，不改全局身份，不冒用仓库所有者。首次提交前检查 Git 索引，排除本地环境、签名证书、原生包、部署元数据和生成秘密。再次发布前执行 `git add <本次文件>` 和 `pnpm publish:check`；扫描器检查暂存版本而非仅工作区。

GitHub 推送权限、Git 提交作者、Vercel 项目账号和 Vercel GitHub App 安装授权分别配置。仓库所有者应将 Vercel GitHub App 的访问限制为本仓库，导入 `yingkedrama/yingkedrama`。公开仓库不需要伪造作者绕过部署限制；若 Vercel 仍要求作者授权，在目标团队中正确关联 otoTree 的 GitHub 身份并按平台提示处理。不能把修改 `user.name` 当作获得 GitHub 或 Vercel 权限。

2026-11-27 提交部署入口、生成工具和本地验证结果时尚未执行云部署。2026-12-01 已在 `yingkedrama` Hobby 账号创建 `yingkedrama-admin` 和 `yingkedrama-api`，分别导入应用根目录。修复并推送 `ad7ac39` 后，确认 `otoTree` 的推送能自动触发两个项目的生产构建，无需改提交作者。当前结果：

| 服务                         | 云端结果                                                                                                                    | 业务边界                                                                                                                             |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| admin                        | `https://yingkedrama-admin.vercel.app` 登录页面可打开；部署 `JCqYR94sVDEvLoukv28MMuErA9gu` 为 Ready                         | 已保存 Production `API_INTERNAL_URL` 并重新发布；网关秘密与 API 生产资源尚未配置，BFF 拒绝代理，页面提示“请求来源无效”，不能登录运营 |
| API                          | 部署 `Yrc6RjUAxHg8xCcDpQ9Ltv7VoYSZ` 为 Ready；浏览器访问 `https://yingkedrama-api.vercel.app/health` 返回 `{"status":"ok"}` | 生产变量尚未填写，分类接口返回 `SERVICE_UNAVAILABLE`；健康响应不证明数据库、存储或购买可用                                           |
| Worker / 支付维护 / 媒体网关 | 未部署                                                                                                                      | 没有配置云端资源或凭证，媒体 Worker 的 4 GiB 配置超过当前 Hobby 实例上限                                                             |

API 首次发布发现共享包的 TypeScript 运行引用缺失，已按下述预打包方式修复，并验证云端冷启动正常。当前账号 Storage 无已有资源、Daemons 无实例；没有上传开发凭证、创建数据库或升级套餐。数据库、Redis、S3、媒体网关、实际业务和 Worker 仍待配置验收。此次类型检查、仓库检查、产物测试、平台 IP/通知持久化回归测试及 396 个 Git 索引文件的公开仓库扫描通过；本地测试前通过 `pnpm infra:env` 更新隔离基础设施端点。终端 curl 在本机网络中连接被重置，线上页面与 JSON 结果通过已登录浏览器验收。

## admin 与 API

同一 Git 仓库导入两个 Vercel 项目，Node.js 使用 24.x，启用 monorepo 的项目根目录外共享源码访问。分别设置：

| 项目 | Root Directory | Framework | 配置                                               |
| ---- | -------------- | --------- | -------------------------------------------------- |
| 后台 | `apps/admin`   | Next.js   | `apps/admin/vercel.json`，冻结安装与 `pnpm build`  |
| API  | `apps/api`     | Hono      | `apps/api/vercel.json`，预打包为 `dist/server.mjs` |

两个应用 manifest 与项目设置均固定 Node.js 24.x，避免平台默认版本变化。API 的 `pnpm build:vercel` 用 esbuild 将 `server.ts` 与必要共享包代码打包为 `dist/server.mjs`，第三方依赖显式列于 API manifest，Vercel 从 `dist` 发现 Hono 入口并追踪运行依赖；不依赖部署后保留 workspace TypeScript 源码。构建元数据保存在忽略的 `.local/vercel-api-build-meta.json`，不进入公开产物。`pnpm test:vercel` 验证共享源码已打包、无跨应用输入，以及无生产配置时使用普通 Node 导入产物后的健康检查与业务拒绝行为。

API 的 `server.ts` 导出 Hono 应用，按实例合并初始化、失败后允许重试，接入 `attachDatabasePool`；业务模块在运行配置校验后加载，不调用 Node 监听器，不启动支付或转码循环。支付通知的冷启动验签及 inbox 提交不依赖 Redis；认证、下单和新播放仍在限流依赖失败时关闭。原 `src/index.ts` 继续供 Docker/本地服务使用。`/health` 只反映进程入口存活，不查询数据库，也不证明商户或存储已就绪。

所有部署环境都使用隔离的 PostgreSQL、Redis 和 S3，不能将 Preview 连到生产数据库、BullMQ 前缀或支付商户。PostgreSQL 建议使用兼容事务及 `search_path` 的外部连接池，API `DB_POOL_MAX` 初始为 2；用数据库池服务的实际 server connection 上限限制自动扩容总连接，而非把 `SERVICE_MAX_INSTANCES` 声明当成 Vercel 的扩容开关。Redis 必须支持 TCP/TLS、Lua 和 BullMQ，队列实例禁止淘汰；HTTP-only Redis 接口不能直接替代当前适配器。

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

这些是运行时配置，只有纯主机名和端口；不接受任意请求参数作为回源目标。媒体域名解析到网关，`MEDIA_PUBLIC_BASE_URL` 指向它；API/BFF 直接访问各自 Vercel 域名。网关运行时秘密文件与 API/BFF 共享网关秘密。默认回源仍是隔离 Compose 的 `api:4017` 和 `admin:3000`。网关不能作为 Daemon 运行，因为 Daemons 不接收入站 HTTP/TCP；可以保留自建网关，后续再单独评估 Vercel HTTP 容器 Services。

## 媒体与支付 Worker：Daemons

核对 2026-11-27 的官方文档，Vercel Daemons 已公开测试，支持从 Dockerfile 运行常驻 BullMQ 等消费者。当前媒体 Worker 可保留 FFmpeg 及数据库任务领取/恢复逻辑；支付维护也可独立运行，无需改成不可靠的请求结束后后台循环。

用根基础设施入口生成独立部署目录：

```bash
pnpm infra:vercel --service media-worker --region iad1
pnpm infra:vercel --service payments --region iad1
```

区域应选择接近数据库/存储的位置；`iad1` 只是默认值。每次生成新的 `.local/vercel/<service>-<随机后缀>/`，工具仅准备源码，不上传或部署。目录包含顶层 `vercel.json`、无秘密的静态占位页，以及 `worker/` 白名单构建上下文；daemon 的 `root` 固定为该 `worker` 子目录，Docker 不会收到整个 monorepo。API/后台 Git 导入不会自动发布这些生成目录。核对报告后，可以在该目录通过 Vercel CLI 67.0.0 或更新兼容版本关联专用项目，配置该角色的 Production 环境变量，再显式生产部署。

推荐分别关联媒体与支付两个专用 Vercel 项目，避免它们继承对方的秘密。媒体项目只给受限 Worker 数据库/S3、Redis、媒体主密钥；支付项目只给受限财务数据库及渠道秘密。按[安全部署](security-deployment.md)授予数据权限，不能复制本地开发管理员凭证。

生成配置默认单区域单实例，媒体 4 GiB/支付 1 GiB，60 秒退出宽限；Daemon 构建目标是 Linux amd64。没有声明秘密 `ARG` 或将秘密写入 `ENV`；平台即使将部署变量传为 build arguments，Dockerfile 也不得引用它们。运行时媒体密钥文件由进程生成，工作文件只放临时盘。重新部署、崩溃或超出退出期限由持久任务及领取令牌恢复，不能假设本地盘持久。

媒体配置需要支持 4 GiB 实例的套餐。Hobby 只支持 1/2 GiB 且有月度 CPU/预留内存额度，长期空闲也占内存额度，耗尽会停止 Daemon；不作为持续生产转码或支付恢复保证。公测当前不支持 Preview、自动扩容和持久盘。确认资源/临时磁盘/转码时间及费用后再部署生产；未在本轮自动购买或升级套餐。

## 验证与发布顺序

本地执行类型、行为、后台生产构建、构建上下文/逐层扫描测试、项目镜像构建和网关集成检查。Vercel 云构建、amd64 Worker、真实域名/TLS、平台 IP 覆盖、数据库总连接和实际商户另行验收，不能用本地通过代替。

继续遵循[视频切换](security-deployment.md)：已有内容先重转码/预览，发布支持 HLS 的 App，再切换服务；旧 MP4 没有静默回退。迁移通过独立身份执行，不在每个 Function 冷启动时执行 DDL。生产部署前完成备份恢复、秘密、回调和监控。

2026-11-27 本轮本地结果：`pnpm typecheck`、`pnpm check`、后台生产构建通过；60 项业务行为测试和 3 项构建/审计测试通过；生产依赖各级审计告警为 0。四个服务及迁移镜像均重新构建、逐层审计和启动通过，报告位于 `.local/image-reports/2026-11-27T15-51-31-779Z/`；更新后的网关、实际容器转码和受限支付进程集成检查通过。生成的配置按 Vercel 发布 schema 的约束校验通过（该 schema 声明 draft-04 但使用 draft-07 关键字，本地校验器按 draft-07 语义处理）。这不是 Vercel 云构建或线上验收；本项目业务测试容器已停止，基础设施和数据保留。

官方依据：[Hono](https://vercel.com/docs/frameworks/backend/hono)、[可信平台请求头](https://vercel.com/docs/headers/request-headers)、[数据库连接生命周期](https://vercel.com/docs/functions/functions-api-reference/vercel-functions-package)、[Daemons](https://vercel.com/docs/daemons)、[Daemon 配置](https://vercel.com/docs/daemons/config-reference)、[Daemon 限制](https://vercel.com/docs/daemons/limits)、[Git 协作与提交归属](https://vercel.com/docs/deployments/troubleshoot-project-collaboration)。
