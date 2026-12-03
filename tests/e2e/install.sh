#!/bin/sh
# Installs the add-on and the test doubles into a running OpenWrt container.
# usage: install.sh CONTAINER FIXTURES_DIR TOOLS_DIR
# TOOLS_DIR holds static "jq" and "busybox" (for unzip) built for x86_64.
set -e
c="$1" fx="$2" tools="$3"
repo="$(cd "$(dirname "$0")/../.." && pwd)"
here="$repo/tests/e2e"

docker exec "$c" mkdir -p /opt/fixtures
docker cp "$fx/." "$c:/opt/fixtures/"
docker cp "$repo/files/." "$c:/"
docker cp "$tools/jq" "$c:/usr/bin/jq"
docker cp "$tools/busybox" "$c:/usr/bin/busybox-full"
docker cp "$here/curl.mock" "$c:/usr/bin/curl"
docker cp "$here/rustdesk-server.init" "$c:/etc/init.d/rustdesk-server"
docker exec "$c" sh -c '
	set -e
	ln -sf busybox-full /usr/bin/unzip
	mkdir -p /usr/share/rustdesk-updater && echo test > /usr/share/rustdesk-updater/version
	chmod 755 /usr/bin/curl /usr/bin/jq /usr/bin/busybox-full /etc/init.d/rustdesk-server \
		/usr/libexec/rustdesk-updater* /etc/init.d/rustdesk-updater /etc/uci-defaults/90-luci-rustdesk-updater
	/etc/uci-defaults/90-luci-rustdesk-updater && rm -f /etc/uci-defaults/90-luci-rustdesk-updater
	/etc/init.d/rustdesk-updater enable
	/etc/init.d/rustdesk-updater start
	/etc/init.d/rpcd reload
	sleep 2
	ubus list luci.rustdesk-updater
'
