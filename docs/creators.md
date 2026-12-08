# 创作者账号、作品归属与数据

## 范围

运营后台负责开通创作者身份，并为历史剧目设置归属。创作者用同一个正式账号访问独立 Next.js 网页平台或 App「我的 → 创作者中心」。网页「数据概览」跨本人作品汇总销售和观看数据，「我的作品」按作品展示净销售额、播放、观看人数、追剧和周期变化。「剧目管理」用于维护本人剧目资料、封面、分集视频和商品报价。创作者实得分成、结算单与提现需业务规则确认后实施。

## 运营流程

1. 创作者通过邮箱注册并登录 App，从「账号与安全」复制用户 ID。
2. 有 `users:write` 权限的运营人员在「用户管理」按完整昵称或用户 ID 查找账号，核对 ID 后开通创作者身份。该操作写入审计，身份变更在下一次受保护请求中生效。
3. 有 `content:write` 权限的运营人员在新建或编辑剧目时查找并选择账号。分集继承剧目归属，上传页显示绑定账号。原片上传申请由 Hono 校验归属，缺少绑定返回 `CREATOR_BINDING_REQUIRED`。图片素材上传不涉及剧目归属。
4. 首次提交原片上传申请后，或已发布的历史剧目完成首次绑定后，归属锁定。锁定后变更返回 `CREATOR_BINDING_LOCKED`。上传申请与绑定变更通过同一剧目行锁串行，绑定变更与审计同事务；旧表单版本冲突时应刷新后重试。

历史作品由运营核对后逐部绑定，迁移不推断归属。关闭创作者身份、禁用或注销账号会停止创作者数据访问，作品归属保留。恢复创作者身份后，账号可再次查看已绑定作品。

## 网页剧目管理

