include $(TOPDIR)/rules.mk

PKG_NAME:=portweaver
PKG_VERSION:=1.0.0
PKG_RELEASE:=4

PKG_SOURCE_DATE:=2026-12-16
PKG_SOURCE_VERSION:=b631d53a9de01ef593871854572075ccfb1320c5
PKG_BUILD_DIR:=$(BUILD_DIR)/portweaver-$(PKG_SOURCE_VERSION)
PKG_SOURCE:=$(PKG_NAME)-$(PKG_SOURCE_VERSION).tar.gz
PKG_SOURCE_URL:=https://codeload.github.com/LazuliKao/portweaver/tar.gz/$(PKG_SOURCE_VERSION)?
PKG_HASH:=890b29b4c0e83173a7efb6bedbaaaa829455b7b40f195b7bab784bb576fc9c7d

PKG_LICENSE:=GPL-3.0
PKG_LICENSE_FILES:=LICENSE
PKG_MAINTAINER:=LazuliKao

# Zig is downloaded and managed by Build/Compile
PKG_BUILD_PARALLEL:=1
PKG_CONFIG_DEPENDS:= \
	CONFIG_PORTWEAVER_FRPC_DASHBOARD \
	CONFIG_PORTWEAVER_FRPS_DASHBOARD

include $(INCLUDE_DIR)/package.mk

# Zig configuration
ZIG := $(STAGING_DIR_HOST)/bin/zig
ZIG_VERSION := 0.17.1
ZIG_DIST := zig-x86_64-linux-$(ZIG_VERSION)
ZIG_TARGET := $(subst openwrt-,,$(GNU_TARGET_NAME))
ZIG_TARGET := $(patsubst %-musl,%,$(ZIG_TARGET))
ZIG_OPTIMIZE ?= small

# Translate OpenWrt CPU names to Zig names and retain the target's FPU limits.
CPU_TYPE := $(if $(CPU_TYPE),$(CPU_TYPE),$(call qstrip,$(CONFIG_CPU_TYPE)))
CPU_BASE := $(word 1,$(subst +, ,$(CPU_TYPE)))
CPU_SUBTYPE := $(if $(CPU_SUBTYPE),$(CPU_SUBTYPE),$(word 3,$(subst _, ,$(ARCH_PACKAGES))))
ZIG_CPU_NAME := $(subst -,_,$(CPU_BASE))
ifneq ($(filter mips mipsel,$(ARCH)),)
ZIG_CPU_NAME := $(if $(filter 4kec 24kc 74kc,$(CPU_BASE)),mips32r2,mips32)
ifeq ($(CONFIG_SOFT_FLOAT),y)
ZIG_CPU_NAME := $(ZIG_CPU_NAME)+soft_float
endif
else ifeq ($(ARCH),arm)
ifeq ($(findstring neon,$(CPU_SUBTYPE)$(CPU_TYPE)),)
ZIG_CPU_NAME := $(ZIG_CPU_NAME)-neon-d32
endif
ifneq ($(findstring vfpv3-d16,$(CPU_SUBTYPE)$(CPU_TYPE)),)
ZIG_CPU_NAME := $(ZIG_CPU_NAME)+vfp3d16
else ifneq ($(findstring vfpv3,$(CPU_SUBTYPE)$(CPU_TYPE)),)
ZIG_CPU_NAME := $(ZIG_CPU_NAME)+vfp3
else ifneq ($(findstring vfpv4-d16,$(CPU_SUBTYPE)$(CPU_TYPE)),)
ZIG_CPU_NAME := $(ZIG_CPU_NAME)+vfp4d16
else ifneq ($(findstring vfpv4,$(CPU_SUBTYPE)$(CPU_TYPE)),)
ZIG_CPU_NAME := $(ZIG_CPU_NAME)+vfp4
endif
endif
ZIG_CPU := $(if $(filter mips mipsel,$(ARCH)),$(ZIG_CPU_NAME),$(if $(CPU_BASE),$(ZIG_CPU_NAME),baseline))

# Zig 0.17.1's bundled musl has no plain -musl entry for arm/mips/mipsel;
# select the ABI from OpenWrt's float configuration.
ifeq ($(findstring arm,$(GNU_TARGET_NAME)),arm)
ZIG_TARGET := $(ZIG_TARGET)-$(if $(filter y,$(CONFIG_SOFT_FLOAT)),musleabi,musleabihf)
else ifneq ($(filter mips mipsel,$(ARCH)),)
ZIG_TARGET := $(ZIG_TARGET)-musleabi
else
ZIG_TARGET := $(ZIG_TARGET)-musl
endif

