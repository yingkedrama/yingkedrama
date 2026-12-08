# 安全部署、密钥与镜像

## 范围与责任

本方案是自建 Docker、基础防盗链和支付恢复，不包含商业 DRM 或商店内购。Hono 负责所有价格、权益、签名、购买事实和媒体授权；Nginx 是统一业务/媒体入口，分片缓存命中仍先鉴权。临时播放器密钥必须交给授权客户端，不能保证授权用户不提取、录屏或翻拍。两设备限额按登录会话/游客身份计数，不是硬件认证；复制会话或播放凭证、转发流量不一定能被识别为另一台物理设备。未授权请求拒绝、故障交易可恢复、异常可追查是验收目标。

API 与媒体 Worker 通过运行时文件读取独立媒体主密钥；每媒体版本的随机 AES-128 密钥以 AES-256-GCM 封装在 PostgreSQL，AAD 绑定媒体版本。队列只传任务 ID。备份数据库时也要独立安全备份主密钥；丢失主密钥无法解密。轮换先把新版本追加到 `keys` 并设置 `active`，保留旧版本供存量播放；本轮不自动重封装全部旧记录。

## 一键构建和本地容器

先准备当前 checkout 的基础设施与本地配置：

```bash
pnpm install --frozen-lockfile
pnpm infra:init
pnpm infra:up
pnpm infra:env
pnpm db:migrate
pnpm infra:security
pnpm image:build --service all
```

已有本地配置时跳过 `infra:init`。构建也可选择 `api`、`admin`、`media-worker` 或 `gateway`。API 同时构建独立 `migration` target；支付维护复用 API 镜像运行 `node payments.mjs`。命令默认完成构建、每层内容检查、依赖清单和无源码挂载启动检查，不推送、不部署生产。需要 Docker、Compose、Python 3、本地基础设施；缺少条件明确失败，不跳过检查伪报成功。

每服务先复制白名单文件到独立临时上下文：对应应用、必需共享包和指定构建配置。禁止符号链接，排除其他应用、工作区外路径、环境文件、私钥、测试和开发产物，并限制可复制扩展名。不是把整个工作区交给 Docker 再删文件。构建上下文和 build stage 含该应用源码，因此也应保护构建机和 BuildKit 缓存；最终运行镜像只携带运行产物。镜像持有者仍可读取运行 JavaScript。

Node 固定 `24.22.3-bookworm-slim` digest，Nginx 固定 `1.30.2-alpine` digest，Worker FFmpeg 固定 Debian 包 `7:5.1.9-0+deb12u1`，服务端基础层固定 CA 证书包 `20250419~deb12u2`，以支持云平台系统 CA 加载。API/Worker esbuild 编译，后台 Next.js standalone，冻结 lockfile并校验部署依赖版本。运行镜像删除项目 TypeScript、源码映射、测试、第一方包源码和 npm/yarn 工具；镜像逐层扫描包括被后续删除的文件。基础镜像自身历史层不属于本项目源码。当前无需构建凭证；今后私有依赖只使用 BuildKit `--secret`，不得通过 ARG/ENV/COPY 放入镜像层。

报告位于 `.local/image-reports/<UTC 时间>/`：每服务 context 清单、image ID/可用 RepoDigests、运行依赖和 audit。未推送的本地镜像可能没有 RepoDigest，此时以 image ID（配置摘要）及构建日志中的 manifest digest 标识，不能虚构仓库摘要。内容扫描不是完整操作系统 CVE 扫描。

```bash
pnpm infra:services:check
pnpm infra:services:up
pnpm infra:services:test
pnpm infra:services:down
```

业务 Compose 无源码挂载，非 root、只读根、受限 tmpfs、cap-drop、资源与退出时间限制；只公开网关 `127.0.0.1:4087`。基础开发 PostgreSQL/Redis/MinIO 仍保留项目隔离的 loopback 调试端口。`down` 仅停止本项目业务服务，不删卷。网关测试创建独立临时数据/对象并清理，不使用已有内容。

## 生产配置

