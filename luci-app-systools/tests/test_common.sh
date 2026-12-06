#!/bin/bash
# systools-common.sh 公共函数单元测试
# 用法：bash tests/test_common.sh

# 加载公共库
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
. "$SCRIPT_DIR/../root/usr/libexec/systools/systools-common.sh"

PASS=0
FAIL=0
TOTAL=0

# 测试辅助函数
assert_true() {
    local desc="$1"
    shift
    TOTAL=$((TOTAL + 1))
    if "$@" >/dev/null 2>&1; then
        echo "  ✓ PASS: $desc"
        PASS=$((PASS + 1))
    else
        echo "  ✗ FAIL: $desc"
        FAIL=$((FAIL + 1))
    fi
}

assert_false() {
    local desc="$1"
    shift
    TOTAL=$((TOTAL + 1))
    if ! "$@" >/dev/null 2>&1; then
        echo "  ✓ PASS: $desc"
        PASS=$((PASS + 1))
    else
        echo "  ✗ FAIL: $desc"
        FAIL=$((FAIL + 1))
    fi
}


assert_eq() {
    local desc="$1" want="$2" got="$3"
    TOTAL=$((TOTAL + 1))
    if [ "$want" = "$got" ]; then
        echo "  ✓ PASS: $desc"
        PASS=$((PASS + 1))
    else
        echo "  ✗ FAIL: $desc (期望 $want，实际 $got)"
        FAIL=$((FAIL + 1))
    fi
}

echo "========================================"
echo "  systools-common.sh 单元测试"
echo "========================================"

# ========== is_valid_ip 测试 ==========
echo ""
echo "--- is_valid_ip ---"

# 合法IP
assert_true "正常IP 192.168.1.1" is_valid_ip "192.168.1.1"
assert_true "全0IP 0.0.0.0" is_valid_ip "0.0.0.0"
assert_true "全255IP 255.255.255.255" is_valid_ip "255.255.255.255"
assert_true "127.0.0.1" is_valid_ip "127.0.0.1"

# 非法IP
assert_false "空字符串" is_valid_ip ""
assert_false "三段IP 192.168.1" is_valid_ip "192.168.1"
assert_false "五段IP 1.2.3.4.5" is_valid_ip "1.2.3.4.5"
assert_false "超255 256.1.1.1" is_valid_ip "256.1.1.1"
assert_false "字母 abc.def.ghi.jkl" is_valid_ip "abc.def.ghi.jkl"
assert_false "带空格 192.168.1. 1" is_valid_ip "192.168.1. 1"

# ========== is_valid_port 测试 ==========
echo ""
echo "--- is_valid_port ---"

# 合法端口
assert_true "最小端口 1" is_valid_port "1"
assert_true "常用端口 80" is_valid_port "80"
assert_true "常用端口 8123" is_valid_port "8123"
assert_true "最大端口 65535" is_valid_port "65535"

# 非法端口
assert_false "端口0" is_valid_port "0"
assert_false "端口65536" is_valid_port "65536"
assert_false "负数 -1" is_valid_port "-1"
assert_false "字母 abc" is_valid_port "abc"
assert_false "空字符串" is_valid_port ""

# ========== is_valid_mac 测试 ==========
echo ""
echo "--- is_valid_mac ---"

# 合法MAC
assert_true "小写MAC" is_valid_mac "aa:bb:cc:dd:ee:ff"
assert_true "大写MAC" is_valid_mac "AA:BB:CC:DD:EE:FF"
assert_true "混合大小写" is_valid_mac "Aa:Bb:Cc:Dd:Ee:Ff"
assert_true "全0 MAC" is_valid_mac "00:00:00:00:00:00"

# 非法MAC
assert_false "5段MAC" is_valid_mac "aa:bb:cc:dd:ee"
assert_false "7段MAC" is_valid_mac "aa:bb:cc:dd:ee:ff:00"
assert_false "短地址" is_valid_mac "a:b:c:d:e:f"
assert_false "横杠分隔" is_valid_mac "aa-bb-cc-dd-ee-ff"
assert_false "字母超范围" is_valid_mac "gg:hh:ii:jj:kk:ll"
assert_false "空字符串" is_valid_mac ""

# ========== command_exists 测试 ==========
echo ""
echo "--- command_exists ---"

