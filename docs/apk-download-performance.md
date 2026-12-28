# APK 下载链路与性能排查

## 双品牌下载入口（2026-12-27 UTC）

| 品牌   | Cloudflare Worker       | 更新接口返回的域名     | 固定回源            |
| ------ | ----------------------- | ---------------------- | ------------------- |
| 藕吧   | `ouba-apk-download`     | `download.oouba.tv`    | `media.oouba.tv`    |
| 呼拉圈 | `hulaquan-apk-download` | `download.hulaquan.tv` | `media.hulaquan.tv` |

两个 Worker 分开部署。由具备该服务发布权限的人员执行以下命令生成藕吧脚本，在对应 Worker 的 Edit code 发布 `.local/edge/ouba-apk-download.mjs`，核对 Production 自定义域名。关闭 Include Invocation logs、Traces 与自动 Cache。公开根路径返回 404，使用更新接口生成临时下载凭证。禁止把链接写进日志或文档。

```bash
pnpm infra:edge --action test-relay
pnpm infra:edge --brand ouba --action build-relay
pnpm infra:edge --brand ouba --action probe-relay
```

切换前先运行探测，成功后只更新 `ouba-api` 的 Production 变量 `APP_DOWNLOAD_PUBLIC_BASE_URL=https://download.oouba.tv` 并重新部署当前 API。再次探测并检查 `.local/edge/ouba-apk-relay-acceptance.json` 中的 `returnedOrigin` 和 `relayPassed`。视频仍使用 `MEDIA_PUBLIC_BASE_URL=https://media.oouba.tv`。回滚前先检查媒体直连下载，确认可用后将 APK 变量恢复为该媒体地址并重新部署藕吧 API，保留 Worker 直至旧链接过期。呼拉圈的命令省略 `--brand ouba`。

藕吧正式版 0.1.1（2）切换前后均通过完整包摘要、HEAD、两次单 Range 字节对照和异常请求拒绝测试。切换后 API 与 Web 同源查询均返回独立下载域名。对照中旧媒体地址曾返回 503，部署期间香港 API 入口曾返回 502，复测 API 恢复 200、原媒体单 Range 恢复 206。未在用户手机上验证下载。

## 责任与入口

本专题仅涉及 Android 安装包。视频继续使用 `MEDIA_PUBLIC_BASE_URL`；更新 API 可通过独立的 `APP_DOWNLOAD_PUBLIC_BASE_URL` 返回 APK 地址。该值必须是没有路径、查询、用户信息或末尾斜杠的 HTTPS origin；为空时沿用原媒体入口。版本、有效期、签名、大小、SHA-256 和发行证书仍由 API 决定，客户端继续核验完整文件和证书。

2026-12-07 已建立免费 Cloudflare Worker `hulaquan-apk-download`，绑定 `download.hulaquan.tv`，源码见[下载转发器](../infra/cloudflare/apk-relay.mjs)。它只接受固定格式的 `/app-downloads/<UUID>/<到期时间>/<签名>` GET/HEAD，固定访问现有 `media.hulaquan.tv`，不接受自选源站、查询参数、多 Range 或重定向。响应只输出白名单元数据，错误内容统一处理。单包最多 64 MiB，流式传输不缓存整包到 Worker 内存；使用 `FixedLengthStream` 保持实际 Content-Length 并拒绝截断/超量数据。

链路为：App → Cloudflare 下载入口 → 香港 APK 私有缓存 → API 逐次权威鉴权；冷缓存另经既有 Vercel 媒体网关读取私有对象。Cloudflare 的 Worker Cache 保持 Disabled，转发请求也禁止自动缓存；每次请求都经过现有入口及 API，外部响应为 `private, no-store`。没有增加公开存储地址或长期存储密钥，没有修改视频路由。既有播放、支付与后台权限不由这个 Worker 承担。

## 身份、配额和故障

Worker 不持有网关秘密，不转发用户提交的 Cookie、Authorization、XFF、`CF-Connecting-IP` 或网关身份，不尝试模拟可信客户端 IP。香港入口看到的是 Cloudflare 出口地址，后续沿用现有受认证代理身份；来自相同 Cloudflare 出口的下载可能共享保守的 IP 限额。该限制会导致 429，而不能通过伪造用户 IP 或关闭限流解决。需要支持更大并发时，再设计仅限 APK 的受认证 IP 委托与单独容量预算。

上游鉴权失败、撤回、过期、服务异常或限流时均停止下载，不读取未鉴权的缓存，也不降级为公开对象。保留数值 `Retry-After`，其他错误不透传源站正文或地址。已经开始并获得授权的响应不能追回，撤回在下一次新请求生效。

Cloudflare 控制台已经关闭自动 Invocation logs，保留应用日志功能，源码不记录完整请求 URL、签名或请求头；Traces 与自动 Worker Cache 未开启。后续重新部署必须保留该配置，避免默认请求日志收集路径中的凭证。转发器无环境秘密或数据绑定，也未创建新的账号级 API Token。

使用已有 Cloudflare Workers 免费计划，控制台显示每日共享 100,000 次请求限额。没有启用付费计划、R2、KV、Durable Objects 或购买加速套餐；Vercel 仍沿用已有计划和用量预算。免费配额耗尽或 Cloudflare 线路不可达会影响更新下载，不能承诺无限带宽或大陆全网可达。App 更新是可选发布，本次不修改最低支持版本。

## Vercel 对代理的浏览器挑战

