<div align="center">

<img src="luci-theme-zora/htdocs/luci-static/zora/logo.svg" width="68" height="68" alt="Zora Logo" />

<h1>Zora</h1>

<p><strong>解耦式 OpenWrt Liquid Glass 遥测控制台与访问控制引擎</strong>（<code>zora-core</code> + <code>luci-theme-zora</code>）</p>

<p>
  <a href="https://github.com/rheatin/zora/releases/latest"><img src="https://img.shields.io/github/v/release/rheatin/zora?style=flat-square&color=2563EB" alt="Latest Release" /></a>
  <a href="https://github.com/rheatin/zora/actions/workflows/build.yml"><img src="https://img.shields.io/github/actions/workflow/status/rheatin/zora/build.yml?branch=main&style=flat-square&label=CI" alt="CI Build" /></a>
  <img src="https://img.shields.io/badge/OpenWrt-24.10%2B%20%2F%2025.12%2B-0D9488?style=flat-square" alt="OpenWrt 24.10+ / 25.12+" />
  <img src="https://img.shields.io/badge/Architecture-Zero--Build%20%C2%B7%20Lua%205.1%20%2B%20Vanilla%20JS-475569?style=flat-square" alt="Zero-Build Lua 5.1 + Vanilla JS" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-Apache--2.0-059669?style=flat-square" alt="Apache-2.0 License" /></a>
</p>

<p>
  <a href="#preview">界面预览</a> ·
  <a href="#highlights">核心亮点</a> ·
  <a href="#dashboard">仪表盘矩阵</a> ·
  <a href="#dependencies">依赖清单</a> ·
  <a href="#install">安装与热更新</a> ·
  <a href="#architecture">系统架构</a> ·
  <a href="#benchmark">性能基准</a> ·
  <a href="#cli">命令行参考</a>
</p>

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/dashboard-dark.webp" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/dashboard-light.webp" />
  <img src="docs/assets/dashboard-dark.webp" alt="Zora Dashboard Preview" width="100%" />
</picture>

<p><sub>Apple Ambient Mesh 画布 · 三层 Liquid Glass · 4 层多分辨率 RRD 自由缩放遥测 · 截图数据已完全脱敏</sub></p>

</div>

---

Zora 是一套面向 OpenWrt 24.10+ 与 25.12+ 的解耦式路由器控制台与内核守护引擎，通过 **`zora-core`**（19 个纯 Lua 5.1 后端模块 + 独立 `nftables` 防线）与 **`luci-theme-zora`**（零构建 Liquid Glass LuCI 主题壳）协作，在一块高密度 Bento 画布上持续回答三个核心问题：**谁在网内、流量去往何处、谁被允许接入**。

<a id="preview"></a>
## ✨ 界面预览

### Dark / Light 双主题对比

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/dashboard-dark.webp" alt="Zora Dark Liquid Glass" width="100%" />
      <br />
      <sub><strong>暗色 Liquid Glass · 默认</strong>（Apple Ambient Mesh 画布 · 跟随系统 / 暗色 / 浅色三态无闪烁切换）</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/dashboard-light.webp" alt="Zora Light Frost" width="100%" />
      <br />
      <sub><strong>浅色毛玻璃 · 日间高对比</strong>（0.5px 极细边框 · 双向 LuCI 中英实时同步）</sub>
    </td>
  </tr>
</table>

### 交互与核心功能场景

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/telemetry-dark.webp" alt="Telemetry Cards" width="100%" />
      <br />
      <sub><strong>终端上下线 · 历史趋势 · 延迟雷达 · AppID 排行与品牌图标</strong></sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/topology-switcher-dark.webp" alt="Global Topology and Proxy Switcher" width="100%" />
      <br />
      <sub><strong>Apple Maps 交互式全球拓扑 &amp; 代理节点切换 / 按天账本（Honk / Clash）</strong></sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/cmdk-dark.webp" alt="Command Palette" width="100%" />
      <br />
      <sub><strong>0ms 瞬时 <code>⌘K</code> 全局命令面板</strong>（直达任意 LuCI 路由、编排模式与 8 栏设置分区）</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/login-dark.webp" alt="Liquid Glass Login" width="100%" />
      <br />
      <sub><strong>全屏 Bing 每日壁纸 Liquid Glass 登录页</strong>（登录页专属壁纸，支持纯色模式切换）</sub>
    </td>
  </tr>
</table>

### 移动端原生手势适配

<table>
  <tr>
    <td width="300" align="center" valign="middle">
      <img src="docs/assets/mobile-dark.webp" width="280" alt="Zora Mobile View" />
    </td>
    <td valign="middle">
      <ul>
        <li><strong><code>390×844</code> 零横向溢出</strong>：所有卡片、多分辨率波形图与设备表格均按视口密度重排，告别传统 LuCI 移动端缩放与横向滚动条。</li>
        <li><strong>单列 Bento 堆叠</strong>：桌面端 12 栅格卡片在移动端自动折叠为节奏紧凑的单列流，保留核心指标与单指触控操作区。</li>
        <li><strong>悬浮底部 Dock 导航</strong>：拇指自然覆盖区提供总览、编排、系统菜单与 8 栏设置中心的快捷切换。</li>
        <li><strong>下拉手势关闭底部抽屉</strong>：设备详情、应用端点透视、代理节点切换与系统菜单均以原生阻尼底部表单（Bottom Sheet）呈现，支持下拉手势关闭。</li>
      </ul>
    </td>
  </tr>
</table>

<a id="highlights"></a>
## 🌟 核心设计亮点

