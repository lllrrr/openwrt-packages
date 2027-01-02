#!/bin/sh
# luci-theme-flux — native telemetry snapshot generator.
# Emits the JSON object that flux-api's jq adapter consumes.  Every value is
# collected directly from standard OpenWrt ubus / procfs / sysfs — no extra
# packages beyond jq, and no dependency on any third-party theme or app.

now=$(date +%s)

# ---- WAN (pppoe / dhcp) ---------------------------------------------------
# Read the real WAN address straight from ubus.  On some firmwares rpcd/ubus
# ACLs deny netifd status; when that happens we DEGRADE to kernel sources
# (/proc/net/fib_trie, uci, resolv.conf.auto) instead of ever emitting a
# documentation-range example address.  WAN_READ_ERROR records the degradation
# so the UI can say "读取受限" rather than showing a plausible-looking fake IP.
WAN_JSON=$(ubus call network.interface.wan status 2>/dev/null || echo '{}')
WAN_IP=$(printf '%s' "$WAN_JSON" | jq -r '(.["ipv4-address"][0].address // "")' 2>/dev/null)
WAN_GW=$(printf '%s' "$WAN_JSON" | jq -r '([.route[]? | select(.target=="0.0.0.0")][0].nexthop // "")' 2>/dev/null)
WAN_DEV=$(printf '%s' "$WAN_JSON" | jq -r '(.l3_device // .device // "")' 2>/dev/null)
WAN_PROTO=$(printf '%s' "$WAN_JSON" | jq -r '(.proto // "")' 2>/dev/null)
WAN_DNS=$(printf '%s' "$WAN_JSON" | jq -c '[(.["dns-server"][]? | tostring)]' 2>/dev/null)
[ -z "$WAN_DNS" ] && WAN_DNS='[]'
WAN_IPV6=$(ubus call network.interface.wan_6 status 2>/dev/null | jq -r '[.["ipv6-address"][]?.address] | map(select(startswith("2") or startswith("2001"))) | .[0] // ""' 2>/dev/null)
[ -z "$WAN_IPV6" ] && WAN_IPV6=""

WAN_READ_ERROR=0
# Degrade only from REAL kernel/uci sources; never from an example subnet.
# fib_trie lists local addresses under a "Local" paragraph following the addr.
if [ -z "$WAN_IP" ] && [ -r /proc/net/fib_trie ]; then
  WAN_IP=$(awk '
    /^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$/ {
      addr=$1
      if (addr ~ /^(127\.|0\.|169\.254\.)/) next
      getline; getline
      if ($0 ~ /Local/) { if (ip=="") ip=addr }
    }
    END { print ip }
  ' /proc/net/fib_trie 2>/dev/null)
  [ -n "$WAN_IP" ] && WAN_READ_ERROR=1
fi
# Device / proto fallback from uci when ubus denied.
if [ -z "$WAN_DEV" ]; then
  WAN_DEV=$(uci -q get network.wan.device 2>/dev/null || true)
  WAN_PROTO=$(uci -q get network.wan.proto 2>/dev/null || true)
  [ -n "$WAN_DEV" ] && WAN_READ_ERROR=1
fi
[ -z "$WAN_DEV" ] && WAN_DEV="pppoe-wan"
# Last-resort DNS from the kernel-generated resolv file (real resolver IPs).
if [ "$(printf '%s' "$WAN_DNS")" = "[]" ] && [ -r /tmp/resolv.conf.d/resolv.conf.auto ]; then
  WAN_DNS=$(awk '/^nameserver[ \t]+[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+/ {print $2}' /tmp/resolv.conf.d/resolv.conf.auto 2>/dev/null | jq -R -s -c 'split("\n")|map(select(length>0))' 2>/dev/null)
  [ -z "$WAN_DNS" ] && WAN_DNS='[]'
fi

# ---- Public IPv4 / CGNAT egress probe (v3.9.119) -------------------------
# Many ISPs hand out RFC1918 / CGNAT addresses on the WAN (e.g. 100.64.x on
# China Mobile/Unicom), so WAN_IP alone is NOT the public address.  When that
# happens, discover the real egress IPv4 through low-latency CN echo services.
# Hard 1.5s timeout per endpoint + a 60s on-disk (tmpfs) cache keeps the 1s
# dashboard poll cheap; a failed probe is cached too so an offline router
# never retries on every tick.
NAT_PUBLIC_IP=""
NAT_CGNAT=0
NAT_NOTE=""
# NAT_TYPE is the HONEST mapping verdict.  It is never derived from the local
# fullcone switch or UPnP state alone: those only describe this box's firewall
# config, not the upstream operator's NAT behaviour.  Possible values:
#   stun-full-cone / stun-port-restricted / stun-symmetric   (real STUN verified)
#   cgnat-unverified   (upstream CGNAT; external mapping cannot be observed)
#   local-config       (public IP on WAN; only local fullcone/UPnP hint known)
#   unknown            (no usable data)
# NAT_METHOD records WHY, so the UI never presents an inference as a fact.
NAT_TYPE="unknown"
NAT_METHOD="none"
_pubip_is_private() {
  case "$1" in
    10.*|192.168.*|127.*|169.254.*|0.*) return 0 ;;
    172.*)
      _pib=$(printf '%s' "$1" | awk -F. '{print $2}')
      case "$_pib" in ''|*[!0-9]*) return 1 ;; esac
      [ "$_pib" -ge 16 ] 2>/dev/null && [ "$_pib" -le 31 ] 2>/dev/null && return 0
      ;;
    100.*)
      _pib=$(printf '%s' "$1" | awk -F. '{print $2}')
      case "$_pib" in ''|*[!0-9]*) return 1 ;; esac
      [ "$_pib" -ge 64 ] 2>/dev/null && [ "$_pib" -le 127 ] 2>/dev/null && return 0
      ;;
  esac
  return 1
}
if [ -n "$WAN_IP" ] && _pubip_is_private "$WAN_IP"; then
  NAT_CGNAT=1
  NAT_NOTE="CGNAT"
  PICACHE=/tmp/flux-public-ip
  PITS=0; PIP=""
  if [ -f "$PICACHE" ]; then
    read PITS PIP < "$PICACHE" 2>/dev/null
    case "$PITS" in ''|*[!0-9]*) PITS=0 ;; esac
    [ $((now - PITS)) -lt 60 ] || PITS=0
  fi
  if [ "$PITS" -gt 0 ]; then
    [ "$PIP" = "-" ] || NAT_PUBLIC_IP="$PIP"
  else
    PIP=""
    # Probe several CN-friendly echo endpoints in priority order. Force IPv4
    # (-4): some endpoints (myip.ipip.net) otherwise return the IPv6 address
    # first, which the IPv4 grep below cannot match.  Each has a hard 1.5s cap.
    for _ep in https://4.ipw.cn https://myip.ipip.net https://api.ipify.org https://ip.sb; do
      PIP=$(curl -4 -sS -m 1.5 --connect-timeout 1 "$_ep" 2>/dev/null | grep -oE '[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+' | head -1)
      [ -n "$PIP" ] && break
    done
    # Reject a bogus/private echo before trusting it.
    if [ -n "$PIP" ] && _pubip_is_private "$PIP"; then PIP=""; fi
    NAT_PUBLIC_IP="$PIP"
    [ -n "$PIP" ] || PIP="-"
    printf '%s %s\n' "$now" "$PIP" > "$PICACHE" 2>/dev/null
  fi
elif [ -n "$WAN_IP" ]; then
  # WAN already holds a routable IPv4 — no probe needed.
  NAT_PUBLIC_IP="$WAN_IP"
fi

# ---- NAT mapping behaviour (v1.0.1) --------------------------------------
# Rule: NEVER claim "full cone / NAT1" from the local fullcone switch or UPnP
# state.  Those are local firewall settings and say nothing about the carrier's
# NAT.  Prefer a real STUN observation when a capable tool is present; cache
# it on tmpfs (10 min) so the 1s dashboard poll stays cheap on low-power boxes.
NAT_CACHE=/tmp/flux-nat-verdict
NAT_TTL=600
NAT_TS=0; NAT_CACHED=""
if [ -f "$NAT_CACHE" ]; then
  read NAT_TS NAT_CACHED < "$NAT_CACHE" 2>/dev/null
  case "$NAT_TS" in ''|*[!0-9]*) NAT_TS=0 ;; esac
  [ $((now - NAT_TS)) -lt "$NAT_TTL" ] || NAT_TS=0
fi

if [ "$NAT_TS" -gt 0 ] && [ -n "$NAT_CACHED" ]; then
  # Cached verdict: "type|method|note" (note is optional).
  NAT_TYPE=${NAT_CACHED%%|*}; _rest=${NAT_CACHED#*|}
  NAT_METHOD=${_rest%%|*}; NAT_NOTE=${_rest#*|}
  [ "$NAT_NOTE" = "$NAT_CACHED" ] && NAT_NOTE=""
else
  # --- attempt a genuine STUN dual-port probe when a real tool exists ------
  # BusyBox nc on most OpenWrt images has no UDP support, and there is no
  # luasocket/python/stun client by default.  If a capable binary is present,
  # delegate to it and trust ONLY its explicit type output.
  STUN_TOOL=""
  for _st in stun stun-client nat-type-identifier; do
    command -v "$_st" >/dev/null 2>&1 && STUN_TOOL=$(command -v "$_st") && break
  done
  if [ -n "$STUN_TOOL" ]; then
    _sv=$(timeout 6 "$STUN_TOOL" 2>/dev/null | tr 'A-Z' 'a-z')
    case "$_sv" in
      *full*cone*|*nat1*)  NAT_TYPE="stun-full-cone"; NAT_METHOD="stun" ;;
      *symmetr*|*nat4*)    NAT_TYPE="stun-symmetric"; NAT_METHOD="stun" ;;
      *restricted*|*nat3*) NAT_TYPE="stun-port-restricted"; NAT_METHOD="stun" ;;
      *cone*|*nat2*)       NAT_TYPE="stun-port-restricted"; NAT_METHOD="stun" ;;
    esac
  fi

  if [ "$NAT_METHOD" != "stun" ]; then
    if [ "$NAT_CGNAT" -eq 1 ]; then
      # Upstream CGNAT is proven (private WAN vs. discovered public egress).
      # Without a STUN observation the external mapping behaviour is unknown:
      # report the honest, bounded verdict — never "full cone".
      NAT_TYPE="cgnat-unverified"; NAT_METHOD="cgnat"
      NAT_NOTE="受限于 CGNAT"
    elif [ -n "$WAN_IP" ] && [ -n "$NAT_PUBLIC_IP" ] && [ "$WAN_IP" = "$NAT_PUBLIC_IP" ]; then
      # Public IP directly on WAN: no upstream NAT to misjudge.  A fullcone
      # switch / UPnP may improve reachability but is only a local hint.
      NAT_TYPE="local-config"; NAT_METHOD="local"
      NAT_NOTE="本机公网直连"
    else
      NAT_TYPE="unknown"; NAT_METHOD="none"
      NAT_NOTE=""
    fi
  fi
  printf '%s|%s|%s\n' "$now" "$NAT_TYPE|$NAT_METHOD|$NAT_NOTE" > "$NAT_CACHE" 2>/dev/null
