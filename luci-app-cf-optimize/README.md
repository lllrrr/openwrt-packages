# luci-app-cf-optimize

旁路由（ImmortalWrt 25.12+）上的 Cloudflare 节点优选插件：在路由器上运行 CloudflareST 测速，测速状态在 LuCI「服务 → CF 节点优选」页面统一展示，可选推送到 Telegram。

> 本插件只做**测速与状态展示**。它不修改任何代理（Open-Box / mihomo）的配置、文件、节点或分流，也不重启代理。

## 功能

- 定时 / 手动运行 CloudflareST 延迟测速。
- 手动测速防误触开关：`manual_enabled` 默认 `0`（关闭），需在页面打开「允许手动测速」后才能手动触发测速；定时测速与 CLI 应急不受影响。
- 仅保留 LuCI「服务 → CF 节点优选」入口：配置、状态、历史与候选结果都在该页面查看（不再生成独立的静态状态页）。
- 可选把测速结果推送到 Telegram Bot。
- 可选把优选 IP 写入 `/etc/hosts`（默认关闭）。
- 直连测速：通过独立网络命名空间 + 虚拟网线接 `br-lan`，绕开代理，保证测的是真实链路。

## 目录结构

```
root/     → 对应路由器 /
htdocs/   → 对应路由器 /www/
Makefile  → OpenWrt/ImmortalWrt 打包（.ipk / .apk）
```

## 从 GitHub Releases 安装（推荐）

每个 `v*` tag 会自动构建两个可直接安装的包（见 [Releases](https://github.com/fu5502/luci-app-cf-optimize/releases)）：

| 包 | 适用系统 | 包管理器 | 安装命令 |
| --- | --- | --- | --- |
| `luci-app-cf-optimize-1.0.0-r1.apk` | ImmortalWrt 25.12（apk） | `apk` | `apk add --allow-untrusted ./luci-app-cf-optimize-1.0.0-r1.apk` |
| `luci-app-cf-optimize_1.0.0-r1_all.ipk` | OpenWrt 24.10 / ImmortalWrt 24.10（opkg） | `opkg` | `opkg install ./luci-app-cf-optimize_1.0.0-r1_all.ipk` |

安装完成后 rpcd / uhttpd 会被自动重启，LuCI 菜单「服务 → CF 节点优选」随即生效（安装脚本已内置 `rpcd restart`，无需手动执行）。

依赖项（`ucode`、`ucode-mod-fs`、`ucode-mod-uci`、`rpcd`、`rpcd-mod-ucode`、`curl`、`ip-full`、`ca-bundle`）会由包管理器自动安装；其中 `ip-full`（含 `ip netns`，直连通道必需，`ip-tiny` 不含）与 `curl` 通常不在默认镜像里，安装时会被一并拉取。

### 首次下载 CloudflareST 测速核心

本包不含 `CloudflareST` 二进制（保持通用全架构，仅几十 KB）。首次安装后，任选其一：

1. **页面一键下载（推荐）**：LuCI「服务 → CF 节点优选 → 参数与定时 → 检查更新」，插件会按当前 CPU 架构自动下载对应 `cfst_linux_<arch>.tar.gz` 并放到 `/root/cf_optimize/CloudflareST`。
2. **手动放置**：从 [XIU2/CloudflareSpeedTest Releases](https://github.com/XIU2/CloudflareSpeedTest/releases) 下载对应架构的 `cfst_linux_<arch>.tar.gz`，解压后把可执行文件放到 `/root/cf_optimize/CloudflareST` 并 `chmod +x`。

## 从源码安装（开发 / 不打包）

把 `root/` 与 `htdocs/` 下的文件按对应路径放到路由器上（例如 `scp`），然后：

```sh
# 注册 rpcd 插件（新增 ucode 插件必须重启 rpcd，reload 不会注册新对象）
/etc/init.d/rpcd restart
# 刷新 LuCI 缓存
rm -rf /tmp/luci-modulecache /tmp/luci-indexcache*
# 重启 uhttpd（让 LuCI 菜单生效）
/etc/init.d/uhttpd restart
```

## 升级

升级直接安装新版 `.apk` / `.ipk` 即可（`apk add --allow-untrusted` / `opkg install` 会自动覆盖旧文件并保留配置文件）：

- 配置文件 `/etc/config/cf_optimize` 为 conffile，升级时保留你已修改的配置。
- 运行态数据 `/root/cf_optimize/`（`CloudflareST`、`ip_custom.txt`、`result.csv`、`state.json`、`history.json`）与 `/etc/cf_optimize.secret`（Telegram Token）均不在包内，升级不受影响、不会被覆盖。

## 卸载

### 通过包管理器卸载

```sh
# ImmortalWrt 25.12（apk）
apk del luci-app-cf-optimize

# OpenWrt 24.10（opkg）
opkg remove luci-app-cf-optimize
```

> 卸载后配置文件 `/etc/config/cf_optimize`（conffile）与运行态数据 `/root/cf_optimize/`、`/etc/cf_optimize.secret` 会保留；如要彻底清除，请手动删除，见下。

### 手动彻底清除

```sh
rm -f /etc/config/cf_optimize
rm -f /etc/cf_optimize.secret
rm -rf /root/cf_optimize /usr/share/cf_optimize
rm -f /usr/share/rpcd/ucode/cf_optimize
rm -f /usr/share/rpcd/acl.d/luci-app-cf_optimize.json
rm -f /usr/share/luci/menu.d/luci-app-cf_optimize.json
rm -f /www/luci-static/resources/view/services/cf_optimize.js
/etc/init.d/rpcd restart && /etc/init.d/uhttpd restart
```

## 安全红线（务必遵守）

- **默认只测速**：定时测速默认关闭（`enabled='0'`），手动测速开关默认关闭（`manual_enabled='0'`），默认不写 hosts（`write_hosts='0'`）。
- **不碰代理**：本插件绝不修改、不重启 Open-Box / mihomo 的任何配置、文件、节点与分流。
- **Token 只在本机**：Telegram Bot Token 只保存在 `/etc/cf_optimize.secret`（权限 0600），任何接口不回显明文、不写入 UCI、日志、状态文件或仓库。本仓库绝不含任何 Token、密码、UUID。
- **拒绝 argotunnel.com**：`hosts_domain` 硬性拒绝 `argotunnel.com` / `trycloudflare.com`，防止中断 Cloudflare Tunnel。
