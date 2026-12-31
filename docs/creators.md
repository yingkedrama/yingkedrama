# 创作者账号、作品归属与数据

分集副标题、单集图片、定时、付费试看和上传期间切换栏目见[分集发布与试看](feedback-2026-12-30.md)。

## 范围

运营后台负责开通创作者身份，并为历史剧目设置归属。创作者用同一个正式账号访问独立 Next.js 网页平台或 App「我的 → 创作者中心」。网页「数据概览」跨本人作品汇总销售和观看数据，「我的作品」按作品展示净销售额、播放、观看人数、追剧和周期变化。「剧目管理」用于维护本人剧目资料、封面、分集视频和付费规则。创作者实得分成、结算单与提现需业务规则确认后实施。

App 与用户网页版的创作者中心每次显示时读取创作者主页接口，顶部显示当前账号昵称。可从中心打开「账号与安全」，保存新昵称后返回，核对顶部和公开主页显示的名称一致。

## 运营流程

1. 创作者通过邮箱注册并登录 App，从「账号与安全」复制用户 ID。
2. 有 `users:write` 权限的运营人员在「用户管理」按完整邮箱、昵称或用户 ID 查找账号，核对 ID 后开通创作者身份。该操作写入审计，身份变更在下一次受保护请求中生效。
3. 有 `content:write` 权限的运营人员在新建或编辑剧目时查找并选择账号。分集继承剧目归属，上传页显示绑定账号。原片上传申请由 Hono 校验归属，缺少绑定返回 `CREATOR_BINDING_REQUIRED`。图片素材上传不涉及剧目归属。
4. 首次提交原片上传申请后，或已发布的历史剧目完成首次绑定后，归属锁定。锁定后变更返回 `CREATOR_BINDING_LOCKED`。上传申请与绑定变更通过同一剧目行锁串行，绑定变更与审计同事务；旧表单版本冲突时应刷新后重试。

历史作品由运营核对后逐部绑定，迁移不推断归属。关闭创作者身份、禁用或注销账号会停止创作者数据访问，作品归属保留。恢复创作者身份后，账号可再次查看已绑定作品。

## 网页剧目管理

