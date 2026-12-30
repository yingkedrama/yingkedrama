# 开发规范与 monorepo

## 工作区边界

使用 pnpm 10.28.0、Node.js 24。根目录 `package.json` 统一质量和基础设施命令，工作区应用维护自己的构建/测试命令，未实现的应用不添加返回成功的空脚本。

```text
apps/mobile          @shortvideo/mobile
apps/admin           @shortvideo/admin
apps/creator         @shortvideo/creator
apps/api             @shortvideo/api
apps/media-worker    @shortvideo/media-worker
packages/database    @shortvideo/database
packages/contracts   @shortvideo/contracts
packages/cover-cropper @shortvideo/cover-cropper
packages/cast-editor @shortvideo/cast-editor
packages/config      @shortvideo/config
packages/runtime     @shortvideo/runtime
```

应用只能依赖共享包，不能依赖其他应用内部文件。服务端数据库模块不能经 contracts/config 间接进入客户端。共享依赖使用 `workspace:*`，导出需要明确；初始占位包没有虚假的运行时导出。

## 分层与类型

Hono 模块按 routes（输入/输出）→ services（业务规则/事务）→ repositories（参数化 SQL）组织。缓存、存储、签名和队列适配器在基础设施层，业务不直接依赖 MinIO 管理 API。

TypeScript 严格配置见 [基础配置](../packages/config/tsconfig.base.json)。Next.js 与 uni-app x 使用各自工具链，只共享兼容逻辑；不为共享而强行执行服务端依赖。后续依赖选择和新增环境变量要同步文档。

## 接口约定

- 公共业务 `/api/v1`，管理业务 `/admin/api/v1`；Next.js 暴露同源 `/api/admin` 代理。
- 创作者业务走 `/api/v1/creator`，独立 Next.js 应用提供同源 `/api/creator`，入口与运行配置见[创作者专题](creators.md)。
- 成功返回领域数据；错误统一 `{ error: { code, message }, requestId }`。禁止把内部异常/SQL 返回客户端。
- 请求/响应在 contracts 描述；UUID、枚举、分页、上传大小均校验。
- 用户和管理员身份来自已验证会话，`/me` 写操作不能相信请求体传入的 user ID；观看进度同一播放会话按序号拒绝乱序，多设备覆盖策略在接口实现时明确并测试。
- 时间 ISO 8601 UTC，字节/时长字段带单位；大于 JS 安全整数范围的数据库整数以字符串传输。
- 列表有最大条数和稳定游标。编辑请求携带 `rowVersion`，冲突返回 409。
- 创建上传、完成上传、触发任务、发布等写操作支持业务幂等；不同输入重用同一幂等键返回冲突。
- 上传 URL、签名播放响应和管理数据禁止被共享缓存。

目标接口包括登录/登出、运营账号管理、剧目/分集、上传申请/完成、任务状态/重跑、验收/发布、轮播、素材、推荐位、播放授权、收藏、进度和批量埋点；已在本轮实现，具体端点和未完成边界见 [开发实现与验证](implementation.md)。

## 环境配置

基础设施配置在 `infra/docker/.env`，本地应用配置由 `pnpm infra:env` 写入根 `.env.local`。运行命令需要显式加载该文件；Next.js 不会自动读取 monorepo 根目录环境，启动脚本必须注入或使用工作区本地服务端文件，不能假设自动生效。

当前迁移工具显式加载根 `.env.local`，已有进程环境变量优先，但默认拒绝与生成配置不一致的数据库目标，防止误用其他项目连接。生产迁移显式设置 `DB_MIGRATION_TARGET=external` 和受控 `DATABASE_URL`。所有服务启动时校验必填变量，不在代码中提供固定生产密码。

当前依赖和 Docker 镜像锁定版本/digest，升级统一提交 lockfile。新增应用时根据兼容性锁定 Next.js/Hono/BullMQ/播放器版本，不因文档提到某技术就假设已安装。

## 检查与迭代

```bash
pnpm check
pnpm infra:check
pnpm db:migrate
pnpm infra:smoke
```

业务代码使用 `pnpm typecheck`、`pnpm test` 与 `pnpm build` 检查；依赖安装使用冻结 lockfile。`pnpm check` 覆盖格式、工作区与本地文档链接；smoke 验证基础设施和数据库不变量。App typecheck 覆盖独立控制器与 API 会话逻辑，测试只模拟少量 native 接口，完整 uvue/UTS/native 编译需 HBuilderX。现阶段未配置远端 CI。

数据库更改测试非法输入、事务回滚和并发；缓存测试击穿、失效乱序、故障预算；鉴权测试直接调用与撤销；Worker 测试重试、重复消费和旧尝试提交。

API 集成测试文件串行执行：通知 inbox 与渠道配置使用同一隔离开发库，多个测试文件的全局恢复扫描不能互相领取对方的任务。单个测试内部仍覆盖事务并发和领取令牌竞争。

## 实施顺序

1. 基线：文档、隔离基础设施、初始数据库迁移。
2. 身份与后台：Hono 认证、环境变量系统管理员、运营账号与权限、Next.js BFF。
3. 内容流水线：上传、任务调度与补投、FFmpeg、验收发布。
4. 播放闭环：内容查询、播放授权、App 连续播放、进度与追剧。
5. 运营与稳定性：轮播、素材、推荐位、缓存模块、埋点和故障压测。
6. 商业化：正式账号、价格、订单、权益、微信/支付宝/Stripe 适配、钱包收银台及退款已实现；按[用户账号](user-auth.md)与[购买专题](commerce.md)完成真实投递/支付、原生安全存储真机验收和内购恢复，再验收大陆/海外发行。

权限与播放授权不能等到最后补；缓存实现遵循既定规范，在流量验证前完成并发和故障验收。

## 工具链版本注意

Next.js 16.4.5 的版本配套文档在 `apps/admin/node_modules/next/dist/docs`；涉及框架 API 时先核对安装版本文档。已关闭 `agentRules` 自动生成入口，保留根 `AGENT.md` 为唯一详细规范。`skipLibCheck` 仅绕过 Next.js 声明对当前 DOM 标准缺失类型的引用，业务 strict 检查保持启用。

uni-app x 蒸汽模式只使用组合式 API，简单 class 选择器和样式隔离 2.0。具体工具链与待验证项见 [App 运行与验收](mobile.md)。

每服务镜像入口 `pnpm image:build --service api|admin|media-worker|gateway|all`，默认构建、逐层审计和本地启动检查；API 同时构建迁移 target。白名单上下文与受限身份配置见[安全部署](security-deployment.md)。
