# 香港入口代理与 Vercel 回源

## 双品牌入口（2026-12-27 UTC）

呼拉圈六域和藕吧的 `api`、`admin`、`creator`、`app`、`media` 五个 `oouba.tv` 子域使用同一台香港主机。Cloudflare 配置 DNS only A，藕吧介绍站、呼拉圈 www 和下载入口保持原样。公网逐项核对 `X-Hulaquan-Edge: hk` 或 `X-Ouba-Edge: hk`，两站的内部路由均返回 404，匿名后台会话均返回 401。两站 `app` 域的 `/api/v1/` 由 Nginx 根据固定映射直接使用本品牌 API 的 Host、SNI 与连接池，避免 Vercel Web 重写后再次经过香港。共用主机会造成共同故障，必要时各自回退到原 Vercel 目标。

12 月 26 日 01:14 UTC 启动期间无法解析 API upstream，Nginx 因此退出。校验配置后恢复服务，增加 systemd 的 `Restart=on-failure` 与 30 秒重试，未重启主机。诊断用 `pnpm infra:edge --action diagnose`，确认 DNS、证书和配置正常后用 `--action restore` 启动并检查状态。

藕吧在主机首次取得五域证书 `ouba-edge` 后，使用同一 SSH 控制连接执行 `pnpm infra:edge --action apply-ouba`。安装脚本仅从本机藕吧 gateway 生产配置读取网关身份并校验出口地址，拒绝复用原品牌身份。独立的域名映射、TLS、鉴权、APK 缓存区和刷新定时器由 [配置生成器](../scripts/edge-ouba.mjs) 创建。先核对源站别名、证书、Nginx 语法与本机回源结果，再切 DNS。切换后由 Certbot 通过 `/var/www/acme` 自动续期，使用 `certbot renew --cert-name ouba-edge --dry-run` 验证。2026-12-27 五域续期演练成功。藕吧后台与创作者 BFF 的内部 API 为 `https://ouba-api.vercel.app`，网关使用该 API 和 `ouba-admin.vercel.app`。变更别名需同步检查对应项目的生产访问保护。

## 临时直连记录（2026-12-26 UTC）

呼拉圈六个业务域名在原香港入口出现 TLS 连接失败，Web 同源首页转发报 502，Vercel 原始 API 返回 200。经确认将主域及 `app`、`admin`、`creator`、`media`、`api` 六条 A 记录改为 Vercel 推荐 IPv4，保持 DNS only，未修改 www、下载和邮件记录。复测六个域名成功，creator 保留跳转至主域。未重启或停用代理服务器。原入口的根因未确定，切回前先检查主机、证书、HTTPS 回源和真实 IP，再按私有记录恢复。原始 DNS 记录保存在本机 `.local/ouba-cloud/old-*.json`。藕吧独立直连，见[双品牌部署](brand-isolation-plan.md)。

## 原香港代理范围和责任

六个业务域名经香港野草云 Nginx 终止 HTTPS，再使用 HTTPS 回源各自的 Vercel 项目：`hulaquan.tv`、`creator.hulaquan.tv`、`admin.hulaquan.tv`、`api.hulaquan.tv`、`media.hulaquan.tv`、`app.hulaquan.tv`。Cloudflare 对这些记录只提供 DNS。`www.hulaquan.tv` 是既有 Cloudflare Pages 导航站，邮件验证记录也保持原样。

入口只允许固定域名和固定回源，不提供用户指定 URL 的代理。实现为 [Nginx 主配置](../infra/edge/hulaquan.conf)和[代理参数](../infra/edge/proxy.conf)。回源使用原 Vercel DNS 目标，保留业务 Host 和 TLS SNI，并验证证书；不能通过已经指向香港入口的业务域名回源，否则会循环。

每个业务域名使用独立 upstream 连接池。即使 `hulaquan.tv` 和 `creator.hulaquan.tv` 指向同一 Vercel 项目，也不能共享 keepalive 连接：已建立的 TLS 连接保留原 SNI，切换 Host 会触发源站 `421 Misdirected Request`。新增域名或别名时必须同步建立独立连接池，并交替访问主入口和别名验证，不能只单独检查一次首页。

香港主机只持有 TLS 私钥和现有网关身份，不存储应用源码、数据库连接、支付渠道或对象存储密钥。它是新的受信任入口，须限制主机管理员访问和秘密文件权限。授权和业务事务仍由 Vercel 中的服务执行。

