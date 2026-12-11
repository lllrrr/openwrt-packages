#!/bin/sh

CFIP_GLOBAL_COLOS="HKG,MFM,TPE,KHH,NRT,KIX,FUK,OKA,ICN,SIN,KUL,JHB,KCH,BKK,CNX,URT,MNL,CEB,CRK,CGY,CGK,DPS,JOG,MLG,HAN,SGN,DAD,PNH,VTE,BWN,GUM,ULN,DEL,BOM,BLR,MAA,HYD,CCU,AMD,PNQ,COK,CNN,CJB,IXC,JAI,LKO,PAT,BBI,AGR,KNU,NAG,BDQ,UDR,AIP,LUH,JRG,TEZ,DAC,CGP,CMB,MLE,KTM,PBH,ISB,KHI,LHE,NQZ,FRU,DYU,PKX,SHA,CAN,SZX,FUO,FOC,HAK,SJW,TNA,TAO,KHN,KWE,HGH,CZX,KMG,CGO,TYN,CSX,DLC,CKG,XFN,JXG,XIY,TEN,HYN,ACX,LYA,AVA,LHW,WUH,CGD,SJC,LAX,SFO,SMF,SAN,SEA,PDX,LAS,PHX,DEN,SLC,ABQ,HNL,ANC,ORD,DFW,IAH,AUS,SAT,OKC,MCI,STL,OMA,MSP,FSD,MEM,BNA,IAD,EWR,JFK,BOS,PHL,PIT,CLE,CMH,CVG,DTW,IND,CLT,RDU,ATL,MIA,TPA,JAX,TLH,BGR,ORF,RIC,YYZ,YUL,YVR,YYC,YWG,YXE,YHZ,MEX,GDL,QRO,MTY,GUA,SJU,KIN,SDQ,STI,BGI,LHR,MAN,DUB,AMS,BRU,LUX,CDG,LYS,MRS,BOD,FRA,MUC,DUS,TXL,HAM,STR,ZRH,GVA,VIE,BTS,PRG,WAW,WRO,BUD,OTP,SOF,BEG,ZAG,LJU,SKP,TIA,PRN,ATH,SKG,MAD,BCN,LIS,MXP,FCO,PMO,MLA,LCA,CPH,ARN,GOT,OSL,HEL,KEF,TLL,RIX,VNO,KBP,KIV,IST,ADB,TBS,ALA,AKX,DME,LED,MSQ,GRU,GIG,VCP,BSB,CNF,CWB,POA,FLN,FOR,REC,SSA,BEL,MAO,GYN,VIX,CGB,PMW,UDI,RAO,SJP,SJK,SOD,QWJ,ARU,CFC,XAP,JOI,NVT,JDO,CAW,EZE,COR,NQN,SCL,ARI,ASU,BOG,MDE,CLO,BAQ,LIM,UIO,GYE,LPB,PTY,SJO,TGU,SAP,GEO,PBM,POS,GND,DXB,DOH,BAH,KWI,MCT,DMM,RUH,JED,AMM,BEY,TLV,HFA,ZDM,BGW,BSR,EBL,ISU,NJF,XNH,GYD,LLK,EVN,JNB,CPT,DUR,GBE,WDH,HRE,MPM,LUN,LLW,TNR,MRU,RUN,NBO,MBA,DAR,KGL,EBB,ADD,JIB,CAI,ALG,ORN,AAE,CZL,TUN,ACC,LOS,DKR,ABJ,ASK,OUA,DLA,FIH,LAD,SYD,MEL,BNE,PER,ADL,CBR,HBA,AKL,CHC,SUV,PPT,NOU"

# 官方 0-byte 延遲探針，帶完整 CF-RAY 機房標頭且不消耗流量與 Worker 額度
CFIP_HTTPING_PROBE_URL="https://speed.cloudflare.com/__down?bytes=0"

CFIP_SPEED_URL_POOL="https://download.parallels.com/desktop/v17/17.1.1-51537/ParallelsDesktop-17.1.1-51537.dmg
https://down2.178965.xyz/download/200MB.zip
https://cfspeed.520131420.xyz/200mb.bin
https://speed.cloudflare.com/__down?bytes=99999999
https://w.7rs.net/speedtest/200MiB.test
https://download.parallels.com/desktop/v18/18.0.1-53056/ParallelsDesktop-18.0.1-53056.dmg
https://download.parallels.com/desktop/v15/15.1.5-47309/ParallelsDesktop-15.1.5-47309.dmg"

cfip_sanitize_cfcolo() {
	printf '%s' "$1" | awk '{ s = toupper($0); gsub(/[^A-Z,]/, "", s); gsub(/,,*/, ",", s); gsub(/^,|,$/, "", s); printf "%s", s }'
}

cfip_sanitize_delay() {
	local val="${1:-15}"
	local def="${2:-15}"
	case "$val" in
		''|*[!0-9]*)
			printf '%s' "$def"
			return 0
			;;
	esac
	if [ "$val" -gt 300 ]; then
		printf '300'
	else
		printf '%s' "$val"
	fi
}

cfip_url_host() {
	printf '%s' "$1" | awk -F/ '{print tolower($3)}' | awk -F: '{print $1}'
}

cfip_url_port() {
	local hp port
	hp="$(printf '%s' "$1" | awk -F/ '{print $3}')"
	port="${hp#*:}"
	if [ "$port" != "$hp" ] && [ -n "$port" ]; then
		printf '%s' "$port"
	else
		case "$1" in
			http://*) printf '80' ;;
			*) printf '443' ;;
		esac
	fi
}

cfip_calc_test_dn() {
	local top_n="${1:-10}"
	local has_verify="${2:-0}"
	local dn
	if [ "$has_verify" = "1" ]; then
		dn=$((top_n * 2 + 20))
		[ "$dn" -lt 50 ] && dn=50
	else
		dn=$((top_n + 15))
		[ "$dn" -lt 25 ] && dn=25
	fi
	printf '%s' "$dn"
}

cfip_pick_fallback_speed_url() {
	local tried_pipe="$1"
	local tried_hosts=""
	local cand cand_host old_ifs u u_host

	old_ifs="$IFS"
	IFS='|'
	for u in $tried_pipe; do
		[ -z "$u" ] && continue
		u_host="$(cfip_url_host "$u")"
		[ -n "$u_host" ] && tried_hosts="${tried_hosts}|${u_host}"
	done
	IFS="$old_ifs"

	# Pass 1: strictly prefer a different provider/host first
	for cand in $CFIP_SPEED_URL_POOL; do
		case "|${tried_pipe}|" in
			*"|${cand}|"*) continue ;;
		esac
		cand_host="$(cfip_url_host "$cand")"
		case "${tried_hosts}|" in
			*"|${cand_host}|"*) continue ;;
		esac
		printf '%s' "$cand"
		return 0
	done

	# Pass 2: only fall back to a same-host alternate URL after all distinct hosts are exhausted
	for cand in $CFIP_SPEED_URL_POOL; do
		case "|${tried_pipe}|" in
			*"|${cand}|"*) continue ;;
			*)
				printf '%s' "$cand"
				return 0
				;;
		esac
	done
	return 1
}

cfip_check_speed_url_alive() {
	local url="$1"
	local probe_ip="${2:-}"
	local trusted="${3:-0}"
	local direct_connect="${4:-1}"
	local wan_dev="${5:-}"
	local host port curl_cmd real_curl code resolve_ip

	command -v curl >/dev/null 2>&1 || return 0
	host="$(cfip_url_host "$url")"
	port="$(cfip_url_port "$url")"

	curl_cmd="curl"
	real_curl="$(command -v curl 2>/dev/null || true)"
	if [ "$direct_connect" = "1" ] && [ -n "$real_curl" ] && ln -sf "$real_curl" "${CFIP_RUN_DIR}/cfip_curl" 2>/dev/null; then
		curl_cmd="${CFIP_RUN_DIR}/cfip_curl"
	fi

	set -- -sS -o /dev/null --connect-timeout 2 --max-time 4 -r 0-65535 -w '%{http_code}'
	if [ -n "$probe_ip" ] && [ -n "$host" ]; then
		resolve_ip="$probe_ip"
		case "$probe_ip" in
			*:*) resolve_ip="[$probe_ip]" ;;
		esac
		set -- "$@" --resolve "${host}:${port}:${resolve_ip}"
	fi
	if [ "$direct_connect" = "1" ]; then
		set -- "$@" --noproxy '*'
		if [ -n "$wan_dev" ]; then
			set -- "$@" --interface "$wan_dev"
		fi
	fi

	code="$("$curl_cmd" "$@" "$url" 2>/dev/null || true)"
	rm -f "${CFIP_RUN_DIR}/cfip_curl"
	code="$(printf '%s' "$code" | tr -cd '0-9' | cut -c1-3)"
	[ -z "$code" ] && code="000"

	case "$code" in
		200|206|301|302|307|308)
			return 0
			;;
		403|404|410|429|5*)
			cfip_log WARN "Pre-flight check rejected fallback URL $url (HTTP $code)"
			return 1
			;;
		000)
			if [ "$trusted" = "1" ]; then
				cfip_log WARN "Pre-flight check failed on fallback URL $url via known-good IP $probe_ip (HTTP 000)"
				return 1
			fi
			return 0
			;;
		*)
			return 0
			;;
	esac
}

cfip_extract_zero_speed_ips() {
	local csv_file="$1"
	local out_file="$2"
	local max_n="${3:-0}"
	[ -s "$csv_file" ] || { : > "$out_file"; return 1; }
	awk -F',' -v max_n="$max_n" '
	NR == 1 { next }
	{
		gsub(/\r/, "", $0)
		ip = $1; gsub(/^[[:space:]]+|[[:space:]]+$/, "", ip)
		spd = $6; gsub(/^[[:space:]]+|[[:space:]]+$/, "", spd)
		if (ip != "" && (spd + 0) <= 0 && !(ip in seen)) {
			if (max_n > 0 && cnt >= max_n) next
			seen[ip] = 1
			cnt++
			print ip
		}
	}' "$csv_file" > "$out_file"
	[ -s "$out_file" ]
}

cfip_merge_prefer_nonzero() {
	local primary_csv="$1"
	local retry_csv="$2"
	local out_csv="$3"

	awk -F',' '
	FNR == 1 && NR == 1 { hdr = $0; next }
	FNR == 1 { next }
	{
		gsub(/\r/, "", $0)
		ip = $1; gsub(/^[[:space:]]+|[[:space:]]+$/, "", ip)
		if (ip == "") next
		spd = $6 + 0
		if (!(ip in best_line) || (spd > best_spd[ip])) {
			if (!(ip in best_line)) order[++cnt] = ip
			best_line[ip] = $0
			best_spd[ip] = spd
		}
	}
	END {
		if (hdr != "") print hdr
		for (i = 1; i <= cnt; i++) {
			print best_line[order[i]]
		}
	}' "$primary_csv" "$retry_csv" > "$out_csv"
}

