# SPDX-License-Identifier: MIT
# Copyright (C) 2026 Yukika Project

include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-yukika
PKG_VERSION:=1.9.10
PKG_RELEASE:=1
PKG_ARCH:=all

LUCI_TITLE:=LuCI Support for Yukika (Minimal Low-Memory Sing-Box Proxy)
LUCI_DESCRIPTION:=Ultra-minimal, low-memory transparent proxy plugin for ImmortalWrt 24.10+ (fw4/nftables) powered by single-process sing-box 1.12 TUN mode with per-site custom shunt routing, multi-node real-delay testing, LAN SOCKS5/HTTP port 1070, vless/hy2/EdgeTunnel subscription import, and kernel-level GeoIP direct bypass.
LUCI_DEPENDS:=+luci-base +sing-box +kmod-tun +curl +ca-bundle +ucode +ucode-mod-uci
LUCI_PKGARCH:=all

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