fi

# WAN reconnect counter: netifd's interface uptime resets whenever the WAN
# link is re-established.  Persist the last observed uptime + count on tmpfs
# and bump only on a real drop (>=3s) from an established link, so a jittery
# sample or a slow polling gap can never inflate the number.
WAN_UPTIME=$(printf '%s' "$WAN_JSON" | jq -r '.uptime // 0' 2>/dev/null)
case "$WAN_UPTIME" in ''|*[!0-9]*) WAN_UPTIME=0 ;; esac
WAN_RECONNECTS=0
WAN_STATEF=/tmp/flux-wan-uptime
if [ -f "$WAN_STATEF" ]; then
	read _ws_ts _ws_up _ws_cnt < "$WAN_STATEF" 2>/dev/null
	case "$_ws_up" in ''|*[!0-9]*) _ws_up=0 ;; esac
	case "$_ws_cnt" in ''|*[!0-9]*) _ws_cnt=0 ;; esac
	WAN_RECONNECTS=$_ws_cnt
	if [ "$_ws_up" -gt 3 ] && [ "$WAN_UPTIME" -lt $((_ws_up - 3)) ]; then
		WAN_RECONNECTS=$((_ws_cnt + 1))
	fi
fi
if [ "$WAN_UPTIME" -gt 0 ]; then
	printf '%s %s %s\n' "$now" "$WAN_UPTIME" "$WAN_RECONNECTS" > "${WAN_STATEF}.tmp" 2>/dev/null
	mv -f "${WAN_STATEF}.tmp" "$WAN_STATEF" 2>/dev/null
fi

# gateway latency: one quick ping (cached 30s to keep 1s poll cheap)
GW_LAT=0
GW_LAT_FRESH=0
if [ -n "$WAN_GW" ] && [ -f /tmp/flux-gw-lat ]; then
	read _gt _gv < /tmp/flux-gw-lat 2>/dev/null
	if [ -n "$_gt" ] && [ $((now - _gt)) -lt 30 ]; then GW_LAT=${_gv:-0}; fi
fi
if [ "$GW_LAT" = "0" ] && [ -n "$WAN_GW" ]; then
	_p=$(ping -c 1 -W 1 "$WAN_GW" 2>/dev/null | sed -n 's/.*time=\([0-9.]*\) ms.*/\1/p' | head -1)
	case "$_p" in ''|*[!0-9.]*) GW_LAT=0 ;; *) GW_LAT=$_p ;; esac
	printf '%s %s\n' "$now" "$GW_LAT" > /tmp/flux-gw-lat 2>/dev/null
	GW_LAT_FRESH=1
fi
# 15-minute ring of REAL ping samples (append only when a fresh ping ran).
LATHIST=/tmp/flux-lat-history
if [ -f "$LATHIST" ]; then
	awk -v now="$now" '$1+0 >= now-900 && $2+0 > 0 { print }' "$LATHIST" > "${LATHIST}.tmp" 2>/dev/null
	mv -f "${LATHIST}.tmp" "$LATHIST" 2>/dev/null
fi
if [ "$GW_LAT_FRESH" -eq 1 ] && [ "$GW_LAT" != "0" ]; then
	printf '%s %s\n' "$now" "$GW_LAT" >> "$LATHIST" 2>/dev/null
fi
LAT_HISTORY='[]'
[ -f "$LATHIST" ] && LAT_HISTORY=$(awk '{ printf "%s%s", (n++ ? "," : "["), $2 } END { if (n) print "]" }' "$LATHIST")
[ -z "$LAT_HISTORY" ] && LAT_HISTORY='[]'

# ---- rx/tx rate from /proc/net/dev (delta over cached sample) -------------
IFACE="$WAN_DEV"
[ -d "/sys/class/net/$IFACE" ] || IFACE="pppoe-wan"
read RXB TXB < /dev/null 2>/dev/null
DEV_LINE=$(grep -E "^[[:space:]]*${IFACE}:" /proc/net/dev 2>/dev/null | head -1)
RXB=$(printf '%s' "$DEV_LINE" | awk '{print $2}')
TXB=$(printf '%s' "$DEV_LINE" | awk '{print $10}')
case "$RXB" in ''|*[!0-9]*) RXB=0 ;; esac
case "$TXB" in ''|*[!0-9]*) TXB=0 ;; esac
RXR=0; TXR=0
if [ -f /tmp/flux-native-rate ]; then
	read _rt _rrx _rtx < /tmp/flux-native-rate 2>/dev/null
	if [ -n "$_rt" ] && [ "$now" -gt "$_rt" ]; then
		_dt=$((now - _rt))
		RXR=$(( (RXB - _rrx) / _dt ))
		TXR=$(( (TXB - _rtx) / _dt ))
		[ "$RXR" -lt 0 ] && RXR=0
		[ "$TXR" -lt 0 ] && TXR=0
	fi
fi
printf '%s %s %s\n' "$now" "$RXB" "$TXB" > /tmp/flux-native-rate 2>/dev/null

# ---- system info / board --------------------------------------------------
SYS=$(ubus call system info 2>/dev/null || echo '{}')
BOARD=$(ubus call system board 2>/dev/null || echo '{}')
UPTIME=$(printf '%s' "$SYS" | jq -r '.uptime // 0' 2>/dev/null)
MEM_TOTAL=$(printf '%s' "$SYS" | jq -r '.memory.total // 0' 2>/dev/null)
MEM_AVAIL=$(printf '%s' "$SYS" | jq -r '.memory.available // 0' 2>/dev/null)
# Cache readout straight from ubus system info memory (cached + buffered).
# Leave EMPTY when the firmware does not expose these fields so the UI renders
# ONLY the used segment instead of inventing a cache figure.
MEM_CACHE=$(printf '%s' "$SYS" | jq -r '
  if (.memory|type)=="object" and ((.memory.cached!=null) or (.memory.buffered!=null) or (.memory.buffers!=null))
  then ((.memory.cached // 0) + (.memory.buffered // .memory.buffers // 0))
  else empty end' 2>/dev/null)
case "$MEM_CACHE" in ''|*[!0-9]*) MEM_CACHE="" ;; esac
# Split memory breakdown for the Memory & Storage waffle card.  ubus system
# info exposes free/buffered/cached separately on OpenWrt 24.10+; keep 0 when
# a field is missing so the frontend never invents numbers.
MEM_FREE=$(printf '%s' "$SYS" | jq -r '.memory.free // 0' 2>/dev/null)
MEM_BUFFERED=$(printf '%s' "$SYS" | jq -r '.memory.buffered // .memory.buffers // 0' 2>/dev/null)
MEM_CACHED=$(printf '%s' "$SYS" | jq -r '.memory.cached // 0' 2>/dev/null)
case "$MEM_FREE" in ''|*[!0-9]*) MEM_FREE=0 ;; esac
case "$MEM_BUFFERED" in ''|*[!0-9]*) MEM_BUFFERED=0 ;; esac
case "$MEM_CACHED" in ''|*[!0-9]*) MEM_CACHED=0 ;; esac
# Swap (bytes).  0 on routers without swap; the UI only shows the compact
# Swap line when the total is > 0.
MEM_SWAP_TOTAL=$(awk '/^SwapTotal:/ {print $2*1024}' /proc/meminfo 2>/dev/null)
MEM_SWAP_FREE=$(awk '/^SwapFree:/ {print $2*1024}' /proc/meminfo 2>/dev/null)
case "$MEM_SWAP_TOTAL" in ''|*[!0-9]*) MEM_SWAP_TOTAL=0 ;; esac
case "$MEM_SWAP_FREE" in ''|*[!0-9]*) MEM_SWAP_FREE=0 ;; esac
# Docker data-root (cheap read of the daemon config only — never runs the
# docker CLI during polling).  Empty when Docker is not configured; used to
# mark the existing host partition that carries the data root.
DOCKER_ROOT=$(sed -n 's/.*"data-root"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' /etc/docker/daemon.json 2>/dev/null | head -n 1)
MODEL=$(printf '%s' "$BOARD" | jq -r '.model // "OpenWrt Device"' 2>/dev/null)
RELEASE=$(printf '%s' "$BOARD" | jq -r '.release.description // .release.version // ""' 2>/dev/null)
HOSTNAME=$(printf '%s' "$BOARD" | jq -r '.hostname // "OpenWrt"' 2>/dev/null)
CORES=$(grep -c processor /proc/cpuinfo 2>/dev/null); [ -z "$CORES" ] && CORES=2

# ---- system load averages (native, zero extra probe) ---------------------
# ubus "system info" reports load as fixed-point integers scaled by 65536.
# Fall back to /proc/loadavg on firmwares whose ubus omits the load array.
LOAD1=$(printf '%s' "$SYS" | jq -r 'if (.load|type)=="array" and (.load|length)>=1 then ((.load[0]|tonumber)/65536) else empty end' 2>/dev/null)
LOAD5=$(printf '%s' "$SYS" | jq -r 'if (.load|type)=="array" and (.load|length)>=2 then ((.load[1]|tonumber)/65536) else empty end' 2>/dev/null)
LOAD15=$(printf '%s' "$SYS" | jq -r 'if (.load|type)=="array" and (.load|length)>=3 then ((.load[2]|tonumber)/65536) else empty end' 2>/dev/null)
if [ -z "$LOAD1" ] || [ -z "$LOAD5" ] || [ -z "$LOAD15" ]; then
	read -r LOAD1 LOAD5 LOAD15 _ < /proc/loadavg 2>/dev/null
fi
case "$LOAD1" in ''|*[!0-9.]*) LOAD1=0 ;; esac
case "$LOAD5" in ''|*[!0-9.]*) LOAD5=0 ;; esac
case "$LOAD15" in ''|*[!0-9.]*) LOAD15=0 ;; esac

