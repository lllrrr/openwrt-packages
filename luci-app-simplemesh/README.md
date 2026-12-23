# luci-app-simplemesh（简单Mesh）

适用于 **OpenWrt 23.05 / 24.10 / ImmortalWrt 25.12**（同时兼容 `opkg` 与 `apk`）的极简 LuCI 无线漫游插件（纯 LuCI JS 视图 + UCI + procd + POSIX Shell，零 Lua / 第三方依赖）。

---

## 使用方法

1. **组网前提**：多台 OpenWrt / ImmortalWrt 路由器通过网线处于同一二层局域网（例如主路由 + 有线 AP / Mesh 节点），各节点 Wi-Fi 名称（SSID）、密码和加密方式保持完全一致。
2. **开启漫游**：每台路由器进入 **LuCI → 网络 → 简单Mesh**，确认顶部提示无线组件就绪（已安装完整版 `wpad`），勾选 **「启用简单Mesh」** 后点击 **「保存并应用」**。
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
3. 刷新 LuCI 网页，在左侧菜单 **网络 → 简单Mesh** 即可使用。
4. 如需卸载：
   ```sh
   sh /tmp/simplemesh/uninstall.sh
   ```

### 方式二：OpenWrt SDK / 源码编译 `.ipk`

1. 将本仓库复制到 OpenWrt 源码或 SDK 的 `package/luci-app-simplemesh`（或 `feeds/luci/applications/luci-app-simplemesh`）：
   ```sh
   git clone https://github.com/laoztower/luci-app-simplemesh.git /path/to/openwrt/package/luci-app-simplemesh
   ```
2. 在 OpenWrt 根目录选中并编译：
   ```sh
   make menuconfig   # LuCI -> 3. Applications -> luci-app-simplemesh
   make package/luci-app-simplemesh/compile V=s
   ```
3. 编译生成的 `.ipk` 位于 `bin/packages/<arch>/base/luci-app-simplemesh_*.ipk`，上传至路由器后执行：
   ```sh
   opkg install luci-app-simplemesh_*.ipk
   ```

---

## 核心原理

在插件页面开启 **「启用简单Mesh」** 并点击 **「保存并应用」** 后，后台脚本 `/usr/bin/simplemesh-apply` 会自动遍历 `/etc/config/wireless` 中所有已启用的 `mode='ap'` 接口：
- **自动计算一致的 `mobility_domain`**：对 `ssid` 字符串计算 MD5 哈希并取前 4 位十六进制字符（`printf '%s' "$ssid" | md5sum | cut -c1-4`）。多台路由器只要 SSID 相同，生成的 `mobility_domain` 绝对一致。
- **802.11r（快速漫游 FT）**：写入 `ieee80211r='1'`、`mobility_domain`、`ft_over_ds`（默认 `0`）、`ft_psk_generate_local='1'`（自动跳过无密码/OWE 接口）。
- **802.11k（邻居报告 RRM）**：写入 `ieee80211k='1'`、`rrm_neighbor_report='1'`、`rrm_beacon_report='1'`。
- **802.11v（BSS 过渡管理 WNM）**：写入 `ieee80211v='1'`、`bss_transition='1'`、`wnm_sleep_mode='1'`、`time_advertisement='2'`。
- **老旧 2.4GHz 设备兼容模式**：可在「高级选项」中开启 **「仅 5GHz/6GHz 开启 802.11r」**，让 2.4GHz 仅保留 802.11k/v，避免早期智能插座/摄像头等设备无法连接。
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
