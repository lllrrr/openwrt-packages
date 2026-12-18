# IPv4 国内分流 · luci-app-cnsplit 1.1.0-r1

主路由按目标 IPv4 分流：国内地址沿用原有出口，其他公网地址转发到同网段的代理网关。支持自定义直连与代理规则、DNS 分流、国内地址库与域名库更新。只需在主路由安装，代理服务由网关提供。

**[下载 APK 和 SHA-256 校验文件](https://github.com/Lang-Ke/luci-app-cnsplit/releases/latest)** · OpenWrt / ImmortalWrt 25.12 · 中文 LuCI · `noarch` 通用包（x86_64、aarch64_cortex-a53）

## 示例拓扑

以下用 `192.168.1.1` 表示主路由，`192.168.1.4` 表示代理网关。使用时按实际网络修改。

- 客户端、主路由和代理网关在同一二层 LAN，例如 192.168.1.0/24。客户端默认网关与 DNS 均设为 192.168.1.1。主路由保持原来的 WAN，不要把系统默认路由改成 .4。
- .4 使用独立 IP 和 MAC，能处理来自 LAN 的转发包，开启 IP 转发、放行相应转发，并配置透明代理或合适的出口与回程。只有 HTTP/SOCKS 监听端口不够。不要在 .4 开第二个 DHCP 服务。检查 .4 的透明代理是否也支持 UDP；仅按目标 IP 转发不等于所有协议均可代理。
- 主路由 LAN 区域要允许 LAN 到 LAN 转发。插件不修改硬件 NAT 和软件分载开关，不改默认路由、DHCP、IPv6 数据路由、系统防火墙区策略或代理服务。已卸载到硬件的旧连接可能暂时沿用原出口，修改规则后请用新连接验收。

## 安装

先备份配置，保留有线管理通道。将 APK 放到主路由 /tmp。以下命令在主路由上以 root 执行。只对核对过来源与 SHA-256 的这个本地包使用 --allow-untrusted，勿将此选项设为全局默认。

```sh
apk update
apk add ip-full luci-base rpcd-mod-file firewall4 uclient-fetch ca-bundle
apk add --allow-untrusted /tmp/luci-app-cnsplit-1.1.0-r1.apk
```

若自定义固件已有 ip-tiny 等冲突包，请根据固件的包管理提示处理，勿强制覆盖文件。安装后重新登录 LuCI，打开 **服务 → IPv4 国内分流**。默认未开启。先保留 `lan`、`192.168.1.4`，不填自定义规则，启用并保存应用。等待状态显示网关及 MAC，再逐项添加例外。

## 规则

只接管指定 LAN 上与网关同网段的客户端发起的 IPv4 流量，不处理路由器本机、IPv6 或隧道入口。按以下顺序决定：

1. 网关源 IP、网关源 MAC、非客户端网段、已打标流量、回复方向、DNAT、私网、100.64.0.0/10、链路本地和其他保留段不参与。
2. 自定义直连 IP/CIDR 和直连域名解析到的 IP 优先；其次为自定义代理 IP/CIDR 和代理域名解析到的 IP。
3. 命中国内地址库用原路由，剩余公网目标标记后交给策略路由。主路由表中已有的非默认路由优先于 .4，包括已有的 ZeroTier 专用网段。更早的策略规则仍可能决定出口。

“直连”表示保留现有系统路由，不强制指定 WAN。Tailscale 和 ZeroTier 的本机进程、隧道入口不会被此插件接管。若用了出口节点、其他 PBR、多 WAN、透明代理或自定义标记，请核对优先级和实际路由。插件独占 `ip cnsplit`、路由表 `20251`、优先级 `32010/32011`、标记 `0x40000000`，并在工作期间抑制发往该客户端网段的 IPv4 ICMP 重定向。不要复用这些资源。

## DNS 分流（1.1.0）

在 **服务 → IPv4 国内分流** 开启总开关，并在 **DNS 分流** 页勾选 DNS 分流。新安装默认关闭总开关；升级保留原有总开关，旧配置未指定 dns_split 时默认随总开关启用。网关必须提供 LAN 可用的标准 DNS 服务（UDP/TCP 53）。应先从主路由确认 `nslookup -type=A www.youtube.com 192.168.1.4` 能正确返回。主路由原 DNS 必须监听 127.0.0.1:53，并保留独立的国内上游，不能本身就把所有请求交给 .4。

| LAN 发给主路由的 DNS 查询 | 处理方式 |
| --- | --- |
| 国内库、.cn、直连域名 | 交回主路由原 DNS |
| 代理域名 | 交给所填 IPv4 网关的 53 端口 |
| 其他已知公网顶级域名 | 默认交给旁路由；可改成主路由，此时只有内置国外清单及自定义代理域名交给旁路由 |
| 单标签、反向查询、局域网后缀、ts.net、保留的内网域名 | 交回原 DNS，原有 DNS 需能解析这些名称 |

自定义域名填裸域名，含子域名，不填 URL、通配符或端口；中文请用 Punycode。同名优先直连，避免设置互相重叠的父子域名。自建 ZeroTier DNS 后缀可填到“保留原有解析的内网域名”。请勿同时在另一套插件中接管 LAN 的 53 端口。

独立 dnsmasq 监听 LAN 的 10553 端口。独立 nft 表 `inet cnsplit_dns` 仅将来自选定 LAN、发给主路由本接口地址的 TCP/UDP 53 查询送入此实例（含 IPv6 到本机 DNS）；不会重定向访问外部 DNS 的请求。跳过旁路由的 MAC 和 IPv4，主路由自身及隧道入口不参与，防止旁路由回查形成循环。不要使用共享网卡地址的中继或把两台设备各自的默认 DNS 互相指向对方。客户端独立 DoH/DoT、手动 DNS、其他设备通告的 IPv6 DNS 可能绕过此路径。插件不代理 IPv6 数据。

每约 15 秒用 A 记录检测旁路由 DNS（Cloudflare，失败再测 YouTube）。初次不可用或连续两轮失败，DNS 切回主路由；探测恢复后自动切回。该回退不关闭 IPv4 策略，可能导致国外域名交给原上游，不能识别所有错误应答或代理故障。DNS 与网站连接独立：默认按域名选择 DNS，随后仍按目标 IPv4 选择流量出口。

“需要添加的域名”还会通过 nftset 影响解析后的 IPv4；仅此功能要求 dnsmasq-full 的 nftset 支持。共用 IP 的网站会互相影响，集合超时 6 小时。关闭 DNS 分流时恢复旧版自定义域名模式，若配置了这些域名需重启原 dnsmasq。纯 DNS 分流无需重启主 DNS 或防火墙。

**规则更新**：IPv4 来源 China Operator IP（MIT，LICENSE.cn），国内域名来自 [dnsmasq-china-list](https://github.com/felixonmars/dnsmasq-china-list) 的 accelerated-domains.china.conf（WTFPL v2，LICENSE.domains），只提取域名，不使用其 DNS 地址。内置 [IANA 顶级域名快照](https://data.iana.org/TLD/tlds-alpha-by-domain.txt)（2026-12-18）和精简国外清单随插件发布。自动更新每 24 小时检查 IPv4 和国内域名，也可手动触发；支持 GitHub、jsDelivr。分别校验格式和数量，下载失败保留原库，变化时保存至 /etc/cnsplit/。国内库基于运营商、解析表现等，不等于绝对的地理归属。完整域名模式请预留充足内存和临时空间。

**故障行为**：约每 15 秒检查一次网关邻居。默认网关邻居丢失时恢复原路由，国外流量可能直出；关闭回退后在相同接口和网关条件下保留已发现的 MAC，可能断流。启动时没有可用网关、配置错误、服务停止或规则无法加载均保留原路由。这不是阻断泄漏方案，不能检测 .4 上的代理进程。IPv6 仍按原配置工作。

## 排查和回滚

```sh
/usr/libexec/cnsplit status
logread -e cnsplit
ip -4 rule show
ip -4 route show table 20251
nft list chain ip cnsplit classify
nft list chain ip cnsplit forward_gw
nft list table inet cnsplit_dns
# 从 LAN 客户端（非路由本机）执行：
# nslookup www.baidu.com 192.168.1.1
# nslookup www.youtube.com 192.168.1.1
nft list set ip cnsplit proxy_dns
```

在 LAN 客户端分别发起到 223.5.5.5 和 8.8.8.8 的 IPv4 新连接，比较 `@cn` 与 `forward_gw` 计数，并在 .4 确认实际收包及代理日志。不要用主路由自身发起的请求判断分流。若启用了 Tailscale 或 ZeroTier，另测组网 IP、远端子网和回程。网关不可达时检查同网段、ARP、客户端隔离及防火墙。

```sh
# 临时停用并撤销策略
/etc/init.d/cnsplit stop
# 彻底停用并移除软件包
/etc/init.d/cnsplit disable
apk del luci-app-cnsplit
```

卸载后已更新的规则缓存及修改过的配置可能保留。重新启用服务可执行 `/etc/init.d/cnsplit enable` 和 `/etc/init.d/cnsplit start`。

## 验证范围

同一个 `noarch` 包在 QEMU x86_64 的 ImmortalWrt 25.12.2 和 OpenWrt 25.12.6 上安装并卸载。两者均已验证网关邻居发现、nft 规则加载、带标记的 LAN 路由查询走 .4、已有更具体路由优先、模拟新库替换、下载故障保留旧库、防火墙重启以及停用清理。ImmortalWrt 还用本地 DNS 模拟上游，验证了代理域名的子域名 A 记录进入 `proxy_dns` 集合。

1.1.0 的两套虚拟机均验证了国内与国外 DNS、ts.net 保留、模拟旁路由 DNS 无应答时回退及恢复。另在 `aarch64_cortex-a53` 的 PonWrt SNAPSHOT 主路由完成升级和限定测试客户端的 DNS 实测，防火墙、网络及 DHCP 配置校验值不变，硬件 NAT 仍开启、ZeroTier 专用路由保留。未做满带宽性能对比，其他芯片的分载效果取决于驱动和固件。

未实际测试 Tailscale。LuCI 做了模块与 ACL 静态检查，未验证浏览器交互。在线更新成功路径采用本地规则样本测试，不代表所有网络都能访问下载源。

## 源码

在具备 apk-tools 3 完整 `mkpkg` 功能的 Linux 环境，以 root 或 fakeroot 从项目目录运行 `sh build.sh`；也可将整个目录放入匹配的 25.12 SDK 的 package 目录，运行 `make package/luci-app-cnsplit/compile V=s`。测试：`sh tests/check.sh`、`sh tests/policy.sh`、`sh tests/dns.sh`、`sh tests/failover.sh`、`node tests/ui.cjs`。
