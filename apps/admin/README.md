# Admin

Next.js 16.4.3 App Router + React 19 + TypeScript，基于映刻 Figma 浅色后台设计，使用真实 HTML/CSS 组件。

`pnpm dev:admin` 启动于 `http://localhost:3000`。同源 `/api/admin/*` 仅代理固定 Hono 内部路径，允许的 Cookie/CSRF/Origin 显式转发，业务授权由 Hono 最终执行。管理响应 `no-store`，不存在客户端公开的服务端密码或存储密钥。

已实现工作台、剧目/分集、上传、处理、验收、运营资源、素材、分析、账号权限、商品价格、订单退款与消费端用户管理。`pnpm build` 生成生产构建。启动与权限说明见 [实现文档](../../docs/implementation.md)。
