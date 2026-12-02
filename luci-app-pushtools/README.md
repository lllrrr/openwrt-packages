# luci-app-pushplus

基于 [PushPlus](https://www.pushplus.plus/) 的 OpenWrt 路由器状态推送插件，参考 `tty228/luci-app-wechatpush` 的结构，
由 GitHub Actions 自动编译，同时产出旧版 `ipk`（23.05/24.10）与新版 `apk`（25.12+）安装包。

## 功能

- **定时推送**：可选 1 / 2 / 3 / 6 / 12 小时间隔，推送路由器 IP、在线设备总数、设备清单（名称 / MAC / IP / 接口 / 在线时长）。
- **设备上下线推送**：30 秒轮询 ARP 邻居表，上线 / 下线推送设备名称、MAC、IP、接口。
- **登录提醒**：监听系统日志，推送 LuCI Web 登录与 SSH（密码 / 公钥）登录的用户与来源 IP。
- **设置页面**：开关、Token、群组 Topic、定时间隔、各类推送开关。
- **在线设备页面**：LuCI 风格 HTML 表格展示设备名称、MAC、IP、接口、在线时间。
- **MAC 别名备注**：在页面或 UCI 中为指定 MAC 设置备注名，推送与设备列表优先显示备注名。

## 目录结构

```
luci-app-pushplus/
├── Makefile                              # OpenWrt 包定义（luci.mk，架构无关 all）
├── root/
│   ├── etc/
│   │   ├── config/pushplus               # UCI 配置
│   │   ├── init.d/pushplus                # procd 服务脚本
│   │   ├── uci-defaults/40_pushplus       # 安装后开机自启
│   │   └── pushplus/
│   │       ├── pushplus.sh                # 主守护：采集 / 上下线 / 登录监听 / 定时推送
│   │       └── pushplus_api.sh            # PushPlus HTTP 接口封装
│   └── usr/                               # （预留）
├── luasrc/
│   ├── controller/pushplus.lua            # 菜单入口 + 在线设备表格页面
│   └── model/cbi/pushplus.lua             # CBI 设置页 + MAC 别名表格段
└── .github/workflows/build.yml            # 多分支 × 多架构编译 + APK 签名 + Release
```

## UCI 配置（/etc/config/pushplus）

```
config pushplus
	option enable '0'
	option token '你的PushPlus Token'
	option topic ''                # 群组 Topic，可留空
	option cron_interval '0'       # 0 关闭；1/2/3/6/12 小时
	option notify_online '1'
	option notify_offline '1'
	option notify_login '1'

config macalias
	option mac 'AA:BB:CC:DD:EE:01'
	option alias '我的手机'
```

`config macalias` 段可重复添加多段；也可直接在「服务 → PushPlus 推送 → MAC 设备别名备注」表格里增删。

## 安装

旧版（ipk，23.05 / 24.10）：

```sh
opkg install luci-app-pushplus_*.ipk
```

新版（apk，25.12+，自建包无签名需加 --allow-untrusted）：

```sh
apk add --allow-untrusted luci-app-pushplus-*.apk
```

安装后在 LuCI「服务 → PushPlus 推送」填入 Token，开启插件并保存应用。

## GitHub Actions 编译

- 矩阵：分支 `23.05.4`（ipk）/ `25.12.0`（apk）× 架构 `x86_64`、`aarch64_cortex-a53`、`aarch64_generic`。
- 本插件为纯 Shell + Lua、无二进制产物，`LUCI_PKGARCH:=all`，产出的安装包架构无关，可在上述任意架构安装；
  架构矩阵保留是为后续加入编译型组件时复用。
- 25.12 SDK 产物为 `.tar.zst`，旧版为 `.tar.xz`，工作流已分别处理解压。

### APK RSA 签名（自建源）

本地生成密钥对：

```sh
openssl genrsa -out privkey.rsa 2048
openssl rsa -in privkey.rsa -pubout -out pushplus-repo.pub
```

在仓库 Settings → Secrets 中添加：

- `APK_PRIVKEY`：`privkey.rsa` 全文
- `APK_PUBKEY`：`pushplus-repo.pub` 全文

签名步骤仅在 `APK_PRIVKEY` 存在时执行，并生成带签名的 `APKINDEX.tar.gz`。

路由器端添加自建源并导入公钥：

```sh
echo "src pushplus https://<你的仓库地址>/release" >> /etc/apk/repositories
wget -O /etc/apk/keys/pushplus-repo.pub https://<你的仓库地址>/release/pushplus-repo.pub
apk update
apk add luci-app-pushplus
```

## 适配说明

- 25.12 起 LuCI 主推 ucode + JS 视图；Legacy Lua CBI 仍通过 `luci-compat` → `luci-lua-runtime` 兼容层运行，
  因此本插件同一套 Lua 页面在 23.05 与 25.12 均可工作，`LUCI_DEPENDS` 已声明 `+luci-compat`。
- 登录日志关键字依赖 syslog；不同固件日志格式略有差异，如未触发推送，可在 `pushplus.sh` 的 `watch_login` 中调整匹配规则。
- 在线时长基于本机 `/tmp/pushplus/firstseen.cache` 首次上线时间计算；设备下线后清除缓存，重新上线重新计时。

## 可选优化方向

- 接入 dnsmasq `dhcp-script` 钩子，上下线通知由 30 秒轮询改为事件触发，延迟更低。
- 在线设备页面增加手动刷新按钮 / 定时自动刷新。
- 推送消息模板与设备图标按厂商 OUI 识别。
