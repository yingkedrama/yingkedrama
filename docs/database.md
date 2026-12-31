# 数据库模型与访问规范

迁移 0055 至 0057 增加分集封面、批准版本、发布时间、重试租约、试看时长、试看片和会话关联。发布顺序及约束验收见[分集发布与试看](feedback-2026-12-30.md)。

上线前按下文流程为每个品牌单独加密备份，执行并复跑 0055–0057。执行 `pnpm infra:cloud-db --trial-grants`（藕吧在选项前加 `--brand ouba`），验证 API 对试看片表只读、媒体 Worker 仅可读取与插入、支付和 PUBLIC 无权限。校验失败时回滚授权并暂停部署。

## 事实来源与迁移

使用 PostgreSQL 17，业务 schema 为 `app`。初始结构见 [0001_initial.sql](../packages/database/migrations/0001_initial.sql)，迁移由 [database 工作区](../packages/database/README.md) 执行。SQL 是当前结构的权威定义，后续 ORM 只能映射已有约束，不能另建一套隐式 schema。

数据库持久化用户、内容、权限、资源版本、任务和事务事件；Redis 丢失不能抹掉内容与任务事实。已实现服务接口及新增 [0002_application.sql](../packages/database/migrations/0002_application.sql)：上传名称/MIME/分集、待验收原片、幂等记录、设备身份、播放会话与进度会话时间。迁移只能新增修正，不编辑已应用文件。

新增 [0003_identity_commerce.sql](../packages/database/migrations/0003_identity_commerce.sql) 与 [0004_payment_reconciliation.sql](../packages/database/migrations/0004_payment_reconciliation.sql)，已在本项目开发库应用。包含正式用户身份、验证码、轮换会话、商品、价格版本、订单、交易、成功核对通知去重、来源权益、退款和补偿租约。细节见[用户账号](user-auth.md)与[购买专题](commerce.md)；尚未实现商店内购。

[0049_admin_user_provisioning.sql](../packages/database/migrations/0049_admin_user_provisioning.sql) 允许 `user_identities.verified_at` 为空，供后台创建账号时预留邮箱。既有唯一约束继续防止地址重复。用户使用邮箱验证码设置首个密码时，在同一事务内填写验证时间与密码摘要。现有表权限保持适用，验证过的邮箱记录无需回写。

新增 [0005](../packages/database/migrations/0005_security.sql)—[0007](../packages/database/migrations/0007_financial_consistency.sql)：加密媒体元数据、摘要播放租约、支付 inbox、任务领取令牌、账单/差异/告警与延迟财务一致性约束。订单价格/商户快照不可变；提交时确保付款事实、订单与来源权益匹配。测试数据删除同样应在一个事务内按引用顺序处理。

新增 [0008_zpay.sql](../packages/database/migrations/0008_zpay.sql)：扩展 ZPAY 订单/交易/inbox 约束，新增加密商户凭证、单例支付配置与唯一退款尝试记录；保留历史商户用于旧订单核对。配置权限、加密主密钥及退款不明处理见 [ZPAY 专题](zpay.md)。

新增 [0010_payment_channel_settings.sql](../packages/database/migrations/0010_payment_channel_settings.sql)：直连渠道配置及不可变的加密版本，订单/inbox/账单绑定配置版本；约束、权限与恢复见 [后台支付渠道管理](payment-settings.md)。

新增 [0011_upload_chunk_bytes.sql](../packages/database/migrations/0011_upload_chunk_bytes.sql)：上传会话持久化 3 MiB/10 MiB 分片大小，已有上传保留原先 10 MiB 规则，见[媒体流水线](media-pipeline.md)。

新增 [0012_upload_objects.sql](../packages/database/migrations/0012_upload_objects.sql)：持久化 `transport`、`source_etags` 和 `cleanup_part`，限制协议、分块大小与清单数量的组合。原生上传保留实际字节约束；独立对象完成时只冻结清单，`actual_bytes` 由 Worker 核验并成功处理后写入。未就绪媒体不能发布。

