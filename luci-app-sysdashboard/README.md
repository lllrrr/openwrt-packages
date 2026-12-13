# 系统仪表盘（luci-app-sysdashboard）

简体中文 | [English](README.en.md)

一个轻量的 OpenWrt / LuCI 系统状态仪表盘：实时显示运行时间、连接状态、IPv4 / IPv6 / DNS、CPU、内存、温度、连接数、磁盘占用、网络端口、Docker 容器和上下行流量曲线，并提供已安装 LuCI 插件的快捷入口。前端使用 LuCI JavaScript 编写，后端是一个 ucode 采样服务，只读取内核已经暴露的 `/proc`、`/sys` 和 ubus 数据；不安装额外依赖，也不修改系统配置（快捷方式列表单独保存在 `/etc/sysdashboard/sysdashboard-shortcuts.json`）。

插件入口显示为「首页」（`admin/sysdashboard`）。

![仪表盘截图](screenshot.png)

## 安装

### 从 Releases 安装

1. 打开 [Releases](https://github.com/Arthur97172/luci-app-sysdashboard/releases) 页面，下载对应安装包。
2. 把安装包上传到设备（例如 `/tmp`），然后安装：

   **OpenWrt 24.10 及更早（opkg）**

   ```sh
   opkg install /tmp/luci-app-sysdashboard_*.ipk

   # 可选，安装简体中文语言包：
   opkg install /tmp/luci-i18n-sysdashboard-zh-cn_*.ipk
   ```

   **OpenWrt 25.12+（apk）**

   ```sh
   apk add --allow-untrusted /tmp/luci-app-sysdashboard-*.apk

   # 可选，安装简体中文语言包：
   apk add --allow-untrusted /tmp/luci-i18n-sysdashboard-zh-cn-*.apk
   ```

3. 刷新 LuCI，入口出现在「状态 → 系统仪表盘」。

> 未安装语言包时界面显示英文。界面语言跟随 LuCI 的当前语言：LuCI 为简体中文时显示中文，为英文时显示英文。安装包架构为 `all`，ARM / x86 / MIPS 等平台通用。

### 从源码编译

```sh
cd openwrt
./scripts/feeds update -a
./scripts/feeds install -a
git clone https://github.com/Arthur97172/luci-app-sysdashboard.git package/luci-app-sysdashboard
make menuconfig     # LuCI → Applications → luci-app-sysdashboard
make package/luci-app-sysdashboard/compile V=s
```

编译产物位于 `bin/packages/<架构>/base/` 目录下。

### 卸载

```sh
opkg remove luci-app-sysdashboard    # OpenWrt 24.10 及更早
apk del luci-app-sysdashboard        # OpenWrt 25.12+
```

卸载时会停止并禁用采样服务，删除插件可能生成的配置文件与运行时缓存，然后注销所有 LuCI 会话（浏览器会回到登录页）。升级和重装不会删除配置，也不会注销登录。

> 快捷方式列表保存在路由器的 `/etc/sysdashboard/sysdashboard-shortcuts.json`，卸载时不会自动删除；如需彻底清理，可在卸载后手动删除该文件。

> 设备选择与快捷方式区域的折叠状态只保存在当前浏览器的 `localStorage` 中；快捷方式列表保存在路由器的 `/etc/sysdashboard/sysdashboard-shortcuts.json`。卸载后如需清除浏览器数据，请在卸载前清除本站点数据，或直接忽略——它不会影响系统。

## 功能

### 状态总览

- 系统运行时间，以及当前监控设备的连接状态与已用流量。
- 底部控制区提供「重启路由器」与「关闭路由器」按钮，操作前会二次确认；系统仪表盘版本信息显示在仪表盘面板底部，电脑端右对齐。
- 设备选择器：自动选择 WAN，也可以手动指定任意网络设备；选择会保存在浏览器中。
- IPv4、IPv6 地址与 DNS 服务器；点击地址即可复制。宽屏下同一协议有多个地址时，第一条直接显示，其余折叠为「+N」，点击后从弹层中选择要复制的地址。
- 公网 IPv4：显示互联网出口的公网 IPv4 地址；无法获取时显示 N/A。点击地址可复制。
- CPU 使用率（含 user / system / steal 细分）、内存占用（含 used / buffers / cache 细分）、温度、连接数。
- 磁盘占用：根文件系统与额外挂载点分别显示容量环。
- 所有指标都带有平均值、峰值和最近 5 分钟的走势图。

### 网络流量

- 时间范围可选 1 分钟、5 分钟、10 分钟、30 分钟或 1 小时，选择会保存在浏览器中。
- 实时上下行速率曲线，悬停显示具体数值与时间。
- 自动识别峰值并在图上标注；上下行峰值出现在同一时刻时，两个数值会上下错开显示，不会互相遮挡。
- 纵轴刻度会根据当前流量自动选择 B/s、KB/s、MB/s、GB/s 或 TB/s，并取整到易读的刻度。

### 物理接口与无线网络

- 列出所有以太网物理端口，显示链路状态、速率和所属防火墙区域。
- 无线网络：显示各 WiFi 的 SSID、频段、信道、协议、加密方式与在线客户端数量；无线电关闭时显示为已禁用。
- 检测到 Docker 时显示容器名称与运行状态；未安装 Docker 时自动隐藏。

### 插件快捷方式

- 在仪表盘中添加最多 16 个已安装 LuCI 插件的快捷入口，点击即可跳转。
- 「添加快捷方式」会列出已安装插件并支持搜索；已添加的快捷方式可以替换或删除。
- 快捷方式区域可折叠；当快捷方式超出可用宽度时，会显示左右滚动按钮。
- 锁按钮可锁定快捷方式，锁定后不能添加、替换或删除；锁定状态与快捷方式一起保存。
- 快捷方式和锁定状态保存在路由器的 `/etc/sysdashboard/sysdashboard-shortcuts.json`，所有浏览器与 LuCI 会话共享；折叠状态则保存在当前浏览器中。

### 自动刷新

- 页面每 2 秒刷新一次，采样服务每秒读取一次内核计数器，因此曲线不会因为浏览器切到后台而中断。
- 离开页面后采样服务继续运行，再次打开时立即有历史数据。

## 界面

- 自动跟随 LuCI 亮色 / 暗色主题，不需要手动切换。
- 适配 `luci-theme-bootstrap`（OpenWrt 24.10 / 25.12 默认主题）与 `luci-theme-argon` 3.x。
- 手机优先布局：窄屏下状态头部折叠、对话框变为底部抽屉、按钮与表单改为单列并适配安全区域（刘海屏）。
- 语言跟随 LuCI 设置：英文环境显示英文，简体中文环境显示简体中文。

## 主题与兼容性

- 颜色取自主题暴露的 CSS 变量（Bootstrap 的 `--background-color-*`、`--text-color-*`、`--primary-color-*`，Argon 的 `--surface-*`、`--text-*`、`--primary`），没有变量时使用内置的亮色 / 暗色调色板。
- 暗色模式通过 `data-darkmode`、`data-argon-mode` 等主题标记判断；没有标记时，按页面背景亮度和 `prefers-color-scheme` 自动判断。
- 主题切换（包括跟随系统深色模式）会在页面打开期间自动生效，不需要刷新。
- 图标为内联 SVG，不依赖字体或图标库，因此在任何主题下都保持清晰。

## 安全说明

- 插件基本只读：除「重启路由器」「关闭路由器」（均需二次确认）和快捷方式编辑外，其余后端接口只读取 `/proc`、`/sys`、`/etc/resolv.conf` 和 ubus 数据。快捷方式的新增、替换、删除与锁定会通过 rpcd 写入 `/etc/sysdashboard/sysdashboard-shortcuts.json`，ACL 只授权该文件；除此之外不写入系统配置、不加载内核模块、不执行用户提供的命令。
- 快捷方式请求只包含插件显示名称与页面路径，不包含其他设备或用户数据。
- Docker 查询脚本不接受任何参数，只通过本地 socket 读取容器列表。
- 所有页面输出都经过 LuCI 的 DOM 构建或文本节点写入，不会把设备名、容器名当作 HTML 执行。
- 浏览器会向 `ipv4.icanhazip.com`（失败时回退到 `api.ipify.org`）查询公网 IPv4，用于显示互联网出口地址；这是插件唯一的对外请求，不发送任何设备或用户数据。
- 采样服务以受限用户运行，ubus 对象仅暴露 `history` 方法。

## 工作原理

- 前端是 `htdocs/luci-static/resources/view/sysdashboard/index.js` 下的 LuCI JavaScript 视图；`sysdashboard/theme.js` 统一主题检测，`sysdashboard/storage.js` 负责磁盘发现，`sysdashboard/sysdashboard.css` 提供主题变量驱动的样式。
- 后端是 `root/usr/libexec/sysdashboard-traffic`（ucode），由 `root/etc/init.d/sysdashboard-traffic` 通过 procd 启动，向 ubus 发布 `sysdashboard` 对象，提供 `history` 方法。
- 采样服务每秒读取 `/proc/net/dev`、`/proc/stat`、`/proc/meminfo`、conntrack 计数以及 thermal / hwmon 温度，每 2 秒生成一份 vitals，保留最近 5 分钟的指标历史；流量曲线保留最近 2 小时，长区间由服务端合并为最多 600 个数据点（保留每个区间内的峰值）。
- 端口、地址和防火墙区域来自 LuCI 的 `luci-rpc`、`network.interface` 和 `firewall` 接口；磁盘来自 `/proc/self/mountinfo` 与 `luci.getMountPoints`。
- Docker 容器由 `root/usr/libexec/sysdashboard-docker` 只读查询；温度也可由 `root/usr/libexec/sysdashboard-temperature` 读取。
- 快捷方式及锁定状态保存在 `/etc/sysdashboard/sysdashboard-shortcuts.json`，由 rpcd 的 `file` 接口读写；可选插件来自当前 LuCI 菜单中已注册的页面。

## 文件结构

```
luci-app-sysdashboard/
├── Makefile
├── generate-version.sh                 # 写入前端显示的版本号
├── htdocs/luci-static/resources/
│   ├── sysdashboard/
│   │   ├── sysdashboard.css               # 主题变量驱动的样式
│   │   ├── storage.js                  # 磁盘发现
│   │   ├── temperature.js              # 温度读取（可选模块）
│   │   └── theme.js                    # 亮色 / 暗色主题检测
│   └── view/sysdashboard/index.js         # 仪表盘视图
├── root/
│   ├── etc/init.d/sysdashboard-traffic    # procd 采样服务
│   ├── etc/uci-defaults/90-sysdashboard-setup  # 创建快捷方式目录
│   ├── usr/libexec/sysdashboard-docker    # Docker 只读查询
│   ├── usr/libexec/sysdashboard-temperature       # 温度只读查询
│   ├── usr/libexec/sysdashboard-traffic   # ucode 采样与 ubus 发布
│   ├── usr/share/luci/menu.d/luci-app-sysdashboard.json
│   └── usr/share/rpcd/acl.d/luci-app-sysdashboard.json  # 采样只读与快捷方式文件读写权限
├── po/
│   ├── templates/sysdashboard.pot         # 翻译模板
│   └── zh_Hans/sysdashboard.po            # 简体中文翻译
├── .github/workflows/build.yml
├── README.md / README.en.md
└── LICENSE
```

## 依赖

- 运行时：`luci-base`、`rpcd-mod-luci`、`rpcd-mod-file`、`ucode`、`ucode-mod-fs`、`ucode-mod-ubus`、`ucode-mod-uloop`。
- 系统自带：BusyBox、`/proc` 与 `/sys` 文件系统。
- 可选：Docker（未安装时容器区域自动隐藏）。

## 编译

GitHub Actions 会在每次推送到 `main` 时分别使用 OpenWrt 24.10.8 SDK（生成 `.ipk`）和 25.12.6 SDK（生成 `.apk`），并同时生成 `luci-i18n-sysdashboard-zh-cn`，最后创建同名 Release。工作流见 `.github/workflows/build.yml`。

## 许可证

[GPL-3.0-only](LICENSE)
