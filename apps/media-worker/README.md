# Media Worker

独立 Node.js + BullMQ + FFmpeg/FFprobe 工作进程，默认并发 1、数据库池 3。`pnpm dev:worker` 启动；需要本项目环境和可执行媒体工具。

数据库保存任务事实；每 3 秒补投待处理/过期租约，60 秒媒体租约、15 秒心跳。参数数组启动 FFmpeg，最长处理 20 分钟，FFprobe 限原片 30 分钟。临时目录独立且 finally 清理；输出按版本与尝试 UUID 隔离，持有当前租约才能提交。

维护同时处理 outbox 退避补偿、过期 multipart 与有限数据保留。生产还需容器 CPU/内存/磁盘配额、告警和引用核验后的孤儿回收。详见 [媒体规范](../../docs/media-pipeline.md) 与 [实现边界](../../docs/implementation.md)。
