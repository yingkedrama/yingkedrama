# 呼拉圈 App 与社区验收

品牌采用「呼拉圈 / HulaHoop」。桌面入口使用 Figma 品牌页的播放主题双角色，App 底部图标复用 Figma 画板的原始矢量，播放器和页面操作补充取自专用图标页的像素素材。列表与封面来自现有内容 API。运营后台和创作者平台更新可见名称和品牌图。AppID、Android 包名、现有安装签名、存储键与原有订单数据继续沿用。发行时按[应用更新流程](app-updates.md)分配高于已上线版本的版本号。

## 页面对照

2026-12-06 设计附件的原图与逐页验收条目见[呼拉圈 App 逐页验收](hulahoop-page-acceptance.md)。

[粉色版 App 总览](https://www.figma.com/design/rUWwp8vdWJN29GXwsx4YhF/呼啦圈?node-id=4010-2)使用 393 × 852 画板。[专用图标系统](https://www.figma.com/design/rUWwp8vdWJN29GXwsx4YhF/呼啦圈?node-id=2037-2)提供底栏、沉浸和页面操作图标。UI 字体来自 Fontsource 5.3.1 的 Noto Sans SC 简体中文子集，保留 SIL OFL。常规和粗体各用一份静态 TTF，各覆盖 7,946 个码位。运行动态内容时，由系统处理字库未覆盖的字形。

对照页和截图位于本机 `output/playwright/hulahoop/`。22 项各含 Figma 画布 100% 截图、同一尺寸的 uvue 浏览器截图和逐像素差异热图。预览使用固定测试数据、测试媒体和原生桥接替身。系统状态栏由设备绘制，热图自 y=40 比较。393 × 852 下，发现主卡位置为 (20, 152)，尺寸 353 × 320，首张海报为 (20, 538)，尺寸 111 × 148，底栏从 y=758 开始且高 94px，选中胶囊为 46 × 31。发现首屏在 320、393、430px 宽度均无水平溢出。像素验收和 Android、iOS 实机仍待确认。

| Figma 画板                                                                                            | App 入口及复现步骤                    | 已有设计导出或对照重点                                                  |
| ----------------------------------------------------------------------------------------------------- | ------------------------------------- | ----------------------------------------------------------------------- |
| [01 · 发现 / 推荐](https://www.figma.com/design/rUWwp8vdWJN29GXwsx4YhF/呼啦圈?node-id=4010-8)         | 冷启动进入发现                        | `figma-discover.png`；精选卡、三列海报、四个底部入口                    |
| [02 · 发现 / 剧场](https://www.figma.com/design/rUWwp8vdWJN29GXwsx4YhF/呼啦圈?node-id=4010-126)       | 发现 → 剧场，切换题材后返回推荐再回来 | 选中态、搜索、分类和滚动位置                                            |
| [03 · 沉浸推荐](https://www.figma.com/design/rUWwp8vdWJN29GXwsx4YhF/呼啦圈?node-id=4010-343)          | 点顶部「推荐」或在发现内容区左滑      | 上滑下一条、下滑上一条，可刷到所有已上线剧目的可播免费集                |
| [04 · 剧目详情](https://www.figma.com/design/rUWwp8vdWJN29GXwsx4YhF/呼啦圈?node-id=4010-413)          | 点击海报进入详情                      | 头图、简介、首屏选集和播放／购买入口                                    |
| [05 · 沉浸播放](https://www.figma.com/design/rUWwp8vdWJN29GXwsx4YhF/呼啦圈?node-id=4010-461)          | 点击观看，用手势切下一集              | 右侧操作、可播放状态和进度                                              |
| [06 · 评论区](https://www.figma.com/design/rUWwp8vdWJN29GXwsx4YhF/呼啦圈?node-id=4010-516)            | 播放页 → 评论，发送后点进两类群       | `figma-comments.png`；缩略区、评论、键盘和暂停恢复                      |
| [07 · 播放选集](https://www.figma.com/design/rUWwp8vdWJN29GXwsx4YhF/呼啦圈?node-id=4010-616)          | 播放页 → 选集                         | 浮层、当前集高亮、滚动和返回                                            |
| [08 · 全部选集 / 后六集](https://www.figma.com/design/rUWwp8vdWJN29GXwsx4YhF/呼啦圈?node-id=4010-820) | 详情 → 全部选集，滚到列表尾部         | 使用 36 集样本检查第 31 至 36 集和付费入口                              |
| [09 · 搜索短剧](https://www.figma.com/design/rUWwp8vdWJN29GXwsx4YhF/呼啦圈?node-id=4010-872)          | 发现 → 搜索，提交剧名                 | 输入焦点、匹配结果、空态和翻页                                          |
| [10 · 追剧](https://www.figma.com/design/rUWwp8vdWJN29GXwsx4YhF/呼啦圈?node-id=4010-936)              | 底部追剧，选择继续观看                | 与剧集粉丝群的关注状态一致                                              |
| [11 · 已购买](https://www.figma.com/design/rUWwp8vdWJN29GXwsx4YhF/呼啦圈?node-id=4010-1066)           | 追剧 → 已购买                         | 区分单集／整剧、退款后剩余播放范围、下架项                              |
| [12 · 社区 / 剧集群](https://www.figma.com/design/rUWwp8vdWJN29GXwsx4YhF/呼啦圈?node-id=4010-1128)    | 底部社区 → 剧集粉丝群                 | 群入口、成员数和加入状态                                                |
| [13 · 社区 / 创作者群](https://www.figma.com/design/rUWwp8vdWJN29GXwsx4YhF/呼啦圈?node-id=4010-1236)  | 底部社区 → 创作者粉丝群               | 只展示已启用的创作者                                                    |
| [14 · 剧集粉丝群](https://www.figma.com/design/rUWwp8vdWJN29GXwsx4YhF/呼啦圈?node-id=4010-1344)       | 社区、评论 → 对应粉丝群               | `figma-fan-group.png`；独立关注／入群；两台设备实时消息                 |
| [15 · 我的](https://www.figma.com/design/rUWwp8vdWJN29GXwsx4YhF/呼啦圈?node-id=4010-1397)             | 进入底部我的                          | 头像、续播、账单、记录和创作者入口                                      |
| [16 · 观看记录](https://www.figma.com/design/rUWwp8vdWJN29GXwsx4YhF/呼啦圈?node-id=4010-1501)         | 我的 → 观看记录                       | 进度、集号和恢复观看                                                    |
| [17 · 账单](https://www.figma.com/design/rUWwp8vdWJN29GXwsx4YhF/呼啦圈?node-id=4010-1557)             | 我的 → 账单                           | 支付状态、币种、查单和商店恢复                                          |
| [18 · 创作者入驻](https://www.figma.com/design/rUWwp8vdWJN29GXwsx4YhF/呼啦圈?node-id=4010-1610)       | 我的 → 创作者入驻                     | `figma-creator-application.png`；填表、待审、驳回重提、通过后进入工作台 |
| [19 · 设置](https://www.figma.com/design/rUWwp8vdWJN29GXwsx4YhF/呼啦圈?node-id=4010-1655)             | 我的 → 设置                           | 自动下一集、检查更新和反馈入口                                          |
| [20 · 问题与反馈](https://www.figma.com/design/rUWwp8vdWJN29GXwsx4YhF/呼啦圈?node-id=4010-1684)       | 我的或设置 → 问题与反馈               | 气泡开关、位置保存、客服入口和历史                                      |
| [21 · 客服弹窗](https://www.figma.com/design/rUWwp8vdWJN29GXwsx4YhF/呼啦圈?node-id=4010-1724)         | 点开客服气泡                          | `figma-support-sheet.png`；引导、工单提交和客服回复                     |
| [22 · 播放异常](https://www.figma.com/design/rUWwp8vdWJN29GXwsx4YhF/呼啦圈?node-id=4010-1794)         | 播放时断网，恢复网络后点重新播放      | 原集号、错误提示、授权重试                                              |

运行截图中，`admin-login.png`、`creator-login.png` 对应本地网页登录。后台截图另有 `admin-creator-applications.png`、`admin-support-desk.png`、`admin-community-reports.png`，页面内业务处理通过集成测试验证。检查 Android 和 iOS 的小屏、键盘与字体缩放，并为每个实际运行状态补对应截图。

## 2026-12-03 设计更新

[App 设计页](https://www.figma.com/design/rUWwp8vdWJN29GXwsx4YhF/呼啦圈?node-id=4-14)新增社区消息、创作者公开主页、创作者中心与账号安全画板。

- 社区的剧集粉丝群标签显示评论、点赞和新增关注入口，两个标签都可打开通知。消息列表按账号读取最近 30 天，回复和点赞来自现有讨论，关注来自创作者关注记录，通知来自关注剧集的更新和本人入驻审核。进入列表后将首条消息的时间记为该分类已读位置，以 PostgreSQL 保存。客户端显示上限为 99+，此前无时间记录的创作者关注保留关注关系，自本迁移之后才进入消息列表。回归检查跨账号不可读、重复点赞、取消点赞、隐藏评论和未读水位。
- 创作者群列表点击资料区域打开公开主页，点击「查看群聊」仍进入对应粉丝群。主页展示已发布作品、关注者数和已获批准的公开介绍，封面取已发布作品封面，头像取账号头像。App 和用户网页版共用本人创作者中心，展示头像、近 30 天播放、已发布作品数和关注者数。「作品管理」显示绑定作品总数并进入单部作品统计，「创作者资料」进入公开主页，「账号与安全」进入账号页。「打开创作者工作台」打开独立网页工作台。
- 「我的」和「设置」都可进入账号与安全。原有昵称、用户 ID、设备、退出和注销集中在账号管理。当前 App 欢迎页提供邮箱登录、邮箱注册和游客体验。账号与安全提供绑定邮箱及设置或修改登录密码。产品尚未提供正式隐私政策与用户协议内容，待补充后接入画板中的入口与勾选项。

本轮私有接口 `GET /api/v1/community/inbox`、`GET /api/v1/community/inbox/:kind`、`PUT /api/v1/community/inbox/:kind/read` 使用当前账号，不接受其他账号标识。消息按时间与 UUID 分页，单页 20 条。公开 `GET /api/v1/community/creators/:id` 仅展示正常且已开通的正式创作者，每页 12 部公开作品。`PUT /api/v1/community/posts/:id/like` 校验评论或群聊状态及操作人身份。回复仅允许指向同一分集可见评论。上线顺序为 [0024 迁移](../packages/database/migrations/0024_mobile_social.sql)、刷新 API 角色的新表授权、API、App。

## 剧内群聊

App 与用户网页版在剧目简介和选集之间展示「本剧群聊」卡片。成员数、加入状态取自 `GET /api/v1/community/groups/drama/:id`，返回详情页时刷新，群资料不可用时不阻塞选集和播放。点击卡片进入原粉丝群页。卡片不展示聊天正文，避免提前透露剧情。

普通播放、已购播放和沉浸推荐均可点「群聊」打开半屏面板。面板与粉丝群页共用 `FanConversation`，按剧目 ID 关联，同一部剧的不同集共用历史消息。游客可读，加入时提示登录，正式账号入群后才能发送。入群与追剧分别操作。已加入的用户可接收实时消息，支持断线续读、查看更早消息、点赞和举报。页面隐藏或面板关闭时停止连接，重新显示时重新校验身份和入群状态。下架剧目由服务端拒绝读取和发言。

打开时暂停播放器并阻止滑动切集。点击关闭、遮罩或系统返回收起面板，原来播放的继续播放，手动暂停的保持暂停。群聊读取失败可重试。验收时检查同剧切集、跨剧切换、游客登录、加入和发言、退群、下架、弱网以及横竖屏下进度和播放状态。原社区与评论面板入口保留。

## API、部署与权限

- App 路由前缀为 `/api/v1/community`。公开读取 `/recommendations`、`/comments/:episodeId`、`/groups/:kind`、`/groups/:kind/:id` 及群消息。评论、喜欢、举报、群关注及入群由正式账号写入。群消息写入额外核验成员。剧集关注沿用 `favorites`；创作者关注独立记录。
- 网页与 App 从 `GET /recommendations/episodes` 获取所有已上线剧目的已发布免费分集，要求活动成片已就绪，并具备 HLS 输出与加密元数据。从 PostgreSQL 读取，每页 12 条，按分集 UUID 倒序分页。条目中的 `id` 是剧目 ID，`episodeId` 标识分集，`nextCursor` 取该页最后一个分集 ID。播放器切集时仍单独申请播放授权。旧版继续使用 `/recommendations` 的剧目游标和每剧首个可播免费集。部署先更新 API，再发布网页和 App。
- 播放侧栏显示整个剧目的 `likeCount` 和当前分集的 `commentCount`。评论数包含同集可见回复，排除已隐藏评论和非正常账号的内容，与分页长度无关。`GET /comments/:episodeId` 返回两项总数和各条评论的点赞数。`POST /comments/:episodeId` 保留原评论字段并返回更新后的 `commentCount`。`PUT /likes/:dramaId` 与 `PUT /posts/:id/like` 返回 `{ liked, likeCount }`。计数读取 PostgreSQL，评论读取使用并发上限 4 及既有 IP 限流。旧客户端可忽略新增字段，发布时先更新 API，再更新 App 和用户网页版。
- `/purchased` 只查当前账号的有效权益来源，合并同剧记录。下架剧保留条目，播放候选为空。App 从已购入口优先续播已购买的分集，选集仍展示全部已发布分集，并区分免费、已购和待购；HLS 接口继续独立核验发布、可用媒体和付费权益。
- `/creator-application` 读写本人申请；首次查询无申请时返回对象 `{ status: "not_submitted" }`，已有申请保持原对象结构，不返回裸 `null`。旧 App 按既有状态分支直接显示申请表，新客户端将空状态归一为 `null`，并兼容尚未更新的旧 API。此调整避免原生 JSON 解析的空值兼容问题；身份失效和服务故障仍按错误返回，不伪装成尚未申请。`/support` 和 `/support/:id` 读写本人工单和对话。新申请与发送用客户端提交 ID 重试。账号注销清除新功能保存的本人资料和发言。
- 后台路由前缀为 `/admin/api/v1/community`。申请审批归 `users:write`，客服归 `support:write`，举报处理归 `community:moderate`。Hono 检查授权、来源和 CSRF。审批与身份开通同事务，运营写操作记录资源和动作，联系方式、发言和工单正文不写审计。
- 群消息提交后由 Redis 通知同频道。App 使用 Android 原生 HTTP 流和 iOS URLSession 读取 SSE，前台断开后按持久序号重连。在网络抖动或通知遗漏时，心跳补读数据库；服务端在 45 秒内主动关闭连接，匹配现有 60 秒部署限制。每实例使用一个 Redis 订阅连接，通过 `COMMUNITY_MAX_STREAMS` 限制并发流，重读和账号复核有独立预算。监控首条消息延迟、重连、503 及 Redis 连接数。
- 先执行 0019 和 0020 加法迁移，按[云数据库部署流程](vercel-deployment.md)刷新 API 角色的新表授权，再发布 API、网页和兼容 App。现有版本可继续使用原有接口。正式部署后用两个账号核对跨实例消息、断线补读、退出群聊和禁用账号。

## 2026-12-06 页面与活动

- 邮箱是 App 与创作者工作台的唯一联系方式和认证方式。旧短信凭证的拒绝行为见[账号专题](user-auth.md)。
- App 的发现与我的共用签到组件。正式账号使用 `GET/POST /api/v1/community/checkin`，返回北京时间日期、8 天轮次、当天领取状态、奖励列表和余额。每日奖励为 2、3、5、5、7、8、10、10 个彩虹圈；断签或一轮结束后重新开始。失败可重试，重复请求返回当日结果，注销时移除签到与余额。
- App 和网页版从「发现 → 榜单」进入时首位选中 CP 榜，之后依次为热门榜、新剧榜。`GET /api/v1/community/rankings/:kind` 接受 `popular`、`new`、`cp`，最多 20 条。热门榜按近 30 天有开始事件的唯一播放会话排序，新剧榜按剧目的发布时间排序，CP 榜按近 30 天关联剧已发布集的可见评论数排序。并列按剧目发布时间与 ID 排序。创作者和运营在剧目资料共用一份 CP 名称和图片，未设专用图片则用剧目封面，清空名称移除条目。仅已发布剧目参与。保存后写入审计并清除本实例 CP 榜快照，其余实例在约 15～20 秒内刷新。权限见[创作者专题](creators.md#网页剧目管理)与[运营资源](admin-security.md#运营资源)。
- 追剧和已购接口支持可选 `series=all|ongoing|completed`。已购先筛选再按原有剧目 ID 游标分页。观看记录追加可空的 `durationMs`，以当前 HLS 成片时长为准；有时长时绘制进度。
- 部署时先应用 [0030 迁移](../packages/database/migrations/0030_hulahoop_engagement.sql) 并刷新 API 数据库角色权限，随后部署 API、后台和 App。截图及真机状态以[逐页验收文档](hulahoop-page-acceptance.md)为准。

## 验证记录

播放交互验收覆盖点赞与取消点赞、发送评论、回复、评论点赞、同剧切集和刷新。接口测试同时检查重复提交、游客读取、分页和隐藏评论后的真实数值。

2026-12-03 逐页复查发现，旧字体每种字重仅有 561 个码位，剧名和系统文案会在同一行落入不同字体。扩充两个字重后，浏览器核验「长夜微光」「好故事，随时入戏。」和通知正文均由对应的 App 字体完整绘制。已调整我的头像、创作者作品封面比例、社区消息卡片、观看记录、搜索结果、粉丝群按钮与验证码控件。逐页截图和差异记录保存在本机 `output/playwright/hulahoop-page-audit/`。

[新版首页、榜单与追剧设计](https://www.figma.com/design/rUWwp8vdWJN29GXwsx4YhF/呼啦圈?node-id=4253-2587)增加了双列推荐、榜单、签到和追剧状态分组。这是 12 月 3 日的设计记录，当前实现与验收状态见上方 12 月 6 日条目。

本轮在隔离开发数据库应用并复核 0024 迁移，通过仓库检查、类型检查、接口与移动端测试。HBuilderX 使用既有 Billing AAR 完成 Android 本地编译。iOS 画板和页面编译已通过，UTS 插件编译需要完整 Xcode。本地 Web 预览使用测试数据核对 320 与 393 像素页面、社区未读更新、创作者关注、账号入口和换绑提交。短信邮件真实投递、系统浏览器跳转及两端真机仍待验收。

2026-12-03 使用临时诊断账号实测生产资料和申请查询均为 200，尚未申请的响应为裸 `null`，不是这次请求的 HTTP 网络超时；诊断账号已删除。修正首次查询的对象响应，并补充首次申请、已有申请、跨账号空状态、匿名拒绝及移动端真实错误不吞掉的回归测试。该兼容修正通过发布 API 即可供 0.1.6 使用，不要求重新打包；原生设备上的实际页面恢复需另行确认。

开发库两次迁移核验通过。API 集成测试覆盖免费集、退款后的剩余权益、游客拒绝写入、群关注、双账号实时消息、断线补读、入驻审批、工单归属、权限隔离和内容举报。移动端测试覆盖左滑方向、边缘和 Unicode 消息分帧。全仓格式、仓库与移动静态检查、类型检查、测试、两个网页的生产构建及 Vercel API 打包通过。Android HBuilderX 5.34 在隔离构建目录复用现有 Billing AAR 完成本地编译。iOS 页面编译通过，新 Swift 流式传输文件通过 Swift 6 类型检查，完整插件编译需要 Xcode。本机未连接 Android 设备，也无 iOS 模拟器运行环境。

2026-12-02 社区配套 API/后台已在既有免费云资源发布；双账号 SSE、入驻审批、客服归属与回复及退群拒绝发言完成线上验收，临时测试数据已清理。包含这些页面及原生流式桥接的 Android 0.1.3（103）已完成 DCloud 完整云打包并发布可选更新。APK、部署记录和真机边界见 [App 运行与验收](mobile.md) 与 [云部署记录](vercel-deployment.md)。