2026-12-07 排查到 Vercel 对代理出口的浏览器挑战后，已在现有 Pro 套餐内添加仅限本香港 IP 与 API/媒体域名的两条 System Bypass，应用鉴权和限流继续生效。API 保持直接回源，未长期采用媒体别名绕行。新增 Cloudflare APK 入口、验证及回滚见 [APK 下载排查](apk-download-performance.md)；视频仍使用本页描述的原链路。

## 身份、限流和缓存

香港入口覆盖外部 XFF、`X-Gateway-Client-IP` 和网关身份，拒绝公开 `/internal` 路由。API 与后台沿用服务端网关身份校验；创作者 BFF 使用同一 `vercelClientIp` 规则。媒体网关设置 `GATEWAY_RELAY_IPV4`，同时验证 Vercel 覆盖的对端地址、网关秘密及合法用户 IP；来自指定代理但缺失身份或地址的请求失败关闭。未经过代理的现有 Vercel 请求继续使用平台地址规则。

后台 `API_INTERNAL_URL`、创作者 `CREATOR_API_INTERNAL_URL` 使用 `https://yingkedrama-api.vercel.app`，媒体网关也直接访问 API 的 Vercel origin。不能让内部请求再绕香港，否则用户 IP 会被下一跳覆盖，并增加新加坡至香港往返。

入口每 IP、每域名 20 请求/秒，突发 40；每 IP 并发 32，超限返回 429 与 `Retry-After: 1`。支付通知有独立请求预算；应用层业务限额继续保留。普通请求正文 512 KiB，媒体上传路径 20 MiB。App、用户网页版与创作者 BFF 的头像上传路径单独允许 3 MiB 图片加 16 KiB 表单开销。API 与媒体网关仍各自校验路由及上传权限。拒绝异常路径编码与多 Range。

普通响应不共享缓存，视频/SSE 不缓冲到磁盘，保留 Range 与原始支付通知字节。Vercel 媒体网关原有的鉴权、私有分片及 APK 缓存继续生效。香港仅对 APK 设置独立私有缓存，所有命中仍先检查下载凭证与发布状态，不能绕过撤回。关闭请求访问日志，只记录 crit 级代理错误，避免在新入口记录媒体凭证或支付参数。

### APK 下载缓存与诊断

[缓存声明](../infra/edge/apk-cache.conf)和[下载路由](../infra/edge/apk-locations.conf)只匹配 `media.hulaquan.tv/app-downloads/...`。每次请求由内部 `/_edge_apk_auth` 通过独立 API 连接池访问 `/internal/assets/authorize`，设置固定 Host、TLS SNI、原始 URI、真实客户端 IP 和既有网关身份。该内部入口不能直接从公网调用，鉴权结果不缓存；401/403 拒绝，其他鉴权错误返回 503。

鉴权成功后以 API 的 `apk:v1:<releaseId>:<sha256>` 缓存字节，凭证、到期时间和存储签名不进入缓存键。缺少或异常身份时绕过缓存。缓存目录为 `/var/cache/nginx/hulaquan-apk`，归 `www-data`、0700，最多 128 MiB，有效期 1 天、7 天未访问清理。冷请求只回源固定 Vercel 媒体项目，清除 Range、条件请求及用户 Cookie/Authorization，填充一个完整表示；命中后在香港直接返回完整包或正确的单 Range。外部响应仍为 `private, no-store`，隐藏内部身份、源站与 Cookie；`X-Edge-Download-Cache` 仅显示 HIT/MISS/BYPASS，不包含私有信息。

这可消除热 APK 的香港至 Vercel 大文件传输和实例缓存丢失影响，不能消除客户端到香港入口本身的线路拥堵。App 的 SHA-256、证书、包名校验、前台下载服务和断点续传均继续生效，已安装支持更新的 App 不需要先安装新包才能使用网关修复。

`probe-downloads` 从公开检查更新接口取得当前 APK 的短期凭证，在香港主机分别对固定 Vercel 媒体 origin 和本机 HTTPS 入口各读两次 1 MiB Range；源站对照带既有受限网关身份，凭证及身份不输出，报告仅保留状态、耗时、字节数及选定缓存头，保存于 `.local/edge/apk-download-connectivity.json`。`test-download-cache` 在香港运行隔离的回环 Nginx 与合成 APK/鉴权服务，验证缓存填充、续传、HEAD、凭证更新、撤回、过期、越权、鉴权故障及内部响应头隐藏；不修改线上数据库或系统 Nginx 服务。

