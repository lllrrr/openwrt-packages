# 系统仪表盘（luci-app-sysdashboard）

简体中文 | [English](README.en.md)

一个轻量的 OpenWrt / LuCI 系统状态仪表盘：实时显示系统信息、系统资源（CPU / 内存）、磁盘信息、温度、网络概览、网络状态、网络流量、物理接口、无线网络与 Docker 容器，提供控制维护（重启、关机、检查更新、安装更新）以及已安装 LuCI 插件的快捷入口。前端使用 LuCI JavaScript 编写，后端是一个 ucode 采样服务，只读取内核已经暴露的 `/proc`、`/sys` 和 ubus 数据；常规监控不安装额外依赖，也不修改系统配置。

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

> 安装完成后，也可以在仪表盘的「控制维护」中检查并安装后续更新（设备需要能够访问 GitHub Releases）。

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

### 系统信息

- 显示主机名称、设备型号、平台信息（例如 `qualcommbe/ipq95xx`）、内核版本和系统运行时间。
- 设备型号与平台信息来自 `system.board`；较长内容会在悬停时显示完整值。

### 系统资源

- CPU 使用率与内存使用率分别用圆形仪表显示百分比和环形进度，圆环颜色会随占用率变化。
- CPU 圆环悬停（或通过辅助技术标签）可查看 user（含 nice）、system（含中断）和 steal 的细分占比。
- 内存圆环显示已用 / 总容量，悬停可查看 used、buffers、cache 与 free 的容量明细。

### 磁盘信息

- 系统磁盘与临时空间（`/tmp`）分别显示容量环、百分比和已用 / 总容量；悬停可查看剩余容量。
- 检测到额外挂载的磁盘时，点击「系统磁盘」或「挂载磁盘」标题即可在系统磁盘与额外挂载盘之间切换；存在多个额外挂载时显示第一个识别到的磁盘。
- 没有额外挂载磁盘时只显示系统磁盘与临时空间。

### 温度

- 分别显示 CPU、主板（Board）与天线（Antenna，Wi-Fi 芯片）三行温度。
- 每行包含温度数值和 20 段条状刻度，刻度颜色会随温度区间变化。
- 未检测到任何温度传感器时自动隐藏温度卡片；某一行缺少对应传感器时显示占位提示，不会伪造数值。

### 网络概览

- 连接数：当前 conntrack 连接数，以及连接上限与使用百分比。
- 在线用户：在线客户端总数，并分别统计 Wi-Fi 与有线客户端数量。
- 今日流量：当前所选网络设备的当日累计上行、下行与总流量（本地时间 00:00–23:59）。

### 网络状态

- 设备选择器：自动选择 WAN，也可以手动指定任意网络设备；选择会保存在浏览器中。同时显示所选设备的连接状态以及累计上行 / 下行流量。
- 依次显示 IPv4、IPv6、网关、DNS 与公网 IPv4。点击每项的标签或图标可以隐藏 / 显示对应地址（隐藏时显示 `********`）；点击地址即可复制。
- 宽屏（≥1500px）下，同一协议有多个地址时第一条直接显示，其余折叠为「+N」按钮，点击后从弹层中选择要复制的地址；其他宽度直接列出全部地址。
- 网关取所选设备相关接口的默认路由下一跳；DNS 优先使用相关接口的 DNS 服务器，没有时回退到 `/etc/resolv.conf` 中的系统解析器。
- 公网 IPv4 显示互联网出口地址，浏览器会查询 `ipv4.icanhazip.com`（失败时回退到 `api.ipify.org`），结果缓存 5 分钟；无法获取时显示「未获取」。

### 网络流量

- 时间范围可选 1 分钟、5 分钟、10 分钟、30 分钟或 1 小时，选择会保存在浏览器中。
- 实时上下行速率曲线，悬停显示具体数值与时间。
- 自动识别峰值并在图上标注；上下行峰值出现在同一时刻时，两个数值会上下错开显示，不会互相遮挡。长区间由采样服务合并为最多 600 个数据点，并保留每个区间内的峰值。
- 纵轴刻度会根据当前流量自动选择 B/s、KB/s、MB/s、GB/s 或 TB/s，并取整到易读的刻度。

### 物理接口与无线网络

- 物理接口：列出所有以太网物理端口，显示链路状态、速率和所属防火墙区域。在线且已知速率的端口可点击速率徽标，查看该端口下已连接的设备（名称、IP、MAC 与连接时长），并可通过返回按钮回到端口列表。
- 无线网络：显示各 WiFi 的 SSID、模式、频段、信道、协议、加密方式与在线客户端数量；无线电关闭时显示为已禁用。点击客户端数量徽标可查看关联客户端的名称、IP、MAC 与连接时长，并可返回无线网络列表；没有无线接口时自动隐藏卡片。

