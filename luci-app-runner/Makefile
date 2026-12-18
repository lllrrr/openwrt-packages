# SPDX-License-Identifier: MIT
#
# Copyright (C) 2026 OpenWrt Runner Contributors

include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-runner
PKG_VERSION:=1.0.0
PKG_RELEASE:=3

LUCI_TITLE:=LuCI support for OpenWrt Runner (APK/IPK & Script Manager)
LUCI_DESCRIPTION:=A secure LuCI web application for uploading, downloading, installing APK/IPK packages and executing RUN/SH scripts with real-time logs and task queue management.
LUCI_PKGARCH:=all
LUCI_DEPENDS:=+luci-base +rpcd +ucode +ucode-mod-fs +ucode-mod-ubus +jsonfilter +curl +ca-bundle

PKG_LICENSE:=MIT
PKG_LICENSE_FILES:=LICENSE
PKG_MAINTAINER:=OpenWrt Runner Contributors

include $(TOPDIR)/feeds/luci/luci.mk

define Package/$(PKG_NAME)/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] || {
	for _d in /tmp/luci-runner /tmp/luci-runner/uploads /tmp/luci-runner/tasks /tmp/luci-runner/work; do
		if [ -L "$$_d" ] || { [ -e "$$_d" ] && [ ! -d "$$_d" ]; }; then
			echo "luci-app-runner: error: unsafe runtime path $$_d" >&2
			exit 1
		fi
		mkdir -p "$$_d" || exit 1
		[ ! -L "$$_d" ] && [ -d "$$_d" ] || { echo "luci-app-runner: error: unsafe runtime path $$_d" >&2; exit 1; }
		chmod 0700 "$$_d" || exit 1
	done
	chmod 0755 /www/cgi-bin/luci-runner-upload /usr/libexec/rpcd/luci.runner /usr/libexec/luci-runner/*.sh 2>/dev/null || true
	/etc/init.d/rpcd reload 2>/dev/null || true
	rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache 2>/dev/null || true
}
exit 0
endef

define Package/$(PKG_NAME)/prerm
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] || {
	case "$$1" in
		upgrade|pre-upgrade)
			echo "luci-app-runner: info: upgrade detected ($$1); preserving /tmp/luci-runner" >&2
			rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache 2>/dev/null || true
			exit 0
			;;
	esac
	if [ -L /tmp/luci-runner ]; then
		echo "luci-app-runner: warning: /tmp/luci-runner is a symlink, refusing to touch" >&2
	elif [ -d /tmp/luci-runner ]; then
		# Shutdown barrier: block new tasks, uploads, and downloads via .reserve.lock + .uninstalling
		_pr_pstart="0"
		[ -r "/proc/$$$$/stat" ] && _pr_pstart=$$(awk -F')' '{print $$NF}' "/proc/$$$$/stat" 2>/dev/null | awk '{print $$20}' || echo "0")
		_pr_nonce=$$(od -An -N4 -tx1 /dev/urandom 2>/dev/null | tr -d ' \n' || date +%s)
		_pr_owner="$$$$:$${_pr_pstart:-0}:$${_pr_nonce}"
		_pr_rlock="/tmp/luci-runner/.reserve.lock"
		_pr_locked=0
		_pr_tries=0
		_pr_max_wait="$${RUNNER_PRERM_LOCK_WAIT:-30}"
		while [ "$$_pr_tries" -lt "$$_pr_max_wait" ]; do
			if mkdir "$$_pr_rlock" 2>/dev/null; then
				if printf '%s\n' "$$_pr_owner" > "$$_pr_rlock/owner.tmp" 2>/dev/null && mv "$$_pr_rlock/owner.tmp" "$$_pr_rlock/owner" 2>/dev/null && [ "$$(cat "$$_pr_rlock/owner" 2>/dev/null)" = "$$_pr_owner" ]; then
					_pr_locked=1
					break
				fi
				rm -rf "$$_pr_rlock" 2>/dev/null || true
				break
			fi
			sleep 1 2>/dev/null || true
			_pr_tries=$$((_pr_tries + 1))
		done
		unknown_state=0
		still_alive=0
		_pr_barrier_ok=0
		if [ "$$_pr_locked" -ne 1 ]; then
			unknown_state=1
			echo "luci-app-runner: error: failed to acquire .reserve.lock during prerm; aborting destructive uninstall cleanup and preserving /tmp/luci-runner" >&2
		else
			if [ ! -L /tmp/luci-runner/.uninstalling ] && [ ! -L /tmp/luci-runner/.uninstalling.tmp ] && \
			   printf '%s\n' "$$_pr_owner" > /tmp/luci-runner/.uninstalling.tmp 2>/dev/null && \
			   chmod 0600 /tmp/luci-runner/.uninstalling.tmp 2>/dev/null && \
			   mv /tmp/luci-runner/.uninstalling.tmp /tmp/luci-runner/.uninstalling 2>/dev/null && \
			   [ -f /tmp/luci-runner/.uninstalling ] && [ ! -L /tmp/luci-runner/.uninstalling ] && \
			   [ "$$(cat /tmp/luci-runner/.uninstalling 2>/dev/null)" = "$$_pr_owner" ] && \
			   [ "$$(ls -ld /tmp/luci-runner/.uninstalling 2>/dev/null | awk '{print substr($$1,1,10)}')" = "-rw-------" ]; then
				_pr_barrier_ok=1
			else
				[ ! -L /tmp/luci-runner/.uninstalling.tmp ] && rm -f /tmp/luci-runner/.uninstalling.tmp 2>/dev/null || true
				unknown_state=1
				echo "luci-app-runner: error: failed to establish .uninstalling barrier during prerm; aborting destructive uninstall cleanup and preserving /tmp/luci-runner" >&2
			fi
			[ "$$(cat "$$_pr_rlock/owner" 2>/dev/null)" = "$$_pr_owner" ] && rm -rf "$$_pr_rlock" 2>/dev/null || true
		fi
		if [ "$$_pr_locked" -eq 1 ] && [ "$$_pr_barrier_ok" -eq 1 ]; then
		# Returns: 0 = verified alive, 1 = definitely dead, 2 = unknown/unverified
		is_verified_task_alive() {
			_pid="$$1"
			_pstart="$$2"
			[ -n "$$_pid" ] && [ "$$_pid" -gt 1 ] 2>/dev/null || return 1
			kill -0 "$$_pid" 2>/dev/null || return 1
			case "$$_pstart" in
				''|*[!0-9]*) return 2 ;;
				*) [ "$$_pstart" -gt 0 ] 2>/dev/null || return 2 ;;
			esac
			[ -r "/proc/$$_pid/stat" ] || return 2
			_st=$$(awk -F')' '{print $$NF}' "/proc/$$_pid/stat" 2>/dev/null | awk '{print $$1}')
			[ "$$_st" = "Z" ] || [ "$$_st" = "X" ] && return 1
			_cur=$$(awk -F')' '{print $$NF}' "/proc/$$_pid/stat" 2>/dev/null | awk '{print $$20}')
			case "$$_cur" in
				''|*[!0-9]*) return 2 ;;
				*) [ "$$_cur" -gt 0 ] 2>/dev/null || return 2 ;;
			esac
			[ "$$_cur" = "$$_pstart" ] || return 1
			return 0
		}

		# Returns: 0 = verified alive (leader verified), 1 = definitely dead, 2 = unknown/unverified (possible PGID reuse)
		is_task_group_alive() {
			_pid="$$1"
			_pgid="$$2"
			_pstart="$$3"
			is_verified_task_alive "$$_pid" "$$_pstart"
			_vrc=$$?
			if [ "$$_vrc" -eq 0 ]; then
				if [ -n "$$_pgid" ] && [ "$$_pgid" -gt 1 ] 2>/dev/null && [ -r "/proc/$$_pid/stat" ]; then
					_actual_pg=$$(awk -F')' '{print $$NF}' "/proc/$$_pid/stat" 2>/dev/null | awk '{print $$3}')
					_actual_sid=$$(awk -F')' '{print $$NF}' "/proc/$$_pid/stat" 2>/dev/null | awk '{print $$4}')
					[ "$$_actual_pg" = "$$_pgid" ] && [ "$$_actual_sid" = "$$_pid" ] && return 0
					return 2
				fi
				return 0
			fi
			[ "$$_vrc" -eq 2 ] && return 2
			if [ -n "$$_pgid" ] && [ "$$_pgid" -gt 1 ] 2>/dev/null && [ "$$_pgid" = "$$_pid" ]; then
				# Leader exited: if kill -0 -pgid succeeds, PGID may be reused or have detached children -> unknown (never signal)
				kill -0 "-$$_pgid" 2>/dev/null && return 2
			fi
			return 1
		}

		read_meta_field() {
			_mf="$$1"
			_mk="$$2"
			if command -v jsonfilter >/dev/null 2>&1; then
				jsonfilter -i "$$_mf" -e "@.$$_mk" 2>/dev/null && return 0
			fi
			if command -v ucode >/dev/null 2>&1; then
				RUNNER_MF="$$_mf" RUNNER_MK="$$_mk" ucode -e "import * as fs from 'fs'; let m = json(fs.readfile(getenv('RUNNER_MF'))); let v = m[getenv('RUNNER_MK')]; if (v !== null) print(v, '\n');" 2>/dev/null && return 0
			fi
			return 1
		}

		validate_prerm_fields() {
			case "$$1" in
				starting|queued|running|cancelling|success|failed|terminated) ;;
				*) return 1 ;;
			esac
			case "$$2" in ''|*[!0-9]*) return 1 ;; esac
			case "$$3" in ''|*[!0-9]*) return 1 ;; esac
			case "$$4" in
				''|*[!0-9]*) return 1 ;;
				*) [ "$$4" -gt 0 ] 2>/dev/null || return 1 ;;
			esac
			if [ "$$3" -gt 1 ] 2>/dev/null && [ "$$3" -ne "$$2" ] 2>/dev/null; then
				return 1
			fi
			return 0
		}

		if [ -d /tmp/luci-runner/tasks ]; then
			# 1. Signal verified active or still-running task process groups to terminate
			for tdir in /tmp/luci-runner/tasks/*; do
				[ -d "$$tdir" ] || continue
				meta="$$tdir/meta.json"
				if [ ! -f "$$meta" ]; then
					unknown_state=1
					continue
				fi
				status=$$(read_meta_field "$$meta" "status")
				pid=$$(read_meta_field "$$meta" "pid")
				pgid=$$(read_meta_field "$$meta" "pgid")
				pstart=$$(read_meta_field "$$meta" "proc_start")
				if ! validate_prerm_fields "$$status" "$$pid" "$$pgid" "$$pstart"; then
					unknown_state=1
					continue
				fi
				is_task_group_alive "$$pid" "$$pgid" "$$pstart"
				_grc=$$?
				if [ "$$_grc" -eq 2 ]; then
					unknown_state=1
					continue
				fi
				if [ "$$_grc" -eq 0 ]; then
					if [ -n "$$pgid" ] && [ "$$pgid" -gt 1 ] 2>/dev/null && [ "$$pgid" = "$$pid" ]; then
						kill -TERM "-$$pgid" 2>/dev/null || true
					fi
					is_verified_task_alive "$$pid" "$$pstart"
					if [ "$$?" -eq 0 ]; then
						kill -TERM "$$pid" 2>/dev/null || true
					fi
				fi
			done

			# 2. Wait up to 5 seconds for verified task processes and groups to exit
			waited=0
			while [ "$$waited" -lt 5 ]; do
				any_alive=0
				for tdir in /tmp/luci-runner/tasks/*; do
					[ -d "$$tdir" ] || continue
					meta="$$tdir/meta.json"
					if [ ! -f "$$meta" ]; then
						unknown_state=1
						continue
					fi
					status=$$(read_meta_field "$$meta" "status")
					pid=$$(read_meta_field "$$meta" "pid")
					pgid=$$(read_meta_field "$$meta" "pgid")
					pstart=$$(read_meta_field "$$meta" "proc_start")
					validate_prerm_fields "$$status" "$$pid" "$$pgid" "$$pstart" || { unknown_state=1; continue; }
					is_task_group_alive "$$pid" "$$pgid" "$$pstart"
					_grc=$$?
					if [ "$$_grc" -eq 2 ]; then
						unknown_state=1
					elif [ "$$_grc" -eq 0 ]; then
						any_alive=1
						break
					fi
				done
				[ "$$any_alive" -eq 0 ] && break
				sleep 1
				waited=$$((waited + 1))
			done

			# 3. Force kill any stubborn verified task process groups
			for tdir in /tmp/luci-runner/tasks/*; do
				[ -d "$$tdir" ] || continue
				meta="$$tdir/meta.json"
				if [ ! -f "$$meta" ]; then
					unknown_state=1
					continue
				fi
				status=$$(read_meta_field "$$meta" "status")
				pid=$$(read_meta_field "$$meta" "pid")
				pgid=$$(read_meta_field "$$meta" "pgid")
				pstart=$$(read_meta_field "$$meta" "proc_start")
				validate_prerm_fields "$$status" "$$pid" "$$pgid" "$$pstart" || { unknown_state=1; continue; }
				is_task_group_alive "$$pid" "$$pgid" "$$pstart"
				_grc=$$?
				if [ "$$_grc" -eq 2 ]; then
					unknown_state=1
					continue
				fi
				if [ "$$_grc" -eq 0 ]; then
					if [ -n "$$pgid" ] && [ "$$pgid" -gt 1 ] 2>/dev/null && [ "$$pgid" = "$$pid" ]; then
						kill -KILL "-$$pgid" 2>/dev/null || true
					fi
					is_verified_task_alive "$$pid" "$$pstart"
					if [ "$$?" -eq 0 ]; then
						kill -KILL "$$pid" 2>/dev/null || true
					fi
				fi
			done
			sleep 1

			# 4. Final task verification before removing /tmp/luci-runner
			for tdir in /tmp/luci-runner/tasks/*; do
				[ -d "$$tdir" ] || continue
				meta="$$tdir/meta.json"
				if [ ! -f "$$meta" ]; then
					unknown_state=1
					continue
				fi
				status=$$(read_meta_field "$$meta" "status")
				pid=$$(read_meta_field "$$meta" "pid")
				pgid=$$(read_meta_field "$$meta" "pgid")
				pstart=$$(read_meta_field "$$meta" "proc_start")
				validate_prerm_fields "$$status" "$$pid" "$$pgid" "$$pstart" || { unknown_state=1; continue; }
				is_task_group_alive "$$pid" "$$pgid" "$$pstart"
				_grc=$$?
				if [ "$$_grc" -eq 2 ]; then
					unknown_state=1
				elif [ "$$_grc" -eq 0 ]; then
					still_alive=1
					break
				fi
			done
		fi

		# 5. Always check .deleting.*, uploads, work locks, and /proc references regardless of tasks dir existence
		for ddir in /tmp/luci-runner/tasks/.deleting.* /tmp/luci-runner/uploads/.deleting.* /tmp/luci-runner/work/.deleting.*; do
			[ -d "$$ddir" ] && unknown_state=1 && break
		done
		if [ -d /tmp/luci-runner/uploads ]; then
			for udir in /tmp/luci-runner/uploads/*; do
				[ -d "$$udir" ] || continue
				if [ -d "$$udir/.upload.lock" ] || [ ! -f "$$udir/meta.json" ]; then
					unknown_state=1; break
				fi
				ustatus=$$(read_meta_field "$$udir/meta.json" "status" 2>/dev/null || true)
				if [ "$$ustatus" = "uploading" ] || [ -z "$$ustatus" ]; then
					unknown_state=1; break
				fi
			done
		fi
		if [ -d /tmp/luci-runner/work ]; then
			for wdir in /tmp/luci-runner/work/*; do
				[ -d "$$wdir" ] || continue
				[ -d "$$wdir/.worker.lock" ] && unknown_state=1 && break
			done
		fi

		# 6. Strict 3-state /proc scan across tasks, uploads, and work (with timeout & canonical boundary matching)
		prerm_match_target() {
			_pm_p="$$1"
			_pm_p="$${_pm_p% (deleted)}"
			while [ "$${_pm_p%/}" != "$$_pm_p" ] && [ "$$_pm_p" != "/" ]; do
				_pm_p="$${_pm_p%/}"
			done
			[ -n "$$_pm_p" ] || return 1
			for _pm_base in $$_pr_targets; do
				[ "$$_pm_p" = "$$_pm_base" ] && return 0
				case "$$_pm_p" in
					"$${_pm_base}/"*) return 0 ;;
				esac
			done
			return 1
		}

		_pr_targets=""
		for _pr_sub in /tmp/luci-runner/work /tmp/luci-runner/tasks /tmp/luci-runner/uploads; do
			if [ -e "$$_pr_sub" ]; then
				_pr_can=$$(readlink -f "$$_pr_sub" 2>/dev/null || true)
				if [ -z "$$_pr_can" ]; then
					unknown_state=1
				else
					_pr_targets="$$_pr_targets $$_pr_can"
				fi
			fi
			_pr_targets="$$_pr_targets $$_pr_sub"
		done

		if [ ! -d /proc ] || [ ! -r /proc/self/stat ] || [ ! -r /proc/self/fd ]; then
			unknown_state=1
		else
			_pr_cnt=0
			_pr_start=$$(date +%s 2>/dev/null || echo 0)
			_pr_timeout="$${RUNNER_PROC_SCAN_TIMEOUT:-10}"
			for _pdir in /proc/[0-9]*; do
				[ -d "$$_pdir" ] || continue
				_pr_cnt=$$((_pr_cnt + 1))
				if [ $$((_pr_cnt & 63)) -eq 0 ] && [ "$$_pr_start" -gt 0 ] 2>/dev/null; then
					_pr_now=$$(date +%s 2>/dev/null || echo 0)
					if [ $$((_pr_now - _pr_start)) -ge "$$_pr_timeout" ]; then
						unknown_state=1
						break
					fi
				fi

				_is_kthread=0
				if [ ! -s "$$_pdir/cmdline" ] && [ -r "$$_pdir/fd" ]; then
					_is_kthread=1
				fi
				if [ -L "$$_pdir/cwd" ]; then
					_cwd=$$(readlink "$$_pdir/cwd" 2>/dev/null || true)
					if [ -n "$$_cwd" ]; then
						prerm_match_target "$$_cwd" && { still_alive=1; break; }
					elif [ "$$_is_kthread" -eq 0 ] && [ -d "$$_pdir" ]; then
						unknown_state=1
					fi
				elif [ "$$_is_kthread" -eq 0 ] && [ -d "$$_pdir" ]; then
					unknown_state=1
				fi
				if [ -d "$$_pdir/fd" ]; then
					if [ ! -r "$$_pdir/fd" ] || [ ! -x "$$_pdir/fd" ]; then
						[ -d "$$_pdir" ] && unknown_state=1
						continue
					fi
					for _fd in "$$_pdir"/fd/*; do
						[ -L "$$_fd" ] || continue
						_fdt=$$(readlink "$$_fd" 2>/dev/null || true)
						if [ -n "$$_fdt" ]; then
							prerm_match_target "$$_fdt" && { still_alive=1; break; }
						elif [ -L "$$_fd" ]; then
							unknown_state=1
						fi
					done
				elif [ "$$_is_kthread" -eq 0 ] && [ -d "$$_pdir" ]; then
					unknown_state=1
				fi
				[ "$$still_alive" -eq 1 ] && break
			done
		fi

		fi
		if [ "$$_pr_barrier_ok" -eq 1 ] && [ "$$still_alive" -eq 0 ] && [ "$$unknown_state" -eq 0 ] && [ ! -L /tmp/luci-runner ]; then
			rm -rf /tmp/luci-runner 2>/dev/null || true
		else
			[ "$$_pr_barrier_ok" -eq 1 ] && [ ! -L /tmp/luci-runner/.uninstalling ] && rm -f /tmp/luci-runner/.uninstalling 2>/dev/null || true
			echo "luci-app-runner: warning: preserving /tmp/luci-runner (still_alive=$$still_alive, unknown_state=$$unknown_state)" >&2
		fi
	fi
	rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache 2>/dev/null || true
	/etc/init.d/rpcd reload 2>/dev/null || true
}
exit 0
endef

# call BuildPackage - OpenWrt buildroot signature
