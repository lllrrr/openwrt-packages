# 更新日志

本文件记录 luci-app-netmonitor 的所有重要变更，是**版本变更记录的唯一归口**。

格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，
版本号遵循[语义化版本](https://semver.org/lang/zh-CN/)。

- 使用说明与当前版本的行为描述见 [`README.md`](README.md)。
- 逐条变更背后的技术背景、根因分析与实机验证方法见 README 的
  「🛠️ 关键开发约定与工业级避坑指南」一章——该章按**技术主题**组织，记录的是至今仍生效的硬约束，
  不随版本变动，因此留在 README 而未迁入本文件。
- 版本号与 `Makefile` 的 `PKG_VERSION`、git tag `v<版本>` 三者必须一致。

条目分类：`新增` / `变更` / `修复` / `移除` / `弃用` / `安全`；
辅助小节另用 `验证`（该版的验证结论）/`文档`（纯文档同步）/`撤回`（推翻上一版的决定）。


## [Unreleased]

暂无。

## [1.8.0] - 2026-12-20

### 变更

- **发布版本提升**：`PKG_VERSION` 升至 1.8.0、`PKG_RELEASE` 重置为 1，静态资源缓存戳同步为 `1.8.0-r1`，将此前 Unreleased 中累积的 r2–r7 变更作为本版正式发布。
- **Release 自动清理**：`build.yml` 新增独立 cleanup 作业，仅在 tag 推送且构建成功后删除历史 Release 及对应 tag，仓库只保留最新版本。

### 新增

- **Vantage 原生视觉对齐（r4）**：新增 `html[data-vt-look-save]` 作用域的皮肤适配层，将卡片、按钮、输入框、分段控件、弹层、提示条与图表 token 映射到 Vantage 原生 `--v-*` 变量（卡片 `#f8f9fa` + 1px 边框 + 8px 圆角、青柠填充主按钮、紧凑 KPI/Hero 字号、关闭毛玻璃与装饰光效）；移动端单操作页头按钮收为右侧紧凑布局，修正「全局设置」按钮对齐与区域胶囊旧青色硬编码；`nm-app.js` / `chart.js` 图表色板统一为 Vantage 8 色。`PKG_RELEASE` 升为 4，`ASSET_VERSION='1.7.0-r4'`。
- **移动端 UI / 排版优化**：目标管理、区域明细、历史查询新增移动端卡片列表（默认目标配置卡片直接可见，支持勾选、启停标记与编辑/排序/删除）；桌面表格仅在存在卡片替代时于窄屏隐藏，避免空白卡片与内容丢失。移动端统一紧凑卡片内边距、单列表格降级、页头操作区通栏/网格布局、时间范围分段控件自适应、摘要条 2 列且末项通栏、设置页服务控制区改为 2×2 按钮网格、表单控件升 44px 且输入字号 16px、页面底部预留固定导航安全距离；移除 `.nm-chart-box` 固定 `min-height:220px`，迷你折线卡不再出现大块空白。
- **主题背景跟随 LuCI**：`tokens.css` 用 `color-scheme` + 显式 `html[data-darkmode="true"]` 深色 token 覆盖跟随 Vantage 亮/暗切换，并用 `@media (prefers-color-scheme: dark)` 兜底（不使用会被构建期 csstidy 整块剥离的 `light-dark()` / 嵌套 `@supports`）；`.nm-root` 背景优先取主题 `--bg` / `--background-color`，再回退插件 token；毛玻璃高光/阴影/分隔线拆为可随主题切换的颜色变量。
- **静态资源版本缓存戳**：`common.js` 注入 `style.css` / `tokens.css` / `base.css` / `components.css` 时统一追加 `?v=<ASSET_VERSION>-<LuCI resource_version>`，避免升级插件后浏览器继续使用旧 CSS；`PKG_RELEASE` 升为 3，`ASSET_VERSION='1.7.0-r3'`。
- **响应式目标配置面板（Right Drawer / Modal Bottom Sheet）**：目标编辑弹窗重写为组件层 `ConfigPanel`。PC（>768px）为右侧抽屉，移动端（≤768px）为底部弹出面板（抓手条、安全区、最高 88vh），断点变化实时切换且两端交互逻辑一致。遮罩层与弹窗外部点击只阻止冒泡、**不关闭**；`Esc` 在捕获阶段拦截且**不关闭**；关闭只能由头部显式关闭按钮（`aria-label="Close"`）触发。面板存在未保存修改时显示未保存徽标并注册 `beforeunload`，点关闭先出现内嵌二次确认条（默认聚焦「继续编辑」，可选「放弃」），改回初始值自动收起；同时实现焦点圈养、打开自动聚焦首个输入控件、关闭归还焦点。
- **目标写入统一 UCI 事务**：新增目标走 `api.addSection('netmonitor','target',values)` + `applyChanges()`；编辑走 `api.saveConfig(ops)`（`changed===0` 时跳过 `applyChanges`），移除与私有 `update_target` RPC（其自带 commit + reload）的混用。

### 修复

- **默认目标 Baidu 双栈回退修复（r7）**：`www.baidu.com` 同时有 AAAA/A 记录，在「有 IPv6 地址但外网 IPv6 不通」的路由器上，BusyBox ping 的 `family=auto` 会按系统顺序解析到 AAAA 并持续 100% 丢包，而 IPv4 正常（实机复现：默认 `ping` 100% 丢包，`ping -4` 约 20ms 成功）。出厂配置与 `uci-defaults` 中 Baidu 目标改为 `both`（优先 IPv4，失败回退 IPv6）；升级时仅在 Baidu 仍是出厂 host 且 `family=auto` 时自动迁移为 `both`，并在迁移提交后重新加载守护进程（包 postinst 的 restart 早于 uci-defaults 执行，否则旧进程仍持有 `auto`）；同时修正 `uci set "$NM_CFG.baidu.family=both"` 不加内嵌引号，避免值被存成 `'both'` 后校验失败退回 `auto`，不覆盖用户其他配置。`PKG_RELEASE` 升为 7，`ASSET_VERSION='1.7.0-r7'`。

- **实机主题压缩兼容与移动端分段控件（r3）**：构建期 `csstidy` 会剥离 `@supports (color: light-dark())` / `@supports not` 整块，安装后的 `tokens.css` 只剩 `color-scheme` 规则，实机切换深色后背景变黑但卡片与文字仍是浅色 token；改为显式 `html[data-darkmode="true"] .nm-root...` 深色变量覆盖 + `@media (prefers-color-scheme: dark)` 对无 `data-darkmode` 主题兜底，并在单测中禁止 `@supports` / `light-dark()` 回归。同时修复图表页 7 档时间范围分段控件在 390px 宽屏内部横向溢出 17px 的问题（移动端 `.nm-seg-item` 等分、`min-width:0`、收紧左右内边距）。
- **移动端目标/历史/区域内容空白**：原 `.nm-table-box` 在 `≤768px` 全局 `display:none`，而目标管理、区域明细、历史明细只在桌面表格渲染数据，移动端只剩空卡片。现为三个视图补齐移动端卡片列表，并只隐藏带 `.nm-table-desktop` 的表格及其外层卡片容器。
- **区域曲线无数据**：`Regions` 以 `apiGetStatus(false)` 轮询，响应不含 `spark`，`RegionCurve` 永远空白；改为 `apiGetStatus(true)`。
- **移动端布局被旧样式覆盖**：旧 `style.css` 在 `≤640px` 用 `!important` 强制 `.nm-grid-wide` 两列，且构建工具重排媒体查询后 `base.css` 的 `≤1100px` 规则覆盖了 `≤768px` 单列规则，导致目标卡被压成两列、图表三卡变两列；现改用不重叠媒体查询（`min-width:769px`）并在移动端块以 `.nm-root` 作用域显式单列。同步修复概览丢包率 KPI 重复拼接 `%`（显示 `25.5%%`）的问题。
- **v2 组件插槽全部空白（P0）**：micro runtime 的 `microH` 只把 children 存进 `vnode.children`，未同步到 `props.children`；而 `Field` / `Dialog` / `ConfirmDialog` / `ConfigPanel` 等函数组件均通过 `props.children` 渲染插槽，真实设备上表现为表单无输入框、弹窗与确认框无正文（静态单测不执行 micro runtime，未能发现）。现与 React/Preact 的 `h()` 对齐，将 children 写入 `props.children`，并新增运行时回归断言。
- **设置保存与新增目标 TypeError（P0）**：`api.js` 的 `api` 对象漏挂 `saveConfig` / `addSection` / `applyChanges` / `revertConfig`（仅存在于 common 顶层），设置页保存/放弃与目标新增调用时抛 `TypeError` 被吞成「保存失败」。四个方法统一导出到 `api` 对象。
- **配置面板打开后焦点落在关闭按钮**：自动聚焦使用逗号联合选择器，`querySelector` 按 DOM 顺序先命中头部的关闭按钮而非表单输入框；改为先查可编辑控件，无结果再回退按钮（Dialog 同步修复）。
- **轮询与组件生命周期泄漏**：`usePoll` 在容器脱离文档时清理定时器并注销，增加在飞请求跳过（手动刷新可 `force`）；micro runtime 的 `unmountInstance` 递归执行 effect cleanup（节点替换/移除时）；`Dialog` 与设置页轮询在断连后自愈重连；修复设置页 `aria-invalid` 恒为 `false` 的缺陷。
- **概览状态与按钮缺陷**：目标地址后的错误文案不再恒显示「Timeout」，改为 `errorText(last_error)`；页脚 Start 按钮 `disabled` 条件反转（原为运行中可点、停止不可点）修正为 `svcBusy || !!d.running`。
- **实机主题下配置面板不可见 / 关闭按钮被顶栏拦截**：旧版 `style.css` 仍随 v2 视图加载，其中 `.nm-panel.is-drawer`（opacity 0，仅 `.is-open` 恢复，宽度 520px）特异性高于 v2 `.nm-panel`，实机上遮罩变暗但抽屉完全不可见；同时 `.nm-page-enter` 的 `animation-fill-mode: both` 让页面容器持续成为层叠上下文，把固定定位的面板（z-index 2100）锁在其内，反而被 LuCI Vantage 顶栏（z-index 200）盖住右上角关闭按钮。修复：`components.css` 显式覆盖 `.nm-panel.is-drawer` 并由 `.nm-dlg-mask.is-on .nm-panel.is-drawer/.is-sheet` 恢复 `opacity:1`、窄屏底部按钮栏保持横向；`base.css` 去掉页面淡入动画的 `both` 填充模式。
- **RTT 分位数越界**：直方图桶内期望次序统计在小样本且桶较宽时会把 P50 算到原始 min 以下、P95 算到 max 以上（实机出现 P50 166.67 < min 181.33、P50 58.33 > max 53.84）。`percentile()` 调用侧新增 `clampRange()`，`get_status` / `get_statistics` 将 P50/P95/P99 夹回原始 `[min, max]`，单样本时即精确等于该样本值。
- **RTT 分位数小样本高估**：`percentile()` 改为 nearest-rank 与期望次序统计 `j/(c+1)` 桶内插值，并处理溢出桶上界（`cap==lo`）；`parseStats` 的 min 也做封顶过滤，避免少量样本下 P95/P99 虚高。
- **成功率与状态分级误判**：环形采样行扩展为 6 列 `t lat ok errno sent recv`（兼容旧 4 列），`get_statistics` 按包级 `sent/recv` 计算丢包率与在线率；`statOf` 中当前轮临时失败不再一票否决整体等级，改按 `fail_warn` / `fail_critical` 分级，未达告警线时用历史平均等级封顶 `fair`；`get_status` 的 `overall.avg` 改为各目标累计均值（此前与 `current` 相同），`regions` 同步补 `current`；陈旧阈值放宽为 `max(300, interval*2+120)`；`readAgg` 增加 `cnt/okc` 并按桶加权。
- **ICMP 地址族参数未强制**：`run_check_family` 仅在 `family=ipv6` 时切换 `ping6`，`family=ipv4` 与 `family=both` 的 IPv4 阶段都直接裸跑 `ping`；在双栈域名同时存在 A/AAAA 记录时 busybox ping 默认选择 IPv6，导致「强制 IPv4」目标与 `both` 的 IPv4 回退都被解析到 AAAA 并超时（实机 `www.baidu.com` 复现）。现在 `ipv4` 显式传 `-4`，`ipv6` 优先用 `ping6`、缺失时退回 `ping -6`；`auto` 保持系统默认解析顺序。
- **守护进程稳定性与 RTT 精度**：导出 `LC_ALL=C` 防止 curl 浮点输出使用逗号小数点；TCP 探测 `curl` 增加 `-I`（HEAD），避免 GET 大响应体占满 `-m` 预算；`run_round` 检测系统时钟回拨（`last > now` 时重置 `last=0`），避免目标永久不再探测；`collect_results` 对 `ok/eno/sent/recv` 非法值做归一兜底。
- **新增目标表单校验与文案**：字段统一为 Name / Address / Protocol / TCP port / Region / Address family / Interval / Timeout / Custom label / Remark / Enabled，校验口径与后端一致（`validTargetHost`、`intInRange`），补齐 12 条中文翻译（po 共 278 条、`untranslated: 0`）。
- **v2 中文翻译补齐**：`po/gen_po.py` 原先只收集 `t('...')` / `_('...')` 字面量调用，`nm-app.js` 中以数据字段形式存在的 UI 文案（`{ label: 'Enable monitoring' }`、`HEALTH.good.text` 等 `label`/`title`/`hint`/`text` 字段）被整体漏收。结果是 ZH 字典虽已翻译，po/lmo 却无对应 msgid，中文固件上直接透出英文（如 "Network is healthy"、"Enable monitoring"）。新增 `DATA_FIELD_PAT` 收集这类字段值（正则排除 CSS 类名、数字范围、SVG 路径等非文案值），补齐 27 条此前未登记的中文译文，po 条目由 219 增至 257 条。
- **设置页字段标签未翻译**：`Field` 组件的 `label` / `hint` 此前直接渲染数据字段的英文原文，不经 `t()`，即便 po 补齐仍透英文。渲染时统一包 `t()`；调用方已传译文时 LuCI 的 `_()` 查不到 msgid 会原样返回，二次包裹安全。
- **v2 模块 ESM 导出不兼容 LuCI**：`nm-app.js` 末尾的 12 条 `export var xxx=__app.xxx;` 是 rollup 的 ESM 打包产物，而 LuCI 资源加载器用 `eval('(function(...){ 源码 })')` 执行模块，不认 ESM 语法，浏览器抛 `Unexpected token 'export'`、页面空白。改为等价的 `return Class.extend({__name__:'NetMonitor.nmApp', ...})`，与 `common.js` 等模块的导出契约一致。
- **PC 宽屏 hero 卡片错位**：`Overview` 与 `History` 的 `nm-page-head` 少一个闭合 `)`，把 hero、KPI、筛选表单吞进标题行的 `justify-content:space-between` 容器——PC 下 hero 被顶到右侧、标题沉到左下，手机因 `flex-wrap` 才侥幸看着正常。用括号深度追踪定位错位的闭合点，标题行补 `)`、函数末尾减 `)` 成对修复。`node --check` 因整体括号数平衡而抓不到此类「闭合位置错位」，验收改为逐视图确认 `nm-page-head` 作用域不含内容节点。
- **浅色主题全页面排版塌陷**：主题改造时把公共 token（间距 / 圆角 / 字体 / 动效 / 层级 / 控件尺寸 / 兼容别名）随整套深色变量一起塞进了 `@media (prefers-color-scheme: dark)`，浅色块只保留了颜色变量。系统为浅色时 `--nm-space-*` / `--nm-fs-*` / `--nm-gap` 等百分百引用失败，被吞进 `gap` / `padding` / `font-size`，所有视图的 KPI 数值与标签分家、元素重叠、卡片撑破。现把公共 token 抽到不受媒体查询影响的独立 `:root` 块，深色块只覆盖颜色；颜色类别名用 `var()` 引用主题 token，仍随系统自动切换。新增约定：公共度量 token 不得写进任一主题的媒体查询。
- **Hero 雷达球不显示 + 卡片虚高**：`applyProps` 只识别 `dangerouslySetInnerHTML`，源码里 9 处 `innerHTML: svgString` 全部落到 `setAttribute('innerHTML', ...)`，只创建同名 DOM 属性而不产生 SVG 子节点，雷达球、空状态图、设置组图标全部不可见；`.nm-hero-showcase` 又同时继承 `.nm-tcard` 的 `flex-direction:column`，把本应左右排列的雷达球与文字纵向堆叠，卡片被撑到 261px 且上半部空白。修法：`applyProps` 增加 `innerHTML` 分支（均为内置常量 SVG，无 XSS 风险），hero 卡显式声明 `flex-direction:row` 并收紧 `min-height`/`padding`。
- **Hero 副标题状态矛盾 + 整句透英文**：副标题判断写成 `hinfo.grade === 'good'`，但 HEALTH 表的 good 态 grade 实为 `excellent`，该分支永不成立——「网络正常」状态反而显示「部分目标不可达」。改为判断 `excellent`。同时这三条副标题和「无改动/有暂存的修改/运行中」是 `t(三元表达式)` 里的字面量，`gen_po.py` 的 `PAT` 只认 `t('字面量')`、抓不到，ZH 字典有译文却从未进 po/lmo，中文固件整句透英文。新增 `collect_t_call_args()` 按括号深度提取 `t()`/`_()` 实参内的字符串字面量（排除 `=== 'xxx'` 比较键），补齐译文，po 由 257 增至 264 条。
- **表格表头与数据列错位 + 目标管理页无数据**：两个独立缺陷叠加。① `td.nm-num` 右对齐而 `<th>` 默认左对齐，整列错位约一个列宽——`th()` 增加 class 入参，Realtime / History / Targets / Regions 所有数值表头统一挂 `nm-num`，配套 `components.css` 的 `.nm-table thead th.nm-num { text-align:right }`。② 自研 micro runtime 的 `diffChildren()` 在 `<table>` 上下文按索引 `insertBefore` 做顺序纠正时，浏览器 foster-parenting 把真正 `<tbody>` 外提到 table 之外，数据行脱离列宽约束挤到左侧，表现为「目标管理页无数据」（RPC `get_targets` 实际返回 4 条）。三处修复：`diffChildren()` 对表格父节点跳过顺序纠正；`createDom()` 自动给 `.nm-table-box` 挂 `guardTableBox()`，`MutationObserver` 持续把游离表格结构节点归位；`Fragment` 异步重渲染丢子树改用 `display:contents` 普通 div，Targets 表格骨架常驻、loading/empty 收进 `<tbody>` 跨列行。

### 变更

- **配置面板样式体系**：`components.css` 新增 `.nm-panel.is-drawer` / `.nm-panel.is-sheet` 形态与头/体/底部布局、移动端底部安全区与抓手条、`.nm-switch-row` / `.nm-switch-label`、`.nm-confirm-banner` 未保存确认条；面板内表单列宽收窄至 132px，移动端改单列、底部按钮 44px 触控高度；窄屏媒体查询只保留 `.nm-dlg`。
- **主题跟随系统，默认白色毛玻璃**：`tokens.css` 以浅色变量为默认（背景 `#EEF2F8`、玻璃 `rgba(255,255,255,0.72)`、深色文字 `#0F172A`、青色品牌 `#0891B2`），`@media (prefers-color-scheme: dark)` 下回退深色，与 LuCI Vantage 主题自身的系统跟随逻辑一致。`base.css` / `components.css` 中 22 处硬编码 `rgba(255,255,255,x)` 叠加层改为 `--nm-ov-*` 主题变量，保证浅色主题下层次不消失；保留既有 `@supports (backdrop-filter)` 三态降级机制。

### 验证

- CI 静态检查全绿：`untranslated: 0`（po 278 条）、后端错误文案无遗漏、ZH 无重复键、无核心词典冲突；守护进程 147 项、图标 406 项、前端护栏 322 项断言全部通过；全部 JS `node --check` 通过、ucode 语法检查通过。
- 浏览器无头夹具（Chromium）在 PC 1280×900 与移动 390×844 视口各跑 26 项配置面板交互断言全部通过：形态 class、打开自动聚焦输入框、遮罩点击/`Esc` 不关闭、脏状态标识与二次确认（默认聚焦继续编辑、继续编辑保留输入、放弃关闭）、空表单校验、新增/编辑 UCI 事务与字段完整性、编辑增量选项与无改动跳过 `applyChanges`。截图确认 PC 为右侧抽屉、移动端为底部弹出面板。
- 实机（ImmortalWrt SNAPSHOT / aarch64 Cortex-A53，LuCI Vantage 主题）通过 CI 构建的 apk 安装并验证：`luci.netmonitor` RPC 正常注册，守护进程单实例运行，4 个默认目标中 AliDNS/Cloudflare/GoogleDNS 采样正常，环形采样为 6 列 `t lat ok errno sent recv`，`get_status`/`get_statistics`/`get_history` 返回正常，分位数全部落在 `[min,max]`；无头浏览器实机页面运行 PC 右侧抽屉与移动端底部面板交互（自动聚焦、遮罩与 Esc 不关闭、未保存二次确认、新增目标走 UCI 事务保存并在应用后刷新表格）全部通过，主题冲突问题已在实机复现并修复。
- 表格修复实机验证：目标管理 4 行、实时监控 4 行、国内/国外明细页均表头与数据逐列对齐；历史数据页因未启用持久化、6h 范围无数据，属预期状态。表格守卫 `MutationObserver` 引入后无回归。

## [1.7.0] - 2026-12-09

本版为一次重大版本：前端 v2 UI 全面重构（引入轻量现代框架），并修复代码审查中发现的 3 项 RTT 统计口径问题。RPC / UCI 契约完全不动，v2 只是消费方。

### 新增

- **v2 设计系统**：冷色仪表盘玻璃视觉体系——深蓝黑五级背景、青蓝 `#22D3EE` 唯一霓虹主色、离线红 `#FF5B5B`（中国习惯）；完整 CSS Token（`tokens.css` / `base.css` / `components.css`）；毛玻璃三态降级（`@supports` 渐进增强 + `data-nm-perf=low` 强制关闭），化解嵌入式「禁 blur」与毛玻璃诉求的张力；色板逐项经 WCAG 实算（正文最低 4.81:1、状态最低 4.89:1、图表最低 5.60:1）。
- **v2 UI 引擎**：`netmonitor/nm-app.js`（预构建单文件 ESM，内置 micro runtime，gzip 约 36 KB），7 视图共享一次加载、设备端零构建零外部依赖；框架选型与接入见仓库内 `FRAMEWORK-DECISION.md`。7 个视图改为经典 LuCI 薄壳，复用同一份预构建产物。
- 体验体系：IA 分组导航、跨页筛选回填、加载/空/错误/部分数据四态、tooltip 按时间切片一次给全部曲线、状态色配第二编码通道、768/1100/1280 三档响应式、触控目标≥44px、reduced-motion 支持。
- 设计文档：Phase 1 视觉规范、Phase 2 体验规范随仓库归档（`ui-redesign/` 交付物）。

### 修复

- **RTT P0 — 直方图溢出桶封顶**：`BUCKETS` / `EDGES` 上界由 1000ms 扩至 30000ms，daemon 与 ucode 的 `NB` 同步为 23，`percentile()` 修正溢出桶插值。此前任何 ≥1000ms 的合法 RTT，P50/P95/P99 分别被压到最多 1500/1990/2000ms；修复后高分位数不再封顶。
- **RTT P1 — 两接口分位数口径不一致**：`get_status` 与 `get_statistics` 统一为同一 EDGES 直方图 + 桶内插值；P95/P99 前端统一加「估算」标记，避免当成精确值。
- **RTT P2 — TCP 握手 RTT 混入 DNS 时间**：curl 改用 `%{time_connect} %{time_namelookup}` 双值输出，awk 相减得到纯 TCP 握手耗时；测试断言同步更新。
- CI 断言适配 v2 架构：图标断言改为检测薄壳委托 + bundle 内动态视觉（7 条逐视图断言保留）；前端防护测试桩补齐 `window.location`，旧 DOM 结构断言换成 nm-app 等价约束并保持 6 项变异防护；po 补齐 87 条中文。

### 验证

- 本地逐项跑通 build.yml 的 checks 全部步骤：语法检查 PASS；可执行位 0 异常；po `untranslated: 0`；daemon 139/0；icons 406/0；ucode ok；guards 298/0/0。
- 高保真预览 `preview/index.html` 在 375/900/1440 三档与四态下渲染正常。

## [未发布] - 2026-11-12

本版**无插件代码变更**，仅同步 CI 配置；`Makefile` 的 `PKG_VERSION` 与 git tag 保持不变。

### 变更

- `.github/workflows/build.yml` 共 4 处 `uses:` 升级：`actions/checkout@v4` → `v7`、
  `actions/upload-artifact@v4` → `v7`、`softprops/action-gh-release@v2` → `v3`。
- GitHub 已于 2026-09-23 从托管 runner 移除 Node 20 运行时，仍声明 `node20` 的 action 会被强制跑在 Node 24 上并打印 `Node.js 20 is deprecated` 告警，属于未验证状态；本次按各 action 的 `action.yml` 逐一核对 `runs.using` 后统一升级。
- **仅改 CI 配置**：项目源码、`node-version` / `python-version` / `go-version` 等工具链版本、产物命名与 Release 流程均未改动。告警指的是 action 自身声明的运行时，不是项目构建所用的 Node 版本。

### 验证

- 升级后全仓复扫 59 个工作流/Action 文件：`node20` / `node16` / `node12` 引用残留为 0，所有 YAML 均可解析。

## [1.6.1] - 2026-10-25

本版**无代码变更**，内容与 1.6.0 完全一致：递增 `PKG_VERSION` 触发 CI 完整
构建，产出 1.6.1 的 ipk / apk 产物对外分发。1.6.0 推送时触发的构建虽已通过，
但按发布惯例每个对外分发的版本号都对应一次完整的流水线构建。

### 验证

| # | 验证项 | 结果 |
|---|---|---|
| 1 | 全部测试套件 | 与 1.6.0 相同：前端防护 291 / 图标 437 / 守护进程 136（bash）全绿，0 失败 |
| 2 | CI 构建 | 由本版本推送触发，结论见 Actions 流水线 |

## [1.6.0] - 2026-10-25

本版是前端的一次**体系性重构**：把散落在七个页面里的控件与弹窗实现收敛为一套
设计系统。业务逻辑、UCI 字段、RPC/ubus/ACL、接口路径与数据结构**一律未动**，
改动集中在前端 UI/交互/样式三层。所有度量引用同一组 CSS 自定义属性（Token），
弹层共用同一个模态外壳，页面不再自己拼 dialog / select / switch / toast。

### 新增

- **`ui.js` 设计系统原语**（`htdocs/luci-static/resources/netmonitor/ui.js`，395 → 1320 行）
  - 表单控件九个工厂：`field`（label[for] + 说明 + 错误行 + `setError` 一次配齐）、
    `textInput` / `numberInput` / `textareaInput` / `selectInput`（`.nm-ctl` 基线：
    40px 高、聚焦环、禁用态、错误态、移动端 44px）、`switchControl`（44×26 四态：
    on / off / busy / disabled，`role="switch"` 保留原生键盘语义）、`checkControl`、
    `radioGroup`、`segmented`；另有 `bindLabel`（把行标题变成显式关联的
    `<label for>`）与 `setBusy`（`is-busy` + `aria-busy`）。
  - 完整弹窗体系：`dialog` 重写（`onBeforeClose` dismiss 拦截、`maskClose`、
    `onOk` 返回 Promise 时确认按钮自动 busy + 禁用）、`confirm`（`danger: true` 时
    确认按钮危险色且遮罩点击默认不关）、`panel`（PC 抽屉 / 窄屏底部面板）、
    `popover`（实测 rect 自动翻转方向、危险项语义红分组）、`toast`（四级语义 +
    队列去重 + 同屏上限 4 + 手动关闭）、`progress`（确定 / 不确定两种进度，
    终态颜色 + 文案 + 满条三重区分，**禁假进度**）。
  - `overlayShell` 模态外壳：`dialog` / `panel` / `progress` 共有的模态语义
    （close 幂等、Tab 圈养、焦点还原、滚动锁引用计数、rAF 驱动 `is-open`）
    收敛到一处，形态差异由调用方注入。
- **总览页加载态**（`view/netmonitor/overview.js`）
  在飞请求计数 `pending` + 最近一次成功数据 `lastD`：请求在飞时页脚状态行追加
  旋转指示器与「刷新中」；首屏无数据时卡片区显示加载占位（此前的表现是空白）；
  取数失败时卡片区切错误空态，并按旧数据重绘页脚收掉指示器。
- **CSS 设计 Token**（`style.css`）：控件高度 / 内边距 / 字号 / 圆角 / 焦点环 /
  动效时长 / 层级（sticky 100、pop 2000、dlg 2100、toast 2200）全部变量化，
  明暗两套主题、`prefers-reduced-motion` 全覆盖（含挂在 body 下的弹窗与通知）、
  `backdrop-filter` 不支持时的遮罩回退。

### 变更

- **控件统一取自工厂**：设置页四份本地控件工厂（switchControl / intControl /
  enumControl / textControl）、targets 编辑器三份（selectInput / textInput /
  numberInput）与四个页面各一份的 `makeSelect` 全部删除，改为委托
  `common.ui.*`（保留各自 `{kind, el}` / 转调别名形状，collect / valueOf /
  applyConfig 零改动）。此前同一套原生控件在全库有**九份**拷贝。
- **弹窗体系统一**：页面不再直拼 `nm-dlg*` 外壳类；targets 编辑器字段包裹改走
  `common.ui.field`，校验错误写到对应字段下方（不再是弹窗顶部一根孤零零的错误条），
  提交改「onOk 返回 Promise」，连点防护由框架层保证。
- **通知收敛**：`widgets.notify()` 委托 `nmui.toast()`（warning → warn 归并）。
  旧实现基于未定义的全局 `E` / LuCI `ui.addNotification`，实际永远走 catch 落
  console，用户看不到任何提示；`ui.button` 内部两处 `notify(...)` 同样改为
  本模块 `toast(..., 'error')`。
- **响应式断点收敛**：弹层形态（PC 居中框 / 窄屏底部面板）由 JS 按
  `matchMedia` 加 `is-sheet` / `is-drawer` 类驱动，全库弹层断点唯一 768px，
  禁止「仅用 CSS 把 PC 弹窗缩小」的伪适配。移动端控件升 44px 触控高度。
- **清理冗余 CSS**：旧控件类名 `.nm-select` / `.nm-input` / `.nm-num-input`
  自 v1.4.2 起零发送方（JS 全部改发 `.nm-ctl`），其样式规则（含 32px 基线块、
  三处宽度覆写、旧类名兼容块）全部删除；弹窗表单 / 设置页的控件宽度规则改指
  `.nm-ctl` 一条。

### 修复

- **按钮出错时用户看不到任何提示**（`ui.js` 的 `button()`）
  错误处理调用的是一个从未定义的全局 `notify`，请求失败时提示直接落进
  console。改为本模块 `toast(msg, 'error')`，顺带给 busy 态补上 `aria-busy`。
- **五个行内操作按钮没有可访问名称**（`ui.js` 的 `button()`）
  targets 行内的 Edit / ↑ / ↓ / Copy / Delete 一直传 `ariaLabel`，但此前只有
  `iconButton` 处理该参数、`button` 静默丢弃——读屏软件只能念出「↑」这类
  符号字符。此缺陷由本轮新增的页面级集成冒烟（真实 render 后按
  `button[aria-label="Edit"]` 定位）暴露并修复。
- **破坏性确认框可被误点遮罩关闭**（`ui.confirm`）
  删除目标这类危险确认此前的遮罩点击与普通确认无异——误点遮罩等于误确认。
  现在 `danger: true` 时 `maskClose` 默认 false，只保留取消 / 关闭按钮 / Esc
  三条明确退出路径。
- **设置页下拉兜底项漏译**（`settings.js` 的 `enumControl`）
  未知当前值的兜底文案硬编码中文「（当前）」，英文界面下显示中文。统一走
  `ui.selectInput` 的 `(current)` 后自动获得 po 翻译（zh_Hans：「（当前值）」）。
- **总览页首屏卡片区空白**（`overview.js`）
  `getStatus` 未返回数据时卡片区什么都不显示，用户分不清「在加载」还是「没数据」。
  现在显示带旋转指示器的加载占位，与 `emptyState` 的「无数据」灰色空态语义区分。

### 验证

| # | 验证项 | 结果 |
|---|---|---|
| 1 | 守护进程单元测试 | 136 通过 / 0 失败（不变） |
| 2 | 前端防护与生命周期 + 设计系统 | **291 通过 / 0 失败**（原 79，新增 212） |
| 3 | 图标与视图断言 | 437 通过 / 0 失败（不变） |
| 4 | ucode 语法近似校验 | 通过 |
| 5 | 全部 JS 文件 `node --check` | 通过 |
| 6 | 翻译漂移审计 | 186 条，untranslated 0（新增 Loading… / Refreshing） |
| 7 | CSS 花括号平衡 | 593 / 593 |
| 8 | 测试可重复执行 | 连跑 3 次结果一致 |

新增断言覆盖：九个控件工厂的结构与关联关系（label[for] / aria-describedby /
aria-invalid / role=switch / radiogroup / aria-pressed）、弹窗模态语义
（aria、挂载、rAF is-open、close 幂等、onBeforeClose 拦截、Esc、onOk Promise
的 busy → resolve 关闭 / reject 保持）、确认框危险语义、面板形态、浮层结构与
点项关闭、通知三规则（去重 / 上限 4 / 手动关闭）、进度终态与假进度禁止、
源码级单一来源（无页面自建控件、makeSelect 只许转调、无旧类名、matchMedia
唯一 768px）、CSS 类与 Token 齐备、po 新文案入模版与译文，以及页面级集成
冒烟（targets 真实 render → 点行内编辑 → 弹窗挂载 → 控件回填 → label[for]
关联 → 清空名称触发字段级校验失败 → 合法提交走 onOk Promise 自动关闭并写入
UCI 会话；history 工具栏控件与标签关联抽查）。

**未完成的验证项**（本环境无 OpenWrt SDK 与实机，仅静态审查）：

- OpenWrt / ImmortalWrt SDK 实际构建（ipk / apk 两种格式）。
- 实机上七页的触控 / 键盘 / 读屏行为（断言覆盖结构语义，实机手感需人工确认）。
- 窄屏底部面板形态的 safe-area 表现（需真机浏览器）。

## [1.5.9] - 2026-10-25

本版源自一次全量代码审查，修复项均**先复现、再修复、最后补测试**；
每项修复都配了可重复的回归断言，并做过「注入缺陷 → 确认测试失败」的反向验证。
涉及统计口径与 UI 语义的改动都保持了既有字段与配置的向后兼容。

### 安全

- **`clear_history` 的参数错误会放大成全量删除**（`root/usr/share/rpcd/ucode/luci.netmonitor`）
  原先只要 `safeId(a.id)` 不通过就落进「清空全部目标历史」分支。调用方传错
  一个 id（含路径分隔符、空格、超长或非法字符）就会抹掉全部历史，且不可撤销。
  现在按意图分派：`id` 缺省或 `all` 才是显式全清；指定了就必须合法且目标存在，
  否则返回 `invalid id` / `target not found` 且不删任何东西。
- **`notify_url` 缺少 URL 校验**（同上文件）
  原先只走 `validText()`（禁换行、限长度），不限 scheme。该字段当前是「预留」
  （settings 页已标注通知后端尚未实现，眼下没有代码会请求它），但一旦将来
  实现通知，最自然的写法就是直接拿它发请求——那便是一个现成的 SSRF：
  LuCI 会话等价于 root，可把它指向内网管理接口或云元数据地址
  （169.254.169.254）。新增 `validUrl()`：限定 `http` / `https`，拒绝控制字符
  与非 ASCII（IDN 应先转 punycode），空值放行（出厂默认与「留空=未配置」依赖它）。
- **消除 `readTail` 的命令注入面**（同上文件）
  这是全模块唯一一处把 UCI 里的目标 id 拼进 shell 命令行
  （`shcmd('tail -n ' + n + ' ' + path)`）。UCI 语法允许段名是任意不含单引号的
  字符串，一旦配置文件被手工编辑或由其它途径写入，这里就是现成的命令执行入口
  （rpcd 以 root 运行）。改为 ucode 直接 `readfile` 后自行截断；`readRing` /
  `readAgg` / `cleanupTargetFiles` 另加 `safeId` 校验，杜绝含路径分隔符的
  段名被用于访问预期之外的文件。

### 修复

- **服务停止后仍报告「运行中」**（同上文件，`serviceRunning()`）
  兜底分支写作 `shcmd('pgrep -f "netmon-daemon" ...')`。它走 `popen`，实际执行的是
  `/bin/sh -c 'pgrep -f "netmon-daemon" ...'`，而这个 sh 的命令行里就含
  `netmon-daemon` —— `pgrep -f` 匹配完整命令行，于是每次都命中自己。
  实测（无任何守护进程在跑的机器上）：`sh -c 'pgrep -f "netmon-daemon" ...'` 仍输出
  一个 pid。后果是 pidfile 缺失时（服务停止后由 procd 清理）`running` 恒为 true：
  概览页永不显示「后台服务未运行」，设置页「启动」按钮恒被禁用，真实故障被掩盖。
  修复：模式改用 `[n]etmon-daemon` 自排除，再用 `/proc/<pid>/cmdline` 复核身份；
  主路径同步校验命令行，顺带解决 pid 被内核回收给无关进程时的误判。
- **TCP 探测的 `--noproxy` 参数形式**（`root/usr/libexec/netmonitor/netmon-daemon.sh`）
  原先传 `'--noproxy=*'`。该等号写法在部分 curl 版本上直接报
  `curl: option --noproxy=*: is unknown` 并以退出码 2 退出（curl 8.5.0 实测），
  于是所有 TCP 目标统一显示「检查失败」，而真正的报错被吞进 stderr 文件里。
  改为手册里的规范形式 `--noproxy '*'`（选项与参数两个独立元素）。
- **无采样数据被判为「离线」**（`root/usr/share/rpcd/ucode/luci.netmonitor`）
  `gradeOf()` 在 `last_latency` 为 null 时直接返回 `down`，而它覆盖的其实是两类
  情况：「一次都还没探测过」与「探测过但最近这轮失败」。只有后者是故障。
  后果是全新安装到第一次探测完成之前，所有目标显示「离线」、概览页 health 算成
  `critical`、横幅写着「严重网络故障」。现在按 `total` 是否为 0 分岔：
  无数据返回既有的 `unknown`（前端 `format.js` 已登记该等级）；
  整体健康度同时新增「已启用但一个样本都没有 → unknown」分支，
  避免首屏把「还没数据」显示成「网络健康」。
- **`family=both` 双栈从未实现**（同上守护进程）
  UCI、ucode 与前端都提供 `both`，但守护进程只对 `ipv6` 做了特判（换用 `ping6`），
  `both` 与 `auto` 走完全相同的分支，配置项形同虚设。
  现在 `both` 的语义为「双栈中任一栈可达即认为可达」：先按 IPv4 探测，失败再按
  IPv6 探测，取第一个成功的结果。常态零额外开销（v4 成功就不再试 v6），
  且保持一次探测一份结果的计数口径，`sent`/`recv` 不因开了双栈而翻倍。
- **三个页面的轮询未随路由注销**（`overview.js` / `charts.js` / `regions.js`）
  LuCI 是 SPA，路由切换只替换 view 容器、不清空 poll 队列。1.5.x 那次修复只补了
  `realtime.js` 与 `settings.js`，这三页漏了：访问 N 次就是 N 路并发轮询持续打
  rpcd。其中 `regions.js` 注册的还是匿名函数，外部连 `poll.remove()` 的入参都
  拿不到，属结构性无法注销。现在统一改为具名函数 + `root.isConnected` 自判注销。
- **编辑弹窗连点会重复提交**（`targets.js`）
  `submit()` 恒返回 `false`（异步自行收尾），`ui.button` 因此拿不到 Promise、
  不给确认按钮加 `is-busy`，按钮在整段提交期间始终可点。连点「保存并应用」
  会连发两次 `saveConfig` / `addSection`——新增目标时一次建出两个一模一样的段。
  在编辑器闭包内补了 `submitting` 守卫；`ui.js` 的 `dialog()` 文档同步写明
  「onOk 返回 false 时按钮不会自动禁用，调用方需自行守卫」这一约定。
- **状态文件与心跳文件的读写竞争**（同上守护进程）
  `state/<id>` 与 `tick` 原先直接用 `>` 覆盖，会先截断再写入；rpcd 侧的读请求
  若落在这个窗口里就拿到空内容，界面闪现「从未检测 / 离线」，刷新一次又恢复。
  改为「临时文件 + `mv`」原子替换。持久化时间戳（`*.last`）同样处理——
  它决定下次聚合的起点，写入中被截断会让一个窗口的数据被重复聚合。
- **退出时不回收探测子进程**（同上守护进程）
  `cleanup()` 只删 `TMP_DIR`。`run_check` 以后台子 shell 并发执行，ping / curl
  又由子 shell 再派生，它们会继续跑完自己的 deadline，并往一个已被删除的目录
  里写结果；restart 时还会出现新旧两批探测短暂并存。新增 `nm_kill_children()`
  按父子关系回收子 shell 及其孙进程。**刻意不使用 `kill -TERM -$$` 按进程组
  终止**：procd 及其 helper 可能与本进程同组，负 PID 会把信号送到它们头上。
- **退出时序竞争导致日志刷屏**（同上守护进程，实跑复现）
  `cleanup()` 原先会 `rm -rf $TMP_DIR`，但收到 TERM 时本轮往往还有探测在飞行
  —— `wait` 被信号打断后不会重新等待，主循环随即退出，于是「删目录」与
  「在途任务写结果文件」并发。实跑复现到的 stderr：
  ```
  awk: cannot open ".../tmp.<pid>/offline.out" (No such file or directory)
  cannot create ".../tmp.<pid>/offline.res": Directory nonexistent
  ```
  一轮 N 个目标就是 N 条，且会盖过真正需要关注的探测失败日志。
  现在 `cleanup()` 不再删目录：它带本实例 pid，生命周期由下一次启动时的
  `setup_dirs()` 负责（只回收「进程已不存在」的目录），既消除了竞争也不泄漏。
- **临时目录被外部清掉后每轮刷屏**（同上守护进程）
  `/tmp` 是共享的，一旦 `tmp.<pid>` 被外部清掉（手工清理、个别固件的 tmp
  清理脚本），此后每一轮采样都会在 stderr 上打一条
  `cannot create ...: Directory nonexistent`。现在每轮兜底重建一次（一次
  `mkdir` 的代价），并在 `run_check_family()` 入口检查目录、不存在则静默跳过。
- **图表实例表无界增长**（`chart.js`）
  `mount()` 只 push、从不移除，而调用方刷新数据的标准做法是 `clear(container)`
  后重新 mount：DOM 随 clear 离开文档，记录却留了下来。2 秒刷新即每小时新增
  1800 条死记录，`series` / `geo` / 闭包引用全被强持有，resize 回调遍历的列表
  也越来越长。现在挂载时按容器精确摘除旧记录，并新增 `entry.destroy()`。
- **历史页的请求竞态**（`history.js`）
  三个筛选下拉都直接绑定 `query()`，连续切换会并发多个请求；响应到达顺序不保证
  与发出顺序一致，先发的慢请求可能最后返回，把界面覆盖回旧筛选条件的结果。
  加请求序号后只有最新一次响应落到界面，按钮也只在最新请求结束后解禁。
- **分位数在计数不一致时返回虚构值**（`luci.netmonitor` 的 `percentile()`）
  `total > 0` 但直方图累计追不上目标分位时（统计段文件被截断、残留旧格式），
  原先返回最后一个桶的上界，等价于凭空编造一个「P95 恰好 1 秒」的样本。改为返回
  `null`，让前端显示「—」。
- **两个接口的分位数口径不一致**（`root/usr/share/rpcd/ucode/luci.netmonitor`）
  `get_status` 用直方图桶内线性插值（它只有 O(1) 增量维护的直方图，拿不到原始
  样本），`get_statistics` 用「最近邻取值」`lat[(n-1)*0.95|0]`。同一目标在概览页
  与统计页会显示两个不同的 P95。新增 `quantileSorted()`，对已排序的原始样本做
  线性插值，与 `percentile()` 统一算法形式——两者的差异现在只剩数据源精度
  （原始样本 vs 直方图桶）。顺带把统计页的分位数计算从 O(n log n) 的排序
  降为排序后 O(1) 取样（排序仍在，但不再对每个分位数各扫一次）。
- **等级判定前后端相差一个等号**（`overview.js` / `realtime.js` / `history.js` /
  `charts.js`）
  四个页面各写了一份 `gradeOf`，用 `ms <= 阈值`；后端 `gradeOf()` 用 `lat >= 阈值`。
  延迟恰好等于阈值时，卡片徽章显示「优秀」而后端给的是「良好」。
  统一收敛到 `format.js` 的 `gradeForLatency()`，以后端为准（也符合设置页自己的
  阈值描述：「延迟低于该值判定为优秀」是严格小于）。
- **设置页缺少「双栈」选项**（`settings.js`）
  `address_family` 的下拉只有 auto / ipv4 / ipv6，而 UCI 与后端都支持 `both`。
  补齐选项并在描述里写清它与 auto 的差异；同时修正速览条与概览页的双栈图标：
  `both` 此前会被画成「仅 IPv4」。

### 变更

- **环形缓冲裁剪改为两级阈值**（同上守护进程）
  原先每追加一行就检查，超过 `max_points` 就 `tail` 重写整个文件：缓冲区填满后
  **每一次采样**都要做一次 O(n) 读 + O(n) 写（默认 4320 点约 130 KB，
  10 秒间隔即每 10 秒整体搬运一遍；`max_points` 配到上限 200000 时单次约 6 MB）。
  现在超出软阈值（`max_points` 的 1.125 倍）才裁剪且一次裁回硬上限，重写频率
  降为约 1/540，代价是缓冲区峰值多占 12.5% 的 tmpfs。对外可见的上限语义不变。
- **历史读取不再 fork**（`luci.netmonitor` 的 `readTail()`）
  原先每个目标每次调用都要 fork 一个 sh 再 fork 一个 tail（20 个目标、2 秒刷新
  即每秒 10 次 fork），全部花在「取文件末尾几百行」上。改为 ucode 直接读取后
  自行截断；大文件先按字节粗裁（64 KB）再按行精裁，避免把 20 万行一次性切成
  二十万个字符串抬高 rpcd 的内存峰值。

### 新增

- `tests/test_frontend_guards.js`：前端防护与生命周期自检（79 条断言）。
  自带一套最小 DOM，零外部依赖、可离线运行。覆盖存储型 XSS 载荷、后端字符串
  数值归一化、布尔兼容、五个页面的轮询注销、图表实例表与请求竞态。
- `tests/check_ucode_syntax.sh`：ucode 插件语法的近似校验（用 node 解析）。
  ucode 语法错会让 rpcd 加载失败，表现为所有 RPC「对象不存在」而非编译错误，
  排查成本很高；CI 与开发机上通常没有 ucode 解释器，故用 node 兜底。

### 验证

| # | 验证项 | 结果 |
|---|---|---|
| 1 | 守护进程单元测试 | 136 通过 / 0 失败（原 101，新增 35） |
| 2 | 前端防护与生命周期 | 79 通过 / 0 失败（新增） |
| 3 | 图标与视图断言 | 437 通过 / 0 失败（不变） |
| 4 | ucode 语法近似校验 | 通过（新增） |
| 5 | 全部 14 个 JS 文件 `node --check` | 通过 |
| 6 | 翻译漂移审计 | 184 条，untranslated 0 |
| 7 | 测试可重复执行 | 守护进程测试连跑 5 次结果一致 |
| 8 | 守护进程集成冒烟测试 | 见下 |
| 9 | 反向验证（注入缺陷确认测试有效） | 见下 |

集成冒烟测试（用 `/lib/functions.sh` 替身喂配置，实跑守护进程 8~20 秒，
两个目标：可达的 `127.0.0.1` 与不可达的 `192.0.2.1`，并开启持久化）：

| 观察项 | 结果 |
|---|---|
| `targets.tsv` 字段 | 13 列，空字段为 `-` 占位 |
| 状态文件字段 | 9 列；成功目标延迟为实测值，失败目标为 `-`（**不是 0**） |
| 环形缓冲格式 | `ts \t lat \t ok \t eno`，多轮累计正常 |
| 统计段直方图 | 17 个桶，与 ucode 的 `EDGES` 一致 |
| 持久化产物 | `.agg` / `.last` 按预期落盘 |
| 临时目录隔离 | 仅 `tmp.<本实例 pid>`，启动时回收死进程遗留目录 |
| SIGHUP reload | 进程存活（原地重载，非重启），心跳继续更新 |
| SIGTERM 退出 | 进程退出、无残留 daemon / ping 进程、退出日志 **0 行噪声** |

反向验证（把修复回退后确认新增测试能捕获，避免「测试永远绿」）：

| 注入的缺陷 | 捕获结果 |
|---|---|
| 移除 overview 的轮询自注销 | 2 条断言失败，精确定位到 overview |
| `ui.el` 改用 `innerHTML` | 12 条断言失败，覆盖全部 6 个 XSS 载荷 |
| `--noproxy` 改回等号形式 | 3 条断言失败 |
| 移除双栈回退 | 4 条断言失败 |

**未完成的验证项**（本环境无 OpenWrt SDK 与实机，仅静态审查）：

- OpenWrt / ImmortalWrt SDK 实际构建（ipk / apk 两种格式）。
- 实机上 rpcd 加载 ucode 插件、procd 拉起守护进程后的端到端行为。
- `--noproxy=*` 在具体固件自带 curl 版本上的表现（本次按「所有版本都支持空格
  形式」修，空格形式是 curl 手册的规范写法，风险最低）。
- `pgrep` 兜底路径在实机 busybox 上的行为（`[n]` 自排除依赖 pgrep 的正则匹配）。

## [1.5.8] - 2026-10-10

### 文档

按仓库现状逐条校准文档，本版**无代码行为变更**。数字均经实测核验，不沿用旧值。

- **版本徽章**：`README.md` 顶部的版本徽章仍写着 `1.2.0`，与 `PKG_VERSION:=1.5.7`
  差了 5 个版本，是第一眼就会误导的门面。改为 `1.5.7`。
- **测试断言数**（实测）：

  | 位置 | 旧值 | 实测 | 说明 |
  |---|---|---|---|
  | 徽章 `tests-536 passing` | 536 | **538** | 437（图标）+ 101（守护进程） |
  | 目录树 / 运行说明 `test_netmon_daemon.sh` | 94 | **101** | 两处都写 |
  | 运行说明 `test_icons.js` | 442 | **437** | 与同文件目录树里的 437 自相矛盾 |

- **前端资源体积**：`152 KB` → **159 KB**（`htdocs/luci-static/resources/netmonitor`
  实测 163095 B）。`README.md` / `REFACTOR.md` / `Makefile` 三处同步；
  `Makefile` 里「style.css 58 KB」也按实测更新为 66.6 KB。
- **新增「前端模块职责边界」约定**（README 开发约定章 §2.1）：
  1.5.6 拆分后必须写清「新代码用哪个模块」，否则新提交会继续往 `common.js` 里堆。
  含一张职责对照表与两条硬约束（数据层不依赖展示层 / 组件层不发请求）。
- **`REFACTOR.md`**：删除指向 `probe/verify.js` 与 `probe/xss.js` 的命令 ——
  该目录已随重构删除，照做必然失败；改为当前实际的验证入口。
- **`CHANGELOG.md` 文件头**：修正对「README 第十二章」的失效引用（真实章节名为
  「🛠️ 关键开发约定与工业级避坑指南」，且编号并非第十二章）；补登记正文里实际在用的
  `验证` / `文档` / `撤回` 三类小节。
- **预览页启动路径**：`cd /workspace` 改为 `cd /workspace/luci-app-netmonitor`，
  并注明服务器根必须是仓库根（页面资源用绝对路径，根起错会全部 404）。
- **图标数量口径统一**：`icons.js` 导出 26 项，其中 `gradeColor` 是返回类名的辅助
  函数、真正产出 SVG 的是 24 个编号图标 + `dot`。改为写清构成，避免与
  「24 个动态图标」的表述打架。

### 修复

- 两处代码注释与事实不符：`common.js` 自称「使用 `Class.singleton`」（实际是
  `Class.extend`，而 README 开发约定明确禁止 `Class.singleton`）；`icons.js` 的
  `LABEL_ZH` 注释称「与 `common.js` 的 `BACKEND_MSG` 同理」，该表已在 1.5.6 迁至
  `format.js`。

## [1.5.7] - 2026-10-10

本版源自一次全仓冗余审查，处理其中**证据确凿、可静态验证**的部分。

### 移除

- **删除 `style.css` 中被取代的旧动画类 `nm-a-*`（11 个类 + 5 个孤儿 keyframes，共 76 行）**。
  图标动画实际使用的是 `nm-an-*`（`nm-an-dash` / `nm-an-pulse` / `nm-an-ring` /
  `nm-an-blink` / `nm-an-bar` / `nm-an-spin` / `nm-an-dash-rev`，共 7 个，定义在
  style.css 且被 JS 引用 46 次）。`nm-a-*` 是更早一版的命名，重构换名后
  整套遗留下来，**全仓零引用**。

  删除前逐条核对了 keyframes 的归属，避免误删仍在用的：

  | keyframes | 引用者 | 处理 |
  |---|---|---|
  | `nm-spin` / `nm-move` / `nm-vanish` / `nm-alarm` / `nm-wave` | **仅** `.nm-a-*` | 随类一并删除 |
  | `nm-pulse` | `.nm-an-pulse`、`.nm-svg-radar-*`、`.nm-led-center` | 保留 |
  | `nm-dash` | `.nm-an-dash`、`.nm-an-dash-rev` | 保留 |
  | `nm-ripple` | `.nm-led-ping-ring` | 保留 |
  | `nm-blink` | `.nm-an-blink` | 保留 |

  删除后校验：`nm-a-` 归零、`nm-an-` 7 条完整、在用的 keyframes 全部健在、大括号平衡。

### 修复

- **本地预览页（`tests/preview/index.html`）模块表缺 4 个模块，打开必然白屏**。
  预览页用自己的加载器按 `'require x as y'` 递归组装模块，
  而 `SOURCES` 表是**手工维护**的，`loadModule()` 遇到未登记模块直接
  `Promise.reject(new Error('未知模块: ' + name))` —— 漏一个就整页白屏。

  | 缺失模块 | 性质 |
  |---|---|
  | `netmonitor.ui` | **既存缺陷**：`common.js` 一直 require 它，而表中从未登记 |
  | `netmonitor.format` / `netmonitor.api` / `netmonitor.widgets` | 1.5.6 拆分引入 |

  已补齐，并在文件头注释里写明「漏一个就白屏」的约束。
  实测：无头 Chromium 加载预览页，渲染出 **31 个 SVG 图标节点 + 115 个卡片节点**，
  总览页数据完整（延迟 / 丢包 / 分区 / 目标卡全渲染），**零运行时错误**。

### 文档

- `README.md`：目录树补上 `format.js` / `api.js` / `widgets.js`，`common.js` 的
  描述由「RPC 数据格式化与异常处理中间层」改为「资源加载 + 向后兼容聚合转发」；
  图标数 24 → 26；测试断言数 442 → 437（均为实测值）。
- `REFACTOR.md`：`toNum` 归属改指 `format.js`；`confirmDialog` 现状更新为
  「兼容转发、零调用点」；变更文件清单补上拆分出的三个模块。
- `tests/preview/index.html`：去除「TDesign 重构预览」等过时文案（1.5.0 起已移除）。
- `CHANGELOG.md`：1.5.6 节里的模块行数由估算值改为实测值（156 / 214 / 344 / 247）。

### 审查中确认、但本次**未处理**的冗余

以下内容证据同样明确，但涉及行为变更或需要实机验证，留待后续单独处理，
此处登记以免遗失：

- **图标库 5 个导出零调用**：`health` / `liveBars` / `responsive` / `dot` / `iface`。
  这些并非「没用」，而是页面各有一份自绘替代（如 `overview.js` 的
  `buildHeroSvg()` / `buildLiveBarsSvg()`）。正确方向是**把自绘收敛回 icons.js**
  而不是删图标——与「图标必须始终能表达状态」的目标相悖，且 `test_icons.js`
  的 437 条断言依赖它们。
- **页面横向重复**：`makeSelect` 下拉工厂 ×4、`makeStripCard` 速览卡 ×3（其中两份
  逐字相同）、等级阈值判定 ×4（三份 md5 相同）、空状态/错误提示 ×8。
- **后端零调用**：`netmon-daemon.sh` 的 `zeros_hist()`、ucode 的 `fxInt()`。
  改动后端需实机验证，不在静态审查范围内处理。

## [1.5.6] - 2026-10-10

### 变更

- **`common.js` 按职责拆分为三个专职模块**（809 行 → 聚合层 156 行 + 三个专职模块）。
  此前 `common.js` 同时装着六类互不相干的职责，是典型的「上帝模块」：
  改任何一个格式化函数、任何一个 RPC 方法、任何一张卡片，都要动同一个文件，
  也无法单独测试。现按职责边界拆开：

  | 模块 | 职责 | 依赖 | 行数 |
  |---|---|---|---|
  | `format.js` | 数值→文本、状态→类名/文案、后端报错→可翻译文案 | **无**（纯函数，不碰 DOM） | 214 |
  | `api.js` | RPC 调用、字符串数值归一化、UCI 读改写与提交 | rpc / uci / format | 344 |
  | `widgets.js` | 目标卡 / KPI 卡 / 图标卡 / 横幅 / 迷你曲线 / 通知 | ui / icons / format | 247 |
  | `common.js` | 资源加载（样式表注入、i18n）+ **向后兼容转发** | 上述三者 + icons + ui | 156 |

  依赖方向严格单向，**无环**：

  ```
  view/*.js → common ┬→ widgets → {ui, icons, format}
                     ├→ api     → {rpc, uci, format}
                     ├→ chart
                     └→ icons / ui
  ```

  两条硬约束写进了各文件的头部注释：
  - **数据层不依赖展示层**：`api.js` 不许 require `ui` / `icons`，
    否则会出现「为了拿一个 `percent()` 而把图标库拖进来」的反向耦合；
  - **业务组件层不发请求**：`widgets.js` 只负责把数据画成 DOM。

  本次为**渐进式拆分**：`common.*` 的 33 项历史导出逐项转发到新模块，
  既有页面零改动；新代码请直接 require 专职模块。

### 移除

- **删除 `common.palette`**（配色双真源）。
  它与 `chart.js` 里的 `PALETTE` 是**逐字节相同**的两份副本 —— 改一处漏
  另一处就会让图例与曲线配色错位。现统一取 `chart.palette`。
  这是本次唯一的破坏性改动，涉及 3 处调用（charts.js 两处、history.js 一处），
  且这两页本就已 require `chart`，无需经由 common 再绕一层
  （保留转发反而会让**所有**页面都多加载一个图表模块）。

- **删除 `common.confirmDialog` 的实现**（死代码 + 双实现）。
  它与 `ui.confirm` 是两套确认框；全仓检索确认 `confirmDialog` **零调用点**
  （页面一律用 `common.ui.confirm`）。导出名保留并直接指向 `ui.confirm`，
  消除双实现，老代码若引用也不会报错。

### 修复

- **`po/gen_po.py` 的后端报错映射表解析指向已失效的文件**。
  该脚本硬编码从 `common.js` 解析 `BACKEND_MSG` / `BACKEND_MSG_ARG`
  （这些文案以变量形式传给 `_()`，正则抓不到字面量，必须解析映射表）。
  拆分后映射表搬到了 `format.js`，若不改，全部后端报错文案会静默退出 po，
  运行时 `_()` 查表落空、直接回落英文。现改为解析 `format.js`。
  修复后自检：`strings: 184, untranslated: 0`（较拆分前少 1 条，
  是 1.5.5 把 `dot()` 的 `_('Status')` 改为中文直出的预期结果）。

### 验证

- 模块导出完整性：view 层用到 `common.*` 20 项、`icons.*` 19 项、`chart.*` 2 项，**零缺失**；
  33 项历史导出**全部保留**，且转发为同一引用（`common.el === widgets.el`），非副本。
- 依赖图静态解析：**无循环依赖**，`format.js` 为零依赖叶子节点。
- 运行时冒烟：`targetCard` / `kpiCard` / `iconCard` / `banner` / `sparkline` 正常产出；
  `numify.status()` 仍把后端字符串 `"26.510000000000002"` 正确转回数值 `26.51`。
- `node tests/test_icons.js`：437 通过 / 0 失败；全部 JS 文件 `node --check` 通过。

## [1.5.5] - 2026-10-10

### 变更

- **动态 SVG 图标加兜底色：样式表没加载也能看见、也能表达状态**。
  这是本版最重要的一项。图标的颜色此前**完全**依赖 `style.css` 的
  `.nm-str-*` / `.nm-fill-*`，而该样式表是**运行时由 JS 注入**的
  （`common.css()` 动态插 `<link>`）。一旦注入失败、被 CSP 拦下、
  或样式表还没加载完图标就已经渲染，SVG 的 `stroke` / `fill` 会落到
  默认值 `none` —— 整片图标直接隐形，状态信息全丢。

  现在在 `<svg>` 根元素上写 `stroke="currentColor" fill="currentColor"`
  作兜底。这两条是 **presentation attribute**，优先级低于 CSS 规则，
  因此样式表正常时配色照旧、兜底不生效；只有样式表缺席时才接管：

  | 场景 | 改前 | 改后 |
  |---|---|---|
  | 样式表正常加载 | 分级配色 | 分级配色（不变） |
  | 样式表未加载 / 被拦 | 全隐形（非背景像素 0.35%） | 单色可见（非背景像素 4.42%） |

  （上表数值为无头浏览器截图的实测非背景像素占比；对照组「样式表正常」
  为 3.31%，可见兜底态与正常态的可辨识度处于同一量级。）

  `currentColor` 取自父级文字色（`.nm-root` 的 `--nm-fg`），明暗主题自动跟随，
  因此兜底态不会出现「白底白图标」。另外补了
  `.nm-svg [class*="nm-fill-"] { stroke: none; }`：填充类图形不该继承描边兜底，
  否则实心圆点会多出一圈轮廓。

- **图标无障碍标签全量汉化**。
  此前 `aria-label` 直接写源码标识符（`'health-ok'`、`'service-running'`、
  `'iface-up'`…），读屏念出来的是一串英文连字符。现新增 `LABEL_ZH` 映射表，
  导出前统一转成人话，共覆盖 32 个标签：

  | 标识符 | 读屏实际念出 |
  |---|---|
  | `health-ok` / `health-warning` / `health-critical` / `health-unknown` | 网络正常 / 网络告警 / 网络严重故障 / 状态未知 |
  | `service-running` / `service-stopped` | 服务运行中 / 服务已停止 |
  | `iface-up` / `iface-down` | 接口已连接 / 接口未连接 |
  | `alert` / `no-alert` | 有告警 / 无告警 |
  | `loss` / `no-loss` | 存在丢包 / 无丢包 |
  | `dns-error` | DNS 解析失败（技术术语保留） |

  映射表集中一处，新增图标时登记一行即可，不会出现「同一个图标两处两种叫法」。

- **插件不再自写背景色板，底色交给主题**。
  容器类（卡片 / 徽标 / 标签 / 表头 / 提示条 / 图表框 / 图标盒等约 20 处）
  的背景统一改为 `transparent`，由主题自己的底色承载；变量改为 CSS 系统色
  关键字兜底（`Canvas` / `CanvasText` / `GrayText`），主题没给变量时也不会
  塌成黑块或白块。

  交互反馈（表格行 hover、按钮 hover / active）不再用固定灰阶，改由
  `color-mix(in srgb, var(--nm-fg) 6%/7%/13%, transparent)` 从当前文字色推导，
  明暗主题下都成立。弹窗 / 对话框底色保留 `var(--nm-bg)` —— 它们必须不透明，
  否则会与背后的页面内容叠字。

### 修复

- **`service()` 把「已停止」判成「运行中」**。
  旧实现是 `var on = !!state`，对布尔入参没问题，但后端一旦回字符串
  （`'stopped'` / `'error'`），非空字符串会被 `!!` 一律判成 `true` ——
  已停止的服务被画成绿色运行中，图形、配色、`aria-label` 三处同时错。
  总览页正是把 `d.running` 原值直接传进来的，命中这条路径。
  现改为显式列出「停止类」取值（`stopped` / `stop` / `down` / `error` /
  `inactive` / `disabled` / `offline` / `''` / `'0'` / `'false'`），
  布尔与字符串两种入参都判得对。

## [1.5.4] - 2026-10-10

### 变更

- **开关控件重写样式，并加固为「不被主题覆盖」**。
  开关仍是原生 checkbox + 纯 CSS 滑块（设置页 / 目标表格 / 窄屏卡片 / 编辑弹窗共用），
  本版把外观与防覆盖一起重做：

  | 防线 | 做法 | 针对的实测/常见问题 |
  |---|---|---|
  | 特异性 | 选择器统一为 `.nm-root input[type="checkbox"].nm-switch`（0,3,1） | Aurora 主题 `input[type=checkbox]{width:calc(var(--spacing)*4)}` 曾把 44x24 压成 16x16，滑块溢出、开关失效 |
  | `!important` | 尺寸 / 外观 / 轨道底色 / 滑块位移全部加 `!important` | 对抗主题同样带 `!important` 的规则；本样式表由 JS 注入 head 末尾，同级后来者胜 |
  | 清零 | 组合选择器把 `::after`（主题画的勾）、`background-image`（svg 勾）、`border` / `outline` 一律归零 | 只在特定主题下才暴露的「开关外多一个勾 / 多一圈边框」 |

  视觉与交互一并精修：
  - 尺寸改由变量集中管理（`--nm-switch-w/h/knob/pad`，46x26 轨道 + 22px 滑块），
    行程改为 `calc(轨道 - 滑块 - 2*内边距)` 推导，不再硬编码 20px；
  - 新增 hover 轨道加深、`:active` 滑块微增宽、`:disabled` 降透明度等状态；
  - 轨道加 1px 内描边，弱配色下轮廓更清晰；过渡统一 0.18s；
  - 补 `:focus-visible` 焦点环（上方清零把 outline 归零了，键盘可达性不能丢）；
  - 新增 `prefers-reduced-motion` 与 `forced-colors: active`（高对比度）适配。

### 撤回

- **撤回 1.5.3 引入的「设置页动作栏吸底」（`position: sticky`）**。
  吸底栏长期浮在内容之上，会与主题自带浮层、以及 LuCI 应用配置时的官方弹层
  争夺视觉焦点；该改动未经实机验证，收益（少滚一次）抵不上不确定性。
  动作栏回到常规文档流的页面末尾，层级问题随之消失（原 `z-index`
  讨论一并作废）。

## [1.5.3] - 2026-10-10

### 变更

- **总览页底部栏重排**：服务状态行与「启动 / 停止 / 重启」操作行合并为
  同一弹性行（宽屏状态居左、操作靠右，窄屏自动折行），
  替代此前垂直堆叠的两行，减少一屏占用；
  相应内联样式收编为 `.nm-foot-bar / .nm-foot-status /
  .nm-foot-livebars / .nm-foot-actions` 类。

- **设置页动作栏吸底**：`.nm-action-bar-glass` 改为 `position: sticky`
  悬浮在视口底部（附投影与毛玻璃背景），长表单改动后无需滚到页底
  即可「保存更改 / 放弃修改」，状态胶囊始终可见。

### 修复

- **补齐界面残留英文**  - **设置页动作栏层级收敛**：动作栏不设 `z-index`（此前为 5）。取证 LuCI master `ui.js`：「保存并应用」入口是**顶部** `#indicators` 的
    Unsaved Changes 指示器、点击后走 `showModal()`，页面底部并无原生固定栏；唯一会叠在一起的是官方
    modal / alert-message 浮层（应用配置时的「正在应用配置更改…」）。该浮层按 DOM 顺序追加在 body 末尾，
    与 sticky 元素同属根层叠上下文且同为 `z-index:auto`，按「后来居上」绘制在上方；本栏保持 auto 即不会遮挡，
    若把 z-index 调高反而会压住官方浮层。已核对 `.nm-root` / `.nm-page` 不含 transform / filter / opacity 等
    会创建层叠上下文的属性。

（专业术语 IPv4 / IPv6 / P95 / TCP 等保持原样）：
  - 弹窗关闭按钮的 `aria-label` 由硬编码 `Close` 改走 i18n（`_('Close')`，
    po 新增 `Close -> 关闭`，已核对核心语言包无同名冲突）；
  - 实时监控页 4 处英文 msgid（`Resume` / `No matching targets` /
    `Status`）改为与本页一致的中文写法；
  - 设置页速览条 2 处英文 msgid（`UI refresh interval` /
    `Independent from the probe interval`）改为中文写法，与本页其余文案统一；
  - 重新生成 po/pot（188 -> 185 条），`gen_po.py` 全部通过、零未翻译。

## [1.5.2] - 2026-10-10

### 修复

- **区域页「延迟对比」曲线整条不可见（图表空白）**。
  该页的分区平均曲线在聚合时对后端返回值做累加，
  而 `fx()` 自 1.5.0 起把浮点字段以**字符串**返回 —— JS 的 `+` 对字符串
  是拼接而非相加：
  ```
  sum += "18.96"   ->  0 + "18.96" = "018.96"
  sum += "25.3"    ->  "018.9625.3"
  sum / cnt        ->  "018.9625.3" / 3 = NaN
  ```
  于是所有采样点的 Y 坐标都成了 NaN，生成的 path 是
  `M42.0 NaN L61.4 NaN L80.8 NaN ...` —— 曲线元素存在、但一个点都画不出来；
  Y 轴也因取不到最大值而退化成默认的 0~10，实际延迟 20~180 ms 全部落在图外。
  同一原因还让「延迟曲线」页的「当前」摘要卡显示成「—」（NaN）。

  复现关键：`/`、`*`、`-` 的隐式类型转换是正确的，**只有累加会踩这个坑**，
  因此该问题只在少数位置暴露、不易一眼看出。

  修复：在 RPC 出口统一做数值归一化（`common.js` 新增
  `numifyHistory` / `numifyStatus` / `numifyStats`），`get_history` /
  `get_status` / `get_statistics` 的浮点字段一律转成 number，
  所有消费方都拿到数值，不必每个调用点自己记得 `parseFloat`。

  首次修复时 `FLOAT_KEYS` 漏掉了曲线点位的延迟键 `l`（与目标当前延迟
  `latency` 是两个不同的键），曲线仍为 NaN；已补上并回归验证。

### 变更

- **出厂默认启用全部四个示例目标**（此前只启用 `baidu`）。
  出厂配置只启用 1 个国内目标时，区域页的「区域延迟对比」只能画出一条曲线，
  「对比」这一功能实际上看不到效果。现在默认启用：
  | 目标 | 地址 | 区域 |
  |---|---|---|
  | Baidu | www.baidu.com | 国内 |
  | AliDNS | 223.5.5.5 | 国内 |
  | Cloudflare | 1.0.0.1 | 国外 |
  | GoogleDNS | 8.8.8.8 | 国外 |
  装完即可看到国内 / 国外两条对比曲线。不需要的目标可在目标管理页停用，
  停用后既不发包也不进入曲线。
  同步更新了 `root/etc/uci-defaults/luci-app-netmonitor`（配置缺失时的补齐路径）。

- **Cloudflare 探测地址由 `1.1.1.1` 改为 `1.0.0.1`**。
  `1.0.0.1` 是 Cloudflare 的同一组任播地址，在国内网络下 ICMP 可达性更稳定
  （实测 `1.1.1.1` 常被丢弃、`1.0.0.1` 正常回包）。

  注意：这两项只影响**新安装**的默认值。OpenWrt 的包管理器在升级时保留
  `/etc/config/netmonitor`，已有安装不会被覆盖 —— 需要生效请在目标管理页
  自行启用，或删除该配置文件后重装。

### 验证

- **曲线修复**：「延迟曲线」页的「当前」摘要卡由「— ms」恢复为实测值
  （如 74.5 ms），Y 轴由退化的 0~10 恢复为 0~250；区域页 Y 轴恢复 0~200，
  两条曲线 path 中均无 NaN，图例与曲线颜色一致。
- **默认配置**：部署后守护进程生效清单为 4 个目标（2 国内 + 2 国外），
  四个目标均有回包（实测 27.7 / 23.4 / 247.5 / 53.8 ms）；区域页在默认配置下
  即渲染两条曲线（国内 ~25 ms 平稳、国外随目标波动）。
- **整体回归**：七个页面全部无异常值（无 NaN / undefined / 「— ms」占位），
  0 JS 错误。


## [1.5.1] - 2026-10-10

承接 1.5.0 的组件层重构，修复重构后暴露的一批**视觉与交互缺陷**。
以下每条都以实机 `getComputedStyle` / `getBoundingClientRect` 实测确认，
而非目测。

### 修复

- **危险按钮与普通按钮无法区分（删除按钮显示为蓝色）**。
  `.nm-btn-danger` 与 `.nm-btn-text` 同为单类选择器（优先级 0,1,0），
  谁写在样式表后面谁生效；文本变体为去掉边框底色必须声明 color，
  于是「危险 + 文本」按钮的颜色被覆盖。实测目标管理页的「删除」渲染为
  `rgb(47,111,237)`（与「编辑 / 复制」相同的强调蓝），而不是警示红
  `rgb(207,68,55)` —— 危险操作在视觉上完全无法与普通操作区分。
  修复：新增 `.nm-btn-danger.nm-btn-text` 双类规则（优先级 0,2,0），
  与书写顺序解耦；同时删除样式表中重复定义的第二份 `.nm-btn` 规则块
  （同一类被定义两次是这类问题的温床）。

- **图表页目标胶囊四个全部长得一样，无法分辨选中状态与目标身份**。
  从 TDesign 的 `t-tag` 迁移到原生 `<button>` 时只保留了布局样式，
  漏掉了状态与圆点规则，实测：
  `· .nm-chip-dot` 无任何规则 → `getBoundingClientRect()` 为 **0×0**，
  圆点完全不可见；
  `· .is-on / .is-off` 无规则 → 选中与未选中渲染结果完全相同。
  修复：补齐 `.nm-chip-tag` 完整样式、`.nm-chip-dot` 尺寸（9×9 圆形）、
  以及 `.is-on`（目标色边框 + 同色淡底 + 同色文字）与
  `.is-off`（置灰 + 圆点去色）两个状态；目标色由 `charts.js` 通过
  `--nm-chip-color` 注入，与折线、图例同源，三处不会漂移。

- **实时页状态指示列渲染为空（四个 LED 全部不可见）**。
  `.nm-led-box` / `.nm-led-center` / `.nm-led-ping-ring` 及
  `nm-led-off|good|warn|bad` 共 7 个类**从 v1.4.2 起就没有任何样式规则**，
  实测 `.nm-led-box` 高 0、`.nm-led-center` 为 0×0 且背景透明。
  修复：补齐 LED 样式，配色沿用全局等级体系，呼吸与扩散直接复用既有的
  `@keyframes nm-pulse-soft` / `nm-ripple`，不新增动画定义；停用目标
  静止不呼吸（闪烁会让人误以为该目标仍在被探测），并遵循
  `prefers-reduced-motion`。

- **开关控件被主题样式压成 16×16 蓝点**。
  LuCI 主题（Aurora `main.css`）中的
  `input[type="radio"], input[type="checkbox"] { width: calc(var(--spacing)*4) }`
  优先级为 0,1,1，高于单类选择器 `.nm-switch` 的 0,1,0，因此主题胜出，
  把开关从 44×24 压到 16×16；而圆角与底色仍由本项目规则生效（主题未定义
  这两项），最终渲染成一个 16px 蓝色圆点，20×20 的白色滑块 `::before`
  溢出容器。修复：选择器改为 `input[type="checkbox"].nm-switch`
  （优先级 0,2,1），稳定胜出。

- **实时页与设置页首次加载拿不到数据**。
  自注销逻辑（`poll.remove`）在首次同步调用时误触发：那时 LuCI 尚未把
  `root` 挂到文档，`root.isConnected` 为 false，被当作「页面已卸载」而
  立刻短路返回，`latest` 永远为 null —— 实时页表格与卡片流整片空白
  （实测页面文本长度仅 79，修复后 419）。修复：增加 `firstRun` 标记，
  只在**轮询调用**时才据 `isConnected` 判定卸载。

- **后端聚合值恒为 0**。`fx()` 改为返回格式化字符串后，`statOf()` 的
  返回值被上层拿去做算术累加（`agg.lat_sum += st.latency`），而 ucode 的
  `string += number` 会静默得 0，导致 `overall.current` / `regions.avg`
  恒为 `"0.00"`。修复：新增 `fxNum()` 返回**数值**供内部聚合，
  `statOf()` 改用 `fxNum()`；格式化统一推迟到 JSON 输出边界
  （`get_status` 的逐目标字段、`get_history` 的 summary 与 points）。

- **补齐两处从未定义的样式类**：`.nm-txt-sub`（表格次要文本）、
  `.nm-svg-soft-pulse`（区域页图标呼吸）。
  另移除 `ui.js` 中创建后从未挂载的死代码 `nm-dlg-wrap`。

### 安全

- 无新增安全问题。1.5.0 的 XSS 修复继续有效。


## [1.5.0] - 2026-10-10

### 移除

- **移除 TDesign Web Components 依赖，前端资源从 7.4 MB 降到 152 KB**。
  本项目此前随包分发 TDesign UMD 构建（`tdesign.min.js`，7.3 MB），但实际只用到
  `t-button` / `t-tag` / `t-dialog` / `t-alert` 四个组件。改为自建的原生组件层
  `htdocs/luci-static/resources/netmonitor/ui.js`（原生 DOM 实现，无第三方依赖），
  删除整个 `htdocs/luci-static/resources/netmonitor/tdesign/` 目录。
  代价是每个标签页不再需要重新解析 7.3 MB UMD，低端 CPU 上首屏不再卡顿。
- **`tdesign/` 目录整体删除**。随包的 `tdesign.css` 是一份**残缺的组件样式表**：
  578 条 `--td-*` CSS 变量齐全，但 `dialog` 相关规则一条都没有（实测
  `grep -c dialog` = 0，规则总数仅 71），实质上只是一份变量表。

### 修复

- **目标管理页「编辑」功能完全失效（最严重）**。实机抓 DOM 证据：
  `t-dialog` 宿主元素 `getBoundingClientRect()` 为 `{x:0, y:900, w:1430, h:0}`，
  shadow 根容器 `display:none`，容器类名停在 `t-dialog__mask-web-zoom-leave-active`
  —— 组件处于关闭动画的离开态，`visible = true` 根本没触发进入动画，点击编辑后
  界面毫无反应。根因即上一条的残缺样式表：`.t-dialog__ctx` 拿不到任何 `display`
  规则，组件永久隐藏。修复：随 TDesign 一并移除，改用 `ui.dialog()`（class 驱动
  显示状态）。修复后同位置实测 `{x:435, y:24, w:560, h:852}`、`display:flex`、
  `elementFromPoint` 命中链为 `div.nm-dlg-head → div.nm-dlg → div.nm-root`。
- **存储型 XSS**。目标名 / 地址 / 标签 / 备注等用户可控字段直接拼接进 `innerHTML`，
  后端仅校验长度与字符集，`<img src=x onerror=alert(1)>` 可完整落进
  `/etc/config/netmonitor` 并在每个访问该页的管理员会话中执行（LuCI 会话等价于 root）。
  原有转义策略亦不自洽：`common.targetCard` 对 `name` 做了不完整的
  `.replace(/[<>&]/g,'')`，同一函数里紧邻的 `host`、`label` 却完全没转义。
  修复：`common.el()` 第三个参数语义改为**纯文本**（`textContent`），
  需要 HTML 时必须显式调用 `common.elHtml()`；SVG 片段走 `svgBox()`
  （内容来自内置的 `icons.js` / `chart.js`，不含用户输入）。
- **后端浮点精度尾数**。`get_status` 等接口返回 `26.510000000000002` 这类带尾数的值。
  根因不是本代码的浮点误差，而是 **ucode/blobmsg 序列化层的固有限制**——对 double
  一律以 17 位有效数字输出，实测连字面量 `26.51` 都会被展开成 `26.510000000000002`，
  算式层面无法消除。修复：`fx()` 改为返回 `sprintf()` 格式化的字符串，精度在服务端
  固化；前端新增 `common.toNum()` 统一转数值后再做算术与比较。
- **批量操作整批失败**。`checked` 对象从不剪枝，删除一个已勾选的目标后残留「幽灵 id」，
  导致 `selectedIds()` 数量超出实际、全选框三态彻底失真，且 `batch_targets` 收到
  不存在的 id 后整批报错，一条都改不了且界面无任何提示。修复：`renderList()`
  按当前列表重建 `checked`。
- **负数可绕过校验写入配置**。`<input type=number min=0>` 的 `min` 只是表单校验提示，
  用户键入 `-5` 不会被拦下；原代码 `parseInt(v) || 0` 对负数无效，负数原样提交。
  `tcp_port` 做了钳位而 `interval` / `timeout` 漏了。修复：新增
  `intOf(input, min, max)` 统一解析并夹取范围。
- **SPA 路由切换导致弹窗与轮询泄漏**。弹窗挂在 `document.body` 上，而 LuCI 的 SPA
  路由切换只替换 view 容器、不碰 body：开着弹窗点侧边栏导航，旧弹窗的遮罩与
  document 级事件拦截全部留存，新页面被完全盖住，只能刷 F5。`settings.js` 的
  `poll.add(refreshSvc, 10)` 同理——LuCI 不在路由切换时清理 poll 队列，
  `refreshSvc` 是 `render()` 内的闭包，切页后无人能引用它、永远无法 `poll.remove`，
  访问 N 次就有 N 个 10 秒轮询并发打 rpcd。修复：弹窗改为挂载到页面 `root`
  （随路由销毁）；轮询回调首行判断 `root.isConnected`，失联即自我注销。
- **禁用状态显示错误**。`sw.checked = !!t.enabled` 在后端返回字符串 `'0'` 时
  （`!!'0' === true`）会把已禁用目标显示为「已启用」，且表格流与卡片流同时回弹。
  修复：新增 `boolOf(v)` 统一判定真值。
- **快速连点导致状态错乱**。启用开关的 change 回调直接发请求，无 in-flight 标志
  也不禁用控件；用户在响应返回前再次点击会发出两个 `enabled` 相反的请求，
  响应顺序不保证与点击顺序一致，最终状态由后到的响应决定。修复：请求期间禁用自身。

### 变更

- **`common.el()` 第三个参数语义变更**：由 HTML 片段（`innerHTML`）改为纯文本
  （`textContent`）。这是修复 XSS 的根本手段，属**行为变更**：依赖它渲染标记的
  调用点已改为显式 `common.elHtml()`。
- **`common.confirmDialog()` 不再返回 Promise**。此前返回 `Promise<boolean>`，
  现改为同步调用，副作用放在 `ui.confirm({ onOk })` 回调内
  （`onOk` 仅在用户点确认时触发，取消 / ESC / 点遮罩均不触发）。
- **`common.trapFocus()` 已移除**，焦点陷阱与 ESC 处理内置于 `ui.dialog()`。
- **`common.tdesign()` 已移除**，UI 组件统一走 `common.ui.*`。
- **Makefile 恢复 JS/CSS 压缩**（`LUCI_MINIFY_JS` / `LUCI_MINIFY_CSS` 由 `0` 改为 `1`）。
  此前必须关掉，是因为 jsmin 处理 7 MB 的 TDesign UMD 会从语句中间切断
  （28 行压成 3 行、删掉 691636 字节），产出语法错误的文件。移除该依赖后前端全部是
  自有源码（约 150 KB），压缩无风险。

### 新增

- **`htdocs/luci-static/resources/netmonitor/ui.js`** —— 原生 UI 组件层：
  `button()` / `iconButton()` / `chip()` / `alert()` / `dialog()` / `confirm()` /
  `setDisabled()`。按钮工厂统一处理「请求期间禁用、失败提示、结束解禁」，
  此前这份逻辑在三个页面各写一遍。
- **`REFACTOR.md`** —— 本次重构的变更说明、根因分析与实机验证记录。

### 安全

- 修复存储型 XSS（详见「修复」一节）。实机验证：注入
  `<img src=x onerror=alert(1)>` 后，页面渲染出 0 个 `img` 元素、原文以文本形式
  可见、`alert` 未触发。


## [1.4.2] - 2026-10-02

### 修复

- **CI「产物完整性护栏」把「容器缺 node」误判成「JS 被压缩破坏」**。
  护栏步骤（`.github/workflows/build.yml` 的 *Verify payload integrity against
  source*）用 `node --check` 校验打包产物里的每个 `.js` 文件，但 `openwrt/sdk`
  容器默认不装 node，命令以 `node: not found`（exit 127）退出，护栏随即把第一个
  被检文件（`netmonitor/chart.js`）误报为 `INVALID JAVASCRIPT in payload` 并终止
  构建——实际上 chart.js 与源码逐字节一致、语法完全合法。修复：护栏开头检测
  `node` 是否存在，缺则直接从 nodejs.org 下载官方静态二进制放入
  `/usr/local/bin`（架构按 `uname -m` 映射，Alpine/musl 基座自动改用 musl 构建），
  再执行校验。不用系统包管理器补装：SDK 容器的 Debian 11 (bullseye) 基座
  2026-08 已 EOL，软件源随之 404（1.4.1 CI 实测 `apt-get install nodejs` 报
  `Unable to fetch some archives`，exit 100）；且即便源可用，装上的也是 node 12，
  太老、`node --check` 认不得本项目前端用的现代 JS 语法，仍会误报。下载方案与
  系统包源解耦后，护栏恢复对 jsmin 类破坏的真实检出能力。
- **TDesign 表单控件在受控模式下交互失效（开关 / 下拉 / 输入）**。基于 Omi 框架的
  `t-switch` / `t-select` / `t-input` / `t-input-number` 在受控模式（通过 value
  属性赋值）下实测：开关点击后状态不切换（`innerChecked` 未随 `receiveProps` 同步）、
  下拉菜单无法打开（`state.innerPopupVisible` 未正确初始化、合成事件无法穿透
  shadow DOM），七个视图页上的开关按钮与下拉菜单因此无法正常使用。修复：全部改为
  原生 HTML 控件（`checkbox` / `select` / `number` / `text`），样式保留 TDesign
  观感（`.nm-switch` 纯 CSS 滑块、`.nm-select` / `.nm-input` / `.nm-num-input`
  统一样式），交互由浏览器原生保证，兼容 LuCI 全部目标浏览器。改造范围：
  设置页（已先行）、目标管理页（表格 / 卡片启用开关、编辑弹窗表单）、实时页
  （区域 / 状态筛选、关键字搜索）、延迟曲线页（时间范围、快捷筛选）、区域页
  （时间范围）、历史页（时间范围 / 区域 / 目标筛选）。`t-dialog` / `t-button` /
  `t-tag` / `t-alert` 等展示与动作组件不受受控模式缺陷影响，保留使用。
- **配置页在取不到后端配置时静默渲染空白表单 / 整页加载失败，用户无从判断原因**。
  `get_config` 的 RPC 一旦拿不到完整配置（rpcd 缓存旧 ucode、会话 ACL 未刷新、
  浏览器缓存旧页面、ubus 对象未注册 都会造成），旧版设置页只有两种表现：返回空对象
  时渲染一张所有控件为空的表单，或调用被拒时 `Promise.all` 整体失败、LuCI 直接显示
  「加载失败」——用户既看不到值也看不到原因。修复：① `render()` 顶部加诊断判断，
  当 26 个全局配置键一个都不在时显示横幅「无法从后端读取配置（RPC 调用失败或返回
  为空），请重启 rpcd 后重新登录 LuCI，并执行 `ubus call luci.netmonitor get_config`
  检查后端」，并给出可操作的排查路径；该判断必须放在 `default_proto` /
  `default_tcp_port` 兜底赋值**之前**，否则兜底会往空对象写入键、导致 `some()` 误判
  配置非空。② `load()` 里 `getConfig().catch()` 降级为 `null`，使 RPC 拒绝时页面照常
  渲染出表单与诊断横幅，而不是整页加载失败。验证：JSDOM 模拟环境三种场景全部通过——
  RPC 返回完整配置（26 控件正确填充、无横幅）/ 返回空对象（26 控件渲染 + 横幅）/
  RPC 直接拒绝（26 控件渲染 + 横幅，load 不再 reject）。


## [1.4.1] - 2026-10-03

### 修复

- **TDesign 组件库在打包时被压坏，1.4.0 的组件体系实际不生效**。1.4.0 引入的
  `tdesign.min.js`（7 MB 第三方 UMD bundle）经 `jsmin` 压缩后被破坏：文件从
  28 行压成 3 行、删掉 691636 字节，删除点落在语句中间
  （`var fu=...self:{};` 与紧随的 `!function(e){if(!e.WeakMap){` 之间），
  产出的文件 `node --check` 直接报 `SyntaxError`，浏览器报
  `missing ) after argument list`，`window.TDesign` 未定义。
  现象极具迷惑性：页面框架、响应式布局、动态 SVG 动效全部正常，
  DOM 里 `t-button` / `t-tag` / `t-switch` 与 `.nm-tcard` 计数也都非零，
  但那只是**未升级的自定义标签**，无样式、无行为——组件体系等于没装。
  修复：`Makefile` 在 `include luci.mk` 之前显式 `LUCI_MINIFY_JS:=0` 与
  `LUCI_MINIFY_CSS:=0`。luci.mk 里是 `?=` 而非 `:=`，故可被覆盖；
  位置必须在 include 之前（`JsMin` / `CssTidy` 宏在 include 时展开）。
  验证：把仓库源文件直接放上设备后 `window.TDesign` 立即为 true，七页无 JS 错误。


## [1.4.0] - 2026-10-03

### 新增

- **TDesign Web Components 组件库本地化**。`tdesign.min.js`（UMD）与
  `tdesign.css` 随 ipk 包以静态资源分发（`htdocs/luci-static/resources/netmonitor/tdesign/`），
  由 `common.tdesign()` 动态注入，无外网 CDN 依赖，低端路由器离线可用；
  组件只注册一次，失败时可降级提示，不影响既有数据链路。

### 变更

- **全量重构 UI 为 TDesign 组件体系**。七个视图页（Overview / Realtime /
  Charts / Regions / History / Targets / Settings）的工具栏、卡片、按钮、
  标签、开关、弹窗与表单控件全面替换为 TDesign 组件
  （`t-card` / `t-button` / `t-alert` / `t-tag` / `t-switch` / `t-dialog` /
  `t-input` / `t-input-number` / `t-select` / `t-notification` 等），
  移除此前自研的毛玻璃玻璃态样式；TDesign 主题变量经
  `style.css` 映射到 LuCI 主题变量（`--nm-accent` → `--td-brand-color` 等），
  保持与既有主题及暗色模式兼容。**自研动态 SVG 动效与图表渲染逻辑全部保留**：
  状态仪表、实时采样声波、环形弧长等动效由真实测量值驱动，TDesign 图标无法
  表达此类状态化动效，因此两类视觉体系按职责分工共存。
- **UI 布局与排版适配 PC + 移动端**。全页面统一响应式断点
  （手机 ≤640px / 平板 ≤1100px / 桌面 ≥1101px）：指标类卡片栅格按断点显式
  定列数（桌面 3 列 / 平板 2 列 / 手机 2 列），手机端不再一行只放一张卡片，
  下拉距离大幅缩短；目标卡片、明细表等大卡片保持单列，避免横向溢出。
- **设置页与 OpenWrt 原生「保存并应用」对齐**。移除页面底部悬浮操作栏，
  改为页内卡片，保存逻辑统一走 UCI 会话暂存（`uci.set/unset/save`），
  由系统原生按钮 `ui.changes.apply()` 统一提交，不再重复实现落盘与
  服务重载；新增「已暂存，待应用」状态提示，并同步提供「放弃修改」
  撤回会话改动。
- **延迟曲线图清晰度优化**。去掉 `clientWidth` 的 320px 下限，viewBox 与
  容器 1:1 渲染，手机端曲线与文字不再被等比压缩；轴标签字号与透明度、
  网格线、曲线线宽（2.2px）、当前值圆点与悬停游标均做了加大 / 提亮处理。
- **regions 页面桌面端收敛**。国内 / 国外区域卡片限制最大宽度
  （340–520px）并居中，不再在宽屏上拉满全宽；hero 展台内边距、图标
  尺寸（64px）与平均延迟字号（1.55rem）相应收敛，明细指标矩阵改为
  2 列布局，窄屏下 6 项指标排 3 行更均衡。
- **卡片内排版与表单控件对齐优化**。卡片容器统一改为 `.nm-tcard`
  （普通 div 复刻 TDesign 卡片视觉，避免 t-card shadow DOM 克隆导致
  内部布局样式失效）；工具栏筛选字段（区域 / 状态 / 搜索）改为 flex
  等宽铺排，宽度不再由 label 文本长度决定；设置页右侧控件区统一为
  210px 定宽，下拉 / 文本输入占满控制区、数字输入保持 132px 紧凑
  步进宽度，所有控件右缘对齐；明细表数值列（延迟 / 丢包 / 在线率 /
  连续失败等）统一右对齐，便于同列个位对齐与快速比对。

### 修复

- **触控目标过小**。图表页 / 区域页时间范围胶囊按钮在手机端高度不足
  推荐触控尺寸，补足 `min-height: 34px` 与内边距。


## [1.3.0] - 2026-10-02

### 新增

- **七个视图页统一升级为「白色毛玻璃 + 动态 SVG 动效」视觉体系**。
  Overview / Realtime / Charts / Regions / History / Targets / Settings 全部换用
  浅色径向渐变画布与毛玻璃卡片质感，统一排版（最大宽度 1360px、间距 22px、
  悬浮高光上浮、移动端响应式），并重绘各组动态 SVG：Hero 健康展台增加径向光晕、
  核心渐变圆环与雷达脉冲；实时采样声波柱改渐变填充并保留逐柱错峰动画。
- **前端文案全面汉化**。Realtime（30 处）、Settings（108 处）及其余页面副标题等
  英文残留统一替换为中文，直接以 `_('中文')` 硬编码绕过 po 词条缺失导致的
  英文原样回显。

### 修复

- **Hero 状态图标（对勾 / 感叹号 / 叉）几何居中**。此前路径 bbox 中心与
  viewBox 中心（52,52）不重合，图标整体偏左上；现按 bbox 中心对齐重写路径，
  并减弱过强的 drop-shadow 光晕，避免边缘发虚。
- **Charts 延迟曲线页移动端滚动被强制弹回顶部**。轮询重建时先清空
  图表 / 摘要 / 图例容器，而 `chart.mount()` 内部读取 `clientWidth` 会强制
  同步布局，此刻页面高度瞬时塌缩，移动端浏览器把滚动位置钳回顶部，
  导致手机上下滑查看延迟曲线时被弹回。修复为：重建前快照并锁定容器最小高度，
  重建完成 / 提前返回 / 出错时解除锁定，并对滚动位置做兜底恢复，
  手机端可正常下滑查看完整曲线。


## [1.2.1] - 2026-09-19


### 修复

- **曲线图表悬停只能看到单条曲线**。旧实现的命中测试是「在所有曲线里找离鼠标
  最近的那一个点」，于是 tooltip 永远只报一条曲线的数值，多目标对比时其余曲线
  无从对照；坐标换算还把 `width="100%"` 当成 100 像素用，导致悬停位置与曲线
  实际位置错位。现改为：先由鼠标横坐标换算出**时间**，再取每条曲线在该时刻的
  取值，一次列出全部已选曲线（色点 + 名称 + 数值），并叠加一条竖直基准线和
  各曲线的取值圆点。命中测试与绘制共用同一套几何参数（`chart.layout`），
  坐标换算改用 SVG 的 `getScreenCTM()`，`preserveAspectRatio` 造成的缩放
  与留白也不会再让位置算错。
- **延迟出现 4159331 ms 这样的荒谬最大值**。实测 `googledns` 有一条
  `4159330.860 ms` 的采样（约 69 分钟），来源是时钟跳变或 ping 输出串味，
  并非真实延迟；它把图表 Y 轴拉到百万毫秒量级，正常曲线被压成贴底直线，
  「最大值」卡片也跟着显示 4159331 ms。现为探测延迟加上界：
  `ping -W <timeout>` 的语义是「等 timeout 秒没回应就算这次超时」，因此
  任何超过探测超时预算的 RTT 一律**按超时记账**，不再作为成功样本入库。
  ICMP 与 TCP 两条探测路径同口径，读取侧（`readRing` / `readAgg` /
  `parseStats`）也同步过滤，历史文件里早先写入的脏数据不会再进入图表与统计。

### 变更

- 守护进程新增 `lat_cap()` / `lat_over_budget()`，上界取「目标独立 timeout，
  未设置则继承全局」× 1000 ms，并夹在 [1s, 30s]；越界时写一条 info 日志，
  便于事后追查是真实超时还是解析异常。
- 单元测试新增两条回归护栏：异常 RTT（4159330.860 ms）与超预算的 TCP 握手
  都必须落为「超时」而非「很慢但成功」。


## [1.2.0] - 2026-09-15

### 新增

- **目标编辑弹窗补齐保存入口**。此前弹窗只有「取消」，改完只能靠页面底部按钮提交；
  现在弹窗内提供唯一的「保存并应用」，保存后直接进入 OpenWrt 原生提交链路。
  保存过程中「保存并应用」「取消」会同时置灰，失败时在弹窗内就地报错并恢复可点。
- **丢包率按国内 / 国外分组统计**。总览页分别给出两组的丢包率，口径为
  `Σ丢包 / Σ发包`（按包加权），并附该组实际发包样本量，不再与等权口径混用。
- **整体加权丢包率**。新增按样本量加权的整体丢包率，与「每目标等权算术平均」
  并列展示：卡片副行同时给出加权值、样本数与未加权值，两个口径都可见、不混淆。
- **后端错误文案的前端兜底翻译**。rpcd 的 ucode 插件没有 LuCI i18n 运行时，
  只能用 `err('invalid host')` 这类英文串回报；现由 `common.localizeError()`
  在 RPC 唯一出口统一查表翻译，覆盖 18 条（含 `invalid value for <键名>` 前缀式）。
- **翻译完整性的三道护栏**。`po/gen_po.py` 直接解析映射表，使「以变量形式传给
  `_()`」的后端文案也能进 po；把 ucode 后端全部 `err()` 字面量与映射表比对，
  后端新增报错却忘了登记时打印告警；再自检映射表重复键与「与核心语言包同名
  却不同译」的 msgid。三项都接进了 CI，输出告警即构建失败。
- **`po/core_msgids.txt`**：冻结「与 LuCI 核心语言包同名、且本插件也在用」的
  26 个 msgid 及其核心译文。核心语言包同名时覆盖插件译文，这份清单让
  「本插件取值必须与核心一致」成为可校验的约束，而不是口头约定。
- **CI 新增 `checks` 作业**（`build` 依赖它）：可执行位核对、翻译完整性、
  守护进程单元测试、图标与视图断言。这四项都对应过真实事故，
  且失败时产物照样能编出来、只是装上不能用。
- `CHANGELOG.md`。

### 变更

- **文档职责重新切分**：`README.md` 中的版本历史一律迁入本文件，
  README 只保留「当前版本的行为说明」；新增徽章、目录与「版本与更新日志」章节，
  明确本文件为变更记录的唯一归口。同时按实际代码校正了三处描述：
  构建产物版本号（`1.0.0-r1` → `1.2.0-r1`）、i18n 包名（`zh_Hans` → `zh-cn` 别名）、
   `address_family` 的取值（全局为 `auto/ipv4/ipv6` 三选一，`both` 仅目标级可用）。
- **保存与应用统一复用 OpenWrt 原生机制**。写入仍走 `uci.set/unset`，只推入 rpcd
  会话、不落盘；提交改由 `ui.changes.apply()`（官方「保存并应用」按钮背后的同一个
  函数）完成，于是自动获得官方的应用进度提示、连接性变更确认和 90 秒失败回滚。
  插件不再自行调用 `uci.apply()`；页面级也不再出现插件自己的「保存并应用」，
  避免与 LuCI 主题渲染的 `cbi-page-actions` 重复。
- **总览页卡片排版**。栅格由 `auto-fill` 的自动列数改为按断点显式列数
  （普通卡片宽屏 3 列 / 中屏 2 列 / 窄屏 1 列，宽卡片 4 列 / 2 列），
  消除「卡片数不被列数整除时最后一行右侧留大片空白」的问题。
- **许可证变更为 GPL-3.0-or-later**（原 GPL-2.0-or-later），
  `LICENSE` 由摘要式声明改为 GPLv3 完整官方文本。
- **脚本可执行位入库修正**。本仓库在 Windows 上开发，git 默认
  `core.filemode=false`、不追踪文件模式，6 个带 shebang 的脚本被记为 `100644`；
  而 OpenWrt 打包用 `cp -fpR` 保留源文件模式，装到设备上就是不可执行的 init 脚本、
  服务直接起不来。已用 `git update-index --chmod=+x` 修正索引模式，并在 CI 中核对。
- `README.md` 同步目录结构、许可证章节与新增排障章节。

### 修复

- **百分比与延迟小数位被整除吃掉**。ucode 有独立的 `int` 类型，且 `int / int`
  是整除：设备实测 `8/10 == 0`、`2530/100 == 25`。格式化函数里
  `((v * m + 0.5) | 0) / m` 两侧皆 int，于是 25 处调用的两位小数全被截成整数、
  丢包率恒为 0。改为把除数写成 double（`m * 1.0` / `100.0`）后，
  实测恢复为 `丢包率 0.7%`、`当前延迟 23.56 ms`、`P95 46.5 ms`。
- **页签显示「目标数」而不是「目标管理」**。中文映射表在总览段另写了一条
  `'Targets': '目标数'`，与菜单段的 `'Targets': '目标管理'` 同名；Python 字典
  字面量里后者覆盖前者且不给任何提示，被覆盖的那条翻译静默失效。
  已删除重复键，并给映射表加上重复键自检。
- **6 处中文用词与预期不符（核心语言包同名覆盖）**。LuCI 核心
  `base.zh-cn.lmo` 与插件语言包同名时会覆盖插件译文，插件写的那条被静默丢弃。
  表现：目标管理页表头显示核心的「卷标」而不是「标签」，`Uptime` 显示核心的
  「运行时间」而不是要表达「在线率」的百分比，`Never` 显示核心的「禁用」
  而不是「从未检测」。已按语境分别处置：改用语境明确的新 msgid
  （`'Label'` → `'Custom label'`、`'Uptime'` → `'Availability'`、
  `'Never'` → `'Never checked'`），或把本插件取值对齐核心
  （`Interval` / `Overview` / `Enabled`）。
- **弹窗「保存并应用」看不见**。弹窗挂在 `document.body` 上、不在 `.nm-root` 子树内，
  于是只定义在 `.nm-root` 的 `--nm-accent` 解析为空，`var(--nm-accent)` 又没有回退值，
  整条 `background` 声明失效 → 白字 + 透明底。已把主题变量作用域扩展到 `.nm-modal`，
  并为关键颜色补上字面回退值。
- **弹窗操作区被折叠到可视区之外**。弹窗内容高于视口时，保存按钮必须滚动弹窗内部
  才能看到；操作区改为 `position: sticky; bottom: 0` 常驻底部。
- **`.nm-btn:hover` 覆盖主按钮底色**。主按钮悬停时变成浅底白字，已补主按钮专用悬停样式。
- 缺失的 3 条新文案（`Weighted loss` / `Lost packets` / `Unweighted`）与
  2 个无障碍标签（`aria-label` 的 `Icon` / `Status`）已补翻译，当前
  `strings: 269, untranslated: 0`。

## [1.1.0] - 2026-09-15

### 新增

- **TCP connect 探测方式**。可全局或按目标选择 ICMP 或 TCP；TCP 测量到指定端口的
  握手耗时，在被丢弃 ICMP 的网络里依然可用。支持全局默认端口与目标级覆盖，
  未填端口且无全局默认值时给出明确提示而非静默失败。

### 变更

- 目标管理页的保存链路改走 OpenWrt 原生 uci，不再经过插件私有的 RPC 通道。

### 修复

- **守护进程 reload 读到已删除选项的旧值**。长驻进程在 reload 时会命中
  `config_load` 的变量缓存，已清掉缓存后再读取。
- **pidfile 假报错**。不再抢 procd 的 pidfile，reload 时也不再盲信 pid。

## [1.0.1] - 2026-09-15

仅构建与 CI 修复，无功能变更。

### 修复

- SDK 构建期 Kconfig 递归依赖导致 ipk / apk 产物缺失。
- 显式设置 `PKG_NAME` 污染批量元数据扫描：上百个 luci 包被钉成同一个包名，
  共用同一个 Kconfig symbol，最终 `package/<name>/compile` 目标消失。
- 缺少「构建系统签名」注释使本包被扫描阶段的文件清单排除，包彻底不进 `.packageinfo`。
- CI 的 i18n 包名手算错误，改为从 `.packageinfo` 推导。
- 删除无效的 i18n 单独编译循环，改为产物存在性校验，消除误导性 skip 警告。

## [1.0.0] - 2026-09-15

### 新增

- 首个版本。procd 托管的 ICMP 延迟 / 丢包 / 连通性监控守护进程，
  连续探测用户定义的目标并按可配置间隔采集。
- LuCI 界面七页：总览、实时监控、延迟曲线、国内 / 国外、历史数据、目标管理、设置。
- 低写入统计：tmpfs 内存环形缓存，配合可选的低频 Flash 长期聚合，兼顾统计精度与 Flash 寿命。
- 动态 SVG 图标与动画系统，环形弧长等视觉元素由真实测量值换算，非固定长度的装饰。
- 中文翻译（`po/zh_Hans`），随 `luci.mk` 打包为独立 i18n 包。

[1.4.1]: https://github.com/LianXia233/luci-app-netmonitor/compare/v1.4.0...v1.4.1
[1.4.0]: https://github.com/LianXia233/luci-app-netmonitor/compare/v1.3.0...v1.4.0
[1.3.0]: https://github.com/LianXia233/luci-app-netmonitor/compare/v1.2.1...v1.3.0
[1.2.0]: https://github.com/LianXia233/luci-app-netmonitor/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/LianXia233/luci-app-netmonitor/compare/v1.0.1...v1.1.0
[1.0.1]: https://github.com/LianXia233/luci-app-netmonitor/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/LianXia233/luci-app-netmonitor/releases/tag/v1.0.0
