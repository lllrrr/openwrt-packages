# luci-app-vnt2-web

在 OpenWrt / QWRT 的路由器上，用网页管理 vnt2_web 客户端：上传程序、启停服务、切换版本、更换令牌、放行防火墙。

组网参数（组网编号、服务端地址、虚拟 IP、进出站子网、打洞方式等）在 vnt2_web 自己的后台里填写，本插件不涉及。

## 安装

按固件版本选一种包装，装完刷新 LuCI，在菜单 **VPN → VNT2 Client** 找到插件。

**24.10 及更早（ipk 包）**

从本仓库 Releases 下载 `luci-app-vnt2-web_*.ipk` 传到路由器，执行：

```sh
opkg install /tmp/luci-app-vnt2-web_*.ipk
```

**25.12 及更新（apk 包）**

从本仓库 Releases 下载 `luci-app-vnt2-web-*.apk` 传到路由器，执行：

```sh
apk add --allow-untrusted /tmp/luci-app-vnt2-web-*.apk
```

依赖（luci-base、socat、unzip 等）会自动安装，前提是路由器能访问固件的软件源。

> apk 安装要带 `--allow-untrusted`：第三方包没有固件签名，apk 默认拒装，这个参数是官方留给本地包的通道。

## 使用

1. 下载程序。到 vnt 官方 Releases（<https://github.com/vnt-dev/vnt/releases>）下载与路由器架构匹配的程序。该页按版本列出各架构的文件，需点进具体版本挑选；路由器一般打不开 GitHub，建议在电脑上下载后再上传。
2. 上传。在插件页面选好版本（完整版 / 精简版），把程序文件上传；也可以直接传上游发行的整包 zip，由插件自己从包里取出程序。
3. 启动。点「启动」；需要开机自启就打开对应开关。
4. 打开后台。用页面上给出的带 token 链接进入 vnt2_web 网页后台，在里面新建组网配置。

页面会显示插件自身版本和固件架构，便于确认「更新到底装没装成功」。

**更换令牌**：点「更换令牌」会生成新的 token，旧链接立即失效，用新链接重新打开后台。

## 组网后访问本路由的子网（防火墙放行）

对端能 ping 通虚拟 IP、却访问不了本路由 LAN 里的设备时，大多是这里没放行：在插件页面打开「VNT2 → LAN」并保存应用即可。

插件会为虚拟网卡建立一个独立区域 `VNT2`，默认放行 `VNT2 → LAN` 与 `LAN → VNT2`；`VNT2 → WAN` 与 `WAN → VNT2` 默认不开，需要时再勾选。

页面上的「设备」下拉默认是「自动」，覆盖 `vnt+`、`tun+`、`tap+` 三种前缀，两种常见命名都能匹配到。路由器上还跑着别的隧道（例如 WireGuard）时，可收窄成具体的那一张网卡，免得把别的隧道也放进来。

> 在网页后台建好节点并「启动」之前，虚拟网卡还不存在；建好启动后回插件页点一次「保存并应用」，把设备补进去。

## 卸载

```sh
opkg remove luci-app-vnt2-web     # 24.10 及更早
apk del luci-app-vnt2-web         # 25.12 及更新
```
