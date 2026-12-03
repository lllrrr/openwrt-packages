# luci-app-terminal-manager

当前整合包（PKG_RELEASE=2），用于 Arthur / OpenWrt 源码编译。

## 已整合功能
- DHCP、邻居表和 hostapd 关联状态综合识别终端
- 在线/离线状态、最近上下线时间、在线时长和事件历史
- hostapd 客户端 RSSI、频段、信道
- hostapd 字节计数采样得到的实时上行/下行速率（仅供参考）
- nlbwmon 按 MAC 汇总的累计上传/下载流量（需要系统安装并运行 nlbwmon）
- LuCI 列表/卡片视图、搜索、在线过滤和自动刷新
- RSSI 信号质量和粗略距离等级（不显示米数；距离仅作信号强弱的近似提示）

## 安装到源码
将本目录 `luci-app-terminal-manager` 放到源码树 `package/` 下。
运行 `make menuconfig`，在 `LuCI -> Applications` 中选择 `luci-app-terminal-manager`。取消不再使用的 Pushbot。若需要累计流量统计，确保编译或安装 nlbwmon。

依赖：lua、libubus-lua、libubox-lua、luci-base、rpcd。

## 说明
距离等级会受墙体、天线方向、频段和干扰影响，不能当作真实物理距离。实时速率由 hostapd 累计字节数差分估算，刷新采样和设备驱动可能影响准确性。
