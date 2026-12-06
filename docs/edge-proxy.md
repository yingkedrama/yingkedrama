# 香港入口代理与 Vercel 回源

## 范围和责任

六个业务域名经香港野草云 Nginx 终止 HTTPS，再使用 HTTPS 回源各自的 Vercel 项目：`hulaquan.tv`、`creator.hulaquan.tv`、`admin.hulaquan.tv`、`api.hulaquan.tv`、`media.hulaquan.tv`、`app.hulaquan.tv`。Cloudflare 对这些记录只提供 DNS。`www.hulaquan.tv` 是既有 Cloudflare Pages 导航站，邮件验证记录也保持原样。

入口只允许固定域名和固定回源，不提供用户指定 URL 的代理。实现为 [Nginx 主配置](../infra/edge/hulaquan.conf)和[代理参数](../infra/edge/proxy.conf)。回源使用原 Vercel DNS 目标，保留业务 Host 和 TLS SNI，并验证证书；不能通过已经指向香港入口的业务域名回源，否则会循环。

香港主机只持有 TLS 私钥和现有网关身份，不存储应用源码、数据库连接、支付渠道或对象存储密钥。它是新的受信任入口，须限制主机管理员访问和秘密文件权限。授权和业务事务仍由 Vercel 中的服务执行。

## 身份、限流和缓存

香港入口覆盖外部 XFF、`X-Gateway-Client-IP` 和网关身份，拒绝公开 `/internal` 路由。API 与后台沿用服务端网关身份校验；创作者 BFF 使用同一 `vercelClientIp` 规则。媒体网关设置 `GATEWAY_RELAY_IPV4`，同时验证 Vercel 覆盖的对端地址、网关秘密及合法用户 IP；来自指定代理但缺失身份或地址的请求失败关闭。未经过代理的现有 Vercel 请求继续使用平台地址规则。

后台 `API_INTERNAL_URL`、创作者 `CREATOR_API_INTERNAL_URL` 使用 `https://yingkedrama-api.vercel.app`，媒体网关也直接访问 API 的 Vercel origin。不能让内部请求再绕香港，否则用户 IP 会被下一跳覆盖，并增加新加坡至香港往返。

入口每 IP、每域名 20 请求/秒，突发 40；每 IP 并发 32，超限返回 429 与 `Retry-After: 1`。支付通知有独立请求预算；应用层业务限额继续保留。普通请求正文 512 KiB，上传路径 20 MiB，API 与媒体网关仍各自校验路由及上传权限。拒绝异常路径编码与多 Range。

入口不共享缓存响应，不缓冲视频/SSE 响应到磁盘，保留 Range 与原始支付通知字节。Vercel 媒体网关原有的鉴权、私有分片及 APK 缓存继续生效；缓存命中也不能绕过撤销检查。关闭请求访问日志，只记录 crit 级代理错误，避免在新入口记录媒体凭证或支付参数。

## 配置、证书与运维

首次主机准备需要 Ubuntu、发行版 Nginx/Certbot、受信任 CA、DNS 工具及已经签发的证书。首次通过 DNS 验证在切流量前取得六域名证书；切换后改为 `/var/www/acme` HTTP webroot 自动续期，Certbot deploy hook 在续期后测试、重载 Nginx。外层 ACME 路径先读取本地挑战，找不到时回源 Vercel，以保留其自定义域名验证路径。首次留下的 DNS TXT 是公开、短期挑战值，日后续期不依赖它们。

证书及秘密只保存在主机私有目录；本机 `.local/edge` 为 0700，`secret.conf` 为 0600，不提交 Git。建立已认证的 checkout 私有 SSH control socket `.local/edge/ssh-control`，将审阅后的 IPv4 和端口写入 `.local/edge/target.json`，格式为 `{ "host": "<主机 IPv4>", "port": 22 }`。`secret.conf` 仅包含一条 `proxy_set_header X-Gateway-Secret "<现有64位十六进制秘密>";`，不得使用示例值。然后从根目录运行：

```bash
pnpm infra:edge --action apply
pnpm infra:edge --action check
```

命令只上传五个配置/脚本及独立秘密文件，保留更新前配置，语法检查失败时恢复，不上传工作区或应用源码。它不负责创建 SSH 身份、安装系统、首次证书申请或修改 DNS。

主机 `hulaquan-origin-refresh.timer` 每约 10 分钟比较五个固定 Vercel origin 的 DNS；有变化才通过语法检查并重载，解析失败保留已有配置。`certbot.timer` 负责续期。这些是基础设施定时器，不是聊天提醒。主机只有一个，故障时没有自动备用入口；需要按流量和实测容量扩容，不能把高峰值 200Mbps 当作持续保证。

## 验收与回滚

2026-12-07 北京时间完成切换。切换前用 `curl --resolve` 验证，切换后用实际 DNS 重跑，分别通过 19 项检查：后台 CSRF/登录、内部路由拒绝、匿名拒绝、实际 HLS 列表、16 字节 AES 密钥、分片解密、缓存字节一致、注销后列表及缓存分片拒绝、APK 更新查询和 206 Range 下载。所有请求连接香港主机，返回 `X-Hulaquan-Edge: hk`。证书 HTTP 自动续期模拟成功；不是 Android/iOS 真机或晚高峰验收。

创作者类型与行为、镜像上下文隔离检查通过。媒体网关镜像已构建、逐层审计并完成两种入口的启动检查，覆盖指定代理认证、伪造/异常 IP 拒绝及原有私有 TLS 媒体缓存。私有报告位于 `.local/edge` 和 `.local/image-reports/2026-12-06T16-45-43-051Z`；含运行凭证的临时请求文件应清理，不上传公开仓库。

回滚时把六条 A 恢复为配置中保存的原 Vercel CNAME，继续使用原业务域名与鉴权。API/后台/创作者的公网源站仍提供服务；媒体网关代理识别是可选的，直接 Vercel 请求仍校验平台 IP。保留 HTTPS 与加密媒体，不能回退为公开存储或明文地址。原记录和部署 ID 保存在本机私有切换记录中。