新增 [0015_verification_channels.sql](../packages/database/migrations/0015_verification_channels.sql)：每个验证码渠道只有一条配置，数据库约束渠道与服务商组合。服务商秘密独立加密，只有 API 角色访问配置表。验证码挑战可保存 Twilio Verify 的发送回执，用于本地验证后的反馈，随挑战过期清理。见[用户账号](user-auth.md)。

[0022_drama_series_status.sql](../packages/database/migrations/0022_drama_series_status.sql) 为 `dramas.series_status` 增加 `ongoing` 默认值和 `ongoing`、`completed` 两值约束。迁移时，已有至少一集且全部分集已发布的剧目初始化为 `completed`，其余剧目初始化为 `ongoing`。有内容编辑权限的运营与剧目所属创作者可维护该字段。

[0023_asset_display_images.sql](../packages/database/migrations/0023_asset_display_images.sql) 为 `operation_assets` 增加可空的 `has_display_image`。`NULL` 表示待处理，`false` 表示选用原图，`true` 表示已在私有存储生成展示图。旧记录可渐进补齐，参见[发现页封面与轮播](media-pipeline.md#发现页封面与轮播)。

[0024_mobile_social.sql](../packages/database/migrations/0024_mobile_social.sql) 增加手机号换绑验证码用途、关注时间、评论回复、点赞和本人消息已读记录，以及社区分页查询索引。新表仅授权 API，媒体和支付进程不增加社区权限。换绑使用原/新号码两份本人证明，并在事务中更新号码、消费证明和撤销旧会话；通知分页与权限见[社区说明](hulahoop.md)和[账号说明](user-auth.md)。

[0028_creator_studio.sql](../packages/database/migrations/0028_creator_studio.sql) 为创作者上传会话记录剧目范围，使用独立的创作者上传主体标识，并在审计中记录创作者用户 ID。现有管理员上传会话的剧目范围字段为空。访问、重试与部署见[创作者专题](creators.md#网页剧目管理)。

[0029_creator_product_quotes.sql](../packages/database/migrations/0029_creator_product_quotes.sql) 新增 `creator_product_quotes`，保留申请人、分集归属、动作、提交时的商品版本及观看规则、审核结果和驳回原因。部分唯一索引限制同一创作者和商品的一条待审申请。审核与商品、价格、观看规则和审计同事务提交。部署时先迁移并刷新 API 角色表权限，媒体及支付进程无需访问申请表。

[0030_hulahoop_engagement.sql](../packages/database/migrations/0030_hulahoop_engagement.sql) 新增每日签到、彩虹圈余额及剧目 CP 榜配置。签到以账号和北京时间业务日期唯一，领取时锁账号并在同一事务更新记录与余额。热门榜索引按最近 30 天播放开始事件查询。新增表仅授权 API，旧迁移与奖励以外的订单账务数据继续独立维护。

[0050_cp_ranking_cast.sql](../packages/database/migrations/0050_cp_ranking_cast.sql) 新增剧目角色、CP 双角色绑定、本期有效分、打榜回执、运营调整流水与月奖快照。彩虹圈扣减和计分由同一事务提交，排行写入与月末核定使用榜期锁。表和权限见 [CP 榜专题](cp-rankings.md)。

[0031_blob_multipart_uploads.sql](../packages/database/migrations/0031_blob_multipart_uploads.sql) 为私有 Blob 新增 `blob-multipart` 协议和 `source_blob_etag`。该协议固定 10 MiB 分片，完成时保存对象 ETag 和实际大小。存量独立分片清单沿用原约束。

[0032_blob_single_put.sql](../packages/database/migrations/0032_blob_single_put.sql) 为新原片加入整文件 `blob-put` 协议，沿用单对象 ETag 校验及存量会话约束。

[0035_hls_quality.sql](../packages/database/migrations/0035_hls_quality.sql) 为既有 `media_hls` 添加可空的 480p 播放列表和分片数。两个字段同时存在或同时为空，旧单档版本不需回写。Worker 成功上传两档后在同一事务保存列表并将成片置为就绪，沿用现有角色权限。

[0036_media_review_returns.sql](../packages/database/migrations/0036_media_review_returns.sql) 为媒体版本保存打回原因，数据库要求带原因的版本状态为 `revoked`。剧目记录最近一次下架的播放授权截止时间，重新上架后数据库鉴权继续拒绝更早的租约。字段可空，兼容已有媒体和剧目，沿用现有表权限。见[验收与发布](media-pipeline.md#验收与发布)。

[0037_playback_performance.sql](../packages/database/migrations/0037_playback_performance.sql) 保存双档实测码率、租约起播位置和播放性能样本。旧租约的起播位置默认为零，旧双档版本仍可手动选择画质，详见[播放性能说明](video-playback-performance.md#自适应画质)。

[0038_drama_pricing.sql](../packages/database/migrations/0038_drama_pricing.sql) 增加每部剧的起始集、币种、两档价格及版本，并扩展创作者报价以保存整剧规则申请。分集和商品沿用现有权益模型，修改规则或集号时在同一事务同步，历史商品 ID、价格记录及订单引用保留。发布顺序为数据库迁移、刷新 API 角色表权限、发布 API 与两个网页端。此功能沿用现有支付配置，不新增环境变量。见[剧目付费设置](commerce.md#创作者报价与运营审核)。

[0039_playback_performance_date.sql](../packages/database/migrations/0039_playback_performance_date.sql) 为带性能样本的起播、错误和卡顿事件建立 `occurred_at` 部分索引。日报查询使用北京时间自然日对应的时间范围。旧样本直接参与统计，沿用现有表权限，详见[播放性能说明](video-playback-performance.md#耗时与隐私)。

[0043_media_peer_playback_sessions.sql](../packages/database/migrations/0043_media_peer_playback_sessions.sql) 给已绑定设备的付费互传会话保存 `peer_strict`，避免切换服务开关后放宽已经签发的 HTTPS 租约。该模式不能用于普通媒体令牌，既有会话保留原模式，详见[加密分片互传](media-p2p.md)。

[0053_paid_quote_automation.sql](../packages/database/migrations/0053_paid_quote_automation.sql) 将批量转码与原创作者申请关联，记录自动完成凭据、重试时间和失败原因。存量手动切换在新字段为空时继续使用原流程，沿用既有 API 和 Worker 表权限。报价生效与切换在同一事务，详见[转为付费](media-p2p.md#转为付费)。

## 建模规则

- 主键 UUID，默认 `gen_random_uuid()`；时间 `timestamptz`，数据库连接统一 UTC。
- 表/字段使用 `snake_case`。状态采用具名 `CHECK` 约束，修改状态集合通过新迁移完成。
- 业务唯一性、非负数、外键和跨字段状态由数据库约束保证；应用做更友好的错误提示。
- 视频和图片字节不入数据库，只存受控 bucket/key、校验值、尺寸等元数据；不保存短期签名 URL。
- 剧目与分集、原片与成片版本、上传与转码任务分别建模。
- 不存可以直接推导的集数/收藏数作为权威值；后续计数投影必须注明最终一致性。
- 可变业务记录使用 `row_version` 乐观锁。更新时显式设置 `updated_at = now()` 和递增版本；数据库不隐式代替应用维护版本。
- 业务内容采用状态归档/下架。已有引用的素材与视频禁止直接物理删除，清理通过引用核验与延迟回收执行。
- 暂无多租户需求，不引入伪租户字段。运营权限是平台级能力，不等同于行级数据隔离。

## 主要关系

```mermaid
erDiagram
    categories ||--o{ dramas : classifies
    dramas ||--o{ episodes : contains
    upload_sessions ||--o| media_assets : source
    media_assets ||--o{ media_versions : versions
    media_versions ||--o{ media_outputs : outputs
    media_versions ||--o| transcode_jobs : processing
    media_assets ||--o{ episodes : binds
    operation_assets ||--o{ banners : image
    operation_assets ||--o{ dramas : cover
    recommendation_slots ||--o{ recommendation_items : entries
    dramas ||--o{ recommendation_items : recommended
    users ||--o{ favorites : collects
    users ||--o{ watch_progress : watches
    admin_users ||--o{ admin_user_permissions : grants
```

`episodes.active_media_version_id` 与 `media_asset_id` 使用组合外键，避免分集误引用另一原片的成片版本。发布事务仍须验证版本 `ready`、输出存在、剧目条件满足；这些跨行状态不能仅依赖普通 CHECK。

环境变量超级管理员不存入 `admin_users`。审计使用 `actor_type` 和可空 `admin_user_id`，能表达系统管理员、运营账号、创作者和系统任务，禁止伪造数据库运营账号来代替系统管理员。

## 查询与索引

剧目列表默认 `limit=20`、最大 100，当前以 UUID `id DESC` 做稳定游标；它不表示严格按创建时间排序。轮播按 `(sort_order,id)` 排序。素材/片单等有限列表上限见 [实现说明](implementation.md)，增长后补齐游标和服务端搜索。批量查关联，禁止逐行查分集/封面。

初始迁移覆盖：账号大小写无关唯一索引、剧内集号唯一、发布内容列表部分索引、有效轮播位置/排序索引、待补偿任务/事件部分索引、用户收藏/进度主键、关键外键查询索引。

索引随真实查询增补。发布前对热点 SQL 使用 `EXPLAIN (ANALYZE, BUFFERS)`，检查扫描量、排序、返回行数和锁等待。时间条件 `now()` 不能写进要求 immutable 的部分索引谓词。

播放埋点为追加型数据，不为每个事件创建大量外键和索引；先设保留期并批量写入，量大时再分区/迁出。业务表不承担无限期原始分析数据存储。

## 事务边界

| 操作             | 同一事务内                     | 事务外                           |
| ---------------- | ------------------------------ | -------------------------------- |
| 发布/下架        | 内容版本、审计、outbox         | 缓存失效、CDN 相关操作           |
| 上传核验后建任务 | 资源版本、唯一转码任务         | 队列投递，失败由扫描补投         |
| 转码完成         | 条件更新任务、版本和输出元数据 | 上传对象，先校验对象再提交成功   |
| 修改运营权限     | 权限记录、账号版本、审计       | 清理已有会话；请求仍校验权威版本 |

注册/登录的游客迁移与会话创建在同一事务；验证码消费独立提交，失败尝试不能因后续业务失败回滚。订单用账号行锁与用户/商品 advisory lock 合并并发；渠道/环境/交易号唯一，支付核验后的订单、交易、来源权益一次提交，退款撤销只影响对应来源。外部调用放事务外，未知结果用相同业务请求号补偿。

绝不持有数据库事务等待 FFmpeg、对象存储传输、CDN 或外部支付。

任务更新要验证当前状态/尝试标识，旧 Worker 不能覆盖已重跑任务的新结果。并发后台编辑使用 `WHERE id = $id AND row_version = $expected`，更新零行返回 `409`。

## 连接与超时

直连默认 `DB_POOL_MODE=direct`；Neon/PgBouncer 事务池设置 `DB_POOL_MODE=transaction`，不发送其拒绝的 `search_path`/超时启动参数。数据库包在同一事务内先 `SET LOCAL` schema、UTC、语句/锁/空闲事务超时，再执行调用方 SQL；固定的 `BEGIN` 与 `SET LOCAL` 合为一次协议往返，业务 SQL 及参数仍单独执行，禁止拼入这段初始化语句。单条 `query()` 同样领取连接、开启短事务，已有事务传入的连接不嵌套事务。5 秒服务端语句上限保持生效，客户端另设 8 秒等待上限。连接配置与托管池行为仍需真实部署验收，不能只验证不带业务配置的 `SELECT 1`。

初始建议：每个 API 实例连接池最大 10，Worker 最大 3，迁移单连接。全局预算：

```text
API 实例数 × API 池上限
+ Worker 实例数 × Worker 池上限
+ 后台维护/迁移连接
+ 运维和故障预留
< PostgreSQL 可分配连接数
```

SQL 设置连接等待、`statement_timeout`、`lock_timeout` 和 `idle_in_transaction_session_timeout`，数值根据交互查询/后台任务分开配置。数据库繁忙时拒绝新增工作或受控等待，不无限堆积 Promise。

Redis 故障时的数据库回源受 [缓存规范](cache.md) 的并发和速率上限限制。生产使用 API/Worker/支付分别使用限定表权限的 DML 账号，与迁移 DDL 账号分离；开发账号可拥有 `app` schema，不能拥有超级用户/创建数据库/创建角色权限。

## 创作者归属

`users.creator_enabled` 仅允许正式账号开通。 `dramas.creator_user_id` 引用用户且与 `creator_bound_at` 同时设置，历史内容可以保留未绑定状态。上传申请和归属修改共用剧目行锁，指标按绑定时间及剧目索引查询。详见[创作者专题](creators.md)。

[`0034_user_avatars.sql`](../packages/database/migrations/0034_user_avatars.sql) 在用户行保存一张不超过 128 KiB 的 256 × 256 WebP 和随机 `avatar_id`，便于和账号注销一起事务提交。部分唯一索引支持按头像 ID 读取。资料查询只投影 ID，图片读取再取 `bytea`。约束要求正式未注销账号的两个头像字段同时有值，替换直接覆盖旧字节。存量账号两个字段默认为空，复用现有 API 用户表权限。

## 迁移、备份和验证

- 迁移按编号排序、事务执行，用 advisory lock 防并发，用 SHA-256 检查已执行文件未被篡改。
- 默认仅接受生成的本项目数据库目标；外部/生产数据库需显式设置 `DB_MIGRATION_TARGET=external`，避免继承其他项目的环境变量误操作。
- 生产发布前从仓库根目录运行 `pnpm infra:cloud-db --migrate`。命令核对本项目保存的新加坡迁移身份，沿用同一迁移执行器核验历史摘要并应用新迁移。
- 已应用迁移不可修改。破坏性变化采用扩展 → 数据回填 → 切换 → 后续清理。
- 生产迁移和恢复先在隔离环境验证；不能对在线大表直接执行长时间阻塞 DDL。
- 已处理 outbox、终态任务和原始埋点配置有限保留期；未处理事件与仍有引用的资源不能按时间直接删除。
- 开发 Docker 卷不是备份。生产定期备份数据库并演练恢复；对象存储版本/生命周期策略单独管理。
- 新约束验证至少覆盖非法状态、重复集号、错误成片归属、重复任务和无效轮播目标。

## 商店购买数据

`0013_store_purchases.sql` 新增版本化加密商店配置、不可改绑 SKU/账号、购买意向、加密购买来源、通知 inbox 与撤销标记；扩展既有订单/交易渠道并以延迟触发器约束已付款原生订单必须有持久化来源，沿用跨表财务一致性规则。通知和确认任务带过期租约与随机令牌，失败重试不依赖 Redis。迁移不修改历史文件；受限 payments 角色新增必要读写与行锁权限，媒体 Worker 不增加商店权限。详见[商店内购](store-purchases.md)。

## 应用版本分发

`0014_app_releases.sql`、`0016_app_release_cleanup.sql` 和 `0017_app_release_retries.sql` 新增不可变安装包记录、唯一发布版本、验证租约和过期上传清理游标/尝试记录。只有 API 身份需要这些表，Worker 与支付身份不增加权限。详见 [Android 应用内更新](app-updates.md)。

## 草稿回收站

[0058](../packages/database/migrations/0058_draft_recycle_bin.sql) 增加 `dramas.archived_at` 和 `episodes.status_before_drama_archive`。数据库限制只有从未发布的草稿可以归档。随剧归档的分集保存原状态，设置 `deleted_at` 和 `offline`，不得带发布时间或已批准的定时版本。恢复只处理有原状态标记的分集，保持原集号。已单独删除的分集没有这个标记。

删除与恢复在分集列表锁和剧目行锁内执行。删除时若分集正在变更，立即返回冲突。剧目与分集版本、审计、幂等结果和缓存失效事件在同一事务提交。仅更新数据库，不回收文件。迁移沿用现有表权限，先执行并复跑 `pnpm db:migrate`，再发布 API 和两个管理站。已有归档时应保留识别归档字段的 API，避免旧版本把回收站剧目重新列入草稿。验证见 [API 集成测试](../apps/api/test/draft-archive.test.ts)和[删除与恢复草稿](creators.md#删除与恢复草稿)。

## 分集顺序

[`0021_episode_order.sql`](../packages/database/migrations/0021_episode_order.sql) 将 `(drama_id, episode_no)` 唯一约束改为在语句结束时检查，以便一条更新语句交换或移动集号。只更新标题或集号有变化的分集，并递增对应 `row_version`。应用迁移后运行 API 行为测试，验证并发追加、集号交换、版本冲突与公开详情失效。

[`0033_episode_batch_delete.sql`](../packages/database/migrations/0033_episode_batch_delete.sql) 用 `deleted_at` 标记归档。活动分集的 `deleted_episode_id` 为空，归档分集取自身 ID，唯一约束仍在每条语句结束时检查活动集号。归档记录保留原集号及外键，数据库约束要求其为 `offline`。删除、剩余集号收拢、剧目版本、审计与缓存事件一起提交，媒体文件继续遵循引用核验和延迟清理规则。先迁移再部署 API 和 Worker，迁移会重写 `episodes`，在开发库复跑迁移并验证并发追加、幂等重试、已发布内容播放撤销。

[0044_drama_cover_sets.sql](../packages/database/migrations/0044_drama_cover_sets.sql) 为剧目增加原图、榜单图、首页精选图的可空素材引用及索引，主海报沿用 `cover_asset_id`。竖版原图、主海报与榜单图作为一组，精选图可独立更新；版本化事务只修改提交的用途，兼容旧版一次绑定四个引用。榜单和主海报可指向同一份竖版素材。归档保护覆盖全部引用，历史剧目无需回填。接口、权限与验证见[封面裁剪与板块预览](cover-cropping.md)。

## 应用发布通知任务

`0045_app_release_notifications.sql`、`0046_app_release_notification_leases.sql` 为原应用版本添加按发布修订唯一的通知任务，约束状态、尝试上限、租约字段成对存在及已发送时间。版本发布与通知任务同事务提交，提供商请求在事务外进行；按到期时间索引有界领取与恢复，随机令牌阻止旧请求结算。只有 API 角色需要该表权限，沿用现有角色刷新脚本。传输与验证见[App 更新通知](app-update-notifications.md)。

## 社区支持与播放累计

[0047](../packages/database/migrations/0047_community_support.sql) 增加赠送凭证和评分。每次赠送固定消耗一个签到彩虹圈，按 UUID 顺序锁定双方用户，重新校验正式账号、创作者资格和禁止自送，随后条件扣减余额并写入凭证。与签到共用用户行锁，余额非负约束、赠送者和请求 ID 的唯一键、不可自送约束提供数据库保护。同一请求重放返回原余额快照，更换目标冲突时返回 409。赠送记录不写姓名和联系方式，注销清除余额、签到和个人评分，保留历史扣减凭证并从公开榜单排除已关闭的账号。评分主键为用户和剧目，数据库限定 1 至 10 分。

[0048](../packages/database/migrations/0048_creator_play_totals.sql) 按作品当前绑定时间汇总仍留存的历史播放。触发器在新开始事件入库时以有效播放会话的标记去重，同一会话只计一次。作品累计表只保留剧目 ID、绑定时间和总数。创作者概览 `totalPlays` 仅汇总本人当前绑定的作品，原始事件清理不减少累计值。迁移前已经清理的旧事件无法补算。首轮汇总期间短暂锁定事件写入和会话表，超时回滚，待低峰重试。

1. 受管迁移使用新加坡主库独立身份和 `verify-full`。使用已有 Vercel Neon 集成时，仅临时关联 API 的空 Development 环境，以独立前缀获取迁移配置后立即断开并复核。禁止覆盖 Production 运行配置。按[云部署规范](vercel-deployment.md)保管本机私有文件。
2. `pnpm infra:cloud-db --snapshot` 校验角色及已应用迁移的摘要，用只读一致性事务分批导出 app 表的原始 JSON 行及序列信息。AES-256-GCM 加密，读回验证认证标签和 SHA-256。备份在忽略目录中，密钥须单独保管。这是加法迁移前的数据快照，完整恢复演练仍需独立进行。
3. `pnpm infra:cloud-db --migrate` 执行并复跑确认摘要。随后 `pnpm infra:cloud-db --community-grants` 仅刷新三张新增表并复核三种受限身份。API 对赠送表只有查询和插入权限，对累计表增加更新权限，评分允许增删改查。支付和媒体角色均无新增表访问权。失败时保留原版服务，修复后重复核验再推送，不能使用运行身份建表。
4. 本地执行两次 `pnpm db:migrate`，用 [App 验收](mobile.md#手机与平板本地验收)中的社区测试核对约束和接口。无需客户端迁移配置。

## CP 榜与剧目角色

[0054](../packages/database/migrations/0054_cast_related_dramas.sql) 给 `drama_cast` 增加 `introduction`，旧 `actor_name` 改为可空并保留存量值。编辑角色按所属剧及原 ID 更新，不再写入演员名。新表 `cast_related_dramas` 用组合外键绑定来源剧和角色，按角色约束目标剧唯一、顺序唯一且在 0 到 9 之间，禁止自关联。删除角色或目标剧会级联清理对应关联。下架只影响可见性。

部署前沿用上面的生产数据库快照流程。藕吧使用 `pnpm infra:cloud-db --brand ouba --snapshot`，在校验独立项目与主机后将快照保存在该品牌目录，后续迁移和授权也需加上 `--brand ouba`。迁移到 0054 并复跑后执行 `pnpm infra:cloud-db --cp-grants`。仅 API 身份可增删改查角色，关联表只允许查询、插入和删除。月榜分数允许更新，投票、调分流水和结算结果只允许查询与追加。验证支付和媒体身份及 PUBLIC 均无新增权限后再发布 API 和两端编辑器。旧编辑器提交的演员名会被新接口拒绝，切换时需刷新页面。业务约束见 [CP 榜](cp-rankings.md)。

## 交流群、创作者背景和动态

0051 和 0052 是加法迁移。生产环境先按上述流程执行加密快照、校验并复跑迁移，再运行 `pnpm infra:cloud-db --publication-grants`。仅 API 可读写这五张表。交流群只需查询与更新，背景可替换和删除，动态及评论通过状态更新，点赞可新增或删除。脚本逐表检查 API、Worker、支付和 PUBLIC 的权限。校验失败时事务回滚，修复后再部署 API。上线后检查交流群配置、创作者主页、动态和守护榜。
