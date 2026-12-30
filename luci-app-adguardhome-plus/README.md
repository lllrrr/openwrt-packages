# AdGuard Home 控制台（luci-app-adguardhome-plus）

简体中文 | [English](README.en.md)

一个面向 OpenWrt / LuCI 的 AdGuard Home 管理插件：在 LuCI 中完成基础设置、核心更新、YAML 配置编辑、日志查看以及核心 / 配置的备份与恢复，并支持插件自身的 LuCI 更新。前端使用 LuCI JavaScript 编写，后端是运行在 LuCI ucode 运行时上的 rpcd 模块，配合 BusyBox 工具完成下载、校验和回滚，不依赖 Python，也不依赖外部服务。

插件入口位于 **服务 → AdGuard Home**（`admin/services/AdGuardHome`），包含「概览」「基本设置」「手动设置」「备份升级」「运行日志」五个页面。

> 本插件不包含 AdGuard Home 核心二进制文件。可以首次在「概览 → 内核操作」中下载官方核心，也可以手动放置或上传核心文件。官方核心项目地址：<https://github.com/AdguardTeam/AdGuardHome>。

![概览页界面](screenshot.png)

## 安装

### 从 Releases 安装

1. 打开 [Releases](https://github.com/Arthur97172/luci-app-adguardhome-plus/releases) 页面，下载对应安装包。
2. 把安装包上传到设备（例如 `/tmp`），然后安装：

   **OpenWrt 24.10 及更早（opkg）**

   ```sh
   opkg install /tmp/luci-app-adguardhome-plus_*.ipk

   # 可选，安装简体中文语言包：
   opkg install /tmp/luci-i18n-adguardhome-plus-zh-cn_*.ipk
   ```

   **OpenWrt 25.12+（apk）**

   ```sh
   apk add --allow-untrusted /tmp/luci-app-adguardhome-plus-*.apk

   # 可选，安装简体中文语言包：
   apk add --allow-untrusted /tmp/luci-i18n-adguardhome-plus-zh-cn-*.apk
   ```

> **从旧包升级**：本插件的旧包名以及 OpenWrt 官方插件都叫 `luci-app-adguardhome`，与本插件冲突。卸载旧包会删除 `/etc/config/AdGuardHome`，请先备份，安装本插件后再恢复：
>
> ```sh
> cp /etc/config/AdGuardHome /tmp/AdGuardHome.backup
> opkg remove luci-app-adguardhome luci-i18n-adguardhome-zh-cn   # 或 apk del ...
> # 安装 luci-app-adguardhome-plus 后：
> cp /tmp/AdGuardHome.backup /etc/config/AdGuardHome
> /etc/init.d/AdGuardHome enable
> ```
>
> AdGuard Home 核心、YAML 配置和备份文件不受影响。

3. 刷新 LuCI，入口出现在「服务 → AdGuard Home」。

> 未安装语言包时界面显示英文。界面语言跟随 LuCI 的当前语言：LuCI 为简体中文时显示中文，为英文时显示英文。安装包架构为 `all`，ARM / x86 / MIPS 等平台通用。

### 从源码编译

```sh
cd openwrt
./scripts/feeds update -a
./scripts/feeds install -a
git clone https://github.com/Arthur97172/luci-app-adguardhome-plus.git package/luci-app-adguardhome-plus
make menuconfig     # LuCI → Applications → luci-app-adguardhome-plus
make package/luci-app-adguardhome-plus/compile V=s
```

编译产物位于 `bin/packages/<架构>/base/` 目录下。

### 卸载

```sh
opkg remove luci-app-adguardhome-plus    # OpenWrt 24.10 及更早
apk del luci-app-adguardhome-plus        # OpenWrt 25.12+
```

卸载时会停止服务并删除 `/etc/config/AdGuardHome`，同时注销所有 LuCI 会话（浏览器会回到登录页）。升级和重装不会删除该配置。已安装的 AdGuard Home 核心、YAML 配置和备份文件不会被删除，如需清理请手动删除。

## 功能

### 概览

- 运行状态：核心版本、服务运行状态、DNS 接管状态和控制面板入口分标题逐行显示，实时刷新。
- 服务控制：使用「启动服务」「停止服务」「重启服务」按钮直接控制服务，按钮状态随服务运行状态变化。
- 内核操作：更新核心、强制更新、手动上传及更新日志集中在此页面。

### 基本设置

- 设置 AdGuard Home 网页管理端口。
- 四种 DNS 接管方式：不接管、通过防火墙转发 53 端口（推荐）、作为 dnsmasq 上游、直接占用 53 端口替代 dnsmasq。
- 可指定不参与转发的网络设备。
- 可自定义核心路径、YAML 配置路径和工作目录。

### 核心更新

- 自动查询 AdGuard Home 官方最新版本，校验设备架构并下载对应 `.tar.gz`。
- 更新前自动备份当前核心和 YAML 配置；安装失败或服务无法启动时自动回滚。
- 「强制更新」可在核心损坏或版本异常时重新安装。
- 「手动上传」支持官方 Linux 二进制或 `.tar.gz` 压缩包（最大 128 MiB），可选填写 SHA-256 校验值。手动下载核心时，请从 [AdGuardHome Releases](https://github.com/AdguardTeam/AdGuardHome/releases) 选择与设备架构对应的文件。OpenWrt 的架构名和 AdGuard Home 发布包的架构名不一致，对应关系如下：

  | OpenWrt 架构 | AdGuard 架构 | 需要下载的核心文件 |
  | --- | --- | --- |
  | `x86_64` | `amd64` | `AdGuardHome_linux_amd64.tar.gz` |
  | `aarch64_generic` | `arm64` | `AdGuardHome_linux_arm64.tar.gz` |
  | `aarch64_cortex-a53` | `arm64` | `AdGuardHome_linux_arm64.tar.gz` |
  | `aarch64_cortex-a72` | `arm64` | `AdGuardHome_linux_arm64.tar.gz` |
  | `arm_cortex-a7_neon-vfpv4` | `armv7` | `AdGuardHome_linux_armv7.tar.gz` |
  | `mipsel_24kc` | `mipsle_softfloat` | `AdGuardHome_linux_mipsle_softfloat.tar.gz` |
  | `mips_24kc` | `mips_softfloat` | `AdGuardHome_linux_mips_softfloat.tar.gz` |

  不同的 OpenWrt 架构可能对应同一个核心文件，例如 `aarch64_generic` 和 `aarch64_cortex-a53` 都使用 arm64 版本，因此它们的文件名相同是正确的。设备架构可以用 `opkg print-architecture`（opkg 系统）或 `apk --print-arch`（apk 系统）查看。
- 下载与上传都会校验架构、文件类型和 SHA-256；更新日志实时显示。

### 手动设置

- 内置 CodeMirror 编辑器，直接编辑 AdGuard Home 的 YAML 配置。
- 保存前使用 `AdGuardHome --check-config` 校验配置；校验失败不会写入。
- 写入后重载服务；重载失败会恢复上一份配置。
- 一键载入模板配置、重新读取磁盘配置。
- 可在页面中修改 AdGuard Home 网页登录密码（bcrypt 哈希）。
- 可切换详细日志（verbose），无需手动编辑配置。

### 备份升级

- 每次核心更新前自动备份核心和 YAML 配置，保留最近 3 份自动备份。
- 手动核心备份与手动 YAML 备份各保留最近 3 份。
- 可以单独恢复核心、单独恢复配置，或同时恢复两者。
- 恢复前校验备份文件和核心版本；服务启动失败时自动回滚到操作前的文件。
- 支持旧版本插件遗留的核心备份。
- 存在备份时在按钮上方显示备份文件的存放路径。
- 「LuCI 更新」区域显示当前安装版本、最新 Release 版本和项目地址，支持检查更新、自动下载并安装 `.apk` / `.ipk`（同步中文语言包），并在安装前校验 SHA-256。

### 运行日志

- 按偏移量增量读取运行日志，页面使用固定内存上限。
- 支持本地时间转换、逆序显示、详细日志开关、清空和下载。
- 日志路径设为 `syslog` 时从系统日志读取；留空则关闭文件日志。

## 使用方法

### 概览 / 内核操作

1. 首次使用先在「基本设置」中设置端口和 DNS 接管方式，保存并应用。
2. 如果尚未安装核心，在「概览 → 内核操作」中点击「更新核心」自动下载官方核心；也可以点击「手动上传」选择本地核心文件。
3. 更新过程中日志会显示在按钮下方，完成后运行状态会自动刷新。
4. 在「概览 → 运行状态」中点击「AdGuardHome Web」可直接打开 AdGuard Home 自己的管理页面。
5. 「服务控制」中的按钮可随时启动、停止或重启服务，无需再保存设置。

### 手动设置

1. 编辑器默认载入当前 YAML 配置；如果配置不存在，会显示模板。
2. 修改后点击「保存并应用」。配置会先校验，再写入并重载服务。
3. 若提示配置在磁盘上已变化，请先点击「重新载入配置」再保存，避免覆盖他人的修改。

### 备份升级

1. 页面顶部显示当前核心和配置文件是否存在，以及是否有任务正在运行。
2. 使用「创建核心备份」「创建配置备份」生成手动备份。
3. 在时间线中按需恢复核心、配置或两者；删除操作不可撤销。
4. 在下方「LuCI 更新」区域点击「检查更新」，发现新版本后点击「安装更新」，安装完成会自动刷新页面。

## 界面

- 自动跟随 LuCI 亮色 / 暗色主题，不需要手动切换。
- 适配 `luci-theme-bootstrap`（OpenWrt 24.10 / 25.12 默认主题）与 `luci-theme-argon` 2.x / 3.x。
- 手机优先布局：窄屏下状态头部折叠、对话框变为底部抽屉、按钮与表单改为单列并适配安全区域（刘海屏）。
- 语言跟随 LuCI 设置：英文环境显示英文，简体中文环境显示简体中文。

## 主题与兼容性

- 颜色取自主题暴露的 CSS 变量（Bootstrap 的 `--background-color-*`、`--text-color-*`，Argon 的 `--surface-*`、`--text-*`），没有变量时使用内置的亮色 / 暗色调色板。
- 暗色模式通过 `data-darkmode`、`data-argon-mode` 等主题标记判断；Argon 2 没有标记时，按页面背景亮度自动判断。
- 主题切换（包括跟随系统深色模式）会在页面打开期间自动生效，不需要刷新。
- 已在 Bootstrap（24.10 / 25.12）与 Argon 2.x / 3.x 的亮色、暗色模式下验证布局；其他继承这些变量的主题也能正常显示。

## 安全说明

- 本插件授予的管理员可以安装和替换 AdGuard Home 核心、修改 YAML 配置并重启服务，权限等同于 root。请只在受信任的局域网内使用 LuCI，不要把管理页面暴露到公网。
- 所有接口都要求 LuCI 会话与 CSRF token；核心上传使用后端创建的随机会话 token，并把文件限制在私有目录中，未先通过认证接口创建会话的请求会被拒绝。
- 核心下载和上传都会校验 SHA-256（可选手动值 + 官方校验文件）、文件大小、ELF 架构和可执行版本；安装前会先备份，失败自动回滚。
- YAML 配置在写入前通过核心自带的 `--check-config` 校验；页面输出全部经过转义。

## 工作原理

- 前端是 `root/www/luci-static/resources/view/adguardhome/` 下的 LuCI JavaScript 视图，`theme.js` 统一主题检测，`compact.css` 提供主题变量驱动的样式。
- 后端是 `root/usr/share/rpcd/ucode/luci.adguardhome`（ucode 模块），向 rpcd 注册 `luci.adguardhome` 对象，提供状态、配置、日志、备份和上传等接口。
- 核心更新和备份由 `root/usr/share/AdGuardHome/update_core.sh` 与 `core_backup.sh` 完成，两者使用同一把 `flock` 串行执行，避免并发写入。
- 服务由 `root/etc/init.d/AdGuardHome` 管理；DNS 接管通过 nftables 规则模板 `adguardhome.nft.tpl` 生成。
- 只依赖 BusyBox 工具（`tar`、`gzip`、`flock`、`sha256sum` 等）和 `uclient-fetch`，不需要 Python。

## 文件结构

```
luci-app-adguardhome-plus/
├── Makefile
├── root/
│   ├── www/luci-static/resources/view/adguardhome/
│   │   ├── overview.js           # 概览：运行状态、服务控制、内核操作
│   │   ├── base.js               # 基本设置
│   │   ├── manual.js             # YAML 编辑
│   │   ├── backup.js             # 备份升级（备份记录与 LuCI 更新）
│   │   ├── log.js                # 运行日志
│   │   ├── status.js             # 共享状态条与版本提示
│   │   ├── theme.js              # 主题检测
│   │   └── compact.css           # 主题变量驱动的样式
│   ├── usr/share/rpcd/ucode/luci.adguardhome     # rpcd / ucode 后端
│   ├── usr/share/AdGuardHome/                    # 更新、备份、nftables 脚本
│   ├── usr/share/luci/menu.d/luci-app-adguardhome-plus.json
│   ├── usr/share/rpcd/acl.d/luci-app-adguardhome-plus.json
│   └── etc/init.d/AdGuardHome                    # procd 服务脚本
├── po/
│   ├── templates/adguardhome.pot     # 翻译模板
│   └── zh_Hans/adguardhome.po        # 简体中文翻译
├── scripts/stamp-release.sh
├── .github/workflows/build.yml
├── README.md / README.en.md
└── LICENSE
```

## 依赖

- 运行时：`luci-base`、`rpcd-mod-ucode`、`ucode-mod-uloop`、`uclient-fetch`、`jsonfilter`、`flock`、`ca-bundle`、`curl`、`tar`，以及一个 TLS 后端（默认 `libustream-mbedtls`）。
- 系统自带：BusyBox 的 `tar`、`gzip`、`sha256sum`、`nft` 等基础命令。
- 可选：AdGuard Home 核心本体（插件不包含）。

## 编译

GitHub Actions 会在每次推送到 `main` 时分别使用 OpenWrt 24.10.8 SDK（生成 `.ipk`）和 25.12.6 SDK（生成 `.apk`），并同时生成 `luci-i18n-adguardhome-plus-zh-cn`，最后创建同名 Release。工作流见 `.github/workflows/build.yml`。

## 许可证

[GPL-3.0-only](LICENSE)