### Docker 容器

- 检测到 Docker 时显示 Docker 卡片，列出容器名称与状态（运行中、已停止、已暂停、重启中、不健康等）；未安装 Docker 时自动隐藏。
- 运行中的容器如果发布了常用 Web 端口（或暴露了常用 Web 端口），状态徽标可点击并会在新标签页打开容器 WebUI。

### 控制维护

- 控制区提供四个图标按钮：重启路由器、关闭路由器、检查更新与安装更新；悬停或辅助技术标签会说明每个按钮的用途。
- 重启路由器与关闭路由器都需要二次确认；执行后的提示对话框会在页面未断开时 15 秒自动关闭。
- 检查更新会访问 GitHub 最新 Release 并显示结果（已是最新、有可用更新或错误信息）。检查完成后，如果 Release 版本不低于当前版本，「安装更新」按钮才会启用；若已安装版本比最新 Release 新，则会显示提示并禁用安装。
- 安装更新会在后台下载与当前包管理器（`apk` / `opkg`）匹配的安装包，并校验 GitHub Release 提供的 SHA-256 摘要后安装；如果已安装简体中文语言包，也会一并更新。安装完成后页面自动刷新，进度与错误会显示在控制区。
- 桌面宽屏（≥1280px）下，「控制维护」以独立卡片显示在顶部指标区最右侧；较窄桌面（1101–1279px）位于面板底部状态条；平板与手机端位于页面顶部，其中手机端折叠为「控制维护」下拉，展开后直接显示四个图标按钮。

### 插件快捷方式

- 在仪表盘中添加最多 16 个已安装 LuCI 插件的快捷入口，点击即可跳转。
- 「添加快捷方式」会列出已安装插件并支持搜索；已添加的快捷方式可以替换或删除。
- 快捷方式区域可折叠；当快捷方式超出可用宽度时，会显示左右滚动按钮。
- 锁按钮可锁定快捷方式，锁定后不能添加、替换或删除；锁定状态与快捷方式一起保存。
- 快捷方式和锁定状态保存在路由器的 `/etc/sysdashboard/sysdashboard-shortcuts.json`，所有浏览器与 LuCI 会话共享；折叠状态则保存在当前浏览器中。

### 自动刷新

- 页面每 2 秒刷新一次，采样服务每秒读取一次内核计数器、每 2 秒生成一份指标样本，因此曲线不会因为浏览器切到后台而中断。
- 离开页面后采样服务继续运行，再次打开时立即有历史数据。

## 界面

- 自动跟随 LuCI 亮色 / 暗色主题，不需要手动切换。
- 适配 `luci-theme-bootstrap`（OpenWrt 24.10 / 25.12 默认主题）与 `luci-theme-argon` 3.x。
- 响应式布局：顶部指标区包含系统信息、系统资源、磁盘信息、温度、网络概览与控制维护（宽屏）。系统资源与磁盘信息会按可用宽度自适应调整，温度与网络概览始终保持等宽；较窄屏幕改为两列或单列排列。
- 手机优先布局：窄屏下控制区折叠为「控制维护」下拉、对话框变为底部抽屉、按钮与表单改为单列并适配安全区域（刘海屏）。
- 语言跟随 LuCI 设置：英文环境显示英文，简体中文环境显示简体中文。

## 主题与兼容性

- 颜色取自主题暴露的 CSS 变量（Bootstrap 的 `--background-color-*`、`--text-color-*`、`--primary-color-*`，Argon 的 `--surface-*`、`--text-*`、`--primary`），没有变量时使用内置的亮色 / 暗色调色板。
- 暗色模式通过 `data-darkmode`、`data-argon-mode` 等主题标记判断；没有标记时，按页面背景亮度和 `prefers-color-scheme` 自动判断。
- 主题切换（包括跟随系统深色模式）会在页面打开期间自动生效，不需要刷新。
- 图标为内联 SVG，不依赖字体或图标库，因此在任何主题下都保持清晰。

## 安全说明

