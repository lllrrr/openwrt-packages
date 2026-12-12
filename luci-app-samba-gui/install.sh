#!/bin/sh
# luci-app-samba-gui 通用安装脚本（适用于 opkg / apk / 无包管理器的 OpenWrt 系固件）
#
# 前提(必需): LuCI(web 管理) + samba4-server(含 smbpasswd)；绝大多数带 NAS 功能的固件自带
# 其余依赖仅为 busybox 自带命令(uci/awk/sed/grep/tar)，无其他要求
#
# 安装: 把整个目录传到路由器后执行    sh install.sh
# 卸载:                                sh install.sh remove
#
# 安装内容:
#   /www/luci-static/resources/view/samba-gui.js         主界面
#   /usr/libexec/samba-gui.sh                             辅助脚本(用户管理/目录浏览/自动共享)
#   /usr/share/rpcd/acl.d/luci-app-samba-gui.json         rpcd ACL 授权
#   /usr/share/luci/menu.d/luci-app-samba-gui.json        菜单项 NAS -> 网络共享 GUI
#   /etc/hotplug.d/block/60-samba-gui-autoscan            U盘插拔自动共享

BASE=$(cd "$(dirname "$0")" && pwd)
FAIL=0

say()  { printf '%s\n' "$*"; }
warn() { printf '\033[33m%s\033[0m\n' "$*" 2>/dev/null || say "$*"; }
ok()   { printf '\033[32m%s\033[0m\n' "$*" 2>/dev/null || say "$*"; }
die()  { printf '\033[31m%s\033[0m\n' "$*" 2>/dev/null || say "$*"; exit 1; }

# ---------- 卸载模式 ----------
if [ "$1" = "remove" ]; then
	rm -f /www/luci-static/resources/view/samba-gui.js \
	      /usr/libexec/samba-gui.sh \
	      /usr/share/rpcd/acl.d/luci-app-samba-gui.json \
	      /usr/share/luci/menu.d/luci-app-samba-gui.json \
	      /etc/hotplug.d/block/60-samba-gui-autoscan
	rm -f /tmp/luci-indexcache* /tmp/luci-*cache* 2>/dev/null
	/etc/init.d/rpcd restart 2>/dev/null
	ok "已卸载 luci-app-samba-gui（samba4 服务与已有共享配置不受影响）"
	exit 0
fi

# ---------- 环境自检 ----------
say "== 环境自检 =="

[ -d /usr/share/luci/menu.d ] || { die "✗ 未检测到 LuCI(/usr/share/luci/menu.d 不存在)。请先安装 LuCI(luci-base) 再运行本脚本。"; FAIL=1; }
WEBROOT=/www
[ -d "$WEBROOT/luci-static/resources" ] || { die "✗ 未找到 LuCI 静态资源目录($WEBROOT/luci-static/resources)。"; FAIL=1; }

command -v smbd >/dev/null 2>&1 || { die "✗ 未找到 smbd，请先安装/启用 samba4-server（opkg: opkg install samba4-server | apk: apk add samba4-server）"; FAIL=1; }
command -v smbpasswd >/dev/null 2>&1 || warn "! 未找到 smbpasswd，界面上的用户管理将不可用（共享功能不受影响）。安装 samba4-server 后恢复。"
[ -f /etc/init.d/samba4 ] || warn "! 未找到 /etc/init.d/samba4 服务脚本，保存配置后可能需要手动重启路由器使 samba 生效。"

command -v uci >/dev/null 2>&1 || die "✗ 未找到 uci（不太可能，busybox 标配）。"
ubus list 2>/dev/null | grep -qx 'file' || warn "! rpcd 的 file 扩展未运行(ubus 无 file 对象)，界面将无法调用辅助脚本。请确认安装了 rpcd-mod-file / rpcd-mod-ucode。"

[ "$FAIL" = 1 ] && exit 1
ok "✓ 环境检查通过"

# ---------- 复制文件 ----------
say
say "== 安装 =="
mkdir -p "$WEBROOT/luci-static/resources/view" /usr/libexec /usr/share/rpcd/acl.d /usr/share/luci/menu.d /etc/hotplug.d/block

cp -f "$BASE/htdocs/luci-static/resources/view/samba-gui.js" "$WEBROOT/luci-static/resources/view/samba-gui.js" || die "✗ 复制主界面失败"
cp -f "$BASE/root/usr/libexec/samba-gui.sh" /usr/libexec/samba-gui.sh || die "✗ 复制辅助脚本失败"
chmod 755 /usr/libexec/samba-gui.sh
cp -f "$BASE/root/usr/share/rpcd/acl.d/luci-app-samba-gui.json" /usr/share/rpcd/acl.d/luci-app-samba-gui.json || die "✗ 复制 ACL 失败"
cp -f "$BASE/root/usr/share/luci/menu.d/luci-app-samba-gui.json" /usr/share/luci/menu.d/luci-app-samba-gui.json || die "✗ 复制菜单失败"
cp -f "$BASE/root/etc/hotplug.d/block/60-samba-gui-autoscan" /etc/hotplug.d/block/60-samba-gui-autoscan || die "✗ 复制热插拔脚本失败"
chmod 755 /etc/hotplug.d/block/60-samba-gui-autoscan

# ---------- 自检: 辅助脚本可运行 ----------
if /usr/libexec/samba-gui.sh mounts >/dev/null 2>&1; then
	ok "✓ 辅助脚本自检通过"
else
	die "✗ 辅助脚本运行异常，请把 /usr/libexec/samba-gui.sh mounts 的输出发给作者"
fi

# ---------- 刷新服务 ----------
rm -f /tmp/luci-indexcache* /tmp/luci-*cache* 2>/dev/null
/etc/init.d/rpcd restart 2>/dev/null
/etc/init.d/samba4 enable 2>/dev/null

say
ok "=============================================="
ok "  luci-app-samba-gui 安装完成!"
ok "=============================================="
say "浏览器 Ctrl+F5 强制刷新后，进入「NAS -> 网络共享 GUI」。"
say "卸载: sh $BASE/install.sh remove"
say
