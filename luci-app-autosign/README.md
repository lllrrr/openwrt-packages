# luci-app-autosign

OpenWrt 定时自动签到 LuCI 插件。纯 Shell + UCI + LuCI JS 实现，不依赖 Docker、Python 或 Node，适合硬路由和小内存设备。支持 OpenWrt 21.02 / 23.05 / 24.10 / 25.12+ 及 iStoreOS。

## 功能

- 多任务独立定时：每个任务单独设置每天的执行时间（小时、分钟），也支持填写自定义 5 段 Cron 表达式
- HTTP 与脚本任务：支持 GET/POST/PUT、自定义 Headers、Cookie、Body、成功关键词与 Cookie 失效关键词校验，也支持执行本地 Shell 命令或脚本
- 导入 cURL / HTTP 报文：从浏览器开发者工具复制的 cURL（bash / cmd / PowerShell）或原始 HTTP 请求报文可直接粘贴解析为任务，自动过滤 `Accept-Encoding` 等冗余浏览器请求头
- 延迟与重试：支持到点随机延迟（0~3600 秒）以及失败自动重试
- 结果推送：支持 PushPlus、Server酱、Telegram、Bark 和自定义 Webhook，支持「仅失败时推送」与测试推送
- 状态与日志：任务列表直接显示上次运行状态与时间，支持单任务独立测试、全量测试并查看 `/var/log/autosign.log`

## 界面预览

主界面与任务列表：

![主界面与任务列表](docs/main.png)

从 cURL / HTTP 报文导入：

![从 cURL / HTTP 报文导入](docs/import.png)

消息推送与运行日志：

![消息推送与运行日志](docs/log.png)

## 安装

### 方式一：SSH 一键安装

```sh
wget -O /tmp/luci-app-autosign.run https://github.com/shamisen-dev/luci-app-autosign/releases/download/v1.1.2/luci-app-autosign-1.1.2.run && sh /tmp/luci-app-autosign.run install && rm -f /tmp/luci-app-autosign.run
```

> 如路由器访问 GitHub 较慢，可手动下载后再上传安装。

### 方式二：iStore 网页上传安装

1. 从 [Releases](https://github.com/shamisen-dev/luci-app-autosign/releases) 下载 `luci-app-autosign-1.1.2.run`。
2. 进入路由器后台，打开 **iStore** -> **手动安装**，上传该文件并安装。
3. 刷新页面后，在左侧 **服务** -> **定时签到** 中配置。

### 方式三：随固件源码编译

在 OpenWrt 源码目录下拉取仓库：

```sh
git clone https://github.com/shamisen-dev/luci-app-autosign.git package/luci-app-autosign
```

在 `make menuconfig` 中选中 `LuCI -> Applications -> luci-app-autosign`，然后编译：

```sh
make package/luci-app-autosign/compile V=s
```

## 快速上手（导入 cURL）

1. 浏览器打开目标站点并按 `F12` 切换到 **Network（网络）** 面板，触发一次签到。
2. 找到对应的签到请求，右键选择 **复制 -> 复制为 cURL**（或复制原始 HTTP 请求报文）。
3. 进入路由器 **服务 -> 定时签到**，点击 **从 cURL / 报文导入**，粘贴后核对参数并点击 **保存并应用**。

## 卸载

使用安装包卸载：

```sh
sh luci-app-autosign-1.1.2.run uninstall
```

或者手动清理：

```sh
/etc/init.d/autosign stop 2>/dev/null
/etc/init.d/autosign disable 2>/dev/null
sed -i '/autosign.sh/d' /etc/crontabs/root 2>/dev/null
rm -f /usr/share/autosign/autosign.sh
rmdir /usr/share/autosign 2>/dev/null || true
rm -rf /www/luci-static/resources/view/autosign
rm -f /usr/share/luci/menu.d/luci-app-autosign.json \
      /usr/share/rpcd/acl.d/luci-app-autosign.json \
      /etc/init.d/autosign /etc/config/autosign \
      /var/log/autosign.log /tmp/autosign_status.txt
rm -f /tmp/luci-indexcache /tmp/luci-modulecache/* 2>/dev/null
/etc/init.d/rpcd restart 2>/dev/null
```

如果是通过 `opkg` / `apk` 安装的，直接用对应的包管理器卸载即可：

```sh
opkg remove luci-app-autosign
# OpenWrt 25+
apk del luci-app-autosign
```

## 目录结构

```text
luci-app-autosign/
├── Makefile
├── build_packages.py
├── control/
└── root/
    ├── etc/
    │   ├── config/autosign
    │   └── init.d/autosign
    ├── usr/share/
    │   ├── autosign/autosign.sh
    │   ├── luci/menu.d/luci-app-autosign.json
    │   └── rpcd/acl.d/luci-app-autosign.json
    └── www/luci-static/resources/view/autosign/
        └── tasks.js
```

## 自行打包

本地执行打包脚本会在 `dist/` 下生成 `.run`、`.ipk` 和 `.apk`：

```sh
python3 build_packages.py
```

## License

[Apache-2.0](LICENSE)
