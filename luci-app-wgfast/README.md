# luci-app-wgfast

简化的 OpenWrt WireGuard 一键组网 LuCI 插件。

把传统「新建接口 → 生成密钥 → 手动选区域 → 手动加 WAN 放行 → 手动改 AllowedIPs/删 DNS → 副路由贴配置再改防火墙 → 手动加 SNAT」的繁琐流程，浓缩为：

> **主路由一键初始化 → 添加对端一键导出 → 副路由/手机一键导入自动生效**

---

## 核心功能

### 1. 服务端（主路由）
- **一键初始化**：自动生成服务端密钥对、自动检测本机 LAN 网段与已配置的 DDNS 域名/WAN IP
- **自动防踩坑**：默认使用合规私有隧道网段（`10.66.66.1/24`），输入公网 IP 段时会发出提示
- **防火墙全自动**：
  - 自动将 WireGuard 接口加入 **`lan` 防火墙区域**
  - 自动创建/同步 WAN 入站 UDP 放行规则（`Allow-WGFast-<iface>`），修改监听端口自动同步
  - 可选自动维护 **SNAT 规则**（`WGFast-SNAT-<iface>-*`），确保手机/电脑通过主路由中转访问异地副路由内网时无需手配防火墙
- **支持两类对端**：
  - **异地 OpenWrt 路由器（Site-to-Site）**：自动分配隧道 IP、生成密钥与 PSK、设置 `route_allowed_ips=1` 与 `PersistentKeepalive=25`，导出时自动剔除 DNS 并仅路由隧道与各端内网网段
  - **手机 / 电脑（WireGuard App）**：一键生成**纯本地 SVG 二维码**（无需安装 `qrencode`）与标准 `.conf` 文件，支持「仅内网分流（默认）」与「全局流量」切换
- **密钥安全**：支持「导入后清除服务端暂存的客户端私钥」（不影响隧道运行），也可随时重新生成对端密钥

### 2. 客户端（副路由）
- **一键导入**：支持粘贴 `wgfast1:...` 配对码、粘贴或上传标准 WireGuard `.conf` 文件，导入前可实时预览
- **自动生效**：自动创建/更新接口与对端、启用 `route_allowed_ips`、加入 **`lan` 防火墙区域**并重载生效
- **副路由回传码**：导入后自动检测副路由自己的 LAN 网段，生成极短的 `wgfast-ret1:...` 回传码（含公钥与 LAN CIDR），贴回主路由即可自动补齐路由并拦截网段冲突

### 3. 状态与防火墙健康检查（首页）
- 服务**停止 / 启动**开关（保留全部密钥、对端与配置）
- 对端**允许 / 阻断**开关（实时断开并移除路由/SNAT，保留密钥，随时恢复）
- 一目了然检查：接口存在、`lan` 区域绑定、WAN UDP 入站规则及端口一致、SNAT 规则、运行状态、**Dropbear `DirectInterface='lan'` 检测与一键修复**
- **一键修复防火墙并重启接口**
- 实时显示各对端握手时间、最新端点 IP 与收发流量

### 4. 日志、监控与 WAN 热插拔
- **独立内存日志（`/tmp/wgfast.log`）**：零闪存磨损，内置纯 POSIX `sh` 行数轮转（`300` / `500` / `1000` 行）；日志内容与标签统一纯英文，支持切换只读系统接口日志（`logread`）、复制、下载 `.log`、清空独立日志
- **开机自启通断监控（`procd`）**：每 60s 检测对端上线 / 离线 / 端点 IP 变更；客户端离线且使用 DDNS 域名时自动刷新 `endpoint`（180s 冷却防刷 DNS）
- **WAN 上线热插拔（`95-wgfast`）**：`wan*` / `wwan` `ifup` 时，客户端自动 `ifup` 重解析 DDNS，服务端不打断现有隧道仅记录日志

---

## 目录结构

```text
luci-app-wgfast/
├── Makefile                        # 兼容 OpenWrt 23.05/24.10 (.ipk) 与 25.12 (.apk)
├── .github/workflows/build.yml     # 自动测试 + 打包 .ipk/.apk + Tag 发布 Release
├── htdocs/luci-static/resources/
│   ├── view/wgfast/
│   │   ├── status.js               # 总览、健康检查与实时状态（首页）
│   │   ├── server.js               # 服务端与对端管理
│   │   ├── client.js               # 客户端一键导入
│   │   └── logs.js                 # 运行与连接日志
│   └── wgfast/
│       ├── api.js                  # RPC 封装、公共组件、编解码与 .conf 解析
│       ├── qr.js                   # 零依赖纯 JS SVG 二维码生成
│       └── style.css               # flat-card UI 样式（Bootstrap / Argon 浅深双模式）
├── po/
│   ├── templates/wgfast.pot
│   └── zh_Hans/wgfast.po           # 完整简体中文翻译
├── root/
│   ├── etc/
│   │   ├── config/wgfast
│   │   ├── hotplug.d/iface/95-wgfast
│   │   ├── init.d/wgfast           # procd 开机自启监控服务
│   │   └── uci-defaults/40_luci-app-wgfast
│   └── usr/
│       ├── libexec/
│       │   ├── rpcd/wgfast         # POSIX sh rpcd 后端（依赖 jshn/uci/wg）
│       │   └── wgfast/
│       │       ├── log.sh          # 内存日志与轮转 helper
│       │       └── monitor.sh      # 60s 通断监控与 DDNS 刷新
│       └── share/
│           ├── luci/menu.d/luci-app-wgfast.json
│           └── rpcd/acl.d/luci-app-wgfast.json
└── tests/
    └── test_wgfast.sh              # 本地自动化回归测试脚本（16 项）
```

---

## 安装与使用

### 运行时依赖
- `luci-base`
- `kmod-wireguard`
- `wireguard-tools`
- `jshn`（OpenWrt 默认自带）

> 本插件为纯脚本无架构包（`PKGARCH:=all` / `noarch`），兼容 x86_64、aarch64、mips 等所有架构。

### 安装命令

**OpenWrt 25.12（`.apk`）**：
```sh
apk add --no-network --allow-untrusted luci-app-wgfast-*.apk luci-i18n-wgfast-zh-cn-*.apk
rm -f /tmp/luci-indexcache* /tmp/luci-modulecache/*
sleep 1; ubus list wgfast >/dev/null 2>&1 || /etc/init.d/rpcd restart
```

**OpenWrt 23.05 / 24.10（`.ipk`）**：
```sh
opkg install luci-app-wgfast_*.ipk luci-i18n-wgfast-zh-cn_*.ipk
```

安装完成后，在 LuCI 菜单 **VPN → WGFast** 中打开即可。

---

## 使用 OpenWrt SDK 编译

将本仓库放入 SDK 的 `package/luci-app-wgfast` 后：

```sh
./scripts/feeds update luci
./scripts/feeds install luci-base
make defconfig
make -j$(nproc) package/feeds/luci/luci-base/host/compile
# 直接调用单包 Makefile 编译，避免触发 package/kernel/linux 全量 kmod 重打包
make -r -C package/luci-app-wgfast compile TOPDIR="$PWD"
```

---

## 本地测试

```sh
bash tests/test_wgfast.sh
```

## License

GPL-3.0-only — Copyright (C) 2026 COFFEELB
