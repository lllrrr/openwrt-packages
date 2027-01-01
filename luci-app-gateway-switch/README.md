# luci-app-gateway-switch

一个 OpenWrt / ImmortalWrt 的 LuCI 应用，用于在**主路由**与 **x86 旁路由**之间一键切换科学上网出口，并可选自动守护：旁路由在线时自动使用旁路由、掉线时自动切回主路由并恢复本机代理工具。

## 功能特性

- **一键切换**：Web 页面两个大按钮「主路由 / 旁路由」，当前模式高亮显示。
  - 切旁路由：停用主路由上所有代理工具，DHCP 下发网关/DNS（option 3/6）指向旁路由。
  - 切主路由：清除 DHCP 下发，按备份恢复主路由代理工具到切换前的启用状态。
- **自动守护**（cron 每分钟）：
  - 旁路由稳定在线（连续 N 次成功）→ 自动切旁路并停用本机代理工具。
  - 旁路由掉线（连续 N 次失败）→ 自动切回主路由并恢复代理工具。
  - 处于主路由模式且旁路由离线时，自愈修复 `openclash.enable=1` 并确保其运行。
  - 连续计数防抖 + `flock` 防止 cron 重叠执行。
- **多代理工具适配**：通过 `proxy-tools.sh` 自动探测本机已安装工具，不写死某一个：
  OpenClash / Mihomo、PassWall / PassWall2、HomeProxy、ShadowSocksR、Xray、V2Ray、sing-box、dae。
- **LuCI 页面**：服务菜单下「网关切换」，与 OpenClash 同级；状态服务端渲染（首屏即具体值，无 `...` 占位），JS 每 5 秒刷新；含代理工具单独启停、立即检测、回滚、设置子页与实时日志。
- **安全**：切换前自动备份 DHCP 配置到 `/root/gateway-switch-backups/`，支持一键回滚；命令白名单，工具 key 来自探测清单防注入。

## 目录结构

```
luci-app-gateway-switch/
├── Makefile                                   # OpenWrt 编译用（可选）
├── README.md
├── LICENSE
├── install.sh                                 # 一键安装/卸载脚本（在路由器上执行）
└── files/                                     # 按 OpenWrt 根文件系统布局
    ├── etc/
    │   ├── config/gateway_switch               # UCI 默认配置
    │   └── init.d/gateway-switch               # cron 守护初始化脚本
    ├── root/
    │   ├── gateway-switch.sh                   # 一键切换主程序
    │   ├── gateway-auto.sh                     # 自动守护
    │   └── proxy-tools.sh                     # 代理工具适配层
    └── usr/lib/lua/luci/
        ├── gateway_switch_status.lua           # 状态收集模块（controller/view 共用）
        ├── controller/gateway_switch.lua       # LuCI 控制器 + RPC
        ├── model/cbi/gateway_switch.lua        # 设置页 CBI
        └── view/gateway_switch/status.htm      # 页面视图
```

## 安装

### 方式一：一键脚本（推荐，已在路由器上）

把整个仓库拷到路由器（如 `/tmp/luci-app-gateway-switch`），执行：

```sh
cd /tmp/luci-app-gateway-switch
sh install.sh install     # 安装
sh install.sh uninstall   # 卸载
```

脚本会把 `files/` 下的文件放到对应路径、设置可执行位、注册开机自启并重启 dnsmasq / cron。

### 方式二：OpenWrt SDK 编译 ipk

把本目录放进 OpenWrt 源码的 `package/`（或 feeds 的 luci 应用目录），`make menuconfig` 勾选
`LuCI -> 3. Applications -> luci-app-gateway-switch`，编译后得到 ipk 安装。

> 若使用 `luci.mk` 构建，可将 `files/` 内容按LuCI约定放到 `luasrc/`、`root/` 等目录；本仓库的 `Makefile` 使用通用 `package.mk`，把 `files/` 直接映射到根文件系统。

### 方式三：手动拷贝

