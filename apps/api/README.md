# API

Node.js 24 + Hono + TypeScript 模块化单体，按 routes → services → repositories 分层。统一认证、权限、输入校验、业务事务、审计与播放授权。

`pnpm dev:api` 启动，默认 `127.0.0.1:4017`。依赖本项目 `.env.local` 和基础设施。迁移独立执行，服务启动不自动改 schema。管理入口 `/admin/api/v1`、公共入口 `/api/v1`，健康检查 `/health`。

已实现环境变量管理员、运营权限、剧目与分集、签名上传、验收发布/下架、运营资源、设备收藏/历史/播放/进度、事件与分析、正式用户登录/恢复/注销、多设备、单集/整剧商品、订单、权益、三渠道支付适配和退款。`pnpm dev:payments` 独立运行支付补偿；商户/投递和商店内购边界见[购买专题](../../docs/commerce.md)与[用户账号](../../docs/user-auth.md)。详情、限制与测试见 [实现说明](../../docs/implementation.md)。
