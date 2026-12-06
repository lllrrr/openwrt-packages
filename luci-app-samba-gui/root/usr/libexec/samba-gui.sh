#!/bin/sh
# luci-app-samba-gui 辅助脚本
# 由 LuCI 通过 rpcd file.exec 调用，用法:
#   /usr/libexec/samba-gui.sh <方法> [参数...]
#   涉及密码的方法(adduser/passwd)以参数传入（fs.exec 走 fork+exec，不经 shell，
#   特殊字符安全；新版 rpcd 禁止会话携带 env，故不走环境变量）
# 输出约定:
#   第一行 "OK" 或 "ERR 错误原因"，其后为数据行(按方法而定)

err() { echo "ERR $1"; exit 0; }
ok()  { echo "OK"; }

# Linux 用户名规则(与界面一致): 字母开头，2-24 位，仅字母/数字/点/下划线
is_name() {
	printf '%s' "$1" | grep -qE '^[a-zA-Z][a-zA-Z0-9._]{1,23}$'
}

# 路径合法性: 绝对路径、不含引号/分号/管道等危险字符、不含 /../ 或 /./ 组件
is_safe_path() {
	case "$1" in
		/*) ;;
		*) return 1 ;;
	esac
	# 禁止: 引号/反引号/分号/管道/与/重定向/反斜杠
	if printf '%s' "$1" | grep -qE '["'"'"'`;&|><\\]'; then
		return 1
	fi
	case "$1" in
		*$'\n'*|*$'\r'*) return 1 ;;
	esac
	case "/$1/" in
		*"/../"*|*"/./"*) return 1 ;;
	esac
	return 0
}

# sed 转义用户名中的正则元字符(仅 . 等少量，名字本身已被严格校验)
esc_name() {
	printf '%s' "$1" | sed 's/[.[\*^$]/\\&/g'
}

# 列出外置存储(U盘/移动硬盘)的挂载点: "挂载点<TAB>文件系统<TAB>设备"
# 注意: busybox awk 对「条件与{之间换行」会拆成两条语句，条件和{必须同行!
ext_mounts() {
	awk '$1 ~ /^\/dev\/(sd[a-z]+|hd[a-z]+|mmcblk1p[0-9]+)/ && $3 !~ /^squashfs/ && $2 !~ /^\/(rom|overlay|tmp|var|dev|proc|sys|etc|bin|sbin|usr|lib|www|root|jffs)(\/|$)/ && $2 !~ /^\/$/ { print $2 "\t" $3 "\t" $1 }' /proc/mounts | sed 's/\\040/ /g'
}

case "$1" in

mounts)
	ok
	ext_mounts
	;;

listdir)
	p="$2"
	[ -n "$p" ]          || err "路径为空"
	is_safe_path "$p"    || err "路径包含非法字符"
	[ -d "$p" ]          || err "目录不存在或不可访问"
	ok
	ls -1A "$p" 2>/dev/null | sort | while IFS= read -r f; do
		[ -e "$p/$f" ] || continue
		if [ -d "$p/$f" ]; then
			printf 'D\t%s\n' "$f"
		else
			printf 'F\t%s\n' "$f"
		fi
	done
	;;

mkdir)
	p="$2"
	[ -n "$p" ]       || err "路径为空"
	is_safe_path "$p" || err "路径包含非法字符"
	[ -e "$p" ]       && err "路径已存在"
	mkdir -p "$p" 2>/dev/null || err "创建失败（目录无写权限？）"
	chmod 0777 "$p" 2>/dev/null   # 确保新建目录对共享可写
	ok
	;;

users)
	ok
	# 列出 samba 用户(排除机器账号 $ 结尾)
	[ -f /etc/samba/smbpasswd ] && cut -d: -f1 /etc/samba/smbpasswd | grep -v '\$'
	;;

adduser)
	name="$2"
	[ -n "$name" ]    || err "用户名为空"
	is_name "$name"   || err "用户名不合法：以字母开头，2-24位，只能包含字母、数字、点、下划线（Linux 限制：不能以数字开头、不能用中文）"
	[ "$name" = root ] && err "不允许使用 root 作为 Samba 用户"
	# 密码: 参数直接传入（新版 rpcd 禁止会话携带 env），兼容旧 SGPASS 环境变量
	SGPASS="${3:-${SGENV:-}}"
	[ -n "$SGPASS" ]  || err "密码为空"
	[ ${#SGPASS} -ge 5 ]  || err "密码太短（至少 5 位）"
	[ ${#SGPASS} -le 64 ] || err "密码过长（最多 64 位）"
	case "$SGPASS" in *[$'\n'$'\r']*) err "密码不能包含换行符" ;; esac
	command -v smbpasswd >/dev/null 2>&1 || err "未找到 smbpasswd，请安装 samba4-server"

	esc=$(esc_name "$name")
	grep -qs "^${esc}:" /etc/samba/smbpasswd && err "Samba 用户已存在，无需重复添加"

	need_rollback=0
	if ! grep -qs "^${esc}:" /etc/passwd; then
		# OpenWrt 精简系统没有 useradd：手动写入 /etc/passwd 与 /etc/group
		uid=$(awk -F: '$3>=1000 && $3<65500 { if ($3>m) m=$3 } END { print (m==""?1000:m+1) }' /etc/passwd)
		gid=$(awk -F: '$3>=1000 && $3<65500 { if ($3>m) m=$3 } END { print (m==""?1000:m+1) }' /etc/group)
		printf '%s:x:%s:%s:smb user:/dev/null:/bin/false\n' "$name" "$uid" "$gid" >> /etc/passwd \
			|| err "写入 /etc/passwd 失败"
		printf '%s:x:%s:%s\n' "$name" "$gid" "$name" >> /etc/group
		need_rollback=1
	fi

	if printf '%s\n%s\n' "$SGPASS" "$SGPASS" | smbpasswd -a -s "$name" >/dev/null 2>&1; then
		ok
	else
		[ "$need_rollback" = 1 ] && {
			sed -i "/^${esc}:x:/d" /etc/passwd
			sed -i "/^${esc}:x:/d" /etc/group
		}
		err "smbpasswd 添加失败，请重试（部分系统要求密码不含全空格）"
	fi
	;;

deluser)
	name="$2"
	is_name "$name" || err "用户名不合法"
	esc=$(esc_name "$name")
	grep -qs "^${esc}:" /etc/samba/smbpasswd || err "Samba 用户不存在"
	smbpasswd -x "$name" >/dev/null 2>&1
	# 同时清理系统用户（仅删除本插件创建的 "名字:x:" 形式条目）
	sed -i "/^${esc}:x:/d" /etc/passwd
	sed -i "/^${esc}:x:/d" /etc/group
	ok
	;;

passwd)
	name="$2"
	is_name "$name" || err "用户名不合法"
	esc=$(esc_name "$name")
	grep -qs "^${esc}:" /etc/samba/smbpasswd || err "Samba 用户不存在"
	# 密码: 参数直接传入，兼容旧 SGPASS 环境变量
	SGPASS="${3:-${SGENV:-}}"
	[ -n "$SGPASS" ] || err "密码为空"
	[ ${#SGPASS} -ge 5 ]  || err "密码太短（至少 5 位）"
	[ ${#SGPASS} -le 64 ] || err "密码过长（最多 64 位）"
	case "$SGPASS" in *[$'\n'$'\r']*) err "密码不能包含换行符" ;; esac
	if printf '%s\n%s\n' "$SGPASS" "$SGPASS" | smbpasswd -s "$name" >/dev/null 2>&1; then
		ok
	else
		err "密码修改失败"
	fi
	;;

autoscan)
	# 扫描外置存储，为每个未共享的挂载点生成只读开放前的基础共享
	# 注意：绝不共享内置存储(/、/rom、/overlay、/tmp 等)，防止误删路由器文件
	# 去重：同名共享跳过 + 同路径共享跳过（手动共享过的路径绝不重复生成）
	# 开关：默认开启自动共享；仅当 disable_auto_share='1'（勾选"关闭自动共享外置硬盘"）时关闭
	[ "$(uci -q get samba4.@samba[0].disable_auto_share)" = "1" ] && err "自动共享已关闭（勾选了「关闭自动共享外置硬盘」）"
	command -v uci >/dev/null 2>&1 || err "未找到 uci"
	tmpf=$(mktemp /tmp/samba-gui.XXXXXX) || err "内部错误"
	ext_mounts > "$tmpf"
	newlist=""
	while IFS='	' read -r mp fstype dev; do
		[ -n "$mp" ] || continue
		name=$(basename "$mp")
		name=$(printf '%s' "$name" | tr -c 'a-zA-Z0-9' '_')
		name=$(printf '%s' "$name" | sed 's/^_*//; s/_*$//')
		[ -n "$name" ] || name="usb"
		case "$name" in [0-9]*) name="usb_$name" ;; esac
		uci -q show samba4."$name" >/dev/null && continue
		# 按路径去重: 任意已存在共享的 path 等于该挂载点则跳过
		dup=0
		for sec in $(uci -q show samba4 | sed -n 's/^samba4\.\([^.]*\)\.path=.*$/\1/p'); do
			[ "$(uci -q get samba4."$sec".path)" = "$mp" ] && { dup=1; break; }
		done
		[ "$dup" = 1 ] && continue
		tmpid=$(uci -q add samba4 sambashare) || continue
		uci rename samba4."$tmpid"="$name" 2>/dev/null
		uci set samba4."$name".name="$name"
		uci set samba4."$name".path="$mp"
		uci set samba4."$name".read_only='no'
		uci set samba4."$name".guest_ok='yes'
		uci set samba4."$name".browseable='yes'
		uci set samba4."$name".create_mask='0666'
		uci set samba4."$name".dir_mask='0777'
		newlist="${newlist}${name}
"
	done < "$tmpf"
	rm -f "$tmpf"
	uci commit samba4
	/etc/init.d/samba4 reload >/dev/null 2>&1
	ok
	printf '%s' "$newlist"
	;;

*)
	err "未知方法: $1"
	;;

esac
