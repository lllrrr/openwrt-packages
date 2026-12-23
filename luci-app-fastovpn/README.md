# luci-app-fastovpn

简化的 OpenWrt **OpenVPN（原生 TCP / UDP）** 一键组网 LuCI 插件，界面与体验对齐 `luci-app-fastwg`，可与 `fastwg` 并存（默认网段 `10.77.77.0/24`，接口 `ovpn0`）。

> 完整图文教程（服务端初始化、异地副路由 Site-to-Site 配对、手机/电脑接入及故障排查）请查看 [GUIDE.md](GUIDE.md)。

## 核心特性

- **原生 TCP / UDP 自由切换**：默认 `tcp` + `1194` 端口，可随时切换 `udp` 或改为 `443` 端口穿透严格防火墙，并内置端口占用冲突检测。
- **纯 `openssl` ECDSA P-256 PKI（无需 `easy-rsa`）**：一键生成自签 CA、服务端/客户端证书、`tls-crypt` 静态密钥与 `dh none`，毫秒级初始化。
- **原生安全吊销与踢线**：标准 `crl-verify`（OpenSSL CRL 吊销列表）+ `ccd-exclusive` + `management` Unix Socket 实时 `kill <cn>`（无 `socat`/`nc -U` 时退化为 `SIGHUP`）。
- **Site-to-Site 与手机/电脑兼顾**：
  - 异地路由器（`router`）：自动双写 `server.conf` 的 `route` 与 `ccd/<id>` 的 `iroute`，导出 `.ovpn` 默认 `route-nopull`（不接管副路由默认网关），支持 `fastovpn1:` 配对码与 `fastovpn-ret1:` 回传码。
  - 手机/电脑（`mobile`）：导出单文件内联 `.ovpn` 供官方 OpenVPN Connect 直接导入，支持分流与全局模式（`redirect-gateway def1` + DNS）。
- **全自动网络与防火墙**：`procd` 独立托管 OpenVPN 进程（不侵入 `/etc/config/openvpn`），自动将 `tun` 接口绑定 `lan` 区域（`network` + `device`）、同步 WAN TCP/UDP 放行规则、按需维护 SNAT，并检测/一键修复 Dropbear `DirectInterface='lan'`。
- **零闪存磨损日志**：内存日志 `/tmp/fastovpn.log` 自动轮转 + 只读 `logread` 切换。

## 界面预览

### 状态页欢迎界面
![FastOVPN 状态页欢迎界面预览](docs/images/ui-welcome.png)

### 服务端与对端管理
![FastOVPN 服务端与对端界面预览](docs/images/ui-server.png)

> 更多界面预览（客户端一键导入、总览与状态、运行日志）见 [GUIDE.md](GUIDE.md)。

## 运行时依赖

```makefile
LUCI_DEPENDS:=+luci-base +openvpn-openssl +openssl-util +jshn
LUCI_PKGARCH:=all
```

## 常见问题

- **`kmod-ovpn-backports` 不可用**（OpenWrt 25.12 较早小版本）：在已安装 `kmod-tun` 的前提下可先执行 `apk add --virtual kmod-ovpn-backports` 再安装 `openvpn-openssl`（自动回退用户态 `tun` 通道）；升级至 25.12.6+ 后再 `apk del kmod-ovpn-backports` 安装正式模块。
- **无损单端踢线**：推荐额外安装 `socat` 以避免无 `socat` 时退化为 `SIGHUP`。
- **升级保留**：已通过 `/lib/upgrade/keep.d/luci-app-fastovpn` 保留 `/etc/fastovpn/`。

## 本地验证

```bash
sh -n root/usr/libexec/rpcd/fastovpn root/usr/libexec/fastovpn/*.sh root/etc/init.d/fastovpn root/etc/hotplug.d/iface/95-fastovpn root/etc/uci-defaults/40_luci-app-fastovpn
python3 -m json.tool root/usr/share/luci/menu.d/luci-app-fastovpn.json > /dev/null
python3 -m json.tool root/usr/share/rpcd/acl.d/luci-app-fastovpn.json > /dev/null
node --check htdocs/luci-static/resources/fastovpn/api.js htdocs/luci-static/resources/view/fastovpn/*.js
bash tests/test_fastovpn.sh
```

## License

GPL-3.0-only