```sh
cp -f files/etc/config/gateway_switch        /etc/config/gateway_switch
cp -f files/etc/init.d/gateway-switch       /etc/init.d/gateway-switch && chmod +x /etc/init.d/gateway-switch
cp -f files/root/*.sh                      /root/ && chmod +x /root/*.sh
mkdir -p /usr/lib/lua/luci/{controller,model/cbi,view/gateway_switch}
cp -f files/usr/lib/lua/luci/gateway_switch_status.lua             /usr/lib/lua/luci/
cp -f files/usr/lib/lua/luci/controller/gateway_switch.lua         /usr/lib/lua/luci/controller/
cp -f files/usr/lib/lua/luci/model/cbi/gateway_switch.lua          /usr/lib/lua/luci/model/cbi/
cp -f files/usr/lib/lua/luci/view/gateway_switch/status.htm        /usr/lib/lua/luci/view/gateway_switch/
/etc/init.d/gateway-switch enable
/etc/init.d/gateway-switch start
```

naoki66 等 SPA 主题需**退出重新登录**才会刷新出「服务 → 网关切换」菜单；也可直达：
`http://<路由器IP>/cgi-bin/luci/admin/services/gateway_switch`

## 使用

### Web 页面

进入「服务 → 网关切换」：

- **上网出口**：点「主路由」或「旁路由」立即切换。
- **本机代理工具**：逐行显示，可单独启动/停止。
- **控制**：启用/停用自动守护、立即检测、回滚配置、设置。
- **设置子页**：旁路由 IP、自动守护开关、在线/掉线判定次数、DNS 探测开关；保存即时生效。

### 命令行

```sh
/root/gateway-switch.sh on          # 切旁路由
/root/gateway-switch.sh off         # 切回主路由
/root/gateway-switch.sh status      # 查看状态
/root/gateway-switch.sh rollback    # 用最新备份回滚

/root/gateway-auto.sh enable        # 启用自动守护
/root/gateway-auto.sh disable       # 暂停守护（保留当前模式）
/root/gateway-auto.sh check         # 手动探测一次
/root/gateway-auto.sh status        # 查看守护状态

/root/proxy-tools.sh list          # 列出本机探测到的代理工具
/root/proxy-tools.sh start <key> <init>
/root/proxy-tools.sh stop  <key> <init>
```

## 配置

`/etc/config/gateway_switch`：

```uci
config general 'main'
    option gateway '192.168.5.2'    # 旁路由 IP
    option auto_enabled '1'        # 自动守护开关
    option ok_limit '2'            ; 连续在线 N 次才切旁路（防抖）
    option fail_limit '2'          ; 连续掉线 N 次才切回主路由
    option probe_dns '1'           ; 1=ping+DNS 双重探测，0=仅 ping
    option lease '2m'              ; 参考值：DHCP 租约（dnsmasq 最小有效值）
```

自动守护 cron 条目（由 init 脚本注册）：

```
* * * * * /root/gateway-auto.sh check >>/root/gateway-auto.cron.log 2>&1
```

## 重要说明

- 切换网关后，客户端需**重连 WiFi 或等 DHCP 租约刷新**（租约越短生效越快，dnsmasq 最小 2 分钟）才会真正走新网关。
- 本方案**只管主路由**；旁路由上跑什么代理工具是旁路由自己的事，不远程控制。
- 不要让主路由和旁路由同时做代理（避免双重代理）。
- 切到旁路由后主路由自身失去代理能力（主路由 `curl google` 不通属正常），代理由旁路由承担。
- 「自愈修复 openclash」是守护脚本内写死的 OpenClash 处理（面向主路由装 OpenClash 的常见场景）；若主路由用其他工具且处于主路由模式，请自行保证其启用，或按需修改 `gateway-auto.sh` 的 `elif [ "$cur" = "main" ]` 分支。

## 日志与状态文件

| 路径 | 说明 |
| --- | --- |
| `/root/gateway-switch.log` | 切换主日志 |
| `/root/gateway-switch-backups/` | 切换前 DHCP 配置备份 |
| `/root/.gateway-mode` | 当前模式标记（存在=bypass，不存在=main） |
| `/root/.proxy-tools-state` | 切换前各代理工具 enable 状态 |
| `/root/gateway-auto.log` | 自动守护日志 |
| `/root/gateway-auto.cron.log` | cron 原始输出 |
| `/root/.gateway-auto-state/` | 连续在线/离线计数 |

## License

MIT — 详见 [LICENSE](LICENSE)。