cfip_merge_pass2_pass3() {
	local probe_csv="$1"
	local dl_csv="$2"
	local out_csv="$3"

	awk -F',' '
	BEGIN { OFS="," }
	NR == FNR {
		if (FNR == 1) next
		gsub(/\r/, "", $0)
		ip = $1; gsub(/^[[:space:]]+|[[:space:]]+$/, "", ip)
		if (ip != "") {
			p2_loss[ip] = $4
			p2_lat[ip] = $5
			p2_colo[ip] = $7
		}
		next
	}
	FNR == 1 { print; next }
	{
		gsub(/\r/, "", $0)
		ip = $1; gsub(/^[[:space:]]+|[[:space:]]+$/, "", ip)
		if (ip == "") next
		if (ip in p2_loss && p2_loss[ip] != "") $4 = p2_loss[ip]
		if (ip in p2_lat && p2_lat[ip] != "") $5 = p2_lat[ip]
		if (ip in p2_colo && p2_colo[ip] != "" && p2_colo[ip] != "N/A" && p2_colo[ip] != "CURL") $7 = p2_colo[ip]
		print
	}' "$probe_csv" "$dl_csv" > "$out_csv"
}

cfip_extract_top_candidates() {
	local raw_csv="$1"
	local out_file="$2"
	local max_n="$3"

	awk -F',' -v max_n="$max_n" '
	NR == 1 { next }
	{
		gsub(/\r/, "", $0)
		ip = $1; gsub(/^[[:space:]]+|[[:space:]]+$/, "", ip)
		if (ip != "" && !(ip in seen)) {
			seen[ip] = 1
			cnt++
			print ip
			if (cnt >= max_n) exit
		}
	}' "$raw_csv" > "$out_file"
	[ -s "$out_file" ]
}

cfip_build_cfcolo_from_blacklist() {
	local bl="$1"
	awk -v global="$CFIP_GLOBAL_COLOS" -v block="$bl" '
	BEGIN {
		nb = split(block, b, ",")
		for (i = 1; i <= nb; i++) {
			if (b[i] != "") bad[b[i]] = 1
		}
		ng = split(global, g, ",")
		out = ""
		for (j = 1; j <= ng; j++) {
			if (g[j] != "" && !(g[j] in bad)) {
				out = (out == "") ? g[j] : (out "," g[j])
			}
		}
		printf "%s", out
	}'
}

cfip_filter_csv_by_colo() {
	local csv_file="$1"
	local cfcolo="$2"
	local colo_mode="${3:-whitelist}"
	local out_csv="${csv_file}.colo.$$"

	cfcolo="$(cfip_sanitize_cfcolo "$cfcolo")"
	[ -z "$cfcolo" ] && return 0
	[ -s "$csv_file" ] || return 0

	if [ "$colo_mode" = "blacklist" ]; then
		awk -F',' -v list="$cfcolo" '
		BEGIN {
			n = split(list, arr, ",")
			for (i = 1; i <= n; i++) {
				if (arr[i] != "") bad[arr[i]] = 1
			}
		}
		NR == 1 { print; next }
		{
			gsub(/\r/, "", $0)
			c = toupper($7)
			gsub(/^[[:space:]]+|[[:space:]]+$/, "", c)
			if (c != "" && c != "N/A" && !(c in bad)) print
		}' "$csv_file" > "$out_csv"
	else
		awk -F',' -v list="$cfcolo" '
		BEGIN {
			n = split(list, arr, ",")
			for (i = 1; i <= n; i++) {
				if (arr[i] != "") allow[arr[i]] = 1
			}
		}
		NR == 1 { print; next }
		{
			gsub(/\r/, "", $0)
			c = toupper($7)
			gsub(/^[[:space:]]+|[[:space:]]+$/, "", c)
			if (c != "" && c != "N/A" && (c in allow)) print
		}' "$csv_file" > "$out_csv"
	fi
	mv "$out_csv" "$csv_file"
}

cfip_sample_candidates_from_sources() {
	local source_file="$1"
	local sample_file="$2"
	local max_samples="${3:-64}"

	awk -v max_n="$max_samples" '
	BEGIN {
		srand()
		for (i = 0; i < 16; i++) {
			h = sprintf("%x", i)
			hexval[h] = i
			hexval[toupper(h)] = i
		}
	}
	function ip2int(ip,    a, n, i) {
		n = split(ip, a, ".")
		if (n != 4) return -1
		for (i = 1; i <= 4; i++) {
			if (a[i] < 0 || a[i] > 255) return -1
		}
		return ((a[1] * 256 + a[2]) * 256 + a[3]) * 256 + a[4]
	}
	function int2ip(v,    b1, b2, b3, b4) {
		b4 = v % 256; v = int(v / 256)
		b3 = v % 256; v = int(v / 256)
		b2 = v % 256; v = int(v / 256)
		b1 = v % 256
		return b1 "." b2 "." b3 "." b4
	}
	function parse_v6_nibbles(addr, nib,    parts, left, right, nl, nr, missing, i, j, idx, g, pad) {
		for (i = 1; i <= 32; i++) nib[i] = 0
		if (index(addr, "::") > 0) {
			split(addr, parts, "::")
			nl = (parts[1] != "") ? split(parts[1], left, ":") : 0
			nr = (parts[2] != "") ? split(parts[2], right, ":") : 0
			missing = 8 - nl - nr
			if (missing < 0) return 0
			idx = 0
			for (i = 1; i <= nl; i++) g[++idx] = left[i]
			for (i = 1; i <= missing; i++) g[++idx] = "0"
			for (i = 1; i <= nr; i++) g[++idx] = right[i]
		} else {
			idx = split(addr, g, ":")
		}
		if (idx != 8) return 0
		for (i = 1; i <= 8; i++) {
			pad = g[i]
			while (length(pad) < 4) pad = "0" pad
			if (length(pad) > 4) return 0
			for (j = 1; j <= 4; j++) {
				c = substr(pad, j, 1)
				if (!(c in hexval)) return 0
				nib[(i - 1) * 4 + j] = hexval[c]
			}
		}
		return 1
	}
	function sample_v6_cidr(addr, prefix,    nib, fixed_nibs, rem_bits, step, base_n, i, out, gstr) {
		if (!parse_v6_nibbles(addr, nib)) return ""
		if (prefix < 0 || prefix > 128) return ""
		fixed_nibs = int(prefix / 4)
		rem_bits = prefix % 4
		if (rem_bits > 0 && fixed_nibs < 32) {
			step = 1
			for (i = 0; i < (4 - rem_bits); i++) step = step * 2
			base_n = int(nib[fixed_nibs + 1] / step) * step
			nib[fixed_nibs + 1] = base_n + int(rand() * step)
			i = fixed_nibs + 2
		} else {
			i = fixed_nibs + 1
		}
		for (; i <= 32; i++) {
			nib[i] = int(rand() * 16)
		}
		if (prefix < 128 && nib[32] == 0) nib[32] = 1
		out = ""
		for (i = 1; i <= 8; i++) {
			gstr = sprintf("%x%x%x%x", nib[(i-1)*4+1], nib[(i-1)*4+2], nib[(i-1)*4+3], nib[(i-1)*4+4])
			sub(/^0+/, "", gstr)
			if (gstr == "") gstr = "0"
			out = (i == 1) ? gstr : (out ":" gstr)
		}
		return out
	}
	{
		if ($0 != "") entries[++e_cnt] = $0
	}
	END {
		if (e_cnt == 0) exit
		for (e = 1; e <= e_cnt; e++) {
			line = entries[e]
			if (index(line, "/") == 0) {
				e_type[e] = "single"
				e_left[e] = 1
			} else if (index(line, ":") > 0) {
				split(line, parts, "/")
				e_type[e] = "v6cidr"
				e_addr[e] = parts[1]
				e_pref[e] = parts[2] + 0
				e_left[e] = (e_pref[e] >= 128) ? 1 : 6
			} else {
				split(line, parts, "/")
				base = ip2int(parts[1])
				prefix = parts[2] + 0
				if (base < 0 || prefix < 8 || prefix > 32) {
					e_left[e] = 0
					continue
				}
				host_bits = 32 - prefix
				span = 1
				for (i = 0; i < host_bits; i++) span = span * 2
				e_type[e] = "v4cidr"
				e_start[e] = int(base / span) * span
				e_span[e] = span
				e_left[e] = (span > 16) ? 6 : span
				e_idx[e] = 0
			}
		}

		progress = 1
		while (cnt < max_n && progress) {
			progress = 0
			for (e = 1; e <= e_cnt && cnt < max_n; e++) {
				if (e_left[e] <= 0) continue
				progress = 1
				e_left[e]--
				cand = ""
				if (e_type[e] == "single") {
					cand = entries[e]
				} else if (e_type[e] == "v4cidr") {
					span = e_span[e]
					offset = (span > 4) ? (1 + int(rand() * (span - 2))) : e_idx[e]
					e_idx[e]++
					cand = int2ip(e_start[e] + offset)
				} else if (e_type[e] == "v6cidr") {
					cand = sample_v6_cidr(e_addr[e], e_pref[e])
				}
				if (cand != "" && !(cand in seen)) {
					seen[cand] = 1
					list[++cnt] = cand
				}
			}
		}

		for (i = 1; i <= cnt; i++) {
			print list[i]
		}
	}' "$source_file" > "$sample_file"
}

cfip_pre_expand_saved_24() {
	local source_file="$1"
	local out_file="$2"
	local max_nets="${3:-0}"

	awk -v max_n="$max_nets" '
	{
		line = $0
		if (line ~ /^([0-9]{1,3}\.){3}0\/24$/) {
			if (max_n <= 0 || net_cnt < max_n) {
				net_cnt++
				split(line, a, "/")
				split(a[1], o, ".")
				net = o[1] "." o[2] "." o[3]
				for (h = 1; h <= 254; h++) {
					print net "." h
				}
				next
			}
		}
		print line
	}' "$source_file" > "$out_file"
}

cfip_dedup_by_24() {
	local csv_file="$1"
	local out_csv="${csv_file}.d24.$$"

	awk -F',' '
	NR == 1 { print; next }
	{
		gsub(/\r/, "", $0)
		ip = $1; gsub(/^[[:space:]]+|[[:space:]]+$/, "", ip)
		if (ip == "") next
		if (ip ~ /^([0-9]{1,3}\.){3}[0-9]{1,3}$/) {
			split(ip, o, ".")
			net = o[1] "." o[2] "." o[3]
			if (net in seen) next
			seen[net] = 1
		} else {
			if (ip in seen) next
			seen[ip] = 1
		}
		print
	}' "$csv_file" > "$out_csv"
	mv "$out_csv" "$csv_file"
}

