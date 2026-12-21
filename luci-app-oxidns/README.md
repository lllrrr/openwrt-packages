# luci-app-oxidns（NetForgeCN）

[English](./README.en.md)

一个面向 OpenWrt 的 OxiDNS 管理插件。安装后，LuCI 的 `Services -> OxiDNS` 提供内核、配置、服务、日志和预热的完整管理界面。Geo 数据由核心自己下载，不再有对应页面。

它在 [svenshi/luci-app-oxidns](https://github.com/svenshi/luci-app-oxidns) 的框架之上，补齐了“**装好即用、升级不丢、常用域名提前解析**”的能力。基于 GPL-3.0-or-later 发布。

## 相比上游增加了什么

| 能力 | 这个版本 | 带来的好处 |
|---|---|---|
| 内核随包分发 | `oxidns-core` 子包在编译期内置官方核心、WebUI 和默认配置 | 刷完固件就有 DNS 能力，首次使用无需联网安装内核 |
| 规则随 Geo 数据分发 | 广告与国内域名都在 `geosite.dat`（`category-ads-all` / `cn` 标签）里 | 不用额外装规则包；数据每日自动更新，永远不是陈旧快照 |
| Geo 数据每日更新 | 核心 `download` 插件每天 03:00 拉取最新发布并原子替换 | 不用重刷固件就能拿到当天的新域名列表 |
| 域名预热 | `Configuration -> 预热` 按 A / AAAA 提前查询并写入缓存 | 常用域名首次访问直接使用缓存，减少等待 |
| 内核在线升级 | `Configuration -> 内核` 的 `Check Update` | 不用重新编译固件即可升级内核 |
| 日志筛选 | 关键词 + `plugin` / `qtype` / `rcode` 过滤，实时行数 | 快速定位某类查询，日志再多也能看 |
| DNS 劫持 | `Configuration -> DNS Hijack` 一键把 LAN 53 端口重定向到本机 OxiDNS，IPv4/IPv6 全覆盖 | 局域网设备无需改 DNS 即可走 OxiDNS，能看到真实客户端 IP |
| CodeMirror 编辑器 | 配置页用 YAML 语法高亮编辑器，带行号、内部滚动 | 编辑长配置不跳屏，改配置更直观 |
| Geo 数据由核心托管 | 配置里的 `download` + `cron` 负责下载与重载，LuCI 不再提供 Geo 页 | 少一个手工入口，也少一个会写同一批文件的后端 |
| API 凭据托管 | 用户名与密码存 `0600` 凭据文件，脚本注入 `${OXIDNS_API_USER}` / `${OXIDNS_API_PASS}` | UCI 与 YAML 都不放明文；旧版 UCI 密码仅作兼容回退，需手动改由凭据文件提供 |
| 升级自愈 | 内核、WebUI、配置和规则在 sysupgrade 后自动恢复 | 保留配置升级固件后，重装一次插件即可恢复服务 |

## 页面一览

界面是一个统一的 **OxiDNS Console**：所有页面共用同一套外壳（品牌顶栏、全局状态条与页脚），四个工作区以任务为中心组织，而不是按历史文件切分。**导航只有一处**——LuCI 侧栏的四个入口；外壳不再重复渲染第二套工作区导航条。RPC、UCI 配置和 ACL 都没有变化；旧地址以隐藏菜单节点保留，仍可直达对应面板，但不再显示在侧栏。

功能严格去重，同一能力只保留一个入口：主动上游探测只在 `Diagnostics` 提供（内核完整探测），指标页不再有重复的「查询」探测标签；缓存的浏览 / 删除 / 清空只在「指标 → 域名 → 缓存条目」，插件页不再重复提供清空按钮；域名分流标记按需加载——在域名统计列表点击某个域名才拉取它最近一次查询的路由路径，避免一次性刷新所有域名的分流类别导致卡顿。所有弹窗（查询详情、确认框等）支持点击遮罩空白处或按 Esc 关闭。

| 工作区（Console） | 子标签 | 用途 |
|---|---|---|
| `Runtime` 运行状态 | — | 内核 / 服务状态、WebUI 入口、配置路径、诊断快捷入口，以及 `Reload` 原地重载按钮 |
| `Metrics` 指标 | 概览 | 关键指标、趋势、热门域名与「深入观测」折叠区 |
| `Metrics` 指标 | 域名分析 | 查询统计（点击域名按需展开分流标记与分类徽标）/ 缓存条目（浏览、筛选删除、清空）/ 查询记录 |
| `Metrics` 指标 | 插件 | 插件运行时控制：定时任务、缓存状态、匹配器、动态规则与重载 |
| `Metrics` 指标 | 原始指标 | 全部采集指标、分类导航与搜索 |
| `Diagnostics` 诊断 | — | 唯一的上游探测入口：内核完整探测（串行基线 + 管线、dial_addr / bootstrap / outbound）、dig 上游探测，以及日志过滤和刷新 |
| `Configuration` 配置 | 配置文件 | CodeMirror 高亮编辑、校验、保存 `config.yaml` |
| `Configuration` 配置 | Settings | 仓库、bundle、代理、路径、日志与 API 凭据管理 |
| `Configuration` 配置 | DNS Hijack | LAN 53 端口重定向开关、目标端口来源、防火墙段状态 |
| `Configuration` 配置 | 预热 | 预热开关、域名清单、目标地址与周期、手动执行 |
| `Configuration` 配置 | 内核 | 安装、上传、升级、修复或移除内核 |

统一外壳由 `view/oxidns/shell.js` 提供，四个顶层视图都用 `shell.wrap()` 接入各自的工作区；全局状态条在打开页面时拉取一次，之后通过状态条上的“刷新”按钮手动更新，切换工作区不丢失上下文。子标签采用懒渲染：只有首次切到该标签时才构建界面，避免编辑器在隐藏面板里量到零宽度；切走的标签会停止轮询，再次进入时恢复。

> 安全提示：上传内核默认关闭。需要在 `Configuration -> Settings` 勾选“允许手动上传内核”，并且登录用户具备 `luci-app-oxidns-core-upload` ACL 组权限（默认 root 账号具备）；上传的二进制不会在校验阶段执行，仅作为服务内核运行。上传安装的二进制必须与固件内置的 `/usr/share/oxidns/runtime-pins.json` 中 `core.binary_sha256` 逐字节一致，否则拒绝安装并写 syslog；没有 pin 文件时同样拒绝。Geo 数据不做校验和：它按数据通道处理，下载失败保留旧文件。

### ACL 分组

`/usr/share/rpcd/acl.d/luci-app-oxidns.json` 把能力分成三组：

- `luci-app-oxidns`：`read` 仅本地状态/日志/配置读取与只读 `config_validate`；`write` 为配置保存、服务控制、预热与凭据写入等全部写操作。
- `luci-app-oxidns-diagnostics`：`read` 包含会出网或读取核心缓存的诊断方法 `core_update_check`、`upstream_probe`、`core_probe`、`plugin_api_get`；只授予只读组不会触发这些出网操作。
- `luci-app-oxidns-core-upload`：上传内核专用（另需 `allow_core_upload=1`）。

root 账号默认拥有全部组；受限账号需要诊断页完整探测/更新检查/插件缓存明细时，请同时授予 `luci-app-oxidns-diagnostics` 的读权限。

### 运行时信任根（runtime-pins.json）

固件的 `/usr/share/oxidns/runtime-pins.json` 是内核与 Geo 数据的**只读信任根**，由打包方随固件分发，不来自网络或 UCI：

| 字段 | 用途 |
|---|---|
| `format` | 固定为 `2`：按架构分列 pin（旧 format 1 的单个 `core.sha256` 已不再写入） |
| `core.tag` | 内核更新固定到该 release tag，并要求所选架构资产的 digest 与 pin 一致；不匹配则拒绝 |
| `core.targets.<arch>.rust_target` | 该发布架构的 Rust target（`x86_64` / `aarch64` / `i386` / `armv7` / `armv6`），必须与 `oxidns-core/Makefile` 双向一致 |
| `core.targets.<arch>.sha256` | 该架构发布归档的 SHA-256，与 `oxidns-core/Makefile` 对应 `PKG_HASH` 一致 |
| `core.targets.<arch>.binary_sha256` | 上传内核安装前校验解包后 ELF 的 SHA-256；未提供该字段的架构拒绝上传（fail closed） |
| `geoip.tag` / `geoip.sha256` | 只记录随固件分发的 GeoIP 出处；更新目标由配置里的 latest 指针决定，不读取此 pin |
| `geosite.tag` / `geosite.sha256` | 只记录随固件分发的 Geo 数据出处（溯源用）；运行时不读取，更新目标由 `releases/latest` 决定 |

**规则数据刻意不做 pin。** 规则是数据，不是可执行文件：广告与国内域名都在 `geosite.dat`（`category-ads-all` / `cn` 标签）里。Geo 数据的默认地址是 GitHub 的 `releases/latest/download/` 指针，由 GitHub 在下载时重定向到**最新发布的** release，全程不查询 release API、也不做 SHA-256 校验。完整性靠 HTTP 成功、暂存后原子替换与失败保留旧文件保障。旧版曾把 tag 写进固件，结果是页面把“最新”解析成打包时的那份、与已安装版本相同，于是永远显示“无更新”，换一份广告域名列表都得重刷整机——这条 pin 已移除。

**默认 fail-closed（仅内核）**：没有有效 core pin 时，`Core -> Check Update` 和内核上传会被拒绝，除非显式设置 `UCI oxidns.main.allow_unpinned_release=1` 选择信任可变的 `releases/latest`。**Geo 数据不适用该 opt-in**：默认 URL 就是 `releases/latest` 指针，不使用 SHA-256 pin；自定义地址同样不需要校验和（在 `config.yaml` 的 `geo_download` 里改）。显式 opt-in 时若 core pin 存在仍然强制校验。所有 pin 命中、失配与 opt-in 都写入 syslog（`luci-app-oxidns` tag）。

**更新 pin 的流程**（升级内核时必须同步更新；Geo 数据跟随最新发布，不需要手工同步）：
1. 对每个发布架构从 `svenshi/oxidns` 对应 tag 下载 `oxidns-<target>.tar.gz`，`sha256sum` 得到 archive hash → `core.targets.<key>.sha256`（key 为 x86_64/aarch64/i386/armv7/armv6）；
2. 解包后对 `oxidns` 二进制 `sha256sum` → 对应架构的 `binary_sha256`（至少有该架构的发布包时提供；缺失则上传安装按 fail closed 拒绝）；
3. 与 `oxidns-core/Makefile` 的版本和每个 `PKG_HASH` 保持一致后重新打包；`scripts/check.sh` 会双向校验 Makefile 与 `runtime-pins.json`。Geo 的 `runtime-pins.json` 条目由 `buddycompile` 的 `pin-geodata.py` 随 geodata pin 自动同步，不需要手工改。

Geo 数据不需要在固件里 pin：核心的 `download` 插件每天 03:00 自动拉取最新发布并替换，已在用的设备无需等待新固件。`runtime-pins.json` 里的 `geoip` / `geosite` 条目只记录随固件分发的那份数据的出处，方便追溯。

> API 监听自动探测失败时回退到 `127.0.0.1:9199`，不再回退 `0.0.0.0`，避免把带认证的 API/WebUI 暴露到包括 WAN 在内的所有接口。若需非回环监听，请显式设置 `api.http.listen` 并配置 TLS 与防火墙。

## 快速开始

1. 按下面的“构建与安装”把插件装进固件或路由器。
2. 打开 `Services -> OxiDNS -> Configuration -> Settings` 子标签的 `API credentials`，点 `Generate credentials`，立即复制（弹窗带“Copy credentials”按钮，直接关闭会提示凭据已作废）并保存。凭据写入 `/etc/oxidns/api-auth.env`（权限 `0600`），不会写入 UCI；保存/清除成功后会自动重启正在运行的 OxiDNS 核心，使新凭据立即生效，重启结果在状态栏显示（`core_restart`）。旧版写入 UCI 的明文密码仅作兼容回退，不会再提供迁移入口，请手动改用凭据文件并清空 UCI `api_pass`。
3. 在 `Configuration -> 配置文件` 子标签按需编辑 `config.yaml`：`Validate` 只校验编辑器内容，`Save` 只写盘（运行中的内核仍用旧配置），`Save & Restart` 写盘并应用（优先走内核 `/api/reload` 原地重载，不断流；仅当 API 不可用时回退到完整重启），`Reload from device` 用设备当前文件覆盖编辑器（有本地修改时会先确认）。若文件在页面打开后被别处改动，冲突弹窗可用“从设备重新加载”放弃本地修改，或用“重新加载并重试”刷新基准后把编辑器内容覆盖写回。写盘使用同目录临时文件 + `mv` 原子替换并持有配置写锁（`/tmp/luci-oxidns/config-operation.lock` 与 init 自愈共用）；冲突令牌是 `mtime-size-sha256` 指纹而不是秒级 mtime；`Validate`/`Save` 统一限制 256 KiB；每次保存前自动备份，仅保留最近 10 份。配置里使用 `${OXIDNS_API_USER}` / `${OXIDNS_API_PASS}` 引用凭据；用户名写法与密码完全一致：
   ```yaml
   api:
     http:
       auth:
         type: basic
         username: "${OXIDNS_API_USER}"
         password: "${OXIDNS_API_PASS}"
   ```
   启动时若凭据文件缺失、权限不安全或只剩账号/密码中的一项，`/etc/init.d/oxidns` 会自动生成一对新凭据再启动核心；随后到 `Settings -> API credentials -> View credentials` 查看。自动生成覆盖 “完全缺失” 和 “半套文件”，但不会覆盖任何完整且权限安全的凭据对。
4. 打开 `Runtime`，启动服务并启用开机自启；页面上的诊断快捷入口可直达上游探测和凭据管理。
5. 打开 `Configuration -> 预热` 子标签，确认目标地址与 `config.yaml` 中的监听一致，点 `Run now` 立即预热。
6. 打开 `Diagnostics -> Core probe (full)`，用内核自身的 `oxidns probe upstream` 探测 `config.yaml` 中的全部上游（也可只填一个地址）：逐行给出串行基线 / 并发管线结论、上游解析 IP 与来源、**应答 IP**（多条自动折叠为 `+N`，点 `Details` 展开全部与 TTL）、RCODE、答案数、两阶段耗时和内核建议，并自动套用每个上游的 `dial_addr`、`bootstrap` 与填写的 `outbound` profile，DoQ / DoH3 同样覆盖。查询超时可选 2/5/10/20 秒，默认 5 秒（内核默认值）；`dial_addr` 钉住的 IP 超时后会自动去掉该 IP 重试一次，并在 `Details` 中明确标注回退，避免把失效的钉 IP 误报为上游故障。核心的完整 JSON 报告（target / query / serial / pipeline / results / errors / recommendation）原样透传，`Details` 分节展示全部计数、逐条查询记录和原始报告。下方原有的 `Upstream probe` 保留 dig 路线：UDP/TCP/DoT/DoH 取回应答、TTL 与耗时，DoQ/DoH3 与本机解析失败的域名再交给内核复核；它的 `Details` 展示完整 dig 输出与解析字段。

> Basic Auth 用 Base64 传输凭据，不是加密。管理 API 应只监听回环地址；如需远程访问，请启用 TLS 或通过 VPN 暴露。

### 完整配置模板（config.full.yaml）

插件随包分发一份通用完整模板：`/usr/share/oxidns/config.full.yaml`。它不会覆盖你现有的 `/etc/oxidns/config.yaml`。新设备想直接使用，可先复制再用 LuCI 编辑：

```sh
cp /usr/share/oxidns/config.full.yaml /etc/oxidns/config.yaml
/etc/init.d/oxidns reload
```

模板已包含完整分流链：隐私短路 → 缓存 → 内网 → `geosite:cn` + 国内域名列表 + 动态学习 → 国外兜底 → 出口转内销 → TTL 收敛。国内 / 国外上游使用 `consensus` 裁决，`has_wanted_ans` 只观测 CNAME-only / NODATA，不改应答；同时包含 `query_recorder`、`metrics_collector`、定时快照重载和双栈 `:5335` 监听。

使用前按实际网络改这几处：

| 项目 | 模板默认值 | 说明 |
|---|---|---|
| Geo 数据路径 | `/usr/share/v2ray/geosite.dat`、`geoip.dat` | 与 `config.full.yaml` 的 `geo_download` 目标保持一致 |
| 允许列表 | `/etc/oxidns/rules/allowlist.txt` | 由 LuCI 管理，匹配到的域名直接放行 |
| 学习缓存 | `/var/lib/oxidns/learned-cn.txt` | 插件管理文件，不要手工编辑 |
| 隐私 / 安全名单 | `privacy_domains`、`manual_block` 为空 | 按需填入自己的域名，隐私域名不写日志与审计 |
| 内网与本地应答 | `domain:lan`、`domain:home.arpa`、`192.0.2.10` 示例 | 换成内网域名和保留地址规划 |
| 上游地址与 `dial_addr` | 公共 DoH / DoT / DoQ | 按地区和网络修改；协议切换前先在 `Diagnostics -> Core probe (full)` 验证 |
| API 监听 | `127.0.0.1:9199` | 凭据由 LuCI 生成并注入，不要在 YAML 写明文 |
| 内网上游 | `udp://127.0.0.1:53` | 若 dnsmasq 在别的地址则修改，并开启预热端口跟随 |

模板刻意不写个人域名、固定网关和修订历史；DoH3 / pipeline 只留启用步骤注释，只有在探测确认 `pipeline supported` 后才建议开启。

## 域名预热（Prewarm）

预热会遍历清单里的每个域名，向 OxiDNS 的本地监听口发起 A、AAAA 和 HTTPS（TYPE65）查询。查询经过该监听入口的规则链并进入缓存后，客户端首次访问这些域名时就能直接命中。HTTPS 记录也纳入预热，是因为现代浏览器会直接查询它、并在记录带地址提示时跳过 A/AAAA；OxiDNS 按记录类型分别缓存。**协议、目标 IP、端口默认全部从 `config.yaml` 的 `listen` 自动推导**，不用手填。

| 项目 | 默认值 |
|---|---|
| 启用 | 开 |
| 协议 | `auto`：先 UDP，整轮无应答才用 TCP 重试；也可固定 UDP / TCP |
| 目标 | 从 `config.yaml` 的 `udp_server` / `tcp_server` `listen` 推导：通配绑定→`127.0.0.1:端口`，绑定具体 IP→该 IP |
| 周期 | 300 秒（须小于缓存 `lazy_cache_ttl`；模板为 900 秒 = 3 × 周期，可容忍连续 2 轮失败） |
| 清单 | 包内默认 108 个域名，可在页面增删 |
| 并发 | 4 |
| 单次查询超时 / 重试 | 2 秒 / 1 次 |

让预热生效只需要三件事：

- `config.yaml` 里有 `cache` 插件，并且它在预热目标入口实际执行的链路上；
- 页面"当前目标"显示的协议/地址/端口与 `config.yaml` 的 `listen` 一致；只有确实要覆盖时才在"高级：手动指定目标"里填；
- 路由器上有 `dig`（由 `bind-dig` 提供，已作为本插件依赖自动安装）。

**周期必须小于缓存的 `lazy_cache_ttl`**（模板为 900 秒）：条目在 `TTL` 之后进入 stale 窗口，预热落在窗口内会触发后台刷新，缓存实际不断档。若周期大于 `lazy_cache_ttl`（旧的 3000 秒），条目会在下一轮预热前过期，出现冷真空期。页面会按检测到的 `lazy_cache_ttl` 实时提示当前周期是否合适。

预热固定使用 `dig` 指定 `@IP -p 端口` 查询，不再使用 BusyBox `nslookup`：不同固件的 `nslookup` 自定义端口写法不一致（`-port` / `-p` / 不支持），可能导致查询落到 53 端口而预热无效。

页面主区只读显示推导出的"当前目标"。需要覆盖时才展开"高级：手动指定目标"：`协议`（auto/UDP/TCP）、`Server IP`（回环或本机 RFC1918 私有地址，LAN 地址由后端从 `network.lan.ipaddr` 探测）、`端口`（`0` = 跟随 config.yaml）。高级项留空 / 为 0 即恢复"跟随配置"，UCI 中对应选项会被删除，后续改 `config.yaml` 监听口会自动跟上。`Run now` 不受总开关影响，可随时手动执行一轮。周期填 `0` 表示服务启动时执行一次。

日志里的 `answered N/M` 只表示 dig 拿到了应答，不等同于"回源刷新了 N 条缓存"——落在 fresh/stale 窗口内的查询可能直接由缓存应答、并不回源。

### 动态预热（Warm Keeper）

阶段二由独立的 UCI 开关 `oxidns.prewarm.warm_keeper` 控制，与固定清单互不影响。它在每轮从查询记录里发现高频域名，按 A5 窗口计算热度 `H = 0.5×N0-5min + 0.3×N5-15min + 0.2×N15-30min`，只按不同自然日累计晋升天数（`H>=3` 且连续 3 天晋升），只预热被 OxiDNS 明确判定为国外的域名；分类不明时跳过。晋升池每 24 小时做一次冷域名检查，连续 15 天没有真实客户端查询即退出。动态池不设数量上限。

当前阈值：`H>=3`、`PROMOTE_HOT_DAYS=3`、`EXPIRE_COLD_DAYS=15`、`HEAT_WINDOW=1800s`、提前刷新 `20%`（`FRAC=80`）、分页每页 200 条、单实例状态保留 30 天。以上可用同名 `WK_*` 环境变量覆盖，UI 只暴露开关和状态，不改这些数值。

调度按 TTL 分级 T1–T5，优先级 `P = H × T`，采用混合生命周期策略：**`TTL < lazy_cache_ttl` 时 Fresh 阶段不删缓存、不主动刷新，等进入 stale 后再 dig 触发后台刷新；`TTL >= lazy_cache_ttl` 时没有 stale 窗口，剩余寿命低于 20% 才先删条目再 dig**。API 分页只在中途无失败时被视为完整快照，PARTIAL 时不落冷域名决策。所有由 keeper 自己发出的查询都会写入预热戳，避免污染冷域名判定。健康检查不依赖 dae 进程：本地监听 DNS 探测、TCP HEAD、UDP DNS 三项都通过才进入 READY（连续两轮），本地+任一外链通过为 DEGRADED；探测目标可用 `WK_HEALTH_TCP_URL` / `WK_HEALTH_UDP_TARGETS` 覆盖。

保存开关后，两个预热进程都会在 5 秒内读取到新值，无需重启 OxiDNS。预热页的“动态预热状态”显示开关/进程状态、健康分项、晋升池和上次冷域名检查结果。健康含义：**本地探测失败=不良（DOWN，暂停预热）；部分通过=降级（DEGRADED）；连续两轮三项全通过=健康（READY）**。健康徽章后给出可读原因，`local / TCP / UDP` 每项用通过/未通过标记，一眼可看出是哪项拖累；`passes` 为连续全通过的轮数（0–2）。

**资源开销说明**：`oxidns-prewarm` 与 `oxidns-warm-keeper` 两个进程由 procd 常驻，即使相关开关关闭也会每 5 秒读取一次 UCI 判断是否需要工作。这是当前的既定取舍——换来的是保存开关后立即生效、无需重启进程。在低内存路由器上，这两个常驻进程会带来少量常驻内存和周期唤醒开销；若设备资源极其紧张，可通过 `/etc/init.d/oxidns` 停用对应服务。

**探针配置与隐私**：启动门控默认用 `https://cp.cloudflare.com/generate_204`（仅判断代理链路是否可用），warm-keeper 健康检查默认用同一地址与 `1.1.1.1 8.8.8.8`（可完全覆盖）：

- 阶段一预热：`PREWARM_GATE=0` 完全关闭门控；`GATE_URL=https://your-probe` 替换 HTTPS 探测地址；`GATE_URLS="https://a https://b"` 提供多个探测地址（任意一个返回 2xx/3xx/4xx 即通过）；`GATE_URLS=""`（显式空）关闭 HTTPS 阶段，只用本地 DNS 探测。
- 阶段二 warm-keeper：`WK_HEALTH_TCP_URLS="https://your-probe ..."` 覆盖/替换 HTTP 探测列表；`WK_HEALTH_UDP_TARGETS="223.5.5.5 119.29.29.29"` 覆盖 UDP 解析目标；任一项显式置空表示跳过该项检查（按通过计），适合纯离线或自托管环境。

验证预热：

```sh
logread -t oxidns-prewarm              # 查看每轮结果
/usr/libexec/oxidns-prewarm --once     # 手动执行一轮
dig @127.0.0.1 -p 5335 youtube.com A   # 验证监听口在应答（端口以 config.yaml 为准）
```

## 规则数据

规则不再单独随包分发，全部并入 `geosite.dat`：

| 标签 | 用途 |
|---|---|
| `category-ads-all` | 广告与追踪域名。已把 anti-AD、AdRules、neoDevHost、netforge-ads 四个标签合并进来 |
| `cn` | 国内域名长尾，配合 `geoip` 判定国内组 |

自建的 `NetForgeCN/v2ray-rules-dat` 负责生产这两个标签：AdGuard 过滤器由专用解析器提取（支持 `||domain^`、`||domain^$modifier`、`||domain^.`、`.domain^`、`|domain^` 全部形态，并跳过 `@@` 例外、`$badfilter`、URL 规则与裸 IP），国内域名来自 dnsmasq-china-list。

更新由核心的 `download` 插件完成：配置模板内置 `releases/latest/download/` 指针，每天 03:00 由 `cron` 触发下载，随后 `reload_provider` 重新读取 `geoip.dat` / `geosite.dat`。下载先写临时文件再原子替换，失败时保留旧文件，不会驱动核心重启。

放行误杀请写 `/etc/oxidns/rules/allowlist.txt`（它在广告层之前）。

## DNS 劫持（DNS Hijack）

开启后会把局域网发往 53 端口的 DNS 请求（TCP + UDP、IPv4 + IPv6）用 fw4 redirect 重定向到本机 OxiDNS 监听地址，局域网设备无需单独改 DNS。目标端口默认从 `config.yaml` 的 `udp_server` / `tcp_server` 自动读取，也可在页面手动指定。

- 状态以 `/etc/config/firewall` 里的 `oxidns_hijack*` 段为准；只改这些带 `oxidns-dns-hijack` 标记的段，不动其它防火墙规则。
- 显式写入 `family=any`——fw4 对未指定 family 的 redirect 按 IPv4 兜底，不写会漏掉 IPv6 的 53 查询。安装时也会幂等修复旧版留下的段。
- 关闭时只删除受管段并重载防火墙，不影响其它规则。
- 劫持后来自局域网设备的查询会带真实客户端 IP，日志与统计不再全是 `127.0.0.1`。

注意：劫持的端口必须和 OxiDNS 的实际监听一致；若 `config.yaml` 用了非标准端口或经过端口映射，请切到手动模式填写真实端口。

## Geo 数据（Geo Data）

Geo 数据由核心的 `download` 插件托管，LuCI 不再提供 Geo 页面，也没有对应的 rpcd 下载接口。配置模板 `/usr/share/oxidns/config.full.yaml` 里的 `geo_download` 与 `maintenance_cron` 是唯一入口：

| 项目 | 默认值 |
|---|---|
| GeoIP 地址 | `https://github.com/NetForgeCN/v2ray-rules-dat/releases/latest/download/geoip.dat` |
| GeoSite 地址 | `https://github.com/NetForgeCN/v2ray-rules-dat/releases/latest/download/geosite.dat` |
| 存储目录 | `/usr/share/v2ray` |
| 更新周期 | 每天 03:00（Asia/Shanghai），下载后重载 geo provider |
| SHA-256 | 不校验；数据通道不做固件 pin |

`startup_if_missing` 显式设为 `false`：开机时上行链路可能尚未就绪，启动阶段下载失败会直接中止核心。首份文件由固件的 `v2ray-geoip` / `v2ray-geosite` 包提供，之后由 cron 刷新。要自定义地址或周期，编辑 `/etc/oxidns/config.yaml` 的 `geo_download` 与 `maintenance_cron`，再用 `Configuration -> 配置文件` 保存；`runtime-pins.json` 的 geo tag/hash 只记录固件自带数据的出处，不参与运行时更新。

## 构建与安装

### 方式一：OpenWrt buildroot（推荐，可编进固件）

```sh
git clone https://github.com/openwrt/openwrt.git
cd openwrt
./scripts/feeds update -a
./scripts/feeds install -a

git clone https://github.com/NetForgeCN/luci-app-oxidns.git package/luci-app-oxidns
make menuconfig
# LuCI -> Applications -> luci-app-oxidns
make package/luci-app-oxidns/compile V=s
```

硬依赖（选中插件会一起选中）：`oxidns-core`、`v2ray-geoip` / `v2ray-geosite`（提供配置读取的 `/usr/share/v2ray/{geoip,geosite}.dat`）、`bind-dig`（预热用 `dig`）、`coreutils-stat`（凭据文件权限检测用 `stat`，精简镜像仍可回退到 `ls -ld`），以及 LuCI/rpcd 基础组件 `luci-base`、`rpcd`、`jsonfilter`、`uclient-fetch`、`ca-bundle`。产物在 `bin/packages/<架构>/`。**快速打包脚本产出的 `.ipk`/`.apk` 会去掉对 `oxidns-core` 的依赖**（`scripts/build-luci-package.sh` 生成 quick 包时不产出该内核包，保留会让 opkg/apk 直接拒绝安装）；内核改由 `Core` 页下载或上传，或在 buildroot 固件中由 `oxidns-core` 包提供。

OpenWrt 25.12 及更新版本的 LuCI 要求每个 JS 模块都返回 `baseclass.extend()` / `view.extend()` 生成的类构造器；本插件所有视图与 `parts/*` 模块都已按此实现（LuCI 的 `require` 会 `new` 这个类并把实例交给调用方）。

**25.12 的 busybox 没有 `od` / `base64` applet，镜像里也没有 `openssl`**，所以插件不依赖其中任何一个：生成随机凭据时依次尝试 `openssl rand -base64` → `base64` → `od`，三者都不存在时用纯 busybox 的 `dd if=/dev/urandom | tr -dc` 循环取足 32 位；查询参数编码 `metrics_query_build` 用 `LC_ALL=C` 下的 `sprintf("%c")` 建表逐字节编码，不调用 `od`；上传内核的 ELF 头校验用 `dd | cmp` 比对 4 字节参考文件。`scripts/busybox-check.sh`（CI 在 `busybox:1.36` 容器中运行）专门在隐藏 `od`/`base64`/`openssl` 的 PATH 下验证这三条路径。随机/写文件/校验/密码规则统一收敛在 `/usr/libexec/oxidns-auth`，rpcd 只做转发。

**apk 与 `IPKG_INSTROOT`**：25.12 用 apk 安装，apk 不会导出 `IPKG_INSTROOT`，而是在目标根里 chroot 执行脚本。`postinst` / `postrm` 因此额外用 `[ -d /proc/1 ]` 判断是否真的在运行中的系统上，避免镜像构建阶段去改 `uci` 配置。`scripts/build-luci-package.sh` 同时产出 `.ipk`（opkg）和 `.apk`（apk），按固件类型取用即可。

**25.12.6 验证**：已在 OpenWrt 25.12.6 的 x86/64 rootfs 与 LuCI `openwrt-25.12` 分支前端上跑通 `scripts/runtime-check-2512.sh`（仅 busybox 的凭据/ELF 校验路径）、`scripts/run-flow-2512.sh`（安装后的凭据生成、配置保存/备份/冲突、预热流程）和 `scripts/luci-client-check.mjs`（57/57）。纯 rootfs 没有 `oxidns` 内核时，`run-flow-2512.sh` 会临时放一个只用于测试的 `check` stub，真实设备始终使用内核本体。

支持 x86_64、aarch64、i386、ARM hard-float（cortex 映射 armv7，其余映射 armv6）；soft-float ARM 不能直接使用官方 hard-float（eabihf）内核。MIPS / armv5 等未发布 musl 内核的架构仍可在 `Runtime` 里被运行时识别（`status.core.target`），但发布资产不存在：`core_install`/`core_update` 会提前返回 `unsupported_target`；`targets.json` 中这些条目显式标记 `"supported_release": false`，`scripts/check.sh` 校验其与 `runtime-pins.json`/`oxidns-core/Makefile` 的双向一致性。MIPS 等架构**无法用 buildroot 打包内置内核**（`oxidns-core` 是硬依赖）；可以走下面的“快速打包”不嵌入内核，再从 `Core` 页上传适配的内核。

### 方式二：快速打包

需要 `node` 22、`tar`、`gzip` 以及 `sha256sum`（macOS 用 `shasum -a 256`）：

```sh
git clone https://github.com/NetForgeCN/luci-app-oxidns.git
cd luci-app-oxidns

# 只打插件，内核到页面安装；版本号默认读取根目录 Makefile
./scripts/build-luci-package.sh 0.2.1 dist

# 内置内核（按路由器架构选 release 资产），先下载再校验
curl -fL -O https://github.com/svenshi/oxidns/releases/download/v1.7.1/oxidns-x86_64-unknown-linux-musl.tar.gz
cat > sha256sums.txt <<'EOF'
6c82984e477d70d0c9259a6c7997496e248c78a384b2b7585908bba7f4af854c  oxidns-x86_64-unknown-linux-musl.tar.gz
EOF
sha256sum -c sha256sums.txt
./scripts/build-luci-package.sh 0.2.1 dist-embedded \
	oxidns-x86_64-unknown-linux-musl.tar.gz \
	6c82984e477d70d0c9259a6c7997496e248c78a384b2b7585908bba7f4af854c
```

脚本强制要求归档的 SHA256，校验失败或归档里含绝对路径、`..`、链接、设备文件时立即退出。升级内核版本时，请同步更新 `oxidns-core/Makefile` 中的哈希和上面的校验值。

规则数据不再随包分发：广告与国内域名都在 `geosite.dat` 里，由核心 `download` 插件每日 03:00 自动更新。

安装（本地包未签名，先校验构建脚本生成的 `sha256sums.txt` 再安装）：

```sh
sha256sum -c sha256sums.txt
opkg install luci-app-oxidns_*.ipk
opkg install luci-i18n-oxidns-zh-cn_*.ipk
# apk 系统（OpenWrt 25.12+）：校验通过后安装
apk add --allow-untrusted ./luci-app-oxidns_*.apk ./luci-i18n-oxidns-zh-cn_*.apk
```

发布包里的 `.apk` 是 OpenWrt 25.12 的**原生 ADB 格式**（文件头 `ADBd`，由 `apk mkpkg` 生成），与 dae 等原生插件一致，可被 `apk index` 建索引；不是旧式 gzip-tar 拼接包。该格式需要 apk-tools 3.x（25.12+），旧系统请用 `.ipk`。这些包未签名（与 dae 官方包相同），安装时用 `--allow-untrusted`——**务必先用 `sha256sum -c sha256sums.txt` 校验通过**。

### 方式三：独立发版（本仓库自给自足，不依赖固件编译）

`release.yml` 走的是 buddycompile 固件构建：把固件里的 apk 滚动发布到 `buddy-latest`，再镜像到 `v*` tag。没有固件构建时这条链路无产物可发。`.github/workflows/standalone-release.yml` 提供一条完全独立的路径，**只靠本仓库源码**就能产出并发布整套软件：

- 本仓库打包 `luci-app-oxidns` 与 `luci-i18n-oxidns-zh-cn`（`.ipk` + 原生 ADB `.apk`）。`.apk` 在 Alpine 3.23 容器里用 `apk mkpkg`（apk-tools 3.x，与 OpenWrt 25.12 同源）生成，格式与 dae 一致；本地无 Docker 时 `build-luci-package.sh` 自动回退到旧式 gzip-tar apk；
- 从 `svenshi/oxidns` 官方 release 拉取 5 个架构的核心 tarball（x86_64 / aarch64 / i386 / armv7 / arm），逐个按 `root/usr/share/oxidns/runtime-pins.json` 里的 SHA-256 校验，x86_64 还校验解包后 ELF 的 `binary_sha256`；
- 生成总 `sha256sums.txt` 和核心专用 `SHA256SUMS.core`，全部作为同一个 release 的资产发布。

触发方式二选一：

```sh
# 1) 打 standalone-v* tag（版本号必须与根目录 Makefile 的 PKG_VERSION 一致）
git tag standalone-v0.2.1 && git push origin standalone-v0.2.1

# 2) 或在 Actions 页面手动触发 “Standalone release”，填写与 Makefile 一致的版本号
```

发版前会跑完整的 `check.sh` / `service-check.sh` / `integration-check.sh`，任一失败即不发布。核心是上游预编译的 Rust 二进制，本仓库不编译 Rust、也不捆绑内核源码；这里"构建"指打包 LuCI 插件 + 获取并按 pin 校验官方核心产物。发布的 tarball 就是 Core 页与 `oxidns-core/Makefile` 消费的同一份资产，因此这条 release 不依赖 buddycompile 也完整可用。本地可先演练校验：

```sh
sh scripts/fetch-core-assets.sh dist-core      # 下载并校验核心
(cd dist-core && sha256sum -c SHA256SUMS.core)
```

`standalone-v*` 与 `v*` 是两条互不干扰的 tag 通道：前者本仓库独立构建，后者镜像固件 apk。已发布的 standalone tag 不可覆盖。

## 持久化与升级

- 内核和 WebUI 放在持久区 `/etc/oxidns/core/`，`/usr/bin/oxidns`、`/usr/share/oxidns/webui` 只是指向它的符号链接；
- LuCI 页面、rpcd 后端和 `/etc/init.d/oxidns` 由软件包安装在 `/usr`，刷固件时会被新固件中的版本覆盖；配置、规则和内核留在 `/etc`；
- `/etc/oxidns`、`/etc/config/oxidns` 加入 `/etc/sysupgrade.conf`（文件不存在时创建）并写入 `/lib/upgrade/keep.d/luci-app-oxidns`，配置跨固件升级保留；
- 升级时若 `/etc/init.d/oxidns` 内容发生变化（通过 `/etc/oxidns/.init-script.sha256` 对比），postinst 会自动重启 OxiDNS 使新脚本生效；快速包在设备端解包内嵌内核前会再次检查归档路径与链接安全性；
- 开机时自动补齐缺失的符号链接；
- 升级固件时勾选“保留配置”，刷完需要重新安装一次插件，才能恢复 `/usr` 下的页面、rpcd 与 init 脚本（持久的内核/配置无需再次下载）；
- 内核升级用 `Core -> Check Update`；Geo 数据由配置里的 `download` + `cron` 每日自动更新，不再有页面入口，二者互不影响。
- WebUI 升级路径：内核自带升级器固定写到工作目录下的 `webui`（`-d` 参数，默认 `/var/lib/oxidns`），而页面服务的是 `/usr/share/oxidns/webui`。服务启动时会把前者链接到后者（仅当配置里的 `api.http.webui.root` 就是这个受管路径），这样内核自升级更新的是真正在用的页面。以前升级完仍显示旧版，就是这个目录没被链接；已经卡住的设备先在 `Core` 页跑一次 `Repair Reinstall` 把页面拉回当前内核版本。此项来自上游 `f37dbbd`（2026-11-23）。

## 默认路径

| 用途 | 路径 |
|---|---|
| 内核（运行 / 持久） | `/usr/bin/oxidns` → `/etc/oxidns/core/oxidns` |
| WebUI（运行 / 持久） | `/usr/share/oxidns/webui` → `/etc/oxidns/core/webui` |
| 核心配置 | `/etc/oxidns/config.yaml` |
| 完整配置模板（只读） | `/usr/share/oxidns/config.full.yaml` |
| 工作目录 | `/var/lib/oxidns` |
| UCI 配置 | `/etc/config/oxidns` |
| Geo 数据 | `/usr/share/v2ray/` |
| 规则工作副本 | `/etc/oxidns/rules` |
| 预热清单 | `/etc/oxidns/prewarm.txt` |
| 服务脚本 | `/etc/init.d/oxidns` |

## 许可与致谢

GPL-3.0-or-later，详见 [LICENSE](LICENSE)。基于 [svenshi/luci-app-oxidns](https://github.com/svenshi/luci-app-oxidns) 和 [svenshi/oxidns](https://github.com/svenshi/oxidns) 构建，感谢上游作者的贡献。
