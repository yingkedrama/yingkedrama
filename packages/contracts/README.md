# Contracts

稳定权限名、Zod 输入校验和领域响应类型，供 Hono 与 Next.js 使用。客户端不能经此包引入数据库、Redis、S3 或环境凭证。

uni-app x 当前在 `common/types.ts` 保持无依赖 DTO；接口变化须同步两端与 [实现说明](../../docs/implementation.md)，不要求原生客户端执行 Zod。
