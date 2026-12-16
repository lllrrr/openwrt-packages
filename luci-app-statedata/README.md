# luci-app-statedata

对 OpenWrt 的 CPU、内存、磁盘以及进程 CPU/内存进行实时与历史监控的 LuCI 插件。

## 功能

- **实时**：CPU、内存、根分区与挂载点使用率，最近 5 分钟曲线，Top 进程列表（可按名称 / 命令行 / PID 过滤与排序）；状态栏显示采集器 PID、运行时长、DB/WAL 大小与最后错误。
- **设置**：采集启停、实时 / 系统 / 进程 / 落盘间隔、历史保留天数、数据库上限、Top N、监控挂载点；显示 DB/WAL 大小、最早 / 最新样本、预计可保存天数，并在根分区空间不足时警告。
- **数据**：按时间范围查询 CPU、内存、磁盘、进程历史曲线；支持原始 / 5 分钟 / 1 小时分辨率和进程过滤。
- **存储**：SQLite（WAL）保存在 `/etc/statedata/statedata.db`，默认保留 30 天、上限 200 MB，超出自动清理最旧数据。
- **进程口径**：进程 CPU 为单核 100% 口径，多核进程可超过 100%；历史只保存进入 Top CPU 或 Top 内存的进程。
- **语言**：源码英文字符串；简体中文由主包内置的 `luci-app-statedata.zh-cn.lmo` 提供，随系统/浏览器语言切换，不再单独发布 i18n 包。

## 依赖

运行依赖：`luci-base`、`rpcd`、`ucode`、`ucode-mod-fs`、`ucode-mod-uloop`、`ucode-mod-uci`、`sqlite3-cli`。
使用 APK 包安装时依赖会由包元数据自动处理；手动部署时请先安装这些包。

## 在线编译

仓库使用 GitHub Actions 构建 OpenWrt 25.12.0 x86/64 SDK。

- 推送到 `main`：自动校验 JS/翻译后构建并上传 APK artifact。
- 手动运行 `Build and Release`：
  - `Release tag`：必填，填写 `v0.0.1` 或 `0.0.1`，生成对应标签。
  - `Release description`：可留空；留空时 Release 正文只显示编译时间。
  - `发布为预发布（Pre-release）`：按需勾选。
- Release 资产：仅主程序 `luci-app-statedata_<版本>-all.apk` 与其 SHA256；简体中文已内置，不再发布 i18n 包。

## 安装

```sh
# 从旧版本升级时，先移除曾单独安装的翻译包
apk del luci-i18n-statedata-en luci-i18n-statedata-zh-cn 2>/dev/null || true
apk add --allow-untrusted luci-app-statedata_<版本>-all.apk
/etc/init.d/rpcd reload
```

旧翻译包与主包内置 lmo 路径相同，升级前必须先移除。

安装后访问 LuCI 的 `状态 -> 运行监控`。服务由 procd 管理：

```sh
/etc/init.d/statedata enable
/etc/init.d/statedata restart
```

## 数据与清理

- 数据库：`/etc/statedata/statedata.db`，实时数据：`/tmp/statedata/live.json`。
- 在“数据”页可手动清空历史；清空时采集服务会短暂停止，完成后自动恢复。
- 修改任一采集设置后都会重启采集服务，使新配置立即生效。

## 目录

源码仓库仅保留构建与运行所需文件；需求书、开发清单和设计文档保存在项目上级目录的 `docs/` 中。
