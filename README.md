# Shortvideo

平台运营上传内容的短剧播放系统，目标客户端为 Android / iOS。

已确定技术：uni-app x 蒸汽模式、Next.js、Hono、PostgreSQL、Redis/BullMQ、FFmpeg、S3 兼容对象存储。开发环境使用 Docker Compose 运行 PostgreSQL、Redis、MinIO。

## 当前交付边界

已实现 Next.js 运营后台、Hono 业务 API、独立 FFmpeg Worker、共享契约/缓存模块及 uni-app x 蒸汽模式 App 源码。后台覆盖内容上传到验收发布、运营资源和账号权限，以及商品、订单退款与用户管理；正式用户支持邮箱/手机号登录、恢复、多设备和注销。服务端连接本项目隔离的 PostgreSQL、Redis、MinIO。

后台和服务端已通过类型检查、行为测试与生产构建。安全改动前的 App 已通过 HBuilderX 5.34 完成 Android 云打包并下载、验证 APK；本轮 iOS arm64 模拟器基座已包含新安全插件并构建成功，Android 新云包仍在排队；**两端真机与正式发行仍待验收**。详细完成范围与限制见 [开发实现与验证](docs/implementation.md)。

微信、支付宝、Stripe 适配和 Apple Pay / Google Pay 收银台入口已编写，支付默认关闭。商户联调、真实短信邮件、原生安全存储真机验收、StoreKit / Play Billing 与恢复购买仍需完成；见[用户账号](docs/user-auth.md)及[购买专题](docs/commerce.md)。

加密 HLS、播放租约、可信入口、支付 inbox/日对账和每服务隔离镜像已实现；使用 `pnpm image:build --service all` 构建并审计。发布阻断项及本地证据见[安全验收记录](docs/security-report.md)，配置与切换见[安全部署](docs/security-deployment.md)。

## 开始使用

需要 Node.js 24、pnpm 10.28.0、Docker Engine、Docker Compose v2+、FFmpeg 和 FFprobe。

```bash
pnpm install --frozen-lockfile
pnpm infra:init
pnpm infra:check
pnpm infra:up
pnpm infra:env
pnpm db:migrate
pnpm infra:smoke
pnpm check
```

分别启动 `pnpm dev:api`、`pnpm dev:worker`、`pnpm dev:admin`、`pnpm dev:payments`。默认后台 [localhost:3000](http://localhost:3000)，API 监听 `127.0.0.1:4017`。系统管理员账号密码读取本地生成配置，禁止提交凭证。Worker 运行后，可选 `pnpm seed:demo` 经真实上传/转码准备内部测试内容。

独立创作者平台通过 `pnpm dev:creator` 启动，地址为 [localhost:3001](http://localhost:3001)。使用已由运营开通创作者身份的 App 账号登录。构建与部署见[创作者平台](docs/creators.md)。

应用验证：`pnpm typecheck`、`pnpm test`、`pnpm build`。App 使用 HBuilderX 打开 `apps/mobile`，见 [App 运行与验收](docs/mobile.md)。

`infra:init` 为当前 checkout 生成独立项目名和随机密码；`infra:up` 只启动本项目的基础设施；`infra:env` 将实际端口与连接信息写入被 Git 忽略的 `.env.local`，不在终端打印密码。默认使用本机动态端口，MinIO 控制台入口通过 `pnpm infra:ports` 查看。

停止服务：`pnpm infra:down`。该命令保留数据卷。仓库不提供全局清理或自动删卷命令。

## 仓库布局

```text
apps/
  mobile/             uni-app x App
  admin/              Next.js 运营后台
  creator/            Next.js 创作者平台
  api/                Hono 业务 API
  media-worker/       BullMQ + FFmpeg 工作进程
packages/
  database/           PostgreSQL 迁移与迁移工具
  contracts/          Zod 输入校验、权限与数据类型
  runtime/            Redis、S3、BullMQ 与有界公共缓存
  config/             共享配置约定
docs/                 系统架构与实施规范
infra/docker/         仅本项目的开发基础设施
scripts/              项目级基础设施和校验工具
```

从 [文档索引](docs/README.md) 阅读架构。AI 开发以 [AGENT.md](AGENT.md) 为统一规范，[AGENTS.md](AGENTS.md) 是自动发现入口。

GitHub 公开仓库和 Vercel 分应用部署见[部署说明](docs/vercel-deployment.md)。admin/API 提供独立项目入口，Worker 可生成隔离的 Vercel Daemon 上下文；云部署及生产配置需单独验收。
