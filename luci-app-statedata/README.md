# luci-app-statedata

对 OpenWrt 的 CPU、内存、磁盘以及进程 CPU/内存进行实时与历史监控的 LuCI 插件。

## 当前状态

M0 基础框架：已包含 LuCI 三页签界面（实时 / 设置 / 数据）、rpcd 后端、procd 服务与心跳采集器。
CPU、内存、磁盘指标、进程列表、历史曲线与设置保存将在后续里程碑接入。

## 在线编译

仓库使用 GitHub Actions 构建 OpenWrt 25.12.0 x86/64 SDK。

- 推送到 `main`：自动构建并上传 APK artifact。
- 手动运行 `Build and Release`：
  - `Release tag`：填写 `v0.0.1` 或 `0.0.1`，仅用于取得版本号并生成 `v0.0.1` 标签。
  - `Release description`：可留空；留空时 Release 正文只显示编译时间。
  - `发布为预发布（Pre-release）`：按需勾选。
- Release 资产：`luci-app-statedata_<版本>-all.apk` 与对应 SHA256。

## 安装

```sh
apk add --allow-untrusted luci-app-statedata_<版本>-all.apk
/etc/init.d/rpcd reload
```

安装后访问 LuCI 的 `状态 -> StateData`。服务由 procd 管理：

```sh
/etc/init.d/statedata enable
/etc/init.d/statedata restart
```

## 目录

源码仓库仅保留构建与运行所需文件；需求书、开发清单和设计文档保存在项目上级目录的 `docs/` 中。
