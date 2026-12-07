# 独立个人代理与 Clash 配置

## 范围与隔离

这是用户授权的新加坡个人代理，不属于短剧平台 API、媒体网关或支付服务。目标主机资料与所有密钥仅保存在忽略目录 `.local/personal-vpn/`，不写入 Git、镜像或平台配置；配置这台主机不需要修改香港业务入口、生产 DNS 或 Vercel。

本机 Clash 原有订阅保留。新增节点作为独立配置交付，不自动重启 Clash、不切换当前订阅、不关闭原连接；由用户选择何时激活。隔离验收内核只监听本机临时端口，不占用现有 `7897`。

## 服务端责任

采用官方 sing-box `1.14.8` Linux amd64 发行包，下载自 `SagerNet/sing-box` 的 GitHub Release。归档 SHA-256 为 `6e8f1df4be5a483351e55a2e6ab24e21b7a2c804d2d787a7899c7a969ee9f9b7`，下载后与 GitHub 资产元数据核对，远端再次检查，再只提取可执行文件；不运行第三方安装脚本。

- 协议为 `2022-blake3-aes-256-gcm`，使用系统随机源生成 32 字节密钥，经 Base64 编码；TCP/UDP 监听 IPv4 `8443`。服务端配置和私有 Clash 文件持有相同密钥，不能公开分享。
- systemd 单元为 `personal-vpn.service`，开机启动，使用独立无登录系统账号 `personal-vpn`。配置文件为 `root:personal-vpn`、`0640`，目录 `0750`；二进制由 root 管理。
- 启用只读系统目录、禁止提权、私有临时目录、设备隔离和进程/内存预算；必须允许只读网络探测所需的 `AF_NETLINK`，否则服务启动失败。
- 域名通过带证书校验的 Cloudflare DoH 解析，出口使用 IPv4，不依赖系统 DNS 的额外转发节点。路由拒绝私有地址、链路本地和其他保留网段，防止读取主机内部服务或云元数据。
- 不提供公开管理面板、HTTP 订阅站点或匿名代理；只启用错误日志，不保留正常浏览访问日志。

## 运维、失败恢复与权限

在 `.local/personal-vpn/target.json` 保存确认后的 IPv4 与 SSH 端口，格式为 `{ "host": "<IPv4>", "port": 22 }`；SSH 指纹固定在该目录的 `known_hosts`。用已有凭证建立 `ssh-control` 会话，工具不保存 root 密码，不生成或扩大 SSH 登录权限。

```bash
pnpm infra:vpn --action inspect
pnpm infra:vpn --action deploy
pnpm infra:vpn --action status
pnpm infra:vpn --action diagnose
pnpm infra:vpn --action probe-services
pnpm infra:vpn --action speed-test
pnpm infra:vpn --action client-speed-test
```

`deploy` 仅传输私有目录中审阅后的五个固定文件：发行归档、版本/摘要元数据、服务端配置、systemd 单元和部署脚本；拒绝符号链接，不上传项目源码或整个工作区。归档、配置检查通过后才安装，更新前保留旧版本，启动失败时尝试恢复。它不负责重装系统、商家账单、云安全组或 SSH 密码轮换。

`status` 查询身份、重启次数、监听及秘密文件权限；`diagnose` 读取本单元和最近错误。`probe-services` 复用[香港入口文档](edge-proxy.md)中的有限匿名检查，结果写入 `.local/personal-vpn/service-connectivity.json`。会话失效后重新认证，不能通过放宽 SSH 主机校验恢复连接。

`test-tunnel` 可创建仅绑定 `127.0.0.1:18443` 的临时 SSH 诊断转发，随 SSH 会话结束；它用于区分协议和线路问题，不是交付连接路径，其结果不能用来证明大陆直连速度。

