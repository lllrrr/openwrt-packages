# luci-app-simplemesh（简单AP）

适用于 **OpenWrt 23.05 / 24.10 / ImmortalWrt 25.12** 及以上版本（同时兼容 `opkg` 与 `apk`）的极简 LuCI 工具，集 **「一键 AP 模式（Dumb AP / 全口盲插）」** 与 **「802.11r/k/v 无线漫游」** 于一体（纯 LuCI JS 视图 + rpcd (ubus) + UCI + procd + POSIX Shell，零 Lua / 第三方依赖）。

---

## 使用方法

### 一、一键 AP 模式（有线节点转 Dumb AP / 全口盲插）

1. **进入页面**：打开 **LuCI → 网络 → 简单AP**，切换到 **「一键 AP 模式」** 标签页（与无线漫游表单完全隔离，避免调 Wi-Fi 时误切网络失联）。
2. **填写参数**：
   - **AP 内网 IP 地址**（必填）：设置为与主路由同一网段且未被占用的静态 IP（如 `192.168.1.2`）。
   - **主路由网关 / DNS**（选填）：留空自动推断为所填 IP 同网段的 `.1`。
   - **子网掩码**：默认 `255.255.255.0`。
   - **删除 WAN 口并将所有网口合并为 LAN（全口盲插）**：默认勾选，适用于 OpenWrt 23.05+ DSA 多口路由；自动将原 WAN 物理口并入 `br-lan`，并删除 `wan` / `wan6` 及独立 `br-wan`。
3. **提交切换**：点击 **「保存并一键切换 AP 模式」**，在二次确认弹窗中核对信息后确认执行。
4. **连接与访问**：切换指令下发后会弹出新管理地址弹窗（`http://<新IP>`）。等待约 10 秒，将主路由 LAN 口网线插入本设备**任意网口**（开启全口盲插后所有网口均为 LAN），即可通过新地址访问后台。

#### 配置备份与 SSH 回滚恢复

首次执行一键 AP 模式前，插件会自动将原始配置备份到 `/etc/simplemesh-ap-backup/`（后续重复切换不会覆盖首次备份）。如需在极端情况下通过 SSH 恢复为默认路由模式：

```sh
cp -f /etc/simplemesh-ap-backup/network /etc/config/network
cp -f /etc/simplemesh-ap-backup/dhcp /etc/config/dhcp
/etc/init.d/firewall enable && /etc/init.d/firewall start
/etc/init.d/odhcpd enable && /etc/init.d/odhcpd start
/etc/init.d/dnsmasq restart
/etc/init.d/network restart
```

### 二、802.11r/k/v 无线漫游

1. **组网前提**：多台 OpenWrt / ImmortalWrt 路由器通过网线处于同一二层局域网（例如主路由 + AP 节点），各节点 Wi-Fi 名称（SSID）、密码和加密方式保持完全一致。
2. **开启漫游**：每台路由器进入 **LuCI → 网络 → 简单AP → 无线漫游设置**，确认顶部提示无线组件就绪（已安装完整版 `wpad`），勾选 **「启用无线漫游（802.11r/k/v）」** 后点击 **「保存并应用」**。
3. **验证生效**：页面表格会显示各频段自动生成的相同 `Mobility Domain`，以及 `已启用 (802.11r / 802.11k / 802.11v)` 状态。
4. **老设备兼容（可选）**：若老旧 2.4GHz 智能插座、摄像头等设备无法连接，可在 **「高级选项」** 中勾选 **「仅 5GHz/6GHz 开启 802.11r」**。

---

## 安装方式

### 方式一：免编译直接安装（推荐用于路由器快速测试）

1. 克隆仓库并上传到路由器的 `/tmp/simplemesh`（例如使用 `scp`）：
   ```sh
   git clone https://github.com/laoztower/luci-app-simplemesh.git
   scp -r luci-app-simplemesh root@192.168.1.1:/tmp/simplemesh
   ```
2. SSH 登录路由器并执行安装脚本：
   ```sh
   sh /tmp/simplemesh/install.sh
   ```
3. 刷新 LuCI 网页，在左侧菜单 **网络 → 简单AP** 即可使用。
4. 如需卸载：
   ```sh
   sh /tmp/simplemesh/uninstall.sh
   ```

### 方式二：OpenWrt SDK / 源码编译 `.ipk` / `.apk`

1. 将本仓库复制到 OpenWrt 源码或 SDK 的 `package/luci-app-simplemesh`（或 `feeds/luci/applications/luci-app-simplemesh`）：
   ```sh
   git clone https://github.com/laoztower/luci-app-simplemesh.git /path/to/openwrt/package/luci-app-simplemesh
   ```
