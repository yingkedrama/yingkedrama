# App 运行与验收

## 适用范围

`apps/mobile` 是 uni-app x 蒸汽模式工程源码，目标 Android/iOS。使用组合式 API、`.uvue` 页面、`main.uts` 入口和 TypeScript 逻辑；服务端 Zod、数据库、Redis、S3 SDK 不进入原生客户端。

2026-11-26 已在当前 macOS arm64 开发机安装官方 HBuilderX `5.34.2026102909`，路径为 `/Applications/HBuilderX.app`，已验证应用签名与 CLI 版本。2026-12-03 Android 0.1.11 已完成完整安装包云构建、签名核验和服务端可选更新发布，包含呼拉圈新界面、社区原生流式桥接、默认直连 Vercel、安全存储、HLS 租约和更新插件；记录见下文。尚未进行真机运行，不能宣称页面、手势、视频回调或真实支付已在两端验证。`pnpm typecheck` 检查独立播放控制器、API 会话逻辑和数据类型，`pnpm test` 验证控制器竞态、生命周期与会话刷新，不检查完整 native API。`pnpm check:mobile` 额外检查 44 个 uvue 文件的 SFC/模板/TypeScript 语法、页面注册和静态资产；该检查也不等于原生编译。

## 双品牌播放保护

呼拉圈和藕吧的用户网页版、App 共用[播放器](../apps/mobile/pages/player/index.uvue)。覆盖普通、已购和推荐播放。后台及创作者工作台不安装网页拦截。无需新增配置、数据库迁移、转码任务、分片或定时上报。

### 水印与追溯

[水印调度](../apps/mobile/common/playback-mark.ts)复用服务端开播时生成的随机 `playbackSessionId`，去掉连字符并分两行显示全部 32 位十六进制字符。画面不包含手机号、登录凭证或媒体地址。按播放进度回调累计时间，首轮约 1.2～3 秒后出现，之后随机间隔约 9～19 秒，每轮显示约 1～1.6 秒，暂停时隐藏。切集重新授权产生新编号，续期和切画质沿用原编号。

有权限的运营排查人员可在对应品牌库中将两行字符合并为 UUID，按 `playback_sessions.id` 关联用户和分集。租约过期清理后，在已入库的 `playback_events` 中按 `playback_session_id` 和事发时间范围核对。事件按现有策略保留 60 天。游客只能定位到游客身份。事件未成功上报、编号缺失或被伪造时，不保证追溯成功。编号不能单独作为处罚依据。

### 网页异常处理

[网页保护](../apps/mobile/web/player-guard.ts)检查视频、容器、播放源、水印节点、文本、内联样式和显示期间的计算样式及位置。使用播放器容器全屏，浏览器不支持时用页内放大，保留操作栏和水印。用户网页拦截右键菜单、F12 和常见检查元素、控制台、查看源码快捷键。浏览器菜单和系统录屏不受网页控制，客户端检查可能被绕过。

发现异常会隐藏画面、停止视频、断开 HLS 和互传、停止续期并触发原有 `DELETE /api/v1/me/playback-sessions/:id`。服务端以当前用户和发起播放的登录会话或游客设备为条件，幂等更新同一行。其他会话请求不改变记录。网页普通媒体后续鉴权与续期将拒绝已撤销的授权。断网时本地仍中断，撤销请求未送达时旧授权按原期限失效。已下载内容无法追回。用户主动重试会申请新授权。原生设备租约的时效见[受保护播放](protected-playback.md)。

### Android 与验收

[Android 播放窗口](../apps/mobile/uni_modules/yingke-device-playback/utssdk/app-android/PlayerWindow.kt)设置 `FLAG_SECURE`，Android 10 及以上同时请求禁止捕获播放音频。切后台保留窗口保护，导航离开后恢复先前策略。页面实例分别标识，旧页卸载不能解除新页保护。该策略可能限制投屏，不能阻止外部拍摄。iOS 本次仅共用水印。

先发布 API，再分别更新两个品牌用户网页和原生包。检查游客与登录账号、切集、暂停恢复、清晰度、横竖屏和全屏。测试环境中删除或隐藏水印、替换文字、移除视频或替换播放源，确认只有一次授权释放，返回前台不会自动恢复被中断的播放。检查另一台设备仍能播放。Android 真机需分别在进入播放器前及播放中开启录制，检查截图、录制画面、声音、全屏、切后台和退出后普通页面截图。

## 双品牌生成工程

[品牌与独立部署](brand-isolation-plan.md)记录了藕吧的原生包、Web 预览、测试 API 和截图范围。两端都在独立目录生成。执行 `pnpm mobile:configure` 后，使用输出的工程路径打包，原始 `apps/mobile` 不会被改写。藕吧正式包需设置 `NEXT_PUBLIC_REWARD_BRAND=ouba` 并传入 `--distribution direct_android`，使用独立云证书与包名。正式 [0.1.1 验收记录](app-updates.md)包含线上下载校验。下方既有应用身份和历史发布记录适用于呼拉圈。

## 手机与平板本地验收