本轮实测 `api.hulaquan.tv` 的更新查询及媒体下载曾返回 `x-vercel-mitigated: challenge` 和 HTML 安全验证页。App 不能完成浏览器挑战，仅改 API 回源别名不能持续解决。临时的“API 经媒体网关回源”和“香港通过授权 HEAD/ETag 选缓存”方案已经撤销；API 恢复直接回源，香港缓存继续以 API 的 `apk:v1:<releaseId>:<sha256>` 权威身份选键。

已通过 Vercel API 核实当前团队为 active Pro，并在已有套餐内分别添加两条 System Bypass：仅允许既有香港主机 `38.207.177.63` 访问 API 项目的 `api.hulaquan.tv`、网关项目的 `media.hulaquan.tv` 时跳过平台系统误拦截。规则没有使用全 IP、CIDR、通配域名或全项目范围，没有关闭账号/签名/权益验证、网关身份或应用限流。原其他域名和 IP 的平台防护保持原配置。原始配置与规则结果保存在忽略目录 `.local/cloud/{api,gateway}/system-bypass-*.json`。

更换/释放香港 IP、降级 Vercel 计划或回滚入口时，必须同步检查这两条精确规则。旧 IP 不再属于本项目时及时移除对应规则。平台放行仅适用于受管代理，不能把它扩大到任意客户端。

## 验证与记录

从根目录执行：

```bash
pnpm infra:edge --action test-relay
pnpm infra:edge --action test-download-cache
pnpm infra:edge --action probe-relay
pnpm infra:edge --action probe-transport
```

`test-relay` 使用合成响应覆盖固定源站、HTTPS/路径约束、单 Range、HEAD、身份头隔离、每次重新鉴权、撤回、重定向拒绝、异常长度与流中断。`test-download-cache` 在香港的隔离回环服务验证真实 Nginx 缓存与撤回，不修改生产发布记录。

`probe-relay` 自动取得当前发布版本的临时凭证，对两个固定入口交替读取 1 MiB Range，再完整下载备用入口核验 SHA-256，同时验证 HEAD、错误签名、附加查询和多 Range。仅记录状态、耗时、大小、摘要及选定响应头，凭证经 stdin 传给 curl，避免进入进程参数或报告；临时字节文件在结束时清理。完整探测最多传输约 68 MiB 客户端数据，冷缓存还可能触发各层回源，不要高频循环。报告为 `.local/edge/apk-relay-acceptance.json`；失败时不写成功结论。

`probe-transport` 通过既有 SSH 只读采集四秒内核/TCP/qdisc 状态，不保存对端 IP、URL、凭证或流量正文，结果为 `.local/edge/download-transport.json`。本轮香港主机已有 BBR，负载低；未修改内核、队列、MTU 或 Clash。没有足够样本将终端慢速全部归因于服务器 TCP 参数。

2026-12-07 本机绕过本地 HTTP 代理的整包对照中，原香港入口一条连接 90 秒只收到 2,899,914 字节并超时；同版 `0.1.13` / `113` 的 29,229,536 字节通过 Cloudflare 四次完整下载约 10.92、29.88、7.01、6.70 秒，SHA-256 均一致。最新授权、HEAD、单 Range 字节对照、错误签名/过期凭证 403、查询 404、多 Range 400 均通过。同轮原媒体入口的两个本机对照返回 503，香港主机回环的两个请求则为 206 HIT，说明旧入口的可用性仍有波动，不能把它写成稳定回滚保证。原入口的早期 5.06 秒成功样本不能推翻后续停顿，Cloudflare 的短样本也不能代替用户手机验收。

ITDOG 本次只测了两个公开根路径的 HTTPS 可达性，未提交任何真实下载凭证。Cloudflare 下载域名根路径的预期状态为 404；289 个大陆点的观察中 268 个返回预期状态、20 个失败、1 个尚未返回，联通失败 14 个。原媒体根路径存在 200/307/403 混合响应，因此两个根路径不能当作相同业务响应的下载测速。测试用于发现线路风险，不能据此宣称大陆全网加速成功。尚待用户 Wi-Fi/移动网络的实际 APK 下载验证。

## 发布与回滚

先部署转发器与独立域名、关闭凭证日志并验证拒绝行为，再通过 API 的隔离构建上下文部署下载 origin 支持，最后将生产 `APP_DOWNLOAD_PUBLIC_BASE_URL` 配置为 `https://download.hulaquan.tv`。不变更媒体 origin、签名密钥、版本记录或下载证书。用户取消旧任务并重新检查更新后取得新域名凭证；同版 `.part` 文件可以继续使用，无需重新云打包。

2026-12-07 API 隔离部署 `dpl_4boM9wjsYL4rLENJ9q6DCNLqzYDx` 已为 READY 并绑定生产域名，公开更新接口返回版本 113 与独立下载 origin。切换后的完整摘要、续传字节和拒绝测试通过，报告为 `.local/edge/apk-relay-acceptance.json` 与 `.local/cloud/apk-download-cutover.json`。没有提交/推送本轮代码，也没有改动 App 安装包。Vercel CLI 的后续 inspect 曾因管理 API 网络超时失败，未据此重启或重新部署；上述上线判据来自部署成功结果与真实公开业务请求。

需要回退时，将该变量设为空或设为既有 `https://media.hulaquan.tv`，重新部署 API 并验证更新响应。旧 API 版本也可继续使用原媒体 origin。暂时保留备用 Worker，避免已经签发且未过期的下载被中断；不回退为匿名对象或跳过签名校验。
