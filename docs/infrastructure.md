# Docker 基础设施手册

## 范围与隔离

基础 Compose 用于本项目开发 PostgreSQL、Redis、MinIO 与一次性初始化；独立 `infra/services/compose.yaml` 通过根 `pnpm infra:services:*` 叠加业务镜像。生产须配置外部 HTTPS、独立密钥和受限身份，见[安全部署与镜像](security-deployment.md)。

- `infra:init` 根据 checkout 的真实绝对路径生成 `shortvideo-{hash}` 项目名。脚本每次验证名称属于当前 checkout，并显式传递 `--project-name`。
- 网络和卷由 Compose 项目限定，不使用固定 `container_name`、外部网络/卷或 host 网络。
- 端口默认由 Docker 分配，且只绑定 `127.0.0.1`；不会抢占其他项目既有端口。
- 只挂载本仓库初始化脚本/策略文件，数据保存在项目命名卷，不挂载其他项目或宿主数据库目录。
- 不执行全局清理，不自动删卷。`infra:down` 只停止当前项目并保留数据。

## 命令

```bash
pnpm infra:init       # 首次生成被忽略的配置和随机凭证，不覆盖已有配置
pnpm infra:check      # Compose 配置校验，不输出展开后的秘密
pnpm infra:up         # 启动本项目并等待服务健康及初始化完成
pnpm infra:ports      # 仅显示当前端口，不显示凭证
pnpm infra:env        # 写根 .env.local，不在终端打印连接秘密
pnpm infra:bootstrap  # 重跑本项目 MinIO 初始化，不删除桶内数据
pnpm db:migrate      # 显式迁移
pnpm infra:smoke      # PostgreSQL、Redis、S3、私有访问、Range 与约束验证
pnpm infra:status
pnpm infra:down       # 保留卷
```

动态端口在重新创建容器时可能变化，重新执行 `infra:env`。如需固定端口，在本项目 `.env` 修改 `POSTGRES_PORT` 等值并重新创建；冲突时选择其他端口，禁止停止占用者。

`infra:env` 只覆盖它自己生成的 `.env.local`；发现用户维护的文件会拒绝覆盖。配置不会打印秘密；请勿将 `docker compose config` 的完整输出贴到日志，它可能展开环境变量。

## PostgreSQL

镜像使用 PostgreSQL 17 Alpine 的固定 digest。初始化超级用户只供容器管理；启动脚本创建非超级用户的应用账号，拥有 `app` schema，禁止建库/建角色。

默认最大连接 80，交互查询和 Worker 按 [连接预算](database.md) 分配。开发同一应用账号执行迁移，生产拆迁移所有者和业务 DML 账号。

初始化脚本仅在空数据卷执行。修改 `.env` 密码不会自动修改已有数据库角色密码；保留原凭证，显式轮换并验证客户端，不能为了改密码直接删卷。

## Redis

Redis 7.4 固定 digest，密码认证、AOF `everysec`，`maxmemory=256mb`、`noeviction`，容器内存高于 maxmemory，为持久化与队列留余量。

开发共享缓存/会话/BullMQ，使用不同项目前缀；不能通过不同逻辑 DB 假装实现资源隔离。生产拆实例。写满会返回错误，要按 [缓存规范](cache.md) 受控降级并补投队列，禁止临时改成会淘汰队列 key 的策略。

Redis AOF 不代替 PostgreSQL 的任务记录与恢复流程。

## MinIO / S3

MinIO 与 mc 使用锁定 release digest。初始化创建私有 originals/media 桶、限定应用用户、按配置的后台 origin 设置 CORS。桶无匿名策略。

开发应用凭证仅能访问这两个桶，不能执行 MinIO 管理操作。生产为 API/Worker/CDN 分开授权。S3 region 为 `us-east-1`，开发启用 path-style。

`S3_ENDPOINT`/`S3_PUBLIC_ENDPOINT` 在宿主运行应用时都是实际 loopback 映射地址；容器化应用改用内部地址，同时保留外部签名 endpoint，不能替换签名 URL 的 host。

本地没有 CDN，smoke 验证 S3 对象访问和 Range。生产 CDN 的缓存命中鉴权、回源限制、签名兼容性与费用必须单独验收。

## 初始化与配置变更

初始化容器为一次性任务。更改 CORS/应用策略后，使用项目脚本允许的 `bootstrap` 命令重跑初始化；该命令不会删除桶中数据。`infra:up` 也会确认初始化成功。

环境变量示例见 [infra/docker/.env.example](../infra/docker/.env.example)。首次初始化使用随机密码；不要手动复制示例占位符作为真实配置。

## 验证与清理边界

smoke 创建带随机前缀的临时对象、事务内测试数据及短 TTL Redis key，并只清理自己的资源。数据库迁移记录与基础设施用户/桶保留。

如需移除卷，先核对 Compose 项目标签、备份数据并取得适用的用户授权；仓库不提供自动删卷入口。不要使用全局 prune、模糊匹配其他项目名、删除宿主数据目录或杀占端口进程。

生产增加 TLS、私有网络、凭证轮换、数据库/对象备份、容量与恢复演练。当前单节点开发 MinIO 不提供生产高可用保证。
