# 新加坡单区与付费播放试点

## 计算、数据与计费

API、后台、创作者 Functions、Nginx 网关、媒体 Worker 和支付 Worker 统一运行在 Vercel 新加坡 `sin1`。全球接入 PoP 可以接收请求。核对各项目的实际 Production 部署与 Daemon 实例，确认数据库、Redis 与媒体桶也指向已迁移的新加坡资源。视频域名为 `media.hulaquan.tv`，源对象存储为私有 S3，不接腾讯 CDN。区域与部署操作见 [Vercel 部署](vercel-deployment.md)。

商业运营按 Pro 和按量计费规划。单列 Fast Data Transfer、Fast Origin Transfer、Edge 请求、Functions、网关和两个 Daemon 用量。Vercel Spend Management 对媒体项目设置预算，打开 50% / 75% / 100% 通知并确认 `Pause production deployment` 关闭。运营跟进告警，根据用量和原因处理，播放继续。以团队实际用量与单价为准。大规模媒体流量不计入 Flat Rate CDN 容量预算。参考 [Vercel Spend Management](https://vercel.com/docs/spend-management)、[Vercel 用量](https://vercel.com/docs/pricing) 和 [公平使用](https://vercel.com/docs/limits/fair-use-guidelines)。

保持 PostgreSQL 事务池。监控实际连接分配、池等待、锁与语句超时、CU-hours；代码减少读取次数并继续使用权威数据。Redis 峰值吞吐、并发连接及月流量分别保留 30% 余量。以 Redis Essentials 的 1,000 / 2,000 ops/s 两档比较，吞吐告警线分别为 700 / 1,400 ops/s。256 / 1,024 连接与 100 / 200 GB 月流量也分别应用 70% 线。价格与区域库存在购买时核对。保持队列 Redis 的 `noeviction`。参考 [Redis Cloud 档位](https://redis.io/docs/latest/operate/rc/subscriptions/view-essentials-subscription/essentials-plan-details/)。

## 设备证明与会话

`0025_verified_devices.sql` 增加设备和账号外键、设备槽位、断言计数和移除状态。设备挑战有效 120 秒，只消费一次。新增绑定和换绑都需要发送到账号最早验证过的联系方式的一次性验证码。复制登录令牌或新增第二个联系方式无法直接绑定设备。服务端验证设备证明后在账号事务内分配最多两个槽位，第三台绑定时同时移除一个旧设备。每 30 天最多一次移除或更换。同一个已绑定安装重登时使用本机密钥签名复用槽位；卸载重装、迁移或恢复后密钥丢失时按新安装处理。只接受旧版身份凭证的会话仍可浏览和管理账号，试点付费播放要求设备绑定会话。

- Android 采用硬件 Keystore P-256，验证挑战、Google 信任根、证明链、最新有界缓存的吊销列表、已锁定的 Verified Boot、发行包签名与最低版本。直装 APK 使用 `APP_ANDROID_CERT_SHA256`，Play 可指定独立的 `DEVICE_ANDROID_PLAY_CERT_SHA256`。使用不受支持的系统、缺少受信任证明链或无法取得吊销状态时，设备证明失败。
- iOS 采用生产 App Attest，校验 App ID、启动类别与服务器批准的 `CFBundleVersion`。每次付费操作验证断言、一次性挑战和递增计数。媒体请求使用同一安装的独立 Secure Enclave P-256 密钥，其公钥与初次 App Attest 挑战绑定。严格校验签名类别和构建号需要 iOS 27 起提供的 App Attest 扩展。试点前先用目标发行包确认这些字段与实际设备覆盖率，TestFlight 仅在隔离环境显式开启。参考 [Apple App Attest](https://developer.apple.com/documentation/devicecheck/validating-apps-that-connect-to-your-server) 和 [Android Key Attestation](https://developer.android.com/privacy-and-security/security-key-attestation)。

## 播放路径

试点付费剧配置 `MEDIA_DEVICE_POLICY=<剧目 UUID>`。App 从现有剧目详情获取 `devicePlaybackRequired`，调用 `/api/v1/me/protected-playback/:episodeId`，首次开播和续期都根据 PG 的会话、绑定、作品状态和购买权益授权。每次授权有效 60 秒，客户端第 45 秒续期。每账号同一时刻只给一台设备发新付费租约，跨设备在旧租约过期后切换。退款、下架或移除绑定后，新开播和续期立即失败，已发租约最多继续授权新请求 60 秒。播放器已有缓冲内容可能继续播放。

Nginx 用 `MEDIA_DEVICE_LEASE_SECRET` 解开租约，检查版本、分片范围与设备持钥证明。证明覆盖 HTTP 方法、原始路径、时间、随机数和租约摘要，容许 5 秒钟差，网关实例共享 12 秒内存重放表。多个网关实例不共享重放表。列表、密钥与分片都经过验签，正常交付路径没有 Hono、Redis 或 PG 回调。源站用独立仅有 `s3:GetObject` 的身份读取媒体桶的 `videos/*`，无访问其他前缀、写入或删除权限。网关收到的密钥、租约与签名仅用于当前请求，源站签名不返回客户端。网关按版本和分片缓存密文，密钥响应只在内存中处理和返回。参考 [Nginx njs](https://nginx.org/en/docs/http/ngx_http_js_module.html)。

原生桥接只在回环地址开启随机端口和路径的 HLS 会话，向 HTTPS 网关发签名请求，按媒体版本保存最多 128 MiB、1,024 个加密分片，仅对本机播放器提供短时内容。重播仍在线获取租约、列表和密钥，分片缓存缺失才取片。客户端与外层 CDN 收到 `private, no-store`。首版权限目标为复制登录令牌、播放链接或缓存文件到另一台设备时无法开播。可信终端被控制后仍有提取明文与录制风险，后续用试点数据决定 DRM 或 P2P。

## 上线与回退

1. 备份并应用 `0025` 至 `0027`，复核受限身份，再发布 API、后台、网关、Worker。把随机生成的同一 32 字节租约密钥配置到 API 和网关，分别保留各自现有秘密。设置网关 `GATEWAY_MEDIA_S3_*`、API Android 信任根/发行摘要和 iOS 发行配置，先保持试点开关为空。
2. 隔离环境打开一部付费剧。Android 直装发行和 iOS 发行真机分别验证绑定、第三台、更换上限、两台抢占、改包、复制令牌/缓存、退款、下架、跨设备重放、缓存重播、断网过期和升级失败。商店可下载后再启用对应版本强制更新，详见 [应用更新](app-updates.md)。确认旧客户端付费入口拒绝试点剧。
3. 网关本地路径有故障时保留 `MEDIA_DEVICE_POLICY`，把 API 的 `MEDIA_DEVICE_DELIVERY` 切为 `per-request`。旧本地租约在 60 秒内结束，新租约仍绑定设备。网关验证持钥证明后，通过受限内部路由对每次取片、列表或密钥重新核验 PG 权益。缓存命中也核验。该回退仍依赖设备验证、njs 和私有源站。网关本身发生启动或源站故障时，保持付费保护并使用已验证的兼容镜像或暂停试点交付。
4. 单独记录业务 API 与媒体 QPS、P95 开播、卡顿率、网关回源字节及设备重播节省字节。完成 100 → 300 → 600 → 1,000 QPS 阶梯验证，放量要求 1,000 QPS 通过、连续分片零回调、双端真机通过，以及首帧和卡顿率不劣于基线。

## 预算与复测

`LOCAL_MEDIA_LOAD=1 pnpm image:build --service gateway` 在隔离网络运行固定 5 秒一档的冒烟压测。媒体路径使用实际 Nginx 验签与 320 KiB 密文缓存，API 使用本机 Hono 的首页/分类连接隔离 Redis 和 PG。比例为媒体 70%、API 30%，两类请求分别报告。该命令复测进程与网关链路，正式验收还需要更长时段、真实付费请求比例、冷缓存与新加坡环境数据。

2026-12-04 优化后的本机复测，100、300、600 QPS 档分别实际达到 100、300、598 QPS，这三档未出现错误。1,000 QPS 档实际完成 751 QPS，1,500 条 API 请求有 80 条 503，3,500 条媒体请求有 132 条传输错误。另一次使用分块统计响应字节，600 QPS 档实际 570 QPS、无错误，1,000 QPS 档实际 640 QPS，出现 229 条 API 503 和 35 条媒体传输错误。两次成功的媒体响应均为完整密文缓存命中。生产容量仍待验收。

先测热门剧现有交付码率，再运行 `pnpm exec tsx scripts/compare-hls.mts /path/to/episode.mp4` 比较同一原片的两套输出。默认 `FFMPEG_PROFILE=baseline`，`economy` 仅用于试点转码，保持约 4 秒分片。合成画面样片 12 秒，实际 HLS 从 2.468 Mbps 降到 0.677 Mbps，首片从 1,242,880 字节降到 369,248 字节。真实剧目画质、首帧和卡顿需双端测量。

商业模型按 5,000 月活、人均每月 2 小时估算。1.0 Mbps 对应 4.5 TB/月，0.6 Mbps 对应 2.7 TB/月，未扣本地重播命中。按实际账单把媒体下行、回源、请求、Redis、Neon 和 Worker 分摊到每千分钟播放，调档以实测峰值和月账单为准。5,000 月活是预算场景，1,000 QPS 是验收目标。
