#!/bin/sh
set -eu

DEFAULT_SOURCE="github"
REPO="52Lxcloud/luci-theme-lxinwrt"
PKG_NAME="luci-theme-lxinwrt"
CDN_BASE="https://res.lxin.us.ci/lxinwrt"
META_URL="${CDN_BASE}/latest.json"
API_URL="https://api.github.com/repos/${REPO}/releases/latest"
DEFAULT_VER="1.0.0"
DEFAULT_REL="r1"

SOURCE="${SOURCE:-$DEFAULT_SOURCE}"
VERSION="${VERSION:-}"
MIRROR="${MIRROR:-${GH_PROXY:-}}"
ACTIVATE="${ACTIVATE:-${ACTIVATE_THEME:-0}}"
UNINSTALL=0
DRY_RUN=0
TMP_DIR=""
PKG_MGR=""
PKG_EXT=""
DL_TOOL=""
RESOLVED_TAG=""
RESOLVED_VER=""
RESOLVED_REL=""
VER_SOURCE=""
ASSET_NAME=""
GH_ASSET_URL=""

info() {
  printf '==> %s\n' "$*"
}

warn() {
  printf 'Warning: %s\n' "$*" >&2
}

die() {
  printf 'Error: %s\n' "$*" >&2
  exit 1
}

cleanup() {
  if [ -n "$TMP_DIR" ] && [ -d "$TMP_DIR" ]; then
    rm -rf "$TMP_DIR"
  fi
}

usage() {
  cat <<EOF
Usage: sh install.sh [options]

One-click installer for ${PKG_NAME} on OpenWrt / ImmortalWrt (apk & opkg).

Options:
  -v, --version VER    Install a specific version (e.g. 1.0.0, v1.0.0, 1.0.0-r2)
  -m, --mirror URL     Custom GitHub mirror prefix (e.g. https://ghfast.top)
      --github         Use GitHub direct source only (default)
      --cdn            Prefer res.lxin.us.ci CDN with GitHub fallback
  -a, --activate       Switch active LuCI theme to LxinWrt after install
  -u, --uninstall      Uninstall ${PKG_NAME}
  -n, --dry-run        Resolve package manager, version and channels without installing
  -h, --help           Show this help message

Environment variables:
  SOURCE               Download source: github or cdn (default: ${DEFAULT_SOURCE})
  VERSION              Target version (default: auto-detect latest)
  MIRROR / GH_PROXY    Custom GitHub mirror prefix
  ACTIVATE=1           Same as --activate (ACTIVATE_THEME=1 also supported)
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    -v|--version)
      [ $# -ge 2 ] || die "Missing value for $1"
      VERSION="$2"
      shift 2
      ;;
    --version=*)
      VERSION="${1#*=}"
      shift
      ;;
    -m|--mirror)
      [ $# -ge 2 ] || die "Missing value for $1"
      MIRROR="$2"
      shift 2
      ;;
    --mirror=*)
      MIRROR="${1#*=}"
      shift
      ;;
    --github)
      SOURCE="github"
      shift
      ;;
    --cdn)
      SOURCE="cdn"
      shift
      ;;
    -a|--activate)
      ACTIVATE=1
      shift
      ;;
    -u|--uninstall)
      UNINSTALL=1
      shift
      ;;
    -n|--dry-run)
      DRY_RUN=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      die "Unknown option: $1 (use --help for usage)"
      ;;
  esac
done

detect_pkg_mgr() {
  if [ -f /lib/apk/db/installed ] && command -v apk >/dev/null 2>&1; then
    PKG_MGR="apk"
    PKG_EXT="apk"
  elif [ -f /usr/lib/opkg/status ] && command -v opkg >/dev/null 2>&1; then
    PKG_MGR="opkg"
    PKG_EXT="ipk"
  elif command -v apk >/dev/null 2>&1; then
    PKG_MGR="apk"
    PKG_EXT="apk"
  elif command -v opkg >/dev/null 2>&1; then
    PKG_MGR="opkg"
    PKG_EXT="ipk"
  else
    die "未检测到 apk 或 opkg，仅支持 OpenWrt / ImmortalWrt 系统。"
  fi
}

detect_dl_tool() {
  if command -v curl >/dev/null 2>&1; then
    DL_TOOL="curl"
  elif command -v uclient-fetch >/dev/null 2>&1; then
    DL_TOOL="uclient-fetch"
  elif command -v wget >/dev/null 2>&1; then
    DL_TOOL="wget"
  else
    die "未检测到 curl、uclient-fetch 或 wget，无法下载安装包。"
  fi
}

normalize_mirror() {
  while :; do
    case "$MIRROR" in
      */) MIRROR="${MIRROR%/}" ;;
      *) break ;;
    esac
  done
}

fetch_text() {
  _url="$1"
  _timeout="$2"
  case "$DL_TOOL" in
    curl)
      if [ -n "${GITHUB_TOKEN:-}" ]; then
        case "$_url" in
          https://api.github.com/*)
            curl -fsSL --connect-timeout 5 --max-time "$_timeout" \
              -H "Authorization: Bearer ${GITHUB_TOKEN}" "$_url"
            return $?
            ;;
        esac
      fi
      curl -fsSL --connect-timeout 5 --max-time "$_timeout" "$_url"
      ;;
    uclient-fetch)
      uclient-fetch -q -T "$_timeout" -O - "$_url"
      ;;
    wget)
      wget -q -T "$_timeout" -O - "$_url"
      ;;
  esac
}

