#!/bin/sh
# Manage the OpenWrt crontab entry for WrtMiMi subscription auto-updates

CRON_FILE="/etc/crontabs/root"

sync_cron() {
	mkdir -p /etc/crontabs
	touch "$CRON_FILE"

	local tmp_cron="/tmp/wrtmimi_cron_$$"
	grep -v '# wrtmimi-auto-' "$CRON_FILE" > "$tmp_cron" 2>/dev/null || true

	local sub_auto sub_expr
	sub_auto="$(uci -q get wrtmimi.main.sub_auto_update)"
	sub_expr="$(uci -q get wrtmimi.main.sub_update_cron)"

	if [ "$sub_auto" = "1" ]; then
		# UCI can be edited by hand or hold a value written by an older build.
		# Never emit a line busybox cron would discard: fall back to the daily
		# default so auto-update keeps working instead of silently dying.
		[ -n "$sub_expr" ] || sub_expr='0 5 * * *'
		if ! printf '%s' "$sub_expr" | grep -qE '^[0-5]?[0-9] ([01]?[0-9]|2[0-3]) \* \* \*$'; then
			logger -t wrtmimi "invalid sub_update_cron '${sub_expr}', using 0 5 * * *"
			sub_expr='0 5 * * *'
		fi
		printf '%s /usr/libexec/wrtmimi/sub-manager.uc fetch_all >/dev/null 2>&1 # wrtmimi-auto-sub\n' \
			"$sub_expr" >> "$tmp_cron"
	fi

	# Unconditional: a long-running instance would otherwise grow its log inside
	# tmpfs (RAM) without bound, since start_service only rotates on restart.
	printf '0 * * * * /usr/libexec/wrtmimi/rotate-log.sh >/dev/null 2>&1 # wrtmimi-auto-log\n' \
		>> "$tmp_cron"

	mv -f "$tmp_cron" "$CRON_FILE"
	/etc/init.d/cron reload >/dev/null 2>&1 || /etc/init.d/cron restart >/dev/null 2>&1 || true
}

remove_cron() {
	[ -f "$CRON_FILE" ] || return 0
	local tmp_cron="/tmp/wrtmimi_cron_$$"
	grep -v '# wrtmimi-auto-' "$CRON_FILE" > "$tmp_cron" 2>/dev/null || true
	mv -f "$tmp_cron" "$CRON_FILE"
	/etc/init.d/cron reload >/dev/null 2>&1 || true
}

case "$1" in
	sync)
		sync_cron
		;;
	remove)
		remove_cron
		;;
	*)
		echo "Usage: $0 {sync|remove}" >&2
		exit 1
		;;
esac
