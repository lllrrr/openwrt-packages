# CFPick —— Debian / Ubuntu 独立版

这是 **CFPick** 的 Debian/Ubuntu 独立实现，与 OpenWrt 的 [`luci-app-cfpick`](../README.md) 共用同一套 Python 引擎，位于主分支。
它不再依赖 OpenWrt 与 PassWall，而是**自带代理内核模块**：目前提供 **mihomo** 与 **Xray-core**
两个可切换、可分别升级的内核，用节点分享链接拉起本地 SOCKS，把每个候选 Cloudflare IP 临时写进
内核配置，先做延迟初筛，再对最优候选做真实下载实测，最后把结果导出为 CSV/JSON，并提供一个
Python3 标准库实现的 Web 可视化页面。

> 与 OpenWrt 版的定位差异：OpenWrt 版会把最优 IP 写回 PassWall / hosts / MosDNS 等运行配置；
> Debian 版**默认只导出结果**（`result.csv`、`result.json`、`best.json`），不修改系统
> hosts、DNS 或代理客户端配置，避免误改生产环境。唯一的可选写回是 **Cloudflare DDNS**：
> 只有显式启用、并且节点单独填写了 DDNS 域名时才会写 DNS，默认关闭。

## 功能

* **可切换、可升级的内核模块**：内置 **mihomo**（MetaCubeX/mihomo）与 **Xray-core**
  （XTLS/Xray-core）两个模块，从 GitHub Releases 按架构下载，保存在
  `/var/lib/cfpick/core/`。在 Web「内核」页选择当前使用的内核，并可分别安装/升级
  （支持指定版本标签），升级与应用本体解耦，互不影响；CLI 为
  `cfpick update-core --type mihomo|xray|all`。
* **节点分享链接即 worker**：支持 `vless://`、`vmess://`、`trojan://`、`ss://`、
  `hysteria2://`（含 REALITY、WS、gRPC、HTTP/2、XHTTP、obfs、v2ray-plugin 等常见参数）。
  每个节点是一个并行 worker，链接里的服务器地址会被候选 CF IP 替换，端口保持不变。
  当前内核为 Xray 时，hysteria2 节点和带 plugin 的 SS 节点会被跳过（Xray-core 不支持），
  其余 vless/vmess/trojan/ss 会从同一份链接解析结果转换成 Xray JSON 出站配置。
  Xray 支持 `xhttp` 传输（vless/vmess/trojan）；mihomo 的 xhttp 目前仅覆盖 VLESS。
* **延迟初筛 + 多探测 fail-fast**：每个 IP 探测 N 次，任意一次失败立即丢弃；全部成功才保留，
  再按 `tl` / `tll` / `tlr` 阈值过滤（延迟上限默认不限，见下方配置表说明）。
* **真实下载实测**：所有 worker 停止探测后，逐节点串行测延迟最优的前 N 个 IP（默认 5，最多 10）；
  当前已发布的最优 IP 优先实测，且每个机房（ASN）至少一个代表进入实测，放不下时数量按需略超 N；
  启用「每机房延迟通过名额」（`asn_slot_count`，默认 3）时，每个机房最多保留 N 个通过延迟的 IP，
  收满后跳过该机房剩余候选；下载阶段先测当前最优 + 每机房最低延迟代表，再按代表实测速度
  取 top-5 机房补测其剩余通过 IP（每机房最多名额数个）；同一 IPv4 /24 网段连续
  `subnet_fail_limit`（默认 5）个 IP 延迟不过时跳过该网段剩余候选；
  5 秒内不足 1 MB 的候选会被快速中止并判失败。
* **测速源（Ookla 优先，CF 备用）**：worker 拿到第一个有效延迟后，经该节点探测就近的 Ookla 公共
  测速点并缓存（缓存位于 `/var/lib/cfpick/ookla.tsv`，节点地址/端口/类型/SNI/路径变更后自动重探，
  未修改的节点直接复用）。正式测速固定下载 4.47 MB 文件；Ookla 不可达或失败时自动回退 Cloudflare
  `__down`。速度按「字节数 ÷（总时间 − 首字节时间）」计算，不把握手/TTFB 算进分母。
* **多 worker 调度**：并发上限可配；首个 worker 完成全部候选且取得有效结果时，其余 worker
  跑完当前 IP 即停（与 OpenWrt 版一致）。
* **限时迭代收敛**：每个节点独立循环，每遍只复测上一遍通过的 IP，直到时长结束或候选收敛到
  ≤ `iterate_converge_count`（迭代收敛阈值，默认 5、最多 3000，独立于下载候选数）。
* **复测现有最优**：`cfpick run retest` 只使用当前 `result.csv` 中该节点的行与链接里的原始 IP，
  不重新下载在线列表；复测也按机房控制，从上次结果按速度/延迟顺序只选前 `download_count` 个机房的 IP
  （IPv6/无 ASN 的 IP 按单个算一组）。
