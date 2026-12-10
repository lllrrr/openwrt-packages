# luci-app-mosdns-ui

面向 OpenWrt 25.12 / LibWrt（APK & opkg 兼容）原生 **MosDNS v5** 的轻量级 LuCI 管理与可观测性面板。

- **原生零重型依赖**：纯 LuCI JS + `rpcd-mod-ucode` + 原生 SVG 图表，无外部 CDN、无 UCI 覆写、不干涉你原有的 `config.yaml` 分流逻辑。
- **闪存友好（零 eMMC/NAND 高频写入）**：分钟级指标环形缓冲、缓存快照与测速临时文件全部驻留 `/tmp` tmpfs 内存盘。
- **安全可回滚**：本地监控 API 严格绑定 `127.0.0.1:9099`；规则与上游修改内置 SHA-256 乐观锁、语法校验、`.bak` 自动备份、`rename()` 原子写入与重启 10 秒探活，异常自动回滚以保障 `:53` DNS 永不中断。
- **主题自适应**：优先适配 `luci-theme-vantage` 1.3+ 暗/亮色公共 CSS 变量（`--v-*`），同时为 Argon / Bootstrap 等主题提供完整兜底样式。

---

## 功能概览（4-Tab 面板）

位于 LuCI **服务 -> MosDNS**（`admin/services/mosdns`）：

1. **概览仪表盘（Overview）**
   - 实时运行状态：PID、内存占用（VmRSS）、运行时长、版本、并发数与规则更新状态。
   - 24 小时 / 本次运行 KPI：总查询数、广告拦截数与拦截率、`cache_main` / `cache_native` 双缓存命中率（含乐观缓存 `lazy_hit` 分项）、平均响应耗时、上游池启用概况。
   - 原生 SVG 分流占比环形图与 1h / 6h / 24h 双轴趋势折线图（十字准线悬浮提示，支持低功耗模式与后台标签页暂停轮询）。
   - 一键在线清空内存缓存（`cache_main` / `cache_native` / 全部，零断流）、异步更新规则集、安全重启（刻意不提供 `stop` 以防误断全屋 DNS）。
2. **DNS 覆写（Hosts）**
   - 无损解析与编辑 `hosts.txt`：保留原有注释、空行、顺序与行尾 `#` 备注。
   - 支持单行 IPv4/IPv6 双栈地址（以芯片样式展示）、`full:` / `domain:` 规则前缀切换、`# [disabled]` 单条启停、搜索筛选、严格 IP/域名校验与 `.bak` 恢复。
3. **上游候选管理（Upstreams）**
   - 分组管理 `forward_local`（国内加密主上游）、`forward_native`（原生直连组上游）、`forward_remote`（海外直连加密上游）。
   - 支持并发度 `concurrent`（1–5）调整、候选条目启用/待命切换、排序、新增/编辑/删除（每组强制保留至少 1 条启用上游）。
   - 内置原生 **`probe_upstream`** 实测功能：临时隔离拉起单实例走 MosDNS 原生协议栈实测 DoQ (`quic://`) / DoH (`https://`) / DoT (`tls://`) / UDP / TCP 真实解析延迟，不影响 `:53` 生产进程。
   - 持久化存储于 `upstreams.json`，保存时仅原子替换 `config.yaml` 中 `# BEGIN MANAGED UPSTREAMS`..`# END MANAGED UPSTREAMS` 托管区块，绝不触碰其余配置行。
4. **自定义规则与日志（Rules & Logs）**
   - 切换编辑 `custom-allow.txt`、`custom-block.txt`、`custom-direct.txt`、`custom-remote.txt`，带行号与实时逐行语法检查。
   - 在线查看 `/tmp/mosdns.log` 与 `/tmp/mosdns_update.log`（仅读取尾部 512 KiB 窗口，支持级别筛选、关键字高亮与自动刷新）。

---

## 目录结构

```text
luci-app-mosdns-ui/
├── Makefile                                                # 标准 OpenWrt 25.12 APK / opkg LuCI 包定义
├── LICENSE                                                 # Apache-2.0
├── deploy.ps1                                              # Windows PowerShell 免编译幂等部署与回滚脚本
├── root/
│   ├── etc/uci-defaults/99-luci-app-mosdns-ui              # 安装后自动授权、注册 cron 与刷新 LuCI 缓存
│   └── usr/share/
│       ├── luci/menu.d/luci-app-mosdns-ui.json             # LuCI 菜单定义（Services -> MosDNS, order 45）
│       ├── mosdns-ui/
│       │   ├── mosdns_metrics_sample.sh                    # 分钟级纯 /tmp 环形采样脚本（1440 点/24h）
│       │   └── patch_config.uc                             # config.yaml 幂等补丁 & upstreams.json 初始化
│       └── rpcd/
│           ├── acl.d/luci-app-mosdns-ui.json               # rpcd 读写分离 ACL
│           └── ucode/luci.mosdns                           # rpcd/ucode 后端（13 个 ubus RPC 方法）
├── htdocs/luci-static/resources/
│   ├── mosdns/{mosdns.css,common.js,chart.js}              # 公共样式、RPC/校验工具、原生 SVG 图表
│   └── view/mosdns/{overview,hosts,upstreams,rules}.js     # 4 大功能 Tab 页面
└── tests/                                                  # 本地静态检查、路由器单元测试与实机 E2E 测试集
```

