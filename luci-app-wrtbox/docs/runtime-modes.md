# 运行模式：TUN 与 eBPF

`tun` 与 `ebpf` 不是两套功能，而是同一个内核里两个不同的拦截点：前者在 netfilter 上判定，靠 nftables、路由表与设备把流量接回本机；后者在内核钩子上就把包改向，不建设备、不改路由。能跑哪个取决于内核能力，与封装层无关。当前生效的一个显示在首页「概览 → 运行模式」。

## 分流路径

`tun`

```
下游客户端 ──► br-lan ──► 内核转发路径
                            │
                            ├─ nftables prerouting ── 未命中 ──► 正常转发（不过代理）
                            │       命中
                            ▼
                        改写为本机连接（重定向）
                            │
                            ▼
                        sing-box 本地监听
                            │  route 规则分流
                            ▼
                        outbound ──► 上游节点

本机进程 ──► output 链 ──► 同一套判定 ──► 同上
```

设备与路由表是这条链的另一条入口：`auto_route` 写 ip rule 与路由表，把需要整包转发的流量按 fwmark 送进 `tun0`，由 sing-box 从设备读；`auto_redirect` 则在 nftables 处把命中的连接直接变成本机连接，不必进设备。两者并存，前者兜底，后者省一次往返。

`ebpf`

```
下游客户端 ──► br-lan ──► TC ingress（clsact / TCX）
                            │
                            ├─ 未命中 ──► 放行，协议栈正常转发
                            │       命中
                            ▼
                        改写目的地址 ──► 直接投递到监听 socket
                            │
                            ▼
                        sing-box（无设备 / 无路由改动 / 无 nft）
                            │  route 规则分流
                            ▼
                        outbound ──► 上游节点
                            │
回程 ◄──────────────────────┘  钩子还原源地址，从原接口送回

本机进程 ──► connect / sendmsg ──► cgroup socket 钩子 ──► 同上（不经包路径）
```

分流发生在两个地方：**是否接管**由入站侧决定（nftables 或内核钩子），**走哪个出口**由 `route` 决定。后者两模式完全一致，差别只在前者。

`tun` 的判定点在 netfilter，包已经过路由决策，因此依赖设备、路由表与 fwmark 配合；进设备的那些包还要在用户态再走一遍，换来的是每一跳都能用 `nft`、`conntrack`、设备计数看见。

`ebpf` 的判定点在包进入协议栈之前，改完直接投递，省掉设备与拷贝；代价是钩子能看到的上下文有限——下面所有约束都由此而来。

## 差异

| 维度 | tun | ebpf |
| :--- | :--- | :--- |
| 判定位置 | nftables（prerouting / output） | 转发侧 TC ingress、本机侧 cgroup socket 钩子 |
| 命中动作 | 重定向为本机连接，经本地监听进入 | 改写目的地址，直接投递到监听 socket |
| 内核对象 | 虚拟网卡、路由表、fwmark、nft 规则 | 无设备、无路由改动、无 nft 表 |
| 用户态拷贝 | 进设备的包多一次 | 无额外拷贝 |
| 判定依据 | 目的地址、端口、来源接口 | 目的地址、端口、源 MAC、UID / cgroup |
| 回程 | 由 conntrack 与 NAT 状态还原 | 由同一钩子还原源地址 |
| 观测手段 | 设备计数、nft 计数器、`conntrack` | `tools ebpf status`、`api ebpf` |
| 前提 | `/dev/net/tun`、nftables、可用路由 | BPF JIT、cgroup v2、TC，按数据面另需 netns/veth |

## 特点

`tun` 成熟、可调试、与内核既有工具链一致：出现过不了的流量，`nft list ruleset`、`conntrack -L`、`ip -s link` 都能定位。反过来，它把状态摊在设备、路由、nft 三处，改动多、耦合多。

`ebpf` 结构最简：没有设备、没有路由表、没有 nft 表，判定维度还多出 UID 与 cgroup。代价是全靠内核能力，缺一项就起不来（显式失败，不会静默换路径）；出问题也只能靠入站自己的状态接口看，没有通用工具可借。

## 边界