2026-12-17 的[页面调整与接口](hulahoop.md#手机与平板适配)使用 HBuilderX 5.34 编译 Web。Chrome 按 320 × 568、393 × 852、768 × 1024 深色、1194 × 834 深色和浅色采集了 135 张页面截图，覆盖 71 张画板和 16 个空态或余额不足场景，未检测到页面级水平溢出。图片来自设计附件，浏览器使用本地模拟响应和 HLS 样片，订单、签到、赠送、评分和工单截图仅用于检查状态展示。

1. 在项目开发库与 Redis 可用时，执行 `pnpm --filter @shortvideo/api exec node ../../scripts/run.mjs tsx --test test/community.test.ts`。检查喜欢的跨账号隔离、取消喜欢、关键词创作者匹配、连载筛选和分页边界。验证重复赠送、最后一个彩虹圈的并发扣减、自送拒绝、守护榜、评分更新、全剧评论和累计播放去重。客户端执行 `pnpm --filter @shortvideo/mobile test` 和两端的 `typecheck`。本轮社区集成测试与 70 项移动端测试通过。
2. 在 393 × 852 的 C1 两行简介样例检查五张 63 × 46 的选集卡，首张左上角为 (20, 567)。整剧购买条为 353 × 43，左上角为 (20, 675)。播放按钮上沿为 762px。分别点第 4 集和购买整剧，核对确认页的购买范围和价格。关闭群聊或在客服打开时旋转再关闭，确认恢复原先的播放状态。平板从清晰度打开设置，检查「更多」中的评论、群聊和分享。
3. 在手机检查搜索空结果、换一批、筛选、评论失败重试、签到前后、购买与举报回执。进入创作者动态、守护榜与确认赠送页，核对回执与我的彩虹圈。检查无作品、无动态、空榜和余额不足。核对群分享草稿可编辑且不会自动发送。在播放中打开选集确认暂停，恢复后切换到 1.5 倍速并清屏。在平板横屏切换剧集顺序和第二集，旋转至 834 × 1194 后转回，确认视频节点未重建且继续播放。对照页见本机 `output/playwright/hulahoop-20261217/compare.html`。
4. Android 在隔离目录复用本机 Billing 和 WebRTC AAR，蒸汽模式字节码编译通过。编译器提示部分 `role`、`aria-*` 和 `tabindex` 属性不支持，原生插件需自定义基座。iOS 本地运行插件需要 Rosetta 2，本机缺少该组件，本轮未完成 iOS 编译。发布前须在两端真机核对横竖屏安全区、系统深浅色、辅助阅读、原生视频与支付。未联调 MinIO、真实支付和推送，未打包发布。

## 工具链与配置

根据 [DCloud 蒸汽模式说明](https://doc.dcloud.net.cn/uni-app-x/app-vapor.html)，Android 蒸汽模式需 HBuilderX 5.21+，iOS 需 5.11+，最低 Android 6.0 / iOS 15。工程启用 `uni-app-x.vapor=true`、样式隔离 2.0 和 bytecode，选用同时覆盖两端的 HBuilderX 5.21 或更新稳定版。当前 Android 云打包使用 `5.34.2026102909`；iOS 和两端真机仍需分别记录完整 HBuilderX/SDK/系统/机型验收版本。

1. 在 HBuilderX 中打开 `apps/mobile`，确认识别为 uni-app x，并在 manifest 可视化界面核对蒸汽模式与最低系统版本。
2. 当前项目已绑定开发者账号下的 DCloud AppID `__UNI__117FC0E`。本次 Android 测试包名为 `com.yingke.drama`，使用该账号的 DCloud 云端证书。后续版本需要保持 AppID、包名和签名一致；iOS 本轮使用测试 Bundle ID `com.yingke.drama`，发行证书/描述文件仍未匹配。仓库不保存签名私钥或登录凭证。
3. 默认构建直接连接 `https://api.hulaquan.tv/api/v1`，启动无需填写或保存地址，设置页不提供地址切换。旧版保存的 `yingke.apiBase` 不再参与请求并在启动时清理。开发者如需测试其他服务，只能在打包前执行 `pnpm mobile:configure --api https://your-domain/api/v1`；`--development` 仅允许开发 HTTP，不开放运行时地址设置。
4. 业务 API 与 `MEDIA_PUBLIC_BASE_URL` 统一媒体网关必须都能从设备访问。视频播放无需暴露 S3 endpoint；后台上传另配可达的受限签名上传入口。
5. 正式环境使用 HTTPS。开发 HTTP 的 Android 网络配置、iOS ATS 例外只应在开发构建中处理，不能全局放宽系统安全策略或改动其他项目配置。
6. 运行至 Android、iOS 设备；测试 release 正式包中的播放与切集。App 已移除开发连接设置，发布前应核验构建常量、填写隐私政策/用户协议和内容资质，完成商店审核要求。

## Android 安装权限与锁屏下载修复

更新组件通过专用 FileProvider 授予系统安装器临时 APK 读取权限；安装前检测未知来源授权，未授权时引导至本应用的系统设置。拒绝或返回页面保留已下载安装包，授权成功后仍需用户再次点击安装。

原生下载改为不导出的 `dataSync` 前台服务和有超时的 CPU 唤醒锁，服务自身负责截止时间、进度与完成结果。UI 挂起后读取持久状态，不以 JS 回调超时判定下载失败。支持同一不可变版本的单 Range 续传，原生进程被终止后由用户重试恢复。原生 Kotlin 编译、31 项移动测试和 12 项实际 HTTP 下载测试通过；测试入口及安全边界见 [Android 应用内更新](app-updates.md)。锁屏、Doze、安装器和厂商省电限制仍需在实际 Android 设备验收。

## Android 0.1.25 与网页同步发布（2026-12-13）

提交 `343751a` 的[双比例封面](cover-cropping.md)已上线。API、运营后台和创作者网站由 Git 自动部署，网页 App 单独构建。`app.hulaquan.tv` 的 263 个文件与本次构建的 SHA-256 全部一致。393px 视口实测精选 353×265、首页和剧场海报 111×148、热门榜和新剧榜缩略图 54×72、详情海报 393×524；线上 CP 榜当时没有条目。

按该提交冻结并逐一核对 305 个移动端文件。HBuilderX 5.34 预检 0 错误、0 警告，DCloud 云端证书正式打包成功。`com.yingke.drama` 的 `0.1.25` / `125` 最低 SDK 23，APK 为 36,572,722 字节，SHA-256 `d786213f8e72795f9cd51611619fc6d94b5eb422128744f62f38943dab2aad5e`。v2 签名证书与 124 一致；106 个字节码、163 份静态素材及两个脚本与本地发行编译一致，仅云端生成的 manifest 不同。保留 arm64 WebRTC 和个推。安装包 `apps/mobile/unpackage/release/apk/hulahoop-0.1.25-android.apk` 不入库。

北京时间 20:32，运营后台完成核验并发布可选更新，最低支持版本号保持 `1`。125 为唯一在发版本，124 已停止分发，个推已受理。124 查询到 125，125 无更新。直连和代理下完整下载摘要与 Range 字节均匹配。初次探测曾出现 HTTP 403、503；重新检查更新后，用发行源码中的 `UpdateTransfer.kt` 在 JVM 上完成全量下载及从 2 MiB 续传，两份 SHA-256 均与正式包一致。未验证本版真机安装、运行或通知实际送达。

## Android 0.1.24 与网页同步发布（2026-12-10）

功能提交 `b74ef37`、冷启动修复提交 `364a603` 已经 Clash 代理推送。按后者冻结 302 个移动端源文件，包含安卓页面溢出与叠加修复、签到弹窗交互、播放器短屏提示及更新通知。候选 `0.1.23` 在正式入口冷启动复验中发现轮播裁切，保留为已就绪而未发布；最终发布 `0.1.24` / `124`。

HBuilderX 5.34 免费云队列完成正式 APK，预检 0 错误 / 0 警告，大小 36,567,550 字节，SHA-256 为 `709f2a2007676df835c647c499026a1500cc7d6f5b41b46329023c8bbbadbf8d`。v2 签名延续 `0.1.22` 原证书，包名仍为 `com.yingke.drama`；103 个字节码和 163 个静态素材与冻结源码一致，269 个发行资源中仅云端生成的 manifest 变化，保留 arm64 WebRTC 和 UniPush SDK。安装包为 `apps/mobile/unpackage/release/apk/hulahoop-0.1.24-android.apk`，不提交仓库。

运营工作台界面完成分片上传、服务端验签并确认已就绪。浏览器原生发布确认框无响应后，使用同一工作台的同源管理接口，以独立登录会话、Origin、CSRF 和当前 `rowVersion` 完成发布；不是直接改库。北京时间 20:48 发布为可选更新，最低支持版本保持 `1`，当前只有一个发布版本；工作台回读显示“已发布”和“推送服务已受理”。线上 `122` 获取 `124`、`124` 无更新，Range 返回 `206`，完整 36,567,550 字节下载摘要匹配本地 APK。

Android 35 arm64 模拟器从 `122` 覆盖到内部候选 `123` 再覆盖安装正式 `124`，拉回已安装 APK 的摘要与正式包一致。直接冷启动生产首页，封面、剧名和观看按钮完整显示，进程保持运行，无本轮致命异常。冻结源码的隔离接口副本完成 24 页 × 320/393/430 三种宽度的 72 个场景回归；153 个列表项没有相交重叠。真实生产设备与真实支付仍未验收，详见[全页面验收](android-all-pages-audit.md)。

网页 App 用同一冻结源码构建，部署 `dpl_GibHFe7gcgGR5rdHg77JWZL4d8YF` 为 Ready，生产 `app.hulaquan.tv` 的 HTML 与 91 个资源摘要匹配，同源分类接口与 API 首页均为 200。API、运营和创作者 Git 自动部署均已 Ready，0045/0046 迁移与受限角色权限在加密备份后核验完成。

免费 UniCloud 中转已上传、配置签名入口及共享服务端密钥。此次正式发布首次请求获服务受理，在线模拟器实际收到系统通知，点击后显示 `0.1.24` 更新弹窗，完成真实下载、包校验、安装来源设置及 Android 系统确认安装；安装后版本为 124，拉回的 APK 摘要匹配正式产物。旧 `0.1.22` 没有推送 SDK，需先通过设置中的检查更新覆盖安装新包一次。用户确认尚未申请厂商账号，关闭 App 后的厂商离线送达仍未开通；不宣称 iOS 发行或厂商真机通过。配置及通知形式见[更新通知](app-update-notifications.md)。本轮移动 59 项行为测试、全工作区 221 项测试、工作区类型检查、仓库检查与 968 文件发布检查通过。

原始报告在忽略目录 `.local/release-0124/`，页面、修复前后、真实通知和工作台截图入口为 `output/playwright/release-0124/index.html`。

## Android 0.1.22 与网页同步发布（2026-12-10）

功能源码提交 `0c6c70d`，冻结 298 个移动端文件。包含运营／创作者三种用途封面裁剪、页面视觉调整、观看记录管理、新稿签到弹窗与 iOS 网页主屏幕 Toast。生产 0044 已在加密备份后应用，重复执行及 API 三个新字段读写权限核验通过；API、运营工作台及创作者网站由 Clash 代理推送触发 Git 自动部署，均为 Ready。

DCloud 免费队列完成 Android `0.1.22` / `122` 正式包，沿用 `com.yingke.drama`、既有 AppID 和发行证书。包大小 35,939,506 字节，SHA-256 为 `78e76112b713a37ad0e1a815a7ababf19950f00be08d8587e7ec9585e329d15f`；v2 签名与 `0.1.21` 一致，103 个打包字节码与冻结源码的发行编译一致，163 个静态素材与冻结源码一致，保留 arm64 WebRTC。APK 为 `apps/mobile/unpackage/release/apk/hulahoop-0.1.22-android.apk`，不提交仓库。

已通过运营工作台界面上传、服务端验签并发布为可选更新，最低支持版本号保持 `1`；只有一个当前发布版本。线上 `121` 获得 `122`、`122` 无更新，单 Range 返回 `206`，完整下载的 SHA-256 与本地 APK 一致。网页版由同一冻结源码构建，部署 `dpl_582EEC3F1YRtDbb8DrZHDpmWSboh` 为 Ready；`app.hulaquan.tv` 的 HTML 与 90 个资源摘要一致，同源分类接口及 API 首页为 200。

全仓 205 项测试、工作区类型检查、仓库检查与 952 个索引文件的发布检查通过。此前页面、签到及 iOS 网页提示的浏览器验收继续有效；本次未连接原生设备，尚未验证真机覆盖安装、触摸与锁屏恢复，也未生成新的 iOS 发行包。原始报告、加密备份及临时下载记录保存在忽略目录 `.local/release-0122/`，工作台截图位于 `output/playwright/release-0122/`。

## Android 0.1.21 与网页同步发布（2026-12-10）

以 `ef2ac7b` 冻结 283 个移动端源文件，包含本轮签到弹窗、完整已购选集、倍速、剧集数量和进度条调整。DCloud 免费云队列、HBuilderX 5.34 预检为 0 错误 / 0 警告，本地原生发行编译与正式云打包成功，生成 Android `0.1.21` / `121`（`com.yingke.drama`，34,095,716 字节）。v2 签名与 `0.1.20` 相同，103 个打包字节码文件与冻结源码的发行编译产物一致，保留 arm64 WebRTC。APK 为 `apps/mobile/unpackage/release/apk/hulahoop-0.1.21-android.apk`，SHA-256 为 `6d26007e01815bde27d15393910648b726550935361505b66b6c6fe2bbc02f10`。

通过运营工作台同源管理接口上传 11 个分片，服务端验签、版本及清单核验通过，发布为可选更新；最低支持版本号保持 `1`。线上核对 `120` 获取 `121`、`121` 无更新，Range 返回 `206`，完整分发下载的大小与 SHA-256 匹配本地安装包，当前仅有一个发布版本。

网页由同一冻结源码重新编译，Vercel 部署 `dpl_GWKVBEh35BskaMiehLfkEGPNAsr4` 为 Ready，`app.hulaquan.tv` 已指向该产物。线上首页与同源分类接口均为 200，8 个入口、播放器及签到资源摘要与构建产物一致。移动端原有 45 项行为测试、全工作区类型检查与仓库检查已通过，另外重跑 10 项更新控制测试通过。本轮没有连接 Android 设备，未完成覆盖安装或触摸真机验收，也未构建 iOS 发行包；iPhone 集末错误和后台播放仍按[反馈报告](feedback-2026-12-10.md)保留待验收边界。

构建、源码摘要、APK 核验、后台发布和网页验收记录保存在本机忽略目录 `.local/android-0121-release.xkudprhm/`。原始任务响应含临时链接，不提交仓库。

## Android 0.1.20 与网页同步发布（2026-12-09）

以 `84aa1af` 的 281 个移动端源文件及本次版本号更新构建。DCloud 免费云打包使用原 AppID 和签名，生成 Android `0.1.20` / `120` 正式 APK（`com.yingke.drama`，34,092,916 字节）。安装包通过 v2 签名检查，证书与 `0.1.18` 相同；播放、购买和订单页字节码匹配发行构建，包内含 arm64 WebRTC 库。Android 35 模拟器完成从 `0.1.18` 覆盖安装和启动。40 项移动测试、类型及仓库检查通过。

运营工作台完成 11 个分片上传和服务端验签，发布为可选更新，最低支持版本保持 `1`。线上 `0.1.18` 可查到更新，`0.1.20` 返回无更新，下载入口的 Range 返回 `206`，完整 APK 的 SHA-256 与本地产物一致。网页 App 使用同一份业务代码重新构建并部署到现有生产域名，核对线上首页、播放器脚本与构建产物的摘要，以及同源分类接口。未更新 iOS；Android 付费互传仍需生产设备租约配置和真机验收，现有授权 HTTPS 播放可用。安装包在 `apps/mobile/unpackage/release/apk/hulahoop-0.1.20-android.apk`，不提交仓库。

## Android 0.1.11 邮箱账号与更新修复云构建（2026-12-03）

本轮在 `414f931` 冻结 239 个移动端源文件，包含最新字体和页面布局、邮箱注册/登录/绑定/找回密码及账号安全调整，并保留安装授权、专用 FileProvider、锁屏前台下载和单 Range 续传修复。使用独立工程 `.local/android-0111-app`，所有源文件摘要与提交完全一致，后续工作区修改不会混入正在进行的云构建。继续使用原 AppID、包名、DCloud 云端证书和自有 API 域名，不启用广告、付费加速或 SourceMap。

31 项移动行为测试、移动类型检查、32 个 uvue 静态检查及 HBuilderX 预检 0 错误/0 警告、本地完整 Android 发行编译通过。DCloud 免费云任务已完成 `OK/success`，生成 `0.1.11` / `111` 正式 APK。大小 `29,155,183` 字节，SHA-256 为 `234a02e84df1487f2219f6908bf1f6e9e0351590fa843b25cf5e78ad14ae2015`；v2 签名与 0.1.9 一致。94 个编译产物与本地发行编译、141 个静态资源与冻结源码逐一一致。实际 APK 清单确认安装权限、非导出的 `dataSync` 前台服务和专用 FileProvider 存在；Provider 资源经资源表定位，唯一文件根为私有 `yingke-updates/`。后台十个分片上传、服务端签名/清单核验及可选发布通过，最低支持版本保持 `1`；109 获取 111、111 无更新，完整私有网关下载摘要一致，只有一个发布版本。已预热缓存的旧版 109 在新版本发布后，用尚未到期的原凭证仍返回 403。真机安装和锁屏恢复尚待验收。原 0.1.10 仅含更新修复的安装包已完成云构建、原签名延续和服务/Provider 结构核验，但没有对外发布；以包含新代码的 0.1.11 继续验收。

APK 分发的服务端私有缓存与断点续传已部署，见[部署记录](vercel-deployment.md#2026-12-03-android-更新下载链路)。产物为 `apps/mobile/unpackage/release/apk/hulahoop-0.1.11-android.apk`。验证报告为 `.local/android-0111-verification.json`、`.local/android-0111-asset-verification.json`、`.local/android-0111-structure.json` 和 `.local/cloud/android-0111-update-acceptance.json`。源记录与提交证明为 `.local/android-0111-source-record.json`、`.local/android-0111-committed-source.json`；原始云日志只保存在忽略目录，不公开临时认证或下载链接。本轮仅打 Android，未知来源授权、覆盖安装、锁屏/Doze、厂商省电行为与大陆网络下载速度仍需真机验证。

## Android 0.1.9 账号与社区更新云构建（2026-12-03）

使用既有 HBuilderX `5.34.2026102909`、AppID、`com.yingke.drama` 和原 DCloud 云端证书，经免费队列生成 `0.1.9` / `109` 完整正式 APK。`iscustom=false`、`sourceMap=false`，广告和付费加速均未启用。包含社区消息、评论互动、创作者主页、账号安全/手机号换绑、封面加载及 Android 更新下载进度修复；API 固定为 `https://api.hulaquan.tv/api/v1`。0.1.8 已有仅含进度修复的构建，因此本轮使用更高版本号。

预检 0 错误/0 警告、本地发行编译与云任务 `OK/success` 通过；本轮 28 项移动测试、完整 136 项行为测试及工作区类型/静态检查通过。APK 大小 `26,127,039` 字节，SHA-256 为 `8ffb31b010c181557a158cb0afe1e48f6540c3d15334603b1ee500c9c8642419`；v2 签名与 0.1.8 一致，release 标识和既有原生模块存在。94 个编译产物与本地发行构建、141 个静态资源与源码逐一一致。提交云端的 235 个源文件摘要未变化，全部匹配已推送提交 `9c84be2`。

产物为 `apps/mobile/unpackage/release/apk/hulahoop-0.1.9-android.apk`，仅保存在忽略目录。后台九分片上传、服务端 APK 签名/清单核验及可选更新发布通过，最低支持版本保持 `1`；107 得到 109，109 无更新，完整私有网关下载 SHA-256 一致，只有一个发布版本。配套新加坡 API/后台/创作者网站自动部署及新增迁移已经验收，见[部署记录](vercel-deployment.md#2026-12-03-账号社区与封面优化发布)。

报告位于 `.local/android-019-verification.json`、`.local/android-019-asset-verification.json`、`.local/cloud/android-019-update-acceptance.json`；源记录、提交匹配证明和快照为 `.local/android-019-source-record.json`、`.local/android-019-committed-source.json`、`.local/android-019-source/`。原始云日志含临时下载地址，仅在忽略目录保存。未连接 Android 真机，覆盖安装、消息页面、换绑、更新进度、旋转/拖动、弱网及后台恢复仍待真机验收；本次未打 iOS 包。

## Android 0.1.8 更新进度修复云构建（2026-12-03）

使用 HBuilderX `5.34.2026102909` 和 DCloud 免费队列生成 `0.1.8` / `108` 正式 APK。更新页独立读取 Android 原生下载进度，由单次原生回调接收下载和校验结果。已验证包名为 `com.yingke.drama`、v2 签名证书与 0.1.7 一致、包内含新版下载组件及超时错误码，85 个字节码产物与本地发行编译一致。

安装包为 `apps/mobile/unpackage/release/apk/hulahoop-0.1.8-android.apk`，大小 26,069,070 字节，SHA-256 为 `41b0479350d53ee16e0f262e7168feeb92f4a4bcc8505dfcb54de574e75354bb`。可将 APK 传到手机直接覆盖安装，保留本机数据。28 项移动端测试、工作区类型检查及静态检查通过。0.1.8 尚未通过后台对外分发，真机覆盖安装和应用内更新仍待验收。

## Android 0.1.7 登录与播放更新云构建（2026-12-03）

使用既有 HBuilderX `5.34.2026102909`、AppID、`com.yingke.drama` 和原 DCloud 云端证书，经免费队列生成 `0.1.7` / `107` 完整正式 APK，`iscustom=false`、`sourceMap=false`，未启用广告或付费加速。包含登录界面、品牌图标、空状态、播放器旋转/进度/恢复与连载状态展示；API 固定为 `https://api.hulaquan.tv/api/v1`。

预检 0 错误/0 警告、本地发行编译、云任务 `OK/success`、24 项移动行为测试及工作区类型与静态检查通过。APK 大小 `26,067,303` 字节，SHA-256 为 `36ff1fd60ea02437ef4ad069be3e90f389159d59d0f693d8f47f0ead00735cca`；v2 签名与 0.1.6 一致，release 标识及安全存储、更新、群聊、支付与商店原生类存在。85 个包内编译产物与本地发行构建逐一一致，登录字节码不同于旧版，138 个静态资源与源码逐一一致。提交云端的 226 个源文件摘要未变化，并全部匹配已推送提交 `fd09f35`。

产物为 `apps/mobile/unpackage/release/apk/hulahoop-0.1.7-android.apk`，只保存在忽略目录。后台九分片上传、服务端 APK 签名/清单核验及可选更新发布通过，最低支持版本保持 `1`；106 得到 107，107 无更新，完整私有网关下载 SHA-256 一致，只有一个发布版本。配套 API、后台、创作者网站 Git 部署与独立媒体 Worker 发布均已在新加坡就绪，详见 [部署记录](vercel-deployment.md#2026-12-03-当前工作区发布与-android-017-配套服务)。

本机报告为 `.local/android-017-verification.json`、`.local/android-017-asset-verification.json`、`.local/cloud/android-017-update-acceptance.json`；源文件记录、提交匹配证明和快照为 `.local/android-017-source-record.json`、`.local/android-017-committed-source.json`、`.local/android-017-source/`。原始云任务日志含临时下载地址，继续仅在忽略目录保存。未连接 Android 真机，覆盖安装、登录界面、旋转、拖动、弱网及后台恢复仍待真机验收；本次未打 iOS 包。

## Android 0.1.6 播放器更新云构建（2026-12-02）

使用既有 HBuilderX `5.34.2026102909`、AppID、`com.yingke.drama` 和原 DCloud 云端证书，经免费队列生成 `0.1.6` / `106` 完整正式 APK，`iscustom=false`、`sourceMap=false`，未启用广告或付费加速。包含当前播放器横竖屏适配、完整画面比例、进度条与拖动、过期回调隔离和前台恢复改动；API 仍为 `https://api.hulaquan.tv/api/v1`。

预检 0 错误/0 警告、本地发行编译、云任务 `OK/success`、23 项移动行为测试、移动类型及仓库检查通过。APK 大小 `25,349,101` 字节，SHA-256 为 `e2a43e483e6160e5e1d7f2e74e2e54bd812c5780245304b5a6209abb57daac4b`；v2 签名与 0.1.5 一致，release 标识及原生插件存在。82 个包内编译产物与本次本地发行编译逐一一致，播放器字节码不同于旧版，构建期间 217 个源文件摘要未变化。

产物为 `apps/mobile/unpackage/release/apk/hulahoop-0.1.6-android.apk`。已通过现有后台九分片上传、服务端 APK 签名/清单核验，发布为可选更新，最低支持版本保持 `1`；105 得到 106，106 无更新，完整私有网关下载 SHA-256 一致，只有一个发布版本。报告为 `.local/android-016-verification.json`、`.local/cloud/android-016-update-acceptance.json`；源记录及源码快照为 `.local/android-016-source-record.json`、`.local/android-016-source/`，原始任务日志均留在忽略目录。未连接 Android 真机，覆盖安装、旋转、拖动、弱网及后台恢复仍待真机验收；本次未打 iOS 包。

## Android 0.1.5 自有域名云构建（2026-12-02）

使用官方 HBuilderX `5.34.2026102909`、既有 AppID `__UNI__117FC0E`、包名 `com.yingke.drama` 和原 DCloud 云端证书，免费队列生成 `0.1.5` / `105` 正式 APK；`iscustom=false`、`sourceMap=false`。预检 0 错误/0 警告，云任务终态 `OK/success`，没有付费加速。

构建配置固定为 `direct_android`，默认 API 为 `https://api.hulaquan.tv/api/v1`。APK 资源确认包含新域名，未包含旧 API 地址、示例地址或手动保存地址入口；页面字节码与当前构建一致，安全存储、群聊、应用更新、支付及商店原生类存在。APK v2 签名与上一版一致，release 标识通过，大小 `25,346,533` 字节，SHA-256 为 `fc00c5b8666fd9dc5a59e147e9e6896a8a46978658033f81ce04f95fddba30fb`。

产物为 `apps/mobile/unpackage/release/apk/hulahoop-0.1.5-android.apk`，仅保存在忽略目录。已通过新后台上传九个分片、服务端签名核验并发布为可选更新，最低支持版本保持 `1`；104 得到 105，105 无更新，完整私有网关下载 SHA-256 一致。线上报告为 `.local/cloud/android-015-update-acceptance.json`。源文件摘要、打包终态与校验报告分别为 `.local/android-015-source-record.json`、`.local/android-015-cloud-build.json`、`.local/android-015-verification.json`。本轮 21 项移动行为测试、工作区类型检查与 28 页 uvue 静态检查通过；没有连接 Android 真机，覆盖安装、播放拖动/弱网/后台恢复与真实支付仍待验收，iOS 未重新打包。

## 历史 Android 云打包记录与复现

### Android 0.1.3 完整安装包（2026-12-02）

本次打包包含当前呼拉圈品牌、20 个页面、社区评论与粉丝群、创作者入驻、客服反馈、追剧与播放交互更新。使用 HBuilderX `5.34.2026102909` 和免费 DCloud 云队列，`iscustom=false`、`sourceMap=false`、广告关闭；预检 0 错误/0 警告，本地发行编译及云端终态 `OK/success` 均通过。继续使用既有 AppID、`com.yingke.drama` 和 DCloud 云端证书，不更换安装身份。

| 项目       | 结果                                                                               |
| ---------- | ---------------------------------------------------------------------------------- |
| 版本       | `0.1.3` / `103`，应用名「呼拉圈」                                                  |
| APK        | `apps/mobile/unpackage/release/apk/hulahoop-0.1.3-android.apk`（忽略，不提交 Git） |
| 大小       | `25345453` 字节                                                                    |
| SHA-256    | `c280a54bbbd5c7736d6d60bff058f94f68b8cc5c3ffc020613b2e604c54b47be`                 |
| 签名与标识 | v1/v2 通过、与旧版证书一致；`debuggable=false`，非 testOnly                        |
| 原生组件   | 群消息流、安全存储、应用更新、收银台、商店桥接和 BillingClient 均存在              |
| 更新发布   | 既有后台上传 9 个分片，服务端签名/内容核验后发布；最低支持版本为 1，可选更新       |

移动端 21 项行为测试、API 74 项行为测试、独立发布源码类型检查、全仓 `pnpm check`、API 打包及后台生产构建通过。补齐云端 0019/0020 迁移、受限角色授权及配套 API/后台部署后，实测公开查询、匿名拒绝、入驻审批、客服工单归属、两个账号的 SSE 消息和退群拒绝发言。临时验收账号与数据已清理。0.1.2 查询得到 103、103 查询无更新，网关完整下载的 SHA-256 与本地 APK 一致，只有一个发布版本；支付仍关闭。

产物报告 `.local/android-013-verification.json`，线上更新及接口报告分别为 `.local/cloud/android-013-update-acceptance.json`、`.local/cloud/android-013-services-acceptance.json`；发布源码快照及哈希在忽略目录保存。原始云打包日志可能包含临时认证链接，不公开。未连接 Android 真机，覆盖安装、未知来源授权、页面手势、弱网和后台恢复仍待设备验收。

### Android 0.1.1 完整安装包（2026-12-01）

本次使用免费云队列、既有包名和 DCloud 云端证书，仅打 Android，`iscustom=false`、`sourceMap=false`，不启用广告。预检 0 错误/0 警告，HBuilderX 发行编译成功，云任务终态 `OK/success`。CLI 最初仅返回远端产物，随后下载并核验 APK；没有升级付费打包计划。

| 项目       | 结果                                                                                                 |
| ---------- | ---------------------------------------------------------------------------------------------------- |
| 版本与包名 | `0.1.1` / `101`，`com.yingke.drama`                                                                  |
| APK        | `apps/mobile/unpackage/release/apk/yingke-0.1.1-android.apk`（忽略，不提交 Git）                     |
| 大小       | 24,101,373 字节                                                                                      |
| SHA-256    | `f4ce4aa9b7ada38c5e57779646fdbf41b5a00d4bb8b11bebc52b2508d519f3c0`                                   |
| 签名       | apksigner 校验通过，证书 SHA-256 与旧包一致                                                          |
| 包内容     | 直连 Vercel API；无占位 API、无保存连接地址入口；含收银台、安全存储、商店桥接和 BillingClient 原生类 |

15 项移动行为测试、移动类型检查、全仓格式/仓库/uvue 检查通过。产物核验报告保存在忽略目录 `.local/android-011-verification.json`，云状态日志包含临时下载链接，禁止公开。包内验证不能替代真机启动、更新安装、登录和 HLS 播放验收；真实支付仍关闭。

### 先前构建记录

2026-12-01 App 默认连接已改为现有 Vercel API，移除所有构建中的地址输入/保存入口和本地地址覆盖。15 项移动行为测试、8 项隔离构建配置用例、全仓类型检查、格式/仓库/17 个 uvue 静态检查通过；线上 `/health`、分类、首页与支付方式查询均返回 200，支付仍关闭。Android 新一轮预检被 `tasks.repeated-submission` 拒绝（同一 App 的旧云打包任务仍进行中），未生成含本次连接改动的新安装包，真机直连仍待验收。

创作者中心的入口、作品加载及统计见[创作者专题](creators.md)。HBuilderX 5.34 已完成含创作者页面的 Android 本地编译。iOS 模拟器目标完成页面编译，因缺少完整 Xcode 跳过收银台 UTS 插件编译。两端真机登录及数据展示待验收。

下述 APK 在本轮安全改动前生成，不包含新增 HLS 租约与原生安全存储。

2026-11-26 重新核对后 HBuilderX 登录已生效，新版 Android 预检返回成功，0 错误/0 警告，本地发行编译通过；新云包仍排队，日志为 `.local/native-security-build.log`。安装官方 `uts-development-android` 1.4.9-2026092218 运行扩展后，移开生成插件缓存重新执行 `launch app-android --compile true`，编译成功。核对新 `index.jar` 含 `uts/sdk/modules/yingkeSecureStore/SecureCredentials.class`，新 DEX 含 AndroidKeyStore 与 AES/GCM/NoPadding 标识。该结果证明原生插件编译，不代替最终 APK 或真机行为验收。

iOS 云端编译发现并修复原有收银台桥接的 `URL?` 解包错误；重试随后在发行归档因证书对应 `com.pb.package` 与测试 Bundle ID 不一致而失败，不能作为发行成功。随后使用 `--iscustom true --ios.channels simulatorArm64` 完成 arm64 模拟器基座云构建并下载，服务端返回 `terminal: true`、`result: success`。产物 `apps/mobile/unpackage/debug/Pandora_simulator_debug_vapor.app` 的平台为 `iphonesimulator`，最低 iOS 15.0；包含 `unimoduleYingkeCheckout.framework` 和 `unimoduleYingkeSecureStore.framework` 两个 arm64 Mach-O 原生库，已核对安全存储类与 Keychain service 标识存在。日志仅保存在 `.local/native-ios-simulator-artifact.json`。此调试基座不能作为发行包；正式 release 的 `ios.channels` 也不能替代匹配签名资料。本机仅有 Command Line Tools，无完整 Xcode，未运行 iOS 模拟器或真机。

2026-11-26 完成正式包类型（非调试基座）的开发测试 APK。它没有经过商店发行与业务真机验收。

| 项目       | 结果                                                                                    |
| ---------- | --------------------------------------------------------------------------------------- |
| 构建环境   | macOS arm64，HBuilderX `5.34.2026102909`                                                |
| 应用       | 映刻，`com.yingke.drama`，`0.1.0` / `100`                                               |
| 系统与 CPU | minSdk 23，targetSdk 36，仅 `arm64-v8a`                                                 |
| 签名       | DCloud 云端证书；apksigner 校验 v1/v2 通过                                              |
| APK        | `apps/mobile/unpackage/release/apk/yingke-0.1.0-android.apk`                            |
| 文件大小   | 23,380,830 字节                                                                         |
| SHA-256    | `cac3b658db9d0bfc5b895e62bba79fe0401fe8e6463be779d774d69697042a43`                      |
| 本地检查   | 16 个 uvue 语法/资源检查、控制器 typecheck、7 项行为测试通过；发行编译无 CSS 错误或警告 |

在仓库根目录使用当前安装版本的 CLI：

```bash
HBUILDERX_CLI=/Applications/HBuilderX.app/Contents/MacOS/cli
"$HBUILDERX_CLI" project open --path "$PWD/apps/mobile"
"$HBUILDERX_CLI" pack --project "$PWD/apps/mobile" \
  --platform android --android.packagename com.yingke.drama \
  --android.androidpacktype 3 --precheck true
```

先在 HBuilderX 登录对应账号；DCloud 若要求重新验证手机号，需由账号持有人在开发者中心完成。预检输出 `ok: true` 后，按提示核对警告，再提交：

```bash
"$HBUILDERX_CLI" pack --project "$PWD/apps/mobile" \
  --platform android --android.packagename com.yingke.drama \
  --android.androidpacktype 3 --ignoreWarnings true --async true --json true
```

保存返回的任务 ticket，再使用 `pack artifact --project "$PWD/apps/mobile" --ticket <ticket> --json true` 查询。`terminal: true`、`result: success` 表示完成；`artifact.remoteOnly: true` 时仍需从返回的下载地址下载 APK，并核验文件内容和签名。返回信息可能包含临时登录链接，日志仅放被忽略的 `.local/`，不要提交或公开。预检不能替代编译成功，CLI 退出码为 0 也不单独证明构建成功。

本次初次安装插件时，npm 源缺少特定版本，编辑器备用地址超时；从 DCloud 官方版本索引对应的 ZIP 下载插件，匹配索引 MD5 后离线安装并重启，才完成构建。不要以任意新版本或非官方插件替代。`.hbuilderx/` 与 `unpackage/` 为本机构建生成文件，已在 Git 与格式检查中忽略。安装包、签名私钥与登录资料不提交仓库。

原生兼容修正包括：用简单间距 class 与 margin 替代不支持的 `gap`；文本行数使用组件 `max-lines`；滚动方向使用 `direction`；遮罩使用四边定位，选集面板改用受支持的高度和弹性滚动区。调试编译仍提示现有 `role` / `aria-label` 在原生 view 上不支持，原生无障碍交互需单独补充验收。

新安全版本默认直连 Vercel API，媒体地址由服务端授权返回。`pnpm mobile:configure` 无参数会生成采用默认连接的独立副本；`mobileDistribution=unconfigured` 只关闭购买，不影响浏览和登录。修改构建地址后需重新生成并安装原生包，旧安装包不会自动更新。支付默认关闭，真实商户与真机仍需按专题文档验收；历史 APK 成功不能作为新安全插件编译成功的证明。

## 页面与数据

主导航为发现、追剧、社区、我的。发现顶部的「推荐」进入沉浸视频流，「剧场」打开分类浏览。追剧内含追剧与已购买。我的提供观看记录、账单、创作者入驻、设置和反馈；详情可打开全部选集。逐页设计与验收入口见[呼拉圈 App 与社区验收](hulahoop.md)。分类、封面、轮播、推荐、集号、片单都来自 Hono，未上线内容通过权威播放接口拒绝。

发现页的「热门榜单」默认打开热门榜。切换到 CP 榜可查看双头像、剧名，使用彩虹圈打榜并打开月奖规则，流程见 [CP 榜专题](cp-rankings.md)。

发现页精选轮播采用实际海报叠卡。自动轮播、左右手势和圆点选择均触发同一翻卡过程：前卡向后翻落，后卡抬起、转正并进入前景。切换完成后更新圆点和点击目标，动画期间阻止重复切换与误跳转。单张轮播直接展示，数据刷新按轮播 ID 保留当前卡片；离开页面、进入剧场或打开签到时暂停自动轮播，返回后重新计时。精选轮播使用 4:3，播放与详情入口不变。

本轮 66 项移动行为测试、类型与模板检查通过，Vue 源组件预览覆盖切换、自动暂停、点击目标、单张/空数据及 320/393/430px 布局。2026-12-12 在发布机安装并校验 HBuilderX 5.34.2026102909，使用其内置 uni-app 编译器完成 Web 生产构建；完整产物通过当前首页数据的双轮播切换、按钮横向布局和剧场入口检查。标准 `publish web` 入口要求 DCloud 登录，本次直接调用同一官方内置编译器完成 Web 构建。构建上下文与摘要保存在忽略目录 `.local/featured-carousel-release/`。2026-12-12 完成 Vercel 授权，经 Clash 将提交 `aa0dddc` 的网页产物发布为 `dpl_6Ugwc1xGKvNLLZpvtMQ8muMziode`，生产 `app.hulaquan.tv` 已绑定该 Ready 部署。线上 HTML、脚本、样式与静态素材共 263 个文件的 SHA-256 全部匹配构建产物；真实同源首页、分类与剧目接口均为 200，浏览器实测叠卡切换、自动轮播、海报加载与剧场返回通过。Android/iOS 原生编译和真机验收待完成。

App 采用 Figma 粉色主题，沉浸播放使用深色背景，交互使用原生安全区与至少 44px 的主要图标点击区域。图标复用设计源 SVG，`pnpm design:icons` 从原始矢量生成 native/tabBar 使用的 PNG，避免依赖平台对 SVG 着色的差异。

游客设备 token 与正式访问/刷新会话通过 UTS 存入 Android Keystore 加密存储和 iOS Keychain，服务端保存 HMAC，不在日志打印。正式账号优先，并发刷新合并，退出后旧响应不能恢复身份；正式注册/登录可迁移游客片单。详细安全边界见[用户账号](user-auth.md)。安全插件代码已接入，最终原生包与真机验收状态见上文；缺少插件时失败关闭，不回退明文。

直连微信/支付宝通过 `uni.requestPayment`；[ZPAY 微信/支付宝](zpay.md)、Stripe 与钱包通过 UTS 桥接打开系统收银台，再以服务端查单结果确认权益。原生支付模块、公开 APP ID 与签名资料需在 HBuilderX 配置。商店内购与恢复购买原生桥接已编写；商店沙箱及 UTS 桥接真机验证尚未完成；`app_store` / `google_play` 配置拒绝外部付款，见[购买专题](commerce.md)。

ZPAY 接入的本地验证记录见 [ZPAY 专题](zpay.md)：2026-12-01 Android HBuilderX 编译通过并核验收银台插件白名单；iOS 因签名/完整 Xcode 环境限制未完成原生插件编译，真实收款与两端真机仍待验收。

外部收银台的结果页可通过 `com.yingke.drama://payment/return` 唤起 App。Android 在 manifest 注册，iOS 在 Info.plist 注册。原生 SDK 取消或回到前台时回调尚未送达，客户端会解除处理中状态并查单，支付结果仍由服务端核对。验收分别测试冷启动、系统返回键退出收银台后继续付款、再次唤起时复用订单、订单过期与迟到到账，以及登录过期后恢复。正式安装包需要重新打包。网页与 App 均由服务端核对本人订单后再显示购买结果，见[购买专题](commerce.md#正常购买流程)。

## Android 0.1.15 推荐流画面比例修复（2026-12-08）

DCloud 免费云打包生成 Android 正式 APK `0.1.15` / `115`，包名 `com.yingke.drama`，大小 30,318,392 字节，SHA-256 为 `eb7e0818179b02c23f08195d4bae5b59bcc0c119a7a87ee4a405b12c87e02ba5`。签名延续 0.1.14，包内播放器字节码与冻结源码编译产物一致。本地 APK 为 `apps/mobile/unpackage/release/apk/hulahoop-0.1.15-android.apk`。

配套 API 单独发布并在线验证推荐片源返回成片宽高。经 Chrome 在[运营后台](https://admin.hulaquan.tv/app-releases)上传、验签并发布为可选更新，线上更新接口与完整下载校验通过。Android 真机覆盖安装及横竖屏连续刷片仍待验收。

## Android 0.1.16 剧目详情崩溃修复（2026-12-09）

0.1.15 在 Android 35 模拟器从海报进入剧目详情时，渲染条件引用未声明的值，触发原生 `SIGABRT`，应用重启后回到发现页。详情页改为直接显示剧目简介，初始化整剧价格，并让模板条件返回布尔值。

使用 HBuilderX 5.34 编译修复代码，在 Android 35 模拟器验证详情、全部选集及免费集开播和进度推进，点选付费集可打开对应的购买确认页。`pnpm check`、35 项移动测试、移动类型检查和网页生产构建通过。Android 真机仍待验收。

DCloud 云打包生成正式 APK `apps/mobile/unpackage/release/apk/hulahoop-0.1.16-android.apk`，大小 30,318,125 字节，SHA-256 为 `2871924de9cd0378e64592907c36829e901440cd95c78017ee67ee11971f2042`。签名与 0.1.15 一致，包内脚本和详情字节码与发行编译产物一致。已在 Android 35 模拟器覆盖安装 0.1.15，并再次验证详情选集和播放进度。应用内更新尚未发布。

## 播放控制器

- 有两档片源时，点击播放进度旁的「清晰度」可选自动、720p 或 480p。自动模式在蜂窝或未知网络上优先以 480p 起播，具体策略见[自适应画质](video-playback-performance.md#自适应画质)。切换沿用当前播放授权、进度和暂停状态，失败时尝试恢复原档。同一播放页切集会优先使用上次选中的档位。旧片源只有单档时继续播放。验收需覆盖播放和暂停中切换、切换失败、切集以及设备授权的付费分集。
- 播放页支持随设备旋转。画面按原比例完整显示，横竖屏切换只调整布局，继续使用当前视频节点和播放地址。iPhone 的原生支持方向由 `Info.plist` 声明。
- `PlaybackController` 隔离授权与进度。视频节点及其回调绑定本次播放的 generation，丢弃旧集的时间、结束及错误事件。每次切集停止前一个视频，卸载后停止处理回调。
- 剧集和沉浸推荐的进度条跟随原生播放器的实际位置和时长，首个有效时长回调前使用服务端时长。拖动时预览时间，松手后定位。每 10 秒、暂停、切集和隐藏时尽力保存，服务端按会话与序号处理乱序写入。
- 本集结束后按本地开关自动播放下一集；选集浮层暂停背景视频，关闭后恢复。支持上下滑动切集，列表只提供已发布集号。
- 沉浸推荐覆盖所有已上线剧目的可播免费分集。上滑看下一集推荐，下滑回到上一条，每条循环播放。翻页按分集 ID 去重，同一部剧的不同集可以跨页出现。网页支持滚轮切换，默认有声，音量由系统调节。浏览器阻止自动开播时显示「点击播放」，切换片源沿用当前视频元素。验收时检查同剧跨页切集、首次开播、点击后继续刷视频及离开后的声音状态。无可播免费内容时显示空态，可重试或前往剧场。
- App 和网页推荐按视频实际宽高适配。横屏和方形视频居中完整显示，竖屏视频在竖屏窗口铺满。App 从播放授权读取成片宽高，尺寸缺失时完整显示画面。验收时来回刷过横屏、方形和竖屏片源，再旋转设备或窗口、切换 480p 与 720p，确认画面比例与续播位置。
- AES-128 HLS 租约初始 180 秒，播放页可见时通常每 60 秒认证续租，绝对上限 2 小时。手机隐藏或离开播放路由时暂停并停止定时续租，返回后复用有效租约，并按离开前的播放或暂停状态继续。桌面网页仅切换标签页或窗口时保留播放与续租，浏览器限制和最终复核边界见[本轮反馈验收](feedback-2026-12-10.md)。租约过期后重新授权；切集和卸载时尽力释放。仍由媒体网关校验每个请求。

## 账号与购买验收

两端验收邮箱注册、登录、绑定、重置密码、验证码冷却与限次、多设备撤销和账号注销。设备接管及注销验证码发往已绑定邮箱。检查旧手机号请求被拒绝、切换账号后的迟到请求被丢弃，以及切后台和网络中断的恢复。支付在真实商户测试配置下核对创建、拉起、取消、返回、迟到通知、订单恢复、金额不符与全额退款。购买结果页依赖服务端核验，StoreKit 与 Play Billing 分开验收。钱包与订单详见[购买专题](commerce.md)。

头像从「我的 → 账号与安全」选图，使用当前正式会话上传。Android 使用系统图片选择器，iOS 使用相册选择，用户网页版使用浏览器文件选择。真机核对选图、取消、图片大小提示、断网后的重试及返回「我的」后刷新头像。跨端与异常验收见[用户账号](user-auth.md#更换头像)。

2026-12-03 在 Web 预览用模拟接口验证邮箱注册、找回密码、旧手机号链接跳转，以及仅绑定手机号的老账号绑定邮箱、设置密码并重新登录。请求记录中，手机号仅用于注销验证码。HBuilderX Android 编译和 iOS 页面编译通过，iOS 原生插件编译及两端真机仍待验收。

## 真机验收

| 场景                                      | 预期                                                       |
| ----------------------------------------- | ---------------------------------------------------------- |
| Android/iOS 首次打开                      | 安全区正确、分类/轮播/海报加载、无服务端凭证               |
| 搜索、筛题材、追剧、历史                  | API 数据与状态一致，加载/空白/错误/分页正常                |
| 详情开始观看、选第 31 集及最后一集        | 使用实际集号；不存在/未发布集不可播放                      |
| 快速切集和旧授权晚返回                    | 一个视频发声，新集不被旧响应或结束回调替换                 |
| 暂停、拖动、后台/前台、锁屏、系统打断     | 时间与画面对应，隐藏时停止声音，返回后按离开前状态恢复     |
| 横屏和竖屏视频，播放及暂停时分别旋转设备  | 画面按比例完整显示，进度持续跟随，旋转期间无新播放授权请求 |
| 短暂离开播放器与租约过期后返回            | 有效租约复用原地址，过期租约重新授权                       |
| 加密 HLS、拖动、续租、弱网/断网与租约到期 | 明确中断提示；重试恢复，不死循环申请                       |
| 下架后新开/切集                           | 新授权拒绝，即使首页元数据仍短暂陈旧                       |
| 字体放大、小屏、长标题、横竖屏/旋转       | 无关键控件遮挡，点击区域与文本可读                         |
| 正式 release 包                           | 两端真机测开播、切集、内存和耗电，记录工具链与机型         |

这些项目目前是待执行验收，不是已通过记录。与后端共享的行为覆盖见 [开发实现与验证](implementation.md)。

## 商店内购构建与验收

新增 `yingke-store` 插件：iOS StoreKit 2、Android Play Billing `8.3.0`；购买与恢复使用商店账号绑定和服务端核验，iOS 只在记账后 finish，Google 在服务端确认。发行配置命令需传 `--distribution app_store|google_play|direct_android`，具体见[商店内购](store-purchases.md)。尚未开通商店开发者账号，不发起真实购买。

本轮 Android Kotlin 文件已用 HBuilderX 内置 Kotlin/JDK、android.jar 与官方 Billing AAR 独立编译；Android/iOS 云打包预检均为 0 错误/0 警告。完整 HBuilderX Android 本地编译首次因未配置 Gradle 依赖解析而缺 Billing 类，不能算通过。云端原生编译结果需另行记录；无两端真机验收。

2026-12-01 商店插件 Android 自定义调试基座云构建已成功并下载，核验 APK 包含 BillingClient、`yingkeStore/StorePurchases`、账号绑定调用与 UTS `index.jar`。恢复分批后的 Kotlin 源码另经同一官方 AAR 独立编译；最新整包重编译仍走免费队列。iOS 源文件通过 Swift 语法解析，完整原生云构建仍排队，不能记为 iOS 编译通过。两端均未进行真实商店或真机验收。

## Android 应用更新

后台应用版本管理、服务端 APK 核验、App 自动/手动检查与下载校验安装已编写，使用既有 Vercel API 与媒体网关，详见 [Android 应用内更新](app-updates.md)。新安装包版本为 0.1.2（102）；0.1.1 无升级入口，需先手动安装一次。原生云包、线上接入及真机验收结果须分别记录。

### Android 0.1.2 更新组件构建（2026-12-01）

完整 Android 云构建已成功，非调试基座，HBuilderX 5.34 发行编译通过。APK 为 `apps/mobile/unpackage/release/apk/yingke-0.1.2-android.apk`，版本 0.1.2（102），24,122,616 字节，SHA-256 `ee39b343c94c6e04725b5e7eee671fbc5c14cf7872d66952dad05111cf5ed0f9`。签名与 0.1.1 相同，包内确认含 `yingkeUpdate/AppUpdates`、安装权限及 Vercel API，未含旧占位地址或保存连接入口；完整性与签名校验通过。没有连接 Android 设备，未执行真机安装。报告在忽略目录 `.local/android-012-verification.json`。

应用内更新的云端发布与分发闭环已验证：API、后台、网关已更新，0.1.2 为当前可选更新版本，最低支持版本号保持 1。真实上传、签名校验、下载摘要及撤回/恢复通过；真机安装需另行验收。

## 自动支付渠道

购买页不再比较安装包与 API 的单一发行策略。API 返回所有配置完整的渠道；原生商店按设备 provider 拉取目录和本地展示价，同时展示可用外部支付。订单页按原生插件能力提供历史恢复，仍以服务端核验为准。`mobileDistribution` 仅保留安装包更新来源控制，商店包不能使用直接发行 APK 更新。修改需要重新打包；控制器测试不代表真机购买已验证。

播放控制新增 0.5、0.8、1、1.25、1.5、2 倍速，切集保留本次页面选择。Web Safari 优先原生 HLS，Chromium 沿用 MSE；完成后的迟到错误不覆盖完成状态，切集授权连接失败仅重试一次。原生与 iPhone 验收边界见[本轮反馈验收](feedback-2026-12-10.md)。

## 封面比例与缩略图

发现页精选轮播和创作者精选头图使用 4:3；首页网格、剧场、榜单、详情海报、搜索、追剧、已购、历史及其他剧目缩略图统一为 3:4。接口兼容历史封面，裁剪与绑定见[封面裁剪与板块预览](cover-cropping.md)。网页及 Android 发布情况见[0.1.25 发布记录](#android-0125-与网页同步发布2026-12-13)。

## 呼拉圈 (7) 页面视觉调整（2026-12-10）

13 个页面状态已按新附件调整，原尺寸截图、管理删除、创作者精选头图、测试与原生边界见[本轮截图验收](visual-v7-acceptance.md)。三种用途封面仍保留固定导出规格，页面展示框按各稿裁切。当前没有生产部署、新发行包或原生真机截图。

## 签到弹窗新稿（2026-12-10，本地）

按 `呼拉圈 (8)/(9)` 重做共用签到弹窗，采用新稿素材与坐标，奖励、主按钮及关闭操作完整展示。双状态截图、缩放与失败重试验证及原生边界见[新稿验收](checkin-v8-acceptance.md)。

## iOS 网页添加到主屏幕图文教程

`web/home-screen-install.vue` 只在 iPhone、iPad（含桌面模式）和 iPod 的普通网页窗口提供教程。游客也能查看，无需授权。Android、桌面浏览器、从主屏幕启动的独立窗口均隐藏入口。两个页面通过 `WEB` 条件编译引入组件，`web/home-screen/` 中的三张图只参与 Web 构建。

1. 新会话进入「发现」1.4 秒后，底部显示 5 秒可关闭的「查看教程」提示。点开后教程保持显示，点右上角关闭、遮罩或按 Esc 返回。切换到剧场、离开发现页或打开签到时不显示提示。沿用旧版会话去重和关闭记录，存储不可用时仍可手动打开。
2. 「我的 → 添加到主屏幕」可随时重看。手机竖屏按顺序突出三个红框，宽屏并排展示。微信等内嵌浏览器先提示用 Safari 打开。依次选择「共享」「查看更多」「添加到主屏幕」，操作列表已展开可跳过第二步。最后由用户在系统界面确认「添加」。图片仅在打开教程时请求，加载失败时保留文字步骤。
3. 执行 `pnpm mobile:web` 后检查根入口和两个页面，验证首次提示、关闭、刷新去重、横竖屏、图片失败及平台隐藏。WebKit 和 Chrome 各通过 16 组本地模拟检查，截图和结果位于 `output/playwright/ios-guide/`。实际共享菜单、添加图标和从主屏幕启动仍需 iPhone、iPad 真机验收。

## iOS 网页添加到主屏幕轻提示（2026-12-10，本地）

旧版「发现」和「我的」使用 5 秒 Toast，通过 27 项浏览器平台模拟检查，原验收记录位于 `output/playwright/home-screen-toast/`。当前行为见[图文教程](#ios-网页添加到主屏幕图文教程)。

## Android 页面组件溢出修复（2026-12-10，本地）

针对安装版我的、观看记录、追剧、社区的组件溢出与遮挡，改为原生可用的明确卡片尺寸并补齐文字行框。Android 35 模拟器三种屏宽的六个状态已截图核对，Web 27 个布局场景通过；共用网格的发现、搜索、创作者主页同步修正。原尺寸对比、测试方法和未发布边界见[原生溢出修复验收](android-layout-overflow.md)。

同日扩展到 24 个注册页面，覆盖三种屏宽、空数据、失败、键盘、弹层、列表滚动及系统返回。补齐原生文字行框，修复签到关闭图形与点击冒泡、播放器长标题遮挡操作栏，并让错误面板可滚动查看全部操作。范围、原生截图和验证边界见[全页面模拟器验收](android-all-pages-audit.md)。

## 更新通知接入（2026-12-10）

新增 Android 直装渠道 UniPush 监听、通知点击检查、可选更新弹窗及 24 小时稍后提醒。后台暂停前台轮询，下载/安装时不叠加提示，确认时再校验发布状态。HBuilderX 发行资源扫描包含 `uni-push`，新 SDK 仍需在服务开通后完整云打包；当前未上线。开通与验收见[App 更新通知](app-update-notifications.md)。

## 更新通知服务端直连迁移（2026-12-10）

更新通知的服务端传输已从 UniCloud 中转改为原 Vercel API 直连个推 REST V2。使用现有 0.1.24 对应的个推应用身份，原签名发行包在在线 Android 35 模拟器实际接收系统通知并点击打开；已是最新版时没有错误弹窗。本轮未更换安装包、包名、签名或最低支持版本，不要求已安装 0.1.24 的设备因传输迁移而重新安装。网页仍使用原来的启动和回前台检查，不接入移动 SDK。厂商离线送达尚未开通，验收发起端与生产切换边界见[更新通知](app-update-notifications.md)。