download_file() {
  _url="$1"
  _dest="$2"
  case "$DL_TOOL" in
    curl)
      curl -fsSL --connect-timeout 5 --max-time 15 -o "$_dest" "$_url"
      ;;
    uclient-fetch)
      uclient-fetch -q -T 15 -O "$_dest" "$_url"
      ;;
    wget)
      wget -q -T 15 -O "$_dest" "$_url"
      ;;
  esac
}

json_val() {
  printf '%s\n' "$1" | tr ',' '\n' | sed -n "s/.*\"$2\"[[:space:]]*:[[:space:]]*\"\([^\"]*\)\".*/\1/p" | head -n 1
}

parse_version_spec() {
  _v="${1#v}"
  case "$_v" in
    *-r[0-9]*)
      RESOLVED_VER="${_v%-r*}"
      RESOLVED_REL="r${_v##*-r}"
      ;;
    *)
      RESOLVED_VER="$_v"
      RESOLVED_REL="$DEFAULT_REL"
      ;;
  esac
  RESOLVED_TAG="v${RESOLVED_VER}"
}

normalize_rel() {
  case "$1" in
    '') printf '%s' "$DEFAULT_REL" ;;
    r*) printf '%s' "$1" ;;
    *)  printf 'r%s' "$1" ;;
  esac
}

default_asset_name() {
  if [ "$PKG_EXT" = "apk" ]; then
    printf '%s-%s-%s.apk' "$PKG_NAME" "$RESOLVED_VER" "$RESOLVED_REL"
  else
    printf '%s_%s-%s_all.ipk' "$PKG_NAME" "$RESOLVED_VER" "$RESOLVED_REL"
  fi
}

resolve_release() {
  if [ -n "$VERSION" ]; then
    parse_version_spec "$VERSION"
    VER_SOURCE="specified"
    ASSET_NAME="$(default_asset_name)"
    GH_ASSET_URL="https://github.com/${REPO}/releases/download/${RESOLVED_TAG}/${ASSET_NAME}"
    return 0
  fi

  if [ "$SOURCE" = "cdn" ]; then
    _meta_json="$(fetch_text "$META_URL" 5 2>/dev/null || true)"
    if [ -n "$_meta_json" ]; then
      _m_tag="$(json_val "$_meta_json" "tag")"
      _m_ver="$(json_val "$_meta_json" "version")"
      _m_rel="$(json_val "$_meta_json" "release")"
      _m_pkg="$(json_val "$_meta_json" "$PKG_EXT")"
      if [ -n "$_m_tag" ] || [ -n "$_m_ver" ]; then
        if [ -n "$_m_ver" ]; then
          parse_version_spec "$_m_ver"
        else
          parse_version_spec "$_m_tag"
        fi
        if [ -n "$_m_rel" ]; then
          RESOLVED_REL="$(normalize_rel "$_m_rel")"
        fi
        if [ -n "$_m_tag" ]; then
          RESOLVED_TAG="$_m_tag"
        fi
        if [ -n "$_m_pkg" ]; then
          ASSET_NAME="${_m_pkg##*/}"
        else
          ASSET_NAME="$(default_asset_name)"
        fi
        VER_SOURCE="cdn-meta"
        GH_ASSET_URL="https://github.com/${REPO}/releases/download/${RESOLVED_TAG}/${ASSET_NAME}"
        return 0
      fi
    fi
  fi

  _api_json="$(fetch_text "$API_URL" 6 2>/dev/null || true)"
  if [ -z "$_api_json" ] && [ -n "$MIRROR" ]; then
    _api_json="$(fetch_text "${MIRROR}/${API_URL}" 6 2>/dev/null || true)"
  fi
  if [ -n "$_api_json" ]; then
    _a_tag="$(json_val "$_api_json" "tag_name")"
    _a_url="$(printf '%s\n' "$_api_json" | tr ',' '\n' | sed -n "s/.*\"browser_download_url\"[[:space:]]*:[[:space:]]*\"\([^\"]*${PKG_NAME}[^\"]*\.${PKG_EXT}\)\".*/\1/p" | head -n 1)"
    if [ -n "$_a_tag" ]; then
      parse_version_spec "$_a_tag"
      RESOLVED_TAG="$_a_tag"
      if [ -n "$_a_url" ]; then
        GH_ASSET_URL="$_a_url"
        ASSET_NAME="${_a_url##*/}"
      else
        ASSET_NAME="$(default_asset_name)"
        GH_ASSET_URL="https://github.com/${REPO}/releases/download/${RESOLVED_TAG}/${ASSET_NAME}"
      fi
      VER_SOURCE="github-api"
      return 0
    fi
  fi

  RESOLVED_VER="$DEFAULT_VER"
  RESOLVED_REL="$DEFAULT_REL"
  RESOLVED_TAG="v${RESOLVED_VER}"
  ASSET_NAME="$(default_asset_name)"
  GH_ASSET_URL="https://github.com/${REPO}/releases/download/${RESOLVED_TAG}/${ASSET_NAME}"
  VER_SOURCE="default-fallback"
}

