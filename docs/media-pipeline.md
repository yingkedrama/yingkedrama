# 媒体处理与分发

## 存储契约

使用 S3 标准客户端和 SigV4 签名。开发 MinIO 开启 path-style，生产 S3 兼容服务根据供应商设置 region、endpoint 和寻址方式。禁止把云厂商专有转码 API 混入媒体领域模型。

| 区域               | 访问与用途                                  |
| ------------------ | ------------------------------------------- |
| originals 桶       | 私有，浏览器受限直传，Worker 读取，保留原片 |
| media 桶 `videos/` | 私有，版本化视频输出，网关经授权后私有回源  |
| media 桶 `assets/` | 私有运营图片/封面，使用签名预览与分发       |

路径示例：`originals/{uploadId}/source.mp4`、`videos/{assetId}/{versionId}/index.m3u8`、`assets/{assetId}/poster.webp`。bucket/key 由服务端决定，不接收客户端任意 bucket/key。

基础开发初始化保留迁移/测试身份；`pnpm infra:security` 为业务容器分别生成上传/API、Worker、只读媒体身份及数据库角色。MinIO root 凭证只用于本地初始化/控制台，不交给 App、浏览器或业务服务。

## 上传协议

1. 管理员登录并拥有 `media:upload` 或 `asset:write`。
2. Hono 确认视频分集的剧目已[绑定创作者](creators.md)，建立 `upload_sessions`，生成固定对象路径、用途、大小上限与短期上传凭证。
3. 浏览器直传 S3。大文件采用 multipart；不要把整个视频通过 Next.js/Hono 请求体传输。
4. 浏览器提交完成通知，后端通过 HeadObject 等核验存在性与大小。ETag 在 multipart 下不是文件 MD5，不能用它冒充内容校验和。
5. 幂等地创建媒体资源、版本与转码任务。客户端通知只是线索，不能直接将视频标记为可发布。
6. 上传过期与未完成 multipart 由维护任务及存储生命周期策略清理。

原生 App 播放无需浏览器 CORS，但后台浏览器直传需要。MinIO 初始化仅允许 `.env` 配置的本地后台 origin；以后 Next.js 端口变化要同步 `ADMIN_ORIGIN` 并重新运行初始化，禁止生产使用 `*`。

当客户端无法直达存储时，API 设置精确 HTTPS `UPLOAD_RELAY_PUBLIC_BASE_URL`，经现有 Nginx 网关转发图片或视频分片；不经 BFF/Function 传输文件正文。签名接口改为返回 180 秒随机上传凭证，Redis 只存其摘要、管理员会话摘要、上传 ID、固定分片和到期时间。网关每次请求先调用 `/internal/uploads/authorize`，API 重查管理员会话/当前权限、上传归属、状态及精确 Content-Length 后，以内部存储入口签名。浏览器入口和内部回源分别签名，不能替换签名地址的 host。

转发入口仅接受配置的后台 Origin、PUT 和有长度的请求，网关单次最多 20 MiB；Vercel 转发模式受平台 4.5 MB 请求上限约束，需显式设置 `UPLOAD_RELAY_CHUNK_BYTES=3145728` 使用 3 MiB 分片，先验证存储商支持小于 5 MiB 的 multipart 分片；普通直传与自建转发默认保留 10 MiB。分片大小由 0011 迁移持久化到上传会话，不随重试或运行配置变化。转发模式单张图片最大 3 MiB，超限明确拒绝并提示压缩。权限撤销、会话退出、过期或上传结束均拒绝新请求，Redis 故障失败关闭。临时源站地址只在 API 与 Nginx 内部响应传递，Cookie/Authorization/网关秘密不转发到 S3；响应仅暴露 ETag，存储错误和重定向转换成通用错误。网关 CORS 精确允许后台 origin，因此此模式不依赖存储端浏览器 CORS。未配置该变量时沿用现有直传方式，签名或代理失败不会自动降级。

S3 客户端只启用操作要求的校验和，避免兼容存储收到可选流式校验尾部，或签名时给未知浏览器正文加入空正文校验和。实际文件大小、图片解码及转码输出核验继续在服务端完成。

维护接口写入上传桶 CORS 后必须回读并比较完整规则，不能把空结构或其他 S3 操作的 HTTP 200 当作配置成功。每次请求 3 秒上限，写入失败或最终规则未核实则明确失败。托管入口无法写入精确规则或客户端网络无法直达时，可使用上述受控转发；不扩大 origin、切换身份、公开桶或关闭 TLS。

支持以 `S3_MEDIA_ENDPOINT` 和独立成片身份将视频 `videos/` 放在另一私有 origin；原片与素材仍走上传 origin。成片上传包含 Worker 的流式分片，失败不回退到另一身份。分支级授权的 Neon 使用两个同级分支隔离，API 成片只读、Worker 原片只读，详见 [Vercel 部署](vercel-deployment.md)。该模式的 Worker 设置 `WORKER_UPLOAD_CLEANUP=false`，multipart 过期清理由 API 的认证维护任务负责；abort 失败不会将记录标记为完成。免费每日任务每批最多 5 条，积压需要运维处理，不能依赖供应商未执行的生命周期规则。

