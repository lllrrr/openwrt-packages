# luci-app-systools

OpenWrt 上的一组常用运维页面：上网设置、IPv6、旁路由、设备管理、LAN 地址、网口分配，
以及一套 Home Assistant / Docker 的轻量管理。

所有功能都有对应的 shell 脚本放在 `/usr/libexec/systools/`，界面只负责收参数、看结果。

## 页面

### 网络

| 页面 | 做什么 |
| --- | --- |
| 上网设置 | PPPoE / DHCP / 静态 IP 三选一，写完立刻下发并重连 WAN |
| IPv6 | 原生 DHCPv6、6to4、6in4 隧道、中继、关闭 |
| 旁路由 | 一键关 DHCP、关 WAN NAT、把网关指向主路由 |
| 设备管理 | 看在线设备、改备注名、把某个 IP 固定绑给某台设备 |
| LAN 地址 | 改路由器自身地址，DHCP 池跟着调整 |
| 网口 | DSA 下重新分配 WAN / LAN，改完 180 秒内不确认自动回滚 |

### 智能家居

| 页面 | 做什么 |
| --- | --- |
| Home Assistant | 容器的启动/停止/重启、看日志、备份配置 |
| 镜像 | 拉镜像（带国内加速源）、删镜像、清理悬空镜像 |
| 存储 | 看 Docker 数据目录占用、迁到 U 盘 |
| 网络 | 放行常用端口、开关 mDNS / UPnP |

### 其它

配置导出 / 导入、插件更新、关于。

**插件更新**的清单优先走 gh-proxy / ghproxy 的 raw 反代（没有 jsDelivr 那种 @main 长缓存，
发版后立刻能看到新版本），再退 gcore / fastly / cdn 三个 jsDelivr 域名，最后直连 raw。
下载后强制 sha256 校验再安装，只换插件自己的文件，不动 `/etc/config`。
想换源可以设 `UPDATE_BASE` 指向自己的反代：`UPDATE_BASE=https://example.com/gh/<仓库>@main/dist`。

## 目录结构

```
luci-app-systools/
├── Makefile
├── htdocs/luci-static/resources/
│   ├── systools/kit.js                  # 卡片 / 徽章 / 带忙碌态的按钮
│   └── view/systools/*.js               # 13 个页面
├── root/
│   ├── usr/share/luci/menu.d/
│   ├── usr/share/rpcd/acl.d/            # 只授 /usr/libexec/systools/* 的 exec
│   ├── usr/libexec/systools/*.sh        # 后端
│   └── etc/config/systools
```

## 后端

```
/usr/libexec/systools/
├── systools-common.sh      # 日志、锁、校验、set_json_field
├── network_wizard.sh       # status | pppoe <账号> <密码> | dhcp | static <ip> <网关> [掩码] [dns]
├── ipv6.sh                 # status | native | 6to4 | 6in4 <服务器> [本端] [前缀] [ID] [用户] [密码] | relay | disabled
├── side_route.sh           # status | detect | enable | disable
├── device_manager.sh       # list | set-nickname <mac> <名字> | set-static <mac> <ip> <0|1> | apply
├── lan_ip.sh               # status | apply <ip> [掩码]
├── port_manager.sh         # status | apply <lan 列表> <wan 口> | confirm | rollback | default
├── homeassistant.sh        # status | start | stop | restart | logs [行数] | backup
├── smarthome_images.sh     # list | stats | pull <镜像> <源> [自定义地址] | remove <id> | prune
├── smarthome_storage.sh    # status | mounts | migrate <目录>
├── smarthome_network.sh    # ports_list | port_open <端口> [协议] [名字] | port_close <端口> [协议] | mdns_* | upnp_*
└── config.sh               # export | import <文件>
```

每个脚本都可以直接 SSH 上去跑，`xxx.sh status` 看当前状态。

## 依赖

`luci-base`、`jq`（改 `daemon.json` 用）、`curl`（查容器状态、拉镜像）。

## 注意

- 改网口和 LAN 地址会断当前连接，改完要用新地址回来。
- 网口分配有 180 秒确认窗口，到点不确认自动回滚。
- 一键关闭 IPv6 / 切换旁路由这类操作前，先确认你还进得来。
