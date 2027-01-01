#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ROUTER_HOST="${ROUTER_HOST:-192.168.1.1}"
ROUTER_USER="${ROUTER_USER:-root}"
ROUTER_PORT="${ROUTER_PORT:-22}"
ACTIVATE_THEME="${ACTIVATE_THEME:-0}"
SKIP_BUILD="${SKIP_BUILD:-0}"

usage() {
  cat <<EOF
Usage: $(basename "$0") [options] [router_host]

Deploy luci-theme-lxinwrt to an OpenWrt / ImmortalWrt router over SSH.
Never stores credentials; uses your SSH key or interactive SSH prompt.

Options:
  -h, --host HOST      Router hostname or IP (default: ${ROUTER_HOST})
  -u, --user USER      SSH username (default: ${ROUTER_USER})
  -p, --port PORT      SSH port (default: ${ROUTER_PORT})
  -a, --activate       Switch active LuCI theme to LxinWrt after deploy
      --skip-build     Skip running the local build before deploying
      --help           Show this help message

Environment variables:
  ROUTER_HOST, ROUTER_USER, ROUTER_PORT, ACTIVATE_THEME=1, SKIP_BUILD=1
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    -h|--host) ROUTER_HOST="$2"; shift 2 ;;
    -u|--user) ROUTER_USER="$2"; shift 2 ;;
    -p|--port) ROUTER_PORT="$2"; shift 2 ;;
    -a|--activate) ACTIVATE_THEME=1; shift ;;
    --skip-build) SKIP_BUILD=1; shift ;;
    --help) usage; exit 0 ;;
    *) ROUTER_HOST="$1"; shift ;;
  esac
done

if [[ "${SKIP_BUILD}" != "1" ]]; then
  echo "==> Building luci-theme-lxinwrt assets..."
  if command -v pnpm >/dev/null 2>&1; then
    (cd "${ROOT_DIR}" && pnpm build)
  else
    (cd "${ROOT_DIR}" && npm run build)
  fi
fi

REQUIRED_ASSETS=(
  "${ROOT_DIR}/htdocs/luci-static/lxinwrt/base.css"
  "${ROOT_DIR}/htdocs/luci-static/lxinwrt/admin.css"
  "${ROOT_DIR}/htdocs/luci-static/lxinwrt/cascade.css"
  "${ROOT_DIR}/htdocs/luci-static/lxinwrt/logo.svg"
  "${ROOT_DIR}/htdocs/luci-static/resources/menu-lxinwrt.js"
  "${ROOT_DIR}/htdocs/luci-static/resources/view/lxinwrt/dashboard.js"
)
for asset in "${REQUIRED_ASSETS[@]}"; do
  if [[ ! -f "${asset}" ]]; then
    echo "Error: Missing built asset '${asset#${ROOT_DIR}/}'." >&2
    echo "Run 'pnpm build' first or omit --skip-build so assets are built before deploying." >&2
    exit 1
  fi
done

echo "==> Deploying to ${ROUTER_USER}@${ROUTER_HOST}:${ROUTER_PORT}..."

TMP_STAGE="$(mktemp -d)"
trap 'rm -rf "${TMP_STAGE}"' EXIT

mkdir -p \
  "${TMP_STAGE}/templates" \
  "${TMP_STAGE}/static" \
  "${TMP_STAGE}/resources" \
  "${TMP_STAGE}/view" \
  "${TMP_STAGE}/menu" \
  "${TMP_STAGE}/acl"

cp "${ROOT_DIR}"/ucode/template/themes/lxinwrt/*.ut "${TMP_STAGE}/templates/"
cp "${ROOT_DIR}"/htdocs/luci-static/lxinwrt/* "${TMP_STAGE}/static/"
cp "${ROOT_DIR}"/htdocs/luci-static/resources/menu-lxinwrt.js* "${TMP_STAGE}/resources/"
cp "${ROOT_DIR}"/htdocs/luci-static/resources/view/lxinwrt/dashboard.js* "${TMP_STAGE}/view/"
cp "${ROOT_DIR}"/root/usr/share/luci/menu.d/luci-theme-lxinwrt.json "${TMP_STAGE}/menu/"
cp "${ROOT_DIR}"/root/usr/share/rpcd/acl.d/luci-theme-lxinwrt.json "${TMP_STAGE}/acl/"

REMOTE_CMD="set -e
STAGE=\$(mktemp -d /tmp/lxinwrt-deploy.XXXXXX)
trap 'rm -rf \"\$STAGE\"' EXIT
tar -xzf - -C \"\$STAGE\"
mkdir -p /usr/share/ucode/luci/template/themes/lxinwrt /www/luci-static/lxinwrt /www/luci-static/resources/view/lxinwrt /usr/share/luci/menu.d /usr/share/rpcd/acl.d
rm -f /www/luci-static/lxinwrt/*.gz /www/luci-static/resources/menu-lxinwrt.js.gz /www/luci-static/resources/view/lxinwrt/dashboard.js.gz
cp -f \"\$STAGE\"/templates/*.ut /usr/share/ucode/luci/template/themes/lxinwrt/
cp -f \"\$STAGE\"/static/* /www/luci-static/lxinwrt/
cp -f \"\$STAGE\"/resources/* /www/luci-static/resources/
cp -f \"\$STAGE\"/view/* /www/luci-static/resources/view/lxinwrt/
cp -f \"\$STAGE\"/menu/*.json /usr/share/luci/menu.d/
cp -f \"\$STAGE\"/acl/*.json /usr/share/rpcd/acl.d/
chown -R root:root /usr/share/ucode/luci/template/themes/lxinwrt /www/luci-static/lxinwrt /www/luci-static/resources/menu-lxinwrt.js* /www/luci-static/resources/view/lxinwrt /usr/share/luci/menu.d/luci-theme-lxinwrt.json /usr/share/rpcd/acl.d/luci-theme-lxinwrt.json
chmod 0755 /usr/share/ucode/luci/template/themes/lxinwrt /www/luci-static/lxinwrt /www/luci-static/resources/view/lxinwrt
chmod 0644 /usr/share/ucode/luci/template/themes/lxinwrt/*.ut /www/luci-static/lxinwrt/* /www/luci-static/resources/menu-lxinwrt.js* /www/luci-static/resources/view/lxinwrt/* /usr/share/luci/menu.d/luci-theme-lxinwrt.json /usr/share/rpcd/acl.d/luci-theme-lxinwrt.json
uci set luci.themes.LxinWrt='/luci-static/lxinwrt'
$( [[ "${ACTIVATE_THEME}" == "1" ]] && echo "uci set luci.main.mediaurlbase='/luci-static/lxinwrt'" )
uci commit luci
rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache/*
/etc/init.d/rpcd reload || { echo 'Files installed, rpcd reload failed' >&2; exit 1; }
echo 'Deployed successfully to:'
du -sh /www/luci-static/lxinwrt /usr/share/ucode/luci/template/themes/lxinwrt /www/luci-static/resources/menu-lxinwrt.js* /www/luci-static/resources/view/lxinwrt"

COPYFILE_DISABLE=1 tar -czf - -C "${TMP_STAGE}" templates static resources view menu acl | \
  ssh -p "${ROUTER_PORT}" "${ROUTER_USER}@${ROUTER_HOST}" "${REMOTE_CMD}"

echo "==> Done! Open http://${ROUTER_HOST}/cgi-bin/luci/"
