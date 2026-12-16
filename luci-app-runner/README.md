# OpenWrt Runner (`luci-app-runner`)

面向官方 **OpenWrt 25.12.x**（主要测试目标：`x86_64/generic`）的现代化 LuCI 软件包安装与脚本执行管理工具，兼容 APK（v3）与传统 IPK（`opkg`）软件包格式，适配标准 LuCI（Bootstrap）与 Netora 主题的桌面端及移动端界面。

## 功能与安全机制

- **双包管理器适配**：自动识别 `apk`（OpenWrt 25.12+）或 `opkg`（OpenWrt 24.10 及以下），安装前检查目标存储剩余空间（最低保留 16 MiB）与文件头魔数/完整性，后端严格绑定操作类型与文件扩展名（`install_apk` 对应 `.apk`、`install_ipk` 对应 `.ipk`、`run_sh` 对应 `.sh`、`run_run` 对应 `.run`），默认不绕过系统包签名校验。
- **脚本执行与参数安全**：支持 `.sh`、`.run` 脚本执行，支持单/双引号与反斜杠参数解析（最多 64 个参数、单参数最长 1024 字符、总长不超过 8192 字符，禁止换行与控制字符），执行前弹窗二次确认文件名、SHA-256 与参数。
- **分块上传与配额控制**：通过独立 CGI 端点进行二进制分块上传，强制校验 LuCI `ubus` 会话与 ACL 权限，支持上传令牌、会话绑定、严格分块顺序、重复提交拦截、单文件最大 256 MiB（前后端统一固定分块 1 MiB，尾块按剩余字节对齐）、最多 10 个并发上传会话及 512 MiB Runner 临时总配额（含未写入预留量统计）。
- **安全 URL 下载（SSRF 防护与硬限制）**：支持 `http://` / `https://` 远程下载，最多 5 跳单跳手动重定向，显式禁用代理环境变量（`--noproxy '*'`），拦截回环、内网、链路本地、NAT64/6to4/Teredo/文档网段、尾点/整数/十六进制/八进制 IPv4 绕过及多 `Location` 头，使用 `--resolve` 绑定 DNS 解析结果并逐跳复检，通过 FIFO + `head -c` 硬限制下载体积不超过 256 MiB（未知/分块传输同样生效），并发下载上限 5 个；下载的脚本不自动执行。
- **任务排队、锁协议与取消**：安装任务通过 `flock`（或 owner 核验目录锁）互斥排队；全局 `.reserve.lock`、任务 `.meta.lock`、上传 `.upload.lock` 及恢复锁 `.recover.lock` 均采用 `PID:proc_start:nonce` 三字段严格核验；取消任务时校验进程组（`PGID`）并执行 `TERM` → 等待 → `KILL` → 退出复核。
- **实时日志与清理**：服务端单任务实时日志上限 5 MiB（按 UTF-8 多字节边界安全截断，避免中文乱码），每次轮询读取 64 KiB；前端展示最新 512 KB 尾部，支持关键词搜索、复制、下载（受服务端 5 MiB 与前端 8 MiB 上限约束）及刷新后通过 `sessionStorage` 恢复任务与滚动状态；清理需由用户在界面点击「清理过期任务与临时文件」手动触发（或由管理员自行配置 `cron` 调用 `cleanup.sh`），默认不会后台自动定期执行；`cleanup.sh` 保护活动及元数据异常的任务目录并输出 `anomalies` 诊断数组，默认清理超过 7 天或超出 50 条上限的已完成任务、超过 24 小时的已完成上传及超过 1 小时的未完成上传会话。

## 依赖项

`Makefile` 声明依赖：`+luci-base +rpcd +ucode +ucode-mod-fs +ucode-mod-ubus +jsonfilter +curl +ca-bundle`。

## 构建与安装

### OpenWrt 25.12.x（APK 格式，使用 OpenWrt 25.12.6 SDK 构建）

请使用受信任签名的正式构建包，或先在构建机完成签名并将公钥安装到目标设备的 `/etc/apk/keys/` 目录后再正常安装（严禁默认关闭或绕过 APK 签名信任校验）：

```sh
# 1. 若为本地使用 OpenWrt 25.12.6 SDK 自构建 APK（v3 / ADB 格式），请在构建环境中配置 APK 签名密钥
#    （如使用 OpenWrt SDK 构建签名或 apk mkpkg --sign 进行签名；请勿混用 Alpine 旧版签名工具）。
# 2. 将对应的受信任公钥复制到设备 /etc/apk/keys/ 目录，再执行正常受信任安装：
apk update
apk add /tmp/luci-app-runner-1.0.0-r1.apk
```

### OpenWrt 24.10 及以下（IPK 格式，使用 OpenWrt 24.10.0 SDK 构建）

```sh
opkg update
opkg install /tmp/luci-app-runner_1.0.0-1_all.ipk
```

> 卸载阶段（`prerm`）会遍历全部任务目录并核验所有活动进程组，若存在未退出进程或无法确认状态的异常任务目录，将保留 `/tmp/luci-runner` 并输出警告。

## 自动化测试与验证说明

本地运行测试套件：

```sh
python3 tests/run_tests.py
```

项目配置 `.github/workflows/build.yml`，在 CI 中执行 `jq`、`sh -n`、`shellcheck -s sh`、`node --check`、`ucode -c`、`tests/run_tests.py` 以及 OpenWrt 25.12.6（APK）和 24.10.0（IPK）双 SDK 构建。请在目标 OpenWrt 25.12.x 实机环境中完成最终运行时验收。

## 进程组与后台派生进程边界说明
- 任务通过 `setsid` 在独立会话/进程组中执行；`cancel_task`、`cleanup.sh` 与卸载脚本 `prerm` 基于 `PID`、`PGID`、`proc_start` 校验并清理同进程组进程。
- 若用户自定义 `.sh`/`.run` 脚本主动再次调用 `setsid` 创建脱离原进程组的后台守护进程，标准 OpenWrt（无 cgroup 隔离）无法保证强杀所有脱离进程；清理与卸载脚本会通过 `/proc/<pid>/cwd` 与 `fd` 保守检测仍占用工作目录的进程，存在占用时保留目录并输出异常诊断。
