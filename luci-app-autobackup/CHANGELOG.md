# 更新日志

## 1.0.3
- 默认配置改由 uci-defaults 生成，升级时不再出现 conffile 冲突提示（`autobackup-opkg`）
- 构建脚本版本号取自 Makefile，产物输出到 `dist/`
- 增加 GitHub Actions：打 tag 自动构建并发布 ipk

## 1.0.2
- 菜单与软件包描述改为中文，补充安装大小

## 1.0.1
- 安装后脚本不再使用 `restart`/`stop`，修复安装时的 procd 报错；rpcd 改为后台延迟重启

## 1.0.0
- 首个版本：定时备份、保留策略、仅变化时备份、额外副本目录、网页管理（下载/恢复/删除）
