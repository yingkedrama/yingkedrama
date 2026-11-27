# Database

业务 schema 为 `app`，使用编号 SQL 迁移。初始迁移覆盖账号权限、剧目分集、上传与媒体版本、转码任务、轮播素材、推荐位、收藏/进度、播放事件、集合版本和 outbox。

```bash
pnpm infra:env
pnpm db:migrate
pnpm infra:smoke
```

迁移工具显式加载根 `.env.local`，已有进程环境变量优先。默认核对生成文件里的数据库目标，拒绝误用其他项目继承的连接信息。生产通过受控环境提供 `DATABASE_URL`，并明确设置 `DB_MIGRATION_TARGET=external`，不生成开发配置。

迁移单连接，advisory lock 串行化，每个文件在事务内执行；执行记录保存 SHA-256。不可编辑已应用迁移，请新增 `0002_description.sql` 等文件。

新增 0003/0004 保存正式用户身份、会话、验证挑战、商品/价格、订单/交易、来源权益、退款与支付补偿进度；见[用户账号](../../docs/user-auth.md)与[购买专题](../../docs/commerce.md)。

本包提供迁移、基础设施验证与参数化 pg 查询/事务适配，业务 repository 位于 Hono 应用内，不使用隐式 ORM 迁移。生产业务账号与迁移账号应分开授权，详见 [数据库规范](../../docs/database.md)。