签名 endpoint 必须是浏览器能访问的地址：开发宿主应用使用 `http://127.0.0.1:{映射端口}`，容器内部使用 `http://minio:9000`。签名包含 host，不能先按内部地址签名再替换域名。真机调试需要明确配置可达的开发网关及专用签名地址，不能直接使用手机上的 `127.0.0.1`。

## 队列与工作进程

队列前缀包含项目/环境，消息只含 `{ schemaVersion: 1, taskId }`。BullMQ `jobId` 使用数据库任务 UUID 与 attempts 组成的 delivery ID（`{taskId}-{attempts}`），不使用包含冒号的自定义 ID。数据库版本记录唯一关联转码任务。

工作进程从数据库重新读取模板和路径，验证状态与当前尝试/租约后执行：下载原片 → FFprobe → FFmpeg → 校验输出 → 上传新版本 → 条件提交任务成功。

- 默认并发 1，根据 CPU、内存和磁盘再调。
- FFmpeg 使用固定模板与参数数组；禁止 shell 拼接用户标题、路径或任意 URL。
- `FFMPEG_THREADS` 限制解码、滤镜与编码线程，默认 2，范围 1–8；Vercel Hobby 部署上下文固定为 1。线程限制不能替代容器内存/CPU 上限或真实原片容量验收。
- 保留原始比例，正确处理旋转，不放大低清源；默认最高竖屏 720×1280 等比例输出，横屏按约定模板处理。
- 输出 H.264/AAC（源片无音轨时不伪造声音）、约 4 秒 AES-128 加密 HLS TS 分片。每版本独立随机密钥，IV 为分片序号；本地中间 MP4 不上传。密钥以独立主密钥 AES-256-GCM 封装，存入 PostgreSQL `media_hls`；不进入 S3、队列或日志。主密钥文件带版本，轮换时保留旧解密版本。剧目封面由运营图片提供；视频封面提取与多码率尚未实现。
- 独立临时目录按任务/尝试标识隔离，限制最大文件和任务时长，成功/失败均清理临时文件。
- FFprobe/转码输出限制日志体积；视频损坏等永久错误停止重试，网络错误有限重试并退避。
- 终止时停止领取新任务，在允许时间内完成或交回租约；旧尝试不能提交新尝试结果。

Redis 调度是至少一次交付。任务处理和输出幂等，版本化对象防覆盖；上传成功但数据库提交失败形成的孤立对象由引用核验后延迟清理。Redis 丢失后扫描数据库 `pending/queued` 和租约失效的 `running` 任务恢复，不能只相信队列 UI。

## 验收与发布

状态分离：上传 `uploading/uploaded/verified/failed/expired`，版本 `pending/processing/ready/failed/revoked`，任务 `pending/queued/running/succeeded/failed/cancelled`，内容 `draft/review/published/offline`。

管理员预览使用短期授权，检查画面、集号、字幕和声音。发布事务验证版本 ready、输出存在、封面与资源关联，并更新内容版本和缓存事件。批量发布必须返回每条结果，不能对部分失败伪报整批成功。

重新转码产生新 `versionId`，验收后切换分集引用。仍被分集、预览、有效链接或任务引用的资源不能立刻删除。

## 播放

Hono 返回 `protocol: "hls"`、网关 URL、`playbackSessionId`、`expiresAt`、`renewAfterSeconds: 60`。播放凭证随机生成，数据库仅保存 SHA-256 摘要，绑定账号、登录/游客身份、分集和版本。租约 180 秒、绝对 2 小时，同账号最多两台设备；切集替换、隐藏/卸载尽力释放，IP 变化不会直接撤销。

主/子列表、密钥和分片均权威校验发布、账号、会话及权益。密钥与列表由 API 提供，Nginx 取片前通过私有 `auth_request` 校验，缓存也不跳过鉴权。源站错误和重定向转换为通用错误，不向客户端返回 bucket、object key 或 S3 签名。管理员预览同样使用 HLS 并重新检查后台会话和权限。后台原生 HLS 或 HLS.js，App 使用原生 video。

已发布旧视频不静默回退 MP4。`pnpm media:secure --check` 检查覆盖率，`--enqueue` 每批最多创建 20 个重转码版本；验收和发布后才切换。顺序、HTTPS 和密钥注入见[安全部署](security-deployment.md)。未完成覆盖和 App 真机验收前不能宣称生产切换完成。

基础防盗链不等于 DRM。授权播放器会收到临时密钥；已缓存内容、录屏、翻拍和授权用户提取无法在此方案内绝对阻止。

## 验证

首次交付验证：重复完成通知、超大/损坏文件、Worker 重启、Redis 丢失、重复消费、任务超时、旧任务晚提交、重新转码切换、下架后新授权、匿名访问私有桶，以及 AES 解密、序号 IV、媒体撤销和网关缓存重新鉴权。

本轮代码、具体限制与测试命令见 [开发实现与验证](implementation.md)。当前浏览器上传支持单文件分段直传，未实现断点恢复或批量自动匹配；对象孤儿清理尚需生产前补齐。