* **候选 IP 来源**：内置 IPv4/IPv6 CIDR 列表（每个 /24 取样，可选扫描整个 /24）、在线 CM 源
  （`IP:PORT#国家码` / `[IPv6]:PORT#国家码`，按列表分别过滤端口/国家（默认五个，可添加更多））、自定义文件、复测模式。
* **Web 可视化**：状态 3 秒轮询、开始/停止/复测、按节点分组的最优 IP、完整结果表、
  历史延迟折线图（Chart.js 本地内置，带 tooltip/点击详情）、增量日志、内核管理。
* **节点页独立控制**：每个 worker 行有「测速 / 复测 / 停止」三个按钮。测速/复测只跑这一个
  worker，不同 worker 的探测可以并行；停止只停该 worker 所属的运行，它跑完当前 IP 后进入
  下载实测并写回。下载/写回占用全局下载锁期间，所有 worker 按钮都会禁用。
* **结果导出**：`result.csv`、`result.json`、`best.json`；自动滚动保留 10 份 CSV，
  持久历史 `history.csv`（5000 行上限）。
* **定时任务**：所有任务都是普通的 crontab 行，可在 Web 面板改计划、切换
  `start` / `retest` / `test` / `replace` 类型、勾选节点、启停或增删；
  **不勾选节点 = 全部已启用节点**。删除节点时会同步清理任务里的节点引用，
  选择因此变空的任务会被删除，避免静默扩大成全部节点。
* **可选 Cloudflare DDNS**：每个节点可单独填写一个域名，测速结束后把该节点的最优 IP
  写入域名的 A/AAAA 记录；未填写域名的节点只测速，不碰 DNS。默认关闭，详见下文。
* **按节点并发**：同一节点同时只允许一个任务；重叠节点只跳过冲突的那几个，任务里其余
  节点继续。下载实测和写回全局排队，下载期间其他任务的探测暂停；每次只合并本次节点的结果。
* **停止语义**：停止只停各 worker 的探测；已跑完探测的任务仍会按自己的候选列表排队完成
  下载实测并写回，不会被停止请求丢掉。
* **下载失败复测**：某个节点的候选全部下载失败时，等其他节点的下载实测都结束后，按复测
  候选（当前 `result.csv` 行 + 节点 address/DDNS 解析）再完整测一轮；复测拿到有效下载速度
  才替换原结果，仍全失败则保留上一轮的延迟排序结果。用户手动停止时不做这轮复测。
* **成功后监测**：worker 取得有效结果后，自动派生一个后台监测进程，每 60 秒复测一次这个
  成功结果的延迟——普通节点测 `result.csv` 里该 worker 的最优 IP，配置了 DDNS 域名的节点
  测域名（先解析，优先用记录里仍指向的最优 IP）。一次失败（默认阈值 1，可配 1–10）即触发该 worker 的复测，且分两遍：
  先快速复测（延迟探测凑够 `download_count` 个候选即停，随即下载筛选），无论其成功与否，
  再正常复测一次（`cfpick run retest --node NAME`）；两遍都没有产出新结果时，
  第三轮改用普通测速候选重新拉取 IP 列表（`retest --refresh`）；下载实测全部失败的节点
  不算有效结果，不写回/不发 DDNS，也会触发刷新候选；该 worker 被下一次定时/手动任务占用时，监测进程立即
  退出让位，任务成功后重新拉起。每轮只做轻量 HEAD 探测（按 `probes` 次数），不重新选 IP、
  不写回、不占下载锁；下载实测进行期间自动跳过一次。状态显示在节点页每个 worker 的「监测 X ms」徽标，
  明细见 `/var/log/cfpick/monitor.log`。

## 环境要求

* Debian 11+ / Ubuntu 20.04+（Python 3.8+）
* `python3`（标准库即可，无第三方依赖）
* `curl`（延迟与下载探测）
* `cron`（可选，仅定时测速需要）
* 能访问 GitHub（下载 mihomo / Xray 内核）与你的节点

## 安装

### 一键部署（推荐）

在目标 Debian/Ubuntu 机器上执行：

```bash
curl -fsSL https://raw.githubusercontent.com/urbanescavenger/CFPick/main/debian/deploy.sh -o /tmp/cfpick-deploy.sh
sudo bash /tmp/cfpick-deploy.sh
rm -f /tmp/cfpick-deploy.sh
```

或者从仓库运行：

```bash
git clone https://github.com/urbanescavenger/CFPick.git
cd CFPick
sudo bash debian/deploy.sh
```

`deploy.sh` 会：

