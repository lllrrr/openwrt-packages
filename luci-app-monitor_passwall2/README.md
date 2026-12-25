# luci-app-monitor_passwall2

OpenWrt LuCI 只读监控面板：展示 Passwall2 / sing-box 透明代理的活跃连接走向（直连 / 代理）、出口节点、按设备流量统计与节点延迟。仅读取运行状态，不修改任何分流配置。

## 功能

- 概览：活跃连接总数、代理 / 直连条数、代理与直连流量（↓下载 / ↑上传）、内核整体实时速率、最后更新时间
- 实时连接明细：源设备（名称 / IP / MAC）、主机、目标、命中规则、走向 / 出口节点、下载 / 上传、协议
- 按设备统计：代理 / 直连连接数、双向流量与实时速率（↓下载 / ↑上传）
- 出口节点 / 分组：策略组当前节点与单节点延迟
- 操作：暂停 / 继续自动刷新、立即刷新、导出明细 CSV

面板每 4 秒轮询本机 sing-box Clash API（`127.0.0.1:9090`，回环地址，LAN 不可直达）。

> 实时速率（整体与按设备）由前端对相邻两轮快照的累计字节做差分得到；后端 ucode 进程无状态、不保留历史累计，因此不调用持续推送的流式 `/traffic` 端点。活跃连接断连会使设备累计字节回落，该轮对应方向速率记为 `—`。

## 依赖

- `luci-base`（含 rpcd、uBus 授权）
- Passwall2 + sing-box，且 sing-box 配置已开启 Clash API（`experimental.clash_api`，监听 `127.0.0.1:9090`）

> Clash API 由 Passwall2 的 sing-box 模板注入段写入（控制器 `127.0.0.1:9090`，密钥 `pw2monitor2026`）。若面板提示「Clash API 不可用」，先确认 sing-box 配置里存在 `experimental.clash_api` 段并已重启 Passwall2。

## 目录结构

```
luci-app-monitor_passwall2/
├── Makefile
├── README.md
├── htdocs/
│   └── luci-static/resources/view/status/monitor_passwall2-native.js   # 前端页面
└── root/
    └── usr/share/
        ├── rpcd/ucode/luci.monitor_passwall2.uc    # 后端：Clash API 取数聚合
        ├── rpcd/acl.d/luci-app-monitor_passwall2.json   # ubus 只读授权
        └── luci/menu.d/luci-app-monitor_passwall2.json  # 菜单（状态 → 分流监控）
```

## 接入固件

作为 OpenWrt feed 包引入后，在 `.config` 选中：

```
CONFIG_PACKAGE_luci-app-monitor_passwall2=y
```

或把本仓库作为 `package/` 下的目录加入编译源码树，`make defconfig` 后在 LuCI → Applications 中勾选。编译产物由 `luci.mk` 自动安装 `htdocs/` 到 `/www`、`root/` 到根文件系统。

## 说明

- 后端 ucode 进程无状态，每次 RPC 重新拉起，面板只反映当前活跃连接；历史基线仅保留在前端浏览器内存中用于速率差分，刷新页面后基线重建。
- 密钥为回环只读用途；如需更换，同步修改后端 `.uc` 中的 `API_SECRET` 与 Passwall2 模板注入段。
- 本包不覆盖 Passwall2 自身文件；Clash API 注入段属于固件 / Passwall2 模板层。