- **本机 ICMP**：本机侧走 `cgroup` 时只有 socket 钩子，没有包钩子，路由器自身 ping fakeip 地址不会得到回应；`socket_assign` 与转发侧走各自包路径，不受此限。`ebpf` 模板不使用 fakeip，这条只在自行开启 fakeip 后才会遇到。
- **分片**：IPv4 分片与非原子 IPv6 分片拿不到完整五元组，不参与重定向。`udp_fragment` 只作用于代理侧回包。
- **不代管转发面**：`shared` 只把命中的包交给监听并还原回程，不提供 NAT、IP 转发、DHCP、RA，这些仍由系统配置承担。
- **单实例**：一个配置只允许一个 `ebpf` 入站启用 `local`。
- **互斥**：同一批包只能有一个重定向点，两条路径同时启用会让同一包被两处改写。

## 配置

`tun`

```json
{ "type": "tun", "tag": "TUN 入站", "interface_name": "tun0",
  "auto_route": true, "auto_redirect": true }
```

`ebpf`

```json
{ "type": "ebpf", "tag": "eBPF 入站",
  "local":  { "enabled": true, "data_plane": "cgroup" },
  "shared": { "enabled": true, "data_plane": "packet_rewrite",
              "interface": ["br-lan"], "allow_default_upstream_interface": true } }
```

`interface` 填承载客户端流量的接口，OpenWrt 默认是 LAN 网桥 `br-lan`。`allow_default_upstream_interface` 用于被挂载接口同时是默认上游的场景（单网口旁路由、单臂网关），默认关闭；不开启时该接口会被当作上游跳过。

`data_plane` 两侧各自独立，决定用哪套内核机制：

| local | shared | 机制 |
| :--- | :--- | :--- |
| `cgroup` | `packet_rewrite` | 默认组合，兼容性优先 |
| `cgroup` | `socket_assign` | 转发侧独立命名空间，支持 raw-IP、PPP/PPPoE 与隧道链路 |
| `socket_assign` | `packet_rewrite` | 本机侧改用分配命名空间 |
| `socket_assign` | `socket_assign` | 两侧共用分配引擎，内核能力要求最高 |

`socket_assign` 需 netns/veth 与创建命名空间的权限；旧名 `tc` 已迁移至此名，不是别名。切换模式后，`route.rules` 中引用入站 tag 的规则需同步改名。

## DNS 与 fakeip

`tun` 模板保留 fakeip：默认路由进 `tun0`，本机和局域网发往 `198.18.0.0/15` 的连接都会进代理，由代理按域名还原真实地址。

`ebpf` 模板走真实 IP（`dns.final` 指向远程 DoH），不含 fakeip。原因是 fakeip 依赖"发往假地址的连接一定被接管"这一前提，而 `ebpf` 的拦截挂在 cgroup / TC 钩子上，这个前提比 `tun` 弱：服务停掉、进程不在钩子覆盖范围内、或 `dnsmasq` 与 `cache_file` 里还留着过期的假地址时，连接会停在 `SYN_SENT` 上干等——典型症状是路由器自身 `apk update`、`wget` 没有任何输出，`ps` 里能看到 `wget` 一直连着 `198.18.x`。

去掉 fakeip 后，域名规则靠 `route.rules` 里的 `sniff` 从连接中还原域名，判定结果不变；代价是境外域名多一次经代理的真实解析，有 `optimistic` 与缓存兜底。

完整模板：[openwrt-tun.json](../templates/openwrt-tun.json) · [openwrt-ebpf.json](../templates/openwrt-ebpf.json)。两份在入站段、引用它的那条规则与 DNS 上不同，订阅地址为占位符。

## 自检与选型

```sh
sing-box tools ebpf status --interface br-lan
```

覆盖内核 BPF/TC 配置、cgroup v2、挂载机制与接口二层帧格式，全部 PASS 再切换。探针不真正挂载，通过也不代表启动必然成功。

| 条件 | 模式 |
| :--- | :--- |
| 内核较旧、模块被裁剪、容器化或虚拟化环境 | `tun` |
| 不掌握目标内核配置，以兼容性为先 | `tun` |
| 需要按 UID / cgroup 精细分流 | `ebpf` |
| 内核具备 BPF JIT 与 cgroup v2，希望省掉设备与路由改动 | `ebpf` |

两者代理吞吐上限一致，瓶颈通常在出口节点；`ebpf` 省掉的是内核中间对象与拷贝次数，不是链路带宽。
