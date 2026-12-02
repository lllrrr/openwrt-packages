<div align="center">

# luci-app-wrtbox

[![OpenWrt](https://img.shields.io/badge/OpenWrt-25%2B%20(apk)-00B5E2?style=flat-square&logo=openwrt&logoColor=white)](https://openwrt.org/)
[![Core](https://img.shields.io/badge/Core-reF1nd%2Fsing--box-6E44FF?style=flat-square)](https://github.com/reF1nd/sing-box-releases)
[![Package](https://img.shields.io/badge/Package-all%20(.apk)-2EA44F?style=flat-square)](#安装方式)
[![License](https://img.shields.io/badge/License-Apache--2.0-orange?style=flat-square)](Makefile)

</div>

---


<div align="center">
  <img src="screenshot.png" alt="WrtBox UI Screenshot" width="100%" style="border-radius: 8px; border: 1px solid #33363f;" />
</div>

---

## 安装方式

> [!IMPORTANT]
> **适用系统**：**OpenWrt 25.x.x 及以上版本**  
> 本插件采用 **`apk` 安装包格式，全架构通用（x86_64 / ARM64 / ARM 等平台均可直接安装）**，内核会在网页端按设备架构自动匹配下载。

1. 从本项目的 **Releases**下载 `luci-app-wrtbox-*.apk` 安装包。
2. 上传到路由器 `/tmp` 目录后，在终端运行：

```sh
apk add --allow-untrusted /tmp/luci-app-wrtbox-*.apk
```

---

## 依赖说明（sing-box 运行环境）

插件安装完成后会自动执行一次依赖检测（`/usr/libexec/wrtbox/dep-check.sh ensure`），逐个判断：**已装 → 跳过；未装但软件源里有 → 自动安装；软件源里没有（内核已内建 / 该固件不带）→ 跳过并记录日志**，任何一步失败都不会影响插件本身的安装。服务每次启动时若检测到内核版本变化（固件升级后 kmod ABI 全失效），也会重新检测一遍。

手动查看/补齐：

```sh
/usr/libexec/wrtbox/dep-check.sh check    # 只检查：ok / miss / n/a
/usr/libexec/wrtbox/dep-check.sh ensure   # 缺什么装什么
```

| 依赖包 | 适用场景 | 说明 |
| :--- | :--- | :--- |
| `kmod-tun` | **TUN 模式** | 创建 `tun` 虚拟网卡，使用 `tun` 入站时必装 |
| `kmod-inet-diag` | **基础诊断 / 进程匹配** | Socket 状态查询与连接信息诊断 |
| `kmod-veth` | **eBPF 模式** | `ebpf` 入站会创建独立 TC veth 对；缺它会报 `create isolated TC veth (CONFIG_VETH and CAP_NET_ADMIN required): operation not supported` 并进入重启循环 |
| `kmod-sched-core` | **eBPF 模式** | 提供 `sch_ingress`（clsact），即 TC 挂载点 |
| `kmod-sched` | **eBPF 模式** | 提供 `cls_*` / `act_*` 分类器与动作 |
| `nftables` | **TUN 模式防火墙规则** | 插件用独立 `inet wrtbox_tun` 表放行 tun 接口流量 |
| `kmod-nft-tproxy` | **TProxy 透明代理** | 使用 `tproxy` 入站配合 `nftables` 劫持流量时必装 |
| `kmod-nft-socket` | **TProxy / Socket 匹配** | 配合 `tproxy` 识别本地 Socket 防止回环时必装 |
| `kmod-nft-queue` | **NFQUEUE 队列** | 使用基于 `nftables` `queue` 转发的规则时必装 |
| `ip-full` | **策略路由（推荐）** | 提供完整 `ip rule` / `ip route` 支持，部分 `tun` 路由场景建议安装 |
| `ca-bundle` | **TLS 证书**（包依赖，必装） | HTTPS 订阅拉取与 TLS 校验 |

### 一键安装常用依赖

```sh
apk update
apk add kmod-tun kmod-inet-diag kmod-veth kmod-sched-core kmod-sched kmod-nft-tproxy kmod-nft-socket kmod-nft-queue ip-full
```

> [!NOTE]
> - `kmod-*` 必须与固件内核版本严格一致，请始终用本机包管理器安装（`apk add` / `opkg install`），不要跨设备拷贝安装包；
> - 部分第三方固件已将 `TUN` / `VETH` / `NFT_TPROXY` 直接编译进内核，此时对应 `kmod-*` 包不存在，检测会显示 `n/a` 并跳过，不影响使用；
> - 固件升级后内核 ABI 变化，kmod 需要重新安装，插件下次启动会自动重新检测。

---

## 卸载

除了包内文件，插件运行时还会留下内核二进制、订阅、cron 条目和 nft 表，`apk del` 不会回收这些。用仓库里的 [`uninstall.sh`](uninstall.sh) 一次清干净，可 SSH 远程一键调用：

```sh
# SSH 登录路由器后执行，会先问一次确认
wget -qO- https://raw.githubusercontent.com/OpenSourceVision/WrtBox/main/uninstall.sh | sh

# 国内网络直连 raw 常被阻断，套一层加速前缀（ghfast / gh-proxy 任选）
wget -qO- https://ghfast.top/https://raw.githubusercontent.com/OpenSourceVision/WrtBox/main/uninstall.sh | sh

# 只看会删什么，一个字节都不动
wget -qO- https://raw.githubusercontent.com/OpenSourceVision/WrtBox/main/uninstall.sh | sh -s -- --dry-run

# 无人值守 / 保留配置 / 删前备份到 /root
wget -qO- https://raw.githubusercontent.com/OpenSourceVision/WrtBox/main/uninstall.sh | sh -s -- -y -b
```

脚本流程：

| 步骤 | 动作 |
| :--- | :--- |
| 1 | 检查 root 与包管理器（apk / opkg），统计将释放的空间 |
| 2 | `init.d stop` + `disable`，按可执行文件路径杀掉 `/usr/libexec/wrtbox/sing-box`（不误伤系统自带 sing-box） |
| 3 | 删除 nft 表 `inet wrtbox_tun`，清掉 `/etc/crontabs/root` 里的订阅更新任务 |
| 4 | 卸载主包与 `luci-i18n-wrtbox-*` 翻译包（翻译包依赖主包，必须先删，否则 apk 会拒绝） |
| 5 | 兜底清理 `/etc/wrtbox`、`/usr/libexec/wrtbox`、`/tmp/wrtbox*`、菜单 / ACL / ucode / CSS / lmo 残留 |
| 6 | 重载 rpcd、清 LuCI 缓存，逐条复查残留，全部干净才返回 0 |

> [!NOTE]
> `-k` 会保留 `/etc/wrtbox` 与 `/etc/config/wrtbox`（订阅与设置），只删程序；`-b` 会先打包到 `/root/wrtbox-backup-<时间>.tar.gz`。`/etc/sing-box` 不属于本插件，不会被删除。

---

## 目录说明

| 用途 | 路径 |
| :--- | :--- |
| **内核安装路径** | `/usr/libexec/wrtbox/sing-box`（固定路径，安装/升级自动写入） |
| **配置文件目录** | `/etc/wrtbox/profiles/`（存放上传或订阅拉取的 JSON） |
| **当前运行配置** | `/etc/wrtbox/active.json`（失败回滚备份为 `active.json.bak`） |
| **插件设置文件** | `/etc/config/wrtbox` |