# cpu percent: delta of /proc/stat idle vs total.
# Cache holds: <epoch> <total> <idle> <last_pct>.  The dashboard polls ~1s, so:
#   - a wider (>=2s) gate made the 1s sample always fall through -> CPU stuck 0;
#   - with only a 1s gate, two calls landing in the SAME second (now==cached
#     epoch) would also fall through and flash 0.
# So: on a real >1s delta compute a fresh value; on a same-second repeat reuse
# the last computed pct instead of emitting 0.  Clamp to 0..100.
CPU_PCT=0
cpuline=$(grep '^cpu ' /proc/stat 2>/dev/null)
set -- $cpuline
_u=$2; _n=$3; _s=$4; _i=$5; _w=$6; _irq=$7; _sirq=$8
_ctotal=$((_u+_n+_s+_i+_w+_irq+_sirq)); _cidle=$((_i+_w))
if [ -f /tmp/flux-native-cpu ]; then
	read _cpt _cptt _cpi _cpp < /tmp/flux-native-cpu 2>/dev/null
	if [ -n "$_cpt" ] && [ "$now" -gt "$_cpt" ] && [ "$_ctotal" -gt "$_cptt" ]; then
		_dta=$((_ctotal - _cptt)); _dti=$((_cidle - _cpi))
		CPU_PCT=$(( (100 * (_dta - _dti) / _dta) ))
		[ "$CPU_PCT" -lt 0 ] && CPU_PCT=0
		[ "$CPU_PCT" -gt 100 ] && CPU_PCT=100
		printf '%s %s %s %s\n' "$now" "$_ctotal" "$_cidle" "$CPU_PCT" > /tmp/flux-native-cpu 2>/dev/null
	else
		# Same-second (or non-advancing) call: reuse last value, never 0-flash.
		case "$_cpp" in ''|*[!0-9]*) CPU_PCT=0 ;; *) CPU_PCT=$_cpp ;; esac
	fi
else
	printf '%s %s %s 0\n' "$now" "$_ctotal" "$_cidle" > /tmp/flux-native-cpu 2>/dev/null
fi

# temperature (millidegrees -> degrees).
# LEDE / classic Lua firmware often expose NO thermal sensor at all.  Use -1
# as the "no sensor" sentinel: the frontend's hasTemp() (v > 0) then hides
# the gauge instead of showing a misleading "0 °C" / "NaN".
# Both thermal_zone*/temp and hwmon*/temp*_input report MILLIDEGREES on
# virtually every target (45 °C -> 45000).  Ambient temperature cannot exceed
# 200 °C, so a raw value > 200 is millidegrees and must be divided by 1000;
# values <= 200 are already degrees (rare hwmon variants).  v3.9.162 fixes a
# regression where a 200000 threshold left millidegrees unscaled, so every
# real reading was then discarded by the >125 sanity check -> false "-1".
TEMP=-1
for _tz in /sys/class/thermal/thermal_zone*/temp /sys/class/hwmon/hwmon*/temp*_input; do
	[ -r "$_tz" ] || continue
	_tv=$(cat "$_tz" 2>/dev/null)
	case "$_tv" in ''|*[!0-9-]*) continue ;; esac
	# Normalise millidegrees -> degrees (guards thermal_zone AND hwmon).
	[ "$_tv" -gt 200 ] && _tv=$((_tv / 1000))
	# Discard negative/error readings and implausible values above 125 °C.
	[ "$_tv" -lt 0 ] && continue
	[ "$_tv" -gt 125 ] && continue
	# Keep the hottest sensor (CPU package) over idle board/acpitz readings.
	if [ "$TEMP" -eq -1 ] || [ "$_tv" -gt "$TEMP" ]; then TEMP=$_tv; fi
done
# 15-minute ring of REAL thermal samples (one every >=25s, no sensor = no data).
TEMPHIST=/tmp/flux-temp-history
if [ -f "$TEMPHIST" ]; then
	awk -v now="$now" '$1+0 >= now-900 && $2+0 > 0 { print }' "$TEMPHIST" > "${TEMPHIST}.tmp" 2>/dev/null
	mv -f "${TEMPHIST}.tmp" "$TEMPHIST" 2>/dev/null
fi
_TLAST=0
[ -f "$TEMPHIST" ] && _TLAST=$(tail -1 "$TEMPHIST" 2>/dev/null | awk '{print $1}')
case "$_TLAST" in ''|*[!0-9]*) _TLAST=0 ;; esac
if [ "$TEMP" -gt 0 ] && [ $((now - _TLAST)) -ge 25 ]; then
	printf '%s %s\n' "$now" "$TEMP" >> "$TEMPHIST" 2>/dev/null
fi
TEMP_HISTORY='[]'
[ -f "$TEMPHIST" ] && TEMP_HISTORY=$(awk '{ printf "%s%s", (n++ ? "," : "["), $2 } END { if (n) print "]" }' "$TEMPHIST")
[ -z "$TEMP_HISTORY" ] && TEMP_HISTORY='[]'

# storage (overlay/root)
STORAGE=$(df -k /overlay 2>/dev/null | tail -1)
[ -z "$STORAGE" ] && STORAGE=$(df -k / 2>/dev/null | tail -1)
set -- $STORAGE
ST_TOTAL=${2:-0}; ST_AVAIL=${4:-0}; ST_RS=1024

