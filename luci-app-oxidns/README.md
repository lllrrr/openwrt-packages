# luci-app-oxidns（NetForgeCN）

[English](./README.en.md)

一个面向 OpenWrt 的 OxiDNS 管理插件。安装后，LuCI 的 `Services -> OxiDNS` 提供内核、配置、服务、日志、规则和预热的完整管理界面。

它在 [svenshi/luci-app-oxidns](https://github.com/svenshi/luci-app-oxidns) 的框架之上，补齐了“**装好即用、升级不丢、常用域名提前解析**”的能力。基于 GPL-3.0-or-later 发布。

## 相比上游增加了什么

| 能力 | 这个版本 | 带来的好处 |
|---|---|---|
| 内核随包分发 | `oxidns-core` 子包在编译期内置官方核心、WebUI 和默认配置 | 刷完固件就有 DNS 能力，首次使用无需联网安装内核 |
| 规则随包分发 | `oxidns-rules-baseline` 子包内置 2 份规则基线（AdGuard 主机名表 + 国内域名） | 首次启动完全离线完成，规则文件缺失时自动补齐 |
| 规则订阅管理 | `Assets -> 规则基线` 检查 / 更新，带 SHA256 校验、暂存校验和回滚 | 一键完成规则升级，替换前先完成校验与暂存 |
| 域名预热 | `Configuration -> 预热` 按 A / AAAA 提前查询并写入缓存 | 常用域名首次访问直接使用缓存，减少等待 |
| 内核在线升级 | `Assets -> 内核` 的 `Check Update` | 不用重新编译固件即可升级内核 |
| 日志筛选 | 关键词 + `plugin` / `qtype` / `rcode` 过滤，实时行数 | 快速定位某类查询，日志再多也能看 |
| DNS 劫持 | `Configuration -> DNS Hijack` 一键把 LAN 53 端口重定向到本机 OxiDNS，IPv4/IPv6 全覆盖 | 局域网设备无需改 DNS 即可走 OxiDNS，能看到真实客户端 IP |
| CodeMirror 编辑器 | 配置页用 YAML 语法高亮编辑器，带行号、内部滚动 | 编辑长配置不跳屏，改配置更直观 |
| Geo 数据管理 | `Assets -> Geo 数据` 在线下载/更新 geoip.dat 与 geosite.dat，地址可改可还原 | 数据更新不用重新编译固件，默认走自建规则源 |
| API 凭据托管 | 用户名与密码存 `0600` 凭据文件，脚本注入 `${OXIDNS_API_USER}` / `${OXIDNS_API_PASS}` | UCI 与 YAML 都不放明文，旧密码一键迁移 |
| 升级自愈 | 内核、WebUI、配置和规则在 sysupgrade 后自动恢复 | 保留配置升级固件后，重装一次插件即可恢复服务 |

## 页面一览

顶部只有 4 个一级入口，按用户任务而非历史文件分组：**Runtime 看状态、Configuration 改行为、Assets 换资源、Diagnostics 查问题**。RPC、UCI 配置和 ACL 都没有变化；旧地址以隐藏菜单节点保留，仍可直达对应面板，但不再显示在侧栏。

| 一级入口 | 子标签 | 用途 |
|---|---|---|
| `Runtime` | — | 内核 / 服务状态、WebUI 入口、配置路径、诊断快捷入口，以及 `Reload` 原地重载按钮 |
| `Configuration` | 配置文件 | CodeMirror 高亮编辑、校验、保存 `config.yaml` |
| `Configuration` | DNS Hijack | LAN 53 端口重定向开关、目标端口来源、防火墙段状态 |
| `Configuration` | Settings | 仓库、bundle、代理、路径、日志与 API 凭据管理 |
| `Configuration` | 预热 | 预热开关、域名清单、目标地址与周期、手动执行 |
| `Assets` | 内核 | 安装、上传、升级、修复或移除内核 |
| `Assets` | 规则基线 | 规则基线状态、检查更新、一键更新 |
| `Assets` | Geo 数据 | geoip.dat / geosite.dat 状态、下载地址、目录、在线更新 |
| `Diagnostics` | — | 内核完整探测（串行基线 + 管线、dial_addr / bootstrap / outbound）、dig 上游探测，以及日志过滤和刷新 |

子标签采用懒渲染：只有首次切到该标签时才构建界面，避免编辑器在隐藏面板里量到零宽度；切走的标签会停止轮询，再次进入时恢复。

> 安全提示：上传内核默认关闭。需要在 `Configuration -> Settings` 勾选“允许手动上传内核”，并且登录用户具备 `luci-app-oxidns-core-upload` ACL 组权限（默认 root 账号具备）；上传的二进制不会在校验阶段执行，仅作为服务内核运行。上传安装的二进制必须与固件内置的 `/usr/share/oxidns/runtime-pins.json` 中 `core.binary_sha256` 逐字节一致，否则拒绝安装并写 syslog；没有 pin 文件时同样拒绝。`Assets -> Geo 数据` 可填写可选 SHA-256 校验值，下载内容校验失败会保留现有数据。

### 运行时信任根（runtime-pins.json）

固件的 `/usr/share/oxidns/runtime-pins.json` 是内核与 Geo 数据的**只读信任根**，由打包方随固件分发，不来自网络或 UCI：

| 字段 | 用途 |
|---|---|
| `core.tag` / `core.sha256` | 内核更新固定到该 release tag，并要求发布资产 digest 与 pin 一致；不匹配则拒绝 |
| `core.binary_sha256` | 上传内核安装前校验解包后 ELF 的 SHA-256；不匹配或无 pin 则拒绝（上传=root 执行） |
| `geoip.tag` / `geoip.sha256` | GeoIP 默认下载地址固定到该 tag，digest 强制校验，缺失/失配即拒绝 |
| `geosite.tag` / `geosite.sha256` | GeoSite 默认下载地址固定到该 tag，digest 强制校验，缺失/失配即拒绝 |

**规则订阅刻意不做 pin。** 规则是数据，不是可执行文件：`Assets -> 规则基线` 的检查与更新每次都解析**最新发布的** `rules-v*` release，只校验该 release 资产自带的 SHA-256，然后暂存、内容校验、原子替换并回滚保护。旧版曾把 `rules.tag` 写进固件，结果是页面把“最新”解析成打包时的基线、与已安装版本相同，于是永远显示“无更新”，换一份广告域名列表都得重刷整机——这条 pin 已移除。设备端只会向前更新：已安装版本比线上更新时会拒绝降级。

**默认 fail-closed（仅内核与 Geo）**：没有有效 core pin 时，`Core -> Check Update` 和内核上传会被拒绝，除非显式设置 `UCI oxidns.main.allow_unpinned_release=1` 选择信任可变的 `releases/latest`。**Geo 数据不适用该 opt-in**：默认 URL 始终要求固件 pin；自定义 URL 必须自带 64-hex digest，否则保存阶段即拒绝。显式 opt-in 时若 core pin 存在仍然强制校验。所有 pin 命中、失配与 opt-in 都写入 syslog（`luci-app-oxidns` tag）。

**更新 pin 的流程**（升级内核或 Geo 数据时必须同步更新；规则基线不需要手工同步）：
1. 从 `svenshi/oxidns` 对应 tag 下载 `oxidns-<target>.tar.gz`，`sha256sum` 得到 archive hash → `core.sha256`；
2. 解包后对 `oxidns` 二进制 `sha256sum` → `core.binary_sha256`；
3. 与 `oxidns-core/Makefile`、`pins/rules-dat.mk` 的版本/hash 保持一致后重新打包。

规则基线由 `.github/workflows/rules-release.yml` 在发布后自动写回 `oxidns-rules-baseline/Makefile`（提交 `chore(rules): pin bundled baseline to <version> [skip ci]`），因此随包分发的基线始终等于最新一次发布；已在用的设备无需等待新固件，直接在 `规则基线` 页点“更新”即可拿到同一份数据。

> API 监听自动探测失败时回退到 `127.0.0.1:9199`，不再回退 `0.0.0.0`，避免把带认证的 API/WebUI 暴露到包括 WAN 在内的所有接口。若需非回环监听，请显式设置 `api.http.listen` 并配置 TLS 与防火墙。

## 快速开始

1. 按下面的“构建与安装”把插件装进固件或路由器。
2. 打开 `Services -> OxiDNS -> Configuration -> Settings` 子标签的 `API credentials`，点 `Generate credentials`，立即复制并保存。凭据写入 `/etc/oxidns/api-auth.env`（权限 `0600`），不会写入 UCI。旧版 UCI 密码可用 `Migrate UCI password` 一键迁移并清除。
3. 在 `Configuration -> 配置文件` 子标签按需编辑 `config.yaml`：`Validate` 只校验编辑器内容，`Save` 只写盘（运行中的内核仍用旧配置），`Save & Restart` 写盘并应用（优先走内核 `/api/reload` 原地重载，不断流；仅当 API 不可用时回退到完整重启），`Reload from device` 用设备当前文件覆盖编辑器（有本地修改时会先确认）。若文件在页面打开后被别处改动，冲突弹窗可用“从设备重新加载”放弃本地修改，或用“重新加载并重试”刷新基准后把编辑器内容覆盖写回。配置里使用 `${OXIDNS_API_USER}` / `${OXIDNS_API_PASS}` 引用凭据；用户名写法与密码完全一致：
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

模板已包含完整分流链：隐私短路 → 缓存 → 内网 → `geosite:cn` + 国内域名列表 + 动态学习 → 国外兜底 → 出口转内销 → TTL 收敛。国内 / 国外上游使用 `consensus` 裁决，`has_wanted_ans` 只观测 CNAME-only / NODATA，不改应答；同时包含 `query_recorder`、`metrics_collector`、定时快照重载和双栈 `:5333` 监听。

使用前按实际网络改这几处：

| 项目 | 模板默认值 | 说明 |
|---|---|---|
| Geo 数据路径 | `/usr/share/v2ray/geosite.dat`、`geoip.dat` | 与 `Assets -> Geo 数据` 保持一致 |
| 规则文件 | `/etc/oxidns/rules/` | 由规则基线自动补齐 |
| 学习缓存 | `/var/lib/oxidns/learned-cn.txt` | 插件管理文件，不要手工编辑 |
| 隐私 / 安全名单 | `privacy_domains`、`manual_block` 为空 | 按需填入自己的域名，隐私域名不写日志与审计 |
| 内网与本地应答 | `domain:lan`、`domain:home.arpa`、`192.0.2.10` 示例 | 换成内网域名和保留地址规划 |
| 上游地址与 `dial_addr` | 公共 DoH / DoT / DoQ | 按地区和网络修改；协议切换前先在 `Diagnostics -> Core probe (full)` 验证 |
| API 监听 | `127.0.0.1:9199` | 凭据由 LuCI 生成并注入，不要在 YAML 写明文 |
| 内网上游 | `udp://127.0.0.1:53` | 若 dnsmasq 在别的地址则修改，并开启预热端口跟随 |

模板刻意不写个人域名、固定网关和修订历史；DoH3 / pipeline 只留启用步骤注释，只有在探测确认 `pipeline supported` 后才建议开启。

## 域名预热（Prewarm）

预热会遍历清单里的每个域名，向 OxiDNS 的本地监听口发起 A 和 AAAA 查询。查询经过该监听入口的规则链并进入缓存后，客户端首次访问这些域名时就能直接命中。**协议、目标 IP、端口默认全部从 `config.yaml` 的 `listen` 自动推导**，不用手填。

| 项目 | 默认值 |
|---|---|
| 启用 | 开 |
| 协议 | `auto`：先 UDP，整轮无应答才用 TCP 重试；也可固定 UDP / TCP |
| 目标 | 从 `config.yaml` 的 `udp_server` / `tcp_server` `listen` 推导：通配绑定→`127.0.0.1:端口`，绑定具体 IP→该 IP |
| 周期 | 1200 秒（约 20 分钟，须小于缓存 `lazy_cache_ttl`） |
| 清单 | 包内默认 75 个域名，可在页面增删 |
| 并发 | 4 |
| 单次查询超时 / 重试 | 2 秒 / 1 次 |

让预热生效只需要三件事：

- `config.yaml` 里有 `cache` 插件，并且它在预热目标入口实际执行的链路上；
- 页面"当前目标"显示的协议/地址/端口与 `config.yaml` 的 `listen` 一致；只有确实要覆盖时才在"高级：手动指定目标"里填；
- 路由器上有 `dig`（由 `bind-dig` 提供，已作为本插件依赖自动安装）。

**周期必须小于缓存的 `lazy_cache_ttl`**（模板为 1800 秒）：条目在 `TTL` 之后进入 stale 窗口，预热落在窗口内会触发后台刷新，缓存实际不断档。若周期大于 `lazy_cache_ttl`（旧的 3000 秒），条目会在下一轮预热前过期，出现冷真空期。页面会按检测到的 `lazy_cache_ttl` 实时提示当前周期是否合适。

预热固定使用 `dig` 指定 `@IP -p 端口` 查询，不再使用 BusyBox `nslookup`：不同固件的 `nslookup` 自定义端口写法不一致（`-port` / `-p` / 不支持），可能导致查询落到 53 端口而预热无效。

页面主区只读显示推导出的"当前目标"。需要覆盖时才展开"高级：手动指定目标"：`协议`（auto/UDP/TCP）、`Server IP`（回环或本机 RFC1918 私有地址，LAN 地址由后端从 `network.lan.ipaddr` 探测）、`端口`（`0` = 跟随 config.yaml）。高级项留空 / 为 0 即恢复"跟随配置"，UCI 中对应选项会被删除，后续改 `config.yaml` 监听口会自动跟上。`Run now` 不受总开关影响，可随时手动执行一轮。周期填 `0` 表示服务启动时执行一次。

日志里的 `answered N/M` 只表示 dig 拿到了应答，不等同于"回源刷新了 N 条缓存"——落在 fresh/stale 窗口内的查询可能直接由缓存应答、并不回源。

验证预热：

```sh
logread -t oxidns-prewarm              # 查看每轮结果
/usr/libexec/oxidns-prewarm --once     # 手动执行一轮
dig @127.0.0.1 -p 5333 youtube.com A   # 验证监听口在应答（端口以 config.yaml 为准）
```

## 规则基线

基线只包含 OxiDNS 实际加载的 2 份列表，构建时从上游拉取并校验，设备中不需要再做格式转换：

| 文件 | 用途 |
|---|---|
| `cn-domains.txt` | 国内域名长尾，配合 geosite 判定国内组 |
| `adguard-hostlist.txt` | AdGuard HostlistsRegistry 规则 |

广告拦截的域名部分由 `geosite.dat` 的 `category-ads-all` 承担。自建的 `NetForgeCN/v2ray-rules-dat` 已把 anti-AD、AdRules、neoDevHost、netforge-ads 四个标签合并进 `category-ads-all`，因此独立的 `anti-ad-domains.txt` / `adrules-domains.txt` / `neodevhost-domains.txt` 已从配置、基线与构建脚本中移除，避免每条查询重复查询数张几乎完全相同的 trie。放行误杀请写 `allowlist.txt`（它在广告层之前）；AdGuard 的 `@@` 只在自己的 provider 内生效，不能放行 geosite 命中的域名。

`cn-domains.txt` 由 dnsmasq-china-list 在构建机上转换生成，原始 conf 不随包分发。规则更新由 `Rules` 页统一处理，先校验再替换；校验不通过时自动保留上一版。

## DNS 劫持（DNS Hijack）

开启后会把局域网发往 53 端口的 DNS 请求（TCP + UDP、IPv4 + IPv6）用 fw4 redirect 重定向到本机 OxiDNS 监听地址，局域网设备无需单独改 DNS。目标端口默认从 `config.yaml` 的 `udp_server` / `tcp_server` 自动读取，也可在页面手动指定。

- 状态以 `/etc/config/firewall` 里的 `oxidns_hijack*` 段为准；只改这些带 `oxidns-dns-hijack` 标记的段，不动其它防火墙规则。
- 显式写入 `family=any`——fw4 对未指定 family 的 redirect 按 IPv4 兜底，不写会漏掉 IPv6 的 53 查询。安装时也会幂等修复旧版留下的段。
- 关闭时只删除受管段并重载防火墙，不影响其它规则。
- 劫持后来自局域网设备的查询会带真实客户端 IP，日志与统计不再全是 `127.0.0.1`。

注意：劫持的端口必须和 OxiDNS 的实际监听一致；若 `config.yaml` 用了非标准端口或经过端口映射，请切到手动模式填写真实端口。

## Geo 数据（Geo Data）

`Geo Data` 页管理 OxiDNS 的 `geosite.dat` 与 `geoip.dat`（供配置里的 `geosite_cn` / `geoip_cn` 等 provider 使用，落点 `/usr/share/v2ray`）。

默认下载地址指向自建的 **`NetForgeCN/v2ray-rules-dat`** release 资产：以 Loyalsoldier 全集为基础，额外合并 `netforge-antiad` / `netforge-adrules` / `netforge-neodev` / `netforge-ads` 广告标签（都并入 `category-ads-all`）。默认 URL 由固件 `runtime-pins.json` 中的固定 tag 生成，不再跟随可变的 `releases/latest`；对应 SHA-256 也在同一文件里，下载时强制校验，缺失或失配即失败并保留现有数据。自定义 URL 仍允许，但必须同时填写 64 位十六进制 SHA-256 pin；未填会在保存阶段被拒绝。

| 项目 | 默认值 |
|---|---|
| GeoIP 地址 | `https://github.com/NetForgeCN/v2ray-rules-dat/releases/download/<pinned-tag>/geoip.dat` |
| GeoSite 地址 | `https://github.com/NetForgeCN/v2ray-rules-dat/releases/download/<pinned-tag>/geosite.dat` |
| 存储目录 | `/usr/share/v2ray` |
| SHA-256 | `/usr/share/oxidns/runtime-pins.json` 的 `geoip.sha256` / `geosite.sha256` |

下载地址与存储目录都可在页面修改并一键恢复默认；下载先写临时文件再原子替换，失败时保留现有文件，勾选「下载后重启」可在成功后让新数据立即生效。更新 `runtime-pins.json` 的 geo tag/hash 时，需与 `buddycompile` 的 `pins/rules-dat.mk` 保持一致。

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

硬依赖（选中插件会一起选中）：`oxidns-core`、`oxidns-rules-baseline`、`bind-dig`（预热用 `dig`）、`coreutils-stat`（凭据文件权限检测用 `stat`，精简镜像仍可回退到 `ls -ld`），以及 LuCI/rpcd 基础组件 `luci-base`、`rpcd`、`jsonfilter`、`uclient-fetch`、`ca-bundle`。产物在 `bin/packages/<架构>/`。

OpenWrt 25.12 及更新版本的 LuCI 要求每个 JS 模块都返回 `baseclass.extend()` / `view.extend()` 生成的类构造器；本插件所有视图与 `parts/*` 模块都已按此实现（LuCI 的 `require` 会 `new` 这个类并把实例交给调用方）。

**25.12 的 busybox 没有 `od` / `base64` applet，镜像里也没有 `openssl`**，所以插件不依赖其中任何一个：生成随机凭据时依次尝试 `openssl rand -base64` → `base64` → `od`，三者都不存在时用纯 busybox 的 `dd if=/dev/urandom | tr -dc` 循环取足 32 位。上传内核的 ELF 头校验用 `dd | cmp` 比对 4 字节参考文件，不再解析 `od` 输出。

**apk 与 `IPKG_INSTROOT`**：25.12 用 apk 安装，apk 不会导出 `IPKG_INSTROOT`，而是在目标根里 chroot 执行脚本。`postinst` / `postrm` 因此额外用 `[ -d /proc/1 ]` 判断是否真的在运行中的系统上，避免镜像构建阶段去改 `uci` 配置。`scripts/build-luci-package.sh` 同时产出 `.ipk`（opkg）和 `.apk`（apk），按固件类型取用即可。

**25.12.6 验证**：已在 OpenWrt 25.12.6 的 x86/64 rootfs 与 LuCI `openwrt-25.12` 分支前端上跑通 `scripts/runtime-check-2512.sh`（仅 busybox 的凭据/ELF 校验路径）、`scripts/run-flow-2512.sh`（安装后的凭据生成、配置保存/备份/冲突、预热流程）和 `scripts/luci-client-check.mjs`（57/57）。纯 rootfs 没有 `oxidns` 内核时，`run-flow-2512.sh` 会临时放一个只用于测试的 `check` stub，真实设备始终使用内核本体。

支持 x86_64、aarch64、i386、ARM hard-float（cortex 映射 armv7，其余映射 armv6）；soft-float ARM 不能直接使用官方 hard-float（eabihf）内核。MIPS 等未发布 musl 内核的架构**无法用 buildroot 打包内置内核**（`oxidns-core` 是硬依赖）；可以走下面的“快速打包”不嵌入内核，再从 `Core` 页上传适配的内核。

### 方式二：快速打包

需要 `node` 22、`tar`、`gzip` 以及 `sha256sum`（macOS 用 `shasum -a 256`）：

```sh
git clone https://github.com/NetForgeCN/luci-app-oxidns.git
cd luci-app-oxidns

# 只打插件，内核到页面安装；版本号默认读取根目录 Makefile
./scripts/build-luci-package.sh 0.2.0 dist

# 内置内核 + 规则基线（按路由器架构选 release 资产），先下载再校验
curl -fL -O https://github.com/svenshi/oxidns/releases/download/v1.7.1/oxidns-x86_64-unknown-linux-musl.tar.gz
curl -fL -O https://github.com/NetForgeCN/luci-app-oxidns/releases/download/rules-v2026.11.24.0419/oxidns-rules-baseline-2026.11.24.0419.tar.gz
cat > sha256sums.txt <<'EOF'
6c82984e477d70d0c9259a6c7997496e248c78a384b2b7585908bba7f4af854c  oxidns-x86_64-unknown-linux-musl.tar.gz
1084a9aa8a7986c6159fbeba78433ff64c26567bfe0f782822fc3898023b2a6a  oxidns-rules-baseline-2026.11.24.0419.tar.gz
EOF
sha256sum -c sha256sums.txt
./scripts/build-luci-package.sh 0.2.0 dist-embedded \
	oxidns-x86_64-unknown-linux-musl.tar.gz \
	oxidns-rules-baseline-2026.11.24.0419.tar.gz \
	6c82984e477d70d0c9259a6c7997496e248c78a384b2b7585908bba7f4af854c \
	1084a9aa8a7986c6159fbeba78433ff64c26567bfe0f782822fc3898023b2a6a
```

脚本强制要求这两个归档的 SHA256，校验失败或归档里含绝对路径、`..`、链接、设备文件时立即退出。升级内核或基线版本时，请同步更新 `oxidns-core/Makefile` / `oxidns-rules-baseline/Makefile` 中的哈希和上面的校验值。

安装（本地包未签名，先校验构建脚本生成的 `sha256sums.txt` 再安装）：

```sh
sha256sum -c sha256sums.txt
opkg install luci-app-oxidns_*.ipk
opkg install luci-i18n-oxidns-zh-cn_*.ipk
# apk 系统：校验通过后安装
apk add ./luci-app-oxidns_*.apk ./luci-i18n-oxidns-zh-cn_*.apk
```

若 apk 因本地包未签名而拒绝安装，请仅在对 `sha256sums.txt` 校验通过之后使用 `--allow-untrusted`。

## 持久化与升级

- 内核和 WebUI 放在持久区 `/etc/oxidns/core/`，`/usr/bin/oxidns`、`/usr/share/oxidns/webui` 只是指向它的符号链接；
- LuCI 页面、rpcd 后端和 `/etc/init.d/oxidns` 由软件包安装在 `/usr`，刷固件时会被新固件中的版本覆盖；配置、规则和内核留在 `/etc`；
- `/etc/oxidns`、`/etc/config/oxidns` 加入 `/etc/sysupgrade.conf`，配置跨固件升级保留；
- 开机时自动补齐缺失的符号链接和规则文件；
- 升级固件时勾选“保留配置”，刷完需要重新安装一次插件，才能恢复 `/usr` 下的页面、rpcd 与 init 脚本（持久的内核/配置无需再次下载）；
- 内核升级用 `Core -> Check Update`，规则升级用 `Rules` 页，二者互不影响。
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
| 规则基线（只读） | `/usr/share/oxidns/rules-baseline` |
| 规则工作副本 | `/etc/oxidns/rules` |
| 预热清单 | `/etc/oxidns/prewarm.txt` |
| 服务脚本 | `/etc/init.d/oxidns` |

## 许可与致谢

GPL-3.0-or-later，详见 [LICENSE](LICENSE)。基于 [svenshi/luci-app-oxidns](https://github.com/svenshi/luci-app-oxidns) 和 [svenshi/oxidns](https://github.com/svenshi/oxidns) 构建，感谢上游作者的贡献。