flush_luci_cache() {
  rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache/*
  if [ -x /etc/init.d/rpcd ]; then
    /etc/init.d/rpcd reload || true
  fi
}

do_uninstall() {
  if [ "$DRY_RUN" = "1" ]; then
    printf 'Package manager: %s\n' "$PKG_MGR"
    printf 'Action:          uninstall %s\n' "$PKG_NAME"
    exit 0
  fi

  if command -v uci >/dev/null 2>&1; then
    _cur="$(uci -q get luci.main.mediaurlbase || true)"
    if [ "$_cur" = "/luci-static/lxinwrt" ]; then
      uci set luci.main.mediaurlbase='/luci-static/bootstrap'
      uci commit luci
    fi
  fi

  info "正在使用 ${PKG_MGR} 卸载 ${PKG_NAME}..."
  if [ "$PKG_MGR" = "apk" ]; then
    apk del "$PKG_NAME"
  else
    opkg remove "$PKG_NAME"
  fi
  flush_luci_cache
  info "卸载完成。"
}

try_download_channels() {
  _dest="$1"
  _idx=0
  for _entry in $CHANNEL_LIST; do
    _idx=$((_idx + 1))
    _ch="${_entry%%|*}"
    _u="${_entry#*|}"
    info "尝试通道 ${_idx} [${_ch}]：${_u}"
    rm -f "$_dest"
    if download_file "$_u" "$_dest" 2>/dev/null && [ -s "$_dest" ]; then
      info "下载成功（命中通道：${_ch}）。"
      return 0
    fi
    warn "通道 [${_ch}] 下载失败，切换下一个通道..."
  done
  return 1
}

case "$SOURCE" in
  github|cdn) ;;
  *) die "无效的下载源：${SOURCE}（仅支持 github 或 cdn）。" ;;
esac

trap cleanup EXIT HUP INT TERM

detect_pkg_mgr

if [ "$UNINSTALL" = "1" ]; then
  do_uninstall
  exit 0
fi

detect_dl_tool
normalize_mirror
resolve_release

CDN_ASSET_URL="${CDN_BASE}/releases/${RESOLVED_TAG}/${ASSET_NAME}"
CHANNEL_LIST=""
if [ -n "$MIRROR" ]; then
  CHANNEL_LIST="mirror|${MIRROR}/${GH_ASSET_URL}"
fi
if [ "$SOURCE" = "cdn" ]; then
  CHANNEL_LIST="${CHANNEL_LIST:+${CHANNEL_LIST} }cdn|${CDN_ASSET_URL}"
fi
CHANNEL_LIST="${CHANNEL_LIST:+${CHANNEL_LIST} }github|${GH_ASSET_URL}"

if [ "$DRY_RUN" = "1" ]; then
  printf 'Source mode:     %s\n' "$SOURCE"
  printf 'Package manager: %s (.%s)\n' "$PKG_MGR" "$PKG_EXT"
  printf 'Download tool:   %s\n' "$DL_TOOL"
  printf 'Version source:  %s\n' "$VER_SOURCE"
  printf 'Target version:  %s (%s-%s)\n' "$RESOLVED_TAG" "$RESOLVED_VER" "$RESOLVED_REL"
  printf 'Asset file:      %s\n' "$ASSET_NAME"
  printf 'Activate theme:  %s\n' "$ACTIVATE"
  printf 'Download channels:\n'
  _i=0
  for _entry in $CHANNEL_LIST; do
    _i=$((_i + 1))
    printf '  %d. [%s] %s\n' "$_i" "${_entry%%|*}" "${_entry#*|}"
  done
  exit 0
fi

TMP_DIR="$(mktemp -d /tmp/lxinwrt-install.XXXXXX)"
PKG_FILE="${TMP_DIR}/${ASSET_NAME}"

info "正在获取 ${ASSET_NAME} (${RESOLVED_TAG})..."
try_download_channels "$PKG_FILE" || die "所有下载通道均失败，请检查网络连接或通过 --mirror 指定加速镜像。"

info "正在使用 ${PKG_MGR} 安装 ${ASSET_NAME}..."
if [ "$PKG_MGR" = "apk" ]; then
  apk add --allow-untrusted "$PKG_FILE"
else
  opkg install "$PKG_FILE"
fi

flush_luci_cache

if [ "$ACTIVATE" = "1" ]; then
  if command -v uci >/dev/null 2>&1; then
    uci set luci.main.mediaurlbase='/luci-static/lxinwrt'
    uci commit luci
    info "安装完成并已切换主题为 LxinWrt。"
  else
    info "安装完成（未检测到 uci，请手动在 LuCI 中切换主题）。"
  fi
else
  info "安装完成！可在 LuCI「系统 → 系统 → 语言和界面 → 主题」中选择 LxinWrt 启用。"
fi