cfip_probe_cfst() {
	local source_file="$1"
	local raw_csv="$2"
	local cfst_bin="$3"
	local threads="$4"
	local min_latency="$5"
	local max_latency="$6"
	local min_speed="$7"
	local speed_url="$8"
	local top_n="$9"
	local httping="${10:-0}"
	local cfcolo="${11:-}"
	local has_verify="${12:-0}"
	local disable_dl="${13:-0}"
	local colo_mode="${14:-whitelist}"
	local debug_file="${15:-}"
	local override_dn="${16:-0}"
	local test_dn cfst_log cfst_rc last_line effective_cfcolo colo_desc row_cnt effective_url

	cfcolo="$(cfip_sanitize_cfcolo "$cfcolo")"
	effective_cfcolo="$cfcolo"
	colo_desc="all"
	if [ -n "$cfcolo" ]; then
		httping="1"
		if [ "$colo_mode" = "blacklist" ]; then
			effective_cfcolo="$(cfip_build_cfcolo_from_blacklist "$cfcolo")"
			colo_desc="blacklist(${cfcolo})"
		else
			colo_desc="whitelist(${cfcolo})"
		fi
	fi

	effective_url="$speed_url"
	if [ "$disable_dl" = "1" ] && [ "$httping" = "1" ]; then
		effective_url="$CFIP_HTTPING_PROBE_URL"
	fi

	set -- -f "$source_file" -n "$threads" -tl "$max_latency" -url "$effective_url" -o "$raw_csv"
	if [ "${min_latency:-0}" -gt 0 ] 2>/dev/null; then
		set -- "$@" -tll "$min_latency"
	fi

	if [ "$disable_dl" = "1" ]; then
		set -- "$@" -dd
		cfip_log INFO "Running CloudflareST (latency-only -dd): $cfst_bin -n $threads -tll $min_latency -tl $max_latency httping=$httping colo=$colo_desc probe_url=$effective_url (direct=$CFIP_DIRECT_ACTIVE)"
	else
		if [ "${override_dn:-0}" -gt 0 ] 2>/dev/null; then
			test_dn="$override_dn"
		else
			test_dn="$(cfip_calc_test_dn "$top_n" "$has_verify")"
		fi
		set -- "$@" -dn "$test_dn"
		if awk -v s="$min_speed" 'BEGIN{exit (s+0 > 0) ? 0 : 1}'; then
			set -- "$@" -sl "$min_speed"
		fi
		[ -n "$debug_file" ] && set -- "$@" -debug
		cfip_log INFO "Running CloudflareST: $cfst_bin -n $threads -tll $min_latency -tl $max_latency -dn $test_dn httping=$httping colo=$colo_desc url=$effective_url (direct=$CFIP_DIRECT_ACTIVE)"
	fi

	if [ "$httping" = "1" ]; then
		set -- "$@" -httping
		if [ -n "$effective_cfcolo" ]; then
			set -- "$@" -cfcolo "$effective_cfcolo"
		fi
	fi

	cfst_log="${raw_csv}.cfst_log.$$"
	"$cfst_bin" "$@" > "$cfst_log" 2>&1
	cfst_rc=$?

	if [ -n "$debug_file" ] && [ -s "$cfst_log" ]; then
		tr '\r' '\n' < "$cfst_log" | grep '\[调试\]' | head -n 5 > "$debug_file" 2>/dev/null || true
	fi

	row_cnt="$(cfip_count_csv_rows "$raw_csv" 0)"
	if [ "$cfst_rc" -ne 0 ] || [ ! -s "$raw_csv" ] || [ "$row_cnt" -eq 0 ]; then
		last_line="$(tr '\r' '\n' < "$cfst_log" 2>/dev/null | grep -v '^[[:space:]]*$' | tail -n 3 | tr '\n' ' ' | sed 's/[[:space:]][[:space:]]*/ /g')"
		cfip_log WARN "CloudflareST output (0 matches or error): ${last_line:-none}"
		rm -f "$cfst_log"
		return 1
	fi

	rm -f "$cfst_log"
	return 0
}

cfip_probe_curl() {
	local source_file="$1"
	local raw_csv="$2"
	local min_latency="$3"
	local max_latency="$4"
	local min_speed="$5"
	local speed_url="$6"
	local top_n="$7"
	local direct_connect="${8:-1}"
	local wan_dev="${9:-}"
	local cfcolo="${10:-}"
	local colo_mode="${11:-whitelist}"
	local sample_file="${raw_csv}.samples.$$"
	local tmp_unsorted="${raw_csv}.unsorted.$$"
	local hdr_tmp="${raw_csv}.hdr.$$"
	local host port curl_cmd real_curl

	cfcolo="$(cfip_sanitize_cfcolo "$cfcolo")"

	host="$(cfip_url_host "$speed_url")"
	port="$(cfip_url_port "$speed_url")"
	if [ -z "$host" ]; then
		host="speed.cloudflare.com"
	fi

	curl_cmd="curl"
	real_curl="$(command -v curl 2>/dev/null || true)"
	if [ "$direct_connect" = "1" ] && [ -n "$real_curl" ] && ln -sf "$real_curl" "${CFIP_RUN_DIR}/cfip_curl" 2>/dev/null; then
		curl_cmd="${CFIP_RUN_DIR}/cfip_curl"
	fi

	cfip_sample_candidates_from_sources "$source_file" "$sample_file" 48
	: > "$tmp_unsorted"

	cfip_log INFO "Running built-in curl probe against $(wc -l < "$sample_file") candidates (host=$host, port=$port, colo_mode=$colo_mode, cfcolo=${cfcolo:-all}, direct=$direct_connect, wan=${wan_dev:-auto})"

	while IFS= read -r ip; do
		[ -z "$ip" ] && continue
		[ -f "${CFIP_RUN_DIR}/stop_requested" ] && break
		local resolve_ip="$ip"
		case "$ip" in
			*:*) resolve_ip="[$ip]" ;;
		esac

		: > "$hdr_tmp"
		set -- -sS -D "$hdr_tmp" -o /dev/null --connect-timeout 2 --max-time 5 \
			--resolve "${host}:${port}:${resolve_ip}" \
			-w '%{http_code} %{time_starttransfer} %{speed_download}'
		if [ "$direct_connect" = "1" ]; then
			set -- "$@" --noproxy '*'
			if [ -n "$wan_dev" ]; then
				set -- "$@" --interface "$wan_dev"
			fi
		fi

		local metrics ttfb_s speed_bps lat_ms speed_mbs
		metrics="$("$curl_cmd" "$@" "$speed_url" 2>/dev/null || true)"
		[ -z "$metrics" ] && metrics="000 9.999 0"

		local code ray_colo parsed_colo
		code="$(printf '%s' "$metrics" | awk '{print $1}')"
		ttfb_s="$(printf '%s' "$metrics" | awk '{print $2}')"
		speed_bps="$(printf '%s' "$metrics" | awk '{print $3}')"
		ray_colo="CURL"
		if [ -s "$hdr_tmp" ]; then
			parsed_colo="$(awk -F'-' 'tolower($0) ~ /^cf-ray:/ { gsub(/\r/, "", $NF); gsub(/[[:space:]]+/, "", $NF); print toupper($NF); exit }' "$hdr_tmp")"
			[ -n "$parsed_colo" ] && ray_colo="$parsed_colo"
		fi

		if [ -n "$cfcolo" ]; then
			if [ "$colo_mode" = "blacklist" ]; then
				case ",${cfcolo}," in
					*,"${ray_colo}",*) continue ;;
				esac
			else
				case ",${cfcolo}," in
					*,"${ray_colo}",*) ;;
					*) continue ;;
				esac
			fi
		fi

		case "$code" in
			2*)
				lat_ms="$(awk -v t="$ttfb_s" 'BEGIN{printf "%.2f", t * 1000}')"
				speed_mbs="$(awk -v b="$speed_bps" 'BEGIN{printf "%.2f", b / 1048576}')"
				if awk -v l="$lat_ms" -v tll="$min_latency" -v ml="$max_latency" -v sp="$speed_mbs" -v ms="$min_speed" \
					'BEGIN{exit ((l + 0 >= tll + 0) && (l + 0 <= ml + 0) && (sp + 0 >= ms + 0)) ? 0 : 1}'; then
					printf '%s,1,1,0.00%%,%s,%s,%s\n' "$ip" "$lat_ms" "$speed_mbs" "$ray_colo" >> "$tmp_unsorted"
				fi
				;;
		esac
	done < "$sample_file"

	printf 'IP 地址,已发送,已接收,丢包率,平均延迟,下载速度(MB/s),地區\n' > "$raw_csv"
	if [ -s "$tmp_unsorted" ]; then
		awk -F',' '
		{
			n++
			ip[n] = $1; sent[n] = $2; recv[n] = $3; loss[n] = $4; lat[n] = $5 + 0; spd[n] = $6 + 0; colo[n] = $7
		}
		END {
			for (gap = int(n / 2); gap > 0; gap = int(gap / 2)) {
				for (i = gap + 1; i <= n; i++) {
					t_ip = ip[i]; t_sent = sent[i]; t_recv = recv[i]; t_loss = loss[i]; t_lat = lat[i]; t_spd = spd[i]; t_colo = colo[i]
					for (j = i; j > gap; j -= gap) {
						p_spd = spd[j - gap]; p_lat = lat[j - gap]
						if (p_spd < t_spd || (p_spd == t_spd && p_lat > t_lat)) {
							ip[j] = ip[j - gap]; sent[j] = sent[j - gap]; recv[j] = recv[j - gap]
							loss[j] = loss[j - gap]; lat[j] = lat[j - gap]; spd[j] = spd[j - gap]; colo[j] = colo[j - gap]
						} else {
							break
						}
					}
					ip[j] = t_ip; sent[j] = t_sent; recv[j] = t_recv; loss[j] = t_loss; lat[j] = t_lat; spd[j] = t_spd; colo[j] = t_colo
				}
			}
			for (k = 1; k <= n; k++) {
				printf "%s,%s,%s,%s,%.2f,%.2f,%s\n", ip[k], sent[k], recv[k], loss[k], lat[k], spd[k], colo[k]
			}
		}' "$tmp_unsorted" | head -n "$((top_n + 25))" >> "$raw_csv"
	fi

	rm -f "$sample_file" "$tmp_unsorted" "$hdr_tmp" "${CFIP_RUN_DIR}/cfip_curl"
	[ "$(cfip_count_csv_rows "$raw_csv" 0)" -gt 0 ]
}