<table>
  <tr>
    <td width="50%" valign="top">
      <strong>🧊 零构建 Liquid Glass 前端与跨平台排版</strong><br />
      纯 OpenWrt 原生 <code>ucode</code> 模板 + Vanilla JS AMD 模块 + 令牌化 CSS，零构建步骤。登录后采用 <strong>Apple Ambient Mesh 画布</strong>（Bing 每日壁纸专属于登录页）、8 级字号体系 + 3 档控件高度（<code>34 / 28 / 24px</code>）、双边高光折射玻璃边缘（顶部/底部双层镜面反光 + 极细外轮廓）、玻璃态自定义下拉框、滑块分段控件与自动隐藏滚动条；针对 macOS（<code>PingFang SC</code>）与 Windows（<code>Segoe UI Variable + Microsoft YaHei UI</code>，禁用伪粗体与模糊光晕）做专项锐化，支持 <strong>Zora ↔ <code>luci.main.lang</code> 双向中英同步</strong>、<code>60fps rAF</code> 速率插值与就地差异更新（空闲帧耗降低 <code>96.4%</code>），并始终保留 <code>luci-theme-bootstrap</code> 一键回退。
    </td>
    <td width="50%" valign="top">
      <strong>📊 双源 4 向遥测 + 4 层多分辨率 RRD 引擎</strong><br />
      融合 <code>/proc/net/nf_conntrack</code>（直连）与代理 API（<code>honk</code> eBPF TPROXY / <code>openclash</code> / <code>sing-box</code>），精准分离 <code>直连 / 代理 × 上行 / 下行</code>。内置 <strong>4 层自动降采样 RRD</strong>：<code>1s</code>（3 分钟 × 180 点实时环，1.00s 漂移补偿）、<code>1m</code>（7 天分钟滚动，每 900s 原子落盘）、<code>1h</code>（30 天小时桶）与 <code>1d</code>（90 天日桶），支持在实时流量卡片内自由拖拽框选缩放与平移（可细查过去 7 天任意 3 分钟窗口）。高频采样全部驻留 <code>/tmp/zora-*</code>（tmpfs），可在 <code>设置 → 系统 → 数据与存储</code> 按项查看闪存/内存占用并选择性清理。
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <strong>🧩 能力自适应双包架构</strong><br />
      <code>zora-core</code> 与 <code>luci-theme-zora</code> 职责解耦，启动后由 <code>ubus call zora.core capabilities</code> 自动探测宿主机能力：无代理引擎时优雅降级为直连控制台（隐藏仅代理相关卡片）；未安装 <code>qosmate</code> 时自动隐藏队列卡片；未部署 <code>wg-home</code> 或 <code>lucky</code> 时不展示空洞入口。
    </td>
    <td width="50%" valign="top">
      <strong>🛡️ 绝不中断局域网的安全防线</strong><br />
      所有拦截、限速与标色规则均位于三张独立 <code>nftables</code> 表（<code>inet zora_block</code> / <code>inet zora_limit</code> / <code>inet zora_tag</code>），绝不篡改 <code>fw4</code> 主表；外部威胁情报订阅刷新与策略同步均执行内核集合增量对账，<strong>绝不触发 <code>fw4 reload</code> 或重启 <code>dnsmasq</code></strong>。内置受信任反代白名单、持久化域名放行白名单、连接数滞回软限流与跨夜定时双平面应用封禁。
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <strong>🎯 精准被动 AppID、端点透视与 QoS 标注</strong><br />
      坚持基于域名、被动 UDP/53 DNS 学习（<code>zora-dnslearn</code>，支持 24h 重启持久化与双层防碰撞反查）与每 5 分钟轻量级 <code>tcpdump</code> 载荷指纹（仅候选端口、单次截断 96B × 250 包）进行应用归因，彻底杜绝纯端口猜测误判。内置 <strong>101 项应用预设</strong>、离线品牌与设备 SVG 图标库、应用端点侧边透视（<code>appendpoints</code>）、单设备应用时长统计（<code>devapps</code>）与 <code>qosmate</code> 5 级 HFSC/CAKE 队列实时观测。
    </td>
    <td width="50%" valign="top">
      <strong>⚡ SHA-256 校验热更新与全链路事件审计</strong><br />
      <code>zora-update</code> 支持 GitHub Releases API 与 HTTP Redirect 双路径检测，支持安全 Markdown 更新日志渲染；下载发布包后强制校验 <code>sha256sum</code>、检查 Lua 5.1 语法与 LF 换行符并执行原子原地替换，完整保留 <code>/etc/zora/*.json</code> 用户配置。配套 <code>evlog</code> 内存运行事件/操作审计日志，可直接在设置中心按级别、模块与关键字实时筛选。
    </td>
  </tr>
</table>

<a id="dashboard"></a>
## 🧩 14 张 Bento 仪表盘卡片 & 8 栏设置中心

主视图按 12 列 Bento 栅格编排 **14 张卡片**（默认展示 13 张，`qos` 卡片在检测到 `qosmate` 后自动启用）。通过悬浮 **底部 Dock → 编排（Layout）** 或 **`⌘K` 命令面板** 进入编排模式，可拖拽排序、调整宽高、显隐切换并一键恢复默认布局。

| 卡片 ID | 英文 / 中文标题 | 默认栅格 & 可见性 | 能力依赖 | 核心功能 |
|---|---|---|---|---|
| `clients` | `Clients` / **终端** | `8×2` · 默认显示 | 无 | 全局直连/代理分流比例、真实品牌/设备 SVG 图标（支持手动选图标）、4 维实时速率、限速、跨夜定时应用封禁与设备详情抽屉 |
| `orb` | `Gateway` / **网关** | `4×2` · 默认显示 | 无 | 网关硬件规格、CPU/内存/Conntrack 负载、STUN/Fullcone NAT 状态（CN/INTL）、1s 运行时长跳动、核心服务健康矩阵、IPv6、陌生隔离与持久广告放行 |
| `live_chart` | `Real-Time` / **实时** | `6×2` · 默认显示 | 无 | 4 层多分辨率 RRD（<code>实时 3m</code> / <code>1h</code> / <code>24h</code> / <code>7天</code> / <code>30天</code>），支持拖拽框选缩放、<code>Ctrl/⌘+滚轮</code> 锚点缩放、左右平移与一键回实时 |
| `proxy_map` | `Topology` / **拓扑** | `6×2` · 默认显示 | 无 | Apple Maps 交互式全球拓扑（滚轮/框选缩放、拖拽、点击连线、重叠节点散开）、代理组节点切换抽屉、按天代理账本（今日/昨日/7天/本月/总计 + 失效项清理）与 WG 二维码 |
| `device_timeline` | `Activity` / **动态** | `6×2` · 默认显示 | 无 | 15 秒跳变精度记录 24 小时全网终端在线/活跃/离线时光轴，消除僵尸 Conntrack / ARP <code>Flags=0x0</code> 误报，支持 1s / 5m / 1h 缩放 |
| `trend` | `History` / **历史** | `6×2` · 默认显示 | 无 | 今天 / 昨天 / 本周 / 本月 / 自定义区间 4 维堆叠柱状图（30 天小时 + 90 天日桶），点击任意时段下钻终端流量明细 |
| `wan_pulse` | `Latency` / **延迟** | `6×2` · 默认显示 | 无 | 宽带 RTT / DNS / 代理解析曲线、浏览器端 8 站点实时连通矩阵（淘宝/微信/字节/B站 + GitHub/Cloudflare/Google/YouTube）、按需出口分流自检抽屉与 WAN 状态条 |
| `apps` | `Apps` / **应用** | `6×2` · 默认显示 | 无 | 今日 / 7 天应用流量排行与品牌 SVG 图标，点击展开应用端点透视抽屉（实时域名、学习 IP、快捷封禁与可搜索归类/新建应用） |
| `live_flows` | `Flows` / **连接** | `6×2` · 默认显示 | 无 | 合并直连 Conntrack 与代理引擎四元组实时连接列表，支持快照冻结、一键封禁 IP/域名或提取 AppID |
| `autodirect` | `Direct` / **直连** | `6×2` · 默认显示 | `proxy` | Zora 托管的夜间直连巡检开关与执行时段配置、内联试运行日志查看器，支持一键加入直连优先或忽略 |
| `events` | `Security` / **安全** | `4×2` · 默认显示 | 无 | 防护拦截计数与规则偏差一键对账、新设备准入收件箱、24h 攻击源 GeoIP 与拦截审计日志 |
| `dns_radar` | `Domains` / **域名** | `4×2` · 默认显示 | 无 | Dnsmasq 拦截域名命中排行、<code>zora-dnslearn</code> 国内 CDN 映射学习样本与 DNSSEC 验证状态 |
| `groups_curfew` | `Curfew` / **宵禁** | `4×2` · 默认显示 | 无 | 按房间或角色编组终端，支持永久断网、定时断网宵禁倒计时与常用端口管控模板批量下发 |
| `qos` | `QoS` / **队列** | `6×2` · 默认隐藏 | `qosmate` | 检测到 QoSmate 后自动启用，展示彩色 5 级带宽队列、实时 Conntrack DSCP 标记流（<code>tagview</code>）、直连规则与应用封禁摘要 |

<details>
<summary><strong>展开查看：8 栏设置中心与全局快捷交互（⌘K / 抽屉 / 弹出层）</strong></summary>

#### 8 栏设置中心（Settings）

| 分区 ID | 中文 / 英文 | 涵盖配置与操作 |
|---|---|---|
| `appearance` | **外观** · Appearance | 主题模式（自动 / 浅色 / 深色）、登录页 Bing 每日壁纸 / 纯色切换、中英语言（双向同步 `luci.main.lang`）、轮询间隔（1s / 2s / 5s）、Theme Fallback 一键切回 `luci-theme-bootstrap` |
| `guard` | **防护** · Guard | 登录防爆破阈值与封禁 TTL、受信任反代白名单、手工 IP/CIDR 与域名拦截、**持久化域名放行白名单**（不受外部订阅刷新覆盖）、MAC 白名单、定时宵禁与端口规则 |
| `feeds` | **订阅** · Feeds | 外部 IP/CIDR、Dnsmasq 域名、应用特征与 Geosite 规则包订阅增删、刷新间隔调节、手动增量对账（不重载防火墙）与本地规则文件上传 |
| `qos` | **流控** · QoS | 每应用/每终端 DSCP 标色规则、游戏 UDP 低延迟优先（自动纳入低延迟队列）与 `inet zora_tag` 规则即时核验 |
| `wg` | **隧道** · Tunnel | `wg-home`（`sing-box`）WireGuard 监听端口/网段/MTU 调整、Peer 密钥签发、AllowedIPs 编辑、配置导出与离线 SVG 二维码 |
| `notify` | **通知** · Alerts | Bark / Telegram / Webhook 通知中心与渠道级事件分流、细粒度每日日报（多模块勾选、精简/详细、每天/仅异常、按星期与预览试发）、自动直连巡检配置与系统告警阈值 |
| `system` | **系统** · System | SHA-256 在线热更新与 Markdown 更新日志、14 项健康自检与一键修复、即插即用功能模块开关、**数据与存储占用分析及按项选择性清理**（Flash + tmpfs 统计与保留策略）、STUN/NAT 检测、配置导入导出 |
| `logs` | **日志** · Logs | 基于 `evlog.lua` 的轻量级 tmpfs 运行事件与操作审计流，支持按日志级别（INFO / WARN / ERROR / DEBUG）、来源模块与关键字实时搜索、调试开关与自动刷新 |

#### 订阅源（Feeds）支持链接、后缀与文件格式说明

| 规则类型 | 支持链接与大小限制 | 常见后缀 | 语法格式、上限与注意事项 |
|---|---|---|---|
| **IP 列表** (`ip`) | `http://` / `https://`（≤32 MB，禁止私网/本地地址）<br />或本地上传（≤16 MB，上传目录总配额 32 MB） | `.txt` / `.list` / `.cidr` / `.ipset` | 每行 IPv4/IPv6 或 CIDR（空格/逗号/分号分隔，自动跳过 `#` 与 `//` 注释）；单条上限 `20,000`（带防腰斩保护），增量对账进 `inet zora_block` |
| **域名列表** (`domain`) | `http://` / `https://`（≤32 MB）<br />或本地上传（≤16 MB） | `.txt` / `.list` / `.hosts` | 支持**纯域名**（`ad.example.com`）或 **Hosts 格式**（`0.0.0.0 ad.example.com`，自动忽略 IP 与 `#`/`//` 注释）；⚠️ 不支持 Adblock（`\|\|...^`）或 Dnsmasq（`address=/.../`）语法；全局上限 `20,000` 条，写入 `/tmp/hosts/` 后 `SIGHUP` 热加载，域名放行白名单始终优先豁免 |
| **应用特征** (`app`) | `http://` / `https://`（≤32 MB）<br />或本地上传（≤16 MB） | `.txt` / `.list` | 每行一条域名，支持 `domain:` / `full:` 前缀与 `@cn` 属性标签，自动忽略 `#` 注释与 `include:`/`regexp:`；以「订阅名称」作为归类应用名（不限条目数） |
| **Geosite 域名包** (`geosite`) | `http://` / `https://`（≤32 MB，超时 120s）<br />或本地上传（≤16 MB，超过请用远程 URL） | `.dat`（V2Ray Protobuf） | 标准 V2Ray `GeoSiteList` 二进制 `.dat` 包；自动剔除路由/TLD 污染类与无点裸词，且保留全部 101 项内置预设与手工归类规则 |

#### 全局快捷交互

- **⌘K / Ctrl+K 命令面板**：支持拼音/中文/英文模糊检索，零延迟跳转 Zora 全部视图、进入布局编排、8 栏设置与 OpenWrt 所有原版 LuCI 页面。
- **全路由系统菜单弹出层**：按 `状态 / 系统 / 服务 / 网络 / VPN` 分类折叠 OpenWrt 原生路由，无需离开 Zora 视觉壳即可操作任意系统页面。
- **设备详情抽屉（Device Inspector）**：在 `终端` 卡片点击任意设备即可侧滑展开，完成改名、自定义设备图标、分组、速率与 Conntrack 软限流、临时/永久断网、每应用定时封禁以及近 24h 流量与应用使用时长查看。
- **应用端点透视 & 代理节点切换抽屉**：在 `应用` 卡片点击任意应用查看实时域名与已学习 IP 并快捷封禁/归类；在 `拓扑` 卡片直接展开 Honk / Clash 代理组查看延迟、一键切换出站或配置倍率与月度配额。

</details>

<a id="dependencies"></a>
## 📦 安装包与运行时依赖清单

### 双包依赖关系与发布产物说明

Zora 采用完全解耦的双包设计，均为纯脚本/静态资源架构无关包：

- **`luci-theme-zora`**（`PKGARCH=all`）：`Makefile` 声明的 `DEPENDS` 仅为 `+luci-base`——**完全独立于 `zora-core`**，无需安装 Lua、`nftables`、`curl` 或后端引擎即可单独作为纯 Liquid Glass LuCI 主题运行。
- **`zora-core`**（`LUCI_PKGARCH=all`）：`Makefile` 声明的 `LUCI_DEPENDS` 为 `+luci-base +rpcd +nftables +firewall4 +luci-lua-runtime +lua +luci-lib-jsonc +luci-lib-nixio +curl`。

> **关于构建产物与能力自适应的说明**：
> 1. GitHub Actions CI 直接产出 **OpenWrt 25.12+ `.apk`**（`x86_64` 与 `aarch64_cortex-a53`）以及 **全版本 OpenWrt 通用 `.tar.gz` Shell 安装包**（适用于 23.05 / 24.10 / 25.12+ 任意架构）。
> 2. 所有扩展组件（`honk`、`openclash`、`sing-box`、`qosmate`、`lucky`、`tcpdump`、`jq`、`python3-light`、`iputils-arping`）均在运行时按需探测，缺失时自动优雅降级且不报错。

### 必选核心依赖

| 依赖包 | 作用与说明 |
|---|---|
| `luci-base` | LuCI 基础框架，提供 `ucode`、`uhttpd`、`luci.jsonc`、`nixio` 与前端资源分发 |
| `lua` (`liblua`) | Lua 5.1 运行时，驱动 `/usr/libexec/rpcd/zora.core` 及 19 个核心后端模块 |
| `rpcd` + `ubus` + `uci` | `zora.core` RPC 注册、ACL 鉴权与主题/语言配置持久化 |
| `nftables` + `firewall4` | 独立内核表 `inet zora_block` / `inet zora_limit` / `inet zora_tag` 规则执行 |
| `kmod-nf-conntrack` | `/proc/net/nf_conntrack` 直连流量计量、活跃连接追踪与软连接数保护 |
| `ip-tiny`（或 `ip-full`） | 邻居表（`ip neigh`）、路由与网卡状态探测 |
| `coreutils` + `coreutils-sleep` | 守护进程 1.00s 漂移补偿定时轮询与原子文件操作（BusyBox `sleep` 仅支持整数秒） |
| `dnsmasq`（IPv6 切换另需 `odhcpd`） | 域名拦截配置加载、DNSSEC 代理及局域网主机名解析 |
| `curl` + **`ca-bundle`** | HTTPS 威胁情报订阅、Bing 壁纸拉取、Webhook/Telegram/Bark 通知与 GitHub 热更新。<br />⚠️ **重点提示**：`ca-bundle` 未写在 `Makefile` 依赖中，但在最小化固件上缺失会导致所有 HTTPS 请求报证书校验失败，**强烈建议显式安装**。 |

### 可选 / 能力自适应依赖

以下组件均按需探测，**缺失时对应功能优雅降级或自动隐藏，不影响核心控制台运行**：

| 依赖组件 | 触发能力 / 对应功能 | 缺失时的行为 |
|---|---|---|
| `honk` (`honk-core`) | eBPF TPROXY 双接口（原生 + Clash API / 组选择递归解析）4 维流量、拓扑图、节点切换与 `autodirect` | 降级探测其他代理引擎或退化为直连模式 |
| `openclash` / `sing-box` (HomeProxy) | 兼容 Clash API / sing-box 代理流量统计与出站状态展示 | 无代理引擎时自动切换直连模式，隐藏 `Direct` 卡片 |
| `jq` | 仅 `/usr/sbin/zora-autodirect` 夜间巡检脚本解析 JSON 配置时使用 | 仅影响 AutoDirect 自动巡检，其余功能完全不受影响 |
| `sing-box` (`wg-home`) | WireGuard 服务端管理、Peer 密钥签发与二维码导出 | `Settings → Tunnel` 提示未检测到 `wg-home` 实例 |
| `qosmate`（含 `tc-tiny` / `kmod-sched-hfsc` / `kmod-sched-cake` / `kmod-ifb`） | 5 级 HFSC/CAKE 队列观测与 DSCP 分级整形 | 自动隐藏 `QoS` 卡片；`inet zora_tag` 仍可独立维护标色表 |
| `tcpdump` | `zora-dnslearn` 被动 UDP/53 CDN 归因与每 5 分钟 L7 载荷指纹捕获 | 仅使用主机名/预设规则匹配，关闭被动抓包 |
| `iputils-arping` | 有线/休眠终端 L2 ARP 防抖保活（`-w 2` DTIM 唤醒余量），消除待机误判离线 | 自动降级为 ICMP `ping` 探测 |
| `python3-light` | 仅用于网关卡片与 `Settings → System` 中的 STUN / Fullcone NAT 类型检测 | 隐藏或提示 STUN 检测不可用，其余功能无依赖 |
| `ip2region_v4.xdb` | 离线毫秒级攻击源 IP 归属地与拓扑地理坐标查询 | 跳过离线归属地标注，不发起外部查询 |
| `lucky` | 反向代理入站拓扑可视化与受信任反代联防 | 拓扑图隐藏反代节点条目 |
| `luci-theme-bootstrap` | LuCI 默认登录回退与 Theme Fallback 一键切回 | 仍可正常使用 Zora，但建议保留以防极端情况无法恢复原版 UI |
| `ionice` | 后台低优先级空闲 I/O 调度（减少磁盘/闪存争用） | 跳过 `ionice` 包装直接运行守护任务 |

### 一键依赖安装命令

#### OpenWrt 25.12+ (`apk`)

```sh
# 1. 核心必装（强烈建议包含 ca-bundle）
apk update
apk add luci-base lua rpcd ubus uci nftables firewall4 kmod-nf-conntrack \
  ip-tiny coreutils coreutils-sleep dnsmasq curl ca-bundle bash

# 2. 按需推荐（被动 AppID / L2 防抖 / AutoDirect / WireGuard / STUN / 回退主题）
apk add tcpdump iputils-arping jq sing-box python3-light luci-theme-bootstrap
```

#### OpenWrt 23.05 / 24.10 (`opkg`)

```sh
# 1. 核心必装（强烈建议包含 ca-bundle）
opkg update
opkg install luci-base lua rpcd ubus uci nftables firewall4 kmod-nf-conntrack \
  ip-tiny coreutils coreutils-sleep dnsmasq curl ca-bundle bash

# 2. 按需推荐（被动 AppID / L2 防抖 / AutoDirect / WireGuard / STUN / 回退主题）
opkg install tcpdump iputils-arping jq sing-box python3-light luci-theme-bootstrap
```

<a id="install"></a>
## 🚀 快速安装、热更新与卸载

### 方式 1：一行远程引导安装（`get-zora.sh`，推荐）

交互式探测当前 OpenWrt 固件（自动适配 `apk` / `opkg`、校验 SHA-256 并按需补齐缺失依赖），支持 **仅装主题** 或 **完整控制台** 两种安装模式：

```sh
# 使用 curl（推荐）
sh -c "$(curl -fsSL https://raw.githubusercontent.com/rheatin/Zora/main/get-zora.sh)"

# 或使用 wget（部分精简固件未预装 curl）
sh -c "$(wget -qO- https://raw.githubusercontent.com/rheatin/Zora/main/get-zora.sh)"
```

常用非交互参数（在脚本后通过 `--` 传参）：

```sh
# 仅安装 luci-theme-zora 独立主题（完全解耦，无需 Lua / nftables / zora-core）
sh -c "$(curl -fsSL https://raw.githubusercontent.com/rheatin/Zora/main/get-zora.sh)" -- --theme-only -y

# 安装完整版（zora-core + luci-theme-zora）并使用 GitHub 加速镜像
sh -c "$(curl -fsSL https://raw.githubusercontent.com/rheatin/Zora/main/get-zora.sh)" -- --full --mirror https://ghfast.top/ -y

# 卸载 Zora 并恢复默认 Bootstrap 主题
sh -c "$(curl -fsSL https://raw.githubusercontent.com/rheatin/Zora/main/get-zora.sh)" -- --uninstall -y
```

| 参数 | 说明 |
|---|---|
| `--theme-only` | 仅安装 `luci-theme-zora` 纯主题壳（零 Lua / `zora-core` 依赖，保留原生 LuCI 全部功能） |
| `--full` | 安装完整控制台（`zora-core` + `luci-theme-zora`） |
| `--mirror <prefix>` | 指定 GitHub 下载镜像前缀（如 `https://ghfast.top/`） |
| `--version <vX.Y.Z>` | 安装指定发布版本（默认自动解析最新 Release） |
| `-y` / `--yes` | 非交互模式，自动确认依赖安装与主题激活 |
| `--uninstall` | 一键卸载 Zora 并自动回退至 `luci-theme-bootstrap` |

### 方式 2：OpenWrt 25.12+ `.apk` 手动安装

前往 [GitHub Releases](https://github.com/rheatin/zora/releases/latest) 下载对应架构（`x86_64` 或 `aarch64_cortex-a53`）的 `.apk` 包，上传至路由器 `/tmp` 后执行：

```sh
# 完整安装（核心 + 主题）；如仅需主题可只安装 luci-theme-zora_*.apk
apk add --allow-untrusted /tmp/zora-core_*.apk /tmp/luci-theme-zora_*.apk

# 激活 Zora 主题并刷新 rpcd
uci set luci.main.mediaurlbase='/luci-static/zora'
uci commit luci
/etc/init.d/rpcd restart
```

### 方式 3：全版本 OpenWrt 通用安装器（`.tar.gz` + SHA-256 校验）

适用于 OpenWrt 23.05 / 24.10 / 25.12+ 任意架构（包括未提供预编译 `.apk` 的设备）：

```sh
# 1. 校验发布包完整度
sha256sum -c zora-*.tar.gz.sha256

# 2. 解压并安装（如需仅部署文件而不立即启动服务，可加 --no-start）
tar -xzf zora-*.tar.gz
cd zora-*
sh install.sh
# 或：sh install.sh --no-start

# 3. 激活 Zora 主题
uci set luci.main.mediaurlbase='/luci-static/zora'
uci commit luci
/etc/init.d/rpcd restart
```

### 主题切换与一键回退 `luci-theme-bootstrap`

随时可在 Web UI `设置 → 外观` 中切换，或在 SSH 终端执行：

```sh
# 启用 Zora 主题
uci set luci.main.mediaurlbase='/luci-static/zora' && uci commit luci

# 一键回退至原版 luci-theme-bootstrap（Theme Fallback）
uci set luci.main.mediaurlbase='/luci-static/bootstrap' && uci commit luci
```

### 在线热更新（SHA-256 校验）

- **Web UI**：检测到新版本后顶栏自动出现更新气泡，或在 `设置 → 系统` 查看 Markdown 更新日志并点击 **检查更新 / 立即更新**，页面实时轮询进度条并在完成后自动刷新。
- **命令行**：
  ```sh
  ubus call zora.core updatecheck '{"force":true}'
  ubus call zora.core updateapply
  ubus call zora.core updatestatus
  ```
- **安全保证**：`/usr/sbin/zora-update` 下载压缩包后会强制校验 `sha256sum`、验证 Lua 5.1 语法与 LF 换行符；原地更新**完整保留全部 `/etc/zora/*.json` 持久化配置**，仅平滑重启 `uhttpd`、`rpcd` 与 `zora-watch`，**绝不重启 `fw4` 或 `dnsmasq`**。

### 完整卸载

- **通过 `.apk` 安装的设备**：
  ```sh
  apk del luci-theme-zora zora-core
  ```
- **通过 `.tar.gz` 安装器部署的设备**（在解压目录执行 `uninstall.sh`）：
  ```sh
  sh uninstall.sh
  ```
  卸载流程会自动停止 `zora-watch` 与 `zora-dnslearn`、将主题切回 `luci-theme-bootstrap`、恢复 `dispatcher.uc.zora-orig`、移除 `inet zora_block` / `inet zora_limit` / `inet zora_tag` 三张内核表、清理 `/etc/zora/` 与静态资源，并重载 `fw4` 与 `rpcd`。

<a id="architecture"></a>
## 🏗️ 系统架构与内核流水线

```mermaid
flowchart TB
    subgraph FE["前端主题壳 · luci-theme-zora (Zero-Build)"]
        UI["Bento 14 卡片总览 / 8 栏设置 / ⌘K 面板<br/>ucode + Vanilla JS AMD + Liquid Glass CSS + 离线图标库"]
    end

    subgraph RPC["后端核心 · zora-core (Lua 5.1)"]
        UBUS["/usr/libexec/rpcd/zora.core<br/>ubus: zora.core (19 个 Lua 模块)"]
        PROXY["多引擎代理适配 · proxy.lua<br/>Honk eBPF + Clash API / OpenClash / sing-box / Direct"]
        STORE["分级存储 (含 storagestatus / storageclean)<br/>持久化: /etc/zora/*.json (900s 检查点)<br/>高频 tmpfs: /tmp/zora-* (零闪存磨损)"]
    end

    subgraph DAEMON["后台守护与巡检"]
        WATCH["zora-watch<br/>logread 防爆破 · 1.00s honkpoll · 10s qosrefresh<br/>15s wanpulse/presence · 55s tick"]
        DNSL["zora-dnslearn<br/>被动 UDP/53 帧解析 (24h 持久化) → /tmp/zora-dns-ips.json"]
        AUTOD["zora-autodirect · zora-update<br/>夜间直连巡检 · SHA-256 原子热更新"]
    end

    subgraph KERNEL["独立内核 nftables 流水线 (不篡改 fw4 主表)"]
        direction LR
        BLK["inet zora_block<br/>O(1) MAC/IP/CIDR/订阅阻断"]
        LIM["inet zora_limit<br/>终端限速 + 滞回软 CT 上限"]
        TAG["inet zora_tag<br/>postrouting -160<br/>清洗不可信 DSCP → 应用打标"]
        QOS["qosmate · inet dscptag<br/>postrouting -150<br/>DSCP → HFSC + CAKE 5 级队列"]
        BLK --> LIM --> TAG --> QOS
    end

    UI <-->|"/ubus JSON-RPC"| UBUS
    UBUS <--> PROXY
    UBUS <--> STORE
    WATCH --> UBUS
    DNSL --> STORE
    AUTOD --> STORE
    UBUS -->|"集合增量对账 (无 fw4 reload)"| KERNEL
```

### DSCP → QoSmate HFSC 5 级映射表

`inet zora_tag` 挂载于 `postrouting -160`（紧邻 QoSmate `inet dscptag` `-150` 之前），对流出 `pppoe-wan` 的直连流量先将不可信客户端自带 DSCP 清洗为 `cs0`，再按应用/游戏规则重新打标：

| DSCP 标记 | QoSmate HFSC 队列 | 典型业务场景 |
|---|---|---|
| `ef` / `cs5` | `1:11`（实时最高） | 竞技游戏 UDP、VoIP / 实时音视频通话 |
| `cs4` / `af41` | `1:12`（高优先） | 交互式视频会议、SSH / 远程桌面、DNS 关键查询 |
| `cs0` | `1:13`（默认均衡） | 常规网页浏览、日常应用流量（含清洗后的默认流量） |
| `af11` / `cs2` | `1:14`（较低优先） | 流媒体缓冲、常规云盘同步与大文件拉取 |
| `cs1` | `1:15`（背景低优） | BT/PT 下载、后台镜像同步与离线备份 |

> **代理流量整形边界说明（内核事实）**：
> 以 `honk` 为代表的 eBPF TPROXY 代理引擎会终结客户端 TCP 连接并由路由器发起全新的出站 Socket（fresh `skb`），导致在 LAN 侧打上的 DSCP 标记无法穿透至 WAN 口。因此，**每应用 DSCP 精细打标仅对直连 / 绕过代理的流量（如国内应用与游戏 UDP）生效**；对于走代理通道的应用，只能通过分配独立代理出站组进行路由级隔离，或接受此内核层物理限制。

<a id="benchmark"></a>
## 📊 资源占用与性能基准（4 态受控实测）

在同一台干净基线虚拟机（`OpenWrt 25.12.7 · x86_64 · 2 vCPU · 2 GB RAM`）与 Headless Chrome CDP（`1440×900`）下，对 **原版 Bootstrap**、**Zora 仅主题（无 `zora-core`）**、**Zora 精简（`light`）** 与 **Zora 完整（`full`）** 四个受控状态分别测得 15s 空闲与 15s 活跃轮询下的路由器及浏览器端资源开销：

### 路由器端（Router-Side）

| 指标 | Bootstrap | Zora 仅主题 | Zora 精简 (`light`) | Zora 完整 (`full`) |
|---|---|---|---|---|
| 冷加载稳定耗时（Cold Load Settle） | `447 ms` | `430 ms` | `349 ms` | `347 ms` |
| 空闲 15s CPU（Idle 15s CPU） | `0.17%` | `0.23%` | `0.80%` | `0.47%` |
| 活跃 15s CPU（Active 15s CPU） | `0.27%` | `0.63%` | `0.60%` | `0.43%` |
| 路由器内存 · 空闲（Router RAM Idle） | `91.46 MB` | `98.95 MB (+7.49)` | `103.50 MB (+12.04)` | `111.49 MB (+20.03)` |
| 路由器内存 · 活跃（Router RAM Active） | `95.26 MB` | `100.58 MB (+5.32)` | `105.68 MB (+10.42)` | `112.46 MB (+17.20)` |
| `zora-daemon` VmRSS | `—` | `—` | `6.97–7.01 MB` | `7.40–7.58 MB` |

> **生产环境参考**：在实机满载生产路由上（加载约 `120k` 条封禁域名与 `1,440` 条 AppID 特征库），常驻进程 RSS 约 `52.8 MB`，系统 1 分钟平均负载稳定在 `0.04`。

### 浏览器端（Browser-Side · Chrome CDP `1440×900`）

| 指标 | Bootstrap | Zora 仅主题 | Zora 精简 (`light`) | Zora 完整 (`full`) |
|---|---|---|---|---|
| 空闲 JS 堆（Idle JS Heap） | `3.97 MB` | `8.58 MB` | `7.55 MB` | `7.80 MB` |
| 活跃峰值 JS 堆（Active Peak JS Heap） | `8.10 MB` | `8.97 MB` | `7.90 MB` | `8.24 MB` |
| 空闲 DOM 节点数（Idle DOM Nodes） | `3,087` | `3,544` | `7,088` | `6,913` |
| 空闲 JS 脚本耗时（Idle ScriptDuration） | `2.2 ms / 15s` | `2.5 ms / 15s` | `5.6 ms / 15s` | `3.9 ms / 15s` |
| 活跃 JS 脚本耗时（Active ScriptDuration） | `3.7 ms / 15s` | `15.4 ms / 15s` | `27.9 ms / 15s` | `28.4 ms / 15s` |
| 空闲浏览器 CPU（Idle Browser CPU） | `4.10%` | `4.34%` | `7.83%` | `4.77%` |
| 活跃浏览器 CPU（Active Browser CPU） | `4.09%` | `21.43%` | `34.94%` | `34.03%` |

> 注：以上 Browser CPU 采自无硬件加速的 `--disable-gpu` Headless Chrome（纯软件合成 Liquid Glass `backdrop-filter` 与模糊层）；在启用 GPU 合成的常规桌面浏览器中实际 CPU 占用显著更低。

<details>
<summary><strong>展开查看：完整仓库布局与 19 个 Lua 核心模块</strong></summary>

#### 后端 (`zora-core`)

- **主插件与版本**：`/usr/libexec/rpcd/zora.core`（注册 `ubus` 对象 `zora.core`）、`/etc/zora/version`（与 `version.lua` 同步版本字符串 `4.1.0`）。
- **19 个纯 Lua 5.1 核心模块（`root/usr/lib/lua/zora/*.lua`）**：
  - `apps.lua` / `app_presets.lua`：被动应用识别引擎、双层防碰撞 IP 反查、载荷指纹与 101 项预设特征库。
  - `devapps.lua`：单终端应用使用时长与 24h 明细、应用端点透视（`appendpoints`）及跨夜定时双平面封禁渲染。
  - `devices.lua` / `presence.lua`：设备发现、自定义图标、别名合并、15 秒跳变上下线时光轴（热态 `/tmp/zora-presence.json`，每 900 秒落盘 `/etc/zora/presence.json`）。
  - `dnslearn.lua` / `domains.lua`：纯算术 UDP/53 响应解析器、Dnsmasq 域名拦截列表与持久化域名放行白名单。
  - `evlog.lua`：轻量级 tmpfs 运行事件与操作审计日志（800–1000 行 / 256KB 滚动）。
  - `feeds.lua`：外部威胁情报订阅拉取与 `nftables` 集合增量对账（不重载 `fw4`）。
  - `json.lua` / `net.lua` / `system.lua`：原子 JSON 持久化、IP/MAC/CIDR 校验、`ip2region` 离线归属地查询与系统健康探测。
  - `modules.lua`：宿主机能力探测（`capabilities`）、聚合快照（`modules_snapshot`）、按天代理账本与失效清理（`proxyledger` / `proxyledgerprune`）、分级存储监控与选择性清理（`storagestatus` / `storageclean`）及专题卡片数据组装。
  - `nft.lua`：三张独立表（`inet zora_block` / `inet zora_limit` / `inet zora_tag`）规则生成与内核状态核验。
  - `notify.lua`：Bark / Telegram / Webhook 异步通知、冷却去重与每日流量日报。
  - `proxy.lua`：Honk（原生 + Clash 四元组联合与组选择递归解析）、OpenClash、sing-box 与直连模式适配器。
  - `traffic.lua`：双源 4 向流量统计、4 层多分辨率 RRD（1s × 3m / 1m × 7d / 1h × 30d / 1d × 90d + `trafficseries` RPC）及每终端限速。
  - `version.lua`：单一版本真源及热更新状态元数据。
  - `wg.lua`：`wg-home`（`sing-box`）WireGuard 端点、Peer 密钥签发与安全回滚。
- **守护进程与辅助端点**：
  - `/usr/sbin/zora-watch`（`/etc/init.d/zora-watch` 托管）：`logread -f` 登录防爆破、1.00s 漂移补偿 `honkpoll`、10s `qosrefresh`、15s `wanpulsesample` & `presence`、55s `tick` 及 `zora-dnslearn` 看护。
  - `/usr/sbin/zora-dnslearn`：被动 DNS 解析守护进程（支持 24h 持久化与零高频闪存写入）。
  - `/usr/sbin/zora-autodirect`：夜间 Honk Final 兜底直连巡检脚本。
  - `/usr/sbin/zora-update`：脱离会话的 SHA-256 校验原子热更新器。
  - `/usr/libexec/zora-realip`：反代场景下 LuCI 真实客户端 IP 日志透传补丁。
  - `/www/cgi-bin/zora-upload`：需 LuCI 根会话令牌鉴权的规则/备份上传 CGI。
  - `/usr/share/rpcd/acl.d/zora-core.json`：最小权限 `rpcd` ACL 清单。

#### 前端 (`luci-theme-zora/`)

```text
luci-theme-zora/
├── ucode/template/themes/zora/
│   ├── header.ut                  # 顶栏壳层、防闪烁主题/语言同步脚本与安全告警条
│   ├── footer.ut                  # 页脚元信息与菜单脚本挂载
│   └── sysauth.ut                 # 全屏 Bing 壁纸 Liquid Glass 登录页
├── htdocs/luci-static/
│   ├── zora/
│   │   ├── cascade.css            # Apple Ambient Mesh + 三层 Liquid Glass 样式系统 (Light / Dark)
│   │   └── logo.svg               # 品牌 SVG 图标
│   └── resources/
│       ├── menu-zora.js           # 底部 Dock、全路由弹出层、玻璃下拉框、Markdown 渲染与 ⌘K 命令面板
│       ├── view/zora/
│       │   └── overview.js        # 14 卡片 Bento 控制台、就地差异更新、设备与应用端点抽屉
│       └── zora/
│           ├── rpc.js             # ubus RPC 封装、默认布局定义与远端偏好/语言双向同步
│           ├── i18n.js            # zh / en 实时双语词典与无刷新切换
│           ├── icons.js           # 离线品牌与终端产品 SVG 图标库
│           ├── widgets.js         # Latency / Flows / Direct / Domains / Security / Curfew / QoS 渲染器
│           ├── live_chart.js      # 4 层多分辨率自由缩放/平移对称四路 SVG 波形
│           ├── proxy_map.js       # Apple Maps 交互拓扑、代理组切换抽屉、按天账本与 WG 二维码
│           ├── device_timeline.js # 终端动态跳变时光轴 (1s / 5m / 1h)
│           ├── settings.js        # 8 栏设置中心 (Appearance / Guard / Feeds / QoS / Tunnel / Alerts / System / Logs)
│           └── qrcode.js          # 离线零依赖 SVG 二维码生成器
└── root/usr/share/
    ├── luci/menu.d/luci-theme-zora.json
    └── rpcd/acl.d/luci-theme-zora.json
```

</details>

<a id="cli"></a>
## ⌨️ 常用 `ubus` 诊断命令 & 本地单元测试

```sh
# 1. 健康自检、系统资源与存储占用
ubus call zora.core selfcheck
ubus call zora.core syshealth
ubus call zora.core storagestatus
ubus call zora.core evloglist '{"limit":"30"}'

# 2. 宿主机能力探测与仪表盘聚合快照
ubus call zora.core capabilities
ubus call zora.core modules_snapshot '{"wants":"live_chart,proxy_map,device_timeline,wan_pulse"}'

# 3. 代理拓扑、节点切换、按天账本与失效清理
ubus call zora.core proxymap
ubus call zora.core proxyselect '{"group":"Proxy","node":"HK-01"}'
ubus call zora.core proxyledger '{"range":"today"}'
ubus call zora.core proxyledgerprune '{"mode":"stale"}'
ubus call zora.core honkpoll

# 4. 4 向多分辨率流量遥测、终端上下线、应用端点与延迟脉冲
ubus call zora.core trafficlive '{"range":"today"}'
ubus call zora.core trafficseries '{"span":"24h"}'
ubus call zora.core devicetimeline
ubus call zora.core wanpulse
ubus call zora.core appstats '{"range":"today"}'
ubus call zora.core appendpoints '{"app":"YouTube"}'
ubus call zora.core qosrefresh

# 5. 安全防线、内核集合对账与域名/入站雷达
ubus call zora.core iplist '{"limit":"0"}'
ubus call zora.core ipadd '{"ip":"1.2.3.0/24","note":"恶意扫描"}'
ubus call zora.core ipdel '{"ip":"1.2.3.0/24"}'
ubus call zora.core block   '{"mac":"aa:bb:cc:dd:ee:ff","host":"测试终端"}'
ubus call zora.core unblock '{"mac":"aa:bb:cc:dd:ee:ff"}'
ubus call zora.core dnsradar
ubus call zora.core ingressradar
nft list set inet zora_block blocked_ip4

# 6. SHA-256 校验在线热更新
ubus call zora.core updatecheck '{"force":true}'
ubus call zora.core updateapply
ubus call zora.core updatestatus
```

### 本地单元测试与属性测试

在 OpenWrt 路由器端或具备 `luci.jsonc` / `nixio` 的 Lua 5.1 环境中运行全部 **408 项 Lua 5.1 单元测试** 与属性测试（PBT）：

```sh
lua test/run_tests.lua
PBT_RUNS=80 lua test/pbt_lua.lua
node test/pbt_js.mjs
```

## 🚀 Zora v4.0 路线图（Pure Rust + CO-RE eBPF）

- **稳定分支不变**：`main` 分支继续保持生产稳定的 **`v3.10.x`**（纯 Lua 5.1 + 零构建 Liquid Glass 前端），常规修复与小版本发布仍在 `main` 进行。
- **独立分支开发**：下一代 **`Zora v4.0`（`zorad`）** 在独立分支 **`v4/rust-ebpf-core`** 推进，目标是编译为**单一静态 `musl` 二进制**（零 Lua / 零 `ucode` 后端 / 零 `zora-watch` / 零 `tcpdump` / 零 `libubus.so` & `libbpf.so` 运行时依赖）。
- **核心架构演进**：
  - **双传输层**：纯 Rust `zora-ubus`（直连 `/var/run/ubus/ubus.sock`，M1/M2 先以 `zora.v4` 旁路并行验证，M3 完整接管 `zora.core`）+ `axum 0.8` 外部面板 API（默认仅监听 `127.0.0.1:9530` 供 Lucky 反代，支持 SHA-256 Bearer Token、`readonly/admin` 权限隔离、首帧 WS 鉴权与严格 Origin/CORS 防护）。
  - **CO-RE eBPF (`aya`) 与 `honk` 共存**：按 `ARPHRD_ETHER`（`br-lan`/VLAN）与 `ARPHRD_NONE`（`wg0` 裸 L3）分轨挂载 TCX 钩子，强制 `BPF_F_BEFORE` + 无条件 `TCX_NEXT (-1)` 被动观测，跳过网桥从属口与 `pppoe-wan`，缺失 BTF 时自动降级回 conntrack。
  - **三阶段迁移（M3 代码完成）**：`M1`（18 个只读 RPC + `ebpfstats`）→ `M2`（46 个全量遥测只读 RPC）→ `M3`（88 个写操作与内核对账 RPC + 10 个内部 RPC / Tokio 后台调度器，**`162/162` RPC 已全部实现**；10 个内部 RPC 在 `:9530` 永不对外暴露，支持 `--read-only` 影子烤机模式后再切换至 `zora.core`）。详见 [`docs/v4-architecture.md`](docs/v4-architecture.md)。

## 📚 相关文档

- [`docs/v4-architecture.md`](docs/v4-architecture.md) — Zora v4.0（Pure Rust + CO-RE eBPF）双传输架构、安全模型与 161-RPC 迁移图谱
- [`GLOSSARY.md`](GLOSSARY.md) — 领域术语表与核心概念约定
- [`ADR-0001: Zero-React Hybrid LuCI Theme Shell`](docs/adr/0001-zero-react-hybrid-luci-theme-shell.md) — 零构建混合 LuCI 主题壳架构决策
- [`ADR-0002: Two-Package Capability-Adaptive Architecture`](docs/adr/0002-two-package-capability-adaptive-architecture.md) — 双包能力自适应架构决策
- [`AGENTS.md`](AGENTS.md) — 路由器实机运行约束、踩坑清单与验证手册

## 📄 开源协议

本项目基于 [Apache-2.0 License](LICENSE) 开源发布。