2. 在 OpenWrt 根目录选中并编译：
   ```sh
   make menuconfig   # LuCI -> 3. Applications -> luci-app-simplemesh
   make package/luci-app-simplemesh/compile V=s
   ```
3. 编译生成的安装包位于 `bin/packages/<arch>/base/`：
   ```sh
   # OpenWrt 23.05 / 24.10 (opkg)
   opkg install luci-app-simplemesh_*.ipk

   # ImmortalWrt 25.12+ (apk)
   apk add --allow-untrusted luci-app-simplemesh-*.apk
   ```

---

## 核心原理

### 1. 一键 AP 模式（`/usr/libexec/rpcd/simplemesh`）
- 暴露 ubus 对象 `simplemesh`，提供 `status` 与 `apply_ap` 两个方法。
- 首次修改前自动备份 `/etc/config/network` 与 `/etc/config/dhcp` 至 `/etc/simplemesh-ap-backup/`。
- 默认从 `network.wan.device`（及独立 `br-wan` 网桥 `ports`）递归提取纯物理网口（跳过 `eth0.2` 等 VLAN 子接口），通过 `uci add_list` 并入 `br-lan` 后彻底删除 `wan`、`wan6` 及独立 `br-wan`。
- 将 `network.lan` 设为静态 IP、写入 `gateway` 与 `dns`、删除 `ip6assign`；将 `dhcp.lan` 设为 `ignore='1'`、`dhcpv6='disabled'`、`ra='disabled'`。
- 先返回 JSON 响应，再于后台脱离子进程延迟 2 秒停止并禁用 `firewall` / `odhcpd`，重启 `dnsmasq` 与 `network`，避免截断 HTTP 响应。

### 2. 无线漫游（`/usr/bin/simplemesh-apply`）
- **自动计算一致的 `mobility_domain`**：对 `ssid` 字符串计算 MD5 哈希并取前 4 位十六进制字符（`printf '%s' "$ssid" | md5sum | cut -c1-4`）。多台路由器只要 SSID 相同，生成的 `mobility_domain` 绝对一致。
- **802.11r（快速漫游 FT）**：写入 `ieee80211r='1'`、`mobility_domain`、`ft_over_ds`（默认 `0`）、`ft_psk_generate_local='1'`（自动跳过无密码/OWE 接口）。
- **802.11k（邻居报告 RRM）**：写入 `ieee80211k='1'`、`rrm_neighbor_report='1'`、`rrm_beacon_report='1'`。
- **802.11v（BSS 过渡管理 WNM）**：写入 `ieee80211v='1'`、`bss_transition='1'`、`wnm_sleep_mode='1'`、`time_advertisement='2'`。
- **老旧 2.4GHz 设备兼容模式**：可在「高级选项」中开启 **「仅 5GHz/6GHz 开启 802.11r」**，让 2.4GHz 仅保留 802.11k/v。
- **关闭清理**：关闭总开关或卸载时，自动清理上述漫游参数并执行 `uci commit wireless && wifi reload`。

---

## 目录结构

```text
luci-app-simplemesh/
├── LICENSE
├── Makefile
├── install.sh
├── uninstall.sh
├── README.md
├── htdocs/
│   └── luci-static/
│       └── resources/
│           └── view/
│               └── simplemesh.js
└── root/
    ├── etc/
    │   ├── config/
    │   │   └── simplemesh
    │   ├── init.d/
    │   │   └── simplemesh
    │   └── uci-defaults/
    │       └── 99-luci-app-simplemesh
    └── usr/
        ├── bin/
        │   └── simplemesh-apply
        ├── libexec/
        │   └── rpcd/
        │       └── simplemesh
        └── share/
            ├── luci/
            │   └── menu.d/
            │       └── luci-app-simplemesh.json
            └── rpcd/
                └── acl.d/
                    └── luci-app-simplemesh.json
```

---

## 替换精简版 `wpad-basic`（如页面提示警告）

OpenWrt 官方默认固件通常预装 `wpad-basic-mbedtls`（或 `wpad-basic-wolfssl`），缺少完整的 802.11k/v 支持。通过 SSH 执行以下命令即可替换为完整版：

```sh
# OpenWrt 23.05 / 24.10 (opkg)
opkg update
opkg remove wpad-basic*
opkg install wpad-mbedtls
reboot
```

```sh
# OpenWrt / ImmortalWrt 25.x (apk)
apk update
apk del wpad-basic-mbedtls
apk add wpad-mbedtls
reboot
```

---

## 开源协议

本项目基于 [MIT License](LICENSE) 开源发布。