cfip_verify_domain_csv() {
	local raw_csv="$1"
	local verify_url="$2"
	local verify_ws="${3:-1}"
	local top_n="${4:-10}"
	local direct_connect="${5:-1}"
	local wan_dev="${6:-}"
	local filter_zero="${7:-1}"
	local max_keep="${8:-0}"
	local max_checked="${9:-0}"

	verify_url="$(printf '%s' "$verify_url" | awk '{ gsub(/^[[:space:]]+|[[:space:]]+$/, ""); print }')"
	[ -z "$verify_url" ] && return 0

	case "$verify_url" in
		wss://*) verify_url="https://${verify_url#wss://}" ;;
		ws://*) verify_url="http://${verify_url#ws://}" ;;
		http://*|https://*) ;;
		*) verify_url="https://${verify_url}" ;;
	esac

	local v_host v_port
	v_host="$(cfip_url_host "$verify_url")"
	v_port="$(cfip_url_port "$verify_url")"

	if [ -z "$v_host" ]; then
		cfip_log WARN "Invalid verify_domain URL ($verify_url); skipping domain verification"
		return 0
	fi

	local curl_cmd="curl"
	local real_curl
	real_curl="$(command -v curl 2>/dev/null || true)"
	if [ "$direct_connect" = "1" ] && [ -n "$real_curl" ] && ln -sf "$real_curl" "${CFIP_RUN_DIR}/cfip_curl" 2>/dev/null; then
		curl_cmd="${CFIP_RUN_DIR}/cfip_curl"
	fi

	local out_csv="${raw_csv}.verified.$$"
	local vdir="${CFIP_RUN_DIR}/vfy.$$"
	local line_no=0 kept=0 checked=0 rejected=0
	local cand_idx=0 batch_start=1 in_flight=0 pids=""
	local batch_size=6
	local line ip spd resolve_ip code check_label
	local i c_ip c_line c_code p stop_early=0

	if [ "${max_checked:-0}" -gt 0 ] 2>/dev/null; then
		batch_size=1
	fi

	mkdir -p "$vdir"
	: > "$out_csv"
	check_label="domain"
	[ "$verify_ws" = "1" ] && check_label="domain/WS"

	cfip_log INFO "Verifying candidates against custom domain: $verify_url (ws_upgrade=$verify_ws, filter_zero=$filter_zero, concurrency=$batch_size)"

	while IFS= read -r line; do
		[ -f "${CFIP_RUN_DIR}/stop_requested" ] && break
		line_no=$((line_no + 1))
		if [ "$line_no" -eq 1 ]; then
			printf '%s\n' "$line" > "$out_csv"
			continue
		fi

		ip="$(printf '%s' "$line" | awk -F',' '{gsub(/\r|^[[:space:]]+|[[:space:]]+$/,"",$1); print $1}')"
		spd="$(printf '%s' "$line" | awk -F',' '{gsub(/\r|^[[:space:]]+|[[:space:]]+$/,"",$6); print $6}')"
		[ -z "$ip" ] && continue

		if [ "$filter_zero" = "1" ] && awk -v s="$spd" 'BEGIN{exit ((s+0) <= 0) ? 0 : 1}'; then
			continue
		fi

		if [ "$max_keep" -gt 0 ] 2>/dev/null && [ "$kept" -ge "$max_keep" ]; then
			break
		fi
		if [ "$max_checked" -gt 0 ] 2>/dev/null && [ "$checked" -ge "$max_checked" ]; then
			break
		fi

		cand_idx=$((cand_idx + 1))
		printf '%s\n' "$ip" > "${vdir}/ip.${cand_idx}"
		printf '%s\n' "$line" > "${vdir}/line.${cand_idx}"

		resolve_ip="$ip"
		case "$ip" in
			*:*) resolve_ip="[$ip]" ;;
		esac

		set -- -sS -o /dev/null --connect-timeout 2 --max-time 3 \
			--resolve "${v_host}:${v_port}:${resolve_ip}" \
			-w '%{http_code}'
		if [ "$verify_ws" = "1" ]; then
			set -- "$@" --http1.1 \
				-H "Connection: Upgrade" \
				-H "Upgrade: websocket" \
				-H "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==" \
				-H "Sec-WebSocket-Version: 13"
		fi
		if [ "$direct_connect" = "1" ]; then
			set -- "$@" --noproxy '*'
			if [ -n "$wan_dev" ]; then
				set -- "$@" --interface "$wan_dev"
			fi
		fi

		if [ "$batch_size" -le 1 ]; then
			c_code="$("$curl_cmd" "$@" "$verify_url" 2>/dev/null || true)"
			c_code="$(printf '%s' "$c_code" | tr -cd '0-9' | cut -c1-3)"
			[ -z "$c_code" ] && c_code="000"
			printf '%s' "$c_code" > "${vdir}/code.${cand_idx}"
			in_flight=1
		else
			(
				code="$("$curl_cmd" "$@" "$verify_url" 2>/dev/null || true)"
				code="$(printf '%s' "$code" | tr -cd '0-9' | cut -c1-3)"
				[ -z "$code" ] && code="000"
				printf '%s' "$code" > "${vdir}/code.${cand_idx}"
			) &
			pids="${pids} $!"
			in_flight=$((in_flight + 1))
		fi

		if [ "$in_flight" -ge "$batch_size" ]; then
			for p in $pids; do
				wait "$p" 2>/dev/null || true
			done
			pids=""
			in_flight=0
			i="$batch_start"
			while [ "$i" -le "$cand_idx" ]; do
				c_ip="$(cat "${vdir}/ip.${i}" 2>/dev/null || true)"
				c_line="$(cat "${vdir}/line.${i}" 2>/dev/null || true)"
				c_code="$(cat "${vdir}/code.${i}" 2>/dev/null || echo '000')"
				checked=$((checked + 1))
				case "$c_code" in
					101|2*|3*|400|404|405|426)
						printf '%s\n' "$c_line" >> "$out_csv"
						kept=$((kept + 1))
						cfip_log INFO "Passed $c_ip during $check_label check (HTTP $c_code on $verify_url)"
						;;
					*)
						rejected=$((rejected + 1))
						cfip_log WARN "Rejected $c_ip during $check_label check (HTTP $c_code on $verify_url)"
						;;
				esac
				if [ "$max_keep" -gt 0 ] 2>/dev/null && [ "$kept" -ge "$max_keep" ]; then
					stop_early=1
					break
				fi
				if [ "$max_checked" -gt 0 ] 2>/dev/null && [ "$checked" -ge "$max_checked" ]; then
					stop_early=1
					break
				fi
				i=$((i + 1))
			done
			batch_start=$((cand_idx + 1))
			[ "$stop_early" -eq 1 ] && break
		fi
	done < "$raw_csv"

	if [ "$in_flight" -gt 0 ] && [ "$stop_early" -eq 0 ]; then
		for p in $pids; do
			wait "$p" 2>/dev/null || true
		done
		i="$batch_start"
		while [ "$i" -le "$cand_idx" ]; do
			if [ "$max_keep" -gt 0 ] 2>/dev/null && [ "$kept" -ge "$max_keep" ]; then
				break
			fi
			if [ "$max_checked" -gt 0 ] 2>/dev/null && [ "$checked" -ge "$max_checked" ]; then
				break
			fi
			c_ip="$(cat "${vdir}/ip.${i}" 2>/dev/null || true)"
			c_line="$(cat "${vdir}/line.${i}" 2>/dev/null || true)"
			c_code="$(cat "${vdir}/code.${i}" 2>/dev/null || echo '000')"
			checked=$((checked + 1))
			case "$c_code" in
				101|2*|3*|400|404|405|426)
					printf '%s\n' "$c_line" >> "$out_csv"
					kept=$((kept + 1))
					cfip_log INFO "Passed $c_ip during $check_label check (HTTP $c_code on $verify_url)"
					;;
				*)
					rejected=$((rejected + 1))
					cfip_log WARN "Rejected $c_ip during $check_label check (HTTP $c_code on $verify_url)"
					;;
			esac
			i=$((i + 1))
		done
	fi

	rm -rf "$vdir" "${CFIP_RUN_DIR}/cfip_curl"
	mv "$out_csv" "$raw_csv"
	cfip_log INFO "Domain verification complete: checked=$checked, passed=$kept, rejected=$rejected (target_top=$top_n)"
	[ "$kept" -gt 0 ]
}

cfip_count_csv_rows() {
	local csv_file="$1"
	local filter_zero="${2:-1}"
	[ -s "$csv_file" ] || { echo 0; return 0; }
	awk -F',' -v fz="$filter_zero" '
	NR == 1 { next }
	{
		gsub(/\r/, "", $0)
		ip = $1; gsub(/^[[:space:]]+|[[:space:]]+$/, "", ip)
		if (ip == "") next
		spd = $6; gsub(/^[[:space:]]+|[[:space:]]+$/, "", spd)
		if (fz == "1" && (spd + 0) <= 0) next
		c++
	}
	END { print c + 0 }' "$csv_file"
}

cfip_expand_subnets_24() {
	local csv_file="$1"
	local out_file="$2"
	local max_nets="${3:-0}"

	awk -F',' -v max_n="$max_nets" '
	NR == 1 { next }
	{
		gsub(/\r/, "", $0)
		ip = $1
		gsub(/^[[:space:]]+|[[:space:]]+$/, "", ip)
		if (ip ~ /^([0-9]{1,3}\.){3}[0-9]{1,3}$/) {
			split(ip, o, ".")
			net = o[1] "." o[2] "." o[3]
			if (!(net in seen_net)) {
				if (max_n > 0 && net_cnt >= max_n) next
				seen_net[net] = 1
				net_cnt++
				for (h = 1; h <= 254; h++) {
					print net "." h
				}
			}
		}
	}' "$csv_file" > "$out_file"
	[ -s "$out_file" ]
}

cfip_merge_csv() {
	local primary_csv="$1"
	local extra_csv="$2"
	local out_csv="$3"

	awk -F',' '
	FNR == 1 && NR == 1 { print; next }
	FNR == 1 { next }
	{
		gsub(/\r/, "", $0)
		ip = $1
		gsub(/^[[:space:]]+|[[:space:]]+$/, "", ip)
		if (ip == "" || (ip in seen)) next
		seen[ip] = 1
		print
	}' "$primary_csv" "$extra_csv" > "$out_csv"
}

