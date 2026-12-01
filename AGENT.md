# AI 开发与文档规范

## 工作前先确认

1. 阅读 [架构总览](docs/architecture.md)、[开发规范](docs/development.md) 和任务涉及的专题文档；业务实现先核对 [实现状态](docs/implementation.md)，App 修改阅读 [运行与验收](docs/mobile.md)。
2. 检查 Git 状态和现有实现；保留用户修改，禁止在其他项目目录执行本项目操作。
3. 以真实代码和运行结果区分“已实现”“设计中”“待验证”。没有实现的功能不能写成已交付。
4. 默认使用 pnpm monorepo。业务代码使用 TypeScript 严格模式；uni-app x 遵守选定工具链的 uvue 和脚本规范，不直接假设浏览器环境。蒸汽模式使用组合式 API、简单 class 选择器和样式隔离 2.0；原生编译必须经 HBuilderX，独立控制器 tsc 通过不能替代真机验收。

## 已确定的技术与边界

- `apps/mobile`：uni-app x 蒸汽模式，Android / iOS。
- `apps/admin`：Next.js，页面与同源 BFF；业务授权由 Hono 执行。
- `apps/creator`：独立 Next.js 创作者工作台，复用 App 账号与 Hono 作品数据接口，网页会话限于创作者业务。
- `apps/api`：Node.js 24 + Hono，模块化单体，统一管理身份、权限、业务事务与播放授权。
- `apps/media-worker`：独立长驻 Node.js 工作进程，BullMQ 调度 FFmpeg/FFprobe；禁止将转码放进 API 请求或 Next.js Server Action。
- PostgreSQL 是业务事实来源；Redis 用于缓存、会话和任务调度，不作为永久业务记录。
- 开发存储使用 MinIO，使用 S3 协议；禁止把 MinIO 管理 API 当作通用 S3 能力。
- 不自行引入另一套后端、数据库、队列、包管理器或微服务架构。
- 商业化已确定单集与整剧购买；涉及价格、订单、支付、权益或退款时先阅读[购买专题](docs/commerce.md)；用户登录、验证码、会话或注销先阅读[用户账号](docs/user-auth.md)。外部钱包与商店内购分开核验，不把本地测试写成真实渠道或原生验收。

## 代码规则

- 包名统一 `@shortvideo/*`，共享包依赖使用 `workspace:*`；通过包导出访问，禁止跨应用引用内部文件。
- TypeScript 使用 `strict`、`noUncheckedIndexedAccess`、`exactOptionalPropertyTypes`。禁止无说明的 `any`、`@ts-ignore` 和非空断言。
- Hono 入口只做路由装配。按 `routes → services → repositories` 分层，事务边界属于 service；所有外部输入在边界校验。
- 权限检查覆盖 API、Server Action/BFF 的入口和签名上传操作，不能只隐藏菜单。Hono 是最终业务授权点。
- 数据库查询必须参数化。列表限制数量并使用稳定游标；禁止无边界查询、循环 N+1 查询和持事务执行转码/对象存储请求。
- 使用明确错误码和正确 HTTP 状态；响应和日志不能输出密码、Cookie、完整签名 URL、存储密钥或数据库连接串。
- 时间以 UTC 存储，界面按用户时区显示。金额使用最小货币单位整数，禁止浮点金额。
- 依赖锁定具体版本，提交 lockfile。不得使用 `latest` 镜像标签；依赖升级说明原因及验证结果。

## 数据库与缓存规则

- 阅读 [数据库规范](docs/database.md) 和 [缓存规范](docs/cache.md)。已应用的迁移只新增修正迁移，不编辑历史迁移。
- schema、权限名、队列载荷、接口变化同步更新契约和文档；数据库内置约束不能被前端校验代替。
- 缓存 key 必须有项目/环境/版本命名空间、有限 TTL 和抖动；有界负缓存、进程内 singleflight、带所有权的分布式锁以及受控降级必须配套设计。
- 不能用“Redis 出错就让所有请求查数据库”作为降级。限流、回源并发上限、数据库连接池上限必须明确。
- 播放授权、发布状态、管理员禁用和权限撤销使用权威数据校验；过期的公共内容缓存不能授予权限。
- BullMQ 使用的 Redis 禁止 `allkeys-lru` 等淘汰策略；开发环境共享实例使用 `noeviction`，生产按用途拆实例。
- 队列按至少一次交付设计；任务持久化、幂等、重试、租约、失败恢复和清理边界必须明确。

## 基础设施安全边界

- 仅通过根目录 `pnpm infra:*` 操作本项目；项目名以 checkout 路径生成并校验。
- Compose 使用项目作用域的网络和命名卷，宿主端口默认动态分配且仅绑定 `127.0.0.1`。
- 禁止固定 `container_name`、外部共享网络/卷、`network_mode: host`、特权容器、挂载 Docker socket、挂载宿主 PostgreSQL/Redis 数据目录。
- 禁止执行全局 `docker system prune`、`docker volume prune`、停止其他项目容器、杀死占用端口的进程或覆盖其他项目的配置。
- 不自动删除数据卷。确需破坏性变更时先说明具体数据影响，并遵守用户已给出的授权范围。
- 密码由本地初始化生成，只存在被忽略的环境文件。任何客户端可见变量禁止包含服务端凭证。

## 文档规则

- 规范性文档放在 `docs/`，中文说明，路径/API/字段名保留英文；修改后同步 [索引](docs/README.md)。
- 文档必须说明适用范围、组件责任、正常流程、失败处理、权限和验证方式。跨文档使用相对链接。
- 架构决策写出选择理由、适用条件和演进触发点；避免罗列互斥方案却不作选择。
- Mermaid 图必须与实际边界一致；示例不得含真实凭证或声称尚未实现的行为已可运行。
- 改变接口/数据库/队列/环境变量/部署方式时，同一次修改更新相关文档和 `.env.example`。

## 验证与交付

- 文档与配置修改至少执行 `pnpm check`；Compose 修改执行 `pnpm infra:check`，运行条件允许时执行隔离的 `pnpm infra:smoke`。
- 数据库修改在本项目开发数据库执行 `pnpm db:migrate`，验证约束和迁移可重复执行。
- 后续实现应用时，为权限、事务、缓存并发、幂等和失败恢复添加行为测试；不写仅复述实现的测试。
- 最终说明修改内容、验证结果、未完成事项；测试未运行或环境不具备时如实说明。
