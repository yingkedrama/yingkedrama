# Mobile

uni-app x 蒸汽模式 Android/iOS 源码。组合式 `.uvue` 页面 + `main.uts` + TypeScript 逻辑；深色影院风格，复用映刻设计资产。

包含发现、剧场、搜索、详情、追剧、历史、我的、设置、单视频播放器、登录/安全与购买/订单页面。使用 Hono 公共/设备/正式账号 API；不导入 Node.js 或服务端运行时。

已使用 HBuilderX `5.34.2026102909` 完成 Android 0.1.2（102）完整安装包云构建并验证 APK，产物在 `unpackage/release/apk/yingke-0.1.2-android.apk`（已忽略，不提交仓库）。当前 AppID 为 `__UNI__117FC0E`，包名 `com.yingke.drama`，云端证书与旧包一致。App 默认直连现有 Vercel API，无需手动填写或保存链接；媒体通过服务端授权的 HTTPS 网关播放，不需要配置 S3 地址。真机运行与真实支付仍未验收；iOS 已有模拟器调试基座，未完成发行包和真机验收。步骤见 [App 运行与验收](../../docs/mobile.md)。

Android 0.1.2（102）已加入应用内更新组件，完整 APK 云构建与包内容校验通过，产物 `unpackage/release/apk/yingke-0.1.2-android.apk`。后台发布和 App 检查/下载/系统安装流程见 [应用更新](../../docs/app-updates.md)；首次需手动安装一次新包，真机安装仍待验收。