1. 安装依赖（git / curl / ca-certificates / cron / python3）；
2. 把主分支拉到 `/opt/cfpick-src`（已存在则更新）；
3. 调用 `install.sh` 安装/更新到 `/opt/cfpick`，保留已有配置；
4. 按需下载 mihomo / Xray 内核；
5. 重启 Web 服务并做 `/api/ping` 健康检查；
6. 打印 Web 地址、SSH 隧道命令、配置/结果/日志路径。

常用参数：

```bash
sudo bash debian/deploy.sh --core all
sudo bash debian/deploy.sh --listen 0.0.0.0 --token "$(openssl rand -hex 24)"
sudo bash debian/deploy.sh --core none          # 只升级程序，不动内核
sudo bash debian/deploy.sh --uninstall
sudo bash debian/deploy.sh --purge
```

默认安装/检查**当前配置使用的内核**（全新安装时是 mihomo，已安装时跳过）；
`--core all` 安装或升级两个内核，`--core xray` 单独安装 Xray。重新执行脚本即可升级程序，
已有 `/etc/cfpick/config.json` 不会被覆盖。

> 推荐先下载到文件再执行，既方便审查，也避免脚本与交互式 apt 共用 stdin。
> 脚本已尽量禁用 apt/dpkg 的交互提示；如果你仍想用管道方式，脚本可以运行，
> 但文件方式是更稳妥的默认做法。

### 手动安装

```bash
git clone https://github.com/urbanescavenger/CFPick.git
cd CFPick
sudo sh debian/install.sh
```

安装脚本会：

1. 复制程序到 `/opt/cfpick`（含 `uninstall.sh`）；
2. 创建 `/etc/cfpick/config.json`（权限 600）、`/var/lib/cfpick`、
   `/var/log/cfpick`；
3. 安装/启用并重启 `cfpick-web.service`（默认 `http://127.0.0.1:8787/`）；
   没有 systemd 的容器只打印手动启动命令；
4. 创建 `/usr/local/bin/cfpick` 命令。

已有配置不会被覆盖。

### 升级

推荐直接用 deploy 脚本做“只更新程序、不动内核”：

```bash
curl -fsSL https://raw.githubusercontent.com/urbanescavenger/CFPick/main/debian/deploy.sh -o /tmp/cfpick-deploy.sh
sudo bash /tmp/cfpick-deploy.sh --core none
rm -f /tmp/cfpick-deploy.sh
```

或者手动：

```bash
cd CFPick
git pull
sudo sh debian/install.sh          # 会重启 Web 服务
```

内核在 Web「内核」页单独升级，或：

```bash
sudo cfpick update-core --type mihomo
sudo cfpick update-core --type xray
sudo cfpick update-core --type all
```

### Web 在线更新程序

安装后，Web「内核」页底部有「程序更新」卡片，显示当前版本、代码提交、分支和源码目录。
点击「更新程序」会：

1. 从 `/opt/cfpick-src` 拉取当前分支；
2. 重新安装到 `/opt/cfpick`（保留配置）；
3. 重启 `cfpick-web`，页面短暂断连后自动恢复。

要求：

- `/opt/cfpick-src` 是 `deploy.sh` 创建的 git 仓库（手动 clone 安装时可把它放到该路径）；
- 系统使用 systemd（更新通过 `systemd-run` 在独立 cgroup 中执行，避免被 Web 重启杀掉）。

从**没有这个按钮的旧版本**第一次升级时，仍需在服务器执行一次上面的
`deploy.sh --core none`；之后的版本更新可以直接在 Web 里点按钮。

「程序更新」卡片右侧还有「卸载程序」按钮，行为等同于不带参数的
`uninstall.sh`：停止 Web 服务并删除程序，保留配置、结果和日志。测速运行中会被拒绝。

### 卸载

```bash
sudo /opt/cfpick/uninstall.sh            # 保留配置、结果、日志
sudo /opt/cfpick/uninstall.sh --purge    # 全部删除
```

也可以在仓库里运行 `sudo sh debian/uninstall.sh`；或在 Web「内核 → 程序更新」
卡片点击「卸载程序」（默认保留数据）。

## 首次使用

```bash
sudo cfpick update-core                 # 安装当前内核（默认 mihomo）
sudo cfpick update-core --type xray     # 需要 Xray 时再装
sudo cfpick update-core --type all      # 两个都装
```

也可以打开 Web 页面 → **内核** → 分别点击 mihomo / Xray 卡片的「安装」，并选择当前使用的内核。

然后：

1. **节点** → 粘贴分享链接（每行一条，或逐条添加），保存；
   节点解析状态会显示 `vless · host:port` 或错误原因。
2. **IP 列表** → 选择候选来源。默认内置 IPv4；使用在线 CM 源时配置列表的国家码和端口（默认五个，可点「添加列表」增加）。
3. **设置** → 调整延迟阈值、探测次数、下载实测、迭代、定时任务。
4. 点击「开始测速」。运行中可在「日志」页看逐 IP 进度；结束后「概览」会刷新各节点最优 IP 与历史记录。