`speed-test` 在已认证的服务器内读取负载、内存、CPU steal、代理服务状态和 TCP 计数，并对固定 Cloudflare 与 Vultr 新加坡目标进行限量 HTTPS 测速：下载载荷最多 24 MiB、上传最多 4 MiB，另有少量协议开销；拒绝重定向，单请求最多 15 秒，不安装工具、不改内核参数或重启服务。HTTP 拒绝、下载不完整或 Range 不受支持不作为有效带宽成绩。私有结果保存为 `.local/personal-vpn/server-speed-test.json`；服务器出口成绩不能替代大陆用户端到端测试，TCP 计数也是全主机统计，不能据此计算单条线路丢包率。

`client-speed-test` 复用已认证 SSH 连接，把最多 1 MiB 随机数据传回本机，仅计数字节与时间，不保存载荷。20 秒超时，结果保存为 `.local/personal-vpn/client-ssh-speed-test.json`；包含通道建立时间，只代表单条 SSH 传输的短时表现，不能替代 Shadowsocks 或其他地区用户测试。

## Clash 导入与验收

完整配置为 `.local/personal-vpn/Singapore-Lisa-Clash.yaml`，交付副本放在用户下载目录，权限 `0600`；采用有效 YAML 的 JSON 写法，经本机 Mihomo 校验。Clash Verge 在「订阅 → 新建 → Local → 选择文件」导入，之后由用户选择激活时间。单节点 URI 单独保存在私有 `node-import.txt`，不打印到文档或聊天。

配置使用规则模式、仅回环监听、禁止局域网访问。私网、`.cn` 和业务自有域名直连，其余经 `SG-EXIT`；DNS 通过该组传输 DoH。这不是完整中国域名清单，按需求补充。系统代理与全设备 TUN 接管不同，本轮不自动安装服务或提升权限开启 TUN。

2026-12-07，使用 Mihomo `1.19.17` 独立内核、直接连接新加坡节点完成以下检查：配置语法通过；HTTPS 出口与目标主机 IPv4 一致；通过 SOCKS5 UDP ASSOCIATE、Shadowsocks UDP 与公共 DNS 完成真实 DNS 往返；错误随机密钥的客户端未获得目标 HTTPS 响应。

Claude 匿名 API 返回 401 缺少 API Key，不证明真实模型调用或账号资格。Netflix 返回新加坡区首页标题，但 15 秒样本仅收到部分页面；另一次 1 MiB 下载在 15 秒收到约 532 KB，约 35 KB/s。连接能力通过不代表吞吐或视频体验达标。本轮没有登录外部平台账号或播放会员影片，不能承诺完整解锁和大陆直连稳定性。

不含密钥的结果保存在 `.local/personal-vpn/client-acceptance.json`。如果需要香港中转，应另行明确目标、资源和端口，再实施独立中转，不能顺带修改线上业务网关。

### 2026-12-07 服务器与接入线路对照

服务器内限量测速：Cloudflare 两次完整下载 8 MiB，分别约 144、174 Mbps；上传 4 MiB 约 135 Mbps。Vultr 新加坡完整下载 8 MiB 约 37 Mbps。CPU 前后短样本 busy/steal 均为 0%，可用内存约 644 MiB；服务正常且无重启。服务器到 `1.1.1.1` 与 `8.8.8.8` 各发 5 包均收到回复，平均约 3.6、3.9 ms，这些小样本不代表长时间零丢包。

对照本机接入：经已有 SSH 通道传回 1 MiB 随机数据，20 秒仅收到 909312 字节后超时，约 0.36 Mbps（45 KB/s）。此前隔离 Shadowsocks 下载约 0.21 Mbps（26 KB/s）。两种传输都慢、服务器外网吞吐明显较高，证据更支持本机到 VPS 的接入链路存在瓶颈，不能仅凭这些样本确定具体运营商、路由节点或全天表现。首轮管理连接曾中断，未取得完整结果，未作为有效测速成绩；随后重连取得上述数据。测试期间没有重启代理服务或 Clash，也没有修改内核参数。