---

## 安装与部署

### 方式一：集成至 OpenWrt / LibWrt 源码树编译（APK / IPK）

1. 将本仓库放入源码树 `package/luci-app-mosdns-ui`（或 `feeds/luci/applications/luci-app-mosdns-ui`）：
   ```sh
   git clone https://github.com/MoyuyuZZZ/luci-app-mosdns-ui.git package/luci-app-mosdns-ui
   ```
2. 在 `make menuconfig` 中勾选 `LuCI -> Applications -> luci-app-mosdns-ui`，或单独编译：
   ```sh
   make package/luci-app-mosdns-ui/compile V=s
   ```
3. 固件刷入或安装 `.apk` / `.ipk` 后，`uci-defaults` 会自动设置脚本权限、注册分钟级采样定时任务并刷新 `rpcd` / LuCI 缓存。
4. 若现有 `config.yaml` 尚未接入监控 API 与上游托管标记，可在路由器执行一次幂等补丁脚本并重启 MosDNS：
   ```sh
   # 自动探测 /mnt/data/mosdns/config.yaml 或 /etc/mosdns/config.yaml（亦可手动传路径参数）
   ucode /usr/share/mosdns-ui/patch_config.uc
   /etc/init.d/mosdns restart
   /usr/share/mosdns-ui/mosdns_metrics_sample.sh --init-sample
   ```

> **配置路径自动探测规则**：后端 `luci.mosdns` 与 `patch_config.uc` 默认优先检测 `/mnt/data/mosdns/config.yaml`（独立数据盘部署场景），若不存在则自动回退到 `/etc/mosdns/config.yaml`（标准 OpenWrt 路径）；MosDNS 可执行文件优先取配置目录下的 `mosdns`，否则回退 `/usr/bin/mosdns`。

### 方式二：免编译一键部署（Windows PowerShell）

适合已运行原生 MosDNS v5 的 OpenWrt 路由器，直接通过 SSH/SCP 幂等部署：

```powershell
# 指定目标路由器部署（亦可通过环境变量 $env:MOSDNS_UI_TARGET 设置默认目标）
.\deploy.ps1 -Target root@192.168.1.1

# 仅更新前端/后端文件，跳过 config.yaml 补丁
.\deploy.ps1 -Target root@192.168.1.1 -SkipPatch

# 回滚至部署前自动备份的 config.yaml.pre-ui.bak 并移除采样定时任务
.\deploy.ps1 -Target root@192.168.1.1 -Rollback
```

免编译部署时，`deploy.ps1` 会自动将以下路径写入 `/etc/sysupgrade.conf`，确保保留配置升级固件时不丢失：

```text
/usr/share/rpcd/ucode/luci.mosdns
/usr/share/rpcd/acl.d/luci-app-mosdns-ui.json
/usr/share/luci/menu.d/luci-app-mosdns-ui.json
/usr/share/mosdns-ui/
/www/luci-static/resources/view/mosdns/
/www/luci-static/resources/mosdns/
```

---

## 闪存保护与安全机制

- **零高频闪存擦写**：`/tmp/mosdns_stats.jsonl`（最多保留 1440 行 / 24h，满载约 290 KB）、`/tmp/mosdns_stats.prev` 与测速临时文件均只写入 `/tmp` 内存盘，绝不写 `/overlay` 或数据盘；采样脚本通过 `pid + /proc/<pid>/stat starttime` 识别进程重启，避免计数器归零引发曲线负值或尖峰。
- **最小权限面**：MosDNS 内置 API 仅监听 `127.0.0.1:9099`，外部网络不可直连；全部读写操作经 LuCI 会话认证 + `/usr/share/rpcd/acl.d/luci-app-mosdns-ui.json` 读写分离授权，所有可编辑文件严格走白名单映射，杜绝路径穿越。
- **原子写入与故障自动回滚**：保存 Hosts、自定义规则或上游池前依次执行 SHA-256 乐观锁校验、语法校验、`.bak` 备份、`rename()` 原子替换与重启探活（检测进程存活、`127.0.0.1:9099/metrics` 可达及新增日志无启动报错，含快速失败机制）；任一环节异常立即自动从 `.bak` 还原并拉起 `:53` 服务。

---

## 许可证

本项目基于 [Apache License 2.0](LICENSE) 开源。