1. 用已开通的创作者账号登录，在侧栏进入「剧目管理」。列表每页 12 部，按作品 ID 游标分页。选择现有作品，或填写剧目名称、简介并从平台已启用的题材中选择后创建草稿。新草稿自动绑定登录账号，连载状态默认「连载中」。
2. 在「剧目资料」选择「连载中」或「已完结」，并可上传 JPG、PNG 或 WebP。点击「保存剧目资料」保存状态并应用新封面。已发布剧目的连载状态会更新到 App 展示。直传和标准网关模式上限为 20 MiB，3 MiB 网关模式需将封面压缩到 3 MiB。修改已发布剧目的资料会更新公开展示，已发布剧目必须保留可用封面。服务端用行版本检测并发编辑，冲突后刷新再处理。
3. 在剧目资料填写「CP 名称」和选择「CP 榜图片」，点击「保存剧目资料」后生效。CP 名称最多 80 字，留空移除榜单条目。专用图片可替换或改回剧目封面，格式与上传上限同剧目封面。图片限本人为本剧上传的可用素材，已有运营配置可保留。已发布剧目参与 [CP 榜](hulahoop.md#2026-12-06-页面与活动)。
4. 在「分集与视频」选择「批量上传」，每批最多选择或拖入 50 个 MP4 或 MOV，单集上限为 900 MB（900,000,000 字节），网页和 API 均校验。文件按文件名自然排序，确认前可修改标题、调整顺序或移除。Hono 在同一事务内追加分集，集号接续当前最大集号，剧内最多 500 集。同一剧目管理页面一次仅传一集，批量按顺序逐集上传和核验。完成一集后保留「已提交转码」状态。启用 Blob 整文件直传时，网络中断、限流或服务暂时不可用会自动恢复，最多追加两轮。已收到成功 PUT 响应时，仅重试核验。需要重新发送原片时显示「重新上传」。可在当前窗口重试失败项，创建结果未知时用同一幂等键重试。关闭窗口后可从已创建的分集行重新上传。上传完成后可查看转码、待运营验收和失败状态。
5. 成片沿用运营后台验收发布，替换原片会生成待验收候选版本。已发布分集继续播放当前成片，验收发布后切换版本。

Hono 仅接受创作者网页会话访问管理接口，每次查验身份与剧目归属。分片签发和上传完成同样校验创作者、剧目及分集，封面只能应用到上传时指定的剧目。签发的直传 URL 绑定指定对象及字节数，使用网关时还逐请求检查会话撤销及来源。创作者写操作以本人身份记录到审计表。统计接口仍可供 App 使用。

## 提交商品报价

在「剧目管理」打开自己的作品，进入「商品与报价」，选择整剧或单集，填写金额、币种和审核后的售卖状态。启用单集售卖的申请获批后，该集同时设为付费观看。提交停用状态的单集定价时可指定观看规则。已有商品可单独申请启用或停用售卖。

提交后在同一页面查看申请记录和驳回原因。每个商品同时保留一条待审核申请，创作者可撤回并重新提交。已经通过的申请可以通过新报价调整价格，或提交停用申请。运营审核通过后才应用新设置，流程和权限见[购买专题](commerce.md#创作者报价与运营审核)。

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

## 接口与数据

| 接口                                                                                                                         | 访问条件                                                                                                                          |
| ---------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `GET /admin/api/v1/commerce/users?q=&cursor=`                                                                                | `users:write`，搜索正式账号                                                                                                       |
| `PUT /admin/api/v1/commerce/users/:id/creator`                                                                               | `users:write`，请求体 `{ enabled: boolean }`                                                                                      |
| `GET /admin/api/v1/creators?q=&cursor=`                                                                                      | `content:write`，搜索已开通且正常使用的账号                                                                                       |
| `POST /admin/api/v1/dramas`、`PATCH /admin/api/v1/dramas/:id`                                                                | `content:write`，接受可选的 `creatorUserId`                                                                                       |
| `GET /api/v1/creator/works?days=7&cursor=`                                                                                   | 正式或创作者网页 Bearer 会话，返回本人作品、题材、分集数、短期封面 URL 和绑定总数，每页 10 部                                     |
| `GET /api/v1/creator/overview?days=7`                                                                                        | 正式或创作者网页 Bearer 会话，返回汇总、分日净销售额、上期汇总及播放排行，观看人数跨作品去重                                      |
| `GET /api/v1/creator/web/session`、`POST /api/v1/creator/web/logout`                                                         | 查验或撤销当前网页会话                                                                                                            |
| `POST /api/v1/creator/web/avatar`                                                                                            | 创作者网页会话上传本人头像，与 App 共用资料，返回 `{ avatarId }`                                                                  |
| `GET /api/v1/creator/studio/categories`                                                                                      | 创作者网页会话，读取已启用题材                                                                                                    |
| `GET /api/v1/creator/studio/dramas?cursor=`、`POST /api/v1/creator/studio/dramas`                                            | 本人剧目列表及创建草稿，可传 `seriesStatus`，省略时为 `ongoing`                                                                   |
| `GET` / `PATCH /api/v1/creator/studio/dramas/:id`                                                                            | 本人剧目详情、分集状态及资料更新，`PATCH` 可传 `seriesStatus`、`cpName` 和 `cpCoverAssetId`。省略时保留，详情返回 CP 图片预览地址 |
| `POST /api/v1/creator/studio/dramas/:id/episodes`                                                                            | 向本人剧目追加分集                                                                                                                |
| `POST /api/v1/creator/studio/dramas/:id/episodes/batch`                                                                      | 本人剧目批量追加分集，需 `Idempotency-Key`，请求 `{ titles: string[] }`，按提交顺序返回 `{ episodes: [{ id, episodeNo }] }`       |
| `GET /api/v1/creator/studio/dramas/:id/pricing?cursor=`                                                                      | 本人剧目的当前商品、分集观看规则和报价历史，历史每页 20 条                                                                        |
| `POST /api/v1/creator/studio/dramas/:id/pricing`                                                                             | 本人剧目提交报价或启停售卖申请，需 UUID `Idempotency-Key`                                                                         |
| `POST /api/v1/creator/studio/dramas/:id/pricing/:quoteId/withdraw`                                                           | 本人撤回待审申请，需 UUID `Idempotency-Key`，重复撤回返回成功                                                                     |
| `POST /api/v1/creator/studio/dramas/:id/uploads`、`GET …/uploads/:uploadId/parts/:part`、`POST …/uploads/:uploadId/complete` | 本人剧目的上传申请、分片签发及完成核验                                                                                            |

账号接口返回 `creatorEnabled`，用于 App 显示入口。创作者接口再次核验服务端身份，使用限流、实例并发预算和 `no-store`。创作者 ID 与绑定时间由 [0009_creators.sql](../packages/database/migrations/0009_creators.sql) 存在 PostgreSQL，公开剧目接口不返回归属数据。

## 独立网页运行与部署

在仓库根目录分别运行 `pnpm dev:api` 和 `pnpm dev:creator`，访问 `http://localhost:3001`。在运营后台的「用户管理」开通身份后，用账号邮箱及密码登录网页。App 支持邮箱注册、绑定及找回密码。验证码投递故障使用服务端错误提示，见[用户账号](user-auth.md)。

浏览器调用 `/api/creator/{login,challenge,phone,session,overview,works,logout}` 与 `/api/creator/studio/*`。BFF 将登录结果写入域名专用 HttpOnly Cookie，HTTPS 下启用 Secure、使用 SameSite=Lax，并校验 POST 和 PATCH 的 Origin。网页会话绝对 12 小时，占用账号的一个登录设备名额，过期后重新登录。Hono 使用该网页凭证校验管理接口，退出仅撤销当前网页会话。账号禁用、密码重置、退出全部设备和注销沿用现有会话撤销机制。工作台的请求与响应均不共享缓存。

顶部「更换头像」使用同源 `POST /api/creator/avatar`，由 BFF 检查 Origin 和会话 Cookie，再转发给 Hono。登录与会话返回 `avatarId`，工作台通过 `GET /api/creator/avatar?id=<uuid>` 读取图片。格式、上限、跨端同步与注销行为见[更换头像](user-auth.md#更换头像)。

- `pnpm build:creator` 生成独立 Next.js standalone 产物，`pnpm start:creator` 在本机启动该产物，默认监听 `localhost:3001`。
- 两站共用[原片直传协议](media-pipeline.md#上传协议)，新 Blob 会话一次直传整集。断线恢复沿用原会话和幂等键，服务端确认原片缺失后才重新签名并重传。
- 生产为创作者平台配置独立 HTTPS 域名，并设置精确的 `CREATOR_WEB_ORIGIN`。其服务端上游使用 `CREATOR_API_INTERNAL_URL`，可复用已有 `API_INTERNAL_URL`。两端使用同一个网关秘密。Vercel 将 `apps/creator` 作为单独项目根目录，配置 HTTPS API origin、`GATEWAY_AUTH_SECRET` 和上述公开 origin。
- 在创作者站和 API 设置相同的 `UPLOAD_RELAY_PUBLIC_BASE_URL`，并在创作者站、API、网关设置相同的 `CREATOR_WEB_ORIGIN`。生产试点原片直传时，在创作者站设置与 API 相同的 `S3_PUBLIC_ENDPOINT`，并在 API 设置 `DIRECT_VIDEO_UPLOAD=creator` 或 `both`。原片桶保持私有，CORS 精确放行主站 Origin 及 PUT，并暴露 ETag。单集和批量上传共用分片接口。开发环境更新 Compose 后运行 `pnpm infra:up` 和 `pnpm infra:env`，刷新 MinIO 的 Origin 规则及本地映射端口。启用前验收见[生产直传试点](vercel-deployment.md#neon-原片直传试点)。
- 网页封面使用 API 签发的短期图片地址。创作者服务的 `MEDIA_PUBLIC_BASE_URL` 应与 API 相同，未使用媒体网关的本地环境沿用 `S3_PUBLIC_ENDPOINT`。浏览器只允许加载配置来源的封面，图片缺失、过期或加载失败时显示占位内容。
- 当前生产入口为 `https://hulaquan.tv`，`www.hulaquan.tv`、`creator.hulaquan.tv` 和旧 Vercel 默认域名重定向到该入口；`CREATOR_WEB_ORIGIN` 必须使用主入口，避免 Origin 拒绝与 Cookie 分散。2026-12-01 已通过网页会话、作品/概览、身份停用与退出撤销验收；自有域名切换记录与存储限制见[部署记录](vercel-deployment.md)。
- 自建 HTTPS 入口只将已认证的网关请求送进 standalone 服务，覆盖外部传入的 `X-Gateway-Secret` 与 `X-Forwarded-For`。Hono 在接收转发地址时核验网关秘密与可信代理网段。配置详见[安全部署](security-deployment.md)。现有业务 Compose 继续提供现有服务，创作者站按独立进程部署。

## 验证

在隔离开发库运行 `pnpm db:migrate`、`pnpm build:creator`、`pnpm typecheck`、`pnpm test` 和 `pnpm check`。用两个已开通账号核对网页访问范围，验证邮箱凭证、退出撤销、跨作品观看人去重、后台上传校验、测试交易、历史订单和退款汇总。网页登录后创建剧目、选择题材并更换封面，批量追加分集、调整顺序并上传短视频至转码完成。验证整文件直传中断后会先核验再决定是否重传，批量中的已完成分集保持原状态。核对自动恢复用完后可重试该集，以及重复提交创建请求只生成一批分集。核对第二个账号无法读取、编辑、完成上传或引用第一个账号的封面，撤销会话后原网关凭证应拒绝。手机号接口停用行为与邮件流程分别通过接口测试验证。原生 App 验收见[运行与验收](mobile.md)。
