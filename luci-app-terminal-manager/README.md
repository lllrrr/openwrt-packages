# LuCI LAN Terminal Manager 1.0.0-34

适用目标：OpenWrt / LEDE 24.10.x（opkg）及兼容的 LuCI `luci.mk` 构建环境。

本目录按 OpenWrt 24.10.x LuCI `luci.mk` 的标准静态资源布局整理：

- `root/`：设备端根文件系统内容（配置、init 脚本、Lua 后台、LuCI 菜单和 rpcd ACL）。
- `htdocs/`：LuCI Web 静态资源（页面 JavaScript 和设备图标）。
- `Makefile`：由 `feeds/luci/luci.mk` 构建的 LuCI 软件包定义。

## 安装到 LEDE 源码树

将整个 `luci-app-terminal-manager` 目录放到：

```text
/home/builder/lede/package/luci-app-terminal-manager
```

不要同时把同名软件包安装在 `package/feeds/smpackage/`。如果该路径是 Feed 安装生成的软链接，可删除软链接（不会删除 `feeds/smpackage` 中的 Feed 源码）：

```sh
cd /home/builder/lede
rm -f package/feeds/smpackage/luci-app-terminal-manager
```

不要删除 `feeds/smpackage/luci-app-terminal-manager` 源码目录；这里只是避免构建树中出现两个同名包。

## 检查并选择软件包

```sh
cd /home/builder/lede
make menuconfig
```

在 menuconfig 中按 `/` 搜索 `luci-app-terminal-manager`，确认它出现在配置结果中并选中。保存后可检查：

```sh
grep -n 'CONFIG_PACKAGE_luci-app-terminal-manager' .config
```

## 依赖

`ip-bridge` 保留为运行依赖，因为后台通过 `bridge` 命令读取网桥转发表；其他运行依赖见 Makefile。

## 文件布局

```text
luci-app-terminal-manager/
├── Makefile
├── README.md
├── root/
│   ├── etc/config/terminal-manager
│   ├── etc/init.d/terminal-manager
│   ├── usr/libexec/terminal-managerd.lua
│   ├── usr/share/luci/menu.d/luci-app-terminal-manager.json
│   └── usr/share/rpcd/acl.d/luci-app-terminal-manager.json
└── htdocs/
    └── luci-static/resources/
        ├── view/terminal-manager/main.js
        └── terminal-manager/logos/*.png
```

源码基于用户提供的 1.0.0-31 项目归档整理，版本发布号更新为 1.0.0-34；后台 Lua、前端 JS、配置、菜单、ACL 和图标均保留。该源码包未包含 Git 历史。


## 流量统计（1.0.0-34）

- 保留累计上传/下载流量；每日明细保留最近 10 天。
- 另按自然月保存月度汇总，最多保留 24 个月。
- 不清空 nlbwmon 数据库；基于 nlbwmon MAC 计数器采样增量。
- 计数器回退时重建基线，不把重置后的当前值直接当作增量。
