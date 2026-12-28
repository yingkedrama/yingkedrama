# 双品牌仓库与独立部署

第二品牌「藕吧」使用「小藕币」，原品牌「呼拉圈」继续使用「彩虹圈」。移动端双品牌构建、藕吧 Android 测试包及 Web 和模拟器页面对比已完成。藕吧已独立部署。原测试 APK 仍连接本地样本，不可作为线上安装包分发。

## 藕吧邮箱验证码（2026-12-27 UTC）

藕吧使用 `noreply@mail.oouba.tv`。在 Cloudflare 的 `oouba.tv` 区域添加 Resend 提供的 `resend._domainkey.mail` TXT 及 `rsend.mail`、`send.mail` 两条 CNAME。两条 CNAME 均使用 DNS only，不经过香港代理。Google 和 Cloudflare 公共 DNS 已分别查到三条匹配记录。Resend 的域名、DKIM 和两条 SPF 记录均显示 Verified。此状态仅确认发信域名验证通过，实际收件需单独验收。

生产后台已启用 Resend。藕吧的独立密钥仅有 `mail.oouba.tv` 的 Sending access 权限。使用新的管理员会话回读[验证码渠道](user-auth.md#后台验证码渠道)，确认发件地址正确、密钥已保存、渠道已开启。本次未向真实邮箱发送测试邮件。若服务商拒绝发信，检查发件地址、域名验证结果、密钥范围和后台开关，必要时在藕吧后台停用邮箱渠道，禁止切换到呼拉圈密钥。

## 藕吧 Android 正式发布与香港入口（2026-12-27 UTC）

执行 `NEXT_PUBLIC_REWARD_BRAND=ouba pnpm mobile:configure --distribution direct_android` 生成独立目录。正式包仅接受 `https://api.oouba.tv/api/v1`，开发构建禁止使用正式发行渠道。DCloud 使用藕吧云证书、`__UNI__2A3116D` 与 `com.ouba.drama`。通过系统管理员工作台发布 [0.1.1](app-updates.md)，保留最低版本 1。香港 Nginx 代理五个业务子域，介绍站保持原有记录，详见[入口运维](edge-proxy.md)。后台、创作者和网关已更新至独立 Vercel 回源地址。

藕吧 Android 更新使用 [独立 APK 下载入口](apk-download-performance.md) `download.oouba.tv`，由专用 Worker 转发至 `media.oouba.tv`。视频播放入口不变。

## 首次生产发布（2026-12-26 UTC）

介绍站 `oouba.tv` 保留。Cloudflare 在此域名新增五个 DNS only CNAME，分别采用 Vercel 推荐目标，未配置香港代理。新加坡七个生产部署均为 Ready。使用工作区白名单上下文发布，未连接 Git 自动发布，未推送原品牌主线。

| 服务              | 对外入口或规格     | 首次部署                         |
| ----------------- | ------------------ | -------------------------------- |
| ouba-app          | app.oouba.tv       | dpl_EBopSJ8xVU6qqaThrFaVEN3k5ikq |
| ouba-api          | api.oouba.tv       | dpl_H5MkVJb7PYND1gdTYRBJJ8VyXNAy |
| ouba-admin        | admin.oouba.tv     | dpl_rDZMwCSRM78btcFRQ6zU1TjDdtmz |
| ouba-creator      | creator.oouba.tv   | dpl_3phWPxSinpu5c9rb4mjfAQedmmZN |
| ouba-gateway      | media.oouba.tv     | dpl_4nMZrRZ6msbhZY2BrNBpkL9tdA7j |
| ouba-media-worker | 8 GiB，四并发，1/1 | dpl_3qzfue1jea5MSfWWocKH5cwbGvuz |
| ouba-payments     | 1 GiB，1/1         | dpl_HYk39Qdh8QTPR58sbeLhfbjSczic |

Neon Launch 独立项目 `ouba-production-sin1` 已应用并重复核验 52 项迁移，三个受限角色权限检查通过。Redis Cloud `ouba-production-redis-sin1` 为 250 MB 持久化实例，每月 8 美元，TLS、空库与 noeviction 已验证。共用团队账单，Vercel 常驻实例空闲也计内存用量。独立私有 Blob `ouba-originals-direct`，两个 Neon 存储分支、三个私有桶、四个受限身份已验证读写边界、匿名和跨分支拒绝、签名与分片上传及精确 CORS。凭据于 2027-03-26 UTC 到期，须提前轮换。临时 Neon CLI 已远端撤权并验证原凭据被拒绝。

生产变量仅配置 Production。管理员凭据单独存放于发布机被忽略的 `.local/cloud/ouba/admin-login.env`，权限 0600。密钥与迁移身份分开保管，不进入构建上下文。已实测后台登录、概览、用户和订单列表，用户、订单、创作者及运营员均为零。外品牌来源的退出请求返回 403，正常退出后原会话返回 401。网页首页、同源 API、创作者站、网关健康均为 200。未导入呼拉圈内容或账号，首次部署时验证码渠道、实际收款、推送和正式 APK 未启用。尚未执行完整剧目上传转码播放验收。

发布示例从仓库根目录执行。其他服务替换 `admin`，转码增加 `--profile pro`。Web 使用第二条命令单独生成。绑定只复制同品牌、同服务的项目元数据，禁止复制环境文件。部署后核对生产别名和健康检查。回退时只选择对应项目上一次通过验证的部署，保留数据库及其迁移。

```sh
pnpm infra:vercel --brand ouba --service admin --region sin1
NEXT_PUBLIC_REWARD_BRAND=ouba pnpm mobile:web --production
# ctx 设置为第一条命令产生的实际 admin 目录
: "${ctx:?请设置 admin 构建目录}"
mkdir -p "$ctx/.vercel"
cp .local/cloud/ouba/admin/.vercel/project.json "$ctx/.vercel/project.json"
pnpm infra:cloud --brand ouba --service admin --context "$ctx" deploy --prod --yes
```

藕吧发布目录固定为 `.local/vercel/ouba/`，配置目录为 `.local/cloud/ouba/`。数据库维护使用 `pnpm infra:cloud-db --brand ouba --migrate` 和 `pnpm infra:cloud-db --brand ouba`，先核对项目与目标主机，按[数据库规范](database.md)备份。存储验收使用 `pnpm infra:cloud-storage --brand ouba`，会执行短期测试对象读写并设置上传 CORS。不要对藕吧运行原站迁移切换命令。

## 决策与适用范围

保留一个 pnpm monorepo、一条 `main` 主线、两份品牌配置和两套独立运行环境。两边目前只有名称、主题和签到奖励的呈现不同。登录、播放、订单、签到、赠送和打榜规则一致，修复可共用，发布和回滚各自选择版本。

| 边界       | 方案                                                                                       |
| ---------- | ------------------------------------------------------------------------------------------ |
| 代码和历史 | 现有 `apps/*`、接口契约、数据库迁移与部署工具各维护一份。功能分支短期使用，合并后删除。    |
| 品牌差异   | 在共享包中按品牌放公开配置与素材。应用仅通过包导出或构建产物读取所选品牌。                 |
| 发布       | 按品牌、环境、服务分别锁定提交、项目 ID 和上次成功部署。共享修复两边都测，允许先发布一边。 |
| 运营       | 各自的后台、账号、剧库、订单、权益、奖励、榜单和审计记录。新品牌从空库开始。               |

复制整个仓库或长期维护两个品牌分支，会让每次支付、播放器和数据库修复都需要跨线同步。仅当源码访问权必须分开、需要独立交付源码或业务流程持续分化时再评估拆仓。若仅品牌素材需要保密，先将素材放入有独立访问控制的私有存储，在授权构建时取用。

## 构建边界

[品牌配置](../packages/contracts/src/brand.ts)和[奖励配置](../packages/contracts/src/reward.ts)通过 `@shortvideo/contracts/brand` 与 `@shortvideo/contracts/reward` 导出。公开变量 `NEXT_PUBLIC_REWARD_BRAND` 统一选择移动端、运营后台、创作者端和 API 的展示资料。未设置时使用 `hulaquan`，第二品牌为 `ouba`。服务端按部署读取该值，客户端请求不能选库、指定商户或切换账本。

[构建器](../scripts/mobile-brand.mjs)只复制编译需要的文件。保留 `apps/mobile` 中的原版模板和原生字体别名，在全新副本生成品牌名称、奖励模块、图标、Web 安装指引、分享和工作台地址、存储前缀、原生标识与支付回跳。主屏图标和字标素材在 [藕吧目录](../apps/mobile/brands/ouba/)，默认头像和桌面图标使用视觉稿中的紫发藕娃。字标在原位置使用中文品牌名。[主题映射](../scripts/mobile-theme.mjs)保留原版所有色阶，藕吧仅转换指定界面色和装饰图，保留原有布局、剧照、视频和支付标识。新增页面使用既有色值时会随构建转换，新增品牌色或包含文字的位图需同步补充映射及断言。

未知品牌、缺失素材、发现原站域名或旧包名时停止藕吧构建。原生开发模式要求显式提供独立 API，普通构建只允许藕吧固定 HTTPS API，暂时只允许未配置发行渠道。分享、媒体和创作者链接使用正式子域名。API 和管理界面的用户提示、邮件标题、通知、登录标识和奖励名称随部署切换。服务端数据库、支付凭据、推送身份及更新证书仍需按项目单独授权。

## 藕吧视觉稿提取结果

视觉稿是页面换色和换名参考，不作为页面结构或组件尺寸的重建依据。实现时沿用呼拉圈现有布局、交互、海报和播放器，只替换以下公开品牌 token。

| 用途          | 藕吧提取值                        | 备注                                     |
| ------------- | --------------------------------- | ---------------------------------------- |
| 品牌名        | `藕吧`                            | 视觉稿标题和页面品牌文字                 |
| 品牌主色      | `#8E76C9`                         | 紫色主按钮、选中态和强调线               |
| 主色亮阶      | `#B188EA` / `#B189E7` / `#B18AEB` | 按钮渐变、图标和高亮背景                 |
| 页面背景      | `#F8F5FE`                         | 主要浅色页面底色                         |
| 浅色卡片/分区 | `#F1ECF8`                         | 次级背景、筛选和卡片区域                 |
| 正文          | `#171719`                         | 标题和主要内容文字                       |
| 次要文字      | `#786A91`                         | 辅助说明、导航和弱化信息                 |
| 弱化文字      | `#91879F`                         | 次要提示和占位文字                       |
| 深色背景      | `#1F1C22`                         | 播放器等深色场景                         |
| 特殊签到强调  | `#F1F6DC` / `#748632`             | 签到状态的浅黄绿色提示，不能作为全局主色 |

视觉稿中的 `#C7B8ED`、`#E6DBFF` 仅用于组件状态。原稿中的彩虹圈和旧奖励文案由后续提供的小藕币图案和名称取代。

## 构建与验证

保留原有账户、签到、余额、赠送、CP 榜及支付协议。藕吧使用「小藕币」，量词为「枚」，每投入 1 枚增加 1 分。[通用图标](../apps/mobile/static/brand/ouba/coin.png)、[签到图标](../apps/mobile/static/brand/ouba/checkin-coin.png)及[签到插画](../apps/mobile/static/brand/ouba/checkin-mascots.png)使用用户提供的图。数据库中保留 `rainbow_circle_balances`、`rainbow_circle_gifts` 和既有错误码，不修改迁移，不增加充值或兑付。规则见[签到与赠送](hulahoop.md)和 [CP 榜](cp-rankings.md)。

在仓库根目录使用 Node.js 24、pnpm 10.28.0 和已登录的 HBuilderX。构建前核对终端品牌变量，选择生成的绝对路径进行编译。直接打开原始 `apps/mobile` 仍会运行呼拉圈。

```bash
pnpm test:brands
NEXT_PUBLIC_REWARD_BRAND=hulaquan pnpm mobile:web
NEXT_PUBLIC_REWARD_BRAND=ouba pnpm mobile:web
NEXT_PUBLIC_REWARD_BRAND=hulaquan pnpm mobile:configure --distribution direct_android
NEXT_PUBLIC_REWARD_BRAND=ouba pnpm mobile:configure --development --api http://127.0.0.1:18761/api/v1
```

- Web 构建依次输出至 `.local/vercel/web-*/public` 和 `.local/ouba-preview/web-*/public`，后者没有原品牌的 API 转发和项目绑定。原生工程生成在 `.local/mobile/<品牌>/android-*`，不写回工作树。测试 API 例子要求本机提供隔离样本，Android 通过 ADB 反向转发访问。
- 原版 DCloud AppID 为 `__UNI__117FC0E`，包名为 `com.yingke.drama`。藕吧新建 DCloud AppID `__UNI__2A3116D`，选用测试包名 `com.ouba.drama`，独立云证书。打包前检查生成的 manifest、API 和目标包名，在 HBuilderX 中使用 Android 云端证书预检并提交。云打包与后台发布分开，测试包不能上传至生产更新渠道。
- 本轮 DCloud 云端 APK 为 `0.1.0`（1），arm64-v8a，最低 SDK 23，37,963,954 字节，SHA-256 为 `9fb77b938186774a27269b18afcefad2655a3c51043dc46a07778b08df46872f`。v1、v2 签名通过，证书与呼拉圈不同。包内 139 个字节码、脚本和静态资源与本地发行编译一致，云端生成的 manifest 单独核对。Android 35 模拟器安装包摘要与下载件一致。
- 本地报告位于 `output/playwright/ouba-audit/index.html`。Chrome 与 Android 35 模拟器均使用 393 × 852 逻辑尺寸，各有 26 个页面和 6 个补充状态。模拟器安装云端原包，通过实际点击进入页面。剧场沿用跳转后的发现标签，密码页按修改密码模式打开。浏览器点击播放而 Android 自动起播，Android 账单提供恢复商品购买，Web 更新页提示应用商店。默认呼拉圈 Web 构建与奖励配置阶段的留存产物逐文件一致。另行从 Git 提交 `aa2e149` 构建抽离前版本，32 组可见文本相同。按任一 RGB 通道差值超过 8 统计，31 组无差异，发现页仅轮播图底边一行有 222 个像素差异。
- 样本仅验证本地界面、按钮回执与本地视频。真实登录投递、支付、商店恢复、受保护媒体、跨品牌账号与订单隔离、更新推送和厂商真机待测。项目 PostgreSQL、Redis 上的社区、CP 榜和创作者动态测试分别用两组品牌配置通过。MinIO 镜像拉取受阻，未完成对象存储和整仓集成验收。

## 独立部署与故障边界

沿用[现有七个服务角色](project-handbook.md#61-七个云项目)。藕吧已创建七个独立 Vercel 项目，保留原有介绍站。项目角色和资源配置如下。

| 角色                  | 新品牌专属配置                                                                    |
| --------------------- | --------------------------------------------------------------------------------- |
| web、admin、creator   | 用户站、管理后台和创作者域名，API 目标、会话来源和管理身份                        |
| api、payments         | 独立 PostgreSQL、受限角色、身份密钥、验证码渠道配置、支付凭证与回调、支付维护任务 |
| gateway、media-worker | 独立媒体域名、网关身份、媒体密钥、Blob 与 S3 存储、转码任务和缓存                 |

每个品牌独立 Redis 实例、缓存命名空间与 BullMQ 队列前缀。按[服务权限](project-handbook.md#62-权限与秘密分配)分别授权。预览环境使用隔离的测试资源。新库只执行完整迁移、角色授权和必要初始化，不导入原站用户、内容、账务、运营账号或凭证。需要复用剧目时另行确认范围并通过受控导入处理。

- [云发布脚本](../scripts/cloud.mjs)按品牌与服务分别关联项目，团队固定。校验目标团队、项目、构建目录和资源归属，缺失或不匹配时停止。旧项目绑定核验后保留，禁止把原站的 `web` 重新关联到新站。
- 现有 API、后台、创作者平台有 Git 自动发布路径。双品牌接入前明确各自的生产发布条件，避免同一次合并自动上线两个品牌。Web、网关和两个后台进程沿用各自受控构建路径。每次发布分别记录提交、配置版本、迁移和回滚目标。
- 核对 [Web 转发](../apps/mobile/web/vercel.json)、[媒体来源白名单](../infra/images/gateway/nginx.conf)、[支付回跳](../apps/api/src/routes/payment-return.ts)、分享链接、创作者入口和更新下载地址。每套服务只信任本品牌配置内的固定目标。
- 生产发布前确认 Android 正式包名并配置 iOS Bundle ID、签名、推送身份、支付返回链接和更新通道。按[移动端验收](mobile.md)单独验证，避免原应用接到新品牌更新。

## 后续回归与验收

1. 用原品牌配置重建原版，核对登录、发现、签到、我的和 CP 榜截图。原品牌视觉、接口和业务行为应保持一致。
2. 引入第二份配置，连续构建原版、新版、原版，核验每份产物的名称、颜色、奖励、域名和素材，确认构建之间无残留。运行仓库检查、类型检查与业务测试，覆盖签到重复领取、余额不足、赠送重试和打榜扣减。
3. 在隔离测试环境验证两个品牌可使用相同邮箱独立注册，令牌、后台会话、播放凭证跨站均被拒绝。验证订单、权益、奖励余额和榜单互不影响，第二套 Worker 不消费第一套任务。故意混用项目绑定与构建目录，确认发布前拒绝。
4. 先部署新品牌依赖服务，再开放后台、创作者和用户站。验证上传转码、播放、验证码、分享和支付回跳。失败时仅撤回新品牌入口或回滚受影响的服务，保留账务记录，数据库按兼容迁移策略修正。复核原站登录、播放和订单查询不受影响。