cfip_save_discovered_subnets() {
	local out_json="$1"
	local max_total="${2:-0}"
	[ -s "$out_json" ] || return 0

	local cur_custom existing_nets new_nets added_count total_nets
	cur_custom="$(cfip_uci_get custom_ips '')"

	existing_nets="$(printf '%s\n' "$cur_custom" | awk '
	{
		gsub(/\r/, "", $0)
		sub(/#.*/, "", $0)
		gsub(/^[[:space:]]+|[[:space:]]+$/, "", $0)
		if ($0 ~ /^([0-9]{1,3}\.){3}0\/24$/) print $0
	}')"

	total_nets="$(printf '%s\n' "$existing_nets" | awk 'NF{c++} END{print c+0}')"
	if [ "$max_total" -gt 0 ] 2>/dev/null && [ "$total_nets" -ge "$max_total" ]; then
		cfip_log INFO "Auto-save skipped: custom_ips already has $total_nets /24 subnets (limit=$max_total)"
		return 0
	fi

	new_nets="$(awk -F'"' -v exist="$existing_nets" -v cur_cnt="$total_nets" -v max_n="$max_total" '
	BEGIN {
		n_ex = split(exist, arr, "\n")
		for (i = 1; i <= n_ex; i++) {
			if (arr[i] != "") seen[arr[i]] = 1
		}
	}
	{
		for (i = 1; i <= NF; i++) {
			if ($i == "ip" && $(i+1) ~ /^:[[:space:]]*$/ && (i + 2) <= NF) {
				ip = $(i+2)
				if (ip ~ /^([0-9]{1,3}\.){3}[0-9]{1,3}$/) {
					split(ip, o, ".")
					net = o[1] "." o[2] "." o[3] ".0/24"
					if (!(net in seen) && (max_n <= 0 || (cur_cnt + add_cnt) < max_n)) {
						seen[net] = 1
						add_cnt++
						print net
					}
				}
			}
		}
	}' "$out_json")"

	[ -z "$new_nets" ] && return 0

	added_count="$(printf '%s\n' "$new_nets" | awk 'NF{c++} END{print c+0}')"
	local updated_custom
	if [ -n "$cur_custom" ]; then
		updated_custom="$(printf '%s\n%s' "$cur_custom" "$new_nets")"
	else
		updated_custom="$new_nets"
	fi

	if uci set "cfip.main.custom_ips=${updated_custom}" 2>/dev/null && uci commit cfip 2>/dev/null; then
		if [ -f /etc/config/cfip ]; then
			chmod 0600 /etc/config/cfip 2>/dev/null || true
		fi
		cfip_log INFO "Auto-saved $added_count new golden /24 subnets to custom_ips: $(printf '%s' "$new_nets" | tr '\n' ' ')"
	else
		cfip_log WARN "Failed to save newly discovered /24 subnets to UCI"
	fi
}

cfip_format_results() {
	local raw_csv="$1"
	local top_n="$2"
	local out_format="$3"
	local out_txt="$4"
	local out_json="$5"
	local filter_zero="${6:-1}"
	local clean_rows="${raw_csv}.rows.$$"

	awk -F',' -v max_n="$top_n" -v fz="$filter_zero" '
	BEGIN {
		# Asia Pacific
		city["HKG"]="香港"; city["MFM"]="澳門"; city["TPE"]="台北"; city["KHH"]="高雄"
		city["NRT"]="東京"; city["KIX"]="大阪"; city["FUK"]="福岡"; city["OKA"]="沖繩"
		city["ICN"]="首爾"; city["SIN"]="新加坡"; city["KUL"]="吉隆坡"; city["JHB"]="新山"
		city["KCH"]="古晉"; city["BKK"]="曼谷"; city["CNX"]="清邁"; city["URT"]="素叻他尼"
		city["MNL"]="馬尼拉"; city["CEB"]="宿霧"; city["CRK"]="克拉克"; city["CGY"]="卡加延德奧羅"
		city["CGK"]="雅加達"; city["DPS"]="峇里島"; city["JOG"]="日惹"; city["MLG"]="瑪琅"
		city["HAN"]="河內"; city["SGN"]="胡志明市"; city["DAD"]="峴港"; city["PNH"]="金邊"
		city["VTE"]="永珍"; city["BWN"]="斯里巴加灣"; city["GUM"]="關島"; city["ULN"]="烏蘭巴托"
		city["DEL"]="新德里"; city["BOM"]="孟買"; city["BLR"]="班加羅爾"; city["MAA"]="清奈"
		city["HYD"]="海得拉巴"; city["CCU"]="加爾各答"; city["AMD"]="艾哈邁達巴德"; city["PNQ"]="浦那"
		city["COK"]="柯枝"; city["CNN"]="坎努爾"; city["CJB"]="哥印拜陀"; city["IXC"]="昌迪加爾"
		city["JAI"]="齋浦爾"; city["LKO"]="勒克瑙"; city["PAT"]="巴特那"; city["BBI"]="布巴內什瓦爾"
		city["AGR"]="阿格拉"; city["KNU"]="坎普爾"; city["NAG"]="那格浦爾"; city["BDQ"]="巴羅達"
		city["UDR"]="烏代浦"; city["AIP"]="賈朗達爾"; city["LUH"]="盧迪亞納"; city["JRG"]="桑巴爾普爾"
		city["TEZ"]="提茲普爾"; city["DAC"]="達卡"; city["CGP"]="吉大港"; city["CMB"]="可倫坡"
		city["MLE"]="馬列"; city["KTM"]="加德滿都"; city["PBH"]="廷布"; city["ISB"]="伊斯蘭馬巴德"
		city["KHI"]="喀拉蚩"; city["LHE"]="拉合爾"; city["NQZ"]="阿斯塔納"; city["FRU"]="比什凱克"
		city["DYU"]="杜尚別"; city["PKX"]="北京"; city["SHA"]="上海"; city["CAN"]="廣州"
		city["SZX"]="深圳"; city["FUO"]="佛山"; city["FOC"]="福州"; city["HAK"]="海口"
		city["SJW"]="衡水"; city["TNA"]="濟南"; city["TAO"]="青島"; city["KHN"]="南昌"
		city["KWE"]="貴陽"; city["HGH"]="紹興"; city["CZX"]="常州"; city["KMG"]="昆明"
		city["CGO"]="鄭州"; city["TYN"]="陽泉"; city["CSX"]="長沙"; city["DLC"]="大連"
		city["CKG"]="重慶"; city["XFN"]="襄陽"; city["JXG"]="嘉興"; city["XIY"]="寶雞"
		city["TEN"]="銅仁"; city["HYN"]="台州"; city["ACX"]="興義"; city["LYA"]="洛陽"
		city["AVA"]="安順"; city["LHW"]="蘭州"; city["WUH"]="武漢"; city["CGD"]="常德"
		# North America
		city["SJC"]="聖荷西"; city["LAX"]="洛杉磯"; city["SFO"]="舊金山"; city["SMF"]="沙加緬度"
		city["SAN"]="聖地牙哥"; city["SEA"]="西雅圖"; city["PDX"]="波特蘭"; city["LAS"]="拉斯維加斯"
		city["PHX"]="鳳凰城"; city["DEN"]="丹佛"; city["SLC"]="鹽湖城"; city["ABQ"]="阿爾伯克基"
		city["HNL"]="檀香山"; city["ANC"]="安克拉治"; city["ORD"]="芝加哥"; city["DFW"]="達拉斯"
		city["IAH"]="休士頓"; city["AUS"]="奧斯汀"; city["SAT"]="聖安東尼奧"; city["OKC"]="奧克拉荷馬市"
		city["MCI"]="堪薩斯城"; city["STL"]="聖路易斯"; city["OMA"]="奧馬哈"; city["MSP"]="明尼阿波利斯"
		city["FSD"]="蘇福爾斯"; city["MEM"]="孟菲斯"; city["BNA"]="納許維爾"; city["IAD"]="華盛頓"
		city["EWR"]="紐瓦克"; city["JFK"]="紐約"; city["BOS"]="波士頓"; city["PHL"]="費城"
		city["PIT"]="匹茲堡"; city["CLE"]="克里夫蘭"; city["CMH"]="哥倫布"; city["CVG"]="辛辛那提"
		city["DTW"]="底特律"; city["IND"]="印第安納波利斯"; city["CLT"]="夏洛特"; city["RDU"]="羅利達勒姆"
		city["ATL"]="亞特蘭大"; city["MIA"]="邁阿密"; city["TPA"]="坦帕"; city["JAX"]="傑克遜維爾"
		city["TLH"]="塔拉哈西"; city["BGR"]="班戈"; city["ORF"]="諾福克"; city["RIC"]="里奇蒙"
		city["YYZ"]="多倫多"; city["YUL"]="蒙特婁"; city["YVR"]="溫哥華"; city["YYC"]="卡加利"
		city["YWG"]="溫尼伯"; city["YXE"]="薩斯卡通"; city["YHZ"]="哈利法克斯"; city["MEX"]="墨西哥城"
		city["GDL"]="瓜達拉哈拉"; city["QRO"]="克雷塔羅"; city["MTY"]="蒙特雷"; city["GUA"]="瓜地馬拉市"
		city["SJU"]="聖胡安"; city["KIN"]="京斯敦"; city["SDQ"]="聖多明哥"; city["STI"]="聖地牙哥(多)"
		city["BGI"]="布里奇敦"
		# Europe
		city["LHR"]="倫敦"; city["MAN"]="曼徹斯特"; city["DUB"]="都柏林"; city["AMS"]="阿姆斯特丹"
		city["BRU"]="布魯塞爾"; city["LUX"]="盧森堡"; city["CDG"]="巴黎"; city["LYS"]="里昂"
		city["MRS"]="馬賽"; city["BOD"]="波爾多"; city["FRA"]="法蘭克福"; city["MUC"]="慕尼黑"
		city["DUS"]="杜塞道夫"; city["TXL"]="柏林"; city["HAM"]="漢堡"; city["STR"]="斯圖加特"
		city["ZRH"]="蘇黎世"; city["GVA"]="日內瓦"; city["VIE"]="維也納"; city["BTS"]="布拉提斯拉瓦"
		city["PRG"]="布拉格"; city["WAW"]="華沙"; city["WRO"]="弗羅茨瓦夫"; city["BUD"]="布達佩斯"
		city["OTP"]="布加勒斯特"; city["SOF"]="索菲亞"; city["BEG"]="貝爾格萊德"; city["ZAG"]="薩格勒布"
		city["LJU"]="盧比安納"; city["SKP"]="斯科普里"; city["TIA"]="地拉那"; city["PRN"]="普里斯提納"
		city["ATH"]="雅典"; city["SKG"]="塞薩洛尼基"; city["MAD"]="馬德里"; city["BCN"]="巴塞隆納"
		city["LIS"]="里斯本"; city["MXP"]="米蘭"; city["FCO"]="羅馬"; city["PMO"]="巴勒莫"
		city["MLA"]="瓦萊塔"; city["LCA"]="尼科西亞"; city["CPH"]="哥本哈根"; city["ARN"]="斯德哥爾摩"
		city["GOT"]="哥德堡"; city["OSL"]="奧斯陸"; city["HEL"]="赫爾辛基"; city["KEF"]="雷克雅維克"
		city["TLL"]="塔林"; city["RIX"]="里加"; city["VNO"]="維爾紐斯"; city["KBP"]="基輔"
		city["KIV"]="基希涅夫"; city["IST"]="伊斯坦堡"; city["ADB"]="伊茲密爾"; city["TBS"]="第比利斯"
		city["ALA"]="阿拉木圖"; city["AKX"]="阿克托貝"; city["DME"]="莫斯科"; city["LED"]="聖彼得堡"
		city["MSQ"]="明斯克"
		# Latin America & Caribbean
		city["GRU"]="聖保羅"; city["GIG"]="里約熱內盧"; city["VCP"]="坎皮納斯"; city["BSB"]="巴西利亞"
		city["CNF"]="貝洛奧里藏特"; city["CWB"]="庫里提巴"; city["POA"]="阿雷格里港"; city["FLN"]="弗洛里亞諾波利斯"
		city["FOR"]="福塔雷薩"; city["REC"]="勒西菲"; city["SSA"]="薩爾瓦多"; city["BEL"]="貝倫"
		city["MAO"]="馬瑙斯"; city["GYN"]="戈亞尼亞"; city["VIX"]="維多利亞"; city["CGB"]="庫亞巴"
		city["PMW"]="帕爾馬斯"; city["UDI"]="烏貝蘭迪亞"; city["RAO"]="里貝朗普雷圖"; city["SJP"]="聖若澤杜里奧普雷圖"
		city["SJK"]="聖若澤杜斯坎普斯"; city["SOD"]="索羅卡巴"; city["QWJ"]="亞美利加納"; city["ARU"]="阿拉薩圖巴"
		city["CFC"]="卡薩多爾"; city["XAP"]="沙佩科"; city["JOI"]="若因維利"; city["NVT"]="廷博"
		city["JDO"]="北茹阿澤魯"; city["CAW"]="坎普斯"; city["EZE"]="布宜諾斯艾利斯"; city["COR"]="哥多華"
		city["NQN"]="內烏肯"; city["SCL"]="聖地牙哥(智)"; city["ARI"]="阿里卡"; city["ASU"]="亞松森"
		city["BOG"]="波哥大"; city["MDE"]="麥德林"; city["CLO"]="卡利"; city["BAQ"]="巴蘭基亞"
		city["LIM"]="利馬"; city["UIO"]="基多"; city["GYE"]="瓜亞基爾"; city["LPB"]="拉巴斯"
		city["PTY"]="巴拿馬城"; city["SJO"]="聖荷西(哥)"; city["TGU"]="德古西加巴"; city["SAP"]="聖佩德羅蘇拉"
		city["GEO"]="喬治敦"; city["PBM"]="帕拉馬里博"; city["POS"]="西班牙港"; city["GND"]="聖喬治"
		# Middle East & Africa
		city["DXB"]="杜拜"; city["DOH"]="杜哈"; city["BAH"]="麥納瑪"; city["KWI"]="科威特城"
		city["MCT"]="馬斯喀特"; city["DMM"]="達曼"; city["RUH"]="利雅德"; city["JED"]="吉達"
		city["AMM"]="安曼"; city["BEY"]="貝魯特"; city["TLV"]="特拉維夫"; city["HFA"]="海法"
		city["ZDM"]="拉馬拉"; city["BGW"]="巴格達"; city["BSR"]="巴斯拉"; city["EBL"]="艾比爾"
		city["ISU"]="蘇萊曼尼亞"; city["NJF"]="納傑夫"; city["XNH"]="納西里耶"; city["GYD"]="巴庫"
		city["LLK"]="阿斯塔拉"; city["EVN"]="葉里溫"; city["JNB"]="約翰尼斯堡"; city["CPT"]="開普敦"
		city["DUR"]="德班"; city["GBE"]="嘉柏隆里"; city["WDH"]="溫荷克"; city["HRE"]="哈拉雷"
		city["MPM"]="馬布多"; city["LUN"]="路沙卡"; city["LLW"]="里朗威"; city["TNR"]="安塔那那利佛"
		city["MRU"]="路易港"; city["RUN"]="聖但尼"; city["NBO"]="奈洛比"; city["MBA"]="蒙巴薩"
		city["DAR"]="三蘭港"; city["KGL"]="吉佳利"; city["EBB"]="坎帕拉"; city["ADD"]="阿迪斯阿貝巴"
		city["JIB"]="吉布地"; city["CAI"]="開羅"; city["ALG"]="阿爾及爾"; city["ORN"]="瓦赫蘭"
		city["AAE"]="安納巴"; city["CZL"]="君士坦丁"; city["TUN"]="突尼斯"; city["ACC"]="阿克拉"
		city["LOS"]="拉哥斯"; city["DKR"]="達卡"; city["ABJ"]="阿比讓"; city["ASK"]="雅穆蘇克羅"
		city["OUA"]="瓦加杜古"; city["DLA"]="杜阿拉"; city["FIH"]="金夏沙"; city["LAD"]="羅安達"
		# Oceania
		city["SYD"]="雪梨"; city["MEL"]="墨爾本"; city["BNE"]="布里斯本"; city["PER"]="伯斯"
		city["ADL"]="阿德萊德"; city["CBR"]="坎培拉"; city["HBA"]="荷巴特"; city["AKL"]="奧克蘭"
		city["CHC"]="基督城"; city["SUV"]="蘇瓦"; city["PPT"]="大溪地"; city["NOU"]="努美阿"
	}
	NR == 1 { next }
	{
		gsub(/\r/, "", $0)
		ip = $1; gsub(/^[[:space:]]+|[[:space:]]+$/, "", ip)
		if (ip == "" || (ip !~ /^([0-9]{1,3}\.){3}[0-9]{1,3}$/ && ip !~ /^[0-9A-Fa-f:]+$/)) next
		loss = $4; gsub(/^[[:space:]]+|[[:space:]]+$/, "", loss)
		lat = $5 + 0
		spd = $6 + 0
		colo = $7; gsub(/^[[:space:]]+|[[:space:]]+$/, "", colo)
		if (spd > 0) nonzero++
		raw_cnt++
		raw_ip[raw_cnt] = ip
		raw_loss[raw_cnt] = loss
		raw_lat[raw_cnt] = lat
		raw_spd[raw_cnt] = spd
		raw_colo[raw_cnt] = colo
	}
	END {
		n = 0
		for (i = 1; i <= raw_cnt; i++) {
			if (fz == "1" && nonzero > 0 && raw_spd[i] <= 0) continue
			n++
			r_ip[n] = raw_ip[i]
			r_loss[n] = raw_loss[i]
			r_lat[n] = raw_lat[i]
			r_spd[n] = raw_spd[i]
			r_colo[n] = raw_colo[i]
		}

		# Pure AWK Shell Sort: speed descending, latency ascending
		for (gap = int(n / 2); gap > 0; gap = int(gap / 2)) {
			for (i = gap + 1; i <= n; i++) {
				t_ip = r_ip[i]; t_loss = r_loss[i]; t_lat = r_lat[i]; t_spd = r_spd[i]; t_colo = r_colo[i]
				for (j = i; j > gap; j -= gap) {
					p_spd = r_spd[j - gap]; p_lat = r_lat[j - gap]
					if (p_spd < t_spd || (p_spd == t_spd && p_lat > t_lat)) {
						r_ip[j] = r_ip[j - gap]; r_loss[j] = r_loss[j - gap]; r_lat[j] = r_lat[j - gap]
						r_spd[j] = r_spd[j - gap]; r_colo[j] = r_colo[j - gap]
					} else {
						break
					}
				}
				r_ip[j] = t_ip; r_loss[j] = t_loss; r_lat[j] = t_lat; r_spd[j] = t_spd; r_colo[j] = t_colo
			}
		}

		limit = (n < max_n) ? n : max_n
		for (k = 1; k <= limit; k++) {
			c_up = toupper(r_colo[k])
			if (c_up != "" && c_up != "N/A" && c_up != "CURL") {
				c_fmt = (c_up in city) ? (c_up "(" city[c_up] ")") : c_up
			} else {
				c_fmt = r_colo[k]
			}
			printf "%d|%s|%s|%.2f|%.2f|%s\n", k, r_ip[k], r_loss[k], r_lat[k], r_spd[k], c_fmt
		}
	}' "$raw_csv" > "$clean_rows"

	local valid_count
	valid_count="$(wc -l < "$clean_rows" 2>/dev/null || echo 0)"
	if [ "$valid_count" -eq 0 ]; then
		rm -f "$clean_rows"
		return 1
	fi

	if awk -F'|' '($4 + 0) < 1.0 { found=1 } END { exit (found ? 0 : 1) }' "$clean_rows"; then
		cfip_log WARN "Detected sub-1ms latency; traffic may still be hitting local proxy (e.g. honk/dae requires pname rule)"
	fi

	case "$out_format" in
		csv)
			printf 'rank,ip,loss,latency_ms,speed_mbs,colo\n' > "$out_txt"
			awk -F'|' '{printf "%s,%s,%s,%s,%s,%s\n", $1, $2, $3, $4, $5, $6}' "$clean_rows" >> "$out_txt"
			;;
		ip_comment)
			awk -F'|' '{
				lat_int = sprintf("%.0f", $4 + 0)
				if ($6 != "" && $6 != "N/A" && $6 != "CURL") {
					printf "%s#%s:%sms | %s MB/s\n", $2, $6, lat_int, $5
				} else {
					printf "%s#%sms | %s MB/s\n", $2, lat_int, $5
				}
			}' "$clean_rows" > "$out_txt"
			;;
		ip_only|*)
			awk -F'|' '{print $2}' "$clean_rows" > "$out_txt"
			;;
	esac

	# shellcheck disable=SC1091
	. /usr/share/libubox/jshn.sh
	json_init
	json_add_string "updated_at" "$(date '+%Y-%m-%d %H:%M:%S' 2>/dev/null || echo '')"
	json_add_int "count" "$valid_count"
	json_add_array "items"
	while IFS='|' read -r rank ip loss lat spd colo; do
		json_add_object ""
		json_add_int "rank" "$rank"
		json_add_string "ip" "$ip"
		json_add_string "loss" "$loss"
		json_add_string "latency_ms" "$lat"
		json_add_string "speed_mbs" "$spd"
		json_add_string "colo" "$colo"
		json_close_object
	done < "$clean_rows"
	json_close_array
	json_dump > "$out_json"

	rm -f "$clean_rows"
	return 0
}

