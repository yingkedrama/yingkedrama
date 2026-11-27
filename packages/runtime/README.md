# Runtime

服务端 Redis 会话/限流、S3 签名与流式访问、BullMQ 调度适配。启动校验服务端环境，不允许客户端导入。

独立导出 `@shortvideo/runtime/cache` 实现有界公共缓存：singleflight、所有权锁、单调版本 CAS、TTL 抖动、负缓存、陈旧快照与故障回源预算。该模块可独立测试，不依赖完整环境初始化。规则见 [缓存规范](../../docs/cache.md)，实际边界见 [实现说明](../../docs/implementation.md)。
