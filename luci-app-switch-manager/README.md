# 交换机管理 (luci-app-switch-manager)

简体中文 | [English](README.en.md)

面向 OpenWrt 的 Linux DSA 交换机管理界面，采用 LuCI JavaScript 前端与 ucode 后端，直接构建在 OpenWrt 原生的 DSA、Linux 网桥、netifd、UCI 和 ubus/rpcd 之上，不引入独立的网络配置体系。

七个页面位于 **网络 → 交换机管理**，以标签页形式呈现：概览（`admin/network/switch-manager/overview`）、端口管理（`admin/network/switch-manager/ports`）、VLAN 管理（`admin/network/switch-manager/vlans`）、网桥管理（`admin/network/switch-manager/bridges`）、端口隔离（`admin/network/switch-manager/isolation`）、流量统计（`admin/network/switch-manager/statistics`）与备份升级（`admin/network/switch-manager/backups`）。父级菜单 `admin/network/switch-manager` 打开时进入概览。

## 安装

### 从 Releases 安装

1. 打开 [Releases](https://github.com/Arthur97172/luci-app-switch-manager/releases) 页面，下载与固件版本对应的包。
2. 上传到路由器（例如 `/tmp`）后安装：

   **OpenWrt 24.10 及更早版本（opkg）**

   ```sh
   opkg install /tmp/luci-app-switch-manager_*.ipk

   # 可选：简体中文语言包
   opkg install /tmp/luci-i18n-switch-manager-zh-cn_*.ipk
   ```

   **OpenWrt 25.12 及更新版本（apk）**

   ```sh
   apk add --allow-untrusted /tmp/luci-app-switch-manager-*.apk

   # 可选：简体中文语言包
   apk add --allow-untrusted /tmp/luci-i18n-switch-manager-zh-cn-*.apk
   ```

3. 刷新 LuCI，菜单中会出现 **网络 → 交换机管理**。

> 不安装语言包时界面为英文。包架构为 `all`，同一份产物可用于 ARM、ARM64、x86、MIPS 等平台。

### 从源码编译

```sh
cd openwrt
./scripts/feeds update -a
./scripts/feeds install -a
git clone https://github.com/Arthur97172/luci-app-switch-manager.git package/luci-app-switch-manager
make menuconfig     # LuCI → Applications → luci-app-switch-manager
make package/luci-app-switch-manager/compile V=s
```

产物位于 `bin/packages/<arch>/base/`。

## 功能

- **设备发现**：综合 `/sys/class/net`、DSA sysfs 属性、设备树、网桥、驱动与 PHY 信息识别物理端口，区分 DSA 用户端口、CPU/conduit 口、网桥、VLAN、无线与虚拟接口。
- **能力检测**：报告全局特性（DSA、VLAN 过滤、STP、RSTP、IGMP 监听、端口隔离）的支持状态，并列出运行环境依赖（`ip`、`ethtool`、`bridge`、rtnl、ubus，以及 RSTP 所需的 `ustp` 守护进程）与各交换机提供者的检测状态；只有来自实际观测的项才标记为支持。RSTP 仅在检测到 `/sbin/bridge-stp` 辅助程序且 `ustpd` 守护进程运行时报告为支持，否则明确报告为不可用。概览页仅在检测到异常时显示可展开的“能力”面板（必需的运行时依赖 `ip`/rtnl/ubus 缺失、检测到只读交换机提供者，或已有网桥但 VLAN 过滤、STP、IGMP 监听、端口隔离中某项未获确认），展开后可按网桥查看各特性与检测依据；一切正常时面板隐藏，使概览保持简洁。未安装可选的 `ustp`/`ethtool` 或设备没有 DSA 交换机属于正常配置，不会单独触发该面板，分别由对应表单说明或无交换机提示告知。界面按后端上报的状态渲染空态与不可用提示，缺失工具不会导致页面崩溃。
- **提供者接口**：设备、端口、端口详情与统计的只读操作通过统一的交换机提供者接口汇总，当前提供者为 Linux DSA 与只读的 Qualcomm SSDK；RPC 与能力检测不直接依赖具体交换机实现，为后续后端预留接入点。
- **概览**：集中显示交换机数量、已连接/总交换机端口数、网桥数、VLAN 数、设备驱动与型号、端口链路/速率/双工/所属网桥，以及网桥的 VLAN 过滤与 STP 状态及成员。交换机端口先以可换行的前面板图块显示链路、速率、所属网桥与 VLAN 成员关系，再以卡片列表呈现，供快速查看状态；详细的端口信息与操作在端口管理页。交换机型号优先取自设备树（`model`，其次 `compatible`），缺失时回退为驱动名。由 SoC 以太网 MAC 提供、不属于 DSA 交换机的物理接口单独显示在“其他以太网接口”区块，字段与“交换机端口”一致（链路、速率、双工与所属网桥）；启用、禁用与 MTU 修改在端口管理页完成。链路状态与 RX/TX 流量每 2 秒自动刷新，页面不可见时暂停。
- **端口管理**：列出交换机端口的管理状态、链路、速率、双工、自动协商、MTU、所属网桥与 VLAN；展开卡片可查看提供者上报的交换机端口号与接口模式、PHY 地址/驱动/ID、支持及通告的链路模式、EEE 状态，以及 64 位 RX/TX 字节、包、错误和丢包计数。EEE 仅在 `ethtool` 实际报告支持时可切换，通过 `config device` 的 `option eee` 由 netifd 原生持久化；驱动不支持时显示为不支持，不会显示可用的开关。若 `ethtool --module-info` 报告光模块信息，详情中会额外显示标识、接口类型、厂商、型号、序列号、生产日期、标称速率、传输距离、温度、电压、电流与收发光功率；该信息只读，不提供光模块写入。链路、速率与双工每 2 秒自动刷新。可对端口执行管理性启用或禁用，通过 `config device` 的 `enabled` 选项由 netifd 原生持久化；禁用承载管理接口或其他已配置网络接口的端口前会提示可能断开或中断网络访问，所有变更都经过校验、备份和服务端回滚保护。非交换机物理接口（如由 SoC MAC 驱动的 `lan2`、`wan`）在“其他以太网接口”区块中可管理性启用/禁用并修改 MTU，分别通过 `config device` 的 `enabled` 与 `mtu` 由 netifd 原生持久化，MTU 范围取自内核对接口上报的 `min_mtu`/`max_mtu`；这些操作同样经过校验、变更预览、备份、管理口与 SQM 风险提示及服务端回滚保护，不提供 EEE 或 VLAN 控制。
- **VLAN 管理**：以矩阵编辑各端口的 VLAN 成员关系，区分带标签、不带标签（PVID）和不参与；支持新增、修改、删除 VLAN，校验 VLAN ID 范围、端口归属和 PVID 唯一性。承载管理地址的网桥会显示断开风险提示，变更仍受服务端回滚保护。移动端矩阵支持横向滚动，并固定表头与 VLAN 列。
- **网桥管理**：列出运行中的网桥及成员，创建、修改和删除网桥，配置端口成员、VLAN 过滤、生成树协议（关闭 / STP / RSTP）和 IGMP 监听，以及网桥优先级、转发延迟、hello 时间、最大老化时间、MAC 老化时间、IGMP 健壮度和查询间隔等高级参数。高级参数作为原生 netifd `config device` 选项写入；编辑时未改动的值不会被重写，创建时则按表单中的值全部显式写入。开启 RSTP 时写入 `stp '1'` 与 `stp_proto 'rstp'`，由 ustp 守护进程运行；开启普通 STP 时显式写入 `stp_proto 'stp'`；后端从不写 `stp_kernel`。RSTP 运行时 ustp 不读取网桥优先级，因此选择 RSTP 时该输入框被禁用。未安装 ustp 时 RSTP 选项不可选并显示说明。承载管理地址的网桥受保护，不能在此修改或删除。移动端使用底部抽屉表单。
- **端口隔离**：通过普通 `config device` 段的 `option isolate` 切换网桥端口的 `brport/isolated`，由 netifd 原生持久化。页面明确说明这是 Linux 网桥隔离，不声称硬件卸载。内核网桥本身只实现 STP，RSTP 由可选的 ustp 守护进程提供（见“网桥管理”）。承载管理地址的网桥会显示断开风险提示。
- **流量统计**：每 2 秒读取全部以太网接口（交换机端口与由 SoC MAC 提供、不属于 DSA 交换机的接口）的 64 位 RX/TX 字节、包、错误和丢包计数，按计数差与经过时间计算实时速率，并用趋势图显示最近两分钟的变化；页面不可见时暂停轮询，计数器重置或接口消失时不会产生错误速率。没有物理端口的设备会改为显示网桥成员接口，并明确说明。无线接口在交换机端口下方的独立只读区域中显示，标注为网桥成员且不计入交换机端口总量，不修改任何无线设置。
- **变更预览**：每次配置变更先完整校验，并在对话框中列出将要修改的 UCI 节与选项（旧值 → 新值）；再次点击确认后才写入。没有差异时只提示，不写配置、不启动回滚计时。
- **配置安全**：应用前完整校验；写入前备份 `/etc/config/network`；变更通过 UCI 提交并由 netifd 生效；服务端独立计时器等待确认，浏览器断开或超时后自动恢复原配置；未确认期间拒绝再次应用；同一时间只允许一个配置操作，进程中断遗留的锁会按时间判定为过期并回收。未确认的变更会在 `/etc/switch-manager/` 写入持久标记和已应用文件副本，开机时由 `switch-manager` 初始化脚本在 netifd 启动前恢复备份；若 `/etc/config/network` 在关机期间已被其他方式修改，则只清理标记、不改动当前配置。备份升级页提供配置备份列表，可手动创建快照并恢复；每条手动备份与回滚快照都在“恢复”按钮后提供“删除”按钮，删除前需确认且不可撤销。删除仅接受固定目录内合法命名的备份文件，存在待确认变更或开机回滚标记时禁止删除自动回滚快照。恢复会替换整个网络配置（包括 WAN、LAN 等），同样经过校验、二次确认与服务端回滚保护，手动快照最多保留 10 份。当变更涉及已启用的 SQM 实例所管理的接口时，界面会先提示影响并要求二次确认；SQM 配置和流量控制只读，不会被修改。
- **备份升级**：页面上方提供“LuCI 更新”区域，可检查 GitHub Releases 最新版本并安装更新。更新时按当前包管理器（apk / opkg）选择对应的安装包，如已安装简体中文语言包则一并更新；通过 GitHub API release asset 数字 ID 下载安装包并校验 SHA-256 摘要，再使用包管理器安装（apk 加 `--no-network`）并清理 LuCI 缓存；安装由后台任务执行，前端轮询独立状态脚本，避免受 LuCI RPC 超时限制。页面的“已安装版本”由更新助手从包管理器实时读取，并在打开页面和安装完成后刷新。若已安装版本高于最新 Release，会先要求确认降级重装。远程操作由受限的 `/usr/libexec/switch-manager-update` 与 `/usr/libexec/switch-manager-update-status` 辅助脚本执行，rpcd ACL 仅授予这两个脚本的执行权限与 rpcd file exec 方法，不开放任意 shell 命令；依赖 `curl` 与 `jsonfilter`。
- **无交换机提供者时**：明确提示未检测到交换机管理提供者，并继续展示以太网接口与网桥信息，不把普通以太网口伪装成交换机端口。
- **RPC**：只读方法 `getStatus`、`getDevices`、`getPorts`、`getLive`、`getPortDetails`、`getCapabilities`、`getBridges`、`getVlans`、`getIsolation`、`getStatistics`、`getBackups`；配置方法 `validateConfig`、`backupConfig`、`restoreBackup`、`deleteBackup`、`applyConfig`、`confirmConfig`、`rollbackConfig`，读写权限在 rpcd ACL 中分离。
- **界面**：七个页面以标签页呈现，自动跟随 LuCI 的浅色/深色主题与语言；移动优先布局，窄屏卡片自动单列，对话框在窄屏转为底部抽屉并适配安全区域。只读交换机提供者提示仅在概览页显示。

尚不支持：交换机芯片厂商专有扩展（Qualcomm SSDK 提供者当前为只读）。RSTP 通过可选的 ustp 守护进程提供，仅在系统实际安装并运行 ustp 时出现在网桥表单的生成树选择器中。EEE 切换已实现，仅在驱动实际报告支持时提供。

## 兼容性

- OpenWrt 24.10.x（opkg / ipk）。1.4.x 的 ipk 与中文语言包在 24.10.8 x86_64 rootfs 中连同依赖安装成功，页面与 RPC 正常运行。24.10 的 ucode 要求导出函数以 `};` 结尾，后端已按两版兼容方式修正。此前已在 OpenWrt 24.10-SNAPSHOT（ipq95xx）真机上完成 ipk 安装与中文语言包、全部 RPC 方法、全部页面、双语与两种主题的验证。该设备无 DSA 交换机，DSA 功能已在其他硬件上验证（见上文 25.12 部分）。
- OpenWrt 25.12.x（apk）。1.4.x 的 apk 与中文语言包在 25.12.6 x86_64 rootfs 中连同依赖安装成功；并在 OpenWrt 25.12-SNAPSHOT（sbe1v1k，ipq95xx）真机上完成安装、1.3.5 → 1.4.0 升级、卸载、全部页面、双语、Bootstrap 与 Argon 3.x 的浅色/深色外观、320–1440 像素宽度、端口禁用/启用与确认流程的验证。未确认的更改在 60 秒后由服务端计时器自动回滚，`/etc/config/network` 逐字节恢复。1.4.1 的变更预览在同一设备上完成了网桥创建、修改、删除的浏览器全流程验证，包括中文界面与 390 像素宽的移动端底部抽屉。1.4.2 的高级网桥参数在同一设备上通过 RPC 与浏览器验证：创建时全部参数写入 UCI 并在运行中的网桥上生效，未改动的编辑不产生差异，单参数修改的预览只列出该项，超时未确认的更改会自动恢复原参数，仅存在于 UCI 的网桥也能回退到配置值。端口 EEE 开关也在同一设备上验证了启用、禁用、无差异时不写配置以及超时自动回滚；不支持 EEE 的端口会被后端拒绝。1.5.0 的交换机型号识别、合并读取的端口列表、前面板图块与光模块只读诊断在 Gemtek W1700K（`mt7530-mmio`，真 DSA）上验证：型号取自设备树 `compatible`，端口列表一次读取完成，前面板在 320/390/1280 像素下无横向溢出，无光模块时详情不显示该区块；对 DSA 端口执行禁用并让服务端计时器超时后，`/etc/config/network` 逐字节恢复，确认的禁用保持不变，随后已恢复原状。该路由器 `br-lan` 承载管理地址且两个 DSA 端口均为其成员，因此未在其上执行 VLAN 或网桥 VLAN 写入；这些路径由 `br-vlantest` 与合成测试覆盖。前述 sbe1v1k 设备无 DSA 交换机；本版的 DSA 验证使用 Gemtek W1700K。1.6.0 增加断电保护：未确认的变更会在 `/etc/switch-manager/` 保留标记和已应用文件副本，开机时由 `switch-manager` 初始化脚本（START=19，早于 network 的 20）在 netifd 启动前校验并在配置仍等于已应用副本时恢复备份；若关机期间配置被其他方式修改，则只清理标记、不改动当前文件。该逻辑已在 24.10.8 与 25.12.6 rootfs chroot 中覆盖恢复、配置被改动、非法备份路径、无标记和初始化脚本钩子等场景，未在真机上实际切断电源验证。同时修复了光模块字段解析（ucode 正则把标签后的空白留在捕获组，导致真实模块也被判定为无信息），新增解析单元测试；端口发现增加 500 ms 进程内缓存，隐藏的浏览器标签页不再定时唤醒，而是在页面重新可见时立即刷新一次。1.7.0 增加可选的 RSTP（802.1w）支持：后端检测 `/sbin/bridge-stp` 辅助程序与 `ustpd` 守护进程，只有两者都可用时才把 RSTP 报告为支持并允许在网桥表单中选择。已在 Gemtek W1700K 上完成真机验证：通过应用 RPC 创建测试网桥并选择 RSTP 后，UCI 写入 `stp '1'` 与 `stp_proto 'rstp'`，内核 `stp_state` 为 2（用户态），`getBridges` 报告 `mode: "user"`、`protocol: "rstp"`，在 veth 对端捕获到 802.1w Rapid STP BPDU（hello 1 秒）；未确认的变更在 120 秒后被服务端计时器自动恢复，`/etc/config/network` 与测试前备份的 SHA-256 一致；显式确认后 RSTP 配置保持；切换为普通 STP 后捕获到 802.1d Config BPDU；对管理网桥 `br-lan` 的修改被 `bridge.management_protected` 拒绝；重启后 ustpd 在 network 之前启动，测试网桥仍以 RSTP 运行，待确认标记为空。测试完成后已删除测试网桥、临时 veth 与测试专用软件包，`/etc/config/network` 与测试前逐字节一致。RSTP 相关文案已加入英文与简体中文翻译并通过翻译检查（284 条），但未在真机上构建 `.lmo` 后逐字查看中文界面。1.8.0 将“备份管理”标签页更名为“备份升级”，并在“配置备份”上方新增“LuCI 更新”区域：通过受限的 `/usr/libexec/switch-manager-update` 检查 GitHub Releases 最新版本，按 apk/opkg 选择安装包并同步更新已安装的简体中文语言包，校验 Release 资产地址与 SHA-256 摘要，降级重装前要求确认，安装后清理 LuCI 缓存；概览页的“能力”面板改为仅在检测到异常时显示。已在 Gemtek W1700K（OpenWrt 25.12-SNAPSHOT）上部署并核对文件校验和：更新助手 `check` 返回 `OK`、`PM=apk`、`LATEST=1.7.0-r1`、`I18N=1`，后端报告版本 1.8.0。由于当时最新 Release 早于该功能，未从卡片执行实际安装；更新流程由前端与后端桩测试覆盖。1.9.0 在“备份升级”页的“配置备份”列表中，为每条手动备份与回滚快照在“恢复”按钮后新增“删除”按钮：删除前需二次确认且不可撤销，后端仅接受固定目录内符合命名规则的备份文件（拒绝路径遍历、符号链接与非普通文件），并通过配置锁串行化；自动回滚快照在存在待确认变更或开机保护标记时禁止删除。已在 Gemtek W1700K（OpenWrt 25.12-SNAPSHOT）部署验证：`deleteBackup` 方法注册成功，非法名称与缺失快照返回对应错误码，临时手动备份创建后可正常删除，原有手动备份与自动回滚快照保持不变；中英文文案已加入并通过翻译检查，后端版本号更新为 1.9.0。1.9.1 修复“LuCI 更新”安装后“已安装版本”仍显示旧版本的问题：`switch-manager-update` 新增本地 `installed` 操作并从 apk/opkg 实时读取版本，`check`/安装结果也返回 `INSTALLED`；前端在渲染卡片时、检查更新后及安装完成后都用该值刷新显示，不再只依赖安装脚本写入 JS 的静态版本。该改动由前端与后端桩测试覆盖，尚未在真机上执行一次实际升级验证。1.9.2 重构“安装更新”后端与前端以兼容慢速网络和受限路由器环境：改用 GitHub API release asset 数字 ID 下载并强制校验 SHA-256 摘要；Release 元数据请求收紧超时并优先 IPv4；新增 `install-bg`/`reinstall-bg` 后台任务与独立 `/usr/libexec/switch-manager-update-status` 状态脚本，结果文件原子写入并处理锁交接；`apk add` 增加 `--no-network`；前端改为轮询状态并新增 `worker_lost`/`timeout` 错误文案；保留同步 `install`/`reinstall` 入口供旧前端调用；rpcd ACL 增加状态脚本执行权限。该改动由前端、后端桩测试与翻译检查覆盖，尚未在真机上执行一次实际升级验证。
- 主题：`luci-theme-bootstrap` 与 `luci-theme-argon` 3.x 已在浅色/深色外观下逐页验证；`luci-theme-argon` 2.x 未在 OpenWrt 25.12 的软件源中提供，本版本未能在真机验证，仅沿用同一套 `sm-` 前缀主题变量与回退样式，不做兼容性承诺。无独立主题开关，自动跟随 LuCI 外观。
- 语言：English / 简体中文，跟随 LuCI 语言设置；缺失翻译回退英文。
- 与 `luci-app-sqm`、`firewall4`、netifd 及原生 LuCI 网络配置共存；不修改防火墙，不操作 SQM，不直接写交换机 ASIC。

## 安全说明

- 所有 RPC 调用都经过 LuCI 会话与 rpcd ACL 校验；只读方法与配置方法权限分离。
- 后端不提供任意命令执行接口，不拼接用户输入到 shell 命令；网桥名、接口名和令牌都经过严格校验。
- 配置方法只修改 `/etc/config/network` 中受管的网桥与伴随接口，不触碰 WAN、LAN 或防火墙；管理网桥受保护。

## 工作原理

- 前端：`htdocs/luci-static/resources/view/switch-manager/overview.js`，配合 `switch-manager/js/` 下的 API 与辅助模块，以及 `switch-manager/css/` 中的 `sm-` 前缀样式。
- 后端：`root/usr/share/ucode/switch-manager/*.uc` 模块，由 `root/usr/share/rpcd/ucode/switch-manager.uc` 注册为 ubus 对象 `switch-manager`，运行在 LuCI 自带的 ucode 运行时上。
- 网络信息来自 `/sys/class/net`、`ip`、`bridge`、`ethtool`（存在时）、UCI 与 ubus；不直接操作交换机 ASIC 寄存器。

## 文件结构

```
luci-app-switch-manager/
├── Makefile
├── htdocs/luci-static/resources/
│   ├── view/switch-manager/
│   │   ├── overview.js  ports.js  vlans.js
│   │   ├── bridges.js  isolation.js  statistics.js
│   │   ├── backups.js
│   └── switch-manager/
│       ├── js/
│       │   ├── api.js  helpers.js  capabilities.js
│       │   ├── capability-panel.js  backups.js  notices.js
│       │   ├── pending.js  live.js  dialog.js  flow.js  ethernet.js
│       └── css/{common,responsive}.css
├── root/usr/share/
│   ├── ucode/switch-manager/
│   │   ├── rpc.uc  config.uc  discovery.uc  capabilities.uc
│   │   ├── ports.uc  bridges.uc  vlans.uc  isolation.uc
│   │   ├── statistics.uc  links.uc  sqm.uc  util.uc  rollback.uc
│   │   ├── ustp.uc
│   │   └── providers.uc  providers/{dsa,ssdk}.uc
│   ├── rpcd/ucode/switch-manager.uc
│   ├── rpcd/acl.d/luci-app-switch-manager.json
│   └── luci/menu.d/luci-app-switch-manager.json
├── po/
│   ├── templates/switch-manager.pot
│   ├── en/switch-manager.po
│   └── zh_Hans/switch-manager.po
├── .github/workflows/build.yml
├── README.md / README.en.md
└── LICENSE
```

## 依赖

- `luci-base`
- `rpcd-mod-ucode`
- `ucode-mod-fs`、`ucode-mod-uci`、`ucode-mod-rtnl`
- `ip-full`

`ethtool` 为可选工具：缺失时相关字段显示为未检测到，其余功能正常。

`ustp` 为 RSTP 的可选运行时依赖：未安装时 RSTP 显示为不可用，其余功能正常。安装 ustp 会把网桥的 STP 交由 ustpd 以用户态运行，请留意对现有网桥的影响。

## 构建

GitHub Actions 在每次推送到 `main` 时先检查 `htdocs` 下 JavaScript 语法，再使用 OpenWrt 24.10.8 SDK 编译 `.ipk`、使用 25.12.6 SDK 编译 `.apk`，同时生成 `luci-i18n-switch-manager-zh-cn`，并以包版本创建 Release。详见 `.github/workflows/build.yml`。

## 许可证

[GPL-3.0-only](LICENSE)
