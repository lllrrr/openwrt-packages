# luci-app-autobackup

OpenWrt LuCI 插件：按规则**自动备份当前系统配置**（等同 `sysupgrade -b`），并在网页里管理备份。

![menu](https://img.shields.io/badge/LuCI-系统→自动备份-blue) ![license](https://img.shields.io/badge/license-MIT-green)

## 功能

- **备份频率**：每 N 分钟 / 每小时 / 每天 / 每周 / 每月 / 自定义 cron
- **仅配置变化时备份**：对比 `sysupgrade -l` 清单内所有文件的摘要，无变化则跳过（配合"每 5 分钟"≈ 改配置即备份）
- **保留策略**：最多保留 N 份；删除超过 N 天的旧备份（始终保留最新一份）
- **额外副本目录**：同时复制到 U 盘/网络共享等位置
- **软件包列表**：可同时保存已安装软件包清单（opkg / apk 自动识别）
- **网页管理**：立即备份、下载、恢复（需重启）、删除，显示当前 cron 与最近一次结果

## 安装

先到 [Releases](../../releases) 下载 ipk，或自行构建（见下）。

**opkg 系统**（OpenWrt 25.12 及更早）：LuCI「系统 → 软件包 → 上传软件包」，或：

    scp luci-app-autobackup_*_all.ipk root@192.168.1.1:/tmp/
    ssh root@192.168.1.1 "opkg install /tmp/luci-app-autobackup_*_all.ipk"

**通用方式**（opkg / apk 都可）：

    git clone https://github.com/Peanut7255/luci-app-autobackup.git
    scp -r luci-app-autobackup root@192.168.1.1:/tmp/
    ssh root@192.168.1.1 "cd /tmp/luci-app-autobackup && sh install.sh"

安装后重新登录 LuCI，菜单「系统 → 自动备份」。卸载：`opkg remove luci-app-autobackup` 或 `sh uninstall.sh`（保留配置与已有备份）。

## 构建

**不用 SDK**（Linux/macOS，生成 opkg 用的 ipk，架构 all）：

    ./build-ipk.sh          # 产物在 dist/

**使用 OpenWrt SDK / 编译环境**：把本目录放到 `package/` 或自定义 feed 中：

    make package/luci-app-autobackup/compile V=s

**发布**：修改 `Makefile` 中的 `PKG_VERSION`，打 tag（如 `v1.0.3`）并推送，GitHub Actions 会自动构建并发布 ipk。

## 目录结构

    root/                               # 安装到根文件系统
      etc/init.d/autobackup             # 把计划写入 /etc/crontabs/root（#autobackup 标记）
      etc/uci-defaults/90-autobackup    # 首次安装：生成默认配置、启用服务
      usr/bin/autobackup.sh             # 备份主脚本（run=手动，cron=计划任务）
      usr/libexec/rpcd/autobackup       # rpcd 后端：list/run/remove/download/restore
      usr/share/luci/menu.d/            # LuCI 菜单
      usr/share/rpcd/acl.d/             # LuCI 权限
    htdocs/luci-static/resources/view/autobackup/main.js   # 网页界面
    Makefile  build-ipk.sh  install.sh  uninstall.sh

配置文件：`/etc/config/autobackup`（UCI）。备份文件名：`autobackup-主机名-日期时间.tar.gz`。

## 注意

- 默认备份目录 `/root/backups` 在路由器闪存上，设备损坏时备份会一起丢，建议配置 U 盘或额外副本目录。
- 备份目录不要放在 `/etc/sysupgrade.conf` 已包含的路径内。
- 「立即备份」使用已保存的设置；改规则后请先「保存并应用」。
- 界面语言：LuCI 语言为中文时显示中文，否则显示英文。

## 界面展示
<img width="958" height="910" alt="image" src="https://github.com/user-attachments/assets/f9da0608-cca3-43f4-a13e-bc484b1069c6" />
<img width="958" height="910" alt="image" src="https://github.com/user-attachments/assets/d0447378-654d-4ede-b64c-42d333c3124a" />

## License

MIT