- 常规监控只读：遥测接口只读取 `/proc`、`/sys`、`/etc/resolv.conf` 和 ubus 数据。采样服务还会在 `/tmp` 写入客户端与今日流量的运行时缓存（`/tmp/sysdashboard-traffic-*.json`），不写入系统配置、不加载内核模块、不执行用户提供的命令。
- 会改变系统状态的操作仅有：重启路由器（`system.reboot`）、关闭路由器（`/sbin/poweroff`）、快捷方式编辑，以及在用户主动点击后执行的本插件自更新。重启与关机之前都需要二次确认。
- 快捷方式的新增、替换、删除与锁定会通过 rpcd 写入 `/etc/sysdashboard/sysdashboard-shortcuts.json`，ACL 只授权该文件；快捷方式请求只包含插件显示名称与页面路径，不包含其他设备或用户数据。
- 自更新只访问本仓库的 GitHub API 与 Release 资源：检查更新读取最新 Release 信息，安装更新下载匹配当前包管理器（`apk` / `opkg`）的安装包及已安装的简体中文语言包，并用 Release 元数据中的 SHA-256 摘要校验下载文件后才交给包管理器安装。安装任务在后台运行，通过 `/tmp/sysdashboard-luci-update.lock` 与 `/tmp/sysdashboard-luci-update.result` 协调状态，不会接受客户端传入任意 URL、文件路径或命令。
- Docker 查询脚本不接受任何参数，只通过本地 socket 读取容器列表。
- 所有页面输出都经过 LuCI 的 DOM 构建或文本节点写入，不会把设备名、容器名当作 HTML 执行。
- 浏览器只向 `ipv4.icanhazip.com`（失败时回退到 `api.ipify.org`）查询公网 IPv4，用于显示互联网出口地址，不发送任何设备或用户数据；除此之外浏览器不发起其他对外请求。自更新的对外请求由路由器后端发起，且只指向 GitHub API 与 Release 资源地址。
- 采样服务以受限用户运行，ubus 对象仅暴露 `history` 与 `clients` 方法。

## 工作原理

- 前端是 `htdocs/luci-static/resources/view/sysdashboard/index.js` 下的 LuCI JavaScript 视图；`sysdashboard/theme.js` 统一主题检测，`sysdashboard/storage.js` 负责磁盘发现，`sysdashboard/sysdashboard.css` 提供主题变量驱动的样式。
- 后端是 `root/usr/libexec/sysdashboard-traffic`（ucode），由 `root/etc/init.d/sysdashboard-traffic` 通过 procd 启动，向 ubus 发布 `sysdashboard` 对象，提供 `history` 和 `clients` 方法。
- 采样服务每秒读取 `/proc/net/dev`、`/proc/stat`、`/proc/meminfo`、conntrack 计数以及 thermal / hwmon 温度，每 2 秒生成一份 vitals，保留最近 5 分钟的指标历史；流量曲线保留最近 2 小时，长区间由服务端合并为最多 600 个数据点（保留每个区间内的峰值）。同时统计每个设备的当日流量，以及通过桥接转发表、ARP 表和无线关联列表统计在线客户端，并把这两类状态缓存在 `/tmp`。
- 端口、地址、网关和防火墙区域来自 LuCI 的 `luci-rpc`、`network.interface` 和 `firewall` 接口；系统信息来自 `system.info` 与 `system.board`；磁盘来自 `/proc/self/mountinfo` 与 `luci.getMountPoints`。
- Docker 容器由 `root/usr/libexec/sysdashboard-docker` 只读查询；温度也可由 `root/usr/libexec/sysdashboard-temperature` 读取。
- 插件自更新由 `root/usr/libexec/sysdashboard-luci-update` 负责版本读取、GitHub Release 检查、下载校验与后台安装，`root/usr/libexec/sysdashboard-luci-update-status` 供前端轮询后台任务状态；`root/usr/share/rpcd/ucode/luci.sysdashboard_tools` 通过 rpcd 暴露 `getLuciVersion`、`checkLuciUpdate`、`startLuciUpdate` 和 `getLuciUpdateStatus` 方法。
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
│   ├── usr/libexec/sysdashboard-luci-update        # 自更新检查与安装
│   ├── usr/libexec/sysdashboard-luci-update-status # 自更新后台状态查询
│   ├── usr/libexec/sysdashboard-temperature       # 温度只读查询
│   ├── usr/libexec/sysdashboard-traffic   # ucode 采样与 ubus 发布
│   ├── usr/share/luci/menu.d/luci-app-sysdashboard.json
│   ├── usr/share/rpcd/acl.d/luci-app-sysdashboard.json  # 采样、控制维护、自更新与快捷方式权限
│   ├── usr/share/rpcd/ucode/luci.sysdashboard_tools     # 自更新 rpcd RPC
│   └── www/luci-static/argon/icon/sysdashboard.svg      # Argon 菜单图标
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
- 可选：Docker（未安装时容器卡片自动隐藏）。
- 自更新功能（可选）：系统包管理器（`apk` 或 `opkg`）、`curl`、`jsonfilter`、`sha256sum`，以及访问 GitHub Releases 的网络。

## 编译

GitHub Actions 会在每次推送到 `main` 时分别使用 OpenWrt 24.10.8 SDK（生成 `.ipk`）和 25.12.6 SDK（生成 `.apk`），并同时生成 `luci-i18n-sysdashboard-zh-cn`，最后创建同名 Release。工作流见 `.github/workflows/build.yml`。

## 许可证

[GPL-3.0-only](LICENSE)
