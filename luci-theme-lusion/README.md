# Lusion — 毛玻璃风格 LuCI 主题

> 融合 [MaoFan（猫点饭）](https://github.com/huladabang/luci-theme-maofan) 的柔和卡片 / 移动端体验 与 [Carbon](https://github.com/mrjoechen/luci-theme-carbon) 的极简悬浮侧栏 / 深浅色体系，为 OpenWrt / ImmortalWrt（23.05+ ucode LuCI）打造的现代主题。

- 当前版本：**v0.3.7**（按功能里程碑更新版本号，日常小改动不再单独递增版本）
- 作者：[@cheneylaw](https://github.com/cheneylaw)
- 协议：[Apache-2.0](LICENSE)

---

## ✨ 特性一览

| 模块 | 说明 |
| --- | --- |
| **首页仪表盘** | Hero 横幅（固件副标题显示 Linux 内核版本）+ 4 张 KPI（实时下载 / 上传，速率按量级自动适配 `Kbps / Mbps / Gbps` / 连接数 / 在线终端在线 / 总台数（如 20 / 21 台）；四卡统一标题 + 数值 + 右侧淡色语义水印，等高且数值底部对齐）+ 网络路径 + 实时流量面积图 + 路由器状态（CPU/NPU、内存、存储、温度）+ 客户端列表 + 上网信息（含拨号时长）+ **PON 光模块** + 物理接口（重绘的 PON / 网口 / USB 线性图标） |
| **首页自定义布局** | Hero 与顶部 KPI 固定，其余模块支持拖动排序，并可按「整行 / 宽 / 窄」（12 / 8 / 4 栏）切换宽度；顺序与宽度保存在路由器 `/etc/config/lusion`（`home_order` / `home_widths`），跨设备同步；PC 顶栏提供「自定义布局」按钮，移动端首页顶栏以「布局」按钮替换「菜单」按钮，点击后在下方展开编辑提示栏，支持重置默认与完成保存 |
| **卡片折叠** | 流量、资源、客户端、上网信息、PON、物理接口卡片右上角有 `− / +` 圆形按钮，点击收起 / 展开（状态记忆在浏览器 localStorage）；顶部速率卡与 KPI 固定展开 |
| **PON 光模块自适应** | 仅当设备是带 PON 口的光猫时显示 PON 卡片（状态胶囊 `O5·已注册`、接入模式、收光/发光功率、光衰、温度、电压、信号条）；内置兼容 ZTE `zte-ponctl` 与 Airoha `ponctl` / xpon sysfs（含烽火 AN7581 刷 QWRT / PonWrt）；普通设备完全不渲染、不占位 |
| **WiFi 模块自适应** | 固件存在 WiFi 时首页自动新增 WiFi 卡片（2.4G / 5G 频段、SSID、信道与频宽、在线终端数），点击频段行直达对应无线设置；PON 卡片同时改为 8 栏两行三列布局；无 WiFi 设备保持原 PON 全宽单行布局 |
| **PC 侧栏** | 悬浮毛玻璃圆角侧栏（248px），平铺列出固件菜单树里的全部分组，默认全部展开，点击分组标题折叠 / 展开二级菜单（状态持久化）；顶层叶子菜单（无可见子项）隐藏折叠箭头并直接跳转到对应页面；带面包屑顶栏与胶囊语言切换 |
| **移动端** | 顶部「菜单」胶囊按钮 → 滑出毛玻璃分组面板（可展开二级菜单）；首页顶栏的「菜单」按钮替换为「布局」入口，点击后在下方展开布局编辑提示栏；底部 dock 栏**按固件实际菜单元数据动态生成**（主页 + 固件分组，固件没有「服务」「VPN」分组时自动不显示）；无可见子项的顶层菜单在侧栏 / 菜单面板 / dock 中点击直接跳转，不再出现空折叠或空弹层；首页 Hero 顶部显示「设备运行时间」 |
| **在线更新** | 侧栏 / 移动端顶栏显示主题版本号，后台自动检查 GitHub 最新 Release；有新版本时显示 `↑` 提示，点击弹出液态玻璃更新弹窗（移动端底部抽屉），展示版本对比、更新内容（超过 5 行可滚动）、实时进度与后台更新状态，支持校验 SHA256 后自动安装；若路由器已配置 `github.main.token`，检查更新与下载资产会自动复用该 Token 访问 GitHub API |
| **主题色调** | 顶栏调色盘按钮切换 10 套主题色调：星蓝（默认 `#5b7cfa → #8b5cf6`）/ 碧海 / 松绿（`#2eaf7d → #17876b`）/ 琥珀 / 绯樱 / 石墨 / 紫藤 / 珊瑚 / 青柠 / 焦糖；主色、按钮渐变、模块图标、路径节点、背景光晕以及首页 CPU / 内存 / 存储占用条同步换色，`localStorage` 持久化；面板底部提供「登录背景」入口，已登录状态下可直接上传、预览、更换或恢复默认登录页壁纸，无需再次输入管理员密码；`auto / light / dark` 三态切换；数据语义色：橙=下载、青=上传、绿=正常 |
| **登录页** | 全屏渐变壁纸 + 居中毛玻璃卡片，支持切换壁纸、密码显隐、深浅切换；右下角「上传背景」按钮支持选择或拖入本地图片设为登录背景（管理员密码校验、16:9 预览、上传后立即生效并跨设备同步，可恢复默认）；已登录后台也可从顶栏「主题色调」面板的「登录背景」入口免密上传 |
| **原生控件适配** | 基于 LuCI 官方结构（bootstrap 兼容层），常规设置页、表单、表格、弹窗均为 Lusion 风格 |

---

## 📸 界面预览

| PC 深色 | PC 浅色 |
| --- | --- |
| ![dark](docs/images/dashboard-dark.jpg) | ![light](docs/images/dashboard-light.jpg) |

| 移动端（分组 dock） | 登录页 |
| --- | --- |
| ![mobile](docs/images/mobile.jpg) | ![login](docs/images/login.jpg) |

| 二级设置页 |
| --- |
| ![settings](docs/images/settings.jpg) |

> 图片为基于当前主题真实样式与示例数据渲染的界面预览（非真机实拍）；WAN/LAN 地址、DNS、IPv6、客户端名称等均为示例数据，流量与资源数值仅用于展示。

---

## 🚀 安装

### 方式一：一行脚本安装（推荐）

在路由器 SSH 中执行：

```sh
wget -qO- https://raw.githubusercontent.com/cheneylaw/luci-theme-lusion/main/install.sh | sh
```

如果固件没有 `wget` 或需要强制走 HTTPS，可先下载再执行：

```sh
curl -fsSL https://raw.githubusercontent.com/cheneylaw/luci-theme-lusion/main/install.sh -o /tmp/install.sh
sh /tmp/install.sh
```

脚本会：解析最新 Release → 下载 `luci-theme-lusion_<ver>-1_all.ipk` → 用 `opkg` 安装（如果固件用 `apk` 或无 `opkg`，自动改为解包 `lusion-files-v<ver>.tar.gz` 到 `/`）→ 注册主题并切为默认 → 清理 LuCI 缓存（不再重启 `rpcd`，更新后不会强制退出登录）。

常用参数：

| 参数 | 作用 |
| --- | --- |
| `--version v0.1.0` | 安装指定版本（默认 latest） |
| `--files` | 跳过 `opkg`，直接以文件方式覆盖安装（适用于 apk 固件的 ImmortalWrt 24.10+/25.x，或想重装相同版本时） |
| `--no-enable` | 只安装 / 升级，不切换当前主题（之后可在 系统 → 系统 → 语言和界面 中选择 Lusion） |
| `--uninstall` | 卸载 Lusion 并把主题切回 bootstrap / argon |

示例：

```sh
# 指定版本
wget -qO- https://raw.githubusercontent.com/cheneylaw/luci-theme-lusion/main/install.sh | sh -s -- --version v0.1.0

# 文件方式覆盖安装 / 重装
wget -qO- https://raw.githubusercontent.com/cheneylaw/luci-theme-lusion/main/install.sh | sh -s -- --files

# 卸载
wget -qO- https://raw.githubusercontent.com/cheneylaw/luci-theme-lusion/main/install.sh | sh -s -- --uninstall
```

安装完成后：**强制刷新浏览器（Ctrl+F5）**，进入 `系统 → Lusion 主页` 或直接访问 `/cgi-bin/luci/admin/lusion/overview`；如仍显示旧样式，再重新登录一次 LuCI。

### 方式二：手动安装（opkg / apk）

在 [Releases](https://github.com/cheneylaw/luci-theme-lusion/releases) 页面下载对应安装包传到路由器 `/tmp`：

```sh
# opkg 固件（OpenWrt 24.10 及更早）
opkg install /tmp/luci-theme-lusion_0.3.7-1_all.ipk

# apk 固件（OpenWrt 25.12+ / ZWRT 25.12 等，未签名本地包需 --allow-untrusted）
apk add --allow-untrusted /tmp/luci-theme-lusion-0.3.7-r1.apk

# 或直接解压文件包
tar -xzf lusion-files-v0.3.7.tar.gz -C /
/etc/uci-defaults/85_luci-theme-lusion
rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache
```

### 方式三：集成到自建固件源码

```sh
cd package/luci-themes   # 或 feeds/luci/themes 对应目录
git clone https://github.com/cheneylaw/luci-theme-lusion.git
```

然后 `make menuconfig` → `LuCI → Themes → luci-theme-lusion` 选中即可（`Makefile` 已按 OpenWrt 包规范编写，含 `postinst/postrm/conffiles`）。

---

## ⚙️ 配置

配置文件：`/etc/config/lusion`

```uci
config main 'main'
	option brand_title ''            # 侧栏 / 登录页品牌名，留空则显示 设备主机名
	option theme_default 'auto'      # 默认主题模式: auto | light | dark
	option wallpaper_url ''          # 登录页壁纸地址（留空则自动使用内置渐变或本地目录）
	option pon 'auto'                # PON 卡片: auto（自动探测）| 1（强制显示）| 0（关闭）
```

修改后执行 `uci commit lusion` 并刷新页面。

- **自定义登录页壁纸**：登录页右下角点击「上传背景」，选择或拖入 JPG / PNG / WebP 图片（最大 10 MB，建议 1920 × 1080），输入管理员密码验证后即可上传并立即生效；登录后台后，也可从顶栏「主题色调」面板底部的「登录背景」入口免密上传或更换壁纸（已登录状态无需再次输入管理员密码）。图片保存在路由器 `/www/luci-static/lusion/background/`，所有设备登录页同步生效，升级时该目录会被保留（`/lib/upgrade/keep.d/luci-theme-lusion`）；弹窗内「恢复默认」会清除自定义背景并回到内置渐变。也可手动将图片命名为 `bg.jpg`（或 `bg.jpeg / bg.png / bg.webp`，最多可放 `bg-1.jpg` … `bg-6.jpg` 多张随机轮换）放到该目录，或设置 `wallpaper_url` 指向外链图片。
- **自定义品牌名**：`uci set lusion.main.brand_title='MyRouter' && uci commit lusion`。

---

## 🔌 PON 光模块数据来源

首页的 PON 卡片由 `/usr/libexec/lusion-pon` 输出 JSON 驱动，按以下优先级取数：

1. **`/etc/lusion/pon-hook.sh`**（可执行）：固件专用采集脚本，直接输出一行 JSON —— 推荐给华为 / 猫棒等有自家 PON 查询工具（如 `pon_cli`、`onu` 等）的固件；
2. `/tmp/lusion/pon.json`：由守护进程 / 定时任务刷新的易失数据；
3. `/etc/lusion/pon.json`：手动写入的静态数据；
4. **内置探针**：ZTE `zte-ponctl`（中兴 ZX279133 等）、Airoha xPON（PonWrt / QWRT / 烽火 AN7581 等：优先 `ponctl --device ponN status --json`，同时兼容纯文本输出和旧版 SFF-8472 原始字段；无 `ponctl` 时回退 `/sys/class/xpon/xponN` 的 `mode` / `registration` / `telemetry/summary`）以及 Realtek RTL9617C（“螃蟹”方案：读取 `/sys/bus/platform/devices/*.pon` 下的 `serdes` / `mac` / `led_state` / `transceiver` / `optical` / `bosa` 属性，输出模式、O 状态、收发光功率、温度、电压、激光状态与模块型号）；
5. **自动探测**：检测 `/sys/class/net/pon*|gpon*|epon*|xpon*`、`/sys/class/pon*`、`/sys/class/xpon*` 或 `/sys/bus/platform/devices/*.pon`，仅判断「是否存在 PON 设备」（此时卡片只显示已探测到 PON 模块，数值显示 `—`）；
6. `uci get lusion.main.pon`：`auto` / `1`（强制显示）/ `0`（关闭）。

JSON 字段（除 `present` 外均可选）：

```json
{"present":true,"state":"O5","mode":"XGS-PON","rx":-18.6,"tx":2.4,"temp":46,"voltage":3.3,"vendor":"ZTE","model":"F7607P"}
```

- `rx` / `tx` 单位 dBm，光衰由前端计算为 `tx − rx`；
- `temp` 单位 °C，`voltage` 单位 V；
- 普通路由器（无 PON 口且未配置 hook/JSON）时脚本返回 `{"present":false,...}`，首页**不会渲染 PON 卡片**。

`/etc/lusion/pon-hook.sh` 示例（以某固件 `pon_cli` 输出 `Rx:-18.6 dBm Tx:2.4 dBm Temp:46` 为例）：

```sh
#!/bin/sh
# 读取 PON 光模块状态并以 Lusion JSON 输出
OUT=$(pon_cli optstat 2>/dev/null)
[ -z "$OUT" ] && { echo '{"present":false}'; exit 0; }
RX=$(echo "$OUT" | sed -n 's/.*Rx:\([-0-9.]*\).*/\1/p')
TX=$(echo "$OUT" | sed -n 's/.*Tx:\([-0-9.]*\).*/\1/p')
TMP=$(echo "$OUT" | sed -n 's/.*Temp:\([-0-9.]*\).*/\1/p')
STATE=$(pon_cli state 2>/dev/null || echo O5)
printf '{"present":true,"state":"%s","mode":"XGS-PON","rx":%s,"tx":%s,"temp":%s,"source":"hook"}\n' \
	"$STATE" "${RX:-0}" "${TX:-0}" "${TMP:-0}"
```

```sh
chmod +x /etc/lusion/pon-hook.sh
```

仓库内置了适用于搭载 **zte-ponctl** 的中兴方案光猫（如 SG350H / F7607P / G7615AV5，ZX279133 平台）、搭载 **Airoha xPON** 的烽火 / 诺基亚 / 公版方案光猫（如烽火 HG5382A / HG5585F、AN7581 平台刷 QWRT / PonWrt），以及 **Realtek RTL9617C**（“螃蟹”方案）的支持。未配置 `/etc/lusion/pon-hook.sh` 或 `pon.json` 时，主题会自动调用对应探针读取光模块状态与 DDM 参数（只提取状态/模式/收光/发光/温度/电压/型号，**不会输出 SN、LOID 等敏感字段**）。也可以手动启用示例 hook 覆盖自动探测（`/etc/lusion/pon-hook.sh` 的优先级仍高于内置探针）：

```sh
cp /usr/share/lusion/pon-hook-zte.example.sh /etc/lusion/pon-hook.sh
chmod +x /etc/lusion/pon-hook.sh
```

它会把 `zte-ponctl` 输出解析为 `state / mode / rx / tx / temp / voltage / model`，实测 SG350H 可显示：`O5 · XGS-PON · 收光 -18.9 dBm · 发光 4.4 dBm · 光衰 23.4 dB · 温度 30 °C · 电压 3.36 V`；G7615AV5 实测可显示 `O5 · XGS-PON · 收光 -14.1 dBm · 发光 1.6 dBm · 光衰 15.6 dB · 温度 42 °C · 电压 3.3 V`。

---

## 🎨 主题定制（颜色变量）

`htdocs/luci-static/lusion/lusion.css` 顶部定义了设计 token（`--bg`、`--panel`、`--accent`、`--accent-2`、`--down`、`--up`、`--ok` 等），分别提供深色（默认）与 `[data-theme="light"]` 浅色取值，改一处即可换肤。

---

## 🗂 仓库结构

```
luci-theme-lusion/
├── Makefile                                   # OpenWrt 包定义（SDK 编译用）
├── install.sh                                 # 一键安装 / 升级 / 卸载脚本
├── scripts/build-ipk.py                       # 无 SDK 环境构建 .ipk / files.tar.gz
├── htdocs/luci-static/
│   ├── lusion/                                # 静态资源（base.css、lusion.css、lusion.js、logo.svg）
│   └── resources/
│       ├── menu-lusion.js                     # 侧栏 / 移动菜单 / dock / 面包屑 / 语言切换
│       └── view/lusion/overview.js            # 首页仪表盘 LuCI 视图
├── ucode/template/themes/lusion/
│   ├── header.ut / footer.ut                  # 页面骨架
│   └── sysauth.ut                             # 登录页
├── root/
│   ├── etc/config/lusion                      # UCI 配置
│   ├── etc/uci-defaults/85_luci-theme-lusion  # 首次安装：注册并启用主题
│   ├── usr/libexec/lusion-pon                 # PON 探测脚本（自动选择 ZTE / Airoha / RTL9617C）
│   ├── usr/libexec/lusion-pon-zte             # 中兴 zte-ponctl PON 探针
│   ├── usr/libexec/lusion-pon-airoha          # Airoha xPON PON 探针
│   ├── usr/libexec/lusion-pon-rtl9617c        # Realtek RTL9617C PON 探针
│   ├── usr/libexec/lusion-wifi                # WiFi 状态探测脚本
│   ├── usr/libexec/lusion-update              # 主题在线更新脚本（检查 / 下载 / 校验 / 安装）
│   ├── usr/libexec/lusion-update-json         # GitHub Release JSON 解析（ucode）
│   ├── usr/share/luci/menu.d/luci-theme-lusion.json      # 隐藏入口 admin/lusion/overview
│   ├── usr/share/rpcd/acl.d/luci-theme-lusion.json       # 首页所需 ubus / file 权限
│   ├── usr/share/lusion/version               # 当前版本号
│   └── lib/upgrade/keep.d/luci-theme-lusion   # 升级保留配置与壁纸
└── docs/images/                               # 真机界面截图（已脱敏）
```

---

## 🛠 从源码构建

```sh
APK_BIN=/path/to/apk ./scripts/build-ipk.py   # 生成 dist/*.ipk、dist/*.apk、dist/lusion-files-v<ver>.tar.gz、SHA256SUMS（需要 python3；apk 需 apk-tools 3.x 的 host 版 apk，PATH 已有 apk 时可省略 APK_BIN）
```

发布新版本流程：

1. 修改 `root/usr/share/lusion/version` 与 `Makefile` 中的 `PKG_VERSION`（按里程碑设定版本号，例如 `0.1.7`）；
2. 打 tag 并推送，GitHub Actions（如有）或本地 `./scripts/build-ipk.py` 生成产物后上传到 Release（需上传带版本号的 `.ipk` / `.apk` / `lusion-files-*.tar.gz`，以及对应的 `*_latest_*` 文件名和 `SHA256SUMS`）。

---

## 📝 当前版本说明（v0.3.7）

- 首页刷新设置：刷新按钮调整为 34×34 并与日/夜模式按钮等高，点击弹出刷新设置菜单，支持自动刷新开关、3 / 5 / 10 秒与智能间隔、性能模式（CPU 持续高于 75% 自动降到 10 秒），默认保持 3 秒；暂停刷新后页面数据保持不变；
- 客户端列表增强：新增名称 / IP / MAC 搜索、仅看在线 / 全部筛选与实时速率排序；PC 端为 4 列表格（设备 / IP 地址 / 连接方式 / 实时速率），累计下载 / 累计上传仅保留在客户端详情页；≤900px 使用移动端紧凑卡片，手机桌面模式与 PC 保持 4 列表格；
- 首页 KPI 与状态预警：在线终端改为「在线台数 / 总台数」显示并支持点击直达客户端卡片、固定「仅看在线」；CPU / 内存 / 温度 / PON 光功率支持阈值高亮、文字预警与暗色适配；
- 在线更新增强：点击版本号打开在线更新对话框，支持失败 5 分钟退避、倒计时、已跳过次数、查看日志和立即重试，失败缓存跨刷新保留；
- 性能与稳定性：新增 `luci.lusion-overview` 聚合快照 RPC，降低客户端探测、本机代理流量扫描与 Wi-Fi 站点信息查询开销，同时保持客户端列表可见时每 3 秒刷新；修复窄屏工具栏排序控件与文字重叠、客户端列表与主题断点不一致等问题，累计流量保留在客户端详情页；
- 沿用此前能力：KPI 卡片视觉与语义水印、客户端列表单行双速率及自适应单位防抖、内核 flowtable IPv4 / IPv6 流量统计、PR #15 防崩溃改动、10 套主题色调、物理接口新图标、登录背景上传、自定义首页布局、PON / WiFi 卡片自适应与移动端 dock 导航等。

---

## 📄 许可与致谢

- 本项目基于 [Apache License 2.0](LICENSE) 发布；
- `htdocs/luci-static/lusion/base.css` 取自 OpenWrt LuCI 官方 `luci-theme-bootstrap`（Apache-2.0），仅用于原生控件结构兼容；
- 设计灵感来自 [luci-theme-maofan](https://github.com/huladabang/luci-theme-maofan) 与 [luci-theme-carbon](https://github.com/mrjoechen/luci-theme-carbon)。
