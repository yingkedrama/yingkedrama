# 架构文档索引

本目录描述已确定的架构与开发规范；实际完成范围、验证和限制以 [开发实现与验证](implementation.md) 为准。Android 云打包和 APK 核验已完成；真机运行、iOS 编译与商店发行仍待验收。

| 文档                                               | 内容                                                             |
| -------------------------------------------------- | ---------------------------------------------------------------- |
| [呼拉圈 App 与社区验收](hulahoop.md)               | Figma 逐页对照、字体与布局、社区、创作者及账号安全               |
| [呼拉圈 App 逐页验收](hulahoop-page-acceptance.md) | 12 月 6 日设计附件、整屏截图、页面验收项与彩虹圈改名             |
| [GitHub 与 Vercel 部署](vercel-deployment.md)      | App 网页版、自有域名、新加坡计算服务、数据区域与大陆拨测         |
| [新加坡数据服务迁移](cloud-data-migration.md)      | 数据库、私有对象、Redis 备份恢复、停写切换与免费边界             |
| [安全部署与镜像](security-deployment.md)           | 加密视频、可信入口、支付恢复、密钥、镜像和切换                   |
| [安全验收记录](security-report.md)                 | 本轮实测、发布阻断与安全边界                                     |
| [系统架构](architecture.md)                        | 技术选型、组件关系、业务边界、部署与演进                         |
| [数据库规范](database.md)                          | 关系模型、约束、事务、索引、迁移与连接预算                       |
| [缓存与高并发](cache.md)                           | 防穿透、防击穿、防雪崩、失效与受控回源                           |
| [媒体流水线](media-pipeline.md)                    | 私有存储、私有 Blob multipart、S3 直传、整集上传凭证、加密播放   |
| [连续播放卡顿排查](video-playback-performance.md)  | 分片 Range 缓存、鉴权与回源耗时、连续播放验证                    |
| [管理后台与权限](admin-security.md)                | Next.js、环境变量管理员、运营账号、题材管理与资源控制            |
| [单集与整剧购买](commerce.md)                      | 单集付费启用、价格、订单、权益、渠道适配与退款                   |
| [后台支付渠道管理](payment-settings.md)            | 微信、支付宝、Stripe、钱包与 ZPAY 的统一配置和历史版本           |
| [商店内购与恢复](store-purchases.md)               | StoreKit / Play Billing、SKU、核验与恢复边界                     |
| [ZPAY 与后台配置](zpay.md)                         | 商户密钥、支付方式启用、收银台、查单与退款恢复                   |
| [用户账号与登录](user-auth.md)                     | App 邮箱登录、验证码渠道、会话、恢复与注销验收                   |
| [创作者平台与作品数据](creators.md)                | 独立网页、剧目与连载状态、封面、分集批量上传、报价申请、作品统计 |
| [开发与 monorepo](development.md)                  | 工作区边界、接口约定、代码规范与实施顺序                         |
| [基础设施手册](infrastructure.md)                  | Docker 隔离、MinIO、PostgreSQL、Redis 与运维                     |
| [产品界面设计](design.md)                          | Figma、后台与 App 视图、视觉规范与设计源稿                       |
| [开发实现与验证](implementation.md)                | 分集管理、播放统计、连载状态与接口                               |
| [App 运行与验收](mobile.md)                        | 0.1.9 账号社区更新包、签名校验与真机验收                         |
| [应用更新](app-updates.md)                         | APK 发布校验、私有缓存、安装授权、锁屏下载与续传                 |
| [新加坡单区与付费播放试点](protected-playback.md)  | 设备绑定、播放租约、带宽预算和验收门槛                           |

AI 开发统一遵循 [AGENT.md](../AGENT.md)。

支付渠道现按配置完整性自动提供，多渠道共用 API，见[后台支付渠道管理](payment-settings.md)。

2026-12-02 已核查六个云应用项目并补齐独立支付维护 Daemon，服务清单与免费配额限制见[部署核查](vercel-deployment.md#2026-12-02-服务部署核查与支付维护补齐)。

2026-12-03 当前工作区已分层提交并经 Clash 推送，API / 后台 / 创作者网站自动构建，媒体 Worker 独立发布，新加坡运行状态与新增迁移验收见[部署记录](vercel-deployment.md#2026-12-03-当前工作区发布与-android-017-配套服务)。Android 0.1.7 已通过 DCloud 云构建、签名及打包内容核验，并在后台发布为可选更新；真机仍待验收。

2026-12-03 账号、社区和封面优化已通过 Clash 分层推送并在 Vercel 自动部署。新增迁移和临时账号线上验收见[部署记录](vercel-deployment.md#2026-12-03-账号社区与封面优化发布)。Android 0.1.9 已完成免费云打包、签名与内容核验，并在后台发布为可选更新；真机运行仍待验收。

2026-12-03 最新字体/布局、邮箱账号和更新安装/锁屏下载修复已分层提交并推送。Android `0.1.11` / `111` 已完成 DCloud 免费云打包、原签名与内容核验、后台可选发布及私有网关完整下载校验。APK 缓存与断点续传已部署，缓存后的旧版本撤回同样返回 403；详见[移动端记录](mobile.md#android-0111-邮箱账号与更新修复云构建2026-12-03)和[下载部署记录](vercel-deployment.md#2026-12-03-android-更新下载链路)。安装、锁屏/Doze 和大陆下载速度仍待真机验收。