### 内核选择

两个内核模块的差异：

| | mihomo | Xray-core |
| --- | --- | --- |
| 节点协议 | vless / vmess / trojan / ss / hysteria2 | vless / vmess / trojan / ss |
| 传输方式 | tcp / ws / grpc / h2 / http；xhttp（仅 VLESS） | tcp / ws / grpc / xhttp（Xray 26 已移除 h2/http 传输） |
| SS plugin（obfs / v2ray-plugin） | 支持 | 不支持（跳过） |
| 自签证书 / allowInsecure | 支持 | Xray 26.x 已移除 `allowInsecure`，自签证书节点请用 mihomo |
| REALITY / WS / gRPC | 支持 | 支持（WS/gRPC 在新版 Xray 中标记为 deprecated，但仍可用） |
| 内核升级 | 独立 | 独立 |

在 Web「内核」页切换并保存后，下一次测速生效；升级内核不会中断正在运行的测速
（进程持有旧二进制，下一次启动使用新版本）。每个内核卡片里的自定义路径优先于托管内核；
卡片上的「安装 / 升级」始终更新托管内核，不会覆盖自定义二进制。

## Web 页面

| 页签 | 内容 |
| --- | --- |
| 概览 | 运行状态、全局最优、定时任务、Worker / 结果四张卡；操作卡（开始 / 停止 / 复测）；各节点最优 IP 表（同一节点首次出现的行即该节点最优）；最近 12 次历史；定时任务（可直接启用/停用） |
| 节点 | 分享链接、名称、启用开关、每节点的 CM 列表指派、每节点的 DDNS 域名、解析状态 |
| IP 列表 | 在线 CM 列表的启用/名称/国家码（含 V6）/端口（默认五个，可添加列表；名称不可重复） |
| 设置 | 候选来源、延迟与丢包阈值、探测参数、下载实测、限时迭代、定时任务、DDNS、已设置任务（相关任务可编辑）、内核路径/DNS、Web 监听与访问令牌 |
| 日志 | 增量拉取运行日志（级别标签着色，可按 全部 / 仅 WARN / 仅 ERROR 筛选），2 秒自动刷新，自动滚动，下载日志 |
| 内核 | 选择当前内核（mihomo / Xray），分别查看版本/路径/来源，按卡片安装或升级（可填版本标签），设置每个内核的自定义二进制路径；底部「程序更新」可在线拉取代码并重启 Web |

### 访问令牌

默认只监听 `127.0.0.1`，不设令牌。若要在局域网/公网访问：

1. 先在「设置」里设置访问令牌；
2. 重启 Web 服务：`systemctl restart cfpick-web`；
3. 建议用 Nginx/Caddy 反向代理并加 TLS，不要直接暴露明文端口。

令牌通过 `X-CFPICK-Token` 请求头传递；页面会保存在浏览器 `localStorage`。
下载链接使用 `?token=` 查询参数。

## 命令行

```bash
cfpick run start          # 完整一轮：下载候选 → 延迟初筛 → 下载实测 → 导出
cfpick run retest         # 复测现有 result.csv 中的候选，不下载在线列表
cfpick run replace        # 仅重新导出当前结果（CSV/JSON）
cfpick run start --node 日本 --node 香港   # 只跑指定节点（可重复；不写 = 全部节点）
cfpick status             # JSON：运行状态、阶段、最优 IP、内核版本、定时任务
cfpick config             # 打印当前配置
cfpick nodes              # 列出节点并校验链接
cfpick cores              # 列出两个内核模块的安装状态与版本
cfpick update-core                      # 升级当前内核
cfpick update-core --type xray          # 单独升级 Xray
cfpick update-core --type all           # 两个都升级
cfpick update-core --type mihomo --tag v1.19.33   # 指定版本
cfpick cron apply|remove|list  # 写入/移除 crontab，或只读列出全部任务
cfpick ddns show          # 预览每个节点会写入哪个域名、哪些 IP（不联网）
cfpick ddns apply         # 立即按当前 result.csv 写入 Cloudflare DNS
cfpick serve              # 前台启动 Web（--listen 0.0.0.0 --port 8787）
```

`cfpick` 是 `python3 -m cfpick` 的包装脚本，安装后可直接使用；
在源码目录里也可以 `PYTHONPATH=. python3 -m cfpick status`。

## 配置说明

