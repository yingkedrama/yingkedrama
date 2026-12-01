# Mobile

uni-app x 蒸汽模式 Android/iOS 源码。组合式 `.uvue` 页面 + `main.uts` + TypeScript 逻辑；深色影院风格，复用映刻设计资产。

包含发现、剧场、搜索、详情、追剧、历史、我的、设置、单视频播放器、登录/安全与购买/订单页面。使用 Hono 公共/设备/正式账号 API；不导入 Node.js 或服务端运行时。

已使用 HBuilderX `5.34.2026102909` 完成 Android 云打包并验证 APK，产物在 `unpackage/release/apk/yingke-0.1.0-android.apk`（已忽略，不提交仓库）。当前 AppID 为 `__UNI__117FC0E`，包名 `com.yingke.drama`，使用开发者账号的云端证书。App 默认直连现有 Vercel API，无需手动填写或保存链接；媒体通过服务端授权的 HTTPS 网关播放，不需要配置 S3 地址。真机运行、真实支付和 iOS 编译仍未验收。步骤见 [App 运行与验收](../../docs/mobile.md)。
