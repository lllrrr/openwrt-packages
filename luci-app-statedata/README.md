# luci-app-statedata

## 插件简介

OpenWrt 25.12 / LuCI 的 CPU、内存、磁盘和进程监控插件，提供实时指标、历史曲线、筛选、保留策略与手动清空。历史保存在 `/etc/statedata/statedata.db`；简体中文已内置主包，不单独发布 i18n 包。

Release 提供 `luci-app-statedata_<规范版本>-all.apk` 与覆盖全部产物的 `SHA256SUMS`。

## 安装

```sh
apk add --allow-untrusted luci-app-statedata_<规范版本>-all.apk
/etc/init.d/rpcd reload
/etc/init.d/statedata enable
/etc/init.d/statedata restart
```

安装后进入 LuCI 的“状态 → 运行监控”。升级会保留配置与历史；从旧版单独安装过 i18n 包时，先执行 `apk del luci-i18n-statedata-en luci-i18n-statedata-zh-cn`，避免 lmo 冲突。

## 卸载

### 保留配置卸载

停止服务并卸载程序，保留 `/etc/config/statedata` 与 `/etc/statedata/statedata.db`：

```sh
/etc/init.d/statedata stop
apk del luci-app-statedata
```

### 彻底卸载

停止服务、卸载程序，并删除配置、历史数据库和临时数据：

```sh
/etc/init.d/statedata stop
apk del luci-app-statedata
rm -rf /etc/config/statedata /etc/statedata /tmp/statedata
```

## 感谢

感谢 [sirpdboy/luci-app-netdata](https://github.com/sirpdboy/luci-app-netdata) 提供的设计参考，感谢 [uPlot](https://github.com/leeoniya/uPlot) 图表库，以及 OpenWrt / LuCI 社区。