配置文件：`/etc/cfpick/config.json`（JSON，权限 600）。

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `ip_source` | `builtin_ipv4` | `builtin_ipv4` / `builtin_ipv6` / `online` / `custom_file` |
| `ip_online_url` | 合并库 + CM 源 | 在线源地址，格式 `IP:PORT#CC`（IPv6 用 `[IPv6]:PORT#CC`，端口可省略，默认 443）；可填多个（空格/换行分隔），逐个下载合并，单个源失败只跳过它 |
| `custom_ip_file` | 空 | 自定义列表路径，支持 CIDR 与纯 IP |
| `custom_allip` | `false` | 自定义 IPv4 CIDR 是否展开 /24 内全部地址 |
| `ip_lists` | 5 行 | 在线 CM 源的过滤列表（默认 5 行，可添加更多；非空名称不可重复）：`enabled` / `name` / `regions` / `port` / `latency_max`（该列表的延迟上限，0 = 跟随全局，用于不同地区不同标准）。`regions` 里可写 `V6`：合并库 `ip_libs.txt` 的 V6 行统一标 `#V6`，勾 V6 即只保留 V6 候选 |
| `latency_max` | `0`（不限） | 平均延迟上限（ms），0 = 不限。延迟包含节点自身 RTT，远端节点常 >200ms，不要照搬直连阈值 |
| `latency_min` | `40` | 平均延迟下限（ms），0 = 不限 |
| `loss_max` | `0.2` | 丢包率上限（0–1） |
| `probe_url` | Google 204 | 经节点 SOCKS 做 HTTP HEAD 的 URL |
| `test_count` | `30` | 每个节点最多测试的候选数 |
| `probe_timeout` | `5` | 单次 curl `--max-time`（秒） |
| `probes` | `3` | 每个 IP 的探测次数（1–5，全部成功才保留） |
| `max_workers` | `5` | 并发 worker 上限；0 = 全部（迭代模式忽略此值，全部同时运行） |
| `download_enabled` | `true` | 是否做真实下载实测 |
| `download_count` | `5` | 每节点下载候选数（1–10）；当前最优 IP 与各机房代表优先，机房代表放不下时按需略超此值（`asn_slot_count` > 0 时为阶段 1 名额，阶段 2 另补测 top-5 机房其余通过 IP） |
| `asn_slot_count` | `3` | 每机房延迟通过名额（0–10，0 = 不限制）：每个 ASN 最多保留多少个通过延迟的 IP，收满后跳过该机房剩余候选；下载阶段先测当前最优 + 每机房代表，再按代表实测速度取 top-5 机房补测其余通过 IP；当前最优 IP/每机房首个成功 IP/当前最优同机房例外仍生效并占用名额 |
| `subnet_fail_limit` | `5` | 同网段连续失败淘汰（0–50，0 = 关闭）：同一 IPv4 /24 网段连续 N 个 IP 延迟不过就跳过该网段剩余候选 |
| `tasklog_retention_days` | `30` | 任务日志按天保留天数（1–3650），超过天数的旧记录在下次写入任务日志时清理 |
| `retest_threshold` | `10` | 跳过阈值（MB/s，0 = 关闭）：正常测试与复测都会先对当前最优 IP 做一次下载实测，超过阈值即沿用上次结果、不再跑完整测试（第三轮刷新候选时除外） |
| `download_size` | `999999` | **Cloudflare 回退**源的大小（字节，16384–999999）。主源是自动探测的 Ookla 测速点（固定 4.47 MB），Ookla 失败时才回退到 `speed.cloudflare.com/__down?bytes=N` |
| `download_time` | `10` | 单 IP 下载时限（秒），截断部分仍按已下载字节算平均速度 |
| `iterate_enabled` | `false` | 限时迭代 |
| `iterate_minutes` | `30` | 迭代时长（分钟） |
| `iterate_converge_count` | `5` | 迭代收敛阈值：剩余候选 ≤ N 个即停止该节点迭代（1–3000，独立于 `download_count`） |
| `monitor.enabled` | `true` | 成功后是否派生后台监测：每分钟复测一次成功结果的延迟 |
| `monitor.interval` | `60` | 监测复测间隔（秒，10–3600） |
| `monitor.failures` | `3` | 连续失败达到该次数即触发该 worker 的复测（1–10；默认 3 次） |
| `nodes` | `[]` | `{name, id, link, ip_list, ddns_domain, enabled}` 数组；`id` 由分享链接（忽略 `#备注`）哈希得到，用于跨改名跟踪历史；`ddns_domain` 可填完整主机名或裸子域名（配合 `zone_name`），留空表示该节点只测速 |
| `ddns.enabled` | `false` | 是否启用 Cloudflare DDNS 写回 |
| `ddns.provider` | `cloudflare` | 目前仅支持 Cloudflare |
| `ddns.ip_count` | `1` | 每个节点写入几个最优 IP（1–10） |
| `ddns.ttl` | `300` | DNS TTL（秒）；`1` = Cloudflare 自动 |
| `ddns.cloudflare.api_token` | 空 | Cloudflare API Token，需要目标 Zone 的 `DNS:Edit` 权限 |
| `ddns.cloudflare.zone_id` | 空 | Zone ID；留空时用 Zone 名称或按节点域名自动查找 |
| `ddns.cloudflare.zone_name` | 空 | Zone 名称（如 `example.com`）；填写后所有节点域名必须在该 Zone 内 |
| `ddns.cloudflare.proxied` | `false` | 是否橙云代理；优选 IP 场景必须为 `false`，否则写入的 IP 不生效 |
| `core.type` | `mihomo` | 当前使用的内核模块：`mihomo` / `xray`（节点兼容性见上表） |
| `core.paths.mihomo` | 空 | 自定义 mihomo 二进制路径；空 = 使用托管内核 |
| `core.paths.xray` | 空 | 自定义 Xray 二进制路径；空 = 使用托管内核 |
| `core.dns_nameserver` | 空 | 内核 DNS；空 = 系统 DNS |
| `schedule.*` | — | 旧版定时计划字段，仅兼容保留；定时任务现在都是普通 crontab 行，由 Web 面板维护 |
| `web.listen` / `web.port` | `127.0.0.1:8787` | Web 监听；修改后需重启服务 |
| `web.token` | 空 | API 访问令牌；空 = 不校验 |
| `export.csv` / `export.json` | `true` | 是否提供对应格式的下载（CSV 仍会写入内部结果文件） |

