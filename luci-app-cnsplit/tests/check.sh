#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
lib=root/usr/share/cnsplit
test -s "$lib/validate.awk"
check() { printf '%s\n' "$2" | awk -v kind="$1" -f "$lib/validate.awk"; }
bad() { if check "$@" >/dev/null 2>&1; then echo "Accepted: $*"; exit 1; fi; }
test "$(check domain 'ExAmple.COM.')" = example.com
test "$(check domain 'xn--fiqs8s.example')" = xn--fiqs8s.example
test "$(check net '1.2.3.4')" = 1.2.3.4
test "$(check net '192.168.8.0/24')" = 192.168.8.0/24
bad domain 'https://host.com/'
bad domain 'a..com'
bad domain 'one.bad#com'
bad domain '-hi.com'
bad domain '1.1.1.1'
bad net '0.0.0.0/0'
bad net '08.1.1.1'
bad net '1.2.3.256'
bad net '1.1.1.2/24'
bad net '1.1.1.1;'
bad net '1.2.3.4/33'
bad ip '10.0.0.1/32'
bad cn '1.0.0.0/8'
bad cn '1.1.1.1'
bad cn '1.2.3.0/24 extra'
bad cn '1.2.3.0/24'
awk -v kind=cn -f "$lib/validate.awk" "$lib/cn.txt" >/dev/null
echo 'OK: validators and bundled CN prefixes'
