![EasyNet — 单口旁挂的 LuCI 组网中心](docs/assets/easynet.svg)

<div align="center">

**简体中文** · [English](README.en.md)

[快速部署](docs/deployment.md)　·　[源码构建](docs/build.md)　·　[设备接入](docs/enrollment.md)　·　[架构设计](docs/architecture.md)　·　[测试报告](docs/validation.md)

</div>

# EasyNet 组网中心

保留现有防火墙和上网网关，在总部办公网旁挂一台 **ImmortalWrt**。分公司路由器通过原生 **WireGuard** 接入，移动办公设备通过 **EasyTier** 接入。管理员在一张 LuCI 拓扑图里查看流量、配置站点、签发设备凭证。

| 插件 | 验证平台 | 网络模式 | 源码许可 |
| :--- | :--- | :--- | :--- |
| [1.5.0-r1](CHANGELOG.md) | ImmortalWrt 25.12.2 · x86_64 | 单 LAN 旁挂 · 三层路由 | [MIT](LICENSE) · [第三方声明](NOTICE) |

![EasyNet 拓扑实测截图，包含总部、前置网关、四台终端及五个分公司](docs/assets/topology.png)

<sub>实验室截图 · 拓扑取自 1.4.0，设备接入向导取自 1.5.0。连线表示网络关系，站点间业务流量按连接跟踪估算。</sub>

## 从一条业务路径开始

假设上海分公司的电脑要访问北京分公司的服务器。上海路由器把目标网段交给总部的 WireGuard 对端，总部按北京站点登记的 LAN 转发。回程走相反方向。两端无需再建 IPIP 隧道。

- **站点扩容**　预留一个分公司地址池。默认从允许目标中扣除本站 LAN，新站点落在池内时，原有分公司的目标列表可以保持不变。
- **路径排查**　按站点、IP 或网段搜索，点击节点查看接入状态，选择一条业务流高亮路径。
- **终端接入**　按当前生效配置生成 TOML、终端命令或 Docker 命令。临时设备可使用有期限、可单独撤销的凭证。
- **变更控制**　提交前检查地址冲突、端口和防火墙。应用后检查服务，失败时尝试恢复。也可以手动恢复上次插件配置。

## 第一次部署

> [!IMPORTANT]
> 本仓库发布 LuCI 插件源码。适用设备是**独立的单口旁挂网关**。前置防火墙继续负责公网、DHCP 和默认路由。不要在承担主路由职责的设备上直接套用旁挂配置。

1. **构建插件**　按[源码构建](docs/build.md)编译 EasyTier 和 LuCI 包。新装默认关闭，安装不会替你改变前置路由器的设置。
2. **配置总部**　在 **服务 → EasyNet 组网中心 → 总部设置** 填写办公网、前置网关和公网域名。先阅读[部署检查表](docs/deployment.md)，确认管理通道可用。
3. **接入分支**　在 **分公司** 登记公钥、隧道 IP 和 LAN。按 **前置路由** 添加回程路由与端口映射，按 **爱快参数** 配置分公司。
4. **接入终端**　在 **网络拓扑 → 接入设备** 选择配置方式。先验证一台终端与总部双向通信，再开放跨站互访。

<details>
<summary><strong>预览设备接入向导</strong> · 标准 TOML 与独立凭证</summary>

![选择设备名称、虚拟 IPv4、接入路径和协议](docs/assets/enroll.png)

标准 TOML 含共享网络密钥。交给非管理员使用的设备，优先选择独立凭证。详见[接入方式与撤销](docs/enrollment.md)。

</details>

## 适用边界

| 场景 | 支持范围 |
| :--- | :--- |
| 分公司路由器 | 原生 WireGuard。外层支持 IPv4 或 IPv6，业务网段为 IPv4 |
| 动态公网 IP | 可填写域名。IPv4 入口使用 A 记录，WireGuard IPv6 入口单独填写 AAAA 域名 |
| EasyTier 终端 | 总部默认监听 IPv4 TCP，可选 UDP、WS、WSS、QUIC、WG |
| 地址规划 | 最多 64 个分公司、每站 16 个 LAN、总计 128 个 LAN 和 8 个预留池。这些是配置校验上限 |
| 设备配置 | 自动生成前置路由及爱快参数清单，管理员在对应设备上手动应用 |

## 验证结果

**11 个端点 · 110 条有向路径 · 1,100 次 ICMP 回显 · 110 次 TCP 校验通过**

这组数据来自隔离的虚拟网络。参与端点包含 1 台总部主机、5 台分公司 LAN 主机和 5 台 EasyTier 终端。每条路径检查 IPv4 DF 回显、TCP 载荷哈希和对端观察到的源地址。实机兼容性与带宽需要另测。

[验证方法与限制](docs/validation.md) · [原始结果 CSV](tests/matrix.csv) · [检查脚本](scripts/check.sh)

## 参与开发

| 目录 | 内容 |
| :--- | :--- |
| [LuCI 页面](root/www/luci-static/resources/view/easynet) | 拓扑、配置草稿、设备向导与本地二维码 |
| [网关逻辑](root/usr/lib/easynet) | 地址规划、配置生成、应用与恢复 |
| [RPC 与权限](root/usr/share/rpcd) | 管理方法与读写访问控制 |
| [构建脚本](scripts) · [测试](tests) | 上游源码校验、路由回归测试与实验数据 |

阅读[贡献指南](CONTRIBUTING.md)和[安全说明](SECURITY.md)。请勿在公开 Issue 中粘贴设备配置、二维码、密钥或未脱敏日志。

EasyNet 独立维护。项目自身代码采用 [MIT 许可](LICENSE)，EasyTier 和 QRCode.js 的许可见 [NOTICE](NOTICE)。
