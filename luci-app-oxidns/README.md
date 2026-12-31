# luci-app-oxidns（NetForgeCN）

[English](./README.en.md)

OpenWrt 上的 OxiDNS 管理插件。安装后 `服务 -> OxiDNS` 提供内核、配置、服务、日志和预热管理；Geo 与规则数据由内核按配置自动下载、校验并重载，无需独立规则包或 Geo 页面。基于 [svenshi/luci-app-oxidns](https://github.com/svenshi/luci-app-oxidns) 开发，以 GPL-3.0-or-later 发布。

## 核心能力

| 能力 | 说明 |
|---|---|
| 内核随包分发 | buildroot 打包时由 `oxidns-core` 内置官方核心、WebUI 与默认配置；快速包不含内核，可从 `配置 -> 内核` 安装 |
| Geo 数据每日更新 | 配置模板内置 `geo_download` 与 03:00 cron，拉取 `NetForgeCN/v2ray-rules-dat` 最新发布，按同发布 `.sha256sum` 校验后原子替换并重载 |
| 规则并入 Geo 数据 | 广告与国内域名是 `geosite.dat` 的 `category-ads-all` / `cn` 标签；误杀放行写 `/etc/oxidns/rules/allowlist.txt` |
| 域名预热 | `配置 -> 预热` 按 A / AAAA / HTTPS 查询填充缓存，可另外开启动态预热 |
| 内核管理 | `配置 -> 内核` 安装、上传、检查更新、修复或移除内核 |
| WebUI 凭据托管 | 用户名与密码存 `/etc/oxidns/api-auth.env`（`0600`），以 `${OXIDNS_API_USER}` / `${OXIDNS_API_PASS}` 注入配置，UCI 与 YAML 不写明文 |
| DNS 劫持 | `配置 -> DNS 劫持` 将 LAN 53 端口重定向到本机监听，覆盖 TCP/UDP 与 IPv4/IPv6 |
| 日志与上游探测 | 关键词 + `plugin` / `qtype` / `rcode` 过滤；`Diagnostics` 提供内核完整探测与 dig 上游探测 |

## 页面一览

界面分为四个工作区，导航入口在 LuCI 侧栏：

| 工作区 | 子标签 | 用途 |
|---|---|---|
| `Runtime` 运行状态 | — | 内核/服务状态、WebUI 入口、配置路径、诊断快捷入口、原地重载按钮 |
| `Metrics` 指标 | 概览 | 关键指标、查询趋势、流量构成与「深入观测」明细区（常驻展开） |
| `Metrics` 指标 | 域名 | 查询统计、缓存条目（浏览/筛选删除/清空）、查询记录 |
| `Metrics` 指标 | 插件 | 定时任务、缓存状态、匹配器、动态规则与重载 |
| `Metrics` 指标 | 全部指标 | 全部采集指标、分类导航与搜索 |
| `Diagnostics` 诊断 | — | 内核完整探测（串行基线 + 管线、dial_addr / bootstrap / outbound）、dig 上游探测、日志过滤 |
| `Configuration` 配置 | 配置文件 | Ace YAML 编辑器（语法诊断、折叠、查找替换）、校验、保存 `config.yaml` |
| `Configuration` 配置 | 设置 | 仓库、bundle、代理、路径、日志与 API 凭据管理 |
| `Configuration` 配置 | DNS 劫持 | LAN 53 端口重定向开关、目标端口来源、防火墙段状态 |
| `Configuration` 配置 | 预热 | 预热开关、域名清单、目标地址与周期、手动执行 |
| `Configuration` 配置 | 内核 | 安装、上传、升级、修复或移除内核 |

### 安全边界

- **内核上传默认关闭**：需在 `配置 -> 设置` 勾选 `允许手动上传内核`，且登录用户具备 `luci-app-oxidns-core-upload` ACL 组权限（root 默认具备）。上传文件必须与 `/usr/share/oxidns/runtime-pins.json` 中**本机架构**的信任根一致：官方 release `.tar.gz` 归档匹配 `core.targets.<arch>.sha256`（5 个发布架构均有），或单二进制匹配 `core.targets.<arch>.binary_sha256`（仅发布了二进制摘要的架构有，目前为 x86_64）；缺少匹配 pin 时拒绝安装（fail closed）。因此上传通道只能还原固件 pin 定的官方内核，不能安装任意或自编译内核。
- **Geo 数据校验**：core 将 `.dat` 与同发布的 `.sha256sum` 下载到 `/var/lib/oxidns/geo-staging`，`oxidns-geo-verify` 校验通过后才原子替换 `/usr/share/v2ray` 中的文件；下载或校验失败保留旧文件。
- **ACL 分组**（`/usr/share/rpcd/acl.d/luci-app-oxidns.json`）：`luci-app-oxidns` 为本地读写；`luci-app-oxidns-diagnostics` 为会出网或读取核心缓存的只读方法（`core_update_check`、`upstream_probe`、`core_probe`、`plugin_api_get`）；`luci-app-oxidns-core-upload` 为内核上传。root 默认拥有全部组；受限账号如需完整探测或插件缓存明细，需额外授予 diagnostics 读权限。

## 快速开始

1. 按「构建、安装与发版」安装插件。
2. 打开 `配置 -> 设置` 的 `WebUI 凭据`，点 `生成凭据` 并复制保存。这是**内置 OxiDNS WebUI 与管理 API 的 Basic Auth 口令**，与 LuCI 登录密码无关。凭据写入 `/etc/oxidns/api-auth.env`（`0600`），保存或轮换后自动重启正在运行的内核使其生效；凭据缺失、权限不安全或只有一半时，`/etc/init.d/oxidns` 会自动生成新凭据，可在 `查看凭据` 查看。

   ```yaml
   api:
     http:
       auth:
         type: basic
         username: "${OXIDNS_API_USER}"
         password: "${OXIDNS_API_PASS}"
   ```

   设置页填写的 GitHub token 与下载代理（可能含口令）保存在 `/etc/config/oxidns`，该文件固定为 root-only 0600。

   管理 API 默认只监听回环：模板为 `127.0.0.1:9199`；首次生成默认配置时探测 LAN IP 写入 `<LAN_IP>:9199`，探测失败回退 `127.0.0.1:9199`，不回退通配监听。Basic Auth 以 Base64 传输凭据，不是加密；远程访问请启用 TLS 或经 VPN 暴露。
3. 在 `配置 -> 配置文件` 编辑 `config.yaml`：`校验` 只校验编辑器内容，`保存` 只写盘（运行中的内核仍用旧配置），`保存并重启` 写盘后硬重启并等待 API 就绪（使 `log.level` 等启动期设置生效），`保存并重载` 写盘后调用内核 `/api/reload` 原地重载不中断 DNS，`从设备重新加载` 用设备当前文件覆盖编辑器。每次保存前自动备份。
4. 在 `运行状态` 启动服务并启用开机自启。
5. 在 `配置 -> 预热` 确认当前目标与 `config.yaml` 的监听一致，可点 `立即预热` 执行一轮。
6. 在 `诊断` 页的 `内核完整探测` 用内核 `oxidns probe upstream` 探测配置中的上游（自动套用 `dial_addr` / `bootstrap` / `outbound`，覆盖 DoQ 与 DoH3）；下方 `上游探测` 为 dig 路线。

### 完整配置模板

插件随包提供只读模板 `/usr/share/oxidns/config.full.yaml`，不会覆盖现有 `/etc/oxidns/config.yaml`。新设备可先复制再编辑：

```sh
cp /usr/share/oxidns/config.full.yaml /etc/oxidns/config.yaml
/etc/init.d/oxidns reload
```

模板包含完整分流链（隐私短路 → 缓存 → 内网 → `geosite:cn` 与国内域名、Apple 直连、动态学习 → 预热专区 → 国外兜底 → 出口转内销 → TTL 收敛），matcher 与拦截执行器均为命名插件，国内/国外上游使用 `consensus` 裁决，`query_recorder`、`metrics_collector`、四个各 8192 条的缓存实例与双栈 `:5335` 监听。使用前按实际网络核对（文件开头有完整修改清单）：

| 项目 | 模板默认值 | 说明 |
|---|---|---|
| Geo 加载目录 | `/usr/share/v2ray` | 由 `geo_download` 下载到 `/var/lib/oxidns/geo-staging`，经 `oxidns-geo-verify` 校验后原子替换 |
| 放行清单 | `/etc/oxidns/rules/allowlist.txt` | 由 LuCI 管理，匹配域名在广告层之前放行 |
| 学习缓存 | `/var/lib/oxidns/learned-cn.txt` | 插件管理文件，不要手工编辑 |
| 隐私 / 安全名单 | `private-*.example.invalid`、`block-*.example.invalid` 占位条目 | 换成自己的域名或清空 `exps: []`；隐私域名不写日志与审计 |
| 内网示例 | `domain:lan`、`domain:home.arpa`、`192.0.2.0/24` | 换成自己的内网域名与保留地址 |
| 上游与 `dial_addr` | 阿里 DoH / DNSPod DoH / 阿里 DoQ；Quad9 DoT + Google DoT；Quad9 DoT 隐私链 | 按地区修改；切换协议前先用 `内核完整探测` 验证 |
| API 监听 | `127.0.0.1:9199` | 凭据由 LuCI 生成并注入，不要在 YAML 写明文 |
| 内网上游 | `udp://127.0.0.1:53` | 若 dnsmasq 在别的地址则修改，并开启预热目标跟随 |

## 域名预热

固定清单预热会对清单中的每个域名向本地 OxiDNS 监听口发起 A / AAAA / HTTPS（TYPE65）查询，经过规则链后进入缓存；目标协议、IP 与端口默认从 `config.yaml` 的 `listen` 推导，也可在「高级：手动指定目标」覆盖。默认周期 300 秒、并发 4、单次超时 2 秒；默认清单位于 `/usr/share/oxidns/prewarm.default.txt`，可在页面增删。`立即预热` 不受总开关影响。

**周期必须小于缓存的 `lazy_cache_ttl`**（模板为 900 秒）：条目在 TTL 之后进入 stale 窗口，周期落在窗口内可触发后台刷新，避免冷真空；页面会根据检测到的 `lazy_cache_ttl` 实时提示。查询使用 `dig` 显式指定 `@IP -p 端口`（由 `bind-dig` 依赖提供）。日志里的 `answered N/M` 仅表示 `dig` 拿到了应答，不等同于回源刷新了 N 条缓存。

动态预热（Warm Keeper）由独立开关 `oxidns.prewarm.warm_keeper` 控制：从查询记录按 30 分钟加权热度与不同自然日累计发现高频域名，只预热被 OxiDNS 明确判定为国外的域名；晋升池每日检查冷域名，连续 15 天无真实客户端查询即退出。保存开关后两个预热进程都会在 5 秒内生效；健康状态、晋升池与冷域名检查结果见预热页「动态预热状态」。

```sh
logread -t oxidns-prewarm              # 查看每轮结果
/usr/libexec/oxidns-prewarm --once     # 手动执行一轮
dig @127.0.0.1 -p 5335 youtube.com A   # 验证监听口（端口以 config.yaml 为准）
```

## Geo 与规则数据

没有独立规则包或 Geo 页面。广告与国内域名都在 `geosite.dat` 里，由自建的 `NetForgeCN/v2ray-rules-dat` 生产：`category-ads-all` 合并了 anti-AD、AdRules、neoDevHost、netforge-ads，`cn` 来自 dnsmasq-china-list。

| 项目 | 默认值 |
|---|---|
| GeoIP 地址 | `https://github.com/NetForgeCN/v2ray-rules-dat/releases/latest/download/geoip.dat` |
| GeoSite 地址 | `https://github.com/NetForgeCN/v2ray-rules-dat/releases/latest/download/geosite.dat` |
| 加载目录 | `/usr/share/v2ray` |
| 更新周期 | 每天 03:00（Asia/Shanghai），下载后依次重载 geo provider |
| 完整性校验 | 同发布 `.sha256sum`，由 `oxidns-geo-verify` 校验；不写入固件 pin |

`startup_if_missing` 为 `false`：开机时上行链路可能尚未就绪，避免启动阶段下载失败中止核心。首份文件由固件 `v2ray-geoip` / `v2ray-geosite` 包提供；`runtime-pins.json` 里的 geo 条目只记录固件自带数据的出处，不参与运行时更新。要改地址或周期，编辑 `/etc/oxidns/config.yaml` 的 `geo_download` 与 `maintenance_cron`。放行误杀写 `/etc/oxidns/rules/allowlist.txt`。

## DNS 劫持

开启后用 fw4 redirect 将 LAN 发往 53 端口的 DNS 查询（TCP + UDP、IPv4 + IPv6）重定向到本机 OxiDNS 监听地址，局域网设备无需改 DNS。

- 状态以 `/etc/config/firewall` 中的 `oxidns_hijack*` 段为准，只修改带 `oxidns-dns-hijack` 标记的段；关闭时只删除受管段并重载防火墙。
- 显式写入 `family=any`，避免 fw4 对未指定 family 的 redirect 按 IPv4 兜底而漏掉 IPv6。
- 目标端口默认从 `config.yaml` 的 `udp_server` / `tcp_server` 读取，非标准端口或端口映射时请在页面手动指定。
- 劫持后日志与统计能看到真实客户端 IP，而不是全是 `127.0.0.1`。

## 构建、安装与发版

### OpenWrt buildroot（可编进固件）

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

硬依赖：`oxidns-core`、`v2ray-geoip` / `v2ray-geosite`、`bind-dig`、`curl`、`coreutils-stat`（精简镜像可回退 `ls -ld`）、`luci-base`、`rpcd`、`jsonfilter`、`uclient-fetch`、`ca-bundle`。产物在 `bin/packages/<架构>/`。支持 x86_64、aarch64、i386 与 ARM hard-float（cortex 映射 armv7，其余映射 armv6）；soft-float ARM 不能直接使用官方 eabihf 内核。MIPS / armv5 等未发布 musl 内核的架构有运行时识别但无发布资产、也无 `runtime-pins.json` pin，`Core` 页的安装/升级返回 `unsupported_target`，上传返回 `upload_pin_mismatch`（fail closed）；此类架构无法通过本插件安装内核，需要固件侧自带对应架构的 `oxidns-core` 与 pin，或使用上述 5 个受支持架构的设备。

### 快速打包

需要 Node.js 22、`tar`、`gzip` 与 `sha256sum`（macOS 用 `shasum -a 256`）：

```sh
git clone https://github.com/NetForgeCN/luci-app-oxidns.git
cd luci-app-oxidns

# 只打插件，内核到页面安装
./scripts/build-luci-package.sh 0.5.19 dist

# 内置内核（按路由器架构选 release 资产），先下载再校验
curl -fL -O https://github.com/svenshi/oxidns/releases/download/v1.7.1/oxidns-x86_64-unknown-linux-musl.tar.gz
cat > sha256sums.txt <<'EOF'
6c82984e477d70d0c9259a6c7997496e248c78a384b2b7585908bba7f4af854c  oxidns-x86_64-unknown-linux-musl.tar.gz
EOF
sha256sum -c sha256sums.txt
./scripts/build-luci-package.sh 0.5.19 dist-embedded \
	oxidns-x86_64-unknown-linux-musl.tar.gz \
	6c82984e477d70d0c9259a6c7997496e248c78a384b2b7585908bba7f4af854c
```

脚本强制要求内嵌归档的 SHA256，并拒绝含绝对路径、`..`、链接或设备文件的归档。快速包不产出 `oxidns-core`，也不声明对它的依赖，内核由 `Core` 页安装或随 buildroot 固件提供。

安装（本地包未签名，先校验构建脚本生成的 `sha256sums.txt`）：

```sh
sha256sum -c sha256sums.txt
opkg install luci-app-oxidns_*.ipk
opkg install luci-i18n-oxidns-zh-cn_*.ipk
# apk 系统（OpenWrt 25.12+），校验通过后安装
apk add --allow-untrusted ./luci-app-oxidns_*.apk ./luci-i18n-oxidns-zh-cn_*.apk
```

Release 中的 `.apk` 是 OpenWrt 25.12 的原生 ADB 格式（文件头 `ADBd`，由 `apk mkpkg` 生成），需要 apk-tools 3.x；旧系统请用 `.ipk`。安装包未签名，请务必先完成 `sha256sum -c` 校验。

### 在 OpenWrt 上一键升级到最新 Release

在路由器上以 root 执行 `scripts/oxidns-openwrt-upgrade.sh`：自动识别 `apk`/`opkg`，从最新 release 的 `sha256sums.txt` 推导实际包名（含 `-rN` 修订号），校验 SHA-256 后只升级 `luci-app-oxidns` 与中文语言包。升级前把 `/etc/oxidns` 和 `/etc/config/oxidns` 备份到 `/tmp/oxidns-backup-<时间戳>`；不改动 `config.yaml`、`api-auth.env`、core 二进制与 Geo 数据。

```sh
wget -qO- https://raw.githubusercontent.com/NetForgeCN/luci-app-oxidns/main/scripts/oxidns-openwrt-upgrade.sh > /tmp/oxidns-openwrt-upgrade.sh
sh /tmp/oxidns-openwrt-upgrade.sh
# 如需固定版本：
VERSION=0.5.19 sh /tmp/oxidns-openwrt-upgrade.sh
```

支持 `REPO`、`API`、`BASE` 环境变量覆盖以适配镜像源。core 二进制的在线升级仍请使用 LuCI 的 Core 页面。

### 独立发版

`.github/workflows/standalone-release.yml` 只依赖本仓库源码：打包 `luci-app-oxidns` 与 `luci-i18n-oxidns-zh-cn`（`.ipk` + 原生 ADB `.apk`），按 `root/usr/share/oxidns/runtime-pins.json` 校验并暂存 5 个架构的核心 tarball，连同 `sha256sums.txt` / `SHA256SUMS.core` 一起发布（共 11 个资产）。核心是上游预编译的 Rust 二进制，本仓库不编译 Rust。

一键发版（本地校验 → 提交并推 `main` → 推 `vX.Y.Z` tag 触发 CI → 等待结果）：

```sh
./scripts/release-trigger.sh            # 自动 patch+1，例如 0.5.19 -> 0.5.20
./scripts/release-trigger.sh 0.5.19     # 或指定版本号
./scripts/release-trigger.sh --dry-run  # 只查看计划
```

也可在 Actions 页面手动运行 `Standalone release`：分支选 `main`，输入与 `Makefile` 的 `PKG_VERSION` 一致的版本号。手动 `Release` 工作流必须选择单一谱系：`source`（本仓库源码 quick 包）或 `buddy`（与固件逐字节一致的 `buddy-latest` apk，且版本必须匹配），不会把两种来源混进同一 tag。已发布 tag 不可覆盖；历史 tag 映射见 [CHANGELOG.md](CHANGELOG.md)。本地演练核心校验：

```sh
sh scripts/fetch-core-assets.sh dist-core
(cd dist-core && sha256sum -c SHA256SUMS.core)
```

## 本地校验

开发依赖在 `package.json` / `package-lock.json` 中固定（仅测试与 lint 工具，固件包不含任何 npm 运行依赖）：

```sh
npm ci                 # 安装固定版本的 jsdom / eslint
npm test               # 统一入口：lint + node:test + 架构/服务/集成/打包断言
npm run lint           # ShellCheck + ESLint
npm run test:unit      # 仅 node:test 单测
```

浏览器端断言需要一份真实 LuCI 客户端资源；CI 按 `.luci-res.lock` 中固定的 `openwrt/luci` commit 拉取，本地可设置 `LUCI_RES` 指向 `modules/luci-base/htdocs/luci-static/resources` 后运行 `npm test`（或 `npm run test:client`）。未设置时浏览器断言跳过，其余检查照常执行。

## 持久化与升级

- 内核与 WebUI 放在 `/etc/oxidns/core/`，`/usr/bin/oxidns`、`/usr/share/oxidns/webui` 是指向它的符号链接；启动时自动补齐缺失链接。
- LuCI 页面、rpcd 后端和 `/etc/init.d/oxidns` 安装在 `/usr`，刷固件时会被覆盖；配置、规则工作副本与内核留在 `/etc`。
- `/etc/oxidns/config.yaml`、`prewarm.txt`、`rules`、`api-auth.env`、`core` 与 `/etc/config/oxidns` 逐项写入 `/etc/sysupgrade.conf` 与 `/lib/upgrade/keep.d/luci-app-oxidns`；查询审计库位于 tmpfs（`/tmp/oxidns-query.sqlite`），不写闪存、不进备份，升级或重启后自动清零。勾选「保留配置」升级后需重装一次插件以恢复 `/usr` 下的文件。
- 内核用 `配置 -> 内核` 的 `检查更新` 升级；Geo 数据由配置里的 `geo_download` + cron 更新，二者互不影响。服务启动时会把内核工作目录中的 `webui` 链接到 `/usr/share/oxidns/webui`（仅当 `api.http.webui.root` 指向该受管路径），使内核自升级更新的是实际服务的页面。
- 信任根策略：默认以 `runtime-pins.json` 的 SHA-256 为唯一信任根（无 pin 即 fail-closed）。手工设置 `option allow_unpinned_release '1'` 后，无固件 pin 时允许按 GitHub 发布条目的 `assets[].digest` 与下载 SHA-256 校验更新；上传核心仍始终要求本机架构 pin。明文 WebUI 凭据读取/轮换由独立 ACL 组 `luci-app-oxidns-credentials` 控制，核心上传暂存与安装分别由 `luci-app-oxidns-core-upload-stage` 与 `luci-app-oxidns-core-upload` 控制，仅授予需要的管理员。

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

GPL-3.0-or-later，详见 [LICENSE](LICENSE)。[LICENSE](LICENSE) 为未经改动的 GPL-3.0 标准全文；本项目按 GPL-3.0-or-later 授权（可使用 GPL-3.0 或其后续版本）。内置的 Ace Editor 为 BSD-3-Clause，见 `htdocs/luci-static/resources/oxidns-ace/LICENSE`。基于 [svenshi/luci-app-oxidns](https://github.com/svenshi/luci-app-oxidns) 与 [svenshi/oxidns](https://github.com/svenshi/oxidns) 构建，感谢上游作者的贡献。