## 结果文件

| 路径 | 内容 |
| --- | --- |
| `/var/lib/cfpick/result.csv` | 当前结果；表头 `IP 地址,已发送,已接收,丢包率,平均延迟,下载速度(MB/s),地区码,节点,节点ID`，末尾 `# Speed test time:` |
| `/var/lib/cfpick/result.csv.1` … `.9` | 最近 10 次结果滚动 |
| `/var/lib/cfpick/result.json` | 本次结果的结构化导出（`generated_at` / `best` / `nodes` / `rows` 全量） |
| `/var/lib/cfpick/best.json` | 精简的最优导出（`generated_at` / `best` / 各节点最优 `nodes`，不含全量 rows） |
| `/var/lib/cfpick/history.csv` | 持久历史（每块 = 一次运行中各节点最优，最多 5000 行） |
| `/var/lib/cfpick/downloads.tsv` | 每轮下载实测的逐 IP 明细（概览页按任务展开）；最多 50000 行 |
| `/var/lib/cfpick/asn-prefixes.tsv` | ASN 网段缓存（CIDR / ASN / 国家码），随包 seed 在 `/opt/cfpick/data/` |
| `/var/lib/cfpick/providers.tsv` | ASN 机房名学习表（ASN / 名称），新 ASN 运行时补查后追加 |
| `/var/lib/cfpick/last.log` | 最近一次完整运行日志 |
| `/var/log/cfpick/speedtest-YYYY-MM-DD.log` | 运行日志（按天，最多保留 10 天）；每行带 `[INFO]`/`[WARN]`/`[ERROR]` 级别标签 |
| `/var/log/cfpick/speedtest-warn.log` | `WARN` 级别运行日志单独持久化（单文件，超 1MB 滚动为 `.1`） |
| `/var/log/cfpick/speedtest-error.log` | `ERROR` 级别运行日志单独持久化（单文件，超 1MB 滚动为 `.1`） |
| `/var/lib/cfpick/core/mihomo` / `core/xray` | 两个托管内核二进制（可分别升级） |
| `/var/lib/cfpick/core/mihomo.version` / `xray.version` | 当前安装的版本标签 |
| `/var/log/cfpick/mihomo.log` / `xray.log` | 内核输出（排查节点握手/证书问题） |
| `/var/log/cfpick/core-update.log` | 内核下载/升级日志 |
| `/var/log/cfpick/update-app.log` | Web「程序更新」的 git/install 输出 |
| `/var/log/cfpick/ddns.log` | 手动执行 `cfpick ddns apply` 或 Web「立即写入」的 DDNS 日志 |
| `/var/log/cfpick/spawn.log` | Web 启动测速子进程时的早期输出 |

下载接口：`/api/export/result.csv`、`/api/export/result.json`、`/api/export/log`
（设置令牌后需带 `?token=...`）。

## 定时任务

定时任务就是普通的 crontab 行，由「设置 → 定时任务」维护；没有单独的主任务，也没有
init.d/UCI 自动生成的任务。添加任务时选择计划、类型和节点即可，例如：

```cron
15 4 * * 1 /usr/local/bin/cfpick run retest --node=%E6%97%A5%E6%9C%AC --node=hk-01 >/dev/null 2>&1
```

勾选节点后，命令会写成 `run <mode> --node=<节点名>`（名字经过百分号编码，空格和引号
不会破坏 crontab）。**不勾选任何节点 = 全部已启用节点**，与不带 `--node` 参数等价。
删除节点时，本程序会同步从任务里移除该节点；如果某个任务因此不再剩任何被选节点，
它会直接删除，不会悄悄变成“跑全部节点”。修改节点名（分享链接不变）时会自动把任务
里的旧名字换成新名字。