诊断的客户端 Range 载荷合计 4 MiB；冷缓存还可能触发各层完整 APK 填充，不能以 4 MiB 估算总回源流量。发布新版本后可以执行该命令验证并预热，但第一个 Range 返回时完整填充可能仍在继续，下一请求会受缓存锁保护等待完成。

2026-12-07 已在香港业务主机通过隔离缓存行为测试和系统 Nginx 语法检查后平滑上线。热缓存对照中，香港至固定 Vercel origin 的 1 MiB 请求分别约 1.14、1.34 秒；香港本地 HIT 分别约 0.16、0.14 秒，均包含逐次 API 鉴权。本机绕过本地代理、固定使用现有 DNS IPv4 地址下载完整 `0.1.13` / `113` APK：29,229,536 字节约 5.06 秒，约 5.77 MB/s，完整 SHA-256 匹配。线上续传字节、HEAD、伪造签名 403、附加查询 403、多 Range 400、公开内部鉴权 404，以及主页/创作者别名交替请求、后台、App、API 与媒体健康检查通过。生产当前版本没有为测试而撤回，缓存后撤回由隔离合成用例验证。

本机另有一次连接超时和一次 1 MiB 热缓存传输约 5.72 秒，仍存在接入链路波动；短样本不能代表大陆所有运营商或真机全天表现。报告为 `.local/edge/apk-cache-test.json`、`.local/edge/apk-download-before-cache.json`、`.local/edge/apk-download-connectivity.json` 与 `.local/cloud/app-download-cache-after.json`。本轮没有发布新 APK、修改客户端签名校验或重启 Clash。

## 配置、证书与运维

首次主机准备需要 Ubuntu、发行版 Nginx/Certbot、受信任 CA、DNS 工具及已经签发的证书。首次通过 DNS 验证在切流量前取得六域名证书；切换后改为 `/var/www/acme` HTTP webroot 自动续期，Certbot deploy hook 在续期后测试、重载 Nginx。外层 ACME 路径先读取本地挑战，找不到时回源 Vercel，以保留其自定义域名验证路径。首次留下的 DNS TXT 是公开、短期挑战值，日后续期不依赖它们。

证书及秘密只保存在主机私有目录；本机 `.local/edge` 为 0700，`secret.conf` 为 0600，不提交 Git。建立已认证的 checkout 私有 SSH control socket `.local/edge/ssh-control`，将审阅后的 IPv4 和端口写入 `.local/edge/target.json`，格式为 `{ "host": "<主机 IPv4>", "port": 22 }`。`secret.conf` 仅包含一条 `proxy_set_header X-Gateway-Secret "<现有64位十六进制秘密>";`，不得使用示例值。然后从根目录运行：

```bash
pnpm infra:edge --action apply
pnpm infra:edge --action check
pnpm infra:edge --action probe-services
pnpm infra:edge --action probe-downloads
pnpm infra:edge --action test-download-cache
pnpm infra:edge --action probe-transport
pnpm infra:edge --action test-relay
pnpm infra:edge --action probe-relay
```

`apply` 只上传八个固定配置/脚本及独立秘密文件，保留更新前配置，语法检查失败时恢复；通过后平滑重载 Nginx，不重启 Clash 或系统。它不上传工作区/应用源码，不负责创建 SSH 身份、安装系统、首次证书申请或修改 DNS。

`probe-services` 是独立的只读检查：通过已有 SSH 会话在香港主机运行系统自带 Python/curl，对 Claude 网页/API、TikTok 和 Netflix 执行固定、有限的匿名 HTTPS 请求，分别检查 IPv4、IPv6 和两轮响应。请求忽略 HTTP 代理环境变量并保留 TLS 证书校验；不登录账号、不使用 API Key、不执行网页 JavaScript、不播放视频，也不修改 DNS、路由、Nginx 或防火墙。报告核对 IPv4 出口与目标主机一致，并记录状态、标题、有限正文提示和耗时，不保存 Cookie 或完整页面。

检查同时对照系统 DNS 与固定 Cloudflare DoH 的解析结果；对 Claude 额外使用单请求 `--resolve` 对照访问，避免把 DNS 转发节点的响应当作主机原生出口能力。单个请求最长 20 秒、正文最多 2 MiB、并发最多 3，临时响应文件自动清理。报告保存到忽略目录 `.local/edge/service-connectivity.json`。首页返回 200 或未带凭证的 API 返回 401，都不等于已通过登录、地区资格、影片授权或播放器验收。

