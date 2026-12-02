# 创作者账号、作品归属与数据

## 范围

运营后台负责开通创作者身份和绑定剧目。创作者用同一个正式账号访问独立 Next.js 网页平台或 App「我的 → 创作者中心」。网页「数据概览」跨本人作品汇总销售和观看数据，「我的作品」按作品展示净销售额、播放、观看人数、追剧和周期变化。创作者实得分成、结算单与提现需业务规则确认后实施。

## 运营流程

1. 创作者通过邮箱或手机号注册并登录 App，从「账号与安全」复制用户 ID。
2. 有 `users:write` 权限的运营人员在「用户管理」按完整昵称或用户 ID 查找账号，核对 ID 后开通创作者身份。该操作写入审计，身份变更在下一次受保护请求中生效。
3. 有 `content:write` 权限的运营人员在新建或编辑剧目时查找并选择账号。分集继承剧目归属，上传页显示绑定账号。原片上传申请由 Hono 校验归属，缺少绑定返回 `CREATOR_BINDING_REQUIRED`。图片素材上传不涉及剧目归属。
4. 首次提交原片上传申请后，或已发布的历史剧目完成首次绑定后，归属锁定。锁定后变更返回 `CREATOR_BINDING_LOCKED`。上传申请与绑定变更通过同一剧目行锁串行，绑定变更与审计同事务；旧表单版本冲突时应刷新后重试。

历史作品由运营核对后逐部绑定，迁移不推断归属。关闭创作者身份、禁用或注销账号会停止创作者数据访问，作品归属保留。恢复创作者身份后，账号可再次查看已绑定作品。

## 统计口径

| 指标         | 计算来源                                                                                                                             |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| 本期净销售额 | 归属绑定后创建、在所选周期内已核验入账的单集和整剧真实交易。按原支付币种汇总，扣除已确认的全额退款；金额使用最小货币单位整数字符串。 |
| 播放次数     | 所选周期内且绑定后收到的开播事件，按播放会话去重。                                                                                   |
| 观看人数     | 同一批开播事件按用户 ID 去重，包含游客设备身份。                                                                                     |
| 累计追剧     | 绑定后新增且仍在追剧列表中的记录数。                                                                                                 |
| 周期变化     | 最近 7 或 30 天与前一个等长周期的次数、人数差。绑定时间未覆盖完整上期时展示提示。                                                    |

周期使用服务端时间。全额退款会回扣原交易所在周期的净销售额。净销售额尚未扣除渠道费用、税费或平台分成。作品统计是汇总值，响应不含观众身份或订单明细。

媒体 Worker 保留 60 天播放事件以覆盖连续两期 30 天窗口。上线时同步更新 Worker 与 API，再开通创作者并绑定剧目。

## 接口与数据

| 接口                                                                 | 访问条件                                                           |
| -------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `GET /admin/api/v1/commerce/users?q=&cursor=`                        | `users:write`，搜索正式账号                                        |
| `PUT /admin/api/v1/commerce/users/:id/creator`                       | `users:write`，请求体 `{ enabled: boolean }`                       |
| `GET /admin/api/v1/creators?q=&cursor=`                              | `content:write`，搜索已开通且正常使用的账号                        |
| `POST /admin/api/v1/dramas`、`PATCH /admin/api/v1/dramas/:id`        | `content:write`，接受可选的 `creatorUserId`                        |
| `GET /api/v1/creator/works?days=7&cursor=`                           | 正式 Bearer 会话、创作者身份，仅返回会话本人作品，每页 10 部       |
| `GET /api/v1/creator/overview?days=7`                                | 正式或创作者网页 Bearer 会话，汇总本人全部作品，观看人数跨作品去重 |
| `POST /api/v1/creator/web/challenge`                                 | 发送手机号登录验证码，沿用 App 号码格式、投递与限流                |
| `POST /api/v1/creator/web/login`、`POST /api/v1/creator/web/phone`   | 校验已注册且已开通的账号，签发网页会话                             |
| `GET /api/v1/creator/web/session`、`POST /api/v1/creator/web/logout` | 查验或撤销当前网页会话                                             |

账号接口返回 `creatorEnabled`，用于 App 显示入口。创作者接口再次核验服务端身份，使用限流、实例并发预算和 `no-store`。创作者 ID 与绑定时间由 [0009_creators.sql](../packages/database/migrations/0009_creators.sql) 存在 PostgreSQL，公开剧目接口不返回归属数据。

## 独立网页运行与部署

在仓库根目录分别运行 `pnpm dev:api` 和 `pnpm dev:creator`，访问 `http://localhost:3001`。在运营后台的「用户管理」开通身份后，用 App 的邮箱密码或已绑定的手机号登录。已有账号可在 App 注册、绑定登录方式和找回密码。验证码投递故障沿用 App 的错误提示，见[用户账号](user-auth.md)。

浏览器只调用 `/api/creator/{login,challenge,phone,session,overview,works,logout}`。BFF 将登录结果写入域名专用 HttpOnly Cookie，HTTPS 下启用 Secure、使用 SameSite=Lax，并校验 POST 的 Origin。网页会话绝对 12 小时，占用账号的一个登录设备名额，过期后重新登录。Hono 只接受该凭证访问创作者接口，退出仅撤销当前网页会话。账号禁用、密码重置、退出全部设备和注销沿用现有会话撤销机制。工作台的请求与响应均不共享缓存。

- `pnpm build:creator` 生成独立 Next.js standalone 产物，`pnpm start:creator` 在本机启动该产物，默认监听 `localhost:3001`。
- 生产为创作者平台配置独立 HTTPS 域名，并设置精确的 `CREATOR_WEB_ORIGIN`。其服务端上游使用 `CREATOR_API_INTERNAL_URL`，可复用已有 `API_INTERNAL_URL`。两端使用同一个网关秘密。Vercel 将 `apps/creator` 作为单独项目根目录，配置 HTTPS API origin、`GATEWAY_AUTH_SECRET` 和上述公开 origin。
- 当前生产入口为 `https://hulaquan.tv`，`www.hulaquan.tv`、`creator.hulaquan.tv` 和旧 Vercel 默认域名重定向到该入口；`CREATOR_WEB_ORIGIN` 必须使用主入口，避免 Origin 拒绝与 Cookie 分散。2026-12-01 已通过网页会话、作品/概览、身份停用与退出撤销验收；自有域名切换记录与存储限制见[部署记录](vercel-deployment.md)。
- 自建 HTTPS 入口只将已认证的网关请求送进 standalone 服务，覆盖外部传入的 `X-Gateway-Secret` 与 `X-Forwarded-For`。Hono 在接收转发地址时核验网关秘密与可信代理网段。配置详见[安全部署](security-deployment.md)。现有业务 Compose 继续提供现有服务，创作者站按独立进程部署。

## 验证

在隔离开发库运行 `pnpm db:migrate`、`pnpm build:creator`、`pnpm typecheck`、`pnpm test` 和 `pnpm check`。用两个已开通账号核对网页访问范围，验证邮箱和短信凭证、退出撤销、跨作品观看人去重、后台上传校验以及测试交易、历史订单和退款汇总。手机验证码集成测试使用模拟投递，真实短信渠道另行联调。原生 App 验收见[运行与验收](mobile.md)。