节点身份由分享链接决定（忽略 `#备注`）：改名不会断开历史，改端口/UUID/传输参数则视为
新节点，旧历史会按“非现有节点”在下次任务追加历史时裁剪掉。同一条链接不能配置成两个
节点，保存时会直接拒绝。

同一节点同时只允许一个任务；两个任务有重叠节点时，后启动的只跳过冲突的那几个，其余
继续。下载实测和写回阶段全局排队，下载期间其他任务的探测暂停；停止按钮只停止探测，
已经跑完探测的任务仍会完成自己的下载和写回。每次提交只把本次节点的行合并进
`result.csv`，不会覆盖其他任务刚写入的节点结果。

添加表单提供常用频率预设；选「自定义」时填写标准五段表达式
（**分钟 / 小时 / 日 / 月 / 星期**），可写任意合法值：

| 字段 | 范围 | 示例 |
| --- | --- | --- |
| 分钟 | 0–59 | `0`、`*/30`、`5,35` |
| 小时 | 0–23 | `3`、`*/6`、`0-6` |
| 日 | 1–31 | `*`、`1`、`1,15` |
| 月 | 1–12 或 `jan`–`dec` | `*`、`6`、`jan,jul` |
| 星期 | 0–7 或 `sun`–`sat` | `*`、`1`、`mon-fri`（`0` 和 `7` 都是周日） |

支持 `*`、数字、范围 `1-5`、列表 `1,2`、步长 `*/6` / `0-6/2`。**多个值用逗号分隔，
字段内不要有空格**（`1 2` 会被判为非法，应写 `1,2`）。

注意：

- 「日」和「星期」同时限定时，cron 是**或**关系，不是“且”。
- 分钟写 `*` 表示每分钟跑一次；除非你确实要这样，否则分钟字段至少写 `0` 或 `*/N`。
- 表达式不合法（字段越界、格式错误、用了 Debian cron 不支持的 `?` 等）时，添加/保存
  会返回错误，不会写入 crontab。

设置页的「定时任务」卡片只有任务表格和添加表单。表格列出与本程序相关的 cron 任务
（当前用户的 crontab 可直接修改，`/etc/crontab` 与 `/etc/cron.d/*` 中的条目只读）。
每行可修改计划、启用/停用、切换 `start` / `retest` / `test` / `replace` 类型、勾选执行
节点或删除。概览页也会显示这份任务列表，但只能启用/停用，不能改其它字段。
命令行等价物：`cfpick cron list`，Web API 为 `GET /api/cron`，写操作对应
`POST /api/cron/task/save`、`POST /api/cron/task/delete`、`POST /api/cron/task/add`。

## DDNS（Cloudflare 优选 IP）

这是 Debian 版唯一会主动写外部配置的功能，默认关闭。语义与 OpenWrt 版的阿里云 DDNS 相同：
把测速得到的**优选 IP** 写进域名的 A/AAAA 记录，让节点域名解析到最快的 Cloudflare 边缘 IP。
它不是"上报本机公网 IP"的常规 DDNS。

### 配置步骤

1. 在 Cloudflare 创建 API Token：权限只需目标 Zone 的 **DNS:Edit**（读取 Zone 需要
   Zone:Read）。把 Token 填到「设置 → DDNS」。
2. 填写 Zone ID 或 Zone 名称（二选一，都留空时按节点域名自动向上查找 Zone）。
3. 在「节点」页给每个需要写 DNS 的节点填写 **DDNS 域名**（完整主机名如
   `jp.example.com`，或只填子域名 `jp`，此时会自动拼上 Zone 名称）。留空的节点只测速，
   永远不写 DNS。
4. 勾选「启用 DDNS 写入」并保存。下次测速（含定时任务、复测）结束后会自动写入。
5. 想立即验证：点「预览」看计划，点「立即写入」用当前 `result.csv` 写一次。

### 行为说明

* 每个节点只写**自己**的最优 IP（按节点分组），互不影响；未配置域名的节点跳过。
* IPv4 写 `A`，IPv6 写 `AAAA`；同一节点混合地址族时分别写入。
* 先查询现有记录，内容/ TTL / 代理状态都一致时不发写请求，避免每次定时测速都改 DNS。
* 记录数量不足时新建，数量足够时原地更新，尽量保持 RecordId 稳定；多余的旧记录不会自动删除，
  只在日志里提示。
* 单节点写入失败只记日志并出现在 Web 状态里，**不会**让这次测速变成失败，也不会影响其它节点。
* 请求直连 Cloudflare API，不继承 `http_proxy` / `https_proxy`。
* Web 接口返回的 Token 始终是 `***`；保存时把输入框留成 `***` 表示保留原 Token，
  清空输入框才会删除。

### 注意

* **橙云（proxied）必须关闭**。开启后 Cloudflare 会返回自己的 anycast IP，写入的优选 IP
  不会出现在解析结果里。代码在更新橙云记录时会自动改为 DNS only，并在日志中提示。
