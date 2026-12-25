#!/bin/sh
# devicemanager schedule enforcement (fw4/nft only).
#
# Semantics: the schedule direction follows the ACL column.
#   Allowed + schedule: allowed inside the window, blocked outside.
#   Blocked + schedule: blocked inside the window, allowed outside.
#   No schedule (default): plain ACL behaviour, all day.
# Per weekday rule: full | none | HH:MM-HH:MM (may cross midnight).
# Stored as UCI option sched_<MAC without colons> in section main:
#   '1:full,2:08:00-22:00,3:none,...'  (1=Mon .. 7=Sun)
#
# The init script owns the chain/set definition (fw4 include, seeded
# with the manual blocked list). This loop owns the live set contents
# and re-applies within one cycle after any fw4 reload resets them.

APPLIED_FILE="/tmp/devicemanager.sched_applied"

# minutes since midnight for HH:MM, echo empty on bad input
to_min() {
    _h=${1%%:*}; _m=${1##*:}
    case "$_h" in ''|*[!0-9]*) return ;; esac
    case "$_m" in ''|*[!0-9]*) return ;; esac
    _h=$(echo "$_h" | sed 's/^0*//'); [ -z "$_h" ] && _h=0
    _m=$(echo "$_m" | sed 's/^0*//'); [ -z "$_m" ] && _m=0
    echo $((_h * 60 + _m))
}

# in_window <rule> <now_min> -> 0 yes, 1 no
in_window() {
    case "$1" in
        full) return 0 ;;
        none|'') return 1 ;;
        *-* )
            _s=$(to_min "${1%%-*}"); _e=$(to_min "${1##*-}")
            [ -z "$_s" ] || [ -z "$_e" ] && return 1
            if [ "$_s" -lt "$_e" ]; then
                [ "$2" -ge "$_s" ] && [ "$2" -lt "$_e" ]
            elif [ "$_s" -gt "$_e" ]; then
                # crosses midnight
                [ "$2" -ge "$_s" ] || [ "$2" -lt "$_e" ]
            else
                return 1
            fi
            ;;
        *) return 1 ;;
    esac
}

# rule_for_day <schedule> <dow> -> echo rule (default full)
rule_for_day() {
    _old_ifs=$IFS; IFS=','
    for _part in $1; do
        if [ "${_part%%:*}" = "$2" ]; then
            echo "${_part#*:}"
            IFS=$_old_ifs
            return
        fi
    done
    IFS=$_old_ifs
    echo full
}

compute_desired() {
    _show=$(uci -q show devicemanager 2>/dev/null)
    _manual=$(uci -q get devicemanager.main.blocked_mac 2>/dev/null)
    _dow=$(date +%u 2>/dev/null)
    _now=$(to_min "$(date +%H:%M 2>/dev/null)")
    if [ -z "$_dow" ] || [ -z "$_now" ]; then
        logger -t devicemanager "schedule: date command unsupported, schedule not enforced"
        echo "$_manual"
        return
    fi

    _desired=""
    _seen=""
    # MACs with a schedule
    for _line in $(echo "$_show" | grep "devicemanager\.main\.sched_"); do
        _key=${_line%%=*}; _key=${_key##*sched_}
        _sched=$(echo "${_line#*=}" | sed "s/'//g")
        _mac=$(echo "$_key" | sed 's/../&:/g; s/:$//')
        _seen="$_seen $_mac"
        _is_manual=0
        for _m in $_manual; do
            [ "$_m" = "$_mac" ] && _is_manual=1
        done
        _rule=$(rule_for_day "$_sched" "$_dow")
        if in_window "$_rule" "$_now"; then _in=1; else _in=0; fi
        if [ "$_is_manual" = "1" ]; then
            [ "$_in" = "1" ] && _desired="$_desired $_mac"
        else
            [ "$_in" = "0" ] && _desired="$_desired $_mac"
        fi
    done
    # manual blocked without schedule: always blocked
    for _m in $_manual; do
        case " $_seen " in
            *" $_m "*) ;;
            *) _desired="$_desired $_m" ;;
        esac
    done
    echo $_desired
}

apply_desired() {
    _desired="$1"
    _applied=$(cat "$APPLIED_FILE" 2>/dev/null)
    [ "$_desired" = "$_applied" ] && return 0
    # only act when fw4 table and our set exist
    nft list set inet fw4 devicemanager_blocked >/dev/null 2>&1 || return 0
    {
        echo "flush set inet fw4 devicemanager_blocked"
        for _m in $_desired; do
            echo "add element inet fw4 devicemanager_blocked { $_m }"
        done
    } | nft -f - 2>/dev/null
    if [ $? -eq 0 ]; then
        echo "$_desired" > "$APPLIED_FILE"
        logger -t devicemanager "schedule: blocked set updated: ${_desired:-<empty>}"
    else
        logger -t devicemanager "schedule: nft apply failed"
    fi
}

# one-shot mode for testing: devicemanager-sched.sh once
if [ "$1" = "once" ]; then
    apply_desired "$(compute_desired)"
    exit 0
fi

while true; do
    apply_desired "$(compute_desired)"
    sleep 30
done