assert_true "存在的命令 ls" command_exists "ls"
assert_true "存在的命令 bash" command_exists "bash"
assert_false "不存在的命令" command_exists "nonexistent_cmd_xyz"

# ========== 日志函数测试 ==========
echo ""
echo "--- log functions (仅验证不报错) ---"

# 验证日志函数能正常执行不报错
assert_true "log_info 正常执行" log_info "test info message"
assert_true "log_warn 正常执行" log_warn "test warn message"
assert_true "log_error 正常执行" log_error "test error message"


# ========== IP 数学 ==========
echo ""
echo "--- ip_to_int / int_to_ip ---"

assert_eq "192.168.1.1 转整数" "3232235777" "$(ip_to_int 192.168.1.1)"
assert_eq "0.0.0.0 转整数" "0" "$(ip_to_int 0.0.0.0)"
assert_eq "整数回 IP" "192.168.1.1" "$(int_to_ip 3232235777)"
assert_false "非法 IP 转整数" ip_to_int "192.168.1"
assert_false "字母 IP 转整数" ip_to_int "a.b.c.d"

echo ""
echo "--- calc_network / calc_broadcast ---"

assert_eq "192.168.1.77/25 网络号" "192.168.1.0" "$(calc_network 192.168.1.77 255.255.255.128)"
assert_eq "192.168.1.77/25 广播" "192.168.1.127" "$(calc_broadcast 192.168.1.77 255.255.255.128)"
assert_eq "10.0.0.200/24 网络号" "10.0.0.0" "$(calc_network 10.0.0.200 255.255.255.0)"
assert_eq "10.0.0.200/24 广播" "10.0.0.255" "$(calc_broadcast 10.0.0.200 255.255.255.0)"

echo ""
echo "--- calc_usable_hosts ---"

assert_eq "/24 可用主机" "254" "$(calc_usable_hosts 255.255.255.0)"
assert_eq "/25 可用主机" "126" "$(calc_usable_hosts 255.255.255.128)"
assert_eq "/30 可用主机" "2" "$(calc_usable_hosts 255.255.255.252)"
assert_eq "/31 可用主机" "0" "$(calc_usable_hosts 255.255.255.254)"

# ========== IPv6 校验 ==========
echo ""
echo "--- is_valid_ipv6 ---"

assert_true "完整写法" is_valid_ipv6 "2001:0db8:0000:0000:0000:0000:0000:0001"
assert_true "压缩写法" is_valid_ipv6 "2001:db8::1"
assert_true "回环 ::" is_valid_ipv6 "::"
assert_true "回环 ::1" is_valid_ipv6 "::1"
assert_true "链路本地" is_valid_ipv6 "fe80::1"
assert_false "空字符串" is_valid_ipv6 ""
assert_false "IPv4 不算" is_valid_ipv6 "192.168.1.1"
assert_false "非十六进制" is_valid_ipv6 "gggg::1"
assert_false "段过长" is_valid_ipv6 "12345::1"
assert_false "双冒号两次" is_valid_ipv6 "2001::db8::1"

echo ""
echo "--- is_valid_ipv6_prefix ---"

assert_true "/64 前缀" is_valid_ipv6_prefix "2001:db8::/64"
assert_true "/128 前缀" is_valid_ipv6_prefix "::1/128"
assert_false "前缀 129" is_valid_ipv6_prefix "2001:db8::/129"
assert_false "缺长度" is_valid_ipv6_prefix "2001:db8::"
assert_false "地址非法" is_valid_ipv6_prefix "gggg::/64"

# ========== 环境探测 ==========
echo ""
echo "--- get_package_manager ---"

pm="$(get_package_manager)"
# 路由器上只会是 apk/opkg；在普通 Linux 上跑测试时没有 opkg，允许 unknown
case "$pm" in
    apk|opkg|unknown) assert_true "包管理器返回值合法（实际 $pm）" true ;;
    *)                assert_true "包管理器返回值异常（实际 $pm）" false ;;
esac

# ========== 汇总 ==========
echo ""
echo "========================================"
echo "  测试结果: $PASS/$TOTAL 通过，$FAIL 失败"
echo "========================================"

if [ "$FAIL" -gt 0 ]; then
    exit 1
else
    exit 0
fi
