include $(TOPDIR)/rules.mk

PKG_VERSION:=1.26.12
PKG_RELEASE:=1
PKG_NAME:=luci-app-rustdeskd
PKG_MAINTAINER:=permails <logo@permails.com>

LUCI_TITLE:=LuCI support for RustDesk Server
LUCI_DEPENDS:=+luci-base +rpcd +rpcd-mod-ucode +unzip +curl
PKG_LICENSE:=Apache-2.0

RUSTDESK_SERVER_VERSION?=1.1.16

ifeq ($(ARCH),x86_64)
  RUSTDESK_ARCH:=amd64
else ifeq ($(ARCH),aarch64)
  RUSTDESK_ARCH:=arm64v8
else ifeq ($(ARCH),arm)
  RUSTDESK_ARCH:=armv7
else ifeq ($(ARCH),i386)
  RUSTDESK_ARCH:=i386
endif

LUCI_PKGARCH:=$(if $(RUSTDESK_ARCH),,all)

define Package/$(PKG_NAME)/conffiles
/etc/config/rustdeskd
endef

include $(TOPDIR)/feeds/luci/luci.mk

RUSTDESK_ZIP:=$(DL_DIR)/rustdesk-server-$(RUSTDESK_SERVER_VERSION)-linux-$(RUSTDESK_ARCH).zip
RUSTDESK_URL:=https://github.com/rustdesk/rustdesk-server/releases/download/$(RUSTDESK_SERVER_VERSION)/rustdesk-server-linux-$(RUSTDESK_ARCH).zip

ifneq ($(RUSTDESK_ARCH),)
define Build/Prepare/$(LUCI_NAME)
	if [ ! -s "$(RUSTDESK_ZIP)" ]; then \
		echo "Attempting to download RustDesk server $(RUSTDESK_SERVER_VERSION) ($(RUSTDESK_ARCH))..." >&2; \
		mkdir -p "$(DL_DIR)"; \
		if command -v curl >/dev/null 2>&1; then \
			curl -fsSL --connect-timeout 10 --max-time 60 "$(RUSTDESK_URL)" -o "$(RUSTDESK_ZIP).tmp" && mv -f "$(RUSTDESK_ZIP).tmp" "$(RUSTDESK_ZIP)" || rm -f "$(RUSTDESK_ZIP).tmp"; \
		elif command -v wget >/dev/null 2>&1; then \
			wget -q -T 15 -O "$(RUSTDESK_ZIP).tmp" "$(RUSTDESK_URL)" && mv -f "$(RUSTDESK_ZIP).tmp" "$(RUSTDESK_ZIP)" || rm -f "$(RUSTDESK_ZIP).tmp"; \
		fi; \
	fi
	if [ -s "$(RUSTDESK_ZIP)" ] && command -v unzip >/dev/null 2>&1; then \
		rm -rf "$(PKG_BUILD_DIR)/.rustdesk-extract"; \
		mkdir -p "$(PKG_BUILD_DIR)/.rustdesk-extract" "$(PKG_BUILD_DIR)/root/usr/bin"; \
		if unzip -q -o "$(RUSTDESK_ZIP)" -d "$(PKG_BUILD_DIR)/.rustdesk-extract"; then \
			find "$(PKG_BUILD_DIR)/.rustdesk-extract" -name hbbs -type f -exec cp -f {} "$(PKG_BUILD_DIR)/root/usr/bin/hbbs" \; ; \
			find "$(PKG_BUILD_DIR)/.rustdesk-extract" -name hbbr -type f -exec cp -f {} "$(PKG_BUILD_DIR)/root/usr/bin/hbbr" \; ; \
			if [ -s "$(PKG_BUILD_DIR)/root/usr/bin/hbbs" ] && [ -s "$(PKG_BUILD_DIR)/root/usr/bin/hbbr" ]; then \
				chmod 0755 "$(PKG_BUILD_DIR)/root/usr/bin/hbbs" "$(PKG_BUILD_DIR)/root/usr/bin/hbbr"; \
			else \
				rm -f "$(PKG_BUILD_DIR)/root/usr/bin/hbbs" "$(PKG_BUILD_DIR)/root/usr/bin/hbbr"; \
				echo "Warning: hbbs/hbbr not found in archive; skipping prebuilt binaries." >&2; \
			fi; \
		else \
			echo "Warning: Failed to extract $(RUSTDESK_ZIP); removing cached file and skipping." >&2; \
			rm -f "$(RUSTDESK_ZIP)"; \
		fi; \
		rm -rf "$(PKG_BUILD_DIR)/.rustdesk-extract"; \
	else \
		echo "Warning: RustDesk server binaries not downloaded ($(RUSTDESK_ARCH)); skipping and continuing build." >&2; \
	fi
endef
endif

# call BuildPackage - OpenWrt buildroot signature
