# luci-app-lanmon

为 OpenWrt / ImmortalWrt / PonWrt 提供**局域网每主机实时流量**的 LuCI 面板：
每台设备当前上/下行速率、连接数、最近 2 分钟曲线，以及自开机以来的累计流量。

纯 busybox shell + LuCI JS 实现，**零第三方依赖**，不写闪存。

## 功能

- **每台设备**一行：主机名（来自 DHCP 租约）、IP + MAC（来自 ARP）、下行、上行、连接数
- **实时曲线**：最近 2 分钟（2 秒一个采样点）的上下行折线，纯 SVG 手绘
- **顶部汇总**：总下行 / 总上行 / 在线台数 / 累计下行、累计上行
- 累计数据存 `/var/run`（tmpfs），**不写 NAND**，设备重启即清零
- 中英双语（带中文文案）

## 统计口径

数据来自内核 **conntrack 记账**（`/proc/net/nf_conntrack`），每 2 秒差分一次。

| 流的形态 | 归属 |
|---|---|
| 客户端 → 互联网（NAT 出站） | 客户端上行 / 下行 |
| 互联网 → 客户端（端口映射、回连） | 客户端上行 / 下行 |
| 网关 ↔ 客户端（如推流、DNS） | **只记客户端**，网关不出现在列表里 |
| 客户端 ↔ 客户端 | 各自记自己那一份 |
| 两端都不在局域网（组播、网关自身连接） | 不统计 |

几个设计要点：

1. **必须按“连接对”归属，不能按 tuple 归属。**
   NAT 之后回复方向的 tuple 目的地址是 WAN 地址，所以“判断 dst 是否局域网”会永远失败，
   下行会恒为 0。正确做法是：上行取 tuple1 字节、下行取 tuple2 字节，都归给 tuple1 里的客户端。
2. **网关不作为客户端列出**，但网关与客户端之间的流量算给客户端（否则 IPTV 推流会消失）。
3. **计数会“卡一轮”**：开启 flow offload 后驱动是批量回写统计的，偶尔某一轮 2 秒里数字不动。
   此时沿用上一次速率（最多 3 轮），之后仍不动才归零，避免页面每几秒闪一下 0。

## 架构

```
/etc/init.d/lanmon            procd 托管
  └─ /usr/bin/lanmon-daemon.sh      每 2 秒循环
       └─ /usr/bin/lanmon.sh        单次采样（awk）
            ├─ 读 /proc/net/nf_conntrack 按客户端汇总累计字节
            ├─ 与上一轮差分 ÷ 时间（负值归零，卡帧沿用上次）
            ├─ 关联 /tmp/dhcp.leases（主机名）与 /proc/net/arp（MAC）
            └─ 原子写 /var/run/lanmon/state.json
               + 发布 /www/lanmon.json（HTTP 兜底通道）

/usr/libexec/rpcd/luci.lanmon   rpcd 后端，getState 返回上面的 JSON
/www/luci-static/resources/view/lanmon/overview.js
                                LuCI 视图，每 2 秒轮询（优先 ubus，失败回退静态 JSON）
```

> 提示：LuCI 的 `rpc.declare({expect: ...})` 在调用失败时会静默返回默认值，
> 表现为“成功但空”。本插件因此直接 POST `/ubus`，不走那层包装。

## 安装

### 方式一：编译进固件

把仓库放到 `package/` 下即可：

```sh
git clone https://github.com/OWNER/luci-app-lanmon.git package/luci-app-lanmon
# 然后在 .config 里打开
echo 'CONFIG_PACKAGE_luci-app-lanmon=y' >> .config
```

### 方式二：手动拷贝（无需编译）

```sh
# 脚本
install -m 755 files/lanmon.sh        /usr/bin/lanmon.sh
install -m 755 files/lanmon-daemon.sh /usr/bin/lanmon-daemon.sh
install -m 755 files/lanmon.init      /etc/init.d/lanmon
install -m 755 files/luci.lanmon      /usr/libexec/rpcd/luci.lanmon
# 前端与菜单
install -D -m 644 files/overview.js /www/luci-static/resources/view/lanmon/overview.js
install -m 644 files/menu.json /usr/share/luci/menu.d/luci-app-lanmon.json
install -m 644 files/acl.json  /usr/share/rpcd/acl.d/luci-app-lanmon.json

/etc/init.d/lanmon enable
/etc/init.d/lanmon start
/etc/init.d/rpcd restart        # 让 rpcd 认识新对象
```

装完在 LuCI 里进 **状态 → 实时流量**。若菜单不显示或页面报权限，**退出登录再登录一次**（ACL 在登录时加载）。

## 前置条件

- 内核启用 conntrack 记账（OpenWrt 默认开启，`/proc/net/nf_conntrack` 里能看到 `bytes=`）
- `luci-base`
- busybox 的 `awk` / `date`（默认都有）

## 调试

```sh
ubus call luci.lanmon getState | head -20        # 后端数据
cat /var/run/lanmon/state.json                   # 原始快照
/usr/bin/lanmon.sh && cat /var/run/lanmon/state.json   # 手动采一次
/etc/init.d/lanmon restart                       # 重启采集
```

## 已知限制

- **不统计组播**（IPTV 组播流两端都不在局域网）。经 `msd_lite`/`udpxy` 转 HTTP 后推给机顶盒的部分会正常计入。
- 累计为“自服务启动以来”，存于 tmpfs，**设备重启清零**（刻意不写 NAND）。
- 采样间隔固定 2 秒，瞬时尖峰会被平滑掉一些。
- 只有 IPv4/IPv6 的 conntrack 流；不经 NAT 的桥内流量（如 AP 下设备互访）看不到。

## 许可

MIT
