# AmneziaWG 管理插件（luci-app-amneziawg）

简体中文 | [English](README.en.md)

一个面向 OpenWrt / LuCI 的 AmneziaWG 管理插件：把服务端设备管理与客户端配置、隧道管理合并到同一个界面中。既可以在路由器上运行 AmneziaWG 服务端，为手机 / 笔记本生成配置和二维码，也可以保存纯 AmneziaWG 配置文件，并为网络接口应用配置、查看握手与流量状态。前端使用 LuCI JavaScript 编写，后端由 Shell 脚本（`awg-manage`）与 LuCI 的 UCI / network 接口组成，不依赖 Python，也不依赖外部服务。

插件入口位于 **服务 → AmneziaWG**（`admin/services/amneziawg`），包含「基本信息」「服务端管理」「客户端管理」「安装部署」「运行日志」五个页面。

> 插件安装包只依赖 OpenWrt 官方 LuCI 基础组件（`luci-base`、`luci-lib-uqr`），不再依赖 `amneziawg-tools`、`luci-proto-amneziawg` 或 `kmod-amneziawg`，因此可以直接通过 opkg / apk 安装。
>
> 运行所需的 `awg`、`amneziawg_watchdog`、netifd 协议脚本 `amneziawg.sh` 以及用户态核心 `amneziawg-go` 由插件内置的更新脚本从 [Arthur97172/amneziawg-tools-build](https://github.com/Arthur97172/amneziawg-tools-build) 与 [Arthur97172/amneziawg-go-build](https://github.com/Arthur97172/amneziawg-go-build) 的 Release 按设备架构安装和更新。首次安装插件后，进入「安装部署」分别点击「更新工具」「更新核心」即可完成部署，无需安装内核模块。

![AmneziaWG 管理插件界面截图](screenshot.png)

## 安装

### 从 Releases 安装

1. 打开 [Releases](https://github.com/Arthur97172/luci-app-amneziawg/releases) 页面，下载对应安装包。
2. 把安装包上传到设备（例如 `/tmp`），然后安装：

   **OpenWrt 24.10 及更早（opkg）**

   ```sh
   opkg install /tmp/luci-app-amneziawg_*.ipk

   # 可选，安装简体中文语言包：
   opkg install /tmp/luci-i18n-amneziawg-zh-cn_*.ipk
   ```

   **OpenWrt 25.12+（apk）**

   ```sh
   apk add --allow-untrusted /tmp/luci-app-amneziawg-*.apk

   # 可选，安装简体中文语言包：
   apk add --allow-untrusted /tmp/luci-i18n-amneziawg-zh-cn-*.apk
   ```

3. 刷新 LuCI，入口出现在「服务 → AmneziaWG」。
4. 首次使用请打开「安装部署」，分别点击「更新工具」和「更新核心」，从本项目的 GitHub Release 安装与设备架构匹配的 `awg`、`amneziawg_watchdog`、`amneziawg.sh` 和 `amneziawg-go`；也可以在该页面手动上传本地核心。

> 未安装语言包时界面显示英文。界面语言跟随 LuCI 的当前语言：LuCI 为简体中文时显示中文，为英文时显示英文。安装包架构为 `all`，ARM / x86 / MIPS 等平台通用。

### 从源码编译

```sh
cd openwrt
./scripts/feeds update -a
./scripts/feeds install -a
git clone https://github.com/Arthur97172/luci-app-amneziawg.git package/luci-app-amneziawg
make menuconfig     # LuCI → Applications → luci-app-amneziawg
make package/luci-app-amneziawg/compile V=s
```

编译产物位于 `bin/packages/<架构>/base/` 目录下。

### 卸载

```sh
opkg remove luci-app-amneziawg    # OpenWrt 24.10 及更早
apk del luci-app-amneziawg        # OpenWrt 25.12+
```

卸载时会停止服务并删除 `/etc/config/amneziawg`，同时注销所有 LuCI 会话（浏览器会回到登录页）。升级和重装不会删除该配置。`/etc/amneziawg/` 下已保存的纯配置文件与服务端密钥不会被删除，如需清理请手动删除。

## 功能

### 基本信息

- 顶部状态栏：显示 AmneziaWG 运行状态与运行时长，缺失核心时给出安装提示和跳转按钮。
- 服务控制：类似 Tailscale 的电源按钮与重启按钮，启动 / 停止 / 重启后都会再次核对实际服务状态，失败时给出提示；运行 / 未运行状态显示在按钮下方。
- 四卡信息区：同一行显示服务控制、AmneziaWG 版本（工具版本、核心版本 amneziawg-go、LuCI 插件版本，点击进入「安装部署」）、AmneziaWG CPU 与 AmneziaWG 内存（环形图，CPU 为 amneziawg-go 进程实时占用，内存为进程常驻内存 RSS）。
- AmneziaWG 流量：当前下载 / 上传速率与本次运行累计流量直接显示在「下载」「上传」标签后，以及最近 90 秒速率的双折线图，支持鼠标或触摸悬停查看任意时间点。
- 服务端详情：接口地址、DNS、LAN 网段、服务端设备（近 3 分钟内有握手的设备数 / 设备总数）、传输端点、MTU、客户端配置与客户端隧道（近 3 分钟内有握手的隧道数 / 隧道总数）；点击指标名称可隐藏 / 显示内容（显示为 `********`）；手机窄屏自动折叠。
- 页面每 3 秒自动刷新状态，每 10 秒刷新隧道与配置数量。

### 安装部署

- 工具版本：安装或更新 `amneziawg-tools`（`awg` 命令）。「更新工具」「强制更新」从 [amneziawg-tools-build](https://github.com/Arthur97172/amneziawg-tools-build) 的 Release 下载对应架构的静态二进制，校验 `SHA256SUMS`、架构和版本后原子替换 `/usr/bin/awg`、`/usr/bin/amneziawg_watchdog` 与 `/lib/netifd/proto/amneziawg.sh`，并保留上一版本备份；也可以「上传工具」安装本地 `awg` ELF 二进制或 `.tar.gz` 压缩包，可选填 SHA-256 校验。
- 核心版本：安装或更新 `amneziawg-go`。从 [amneziawg-go-build](https://github.com/Arthur97172/amneziawg-go-build) 的 Release 下载对应架构的压缩包，校验 `SHA256SUMS` 后替换 `/usr/bin/amneziawg-go` 并保留上一版本备份；如果服务原本正在运行，安装完成后会自动重启服务并等待接口恢复。也支持上传本地 `amneziawg-go` 二进制或 `.tar.gz` 压缩包。
- LuCI 更新：显示已安装版本、最新版本与项目地址，支持「检查更新」「安装更新」从 GitHub Release 下载并安装当前包管理器对应的插件与中文语言包；已安装版本高于最新发布时不会自动降级。
- 更新任务在后台运行且同一时间只允许一个任务，更新日志可倒序查看。

### 服务端管理

- 基本设置：配置服务端隧道地址、监听端口、MTU、传输端点（支持公网域名、IPv4 或 IPv6 地址，IPv6 会自动加方括号写入客户端配置）、DNS、LAN 网段与混淆参数（Jc、Jmin、Jmax、S1、S2、H1–H4，均带说明），可查看只读服务端公钥并一键随机生成新密钥；修改密钥前会要求确认，生成后所有客户端需重新导入配置。
- 服务端设备列表：名称、自动分配的 IP 地址、路由模式（全局 / 分流）、最近握手时间、接收与发送流量。
- 添加设备：填写名称并选择用途，自动分配下一个可用 IP，自动生成密钥与预共享密钥。
- 默认示例设备：全新安装首次进入页面且工具已安装时，自动创建 `sample`（全量路由、独立随机密钥），自动适配 LAN DNS / 网段、可探测的公网 IPv4 / IPv6 Endpoint 与 WAN UDP 端口的防火墙放行规则；可直接扫描其二维码使用（WAN 为内网或 CGNAT 时需先填写公网域名 / IPv4 / IPv6 地址并在上级路由做端口转发）。
- 「配置 / 二维码」对话框：查看并复制完整客户端配置，显示可直接用 AmneziaVPN「从二维码导入」扫描的二维码，可在全局与分流模式之间切换。
- 支持启用 / 停用、删除设备（带确认对话框）和手工刷新。

### 客户端管理

- 页面先显示「配置列表」，再显示「隧道列表」，配置列表显示端点、地址以及当前正在使用该配置的隧道；可以把任意配置一键应用到已有隧道，并选择是否路由 Allowed IPs。
- 管理协议为 `amneziawg` 的网络接口，显示运行状态、当前配置、端点、最近握手、接收 / 发送流量。
- 添加隧道：指定接口名称、配置、防火墙区域，以及是否路由 Allowed IPs。
- 支持启动 / 停止隧道、删除隧道（同时移除其节点与防火墙区域成员关系）和刷新状态。
- 应用配置时会把纯配置写入 UCI `network` 接口与 `amneziawg_<接口>` 节点，并重载网络。
- 把纯 AmneziaWG `.conf` 配置文件保存在 `/etc/amneziawg/configs`，文件权限为 `600`。
- 支持粘贴文本、从本地 `.conf` / `.txt` 文件载入；保存前校验 `[Interface] PrivateKey`、`[Peer]` 段和 `PublicKey`。
- 编辑已使用的配置时可同时重新应用到对应隧道；删除配置不会影响正在运行的隧道。

### 运行日志

- 类似 Tailscale 的日志中心布局，提供「运行日志」「更新日志」「服务状态」三个分段视图。
- 运行日志读取系统日志中与 AmneziaWG 相关的条目；更新日志汇总 `amneziawg-tools`、`amneziawg-go` 与 LuCI 插件的更新输出；服务状态展示 `awg-manage status`、`awg show` 与接口地址。
- 支持手动刷新、清除插件更新日志、一键导出诊断文件。

## 使用方法

### 服务端（设备）

1. 首次使用先在「安装部署」中点击「更新工具」「更新核心」，安装 `amneziawg-tools` 与 `amneziawg-go` 后，在「基本信息」中启动服务。
2. 打开「服务端管理」→「基本设置」，按需填写隧道地址、监听端口、MTU、传输端点（支持公网域名、IPv4 或 IPv6 地址）、DNS、LAN 网段和混淆参数并保存设置；如重新生成服务端密钥，所有客户端需要重新导入配置。
3. 全新安装会自动生成 `sample` 设备，可直接跳到下一步；如需更多设备，在设备列表中填写设备名称并选择「全局」或「分流」，点击「添加并生成配置」。
4. 在设备行（例如 `sample`）点击「配置 / 二维码」，让手机安装 AmneziaVPN 后扫描二维码导入；也可以复制配置文本手动导入。
5. 需要限制某些设备时使用「停用」，不再使用时使用「删除」。

### 客户端（配置与隧道）

1. 打开「客户端管理」，在「配置列表」区域点击「添加配置」，粘贴纯 AmneziaWG 配置或从文件载入，保存。
2. 在同一页的隧道区域点击「添加隧道」，填写接口名称（例如 `awg2`），选择配置与防火墙区域，按需勾选「Route Allowed IPs」。
3. 在隧道列表中点击「应用」可以切换配置；点击「启动 / 停止」控制接口状态。
4. 也可以直接在配置列表的「应用到隧道」列把某份配置应用到已有隧道。

## 界面

- 自动跟随 LuCI 亮色 / 暗色主题，不需要手动切换。
- 适配 `luci-theme-bootstrap`（OpenWrt 24.10 / 25.12 默认主题）、`luci-theme-material` 与 `luci-theme-argon` 3.x。
- 手机优先布局：窄屏下状态头部折叠、表格转为卡片、对话框变为底部抽屉、按钮与表单改为单列并适配安全区域（刘海屏）；桌面端对话框采用紧凑宽度，内容超出视口时可内部滚动。
- 语言跟随 LuCI 设置：英文环境显示英文，简体中文环境显示简体中文。

## 主题与兼容性

- 颜色取自主题暴露的 CSS 变量（Bootstrap 的 `--background-color-*`、`--text-color-*`，Argon 的 `--surface-*`、`--text-*`），没有变量时使用内置的亮色 / 暗色调色板。
- 暗色模式通过 `data-darkmode`、`data-argon-mode` 等主题标记判断；主题没有标记时，按页面背景亮度自动判断。
- 主题切换（包括跟随系统深色模式）会在页面打开期间自动生效，不需要刷新。
- 所有页面共用 `compact.css`，在 Bootstrap、Material 与 Argon 3.x 的亮色 / 暗色模式下保持一致的布局；其他继承这些变量的主题也能正常显示。

## 安全说明

- 本插件授予的管理员可以修改服务端配置、生成设备密钥并重写网络接口，权限等同于 root。请只在受信任的局域网内使用 LuCI，不要把管理页面暴露到公网。
- 所有操作都要求 LuCI 会话与 CSRF token；ACL 只开放本插件需要的命令路径、`/etc/amneziawg/configs/` 文件访问以及核心更新临时目录的写入权限。
- 核心更新只接受 amneziawg-tools-build 仓库的 Release 资产并校验 `SHA256SUMS`；上传的核心会校验 ELF 架构、版本以及可执行性，安装失败时自动恢复旧版 `awg`。
- 配置文件写入权限为 `600`，目录权限为 `700`；页面输出全部经过转义。
- 服务端私钥保存在 `/etc/amneziawg/srv.key`（权限 `600`），不会通过页面直接显示。

## 工作原理

- 前端是 `root/www/luci-static/resources/view/amneziawg/` 下的 LuCI JavaScript 视图：`theme.js` 统一主题检测，`compact.css` 提供主题变量驱动的响应式样式，`base.js` 提供共享的进程调用、格式化、对话框、翻译映射和配置解析工具。
- 服务端后端是 `root/usr/sbin/awg-manage`（Shell），负责读写 `/etc/config/amneziawg`、生成 `awg0.setconf`、管理设备、生成配置与二维码；`awg-run` 与 `/etc/init.d/amneziawg` 负责用户态守护。
- 核心更新由 `root/usr/share/amneziawg/tools-update.sh`（Shell，`flock` 互斥、状态与日志文件）与 `root/usr/share/rpcd/ucode/luci.amneziawg_tools`（rpcd/ucode RPC，处理上传会话与状态查询）配合完成，前端通过 `cgi-upload` 上传本地核心文件。
- 客户端隧道通过 LuCI 的 `uci`、`network.interface` 与 `/usr/bin/awg show all` 读取状态并写入接口配置。
- 服务端防火墙规则通过 `root/usr/share/nftables.d/` 下的 `awg.nft` 片段提供；纯配置保存在 `/etc/amneziawg/configs/`。
- 只依赖 BusyBox 工具（`awk`、`sed`、`base64` 等）、前端二维码库 `luci-lib-uqr` 以及插件安装的 `awg`，不需要 Python；旧版 `awg-manage qr` 命令行子命令仍可选使用 `qrencode`。

## 文件结构

```
luci-app-amneziawg/
├── Makefile
├── root/
│   ├── etc/config/amneziawg                      # 默认服务端 UCI 配置
│   ├── etc/init.d/amneziawg                      # 服务端启停脚本
│   ├── etc/uci-defaults/90-amneziawg             # 创建目录、注册 ucitrack
│   ├── lib/upgrade/keep.d/luci-app-amneziawg     # 升级保留配置
│   ├── usr/sbin/awg-manage                       # 服务端管理后端
│   ├── usr/sbin/awg-run                          # 用户态守护进程
│   ├── usr/share/amneziawg/tools-update.sh       # amneziawg-tools 工具更新/上传安装脚本
│   ├── usr/share/amneziawg/go-update.sh          # amneziawg-go 核心更新/上传安装脚本
│   ├── usr/libexec/amneziawg-luci-update         # LuCI 插件自更新脚本
│   ├── usr/libexec/amneziawg-luci-update-status  # LuCI 插件自更新状态查询
│   ├── usr/share/luci/menu.d/luci-app-amneziawg.json
│   ├── usr/share/rpcd/acl.d/luci-app-amneziawg.json
│   ├── usr/share/rpcd/ucode/luci.amneziawg_tools # 工具/核心/LuCI 更新 rpcd/ucode 后端
│   ├── usr/share/nftables.d/chain-*/.../awg.nft  # 服务端防火墙规则片段
│   └── www/luci-static/resources/view/amneziawg/
│       ├── overview.js                           # 概览：顶栏、服务控制、版本、CPU/内存、流量、详情
│       ├── install.js                            # 安装部署：工具版本、核心版本、LuCI 更新
│       ├── devices.js                            # 服务端管理：基本设置、设备添加/启停/删除、配置与二维码
│       ├── tunnel-config.js                      # 客户端管理：隧道管理与纯配置编辑/应用
│       ├── logs.js                               # 运行日志：运行日志、更新日志、服务状态
│       ├── base.js                               # 共享工具与配置解析
│       ├── theme.js                              # 主题检测
│       └── compact.css                           # 主题变量驱动的响应式样式
├── po/
│   ├── templates/amneziawg.pot                   # 翻译模板
│   └── zh_Hans/amneziawg.po                      # 简体中文翻译
├── scripts/stamp-release.sh
├── .github/workflows/build.yml
├── README.md / README.en.md
├── screenshot.png                                # 界面截图
└── LICENSE
```

## 依赖

- 运行时：`luci-base`、`luci-lib-uqr`。
- 运行核心由插件从 GitHub Release 安装：`amneziawg-tools-build` 提供 `/usr/bin/awg`、`/usr/bin/amneziawg_watchdog` 与 `/lib/netifd/proto/amneziawg.sh`；`amneziawg-go-build` 提供用户态核心 `/usr/bin/amneziawg-go`。不需要 `kmod-amneziawg`、`amneziawg-tools` 或 `luci-proto-amneziawg` 系统包。
- 在线更新（工具、核心、LuCI 插件）需要 `flock`、`tar`、`sha256sum`、`jsonfilter`，以及 `uclient-fetch` 或 `curl` 之一。
- 系统自带：BusyBox 的 `awk`、`sed`、`ip`、`base64` 等基础命令。
- 可选：`qrencode` 仅在直接调用旧版 `awg-manage qr` 命令时需要；LuCI 页面二维码由 `luci-lib-uqr` 生成。
- 可选：`luci-theme-bootstrap`、`luci-theme-material`、`luci-theme-argon` 等主题。

## 编译

GitHub Actions 会在每次推送到 `main` 时分别使用 OpenWrt 24.10.8 SDK（生成 `.ipk`）和 25.12.6 SDK（生成 `.apk`），并同时生成 `luci-i18n-amneziawg-zh-cn`，最后创建同名 Release。工作流见 `.github/workflows/build.yml`。

## 版本记录

- **v1.6.6**：将「服务详情」中的「设备数」改名为「服务端设备」，将「已保存配置数」改名为「客户端配置」；「服务端设备」与「客户端隧道」均按「运行中 / 总数 运行中」格式显示近 3 分钟内有握手的数量与总数；「客户端管理」中先显示「配置列表」，再显示「隧道列表」；「AmneziaWG 流量」中上传 / 下载速率与累计流量直接显示在「上传」「下载」标签后。
- **v1.6.5**：将「节点设置」标签栏重命名为「服务端管理」，将「隧道配置」标签栏重命名为「客户端管理」。
- **v1.6.4**：在「基本信息 → 服务详情」中支持点击指标名称隐藏 / 显示内容（显示为 `********`）。
- **v1.6.3**：服务器「传输端点」支持 IPv6 地址（可输入原始 IPv6 或带方括号形式，保存时自动规范化）；客户端配置自动使用 `[IPv6]:端口` 格式，服务详情同步以方括号显示，并支持自动探测公网 IPv6 地址。
- **v1.6.2**：在「基本信息 → 服务详情」中新增设备数、DNS、MTU 与已保存配置数显示，并将设备数等指标放在客户端隧道之前。
- **v1.6.1**：点击「恢复默认」改为弹出确认对话框，确认后自动保存并应用服务器与混淆参数的默认值；修复默认 Endpoint 为空时保存提示错误的问题。
- **v1.6.0**：全新安装自动生成默认 `sample` 设备（独立随机密钥），自动适配 LAN DNS / 网段、可探测的公网 Endpoint 并放行 WAN UDP 端口，扫码即可连接；已有设备不会被插入示例。
- **v1.5.5**：在「服务端管理 → 基本功能 → 基本设置」添加「恢复默认」按钮，可将服务器与混淆参数恢复为默认值。
- **v1.5.4**：修复「客户端管理 → 隧道列表」在窄屏下信息挤压和表头缺失的问题，将「应用」按钮移入「操作」列，并去除「配置」列重复显示的配置名称。
- **v1.5.3**：增大设备配置二维码尺寸并增加 4 模块静区与锐利边缘，修复手机 AmneziaWG / AmneziaVPN 扫描无法识别的问题。
- **v1.5.2**：收窄「安装部署」中上传工具与手动上传核心对话框的宽度。
- **v1.5.1**：优化设备配置、添加隧道、添加 / 编辑配置等对话框宽度，支持手机底部弹层；为混淆参数 9 项添加说明；README 增加界面截图。
- **v1.5.0**：新增「服务端管理 → 基本设置」服务端配置表单，支持随机生成服务端公钥，精简服务详情展示。
- **v1.4.2**：移除对 `amneziawg-tools`、`luci-proto-amneziawg`、`kmod-amneziawg` 系统包的依赖，改由插件自行安装和更新运行核心。
- **v1.4.1**：标签栏左对齐并优化服务控制交互。
- **v1.4.0**：新增 AmneziaWG CPU / 内存环形图与服务详情展示。
- **v1.3.4**：页面宽度与 Tailscale 风格布局对齐。
- **v1.3.3**：修复自更新过程中配置与会话被清理的问题。
- **v1.3.2**：修复二维码、对话框对齐与标签切换闪烁问题。
- **v1.3.1**：重命名页面分区标题。
- **v1.3.0**：新增国内 DNS 选项与密钥生成功能。
- **v1.2.2**：新增结构化配置编辑器。
- **v1.2.1**：统一页面布局并修复标签栏显示问题。
- **v1.2.0**：合并「客户端管理」并新增 Tailscale 风格的「运行日志」页面。
- **v1.1.0**：新增 Tailscale 风格概览页与「安装部署」页面。

## 许可证

[GPL-3.0-only](LICENSE)