cfip_run_probe() {
	local source_file="$1"
	local out_txt="$2"
	local out_json="$3"

	local probe_mode cfst_bin threads min_latency max_latency min_speed filter_zero speed_url top_n out_format
	local direct_connect direct_nft wan_dev httping colo_mode cfcolo verify_domain verify_ws auto_expand pass2_delay auto_save auto_switch has_verify
	probe_mode="$(cfip_uci_get probe_mode 'auto')"
	cfst_bin="$(cfip_uci_get cfst_bin '/usr/bin/cfst')"
	threads="$(cfip_uci_get threads '200')"
	min_latency="$(cfip_uci_get min_latency '1')"
	max_latency="$(cfip_uci_get max_latency '250')"
	min_speed="$(cfip_uci_get min_speed '0')"
	filter_zero="$(cfip_uci_get filter_zero_speed '1')"
	speed_url="$(cfip_get_speed_url)"
	top_n="$(cfip_uci_get top_n '10')"
	out_format="$(cfip_uci_get output_format 'ip_only')"
	direct_connect="$(cfip_uci_get direct_connect '1')"
	direct_nft="$(cfip_uci_get direct_nft_bypass '1')"
	httping="$(cfip_uci_get httping '0')"
	colo_mode="$(cfip_uci_get colo_mode 'blacklist')"
	cfcolo="$(cfip_sanitize_cfcolo "$(cfip_uci_get cfcolo '')")"
	verify_domain="$(cfip_uci_get verify_domain '')"
	verify_ws="$(cfip_uci_get verify_ws '1')"
	auto_expand="$(cfip_uci_get auto_expand_24 '1')"
	pass2_delay="$(cfip_sanitize_delay "$(cfip_uci_get pass2_delay '15')" 15)"
	auto_save="$(cfip_uci_get auto_save_24 '0')"
	auto_switch="$(cfip_uci_get auto_switch_speed_url '1')"
	wan_dev=""
	has_verify=0
	[ -n "$verify_domain" ] && has_verify=1

	if [ "$direct_connect" = "1" ]; then
		wan_dev="$(cfip_detect_wan_dev)"
		cfip_log INFO "Direct connect enabled (wan_dev=${wan_dev:-none}, nft_bypass=$direct_nft)"
		cfip_direct_enter "$direct_nft"
	fi

	local raw_csv="${CFIP_RUN_DIR}/probe_raw.$$.csv"
	local raw_csv2="${CFIP_RUN_DIR}/probe_raw2.$$.csv"
	local pass1_src="${CFIP_RUN_DIR}/pass1_src.$$.txt"
	local retry_src="${CFIP_RUN_DIR}/retry_src.$$.txt"
	local debug_out="${CFIP_RUN_DIR}/cfst_dbg.$$.log"
	local ok=1 used_cfst=0 pass1_dd=0 pass1_domain_verified=0 pass1_domain_rejected=0
	local pass2_failed=0 pass2_merged=0 pass3_dn="$top_n"

	cfip_pre_expand_saved_24 "$source_file" "$pass1_src" 0
	cp "$pass1_src" "$retry_src"

	# === Pass 1: Latency / HTTPing / Colo probe via official CF endpoint (0 speed_url hits) ===
	case "$probe_mode" in
		cfst)
			if [ -x "$cfst_bin" ]; then
				used_cfst=1
				pass1_dd=1
				if cfip_probe_cfst "$pass1_src" "$raw_csv" "$cfst_bin" "$threads" "$min_latency" "$max_latency" "$min_speed" "$speed_url" "$top_n" "$httping" "$cfcolo" "$has_verify" 1 "$colo_mode"; then
					ok=0
				else
					cfip_log ERROR "Pass 1 CloudflareST scan produced 0 matches"
				fi
			else
				cfip_log ERROR "cfst binary not found or not executable: $cfst_bin"
				ok=1
			fi
			;;
		curl)
			cfip_probe_curl "$source_file" "$raw_csv" "$min_latency" "$max_latency" "$min_speed" "$speed_url" "$top_n" "$direct_connect" "$wan_dev" "$cfcolo" "$colo_mode" && ok=0
			;;
		auto|*)
			if [ -x "$cfst_bin" ]; then
				used_cfst=1
				pass1_dd=1
				if cfip_probe_cfst "$pass1_src" "$raw_csv" "$cfst_bin" "$threads" "$min_latency" "$max_latency" "$min_speed" "$speed_url" "$top_n" "$httping" "$cfcolo" "$has_verify" 1 "$colo_mode"; then
					ok=0
				else
					cfip_log ERROR "Pass 1 CloudflareST scan produced 0 matches"
				fi
			else
				cfip_log WARN "cfst not found at $cfst_bin, falling back to built-in curl probe"
				cfip_probe_curl "$source_file" "$raw_csv" "$min_latency" "$max_latency" "$min_speed" "$speed_url" "$top_n" "$direct_connect" "$wan_dev" "$cfcolo" "$colo_mode" && ok=0
			fi
			;;
	esac
	rm -f "$pass1_src"

	if [ -f "${CFIP_RUN_DIR}/stop_requested" ]; then
		rm -f "$retry_src" "$raw_csv" "$raw_csv2" "$debug_out"
		[ "$direct_connect" = "1" ] && cfip_direct_leave
		return 1
	fi

	# === Separated Probe (optional /24 expansion) -> Targeted Download on lowest-latency candidates ===
	if [ "$ok" -eq 0 ] && [ "$used_cfst" = "1" ] && [ "$pass1_dd" = "1" ]; then
		local target_dn dl_ready=0
		target_dn="$(cfip_calc_test_dn "$top_n" "$has_verify")"

		if [ "$auto_expand" = "1" ]; then
			if [ "$has_verify" = "1" ]; then
				cfip_dedup_by_24 "$raw_csv"
				cfip_log INFO "Pass 1: running domain/WS pre-filter across $(cfip_count_csv_rows "$raw_csv" 0) unique /24 subnets (ws_upgrade=$verify_ws)"
				if cfip_verify_domain_csv "$raw_csv" "$verify_domain" "$verify_ws" "$top_n" "$direct_connect" "$wan_dev" 0 0 0; then
					pass1_domain_verified=1
				else
					cfip_log ERROR "All Pass 1 candidates rejected by custom domain verification ($verify_domain)"
					pass1_domain_rejected=1
					ok=1
				fi
			fi

			if [ "$ok" -eq 0 ] && [ ! -f "${CFIP_RUN_DIR}/stop_requested" ]; then
				local pass1_cnt
				pass1_cnt="$(cfip_count_csv_rows "$raw_csv" 0)"
				if [ "$pass1_cnt" -gt 0 ]; then
					local expand_src="${CFIP_RUN_DIR}/expand24.$$.txt"
					if ! cfip_expand_subnets_24 "$raw_csv" "$expand_src" 0; then
						cp "$source_file" "$expand_src"
					fi

					local exp_total
					exp_total="$(wc -l < "$expand_src" 2>/dev/null || echo 0)"
					cfip_log INFO "Pass 1 kept $pass1_cnt verified subnets ($exp_total expanded IPs)"

					if [ "$pass2_delay" -gt 0 ]; then
						cfip_log INFO "Cooldown: waiting ${pass2_delay}s before Pass 2 depth scan to avoid rate-limiting"
						sleep "$pass2_delay"
					fi

					if [ -f "${CFIP_RUN_DIR}/stop_requested" ]; then
						rm -f "$expand_src" "$retry_src" "$raw_csv" "$raw_csv2" "$debug_out"
						[ "$direct_connect" = "1" ] && cfip_direct_leave
						return 1
					fi

					cfip_log INFO "Pass 2: scanning all $exp_total expanded IPs with CloudflareST HTTPing & colo filter via official 0-byte trace (speed_url requests = 0)"
					: > "$debug_out"
					cfip_probe_cfst "$expand_src" "$raw_csv2" "$cfst_bin" "$threads" "$min_latency" "$max_latency" 0 "$CFIP_HTTPING_PROBE_URL" 0 1 "$cfcolo" 0 1 "$colo_mode" "$debug_out" || true

					local p2_cnt
					p2_cnt="$(cfip_count_csv_rows "$raw_csv2" 0)"
					if [ "$p2_cnt" -gt 0 ]; then
						[ "$p2_cnt" -lt "$target_dn" ] && target_dn="$p2_cnt"
						pass3_dn="$target_dn"
						cfip_log INFO "Pass 2 finished: $p2_cnt verified IPs passed colo & latency filters. Selecting top $target_dn lowest-latency candidates for Pass 3 download test."
						dl_ready=1
					else
						cfip_log ERROR "Pass 2 depth scan produced 0 valid IPs matching colo/HTTPing criteria"
						pass2_failed=1
						ok=1
					fi
					rm -f "$expand_src"
				else
					pass2_failed=1
					ok=1
				fi
			fi
		else
			# auto_expand_24=0: separated 2-Pass mode (Pass 1 latency/colo/WS on CF endpoints -> Pass 2 targeted download on lowest-latency Top candidates)
			if [ "$has_verify" = "1" ]; then
				cfip_log INFO "Pass 1: running domain/WS pre-filter (target_keep=$target_dn, ws_upgrade=$verify_ws) before download test"
				if cfip_verify_domain_csv "$raw_csv" "$verify_domain" "$verify_ws" "$top_n" "$direct_connect" "$wan_dev" 0 "$target_dn" 0; then
					pass1_domain_verified=1
				else
					cfip_log ERROR "All Pass 1 candidates rejected by custom domain verification ($verify_domain)"
					pass1_domain_rejected=1
					ok=1
				fi
			fi

			if [ "$ok" -eq 0 ] && [ ! -f "${CFIP_RUN_DIR}/stop_requested" ]; then
				local p1_ready_cnt
				p1_ready_cnt="$(cfip_count_csv_rows "$raw_csv" 0)"
				if [ "$p1_ready_cnt" -gt 0 ]; then
					cp "$raw_csv" "$raw_csv2"
					[ "$p1_ready_cnt" -lt "$target_dn" ] && target_dn="$p1_ready_cnt"
					pass3_dn="$target_dn"
					cfip_log INFO "Pass 1 finished (/24 expansion disabled): $p1_ready_cnt verified IPs ready. Selecting top $target_dn lowest-latency candidates for Pass 2 download test."
					dl_ready=1
				else
					pass2_failed=1
					ok=1
				fi
			fi
		fi

		if [ "$dl_ready" -eq 1 ] && [ "$ok" -eq 0 ] && [ ! -f "${CFIP_RUN_DIR}/stop_requested" ]; then
			local pass3_src="${CFIP_RUN_DIR}/pass3_src.$$.txt"
			local raw_csv3="${CFIP_RUN_DIR}/probe_raw3.$$.csv"
			local dl_pass_label="Pass 3"
			[ "$auto_expand" != "1" ] && dl_pass_label="Pass 2"

			if [ "$target_dn" -gt 0 ] && cfip_extract_top_candidates "$raw_csv2" "$pass3_src" "$target_dn"; then
				cp "$pass3_src" "$retry_src"

				if [ "$pass2_delay" -gt 0 ]; then
					cfip_log INFO "Cooldown: waiting ${pass2_delay}s before ${dl_pass_label} download test to avoid rate-limiting"
					sleep "$pass2_delay"
				fi

				if [ -f "${CFIP_RUN_DIR}/stop_requested" ]; then
					rm -f "$raw_csv2" "$pass3_src" "$retry_src" "$raw_csv" "$debug_out"
					[ "$direct_connect" = "1" ] && cfip_direct_leave
					return 1
				fi

				cfip_log INFO "${dl_pass_label}: executing targeted download speed test on $(wc -l < "$pass3_src") candidates using $speed_url"
				: > "$debug_out"
				if cfip_probe_cfst "$pass3_src" "$raw_csv3" "$cfst_bin" "$threads" "$min_latency" "$max_latency" "$min_speed" "$speed_url" "$target_dn" 0 "" "$has_verify" 0 "$colo_mode" "$debug_out" "$target_dn"; then
					cfip_merge_pass2_pass3 "$raw_csv2" "$raw_csv3" "$raw_csv"
					pass2_merged=1
					local p3_tot p3_ok
					p3_tot="$(cfip_count_csv_rows "$raw_csv" 0)"
					p3_ok="$(cfip_count_csv_rows "$raw_csv" 1)"
					cfip_log INFO "${dl_pass_label} finished: total_download_slots=$p3_tot, speed_ok_rows=$p3_ok (speed_url quota preserved)"
					if [ "$p3_ok" -eq 0 ] && [ -s "$debug_out" ]; then
						local dbg_msg
						dbg_msg="$(tr '\n' ' ' < "$debug_out" | sed 's/[[:space:]][[:space:]]*/ /g')"
						cfip_log WARN "cfst debug details: $dbg_msg"
					fi
				else
					cfip_log ERROR "${dl_pass_label} download test produced 0 valid results"
					ok=1
				fi
				rm -f "$raw_csv3" "$pass3_src"
			else
				cfip_log ERROR "Probe phase produced 0 candidates for download test"
				pass2_failed=1
				ok=1
			fi
		fi
	fi

	# Smart cross-host fallback speed_url retry for failed download slots within targeted budget
	if [ "$used_cfst" = "1" ] && [ "$auto_switch" = "1" ] && [ "$pass1_domain_rejected" = "0" ] && [ "$pass2_failed" = "0" ] && [ ! -f "${CFIP_RUN_DIR}/stop_requested" ]; then
		local tried_urls="$speed_url"
		local target_dn
		target_dn="$(cfip_calc_test_dn "$top_n" "$has_verify")"
		local retry_round=0
		local url_probes=0
		while [ "$retry_round" -lt 3 ] && [ "$url_probes" -lt 6 ]; do
			[ -f "${CFIP_RUN_DIR}/stop_requested" ] && break
			local need_full_retry=0
			local deficit=0
			if [ "$ok" -ne 0 ] || [ ! -s "$raw_csv" ] || [ "$(cfip_count_csv_rows "$raw_csv" 0)" -eq 0 ]; then
				need_full_retry=1
			else
				local tot_now ok_now effective_dn
				tot_now="$(cfip_count_csv_rows "$raw_csv" 0)"
				ok_now="$(cfip_count_csv_rows "$raw_csv" 1)"
				effective_dn="$target_dn"
				[ "$tot_now" -lt "$effective_dn" ] && effective_dn="$tot_now"
				deficit=$((effective_dn - ok_now))
				if [ "$deficit" -le 0 ]; then
					break
				fi
			fi

			local alt_url
			alt_url="$(cfip_pick_fallback_speed_url "$tried_urls" || true)"
			[ -z "$alt_url" ] && break
			tried_urls="${tried_urls}|${alt_url}"
			url_probes=$((url_probes + 1))

			local probe_ip="" probe_trusted=0
			if [ "$need_full_retry" -eq 0 ] && [ -s "$raw_csv" ]; then
				probe_ip="$(awk -F',' 'NR>1{gsub(/\r|^[[:space:]]+|[[:space:]]+$/,"",$1); if($1!="" && ($6+0)>0){print $1; exit}}' "$raw_csv")"
				[ -n "$probe_ip" ] && probe_trusted=1
			fi
			if ! cfip_check_speed_url_alive "$alt_url" "$probe_ip" "$probe_trusted" "$direct_connect" "$wan_dev"; then
				continue
			fi

			retry_round=$((retry_round + 1))

			local retry_csv="${CFIP_RUN_DIR}/probe_retry.$$.csv"
			local zero_ips="${CFIP_RUN_DIR}/zero_ips.$$.txt"
			local merged_csv="${CFIP_RUN_DIR}/probe_merged.$$.csv"
			: > "$debug_out"

			if [ "$need_full_retry" -eq 1 ]; then
				[ -s "$retry_src" ] || break
				cfip_log WARN "Speed test failed or hit quota; smart retry (#$retry_round) with alternate provider URL: $alt_url"
				if [ "$pass1_dd" = "1" ] && [ -s "$raw_csv2" ]; then
					if cfip_probe_cfst "$retry_src" "$retry_csv" "$cfst_bin" "$threads" "$min_latency" "$max_latency" "$min_speed" "$alt_url" "$pass3_dn" 0 "" "$has_verify" 0 "$colo_mode" "$debug_out" "$pass3_dn"; then
						cfip_merge_pass2_pass3 "$raw_csv2" "$retry_csv" "$raw_csv"
						pass2_merged=1
						ok=0
						cfip_log INFO "Smart fallback scan #$retry_round finished: total_rows=$(cfip_count_csv_rows "$raw_csv" 0), speed_ok_rows=$(cfip_count_csv_rows "$raw_csv" 1)"
					fi
				else
					if cfip_probe_cfst "$retry_src" "$retry_csv" "$cfst_bin" "$threads" "$min_latency" "$max_latency" "$min_speed" "$alt_url" "$top_n" "$httping" "$cfcolo" "$has_verify" 0 "$colo_mode" "$debug_out"; then
						mv "$retry_csv" "$raw_csv"
						ok=0
						cfip_log INFO "Smart fallback scan #$retry_round finished: total_rows=$(cfip_count_csv_rows "$raw_csv" 0), speed_ok_rows=$(cfip_count_csv_rows "$raw_csv" 1)"
					fi
				fi
			else
				if cfip_extract_zero_speed_ips "$raw_csv" "$zero_ips" "$deficit"; then
					local z_lines
					z_lines="$(wc -l < "$zero_ips" 2>/dev/null || echo 0)"
					cfip_log WARN "Detected $z_lines failed download slots (deficit=$deficit of target -dn $target_dn); smart re-test (#$retry_round) with alternate provider URL: $alt_url"
					local r_httping="$httping" r_colo="$cfcolo"
					if [ "$pass2_merged" = "1" ]; then
						r_httping=0
						r_colo=""
					fi
					if cfip_probe_cfst "$zero_ips" "$retry_csv" "$cfst_bin" "$threads" "$min_latency" "$max_latency" "$min_speed" "$alt_url" "$z_lines" "$r_httping" "$r_colo" "$has_verify" 0 "$colo_mode" "$debug_out" "$z_lines"; then
						cfip_merge_prefer_nonzero "$raw_csv" "$retry_csv" "$merged_csv"
						if [ "$pass2_merged" = "1" ] && [ -s "$raw_csv2" ]; then
							cfip_merge_pass2_pass3 "$raw_csv2" "$merged_csv" "$raw_csv"
							rm -f "$merged_csv"
						else
							mv "$merged_csv" "$raw_csv"
						fi
						cfip_log INFO "Smart fallback retry #$retry_round merged: speed_ok_rows=$(cfip_count_csv_rows "$raw_csv" 1)"
					fi
				else
					rm -f "$zero_ips"
					break
				fi
			fi

			rm -f "$retry_csv" "$zero_ips" "$merged_csv"
		done
	fi
	rm -f "$retry_src" "$raw_csv2"

	if [ -f "${CFIP_RUN_DIR}/stop_requested" ]; then
		rm -f "$raw_csv" "$debug_out"
		[ "$direct_connect" = "1" ] && cfip_direct_leave
		return 1
	fi

	# Post-download colo enforcement
	if [ "$ok" -eq 0 ] && [ "$used_cfst" = "1" ] && [ -n "$cfcolo" ]; then
		cfip_filter_csv_by_colo "$raw_csv" "$cfcolo" "$colo_mode"
	fi

	if [ "$ok" -eq 0 ] && [ "$filter_zero" = "1" ]; then
		local nonzero_cnt
		nonzero_cnt="$(cfip_count_csv_rows "$raw_csv" 1)"
		if [ "$nonzero_cnt" -eq 0 ]; then
			cfip_log ERROR "All $(cfip_count_csv_rows "$raw_csv" 0) candidates failed download speed test even after smart fallback URL retries"
			ok=1
		fi
	fi

	if [ "$ok" -eq 0 ] && [ "$has_verify" = "1" ]; then
		if [ "$pass1_domain_verified" = "1" ]; then
			cfip_log INFO "Skipping redundant post-download domain check (candidates already verified during probe stage)"
		else
			if ! cfip_verify_domain_csv "$raw_csv" "$verify_domain" "$verify_ws" "$top_n" "$direct_connect" "$wan_dev" "$filter_zero" 0 0; then
				cfip_log ERROR "All candidates rejected by custom domain verification ($verify_domain)"
				ok=1
			fi
		fi
	fi

	if [ "$direct_connect" = "1" ]; then
		cfip_direct_leave
	fi

	if [ "$ok" -ne 0 ]; then
		rm -f "$raw_csv" "$debug_out"
		return 1
	fi

	cfip_format_results "$raw_csv" "$top_n" "$out_format" "$out_txt" "$out_json" "$filter_zero"
	local fmt_rc=$?
	rm -f "$raw_csv" "$debug_out"

	if [ "$fmt_rc" -eq 0 ] && [ "$auto_save" = "1" ]; then
		cfip_save_discovered_subnets "$out_json" 0
	fi

	return "$fmt_rc"
}