1. 用已开通的创作者账号登录，在侧栏进入「剧目管理」。列表每页 12 部，按作品 ID 游标分页。选择现有作品，或填写剧目名称、简介并从平台已启用的题材中选择后创建草稿。新草稿自动绑定登录账号，连载状态默认「连载中」。
2. 在「封面裁剪与预览」分别上传 3:4 常规竖图和可选的 4:3 精选横图（JPG、PNG、WebP，每张最多 3 MiB）。常规竖图用于首页、主海报、榜单与缩略图。比例正确时可直接确认，或点「调整裁剪」。两个入口分别预览和保存，更换一张不会替换另一张。详见[封面裁剪与板块预览](cover-cropping.md)。连载状态等资料仍由「保存剧目资料」提交。修改已发布剧目的资料会更新公开展示，已发布剧目必须保留可用封面。服务端用行版本检测并发编辑，冲突后刷新再处理。
3. 在剧目资料添加角色，只需填写角色名。可补充简介和官方人设图，点「选择剧目」搜索并关联本人其他作品。默认显示已上架作品，切换至「全部状态」可查看草稿、待验收和已下架作品。调整角色顺序后保存，观众可在角色介绍里打开已上架的关联剧。CP 名和专用榜图兼容既有配置，参榜状态、双角色及月度计分见 [CP 榜专题](cp-rankings.md)。
4. 在「分集与视频」选择「批量上传」，每批最多选择或拖入 50 个 MP4 或 MOV，单集上限为 900 MB（900,000,000 字节），网页和 API 均校验。默认按[文件名和集号规则](media-pipeline.md#批量上传分集匹配)定位本剧已有分集或新建对应集号。可切换到「按上传顺序追加」，用上移、下移调整集号，也可修改新分集标题和移除文件。逐集上传、核验并显示转码状态。临时中断按上传协议自动恢复，可在窗口中重试失败项。确认结果未知时用同一幂等键重试；关闭窗口后可从匹配到的分集行重新上传。
5. 成片由运营后台验收发布。替换原片会生成待验收版本，已发布分集继续使用当前成片。分集行的「当前原片」显示最新已提交原片的文件名，优先取待处理版本，未替换时取当前原片；分集标题独立保留。详情分集新增可选 `sourceFilename`，无原片时为空，不增加上传或跨剧目读取权限。运营打回视频后，所属创作者可以在分集行查看原因并重新上传。整剧下架时，创作者仍可维护剧目和上传，重新上架由运营操作。见[验收与发布](media-pipeline.md#验收与发布)。

Hono 仅接受创作者网页会话访问管理接口，每次查验身份与剧目归属。分片签发和上传完成同样校验创作者、剧目及分集，封面只能应用到上传时指定的剧目。签发的直传 URL 绑定指定对象及字节数，使用网关时还逐请求检查会话撤销及来源。创作者写操作以本人身份记录到审计表。统计接口仍可供 App 使用。

## 删除与恢复草稿

在「剧目管理」列表或详情点「删除草稿」，核对剧名和分集数再确认。创作者只能删除本人从未发布的草稿。草稿和分集一起移入运营回收站，从作品列表、概览、报表和验收队列中移除。视频、封面、角色、CP 设置和作品归属保留。恢复后仍是草稿，原来单独删除的分集保持删除。

- 创作者使用 `POST /api/v1/creator/studio/dramas/:id/archive`。未开通创作者返回 403，访问别人的剧目返回 404。创作者端不提供恢复接口。
- 有 `content:write` 权限的运营使用 `POST /admin/api/v1/dramas/:id/archive` 或 `POST /admin/api/v1/dramas/:id/recover`。在「剧集管理 → 草稿回收站」可按名称和题材查询后恢复。列表 `GET /admin/api/v1/dramas` 的 `view` 默认是 `active`，取 `recycle` 只列已删除草稿。回收站同样校验编辑权限。
- 两项操作都传 `Idempotency-Key` 和 `{ rowVersion, episodeCount }`，成功返回 `{ id, rowVersion }`。网络重试沿用同一键。版本或分集数变化返回 409，刷新后重新确认。
- 有发布、订单或打榜记录的剧目不能删除。已批准定时发布、待审报价、有效视频上传、进行中转码或付费切换会阻止删除。按提示处理对应任务再试。

验证时以两个创作者、只读运营和有编辑权限的运营分别测试删除与恢复，同时核对原集号和[后台 CP 列表](cp-rankings.md)。数据库约束及部署见[草稿回收站](database.md#草稿回收站)。

## 设置剧目付费

在「剧目管理」打开自己的作品，进入「剧目付费设置」。填写付费起始集、单集统一价和整剧买断价。例如起始集填 11，第 1–10 集可免费试看，第 11 集起可单集购买或买断整剧。后续新增分集按集号自动应用。也可以提交全剧免费观看。

提交后在同一页面查看申请状态与驳回原因。运营审核通过后才生效，待审时可撤回重提。已生效的规则会回填表单，用于后续修改。流程和权限见[购买专题](commerce.md#创作者报价与运营审核)。

## 统计口径

| 指标         | 计算来源                                                                                                                             |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| 本期净销售额 | 归属绑定后创建、在所选周期内已核验入账的单集和整剧真实交易。按原支付币种汇总，扣除已确认的全额退款；金额使用最小货币单位整数字符串。 |
| 播放次数     | 所选周期内且绑定后收到的开播事件，按播放会话去重。                                                                                   |
| 观看人数     | 同一批开播事件按用户 ID 去重，包含游客设备身份。                                                                                     |
| 累计追剧     | 绑定后新增且仍在追剧列表中的记录数。                                                                                                 |
| 周期变化     | 最近 7 或 30 天与前一个等长周期的次数、人数差。绑定时间未覆盖完整上期时展示提示。                                                    |

周期使用服务端时间，每天按连续 24 小时计算。网页净销售额图表按币种切换，每根柱表示截至标示日期的一个 24 小时区间。全额退款会回扣原交易所在周期的净销售额。净销售额尚未扣除渠道费用、税费或平台分成。作品统计是汇总值，响应不含观众身份或订单明细。

概览按所选周期播放次数展示前三部作品，同播放量按作品 ID 排序。所有作品均覆盖上期时，概览显示上期对比；单部作品按各自的绑定时间判断。上期播放量为零时展示次数变化，有可比较的基数时展示百分比。「我的作品」按作品 ID 游标分页，显示已创建分集总数并提供管理入口。待上传的分集也计入已建集数。

媒体 Worker 保留 60 天播放事件以覆盖连续两期 30 天窗口。上线时同步更新 Worker 与 API，再开通创作者并绑定剧目。

## 导出 Excel 报表

创作者网页登录后在「数据概览」或「我的作品」选择最近 7 天或 30 天，点击「导出数据」。工作台按需加载固定版本的 `write-excel-file`，在浏览器生成一个 `.xlsx` 文件，服务端不保存导出文件。

- 「数据总览」列出起止时间、浏览器时区、作品数、播放次数、跨作品去重的观看人数、累计追剧与各币种净销售额。
- 「作品明细」包含所有绑定作品，即使从列表第二页导出也覆盖完整范围。每部剧一行，含剧名、题材、已建集数、统计指标、播放环比、观看人数变化和剧目 ID。绑定时间不够时标注上期数据不完整。剧名和题材按文本写入。
- 「每日销售」按连续 24 小时给出每段起止时间与分币种净销售额。金额遵循上文统计口径，未计入创作者分成。超出 Excel 15 位有效数字的金额写成十进制文本以保留精度。

同源 `GET /api/creator/export?days=7` 调用 `GET /api/v1/creator/export`。Hono 只接受创作者网页会话，仅接受 `days=7|30`，默认 7。归属来自登录身份，每账号每分钟最多 6 次，每实例最多同时处理 2 次导出。只读可重复读事务内复用概览和作品查询，按作品 ID 游标每批 200 部，汇总和明细共用同一时间与快照。返回 `CreatorExport` 的 `overview` 和 `works`，不含封面、观众身份或订单信息，禁止共享缓存。无作品时页面展示空态，接口返回 `404 NO_WORKS`。数据不完整时终止下载，失败可重新导出。会话或权限失效时回到登录页。

## 接口与数据

| 接口                                                                                                                         | 访问条件                                                                                                                                                                      |
| ---------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /admin/api/v1/commerce/users?q=&cursor=`                                                                                | `users:write`，搜索正式账号                                                                                                                                                   |
| `PUT /admin/api/v1/commerce/users/:id/creator`                                                                               | `users:write`，请求体 `{ enabled: boolean }`                                                                                                                                  |
| `GET /admin/api/v1/creators?q=&cursor=`                                                                                      | `content:write`，搜索已开通且正常使用的账号                                                                                                                                   |
| `POST /admin/api/v1/dramas`、`PATCH /admin/api/v1/dramas/:id`                                                                | `content:write`，接受可选的 `creatorUserId`                                                                                                                                   |
| `GET /api/v1/creator/works?days=7&cursor=`                                                                                   | 正式或创作者网页 Bearer 会话，返回本人作品、题材、分集数、短期封面 URL 和绑定总数，每页 10 部                                                                                 |
| `GET /api/v1/creator/overview?days=7`                                                                                        | 正式或创作者网页 Bearer 会话，返回汇总、分日净销售额、上期汇总及播放排行，观看人数跨作品去重                                                                                  |
| `GET /api/v1/creator/export?days=7`                                                                                          | 创作者网页会话，返回本人所有作品的报表数据，支持最近 7 天或 30 天                                                                                                             |
| `GET /api/v1/creator/web/session`、`POST /api/v1/creator/web/logout`                                                         | 查验或撤销当前网页会话                                                                                                                                                        |
| `POST /api/v1/creator/web/avatar`                                                                                            | 创作者网页会话上传本人头像，与 App 共用资料，返回 `{ avatarId }`                                                                                                              |
| `GET /api/v1/creator/studio/categories`                                                                                      | 创作者网页会话，读取已启用题材                                                                                                                                                |
| `GET /api/v1/creator/studio/dramas?q=&status=&cursor=`、`POST /api/v1/creator/studio/dramas`                                 | 查询本人剧目可选传 `status`（`published`、`draft`、`review`、`offline`），省略查全部。创建草稿可传 `seriesStatus`，默认 `ongoing`                                             |
| `GET /api/v1/creator/studio/dramas/:id/covers/:slot`                                                                         | 创作者网页会话，重新签发本人剧目当前位置的图片地址，支持 `poster`、`ranking`、`featured`、`cp` 和 `source`                                                                    |
| `POST /api/v1/creator/studio/dramas/:id/covers`                                                                              | 本人剧目常规封面和精选封面独立保存，精确尺寸、版本与幂等校验                                                                                                                  |
| `GET` / `PATCH /api/v1/creator/studio/dramas/:id`                                                                            | 本人剧目详情、分集状态及资料更新，`PATCH` 可传 `seriesStatus`、`cpName` 和 `cpCoverAssetId`。省略时保留，详情返回 CP 图片预览地址及角色资料，`PATCH` 传 `cast` 可更新角色配置 |
| `POST /api/v1/creator/studio/dramas/:id/episodes`                                                                            | 向本人剧目追加分集                                                                                                                                                            |
| `POST /api/v1/creator/studio/dramas/:id/episodes/batch`                                                                      | 本人剧目批量匹配或追加分集，需 `Idempotency-Key`，请求和响应见[接口契约](implementation.md#接口契约)                                                                          |
| `GET /api/v1/creator/studio/dramas/:id/pricing?cursor=`                                                                      | 本人剧目的统一付费规则、当前商品、分集观看规则及历史，每页 20 条                                                                                                              |
| `POST /api/v1/creator/studio/dramas/:id/pricing`                                                                             | 提交本人剧目的统一付费规则申请，需 UUID `Idempotency-Key`                                                                                                                     |
| `POST /api/v1/creator/studio/dramas/:id/pricing/:quoteId/withdraw`                                                           | 本人撤回待审申请，需 UUID `Idempotency-Key`，重复撤回返回成功                                                                                                                 |
| `POST /api/v1/creator/studio/dramas/:id/uploads`、`GET …/uploads/:uploadId/parts/:part`、`POST …/uploads/:uploadId/complete` | 本人剧目的上传申请、分片签发及完成核验                                                                                                                                        |

账号接口返回 `creatorEnabled`，用于 App 显示入口。创作者接口再次核验服务端身份，使用限流、实例并发预算和 `no-store`。创作者 ID 与绑定时间由 [0009_creators.sql](../packages/database/migrations/0009_creators.sql) 存在 PostgreSQL，公开剧目接口不返回归属数据。

## 独立网页运行与部署

在仓库根目录分别运行 `pnpm dev:api` 和 `pnpm dev:creator`，访问 `http://localhost:3001`。在运营后台的「用户管理」开通身份后，用账号邮箱及密码登录网页。App 支持邮箱注册、绑定及找回密码。验证码投递故障使用服务端错误提示，见[用户账号](user-auth.md)。

浏览器调用 `/api/creator/{login,session,avatar,overview,works,export,logout}` 与 `/api/creator/studio/*`。BFF 将登录结果写入域名专用 HttpOnly Cookie，HTTPS 下启用 Secure、使用 SameSite=Lax，并校验 POST 和 PATCH 的 Origin。网页会话绝对 12 小时，占用账号的一个登录设备名额，过期后重新登录。Hono 使用该网页凭证校验管理接口，退出仅撤销当前网页会话。账号禁用、密码重置、退出全部设备和注销沿用现有会话撤销机制。工作台的请求与响应均不共享缓存。

顶部「更换头像」使用同源 `POST /api/creator/avatar`，由 BFF 检查 Origin 和会话 Cookie，再转发给 Hono。登录与会话返回 `avatarId`，工作台通过 `GET /api/creator/avatar?id=<uuid>` 读取图片。格式、上限、跨端同步与注销行为见[更换头像](user-auth.md#更换头像)。

- `pnpm build:creator` 生成独立 Next.js standalone 产物，`pnpm start:creator` 在本机启动该产物，默认监听 `localhost:3001`。
- 两站共用[原片直传协议](media-pipeline.md#上传协议)，新 Blob 会话一次直传整集。断线恢复沿用原会话和幂等键，服务端确认原片缺失后才重新签名并重传。
- 生产为创作者平台配置独立 HTTPS 域名，并设置精确的 `CREATOR_WEB_ORIGIN`。其服务端上游使用 `CREATOR_API_INTERNAL_URL`，可复用已有 `API_INTERNAL_URL`。两端使用同一个网关秘密。Vercel 将 `apps/creator` 作为单独项目根目录，配置 HTTPS API origin、`GATEWAY_AUTH_SECRET` 和上述公开 origin。
- 在创作者站和 API 设置相同的 `UPLOAD_RELAY_PUBLIC_BASE_URL`，并在创作者站、API、网关设置相同的 `CREATOR_WEB_ORIGIN`。生产试点原片直传时，在创作者站设置与 API 相同的 `S3_PUBLIC_ENDPOINT`，并在 API 设置 `DIRECT_VIDEO_UPLOAD=creator` 或 `both`。原片桶保持私有，CORS 精确放行主站 Origin 及 PUT，并暴露 ETag。单集和批量上传共用分片接口。开发环境更新 Compose 后运行 `pnpm infra:up` 和 `pnpm infra:env`，刷新 MinIO 的 Origin 规则及本地映射端口。启用前验收见[生产直传试点](vercel-deployment.md#neon-原片直传试点)。
- 网页封面使用 API 签发的短期图片地址。创作者服务的 `MEDIA_PUBLIC_BASE_URL` 应与 API 相同，未使用媒体网关的本地环境沿用 `S3_PUBLIC_ENDPOINT`。图片限制与恢复流程见[封面加载与重试](cover-cropping.md#创作者封面加载与重试)。
- 当前生产入口为 `https://hulaquan.tv`，`www.hulaquan.tv`、`creator.hulaquan.tv` 和旧 Vercel 默认域名重定向到该入口；`CREATOR_WEB_ORIGIN` 必须使用主入口，避免 Origin 拒绝与 Cookie 分散。2026-12-01 已通过网页会话、作品/概览、身份停用与退出撤销验收；自有域名切换记录与存储限制见[部署记录](vercel-deployment.md)。
- 自建 HTTPS 入口只将已认证的网关请求送进 standalone 服务，覆盖外部传入的 `X-Gateway-Secret` 与 `X-Forwarded-For`。Hono 在接收转发地址时核验网关秘密与可信代理网段。配置详见[安全部署](security-deployment.md)。现有业务 Compose 继续提供现有服务，创作者站按独立进程部署。

## 验证

导出分别验证 7 天与 30 天、跨页、退款、多币种、空作品、跨账号和撤权。浏览器打开下载的文件，确认三个工作表的汇总与明细采用同一时间段。接口回归覆盖 `test/creator-export.test.ts` 和 `test/creators.test.ts`，工作簿及代理测试随 `pnpm --filter @shortvideo/creator test` 运行。

在隔离开发库运行 `pnpm db:migrate`、`pnpm build:creator`、`pnpm typecheck`、`pnpm test` 和 `pnpm check`。用两个已开通账号核对网页访问范围，验证邮箱凭证、退出撤销、跨作品观看人去重、后台上传校验、测试交易、历史订单和退款汇总。网页登录后创建剧目、选择题材并更换封面，批量追加分集、调整顺序并上传短视频至转码完成。按[媒体流水线](media-pipeline.md)验证大文件分片中断后只重传未确认分片，整文件直传中断后先核验再决定是否重传，批量中的已完成分集保持原状态。核对自动恢复用完后可重试该集，以及重复提交创建请求只生成一批分集。核对第二个账号无法读取、编辑、完成上传或引用第一个账号的封面，撤销会话后原网关凭证应拒绝。手机号接口停用行为与邮件流程分别通过接口测试验证。原生 App 验收见[运行与验收](mobile.md)。

## 主页背景与动态

发布前先执行数据库迁移 0052，再部署 API、创作者工作台、管理后台和客户端。原有作品与赠送记录无需转换。

- 在「主页与动态」上传 JPG、PNG 或 WebP（最大 3 MB）。服务端按 1179 × 909 居中裁切并转为 WebP。通过 `/api/v1/creator/studio/background` 查询、上传或清除。清除后主页回退到作品封面。
- 通过 `/api/v1/creator/studio/publications` 发布 1 至 1000 字动态。仅可关联本人已发布且有已发布分集的剧目，指定集数时该集也须已发布。重试发布沿用同一个 Idempotency-Key。修改或软删除须提交当前 revision，冲突时刷新列表再操作。
- 新客户端通过 `/api/v1/community/creators/:id/timeline` 合并手动动态和剧集更新。旧版 updates 仅含剧集更新。手动动态的 comments 和 like 位于 `/api/v1/community/publications/:id` 下。剧集更新沿用分集评论和剧目点赞。
- 管理后台「社区内容管理」需要 `community:moderate` 权限。动态与评论可分别隐藏或恢复，写入审计记录。隐藏动态期间评论一并不可公开访问，恢复动态后仍保留单条评论审核状态。
- 验收时分别检查背景上传与回退、动态发布编辑删除、评论点赞、两类审核及守护榜赠送确认。数据库回滚测试见 `apps/api/test/publications.test.ts`。浏览器模拟赠送仅验证界面，实际扣减另需在测试环境核对流水。