本地生成值不是生产凭证。配置见 [.env.example](../.env.example)，生产迁移使用独立迁移身份、`DB_MIGRATION_TARGET=external` 和 `DATABASE_URL_FILE`，执行迁移镜像，不让业务身份拥有 DDL。部署前先备份并验证恢复。

| 进程        | 必需运行权限与秘密                                                                                                            |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------- |
| API         | 有界数据库 DML、Redis、管理员/会话秘密、受限原片/运营素材 S3 身份、只读视频身份、媒体主密钥、网关秘密；启用支付时才挂渠道凭证 |
| 媒体 Worker | 媒体/任务表权限、Redis、原片读和媒体输出写、媒体主密钥；无管理员、用户会话或支付秘密                                          |
| 支付维护    | 订单/交易/权益/inbox/对账与审计、身份过期清理、渠道秘密；无 S3、媒体主密钥和 Redis 要求                                       |
| 后台        | 私有 API 地址、网关秘密、允许的媒体与上传 origin；无数据库/支付/存储长期密钥                                                  |
| 网关        | 私有 API/后台地址、网关秘密及限额；短期 S3 回源 URL 仅在内存与内部请求中传递                                                  |
| 迁移        | 独立 schema owner，按需运行，不长期部署                                                                                       |

`pnpm infra:security` 为当前本地项目生成不同数据库和 S3 身份，secret 文件放在 0700 的 `.local/service-secrets` 父目录下，以只读文件挂给容器非 root 用户；生产使用受控 secret store。业务容器不得持有 MinIO root。每次新增表后重新 provisioning，检查新权限；不会编辑历史迁移。生产按实际桶名/前缀套用同样策略，不能复制本地凭证。

配置同一个准确 `ADMIN_ORIGIN` 到 API、后台和网关，`MEDIA_PUBLIC_BASE_URL` 到 API/后台，`ADMIN_UPLOAD_ORIGINS` 到后台。上传网关按各自配置的后台和创作者 origin 处理跨域，API 与网关须同步 `CREATOR_WEB_ORIGIN`。直传须在存储 CORS 放行对应网页 origin。Next.js 使用请求 nonce CSP，图片/上传/媒体来源受配置约束。App 默认直连 `https://yingkedrama-api.vercel.app/api/v1`，不读取本地保存地址，也无手动地址设置。其他部署地址仅能在打包前通过 `pnpm mobile:configure --api https://<正式域名>/api/v1` 配置；正式构建仍要求 HTTPS。

生产在网关之前终止 HTTPS，或为其增加 TLS 监听。若上游 TLS 终止器代转请求，**必须**在 Nginx 真实 IP 模块配置精确可信的终止器网段及 header，并阻止公网绕过终止器；默认配置把网关 TCP 对端当真实 IP，不能凭客户端传入的 X-Forwarded-For 获得地址。API 的 `TRUSTED_PROXY_CIDRS` 只列网关/BFF 所在的私有受控网络；API 同时验证网关秘密。不要把代理信任设置为全网。BFF 无法直接读取 peer socket，以网络隔离和网关秘密作为边界。

同 IP 网关默认 20 请求/秒、突发 40、连接 32；支付通知单独 10 请求/秒、突发 100。创建订单 10/分钟/账号、播放授权 60/分钟/账号、续租 6/分钟/租约、分片 240/分钟/租约。Redis Lua 原子计数，真实 TTL 返回 Retry-After。认证、下单、新播放依赖失败关闭；通知不依赖 Redis 限流。请求体 512 KiB、10 秒，API 读取包含在入口并发预算内，BFF 流式拒绝超限；网关限制 Range 与异常路径。

