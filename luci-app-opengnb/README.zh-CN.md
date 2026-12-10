# luci-app-opengnb

[English](README.md) | 简体中文

面向 [OpenGNB](https://github.com/opengnb/opengnb)（去中心化 P2P 异地组网与极致内网穿透虚拟网络）的现代 OpenWrt LuCI 管理插件。

采用 OpenWrt 官方最新规范的 **纯前端 LuCI JS (`view.*`) + `rpcd` `ucode` 后端** 实现，**零 Lua 运行时依赖**，原生兼容 OpenWrt 23.05、24.10 及最新 SNAPSHOT 固件。

---

## 核心特性

- **日常 UCI 实例管理（`VPN -> OpenGNB -> 实例管理`）**
  - 完整支持 `full`（标准配置目录 + Ed25519 公私钥双向认证）、`lite`（纯 UCI 口令快速组网）与 `index`（`-P` 纯公网信令服务）三种模式。
  - 顶部服务状态栏支持一键 **启动 / 重启 / 停止**。
  - `full` 模式内置 **在线配置与密钥弹窗**：直接在网页内查看/编辑 `node.conf`、`route.conf`、`address.conf`，查看本机及对等节点公钥，并支持一键调用 `gnb_crypto` 生成 Ed25519 密钥对。
- **实时穿透与链路监控（`VPN -> OpenGNB -> 运行状态`）**
  - 每 5 秒通过 `gnb_ctl` 共享内存（`gnb.map`）与 `ubus` 自动刷新。
  - 直观展示各节点的链路状态徽标（**本机节点 / P2P 直连 / 中继探测中**）、虚拟 IP、外网映射端点、探测往返延迟（`ms`）与累计收发流量。
  - 后端自动对 `gnb_ctl` 输出中的动态对称会话密钥（`crypto_key`、`key512`、`shared_secret_sha512`）进行脱敏过滤，防止敏感密钥通过接口外泄。
- **5 步交互式多节点组网向导（`VPN -> OpenGNB -> 组网向导`）**
  - 完整移植并强化 `gnb_config` 终端向导的最新能力：
    0. **欢迎与原理演示**：三阶段 NAT 打洞与零中继 P2P 直连动态拓扑演示。
    1. **网段规划 (`route.conf`)**：规划 2～254 个节点（`1001` 信令节点 + `1002..1000+N` 对等路由节点，默认 `10.1.0.x`），实时预览全网虚拟 IP 分配表，并支持 `route.conf` 高级源码编辑（配置 `net-to-net` 子网互通与 `relay` 中继转发）。
    2. **寻址服务 (`address.conf`)**：配置主/备 Index 地址（支持 IPv4 / IPv6 / 域名），并提供 `address.conf` 高级源码编辑弹窗。
    3. **节点参数 (`node.conf`)**：设置起始监听端口、MTU、多套接字并发探测（`multi-socket`）、联合转发（`unified-forwarding`）、加密算法（`xor` / `arc4` / `none`）、`zip` 压缩与口令，支持 `node.conf` 母版源码自定义。
    4. **非破坏性密钥管理、部署指南生成 & 一键分发**：
       - **安全密钥生命周期**：实时扫描 `/etc/opengnb/wizard/staging/keys/`，提供 **创建密钥**、**补齐缺失密钥**（扩容节点时保留旧密钥不动）与 **备份并重建密钥**（自动按时间戳归档至 `staging/keys_YYYYMMDD_HHMMSS/`，绝不覆盖丢失旧密钥），并常驻私钥安全离线保管提醒。
       - **自动生成 `OpenGNB_DEPLOY.md` 部署指南**：输出包含网络总览、节点分配清单、防火墙与启动命令的定制化部署手册，支持网页在线预览与单文件下载。
       - **一键应用到本机**：任选一个生成好的节点（如 `node_1002`）一键部署至本机 `/etc/opengnb/<实例>`，自动将 `ctl_block` 指向内存盘 `/tmp/gnb.<实例>.map`（避免磨损路由器闪存）并重载启动服务。
       - **一键下载配置包**：在浏览器中直接按单节点（如 `opengnb-node_1003.tar.gz`）或全网归档（含 `OpenGNB_DEPLOY.md`，自动排除 `staging/` 私钥母版与历史备份）打包下载。

---

## 编译与安装

前置依赖：基础软件包 `opengnb`（`net/opengnb` >= 1.6.9，含 `procd` init 脚本与 UCI 配置）。

### 方式一：直接克隆至 OpenWrt `package/` 目录

```bash
cd /path/to/openwrt
./scripts/feeds update -a
./scripts/feeds install -a

git clone https://github.com/opengnb/luci-app-opengnb.git package/luci-app-opengnb

make defconfig
make package/luci-app-opengnb/compile V=s
```

### 方式二：放入 `feeds/luci/applications/` 目录

```bash
cp -r luci-app-opengnb /path/to/openwrt/feeds/luci/applications/
./scripts/feeds update luci
./scripts/feeds install -a -p luci
make package/luci-app-opengnb/compile V=s
```

### 路由器安装

```bash
# opkg 固件 (23.05 / 24.10)
opkg install opengnb_*.ipk luci-app-opengnb_*.ipk luci-i18n-opengnb-zh-cn_*.ipk
/etc/init.d/rpcd restart

# apk 固件 (SNAPSHOT)
apk add --allow-untrusted opengnb_*.apk luci-app-opengnb_*.apk luci-i18n-opengnb-zh-cn_*.apk
/etc/init.d/rpcd restart
```

---

## 开源协议

本项目基于 [Apache License 2.0](LICENSE) 协议开源（`SPDX-License-Identifier: Apache-2.0`），与 OpenWrt 官方 LuCI 插件生态保持一致。