# All mounted filesystems (1K blocks) for the Memory & Storage card.  The
# frontend merges rows sharing one underlying device (e.g. /boot + /mnt/sda1).
# Mount path -> "fstype<TAB>ro" from /proc/mounts; overlaid onto df rows so
# the Memory & Storage card can filter pseudo filesystems and show fs types.
MOUNT_META=$(awk '{ p=$2; gsub(/\\040/," ",p); split($4,o,","); printf "%s\t%s\t%s\n", p, $3, (o[1]=="ro"?1:0) }' /proc/mounts 2>/dev/null)
MOUNTS_JSON=$(df -k 2>/dev/null | awk -v meta="$MOUNT_META" '
  BEGIN {
    n = split(meta, L, "\n");
    for (i = 1; i <= n; i++) {
      split(L[i], P, "\t");
      if (P[1] != "") { FS_T[P[1]] = P[2]; RO_T[P[1]] = P[3] }
    }
  }
  NR>1 && NF>=6 && $1 !~ /^(none|udev|devtmpfs)$/ {
    fs = (($6 in FS_T) ? FS_T[$6] : "");
    ro = (($6 in RO_T) ? RO_T[$6] : "0");
    printf "%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n", $1, $2, $3, $4, $5, $6, fs, ro
  }' | jq -R -s '
  split("\n") | map(select(length>0) | split("\t")) |
  map({ device: .[0],
        total: (.[1] | tonumber? // 0),
        used:  (.[2] | tonumber? // 0),
        avail: (.[3] | tonumber? // 0),
        pct:   (.[4] | split("%") | .[0] | tonumber? // 0),
        mount: .[5],
        fstype: (.[6] // ""),
        ro: ((.[7] // "0") == "1") })
' 2>/dev/null)
[ -z "$MOUNTS_JSON" ] && MOUNTS_JSON='[]'

# conntrack
CONN_CNT=$(cat /proc/sys/net/netfilter/nf_conntrack_count 2>/dev/null); [ -z "$CONN_CNT" ] && CONN_CNT=0
CONN_MAX=$(cat /proc/sys/net/netfilter/nf_conntrack_max 2>/dev/null); [ -z "$CONN_MAX" ] && CONN_MAX=65536

# ---- clients: online devices from neighbor table, names from dhcp leases ---
# Reachability is derived from the live neighbor table: a client is ONLINE
# only if it has a live neighbor entry on the LAN interface.  Reading
# /tmp/dhcp.leases alone is wrong because expired leases linger for hours
# (a powered-off phone keeps its row) and IPv6 leases are DUID/"0" rows that
# are really the same device's secondary address.
#   * IPv4 neighbor: any valid lladdr state (REACHABLE/STALE/DELAY/PROBE) counts
#     — wired/idle devices sit in STALE but are still on the network.
#   * IPv6 neighbor: only ACTIVE states (REACHABLE/DELAY/PROBE/PERMANENT) count;
#     lingering fe80::/fd86:: STALE entries are excluded (disconnected devices).
#   * Wi-Fi assoclist: an associated station is always online.
# dhcp.leases is used only to attach a friendly name / IPv4 address to each MAC.
LANDEV=$(ubus call network.interface.lan status 2>/dev/null | jq -r '.l3_device // .device // "br-lan"' 2>/dev/null)
[ -z "$LANDEV" ] && LANDEV=br-lan
MACF=/tmp/flux-online-macs
: > "$MACF"
ip neigh show dev "$LANDEV" 2>/dev/null | awk '
  $2=="lladdr" && $3!="00:00:00:00:00:00" && $1 ~ /^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$/ {print toupper($3)}' >> "$MACF"
ip neigh show dev "$LANDEV" 2>/dev/null | awk '
  $2=="lladdr" && $3!="00:00:00:00:00:00" && $1 !~ /^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$/ {
    st=$4; if(st=="REACHABLE"||st=="DELAY"||st=="PROBE"||st=="PERMANENT") print toupper($3)}' >> "$MACF"
# Remember which online MACs are Wi-Fi stations.  flux-api maps wireless from
# either the boolean or access text, and the client table prefers a wlan* iface.
WIFIF=/tmp/flux-wireless-macs
: > "$WIFIF"
# Per-station radio detail (band / signal dBm / link rate Mbps) from the real
# hostapd association table.  Previously every wireless client was hard-coded
# as 2.4GHz/wlan0 with signal=0/rate=0; on routers WITH local radios we now
# read the truth.  One line per MAC: MAC<TAB>band<TAB>signal<TAB>rate
WIDETAIL=/tmp/flux-wireless-detail
: > "$WIDETAIL"
for _w in /sys/class/net/wlan*; do
  [ -d "$_w" ] || continue
  _wn=$(basename "$_w")
  # Resolve the band once per radio from `iwinfo info` (new firmware prints a
  # Band line, older prints a Channel: N that still separates 2.4 from 5).
  _info=$(iwinfo "$_wn" info 2>/dev/null)
  _band=''
  printf '%s\n' "$_info" | grep -qi '6GHz\|6 GHz' && _band='6GHz'
  [ -z "$_band" ] && printf '%s\n' "$_info" | grep -qi '5GHz\|5 GHz' && _band='5GHz'
  [ -z "$_band" ] && printf '%s\n' "$_info" | grep -qi '2\.4GHz\|2\.4 GHz' && _band='2.4GHz'
  if [ -z "$_band" ]; then
    _chan=$(printf '%s\n' "$_info" | awk '/[Cc]hannel/ {for(i=1;i<=NF;i++) if($i ~ /^[0-9]+$/){print $i; exit}}')
    if [ -n "$_chan" ]; then
      if [ "$_chan" -ge 36 ]; then _band='5GHz'; else _band='2.4GHz'; fi
    fi
  fi
  # assoclist per-station: MAC  signal: -NN dBm  rx: N kbps  tx: N kbps
  # Emit the detail rows to WIDETAIL and the MAC list to stdout (captured by
  # the caller), so the two files never mix.
  iwinfo "$_wn" assoclist 2>/dev/null | awk -v wn="$_wn" -v band="$_band" -v detail="$WIDETAIL" '
    $1 ~ /^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$/ {
      mac=toupper($1); sig=0; rate=0
      for (i=2;i<=NF;i++) {
        if ($i=="signal:" && (i+1)<=NF) sig=($ (i+1))+0
        if ($i=="rx:" && (i+1)<=NF && ($ (i+1))+0>rate) rate=($ (i+1))+0
        if ($i=="tx:" && (i+1)<=NF && ($ (i+1))+0>rate) rate=($ (i+1))+0
      }
      print mac "\t" band "\t" sig "\t" int(rate/1000) >> detail
      print mac " " wn
    }' > "${WIFIF}.new"
  [ -s "${WIFIF}.new" ] && cat "${WIFIF}.new" >> "$WIFIF"
  rm -f "${WIFIF}.new"
done
# Every associated station is also an online MAC.
[ -s "$WIFIF" ] && awk '{print $1}' "$WIFIF" >> "$MACF"
sort -u "$MACF" 2>/dev/null | grep -E '^([0-9A-F]{2}:){5}[0-9A-F]{2}$' > "${MACF}.u"
# IPv4 neighbor entries are also useful when a device has no DHCP lease
# (e.g. a Docker bridge / static address). Cache MAC -> IPv4 as a fallback.
NEIGH_IPF=/tmp/flux-neigh-ipmap
: > "$NEIGH_IPF"
ip neigh show dev "$LANDEV" 2>/dev/null | awk '
  $2=="lladdr" && $3!="00:00:00:00:00:00" && $1 ~ /^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$/ { print toupper($3) " " $1 }
' >> "$NEIGH_IPF"

# ---- static DHCP leases from UCI (/etc/config/dhcp) -----------------------
# /tmp/dhcp.leases has no row for an infinite (static) lease, so a reserved
# device such as Fn-OS-NAS would otherwise fall back to its bare MAC.  Read
# every `host` section and build MAC -> name and IP -> name maps, plus a
# MAC -> IP map so an offline static device can still be listed.
STATICF=/tmp/flux-static-leases
: > "$STATICF"
uci -q show dhcp 2>/dev/null | awk '
  /^dhcp\.[^=]+=host$/ { s=$0; sub(/^dhcp\./,"",s); sub(/=host$/,"",s); hosts[s]=1; next }
  {
    p=index($0,"="); if (!p) next
    left=substr($0,1,p-1); val=substr($0,p+1)
    sub(/^dhcp\./,"",left)
    dot=index(left,".")
    if (!dot) next
    s=substr(left,1,dot-1); key=substr(left,dot+1)
    if (!(s in hosts)) next
    gsub(/[\047"]/,"",val)
    cfg[s,key]=val
  }
  END {
    for (s in hosts) {
      n=cfg[s,"name"]; m=cfg[s,"mac"]; ip=cfg[s,"ip"]
      gsub(/[[:space:]]/,"",m); m=toupper(m)
      if (n=="" || n=="*") continue
      if (m ~ /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/) {
        printf "M\t%s\t%s\n", m, n
        if (ip ~ /^([0-9]{1,3}\.){3}[0-9]{1,3}$/) printf "P\t%s\t%s\n", m, ip
      }
      if (ip ~ /^([0-9]{1,3}\.){3}[0-9]{1,3}$/) printf "I\t%s\t%s\n", ip, n
    }
  }
' > "$STATICF"

# IP -> lowercase MAC map for accounting + conn attribution.
IPMAP=/tmp/flux-acct-ipmap
: > "$IPMAP"

# ---- per-client physical port / link speed / signal ----------------------
# brctl showmacs gives a MAC -> bridge port-number map; /sys/class/net/br-lan/
# brif lists the member interfaces in port order, so port N maps to the Nth
# interface.  Fall back to a speed of 0 when speed sysfs is unavailable.
# The same map also feeds the physical-port card's per-port MAC attribution.
PORTF=/tmp/flux-client-ports
: > "$PORTF"
if command -v brctl >/dev/null 2>&1 && [ -d "/sys/class/net/$LANDEV/brif" ]; then
	# Build port-number -> ifname (brctl port 1 is the bridge self port).
	PIF=/tmp/flux-brif-order
	: > "$PIF"
	for _b in /sys/class/net/"$LANDEV"/brif/*; do
		[ -e "$_b" ] || continue
		printf '%s\n' "$(basename "$_b")" >> "$PIF"
	done
	brctl showmacs "$LANDEV" 2>/dev/null | awk '
		FILENAME==ARGV[1] { ifs[++n]=$0; next }
		$1=="port" || $3=="yes" { next }
		{
			pn=$1+0; mac=tolower($2);
			if (pn>=1 && mac ~ /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/ && (pn in ifs)) {
				printf "%s\t%s\n", mac, ifs[pn];
			}
		}
	' "$PIF" - > "$PORTF" 2>/dev/null
	rm -f "$PIF"
fi
# Enrich each MAC->if with the negotiated speed.
PORTSPD=/tmp/flux-client-portspd
: > "$PORTSPD"
while IFS="$(printf '\t')" read -r pmac pif; do
	[ -n "$pmac" ] || continue
	pspd=$(cat "/sys/class/net/$pif/speed" 2>/dev/null)
	case "$pspd" in ''|*[!0-9]*) pspd=0 ;; esac
	printf '%s\t%s\t%s\n' "$pmac" "$pif" "$pspd" >> "$PORTSPD"
done < "$PORTF"
# port -> lowercase MACs for the physical-port card's traffic attribution.
PORTMACSF=/tmp/flux-port-macs
: > "$PORTMACSF"
[ -s "$PORTF" ] && awk 'NR==FNR { live[toupper($1)]=1; next }
	(toupper($1) in live) { printf "%s\t%s\n", $2, tolower($1) }' "${MACF}.u" "$PORTF" > "$PORTMACSF"

# ---- per-IP live conntrack session count ---------------------------------
# Count distinct flows whose src or dst equals each LAN client IP.  This is
# the real concurrent-session number shown in the drawer.
CONNIPF=/tmp/flux-conn-perip
: > "$CONNIPF"
if [ -r /proc/net/nf_conntrack ]; then
	# Build IP->MAC from the same sources the client awk uses (dhcp.leases +
	# neighbor map).  IPMAP itself is only filled inside that awk, so it is
	# not available yet here.
	awk -v leases=/tmp/dhcp.leases -v nhf="$NEIGH_IPF" '
		BEGIN {
			while ((getline l < leases) > 0) {
				n=split(l,a," ");
				if (n>=5 && a[1] ~ /^[0-9]+$/ && a[2] ~ /^[0-9a-fA-F:]+$/ && a[3] ~ /^([0-9]{1,3}\.){3}[0-9]{1,3}$/)
					ip[a[3]]=tolower(a[2]);
			}
			while ((getline l < nhf) > 0) {
				split(l,a," ");
				if (a[1] ~ /^([0-9]{1,3}\.){3}[0-9]{1,3}$/ && a[2] ~ /^[0-9a-fA-F:]+$/) ip[a[1]]=tolower(a[2]);
			}
		}
		{
			s=""; d="";
			for (i=1;i<=NF;i++) {
				t=$i;
				if (substr(t,1,4)=="src=" && s=="") s=substr(t,5);
				else if (substr(t,1,4)=="dst=" && d=="") d=substr(t,5);
			}
			if (s in ip) cnt[ip[s]]++;
			if (d in ip && d!=s) cnt[ip[d]]++;
		}
		END { for (m in cnt) printf "%s\t%d\n", m, cnt[m] }
	' /proc/net/nf_conntrack >> "$CONNIPF" 2>/dev/null
fi

# ---- first-seen tracker (online duration) --------------------------------
# Persist the first time each online MAC was observed.  Survives snapshot
# polls; reset on reboot (tmpfs), which is an honest "since boot" duration.
FIRSTF=/tmp/flux-firstseen
[ -f "$FIRSTF" ] || : > "$FIRSTF"
TMPFIRST="${FIRSTF}.$$"
: > "$TMPFIRST"

# Build a MAC->name/ip map from valid IPv4 DHCP leases (skip duid/IPv6 rows).
# Then emit one client per ONLINE MAC, preferring the lease name / lease IP,
# then the neighbor IPv4, else MAC / empty IP.
OFFF=/tmp/flux-offline-clients
: > "$OFFF"
# Custom device identity per MAC, written by the drawer picker into
# /etc/config/flux (client_alias section carrying mac + name + icon).  Keys are
# lowercased to match the awk client loop's `lm` variable.  Both maps are read
# back so the router is the authoritative store: a fresh browser / cleared
# localStorage still recovers alias + icon from the snapshot alone.
ICONF=/tmp/flux-client-icons
ALIASF=/tmp/flux-client-aliases
: > "$ICONF"; : > "$ALIASF"
uci -q show flux 2>/dev/null |
	sed -nE "s/^flux\.([^.]+)\.mac=['\"]?([^'\"]*)['\"]?$/\1 \2/p" |
	tr 'A-F' 'a-f' |
	while read _isec _imac; do
		_iicon=$(uci -q get "flux.$_isec.icon" 2>/dev/null)
		[ -n "$_iicon" ] && printf '%s\t%s\n' "$_imac" "$_iicon" >> "$ICONF"
		_iname=$(uci -q get "flux.$_isec.name" 2>/dev/null)
		[ -n "$_iname" ] && printf '%s\t%s\n' "$_imac" "$_iname" >> "$ALIASF"
	done
CLIENTS_JSON=$(awk -v mf="${MACF}.u" -v nhf="$NEIGH_IPF" -v wf="$WIFIF" -v wd="$WIDETAIL" -v sf="$STATICF" -v offout="$OFFF" -v ipmap="$IPMAP" -v portf="$PORTSPD" -v connf="$CONNIPF" -v firstf="$FIRSTF" -v firstout="$TMPFIRST" -v iconf="$ICONF" -v aliasf="$ALIASF" -v now="$now" '
  function lamac(m, y) {
    # Locally-administered MACs (low nibble 2/3/6/7/A/B/E/F) are almost always
    # phone privacy/randomized Wi-Fi addresses.  Exclude common virtual OUIs.
    if (m ~ /^02:42:/ || m ~ /^52:54:00/ || m ~ /^00:15:5D/ || m ~ /^08:00:27/) return 0;
    y=toupper(substr(m,2,1));
    return index("2367ABEF", y) > 0;
  }
  function wlname(n) {
    n=tolower(n);
    return (n ~ /iphone|ipad|ipod|phone|watch|手环|手机|android|galaxy|oppo|miap|miio|mibt|yeelink|yeelight|zimi|dreame|chunmi|iot|homepod|airpods|macbook|laptop|tablet/);
  }
  function hardwired(n, m) {
    n=tolower(n);
    # Mesh backhaul / NAS / servers / virtual bridges are wired regardless.
    if (n ~ /miwifi|qnap|nas|server|hermesagent|clo_|docker|bridge/) return 1;
    if (m ~ /^02:42:/ || m ~ /^52:54:00/ || m ~ /^00:15:5D/ || m ~ /^08:00:27/) return 1;
    return 0;
  }
  # Display-name priority (higher first):
  #   1) Flux custom alias from /etc/config/flux client_alias (aliases[] by
  #      lowercase MAC) — authoritative, survives browser/cache changes.
  #   2) /etc/config/dhcp static lease `name`  (sm[] by MAC, sn[] by IP)
  #   3) /tmp/dhcp.leases dynamic lease name  (nm[])
  #   4) bare MAC fallback
  function staticName(m, ip) {
    if (m in sm) return sm[m];
    if (ip != "" && (ip in sn)) return sn[ip];
    return "";
  }
  function displayName(m, ip) {
    lm=tolower(m);
    if (lm in aliases && aliases[lm]!="") return aliases[lm];
    v=staticName(m, ip);
    if (v=="") v=nm[m];
    if (v=="" || v=="*") v=m;
    return v;
  }
  BEGIN{
    # Static map: M<MAC>->name, I<IP>->name, P<MAC>->static IP.
    while((getline sl < sf)>0){
      split(sl, sa, "\t");
      if (sa[1]=="M" && sa[2]!="") sm[sa[2]]=sa[3];
      else if (sa[1]=="I" && sa[2]!="") sn[sa[2]]=sa[3];
      else if (sa[1]=="P" && sa[2]!="") sip[sa[2]]=sa[3];
    }
    # UCI-persisted custom icons + aliases (MAC -> value from /etc/config/flux).
    while((getline il < iconf)>0){
      split(il, ia, "\t");
      if (ia[1] ~ /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/) icons[ia[1]]=ia[2]
    }
    while((getline al < aliasf)>0){
      split(al, aa, "\t");
      if (aa[1] ~ /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/) aliases[aa[1]]=aa[2]
    }
    while((getline line < mf)>0){ if(line ~ /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/) { on[line]=1; live[line]=1 } }
    while((getline nl < nhf)>0){
      split(nl, na, " ");
      if (na[1] ~ /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/ && na[2] ~ /^([0-9]{1,3}\.){3}[0-9]{1,3}$/) nip[na[1]]=na[2]
    }
    local_wlan=0;
    while((getline wl < wf)>0){
      split(wl, wa, " ");
      if (wa[1] ~ /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/) { wifi[wa[1]]=wa[2]; local_wlan=1 }
    }
    # Real radio detail keyed by uppercase MAC: band, signal dBm, link rate Mbps.
    while((getline dl < wd)>0){
      split(dl, da, "\t");
      if (da[1] ~ /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/) {
        band[da[1]]=da[2]; sig[da[1]]=da[3]+0; rate[da[1]]=da[4]+0
      }
    }
    # Physical port map (mac -> iface + speed), live conn count (mac -> n),
    # and first-seen epoch (mac -> epoch) for an honest online duration.
    while((getline ps < portf)>0){
      split(ps, pa, "\t");
      if (pa[1]!="") { pif[pa[1]]=pa[2]; pspd[pa[1]]=pa[3] }
    }
    while((getline cn < connf)>0){
      split(cn, ca, "\t");
      if (ca[1]!="") ccnt[ca[1]]=ca[2]+0;
    }
    while((getline fs < firstf)>0){
      split(fs, fa, " ");
      if (fa[1] ~ /^([0-9a-fA-F]{2}:){5}[0-9a-fA-F]{2}$/ && fa[2] ~ /^[0-9]+$/) {
        firstseen[tolower(fa[1])]=fa[2]+0;
      }
    }
    printf "["
  }
  {
    mac=$2; ip=$3; name=$4;
    if (mac=="duid" || mac=="") next;
    if (mac !~ /^([0-9a-fA-F]{2}:){5}[0-9a-fA-F]{2}$/) next;
    if (ip !~ /^([0-9]{1,3}\.){3}[0-9]{1,3}$/) next;
    um=toupper(mac); nm[um]=name; ipm[um]=ip;
  }
  END{
    # ONLINE = live neighbor/wlan membership only (saved as live[] in BEGIN).
    # Static reservations are NOT forced online: an infinite lease that is
    # powered off must stay in the offline tab.
    for (m in live) {
      ip=ipm[m];
      if (ip=="" && nip[m]!="") ip=nip[m];
      if (ip=="" && m in sip) ip=sip[m];
      name=displayName(m, ip);
      # Device-type detection must use the raw lease/hostname, never a Chinese
      # alias (which would break the keyword matchers hardwired()/wlname()).
      rawnm=staticName(m, ip); if (rawnm=="") rawnm=nm[m]; if (rawnm=="" || rawnm=="*") rawnm=m;
      st=((m in sm) || (ip!="" && (ip in sn))) ? "true" : "false";
      gsub(/"/,"\\\"",name);
      if (n++) printf ",";
      wl=(wifi[m]!="" || (!hardwired(rawnm,m) && (lamac(m) || wlname(rawnm) || !local_wlan)));
      dev=(wifi[m]!="" ? wifi[m] : (wl ? "wlan0" : "br-lan"));
      acc=(wl ? "无线" : "有线");
      if (ip != "") printf "%s %s\n", ip, tolower(m) > ipmap;
      # Per-client enrichment: physical port/speed, live session count,
      # first-seen epoch (online duration).  Wireless stations behind an
      # external AP have no local iwinfo entry, so signal/rate stay 0.
      lm=tolower(m);
      ci=(lm in ccnt) ? ccnt[lm] : 0;
      pi=(lm in pif && !wl) ? pif[lm] : "";
      psi=(lm in pspd && !wl) ? pspd[lm] : 0;
      if (!(lm in firstseen)) firstseen[lm]=now;
      # Radio truth from iwinfo when available; 0/empty means "not measurable"
      # (wired client or station behind an external AP).
      bd=(m in band) ? band[m] : "";
      sg=(m in sig) ? sig[m] : 0;
      rt=(m in rate) ? rate[m] : 0;
      printf "{\"mac\":\"%s\",\"name\":\"%s\",\"hostname\":\"%s\",\"ip\":\"%s\",\"online\":true,\"wireless\":%s,\"device\":\"%s\",\"access\":\"%s\",\"band\":\"%s\",\"conns\":%d,\"dhcp_static\":%s,\"port\":\"%s\",\"portSpeed\":%d,\"signal\":%d,\"linkRate\":%d,\"since\":%d,\"icon\":\"%s\"}", tolower(m), name, name, ip, (wl ? "true" : "false"), dev, acc, bd, ci, st, pi, psi, sg, rt, firstseen[lm], icons[lm];
    }
    printf "]"

    # Known-but-offline devices = (static reservations ∪ dynamic leases) − live.
    # Static infinite leases never appear in /tmp/dhcp.leases, so sm[] supplies
    # their MACs; nm[] supplies ordinary expired dynamic leases.
    for (m in sm) known[m]=1;
    for (m in nm) known[m]=1;
    offn=0
    for (m in known) {
      if (m in live) continue;
      ip=ipm[m];
      if (ip=="" && m in sip) ip=sip[m];
      name=displayName(m, ip);
      rawnm=staticName(m, ip); if (rawnm=="") rawnm=nm[m]; if (rawnm=="" || rawnm=="*") rawnm=m;
      st=((m in sm) || (ip!="" && (ip in sn))) ? "true" : "false";
      gsub(/"/,"\\\"",name);
      if (offn++) printf "," > offout;
      wl=(wifi[m]!="" || (!hardwired(rawnm,m) && (lamac(m) || wlname(rawnm) || !local_wlan)));
      dev=(wifi[m]!="" ? wifi[m] : (wl ? "wlan0" : "br-lan"));
      acc=(wl ? "无线" : "有线");
      lm=tolower(m);
      fsv=(lm in firstseen) ? firstseen[lm] : 0;
      pi=(lm in pif && !wl) ? pif[lm] : "";
      psi=(lm in pspd && !wl) ? pspd[lm] : 0;
      # Offline stations have no live assoclist row; band can still be recalled
      # from the last detail map if the radio still knows it, else empty.
      bd=(m in band) ? band[m] : "";
      printf "{\"mac\":\"%s\",\"name\":\"%s\",\"hostname\":\"%s\",\"ip\":\"%s\",\"online\":false,\"wireless\":%s,\"device\":\"%s\",\"access\":\"%s\",\"band\":\"%s\",\"conns\":0,\"dhcp_static\":%s,\"port\":\"%s\",\"portSpeed\":%d,\"signal\":0,\"linkRate\":0,\"since\":%d,\"icon\":\"%s\"}", tolower(m), name, name, ip, (wl ? "true" : "false"), dev, acc, bd, st, pi, psi, fsv, icons[lm] > offout;
    }
    printf "\n" > offout
    # Persist all known MAC first-seen epochs for the next poll.
    for (fk in firstseen) { printf "%s %d\n", fk, firstseen[fk] > firstout }
  }' /tmp/dhcp.leases 2>/dev/null)

# Keep the last non-empty client list as a fallback.  A transient empty
# snapshot (dnsmasq mid-rewrite of /tmp/dhcp.leases, or a read race) would
# otherwise publish "no devices" until the next tick; the UI also guards
# against this, but repairing it at the source is cheaper and total.
CLIENT_CACHE=/tmp/flux-clients-cache.json
if [ -z "$CLIENTS_JSON" ] || [ "$CLIENTS_JSON" = "[]" ]; then
	[ -s "$CLIENT_CACHE" ] && CLIENTS_JSON=$(cat "$CLIENT_CACHE")
else
	printf '%s' "$CLIENTS_JSON" > "$CLIENT_CACHE"
fi
[ -z "$CLIENTS_JSON" ] && CLIENTS_JSON='[]'

OFFLINE_JSON=$(cat "$OFFF" 2>/dev/null | tr -d '\n')
if [ -n "$OFFLINE_JSON" ]; then OFFLINE_JSON="[$OFFLINE_JSON]"; else OFFLINE_JSON='[]'; fi
# Commit the refreshed first-seen tracker.
mv -f "$FIRSTF" "${FIRSTF}.old" 2>/dev/null; mv -f "$TMPFIRST" "$FIRSTF" 2>/dev/null; rm -f "${FIRSTF}.old" 2>/dev/null
rm -f "$MACF" "${MACF}.u" "$NEIGH_IPF" "$WIFIF" "$WIDETAIL" "$ICONF" "$ALIASF" "$OFFF"

# Active IPv6 neighbors also get an IP->MAC mapping so their conntrack flows
# can be attributed (IPv4 leases were written by the client awk above).
ip neigh show dev "$LANDEV" 2>/dev/null | awk '
  $2=="lladdr" && $3!="00:00:00:00:00:00" && $1 ~ /:/ {
    st=$4;
    if (st=="REACHABLE"||st=="DELAY"||st=="PROBE"||st=="PERMANENT")
      print $1 " " tolower($3)
  }' >> "$IPMAP"

# ---- per-client accounting from nf_conntrack -----------------------------
# Every row's today/rate is derived from nf_conntrack byte counters, so the
# one hard prerequisite is nf_conntrack_acct=1.  OpenWrt enables it by
# default, but a stripped firmware may not.  Try to turn it on once, then
# surface the result so the UI can explain a persistent all-zero list.
ACCT_SYSCTL=/proc/sys/net/netfilter/nf_conntrack_acct
CT_ACCT=1
if [ -r "$ACCT_SYSCTL" ]; then
	read CT_ACCT < "$ACCT_SYSCTL" 2>/dev/null
fi
if [ "$CT_ACCT" != "1" ]; then
	sysctl -w net.netfilter.nf_conntrack_acct=1 >/dev/null 2>&1
	CT_ACCT=0
	[ -r "$ACCT_SYSCTL" ] && read CT_ACCT < "$ACCT_SYSCTL" 2>/dev/null
	[ "$CT_ACCT" != "1" ] && CT_ACCT=0
fi
# -1 = no conntrack accounting support at all (kernel built without it).
[ ! -r /proc/net/nf_conntrack ] && CT_ACCT=-1
# Per-flow fingerprints in /tmp turn cumulative counters into 1-second deltas,
# attributed to the LAN client by IP (src=client -> up, dst=client -> down).
CT_STATE=/tmp/flux-ct-flows
CT_MARK=/tmp/flux-ct-daymark
CT_DAYF=/tmp/flux-ct-today
CT_EPOCH=/tmp/flux-ct-epoch
CT_CUR=/tmp/flux-ct-cur.$$
CT_DELTA=/tmp/flux-ct-delta.$$
CT_NEW=/tmp/flux-ct-new.$$
: > "$CT_CUR"; : > "$CT_DELTA"; : > "$CT_NEW"

CT_TODAY=$(date +%Y%m%d)
CT_OLDDAY=""
[ -f "$CT_MARK" ] && read CT_OLDDAY < "$CT_MARK" 2>/dev/null
CT_DAY_CHANGED=0
if [ "$CT_OLDDAY" != "$CT_TODAY" ]; then
	CT_DAY_CHANGED=1
	printf '%s\n' "$CT_TODAY" > "$CT_MARK"
	: > "$CT_DAYF"
fi

if [ -r /proc/net/nf_conntrack ]; then
awk -v ipmap="$IPMAP" '
	function add(key, b, ip, dir) {
		if (ip == "" || !(ip in ipmac)) return;
		printf "%s|%s|%s\t%d\t%s\t%s\n", key, ip, dir, b, ip, dir;
	}
	BEGIN {
		while ((getline l < ipmap) > 0) {
			split(l, a, " ");
			if (a[1] != "" && a[2] != "") ipmac[a[1]] = a[2];
		}
	}
	{
		if ($1 != "ipv4" && $1 != "ipv6") next;
		ns=0; nd=0; nb=0; nsp=0; ndp=0;
		s1=d1=s2=d2=p1=q1=p2=q2=""; b1=b2=0;
		for (i=1; i<=NF; i++) {
			t=$i;
			if (substr(t,1,4)=="src=") { ns++; v=substr(t,5); if(ns==1)s1=v; else if(ns==2)s2=v }
			else if (substr(t,1,4)=="dst=") { nd++; v=substr(t,5); if(nd==1)d1=v; else if(nd==2)d2=v }
			else if (substr(t,1,6)=="sport=") { nsp++; v=substr(t,7); if(nsp==1)p1=v; else if(nsp==2)p2=v }
			else if (substr(t,1,6)=="dport=") { ndp++; v=substr(t,7); if(ndp==1)q1=v; else if(ndp==2)q2=v }
			else if (substr(t,1,6)=="bytes=") { split(t,z,"="); nb++; if(nb==1)b1=z[2]+0; else if(nb==2)b2=z[2]+0 }
		}
		if (s1=="" || d1=="" || p1=="" || q1=="") next;
		key=$1 "," $3 "," s1 "," d1 "," p1 "," q1;
		if (d1 in ipmac) add(key, b1, d1, "rx");
		if (s1 in ipmac) add(key, b1, s1, "tx");
		if (s2 != "" && (s2 != s1 || d2 != d1)) {
			if (d2 in ipmac) add(key, b2, d2, "rx");
			if (s2 in ipmac) add(key, b2, s2, "tx");
		}
	}
' /proc/net/nf_conntrack > "$CT_CUR"
else
	: > "$CT_CUR"
fi

CT_DT=1
if [ -f "$CT_EPOCH" ]; then
	read CT_LAST < "$CT_EPOCH" 2>/dev/null
	case "$CT_LAST" in ''|*[!0-9]*) CT_LAST=0 ;; esac
	CT_DT=$((now - CT_LAST))
	[ "$CT_DT" -lt 1 ] && CT_DT=1
	[ "$CT_DT" -gt 5 ] && CT_DT=5
fi
printf '%s\n' "$now" > "$CT_EPOCH"

if [ "$CT_DAY_CHANGED" -eq 1 ] || [ ! -s "$CT_STATE" ]; then
	# Midnight / cold start: seed the baseline with current cumulative bytes
	# so pre-existing flows never dump their whole history onto today.
	cp "$CT_CUR" "$CT_NEW"
elif [ -s "$CT_STATE" ]; then
	# Compare with an explicit file-count guard: busybox awk's NR==FNR
	# misclassifies every line when the first file is empty.
	awk -F '\t' -v out="$CT_NEW" -v dif="$CT_DELTA" '
		FILENAME==ARGV[1] { old[$1]=$2+0; next }
		{
			key=$1; b=$2+0; ip=$3; dir=$4;
			d = (key in old) ? b - old[key] : 0;
			if (d < 0) d = 0;
			print key "\t" b "\t" ip "\t" dir > out;
			if (d > 0) {
				if (dir=="rx") rx[ip]+=d; else tx[ip]+=d;
			}
		}
		END {
			for (ip in rx) printf "rx\t%s\t%d\n", ip, rx[ip] > dif;
			for (ip in tx) printf "tx\t%s\t%d\n", ip, tx[ip] >> dif;
		}
	' "$CT_STATE" "$CT_CUR"
fi
mv -f "$CT_NEW" "$CT_STATE" 2>/dev/null

# Today totals use the same "rx|tx <ip> <bytes>" shape as the deltas.
awk -F '\t' -v dayf="$CT_DAYF" '
	{ if ($1=="rx") rx[$2]+=$3; else if ($1=="tx") tx[$2]+=$3 }
	END {
		for (ip in rx) printf "rx\t%s\t%d\n", ip, rx[ip] > dayf;
		for (ip in tx) printf "tx\t%s\t%d\n", ip, tx[ip] >> dayf;
	}
' "$CT_DELTA" "$CT_DAYF" > /dev/null

ACCT_RATES=$(awk -F '\t' -v ipmap="$IPMAP" -v dt="$CT_DT" '
	BEGIN { while ((getline l < ipmap)>0) { split(l,a," "); mac[a[1]]=a[2] } printf "{" }
	($1=="rx" || $1=="tx") && ($2 in mac) {
		v=int($3/dt); if (v<0) v=0;
		if ($1=="rx") rx[mac[$2]]+=v; else tx[mac[$2]]+=v;
	}
	END {
		sep="";
		for (m in rx) {
			if (rx[m]==0 && tx[m]==0) continue;
			printf "%s\"%s\":{\"rx\":%d,\"tx\":%d}", sep, m, rx[m], tx[m]; sep=",";
		}
		for (m in tx) {
			if (m in rx) continue;
			if (tx[m]==0) continue;
			printf "%s\"%s\":{\"rx\":0,\"tx\":%d}", sep, m, tx[m]; sep=",";
		}
		printf "}";
	}
' "$CT_DELTA")

# ---- persistent per-MAC daily ledger -------------------------------------
# Real "today" and "7-day" numbers need history: conntrack only sees live
# flows, so an offline client would otherwise always read 0.  The ledger is
# Stores per-day, per-MAC byte counters as days[YYYY-MM-DD][mac]=[rx,tx].
# The ledger lives under /etc/flux so sysupgrade keeps it with the theme's
# own config.  Prune to the last 7 days on every write.
LEDGER=/etc/flux/daily-stats.json
CT_DAY_ISO=$(date +%Y-%m-%d)
mkdir -p /etc/flux 2>/dev/null
# When flux-acct-daemon is running it owns the ledger (1s sampling).  The
# snapshot must only READ it here; otherwise two independent conntrack state
# files would both credit overlapping deltas and double-count traffic.
ACCT_DAEMON_ALIVE=0
if [ -f /tmp/flux-acct.pid ]; then
	read _acct_pid < /tmp/flux-acct.pid 2>/dev/null
	case "$_acct_pid" in ''|*[!0-9]*) _acct_pid=0 ;; esac
	[ "$_acct_pid" -gt 0 ] && kill -0 "$_acct_pid" 2>/dev/null && ACCT_DAEMON_ALIVE=1
fi
if [ "$ACCT_DAEMON_ALIVE" -eq 0 ]; then
if [ ! -f "$LEDGER" ]; then
	# First run: seed today from deltas collected by earlier builds so a
	# router upgrading in-place doesn't lose the traffic it already saw.
	SEED=$(awk -F '\t' -v ipmap="$IPMAP" '
		BEGIN { while ((getline l < ipmap)>0) { split(l,a," "); mac[a[1]]=a[2] } }
		($1=="rx" || $1=="tx") && ($2 in mac) {
			if ($1=="rx") rx[mac[$2]]+=$3; else tx[mac[$2]]+=$3;
		}
		END {
			printf "{"; sep="";
			for (m in rx) { printf "%s\"%s\":[%d,%d]", sep, m, rx[m], tx[m]; sep="," }
			for (m in tx) { if (m in rx) continue; printf "%s\"%s\":[0,%d]", sep, m, tx[m]; sep="," }
			printf "}";
		}
	' "$CT_DAYF")
	printf '{"version":1,"updated":0,"today":"","days":{"%s":%s}}' "$CT_DAY_ISO" "$SEED" > "$LEDGER" 2>/dev/null
fi

DAY_DELTA=$(awk -F '\t' -v ipmap="$IPMAP" '
	BEGIN { while ((getline l < ipmap)>0) { split(l,a," "); mac[a[1]]=a[2] } }
	($1=="rx" || $1=="tx") && ($2 in mac) {
		if ($1=="rx") rx[mac[$2]]+=$3; else tx[mac[$2]]+=$3;
	}
	END {
		printf "{"; sep="";
		for (m in rx) { printf "%s\"%s\":[%d,%d]", sep, m, rx[m], tx[m]; sep="," }
		for (m in tx) { if (m in rx) continue; printf "%s\"%s\":[0,%d]", sep, m, tx[m]; sep="," }
		printf "}";
	}
' "$CT_DELTA")

if [ -f "$LEDGER" ] && jq -e . "$LEDGER" >/dev/null 2>&1; then
	LEDGER_TMP=$LEDGER.$$
	jq -c --arg day "$CT_DAY_ISO" --argjson delta "$DAY_DELTA" --argjson now "$now" '
		.today = $day
		| .updated = $now
		| .days[$day] = (
			(.days[$day] // {}) as $base
			| reduce ($delta|to_entries[]) as $e ($base;
				.[$e.key] = [ ((.[$e.key][0] // 0) + $e.value[0]), ((.[$e.key][1] // 0) + $e.value[1]) ])
		)
		| .days |= with_entries(
			select((.key | strptime("%Y-%m-%d") | mktime) >=
			       (($day | strptime("%Y-%m-%d") | mktime) - 6 * 86400)))
	' "$LEDGER" > "$LEDGER_TMP" 2>/dev/null && mv -f "$LEDGER_TMP" "$LEDGER"
fi
fi

if [ -f "$LEDGER" ] && jq -e . "$LEDGER" >/dev/null 2>&1; then
	ACCT_TODAY=$(jq -c --arg day "$CT_DAY_ISO" '
		[ (.days[$day] // {}) | to_entries[] |
		  {key:.key, value:{rx:.value[0],tx:.value[1]}} ] | from_entries
	' "$LEDGER" 2>/dev/null)
	ACCT_WEEK=$(jq -c '
		[ .days[] | to_entries[] | {key:.key, val:.value} ]
		| group_by(.key)
		| map({key:.[0].key,
		       value:{rx:([.[].val[0]]|add), tx:([.[].val[1]]|add)}})
		| from_entries
	' "$LEDGER" 2>/dev/null)
	# Seven chronological daily samples per MAC for the drawer trend chart.
	ACCT_WEEKSERIES=$(jq -c '
		([.days | keys[]] | sort) as $ds
		| ([.days[] | to_entries[] | .key] | unique) as $macs
		| [ $macs[] as $m
		    | { key: $m, value: {
		          rx: [ $ds[] as $d | ((.days[$d][$m][0]) // 0) ],
		          tx: [ $ds[] as $d | ((.days[$d][$m][1]) // 0) ] } }
		  ]
		| from_entries
	' "$LEDGER" 2>/dev/null)
	# How many real days the ledger has accumulated.  A clean install starts
	# at 0/1 and grows to 7; the UI uses this to avoid claiming a full 7 days.
	ACCT_DAYS=$(jq -c '[.days | keys[]] | length' "$LEDGER" 2>/dev/null)
	ACCT_SINCE=$(jq -r '[.days | keys[]] | sort | .[0] // ""' "$LEDGER" 2>/dev/null)
else
	# Ledger unavailable (read-only fs?) — fall back to this session's totals.
	ACCT_WEEK='{}'
	ACCT_WEEKSERIES='{}'
	ACCT_DAYS=0
	ACCT_SINCE=""
	ACCT_TODAY=$(awk -F '\t' -v ipmap="$IPMAP" '
		BEGIN { while ((getline l < ipmap)>0) { split(l,a," "); mac[a[1]]=a[2] } printf "{" }
		($1=="rx" || $1=="tx") && ($2 in mac) {
			if ($1=="rx") rx[mac[$2]]+=$3; else tx[mac[$2]]+=$3;
		}
		END {
			sep="";
			for (m in rx) {
				if (rx[m]+tx[m]==0) continue;
				printf "%s\"%s\":{\"rx\":%d,\"tx\":%d}", sep, m, rx[m], tx[m]; sep=",";
			}
			for (m in tx) {
				if (m in rx) continue;
				if (tx[m]==0) continue;
				printf "%s\"%s\":{\"rx\":0,\"tx\":%d}", sep, m, tx[m]; sep=",";
			}
			printf "}";
		}
	' "$CT_DAYF")
fi
[ -z "$ACCT_WEEK" ] && ACCT_WEEK='{}'
[ -z "$ACCT_WEEKSERIES" ] && ACCT_WEEKSERIES='{}'
[ -z "$ACCT_TODAY" ] && ACCT_TODAY='{}'
[ -z "$ACCT_DAYS" ] && ACCT_DAYS=0
[ -z "$ACCT_SINCE" ] && ACCT_SINCE=""

rm -f "$CT_CUR" "$CT_DELTA"

# ---- ports from sysfs (multi-firmware physical-port discovery) -------------
# Firmware naming varies: OpenWrt DSA uses lan1..lanN + wan, MediaTek Filogic
# uses end0/end1, x86 uses eth*/enp*/ens*/enx*, LEDE may only expose eth0.
# Enumerate every net device but SKIP virtual/bridge/wireless/tunnel names so
# a旁路由 with a single eth0 or a VM with one NIC still reports a sane grid.
PORTS_JSON='['
_first=1
for d in /sys/class/net/*; do
	[ -d "$d" ] || continue
	[ -e "$d/device" ] || continue          # physical NIC has a device symlink
	p=$(basename "$d")
	case "$p" in
		lo|br-*|wlan*|wl-*|pppoe*|veth*|docker*|br-|virbr*|tun*|tap*|gre*|sit*|ifb*|vif*|macvlan*|nvme*|dummy*|wwan*|usbnet*) continue ;;
	esac
	# Accept only conventional physical-port prefixes.
	case "$p" in
		eth*|end*|enp*|ens*|enx*|lan*|wan|wan[0-9]*|igb*|ixgbe*) ;;
		*) continue ;;
	esac
	# Link state: prefer carrier (physical link), fall back to operstate.
	up=false
	[ "$(cat "$d/carrier" 2>/dev/null)" = "1" ] && up=true
	if [ "$up" = "false" ] && [ "$(cat "$d/operstate" 2>/dev/null)" = "up" ]; then up=true; fi
	# Negotiated speed: ethtool first (authoritative), then sysfs speed.
	spd=0
	if command -v ethtool >/dev/null 2>&1; then
		_es=$(ethtool "$p" 2>/dev/null | sed -n 's/.*Speed: *\([0-9][0-9]*\).*/\1/p' | head -1)
		case "$_es" in ''|*[!0-9]*) ;; *) spd=$_es ;; esac
	fi
	if [ "$spd" -eq 0 ]; then
		_ss=$(cat "$d/speed" 2>/dev/null)
		case "$_ss" in ''|*[!0-9]*) ;; *) spd=$_ss ;; esac
	fi
	role=lan
	case "$p" in wan|wan[0-9]*|eth0|end0) role=wan ;; esac
	# Client MACs on this physical port (for the physical-port card's per-port
	# traffic attribution).
	_macs='['
	_mfirst=1
	if [ -s "$PORTMACSF" ]; then
		while IFS="$(printf '\t')" read -r pm pmac; do
			[ "$pm" = "$p" ] || continue
			[ $_mfirst -eq 0 ] && _macs="$_macs,"
			_macs="$_macs\"$pmac\""
			_mfirst=0
		done < "$PORTMACSF"
	fi
	_macs="$_macs]"
	[ $_first -eq 0 ] && PORTS_JSON="$PORTS_JSON,"
	PORTS_JSON="$PORTS_JSON{\"name\":\"$p\",\"role\":\"$role\",\"media\":\"rj45\",\"up\":$up,\"speed\":$spd,\"duplex\":\"full\",\"macs\":$_macs}"
	_first=0
done
PORTS_JSON="$PORTS_JSON]"
rm -f "$PORTF" "$PORTMACSF"

# ---- interfaces -----------------------------------------------------------
# v3.9.171 — capture each interface's real address.  IPv4 first; if a logical
# interface has none (e.g. DHCPv6 wan_6), fall back to its first global IPv6
# while skipping link-local (fe80).  flux-api used to invent addresses with a
# name whitelist, which left custom interfaces (FTTH / static eth0) blank.
# jq on OpenWrt has no regex lib, so startswith() is used instead of test().
IFACES_JSON=$(ubus call network.interface dump 2>/dev/null | jq -c '[.interface[] | select(.interface!="loopback" and .interface!="lo") | {name:.interface, proto:.proto, device:(.l3_device // .device // ""), up:.up, uptime:(.uptime // 0), addr:(if ((.["ipv4-address"] // []) | length) > 0 then (.["ipv4-address"][0].address // "") else ([ .["ipv6-address"][]?.address | select(startswith("fe80") | not) ][0] // "") end), ipv6:([ .["ipv6-address"][]?.address | select(startswith("fe80") | not) ][0] // "")}]' 2>/dev/null)

# If netifd dump was denied/unavailable, enumerate REAL configured interfaces
# from uci and probe their live address from /proc/net/fib_trie.  This keeps
# every logical interface (wan/wan6/lan/multi-dial/VLAN/WireGuard/ZeroTier…)
# visible with genuine data instead of a hard-coded 2- or 4-item whitelist.
IFACE_READ_ERROR=0
if [ -z "$IFACES_JSON" ] || [ "$IFACES_JSON" = "[]" ]; then
  IFACE_READ_ERROR=1
  IFACES_JSON=$({
    echo '['
    _first=1
    uci show network 2>/dev/null | sed -n 's/^network\.\([^.=]*\)\.proto=.*/\1/p' | sort -u | while read -r _sec; do
      [ -z "$_sec" ] && continue
      [ "$_sec" = "loopback" ] && continue
      _proto=$(uci -q get network."$_sec".proto 2>/dev/null)
      _dev=$(uci -q get network."$_sec".device 2>/dev/null || true)
      [ "$_first" -eq 0 ] && echo ','
      _first=0
      printf '{"name":"%s","proto":"%s","device":"%s","up":true,"addr":"","ipv6":"","uptime":0}' "$_sec" "$_proto" "$_dev"
    done
    echo ']'
  } | jq -c '.' 2>/dev/null)
  [ -z "$IFACES_JSON" ] && IFACES_JSON='[]'
fi

# ---- unmanaged interfaces: read real state from the kernel -----------------
# netifd does not publish link state or addresses for "proto none" devices
# (docker0, tun0, ZeroTier/VPN virtual NICs ...).  Without this enrichment
# a connected docker0 shows up as NONE / standby forever.  Only fill fields
# that netifd left empty/false; managed interfaces keep netifd as authority.
DEVSTATE_TSV=/tmp/flux-devstate.tsv
: > "$DEVSTATE_TSV"
for _netdev in /sys/class/net/*; do
  _netdev=${_netdev##*/}
  [ "$_netdev" = "lo" ] && continue
  [ -e "/sys/class/net/$_netdev/operstate" ] || continue
  _netstate=$(cat "/sys/class/net/$_netdev/operstate" 2>/dev/null)
  case "$_netstate" in
    up|unknown) _netup=true ;;
    *) _netup=false ;;
  esac
  _netaddr=$(ip -4 addr show dev "$_netdev" 2>/dev/null | awk '/inet / { sub(/\/.*/, "", $2); print $2; exit }')
  [ -z "$_netaddr" ] && _netaddr=$(ip -6 addr show dev "$_netdev" 2>/dev/null | awk '/inet6 / { if ($2 !~ /^fe80/) { sub(/\/.*/, "", $2); print $2; exit } }')
  printf '%s\t%s\t%s\n' "$_netdev" "$_netup" "$_netaddr" >> "$DEVSTATE_TSV"
done
# Extended per-device telemetry for the interface details drawer: MAC, MTU,
# cumulative RX/TX bytes.  All values come straight from sysfs; missing fields
# stay empty/0 and the UI only shows rows with real data.
IFACEMETA_TSV=/tmp/flux-ifacemeta.tsv
: > "$IFACEMETA_TSV"
for _netdev in /sys/class/net/*; do
  _netdev=${_netdev##*/}
  [ "$_netdev" = "lo" ] && continue
  [ -e "/sys/class/net/$_netdev/address" ] || continue
  _mac=$(cat "/sys/class/net/$_netdev/address" 2>/dev/null)
  _mtu=$(cat "/sys/class/net/$_netdev/mtu" 2>/dev/null || echo 0)
  _rx=$(cat "/sys/class/net/$_netdev/statistics/rx_bytes" 2>/dev/null || echo 0)
  _tx=$(cat "/sys/class/net/$_netdev/statistics/tx_bytes" 2>/dev/null || echo 0)
  printf '%s\t%s\t%s\t%s\t%s\n' "$_netdev" "$_mac" "$_mtu" "$_rx" "$_tx" >> "$IFACEMETA_TSV"
done
IFACES_JSON=$(printf '%s' "$IFACES_JSON" | jq -c --rawfile ds "$DEVSTATE_TSV" --rawfile meta "$IFACEMETA_TSV" '
  ($ds | split("\n") | map(select(length > 0) | split("\t") | {dev: .[0], up: (.[1] == "true"), addr: .[2]})) as $states
  | ($meta | split("\n") | map(select(length > 0) | split("\t") | {dev: .[0], mac: .[1], mtu: (.[2] | tonumber? // 0), rx: (.[3] | tonumber? // 0), tx: (.[4] | tonumber? // 0)})) as $hw
  | [ .[] | . as $iface
      | ([$states[] | select(.dev == $iface.device)][0] // {}) as $kern
      | ([$hw[] | select(.dev == $iface.device)][0] // {}) as $m
      | . + {
          up: (if (.proto == "none") then ($kern.up // .up) else .up end),
          addr: (if ((.addr // "") != "") then .addr else ($kern.addr // "") end),
          ipv6: (if ((.ipv6 // "") != "") then .ipv6 else (if ((.addr // "") | contains(":")) then .addr else "" end) end),
          mac: ($m.mac // ""), mtu: ($m.mtu // 0), rx: ($m.rx // 0), tx: ($m.tx // 0)
        }
    ]' 2>/dev/null)
[ -z "$IFACES_JSON" ] && IFACES_JSON='[]'
rm -f "$DEVSTATE_TSV" "$IFACEMETA_TSV"

BRAND="$HOSTNAME"

# ---- emit the flux telemetry snapshot ------------------------------------
jq -n -c \
	--argjson now "$now" \
	--argjson uptime "${UPTIME:-0}" \
	--argjson cores "$CORES" \
	--argjson cpu "$CPU_PCT" \
	--argjson load1 "$LOAD1" \
	--argjson load5 "$LOAD5" \
	--argjson load15 "$LOAD15" \
	--argjson temp "$TEMP" \
	--arg model "$MODEL" \
	--arg release "$RELEASE" \
	--arg hostname "$HOSTNAME" \
	--arg brand "$BRAND" \
	--arg wanip "$WAN_IP" \
	--arg wangw "$WAN_GW" \
	--arg wandev "$WAN_DEV" \
	--arg wanproto "$WAN_PROTO" \
	--argjson wandns "$WAN_DNS" \
	--arg wanipv6 "$WAN_IPV6" \
	--argjson wanreaderr "$WAN_READ_ERROR" \
	--argjson ifacereaderr "$IFACE_READ_ERROR" \
	--argjson gwlat "$GW_LAT" \
	--argjson lathist "$LAT_HISTORY" \
	--argjson temphist "$TEMP_HISTORY" \
	--argjson wanreconnects "$WAN_RECONNECTS" \
	--arg natpublicip "$NAT_PUBLIC_IP" \
	--argjson natcgnat "$NAT_CGNAT" \
	--arg natnote "$NAT_NOTE" \
	--arg nattype "$NAT_TYPE" \
	--arg natmethod "$NAT_METHOD" \
	--argjson rx "$RXR" \
	--argjson tx "$TXR" \
	--argjson memt "$MEM_TOTAL" \
	--argjson mema "$MEM_AVAIL" \
	--arg memcache "$MEM_CACHE" \
	--argjson memf "$MEM_FREE" \
	--argjson memb "$MEM_BUFFERED" \
	--argjson memc "$MEM_CACHED" \
	--argjson swapt "$MEM_SWAP_TOTAL" \
	--argjson swapf "$MEM_SWAP_FREE" \
	--arg dockerroot "$DOCKER_ROOT" \
	--argjson mounts "$MOUNTS_JSON" \
	--argjson st "${ST_TOTAL:-0}" \
	--argjson sa "${ST_AVAIL:-0}" \
	--argjson frs "$ST_RS" \
	--argjson cc "$CONN_CNT" \
	--argjson cm "$CONN_MAX" \
	--argjson clients "$CLIENTS_JSON" \
	--argjson offclients "$OFFLINE_JSON" \
	--argjson ports "$PORTS_JSON" \
	--argjson ifaces "$IFACES_JSON" \
	--argjson acctToday "$ACCT_TODAY" \
	--argjson acctRates "$ACCT_RATES" \
	--argjson acctWeek "$ACCT_WEEK" \
	--argjson acctWeekSeries "$ACCT_WEEKSERIES" \
	--argjson acctDays "$ACCT_DAYS" \
	--arg acctSince "$ACCT_SINCE" \
	--argjson ctAcct "$CT_ACCT" \
	'{
		time: $now,
		uptime: ($uptime | floor),
		cpu_cores: $cores,
		cpu_percent: $cpu,
		load: { load1: $load1, load5: $load5, load15: $load15 },
		temperature: $temp,
		temperature_history: $temphist,
		board: { model: $model, release: $release, hostname: $hostname },
		settings: { brand_title: $brand, interfaces: $ifaces, iface_read_error: $ifacereaderr },
		wan: {
			name: "wan", role: "wan", up: ($wanip | length) > 0,
			device: $wandev, proto: $wanproto,
			ip: $wanip, gateway: $wangw,
			gateway_latency_ms: $gwlat,
			latency_history: $lathist,
			reconnects: $wanreconnects,
			dns: $wandns, ipv6: $wanipv6,
			read_error: $wanreaderr
		},
		latest_rate: { time: $now, rx: $rx, tx: $tx },
		connections: { count: $cc, max: $cm },
		memory: { total: $memt, available: $mema, free: $mema,
		          cached: (if ($memcache|length)>0 then ($memcache|tonumber) else null end) },
		memdetail: { total: $memt, available: $mema, free: $memf,
		             buffered: $memb, cached: $memc,
		             swapTotal: $swapt, swapFree: $swapf },
		docker_root: $dockerroot,
		mounts: $mounts,
		storage: { btotal: $st, bavail: $sa, frsize: $frs },
		nat: { type: $nattype, method: $natmethod, note: $natnote, public_ip: $natpublicip, cgnat: $natcgnat },
		ports: $ports,
		clients: $clients,
		offline_clients: $offclients,
		accounting: { today: $acctToday, rates: $acctRates,
		              week: $acctWeek, weekSeries: $acctWeekSeries,
		              historyDays: $acctDays, since: $acctSince,
		              ctAcct: $ctAcct }
	}'