* 配置了全局 `zone_name` 时，所有节点的域名都必须在那个 Zone 内；多 Zone 请留空让它自动查找。
* DNS 有缓存，修改后不会立刻在所有客户端生效，TTL 建议 300–600。
* 节点链接的域名本身要能通过 Cloudflare 边缘正常握手（TLS SNI / WS Host 等），否则即使解析到
  最优 IP 也连不上。

## 与 OpenWrt 版的对应关系


| OpenWrt 版 | Debian 版 |
| --- | --- |
| PassWall 节点 `address` 改写 + `app.sh run_socks` | 生成临时 mihomo YAML / Xray JSON 配置，替换服务器地址，拉起私有 SOCKS 端口 |
| 稳定节点 / 全局节点切换 | 不需要：内核进程与系统代理隔离，不影响实流量 |
| 写回 PassWall / hosts / MosDNS / 阿里云 DDNS | 默认只导出 CSV/JSON；可选 Cloudflare DDNS（每节点独立域名） |
| LuCI 页面 + rpcd/ucode | Python3 标准库 HTTP 服务 + 原生 JS |
| procd + uci 配置 | systemd + JSON 配置 |
| `/tmp` 结果 + `/etc/config/...log` | `/var/lib/cfpick` + `/var/log/cfpick` |
| cron | crontab（root） |

## 排查

* **内核未安装 / 下载失败**：`cfpick update-core --type mihomo|xray|all`；也可以手动放置二进制，
  在 Web「内核」页对应卡片里填写自定义路径。架构不支持时会在更新日志里提示。
  `cfpick cores` 可查看两个模块的安装状态。
* **节点链接解析失败**：`cfpick nodes` 查看错误；目前支持 vless/vmess/trojan/ss/hysteria2。
  SSR、TUIC、SOCKS 节点暂不支持（它们不能通过替换服务器地址来测 CF IP，或参数未覆盖）。
* **切到 xray 后部分节点被跳过**：Xray-core 不支持 hysteria2、带 plugin 的 SS 节点，
  以及 Xray 26 已移除的 h2/http 传输；引擎会记录“与当前内核不兼容，跳过”，改用 mihomo 即可。
* **节点是 VMess/Trojan + xhttp**：用 Xray 内核；mihomo 目前只支持 VLESS 的 xhttp，
  对其它协议的 xhttp 节点会提示改用 Xray。
* **xray 节点握手失败并提示证书**：Xray 26.x 移除了 `allowInsecure`，自签证书节点请改用
  mihomo，或给节点换有效证书。
* **探测全部失败**：看 `/var/log/cfpick/mihomo.log` 或 `xray.log`；常见原因是节点端口/协议参数错误、
  证书 SNI 不匹配、节点本身不可用，或探测 URL 经该节点不可达。
* **下载实测全部失败**：日志会显示本轮的主源（Ookla）与回退源（Cloudflare）。若 `http=429` 出现在
  Cloudflare 回退请求上，说明触发了它未公开的限流（`Retry-After` 可达 1 小时），下次会优先走 Ookla；
  两个源都失败时保留延迟排序结果，不会丢数据。Ookla 测速点缓存位于
  `/var/lib/cfpick/ookla.tsv`，节点地址/端口/类型/SNI/路径变更后会自动重探。
* **想临时改路径/端口**：所有路径支持环境变量：
  `CFPICK_APP_DIR`、`CFPICK_CONFIG`、`CFPICK_CONFIG_DIR`、`CFPICK_STATE_DIR`、`CFPICK_LOG_DIR`。
* **DDNS 没生效**：先用 `cfpick ddns show` 确认节点是否填了域名、IP 是否选对；再用
  `cfpick ddns apply` 看 Cloudflare 的错误信息。常见原因：Token 缺少 `DNS:Edit`、Zone 填错、
  记录是橙云（会导致写入的 IP 不生效）、节点本次没有测出结果。日志见
  `/var/log/cfpick/ddns.log` 和测速日志里的 `DDNS [...]` 行。
* **看服务日志**：`journalctl -u cfpick-web -f`。

## 开发与测试

```bash
cd debian
PYTHONPATH=. python3 -m unittest discover -s tests -v
PYTHONPATH=. python3 -m cfpick --help
```

本地运行 Web（不安装）：

```bash
cd debian
export CFPICK_STATE_DIR=$PWD/.dev/state CFPICK_CONFIG_DIR=$PWD/.dev/etc CFPICK_LOG_DIR=$PWD/.dev/log
export CFPICK_SKIP_CRON=1      # 开发时不要改动本机 crontab
PYTHONPATH=. python3 -m cfpick serve --port 8787
```

`.dev/` 已随仓库忽略或可自行删除；不要把它提交到仓库。
