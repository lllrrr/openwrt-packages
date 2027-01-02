<div align="center">

<img src="docs/screenshots/promo.png" alt="Flux — 面向 OpenWrt 的精密遥测主题" width="100%">

# luci-theme-flux

**面向 OpenWrt LuCI 的精密遥测主题**

[简体中文](README_zh.md) · [English](README.md)

<p align="center">
  <a href="https://github.com/waynesg/luci-theme-flux/actions/workflows/build.yml"><img src="https://img.shields.io/github/actions/workflow/status/waynesg/luci-theme-flux/build.yml?branch=main&label=build&logo=github&cacheSeconds=60" alt="Build"></a>
  <a href="https://github.com/waynesg/luci-theme-flux/releases/latest"><img src="https://img.shields.io/github/v/release/waynesg/luci-theme-flux?label=release&color=blue&cacheSeconds=60" alt="Release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/waynesg/luci-theme-flux?color=brightgreen&cacheSeconds=60" alt="License"></a>
  <a href="https://github.com/waynesg/luci-theme-flux/releases"><img src="https://img.shields.io/github/downloads/waynesg/luci-theme-flux/total?color=brightgreen&cacheSeconds=60" alt="Downloads"></a>
  <a href="https://github.com/waynesg/luci-theme-flux/stargazers"><img src="https://img.shields.io/github/stars/waynesg/luci-theme-flux?style=social&cacheSeconds=60" alt="Stars"></a>
</p>

</div>

---

**版本：** `1.3.2` · **协议：** [MIT](LICENSE) · **兼容性：** 已验证 OpenWrt / ImmortalWrt **24.10** 与 OpenWrt **25.12**；兼容 **23.05** / **snapshot**。

## ✨ 核心特性

- **全屏遥测仪表盘**：保留原生「状态 › 概览」，将 WAN/LAN、无线、客户端、连接数、CPU/内存/温度、NAT 类型与 2–12+ 口自适应物理网口拓扑汇于一屏实时呈现。
- **三种独立卡片布局**：聚合（固定 KPI + 遥测带 + 20–90°C 温度趋势）、紧凑、详细三种视图各具节奏，随卡片显隐自然均衡排布。
- **分区字体与双模式**：浅色/深色主题搭配可自定义双色强调；全局易读系统字体、仪表盘与顶栏品牌专属艺术字体、密集 IP 与表格区等宽数字对齐。
- **智能客户端列表**：桌面端 7 列信息一目了然（移动端卡片化），支持一键复制 MAC、Docker（`02:42:`）与主流品牌图标识别、详情抽屉及精简状态胶囊。
- **数据图表与隐私控制**：7 天流量柱状图悬停即可查看每日收发明细；顶栏一键模糊公网 IP 与 MAC，悬停即看、点击显形。
- **持久化设置与在线更新**：偏好经 `/cgi-bin/flux-settings` 写入 `/etc/config/flux`，内置手风琴侧边栏、后台标签页休眠及 `.ipk`/`.apk` 在线检查更新。
- **双模板与中英双语**：同时提供 `ucode`（24.10+）与 Lua（23.05）模板，内置完整中英文语言包。

## 📸 界面预览

![Flux](docs/screenshots/promo.png)

### 仪表盘 — 深色（聚合模式）
![深色仪表盘](docs/screenshots/dashboard-dark.png)

### 仪表盘 — 浅色
![浅色仪表盘](docs/screenshots/dashboard-light.png)

### 物理网口与客户端
![物理网口与客户端](docs/screenshots/ports-clients-dark.png)

### 物理网口与客户端 — 浅色
![浅色物理网口与客户端](docs/screenshots/ports-clients-light.png)

### 客户端列表 — 浅色
![浅色客户端列表](docs/screenshots/clients-light.png)

### 主题设置
![主题设置](docs/screenshots/theme-settings.png)

### 终端详情
![终端详情](docs/screenshots/client-details.png)

### 手机端
| 浅色 | 深色 |
|---|---|
| ![手机浅色](docs/screenshots/mobile-light.png) | ![手机深色](docs/screenshots/mobile-dark.png) |

### 手机端物理网口 — 浅色
![手机端浅色物理网口](docs/screenshots/mobile-ports-light.png)

## 🛠️ 编译与目录结构

仓库根目录即自包含的 OpenWrt 软件包（自带预打包资源与编译好的 `.lmo` 语言包），编译固件**无需 Node.js**：

```sh
git clone https://github.com/waynesg/luci-theme-flux.git package/luci-theme-flux
make menuconfig        # LuCI  > Themes  > luci-theme-flux
make package/luci-theme-flux/compile V=s
```

| 路径 | 用途 |
| :--- | :--- |
| `src/js/`、`src/css/` | 前端源码，开发时由 `node build.js` 打包。 |
| `theme/` | 实际安装树（模板、CGI 桥接、UCI 配置、`uci-defaults`）。 |
| `po/`、`tools/po2lmo.js` | 翻译源文件与零依赖 PO→LMO 编译器。 |
| `docs/screenshots/` | 宣传图与界面展示截图。 |

## 📦 安装方法

先将安装包上传到路由器 `/tmp/`。中英文语言包已内置；卸载后自动将 `mediaurlbase` 恢复为 `/luci-static/bootstrap`。

**OpenWrt 25.12+（`apk`）**

```sh
apk add --allow-untrusted /tmp/luci-theme-flux-1.3.2-r1.apk
```

**OpenWrt / ImmortalWrt 23.05 / 24.10（`opkg`）**

```sh
opkg install /tmp/luci-theme-flux_1.3.2-r1_all.ipk
```

## ⚙️ 配置说明

设置保存在 `/etc/config/flux`，在软件包升级与 `sysupgrade` 后均会保留。

## 📄 开源协议

[MIT](LICENSE)
