#!/bin/sh
# Install the Flux LuCI theme.  Run on the router from the staging dir.
# Registers the theme in the dropdown but does NOT activate it, so the
# switch can be validated first.
set -e
STAGE="${1:-/tmp/flux-theme-stage}"
THEME_DIR=/usr/share/ucode/luci/template/themes/flux
STATIC_DIR=/www/luci-static/flux
STAMP=$(date +%Y%m%d%H%M%S)
BAK=/etc/flux-theme-backup-$STAMP
mkdir -p "$BAK" "$THEME_DIR" "$STATIC_DIR" /usr/share/flux /etc/uci-defaults

log() { echo "[flux-theme] $*"; }

# --- 1. ucode templates ---------------------------------------------------
for f in header.ut footer.ut sysauth.ut; do
  [ -f "$THEME_DIR/$f" ] && cp -f "$THEME_DIR/$f" "$BAK/$f" 2>/dev/null || true
  cp -f "$STAGE/templates/$f" "$THEME_DIR/$f"
  log "installed template $f"
done

# --- 2. static assets -----------------------------------------------------
# flux.css / flux.js are the flux UI; flux-widgets.css carries the stock
# LuCI widget rules; flux-luci.css bridges them into the flux shell;
# flux-menu.js renders the LuCI menu into that shell.
for f in flux-widgets.css flux.css flux.js flux-luci.css flux-menu.js flux-logo.svg favicon.ico login.css login.js; do
  [ -f "$STAGE/static/$f" ] || continue
  cp -f "$STAGE/static/$f" "$STATIC_DIR/$f"
  log "installed asset $f"
done
chmod 644 "$STATIC_DIR"/*

# --- 3. version file ------------------------------------------------------
cp -f "$STAGE/version" /usr/share/flux/version
log "installed /usr/share/flux/version"

# --- 3b. Theme Settings uci bridge (v3.8) --------------------------------
# /cgi-bin/flux-settings is the POST/GET endpoint the drawer uses to
# persist settings into /etc/config/flux.  Initialise the config section
# here so the CGI can write into it on first save.
mkdir -p /www/cgi-bin
if [ -f "$STAGE/cgi-bin/flux-settings" ]; then
  cp -f "$STAGE/cgi-bin/flux-settings" /www/cgi-bin/flux-settings
  chmod 755 /www/cgi-bin/flux-settings
  log "installed /www/cgi-bin/flux-settings"
fi
# Client identity bridge: writes DHCP static hostnames by MAC.
if [ -f "$STAGE/cgi-bin/flux-client" ]; then
  cp -f "$STAGE/cgi-bin/flux-client" /www/cgi-bin/flux-client
  chmod 755 /www/cgi-bin/flux-client
  log "installed /www/cgi-bin/flux-client"
fi
# Telemetry bridge: publishes native OpenWrt load averages (ubus system info
# / procfs) so the "系统负载" KPI card works on a clean firmware with no
# proxy app installed.
if [ -f "$STAGE/cgi-bin/flux-api" ]; then
  cp -f "$STAGE/cgi-bin/flux-api" /www/cgi-bin/flux-api
  chmod 755 /www/cgi-bin/flux-api
  log "installed /www/cgi-bin/flux-api"
fi
# One-click upgrade bridge: root-gated, allow-listed GitHub Release packages.
if [ -f "$STAGE/cgi-bin/flux-upgrade" ]; then
  cp -f "$STAGE/cgi-bin/flux-upgrade" /www/cgi-bin/flux-upgrade
  chmod 755 /www/cgi-bin/flux-upgrade
  log "installed /www/cgi-bin/flux-upgrade"
fi
# UCI cannot create a brand-new package with `uci set` — the config file
# must exist first.  Seed only when missing; never clobber saved settings.
mkdir -p /etc/config
if [ ! -f /etc/config/flux ]; then
  if [ -f "$STAGE/config/flux" ]; then
    cp -f "$STAGE/config/flux" /etc/config/flux
  else
    cat > /etc/config/flux <<'FLUXCFG'
config theme 'global'
	option mode 'auto'
	option primary_color '#0891B2'
	option secondary_color '#4F46E5'
	option hostname_font 'silkscreen'
	option card_style 'compact'
	option kpi_cards 'network,devices,rx,tx,conns,cpu_temp,nat,wan,system_load,memory'
FLUXCFG
  fi
  log "created /etc/config/flux (config theme 'global')"
fi
uci -q get flux.global >/dev/null 2>&1 || uci -q set flux.global=theme
uci -q commit flux
# sysupgrade: opkg conffiles covers package upgrades; this covers devices
# where the theme was installed by copying files directly.
if ! grep -qxF '/etc/config/flux' /etc/sysupgrade.conf 2>/dev/null; then
  echo '/etc/config/flux' >> /etc/sysupgrade.conf 2>/dev/null || true
  log "registered /etc/config/flux in /etc/sysupgrade.conf"
fi
log "ensured /etc/config/flux (config theme 'global')"

# --- 4. register theme (idempotent) ---------------------------------------
cp -f "$STAGE/30-luci-theme-flux" /etc/uci-defaults/30-luci-theme-flux
chmod 755 /etc/uci-defaults/30-luci-theme-flux
uci -q set luci.themes.Flux=/luci-static/flux
uci -q commit luci
log "registered luci.themes.Flux (current theme unchanged)"

# --- 5. refresh LuCI caches -----------------------------------------------
rm -f /tmp/luci-indexcache* /tmp/luci-modulecache/* 2>/dev/null
/etc/init.d/uhttpd restart >/dev/null 2>&1 || true
log "caches cleared, uhttpd restarted"

echo "ACTIVE_THEME=$(uci -q get luci.main.mediaurlbase)"
echo "FLUX_REGISTERED=$(uci -q get luci.themes.Flux)"
echo "BACKUP=$BAK"
