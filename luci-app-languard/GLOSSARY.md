# Zora

Core domain language for Zora, a decoupled OpenWrt router console separating the standalone zero-build visual shell (`luci-theme-zora`) from modular, capability-adaptive backend services (`zora-core`).

## Language

**Theme Shell（主题壳）**:
The standalone LuCI `ucode` + CSS + Vanilla JS visual frame, navigation, and styling layer of the router console, installable and replaceable independently of any backend **Capability**.
_Avoid_: 插件界面, 单体前台

**Topbar & Command Palette（顶栏与命令面板）**:
The unified glass top bar providing instant route navigation, appearance mode switching (`auto` / `light` / `dark`), the full LuCI system-menu launcher, and the `K` keyboard-driven command palette across Zora tabs and OpenWrt routes.
_Avoid_: 浮动导航坞, 固定侧边栏, 双重顶栏

**Bento Grid（便当格工作台）**:
The 12-column responsive Dashboard canvas composed of 14 modular **Widgets** (13 visible by default across 6 balanced rows) whose order, span (`4/6/8/12`), height (`1/2/3`), and visibility can be customized in edit mode.
_Avoid_: 写死页面, 静态表格布局

**Capability（可选能力）**:
An optional router function or underlying service (`proxy`, `qosmate`, `wg`, `dnsmasq`, `geodb`, etc.) discovered live at runtime; its active state governs both whether its metrics are collected and which **Widgets** are eligible to appear.
_Avoid_: 硬编码功能, 必装插件

**Widget（仪表盘组件）**:
A self-contained, resizable visual card in the **Bento Grid** backed by one or more active **Capabilities** and individually toggleable by the operator.
_Avoid_: 写死卡片, 静态区块

**Dashboard Layout（仪表盘布局）**:
The router-persisted spatial arrangement (order, width, height, and visibility) of **Widgets** synchronized via `zora.core` (`prefsset` / `prefsget`) across all operator devices.
_Avoid_: 本地排版, 浏览器缓存布局

**Appearance Profile（外观配置）**:
The live visual parameters of the **Theme Shell** (Soft-Frost Light, Obsidian Glass Dark, or OS-following Auto mode, plus polling cadence) applied immediately via CSS tokens without reloading.
_Avoid_: 静态皮肤

**Adaptive Collector（自适应采集器）**:
A backend telemetry pipeline (`zora-watch` + `modules_snapshot` + `proxy.lua`) whose active data sources automatically expand or contract based on running **Capabilities**—for example, running 2-Way Direct accounting when no proxy engine is active and upgrading to 4-Way when Honk/OpenClash/sing-box is running.
_Avoid_: 硬编码轮询, 静态数据源

**4-Way Traffic（四维流量）**:
Traffic accounting segmented simultaneously by path (`direct` vs. `proxy`) and direction (`down` vs. `up`), reconciling `/proc/net/nf_conntrack` direct flows with proxy engine APIs (`honk` / `openclash` / `singbox`) without double-counting.
_Avoid_: 单维流量, 仅算直连

**Presence Transition（设备跳变轨迹）**:
A transition-only online/offline event recorded by `presence.lua` during 15-second ARP/NUD + traffic sampling, rendered in the **Bento Grid** timeline (`逐秒 / 1m / 5m / 15m / 1h`) without polling-jitter noise or flash wear.
_Avoid_: 轮询日志刷屏

**Escape Hatch（安全逃生舱）**:
The preserved stock `luci-theme-bootstrap` shell guaranteed to remain installed and switchable via UI or UCI (`luci.main.mediaurlbase`), ensuring an operator can always recover from a broken visual change without command-line access.
_Avoid_: 单一入口, 强绑定默认主题
