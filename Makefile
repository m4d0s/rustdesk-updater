# OpenWrt package: luci-app-rustdesk-updater
#
# Usage (OpenWrt buildroot or SDK):
#   git clone https://github.com/m4d0s/rustdesk-updater package/luci-app-rustdesk-updater
#   make package/luci-app-rustdesk-updater/compile V=s

include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-rustdesk-updater
PKG_VERSION:=1.3.5
PKG_RELEASE:=1

PKG_MAINTAINER:=m4d0s
PKG_LICENSE:=MIT
PKG_LICENSE_FILES:=LICENSE

include $(INCLUDE_DIR)/package.mk

define Package/$(PKG_NAME)
  SECTION:=luci
  CATEGORY:=LuCI
  SUBMENU:=3. Applications
  TITLE:=LuCI updater for RustDesk Server (hbbs/hbbr)
  URL:=https://github.com/m4d0s/rustdesk-updater
  PKGARCH:=all
  DEPENDS:=+luci-base +rpcd +rpcd-mod-ucode +ucode-mod-fs \
	+curl +ca-bundle +jq +unzip
endef

define Package/$(PKG_NAME)/description
  LuCI application that keeps RustDesk Server binaries (hbbs/hbbr) up to date:
  checks GitHub releases, verifies SHA256, installs updates on a schedule,
  keeps verified backups and supports rollback.
endef

define Package/$(PKG_NAME)/conffiles
/etc/config/rustdesk-updater
endef

define Build/Prepare
endef

define Build/Configure
endef

define Build/Compile
endef

define Package/$(PKG_NAME)/install
	$(INSTALL_DIR) $(1)/etc/config
	$(INSTALL_CONF) ./files/etc/config/rustdesk-updater $(1)/etc/config/rustdesk-updater

	$(INSTALL_DIR) $(1)/etc/init.d
	$(INSTALL_BIN) ./files/etc/init.d/rustdesk-updater $(1)/etc/init.d/rustdesk-updater

	$(INSTALL_DIR) $(1)/etc/uci-defaults
	$(INSTALL_BIN) ./files/etc/uci-defaults/90-luci-rustdesk-updater $(1)/etc/uci-defaults/90-luci-rustdesk-updater

	$(INSTALL_DIR) $(1)/usr/libexec
	$(INSTALL_BIN) ./files/usr/libexec/rustdesk-updater $(1)/usr/libexec/rustdesk-updater
	$(INSTALL_BIN) ./files/usr/libexec/rustdesk-updater-auto $(1)/usr/libexec/rustdesk-updater-auto
	$(INSTALL_BIN) ./files/usr/libexec/rustdesk-updater-schedule $(1)/usr/libexec/rustdesk-updater-schedule

	$(INSTALL_DIR) $(1)/usr/share/rustdesk-updater
	echo "$(PKG_VERSION)-r$(PKG_RELEASE)" > $(1)/usr/share/rustdesk-updater/version

	$(INSTALL_DIR) $(1)/usr/share/luci/menu.d
	$(INSTALL_DATA) ./files/usr/share/luci/menu.d/luci-app-rustdesk-updater.json $(1)/usr/share/luci/menu.d/

	$(INSTALL_DIR) $(1)/usr/share/rpcd/acl.d
	$(INSTALL_DATA) ./files/usr/share/rpcd/acl.d/luci-app-rustdesk-updater.json $(1)/usr/share/rpcd/acl.d/

	$(INSTALL_DIR) $(1)/usr/share/rpcd/ucode
	$(INSTALL_DATA) ./files/usr/share/rpcd/ucode/rustdesk-updater.uc $(1)/usr/share/rpcd/ucode/

	$(INSTALL_DIR) $(1)/usr/share/ucitrack
	$(INSTALL_DATA) ./files/usr/share/ucitrack/luci-app-rustdesk-updater.json $(1)/usr/share/ucitrack/

	$(INSTALL_DIR) $(1)/www/luci-static/resources/view/rustdesk-updater
	$(INSTALL_DATA) ./files/www/luci-static/resources/view/rustdesk-updater/general.js $(1)/www/luci-static/resources/view/rustdesk-updater/
	$(INSTALL_DATA) ./files/www/luci-static/resources/view/rustdesk-updater/segments.css $(1)/www/luci-static/resources/view/rustdesk-updater/
endef

define Package/$(PKG_NAME)/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
if [ -x /etc/uci-defaults/90-luci-rustdesk-updater ]; then
	/etc/uci-defaults/90-luci-rustdesk-updater && \
		rm -f /etc/uci-defaults/90-luci-rustdesk-updater
fi
/etc/init.d/rustdesk-updater enable
/etc/init.d/rustdesk-updater start
/etc/init.d/rpcd reload 2>/dev/null
rm -f /tmp/luci-indexcache* 2>/dev/null
rm -rf /tmp/luci-modulecache 2>/dev/null
/usr/libexec/rustdesk-updater journal INFO package "Установлен пакет $(PKG_NAME) $(PKG_VERSION)-r$(PKG_RELEASE)" 2>/dev/null
exit 0
endef

define Package/$(PKG_NAME)/prerm
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
# Keep the schedule on upgrade; drop it only on real removal.
[ "$${PKG_UPGRADE}" = "1" ] && exit 0
/usr/libexec/rustdesk-updater journal INFO package "Пакет $(PKG_NAME) удаляется" 2>/dev/null
/usr/libexec/rustdesk-updater-schedule remove
/etc/init.d/rustdesk-updater disable
exit 0
endef

define Package/$(PKG_NAME)/postrm
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
/etc/init.d/rpcd reload 2>/dev/null
rm -f /tmp/luci-indexcache* 2>/dev/null
exit 0
endef

$(eval $(call BuildPackage,$(PKG_NAME)))