主机 `hulaquan-origin-refresh.timer` 每约 10 分钟比较五个固定 Vercel origin 的 DNS；有变化才通过语法检查并重载，解析失败保留已有配置。`certbot.timer` 负责续期。这些是基础设施定时器，不是聊天提醒。主机只有一个，故障时没有自动备用入口；需要按流量和实测容量扩容，不能把高峰值 200Mbps 当作持续保证。

## 验收与回滚

2026-12-07 北京时间完成切换。切换前用 `curl --resolve` 验证，切换后用实际 DNS 重跑，分别通过 19 项检查：后台 CSRF/登录、内部路由拒绝、匿名拒绝、实际 HLS 列表、16 字节 AES 密钥、分片解密、缓存字节一致、注销后列表及缓存分片拒绝、APK 更新查询和 206 Range 下载。所有请求连接香港主机，返回 `X-Hulaquan-Edge: hk`。证书 HTTP 自动续期模拟成功；不是 Android/iOS 真机或晚高峰验收。

创作者类型与行为、镜像上下文隔离检查通过。媒体网关镜像已构建、逐层审计并完成两种入口的启动检查，覆盖指定代理认证、伪造/异常 IP 拒绝及原有私有 TLS 媒体缓存。私有报告位于 `.local/edge` 和 `.local/image-reports/2026-12-06T16-45-43-051Z`；含运行凭证的临时请求文件应清理，不上传公开仓库。

回滚时把六条 A 恢复为配置中保存的原 Vercel CNAME，继续使用原业务域名与鉴权。API/后台/创作者的公网源站仍提供服务；媒体网关代理识别是可选的，直接 Vercel 请求仍校验平台 IP。保留 HTTPS 与加密媒体，不能回退为公开存储或明文地址。原记录和部署 ID 保存在本机私有切换记录中。

### 2026-12-07 创作者入口 421 修复

交替请求 `creator.hulaquan.tv` 和 `hulaquan.tv` 时，修复前主域名 16 次请求中有 7 次返回源站 `421 Misdirected Request`；单次首页成功无法排除此故障。原配置把两个 Host 映射到同一个 `edge_creator` upstream，复用的 TLS 连接可能携带另一个域名的 SNI。

为别名增加独立的 `edge_creator_alias` 连接池后，通过 `pnpm infra:edge --action apply` 完成配置备份、语法检查与热重载。保留业务 Host、SNI、证书校验、身份、限流及每域名连接复用。线上交替访问 60 次，主域名 30 次均为 200，别名 30 次均为预期的 307；另四个页面脚本/样式均为 200，会话匿名访问为 401，公开内部入口为 404，后台、API 和 App 网页入口均为 200。全部响应经过香港入口，未再出现 421。仓库 `pnpm check` 通过；本轮未执行创作者账号登录、上传或真机验收。

不含凭证的请求结果保存在 `.local/edge/creator-421-regression-20261207.json`。恢复历史配置时仍须保留两个域名的连接池隔离，不能恢复导致本次故障的共享 upstream。

### 2026-12-07 外站连通性检查

北京时间约 12:55，从主机 `C202612070034099` 检查；IPv4 出口为 `38.207.177.63`，IPv6 出口为 `2001:df1:7880:100::39a`。系统 DNS 对 Claude 两个域名返回额外节点，与公共 DoH 解析不同，不能将默认解析结果视为该香港 IP 的原生访问资格。

- Claude：默认解析下，网页为 403 Cloudflare JavaScript/Cookie 验证页；匿名 API 为 401，提示缺少 `x-api-key`。单请求指定公共解析地址后，网页跳转至 `claude.com/app-unavailable-in-region`，API 返回 403 `Request not allowed`；IPv4/IPv6 结果一致。未提交真实 API Key或登录账号。
- TikTok：IPv4 两轮均返回 200，但正文只是 `Please wait...` 脚本启动页，没有实际视频页面验收；IPv6 查询未取得该域名 AAAA 地址，强制 IPv6 请求连接失败，不能据此声称主机全部 IPv6 故障。
- Netflix：首页、登录页在两个地址族中均返回 200，跳转至香港区 `/hk-en/`；本轮未使用会员账号，不证明可播放非原创影片或完整片库。

结果是有限匿名连接验收，不是三个平台的完整可用性承诺；本轮没有更改线上 DNS 或入口代理配置。复测使用上述 `probe-services` 命令，报告每次覆盖，并以 `checked_at` 标识采样时间。