启用上传转发时，仅 `/uploads/<随机凭证>` 允许有固定长度的 PUT 正文，单次 20 MiB（Vercel 每片 3 MiB，采用独立对象与 Worker 条件读取拼接）。先校验凭证、会话和分片大小，再流式回源。独立对象视频的整集凭证最多有效 15 分钟，旧单片凭证为 180 秒。内部鉴权子请求继承上传长度，单独允许 20 MiB 但不转发正文。普通 API/BFF 的正文上限为 512 KiB，[头像上传](user-auth.md#更换头像)单独允许 3 MiB 图片加 16 KiB 表单开销。后台视频每账号每分钟最多 180 次鉴权，图片与 APK 每账号每分钟最多 120 次，创作者每账号每分钟最多 120 次，并受网关 IP/连接预算限制。详见[媒体流水线](media-pipeline.md#验证)。

密码计算并发 2、媒体鉴权 4、渠道查单 3，普通 API 入口默认 32、通知独立 4。数据库默认 API 10、Worker/支付各 3；每角色配置 `SERVICE_MAX_INSTANCES` 与 `DB_CONNECTION_ALLOCATION`，并核对所有角色总额加迁移/管理余量不超过 PostgreSQL。liveness 不查数据库；监控系统独立执行有频率上限的依赖探测。无无限降级查库。

不记录完整 URL、Cookie、密钥、验证码、支付参数或媒体凭证。网关禁用访问日志并只保留 crit 级错误，应用只记录脱敏错误码与请求/资源 ID。TLS 终止器、CDN、APM 和日志代理也必须按同样规则配置，不应在外层重新记录 `/media/<token>` 路径。

## 支付运营与恢复

先部署兼容迁移、API 和支付维护，再开放通知。渠道凭证同时挂给 API 与维护进程；Stripe 还要求 `STRIPE_ACCOUNT_ID`。通知验签落库后确认，inbox 查询/退避和订单补偿不依赖 Redis；领取令牌防旧进程提交。每天北京时间 11:00 后重扫 7 日，账单缺失和差异进入后台财务核对。有限自动恢复不是无限重试，后台需安排人处理耗尽和未知订单。

已有持久告警表与后台查看；需把 `security_alerts`、inbox 最老年龄、差异数量、失败任务及数据库/Redis 指标接入实际告警投递。代码不默认向任何外部系统发消息。真实商户应验收签名、回调重试、通知丢失、账单格式、账期、金额/币种、退款及商户切换拒绝；注入网关测试不替代渠道验收。

## 视频切换与回滚

固定顺序：兼容服务 → 分批重转码和管理员预览 → 发布支持 HLS 的 App → 覆盖率检查 → 全部关闭用户 MP4。本次安全实现已经在代码中关闭用户 MP4，旧媒体得到 `SECURE_MEDIA_REQUIRED`，因此**不可在未完成重转码和 App 验收的生产环境直接替换旧服务**；先在兼容发布分支/环境完成迁移，再整体切换安全版本。没有临时明文降级开关。

```bash
pnpm media:secure --check
pnpm media:secure --enqueue
# 启动 Worker，逐个预览/验收发布后，再执行覆盖检查
pnpm media:secure --check
```

检查未覆盖返回非零；enqueue 每批最多 20 个待转换版本，保留当前引用，不自动发布。当前开发演示视频尚未重转码，不将其假装为已完成生产迁移。回滚只退到仍受网关鉴权的加密版本，保留主密钥、数据库新表和事务事实，不恢复公开源站或明文用户授权。

新增原生安全存储插件后必须重新经 HBuilderX 编译；旧 APK 无效。Android/iOS 真机记录机型、系统、HBuilderX/SDK、HTTPS、加密 HLS、拖动、租约续期、两设备/第三设备、弱网、后台恢复、注销及安全存储行为，见 [App 验收](mobile.md)。

Vercel 分应用项目、托管运行时秘密文件适配、隔离 Daemon 免费档及 HTTP 网关构建见[GitHub 与 Vercel 部署](vercel-deployment.md)。自建 Docker 继续优先使用运行时文件挂载；网关的 Vercel 平台头信任模式不能用于可被公网绕过的自建入口。

## 安装包私有缓存与临时磁盘

APK 路由与图片路由独立，使用服务端不可变版本标识作为缓存键，每次请求先经 API 查询发布状态。支持单 Range 断点续传；缓存命中仍检查凭证及撤回，外层维持 `private, no-store`。视频缓存上限 128 MiB，APK 缓存上限 64 MiB；本地网关 `/tmp` 调整为 320 MiB、内存上限 512 MiB，为正在写入的最大 64 MiB 安装包和代理缓冲留余量。两种缓存均为可丢弃的临时字节，不能授予权限。云端保持现有新加坡 HTTP 容器的默认资源规格，不新增付费服务。