define Package/portweaver
  SECTION:=net
  CATEGORY:=Network
  TITLE:=Port forwarding and NAT traversal tool
  URL:=https://github.com/LazuliKao/portweaver
  DEPENDS:=+libuci +libubus +libubox +libblobmsg-json +firewall4 +nftables-json @!(TARGET_mips||TARGET_mipsel||TARGET_mips64||TARGET_mips64el)
  PROVIDES:=portweaver-impl
endef

define Package/portweaver/description
  PortWeaver is a flexible port forwarding and NAT traversal tool
  for OpenWrt, with UCI configuration support.
  Includes: frpc, frps, ddns, uci, ubus, nftables, wol.
endef

define Package/portweaver/config
	if PACKAGE_portweaver
		config PORTWEAVER_FRPC_DASHBOARD
			bool "Embed FRPC Dashboard web assets"
			default n

		config PORTWEAVER_FRPS_DASHBOARD
			bool "Embed FRPS Dashboard web assets"
			default n
	endif
endef

PORTWEAVER_DASHBOARD_FLAGS := \
	-Dfrpc_dashboard=$(if $(CONFIG_PORTWEAVER_FRPC_DASHBOARD),true,false) \
	-Dfrps_dashboard=$(if $(CONFIG_PORTWEAVER_FRPS_DASHBOARD),true,false) \
	$(if $(FRPC_DASHBOARD_ZIP),-Dfrpc_dashboard_zip=$(FRPC_DASHBOARD_ZIP),) \
	$(if $(FRPS_DASHBOARD_ZIP),-Dfrps_dashboard_zip=$(FRPS_DASHBOARD_ZIP),)

# Macro: build one variant
# $(1) = zig binary, $(2) = extra flags, $(3) = install prefix
define BuildVariant
	cd $(PKG_BUILD_DIR) && \
	$(1) build \
		-Dtarget=$(ZIG_TARGET) \
		-Dcpu=$(ZIG_CPU) \
		-Doptimize=$(ZIG_OPTIMIZE) \
		$(2) \
		--prefix $(3)
endef

define Build/Compile
	# Use the pinned Zig version, downloading it if the staged compiler differs
	@if [ ! -x "$(ZIG)" ] || [ "$$($(ZIG) version)" != "$(ZIG_VERSION)" ]; then \
		echo "Downloading Zig $(ZIG_VERSION)..."; \
		mkdir -p $(PKG_BUILD_DIR)/zig-tmp; \
		cd $(PKG_BUILD_DIR)/zig-tmp && \
		wget -q -O zig.tar.xz https://ziglang.org/download/$(ZIG_VERSION)/$(ZIG_DIST).tar.xz && \
		tar xf zig.tar.xz && \
		$(call BuildVariant, \
			$(PKG_BUILD_DIR)/zig-tmp/$(ZIG_DIST)/zig, \
			-Duci=true -Dubus=true -Dfrpc=true -Dfrps=true -Dddns=true -Dnftables=true -Dwol=true $(PORTWEAVER_DASHBOARD_FLAGS), \
			$(PKG_INSTALL_DIR)); \
	else \
		$(call BuildVariant, \
			$(ZIG), \
			-Duci=true -Dubus=true -Dfrpc=true -Dfrps=true -Dddns=true -Dnftables=true -Dwol=true $(PORTWEAVER_DASHBOARD_FLAGS), \
			$(PKG_INSTALL_DIR)); \
	fi
endef

define Package/portweaver/install
	$(INSTALL_DIR) $(1)/usr/bin
	$(INSTALL_BIN) $(PKG_INSTALL_DIR)/bin/portweaver $(1)/usr/bin/portweaver

	$(INSTALL_DIR) $(1)/etc/config
	$(INSTALL_DATA) ./files/portweaver.config $(1)/etc/config/portweaver

	$(INSTALL_DIR) $(1)/etc/init.d
	$(INSTALL_BIN) ./files/portweaver.init $(1)/etc/init.d/portweaver
endef

define Package/portweaver/conffiles
/etc/config/portweaver
endef

$(eval $(call BuildPackage,portweaver))
