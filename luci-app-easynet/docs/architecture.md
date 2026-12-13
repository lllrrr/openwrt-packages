[首页](../README.md) / 架构　·　[部署](deployment.md)　·　[验证](validation.md)

# 单口网关如何转发流量

```mermaid
flowchart LR
    office["总部办公网<br/>10.236.10.0/24"] --- edge["前置网关<br/>10.236.10.1"]
    edge -->|静态路由与端口映射| hq["EasyNet · LAN<br/>10.236.10.2"]
    hq --- wg["ezwg<br/>原生 WireGuard"]
    hq --- et["ezet<br/>EasyTier"]
    wg --- a["站点 A<br/>10.237.20.0/24"]
    wg --- b["站点 B<br/>10.237.30.0/24"]
    et --- device["办公终端<br/>10.236.0.0/24"]
    style hq fill:#155eef,stroke:#155eef,color:#fff
```

图中表示逻辑路由关系。总部 LAN、前置网关和 EasyNet 共用一个二层网络。办公主机的默认网关仍是前置路由器，EasyNet 用同一张网卡收发封装流量和办公网流量。

## 三类流量

| 访问方向 | 转发依据 | 决定能否返回的配置 |
| :--- | :--- | :--- |
| 总部 → 分公司 | 上游静态路由送到旁挂，`ezwg` 匹配已登记 LAN | 分公司对端允许总部网段 |
| A → B | 总部同一 WireGuard 接口内转发，按站点精确匹配目的 LAN | 双方允许目标与分公司互访开关 |
| 终端 → 分公司 | EasyTier 发布业务网段，系统路由从 `ezet` 转到 `ezwg` | 终端跨站互访开关和分公司到终端网段的路由 |

EasyTier 以 `--proxy-forward-by-system` 将代理流量交给系统。原生 WireGuard 使用内核接口。两种入口通过系统路由和防火墙互通，无需客户端额外封装 IPIP。

## 为什么新增分公司可以不用改老站点

**总部**为每个 WireGuard 对端登记隧道地址 `/32` 和该站点独占的 LAN。已有对端不能用整个分公司地址池作为来源。**分公司**只有通往总部的对端需要覆盖其他站点。

| 策略 | 分公司对总部的允许目标 | 新增同池站点 |
| :--- | :--- | :--- |
| 默认扣除本地 | 将预留池拆成若干 CIDR，排除本站 LAN | 既有站点目标不变 |
| 直接填写汇总网段 | 整段 `10.237.0.0/16` | 既有站点目标不变，须先验证当地直连路由优先 |
| 清空预留池 | 逐项列出其他站点 LAN | 更新其他站点的目标列表 |

关闭分公司互访后，不再生成站点间的允许目标。池外 LAN 需额外处理。总部对未分配的池内目标设置黑洞路由，避免把它们交回前置默认网关。

## 配置的生命周期

1. [LuCI 视图](../root/www/luci-static/resources/view/easynet/main.js)维护跨页面草稿。拓扑和状态采集来自网关，未应用的修改还未进入系统。
2. [rpcd](../root/usr/share/rpcd/ucode/easynet) 按[访问控制](../root/usr/share/rpcd/acl.d/luci-app-easynet.json)区分查询和管理操作。生成配置和签发凭证需要写权限。
3. [控制脚本](../root/usr/lib/easynet/control)获取锁，检查 UCI 待提交项并保存临时备份。[配置模型](../root/usr/lib/easynet/model.uc)校验地址与端口，生成 netifd、firewall4 和 EasyTier 参数。
4. `fw4 check` 通过后重载。网关核对 WireGuard 对端、EasyTier 接口、监听端口和本机 RPC。检查失败时尝试恢复，恢复失败时仍需通过控制台核对实际状态。
5. [procd 服务](../root/etc/init.d/easynet)管理 EasyTier 进程。密钥和设备登记状态位于 `/etc/easynet/`。配置导出无法替代受保护的完整备份。

## 指标解读

WireGuard 计数是从总部视角观察的。站点间路径通过连接跟踪估计，不能用于精确计费。最新握手只能说明对端曾建立隧道，业务验收应从 LAN 主机发起，覆盖两个方向。
