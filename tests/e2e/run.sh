#!/bin/sh
# End-to-end test of the add-on on a real OpenWrt userspace (procd, rpcd,
# ubus, uhttpd, LuCI) running in Docker: backend tests through ubus, then
# the LuCI page in a browser (Playwright).
# usage: run.sh IMAGE TOOLS_DIR [SCREENSHOT_DIR]
#   IMAGE      e.g. openwrt/rootfs:x86-64-openwrt-24.10
#   TOOLS_DIR  static x86_64 "jq" and "busybox" (unzip) for the container
set -e
img="$1" tools="$2" shots="$3"
here="$(cd "$(dirname "$0")" && pwd)"
name="rdu-e2e-$$"
fx="$(mktemp -d)"

python3 "$here/make-fixtures.py" "$fx" 1.1.15 1.1.14 1.1.15
docker run -d --name "$name" --privileged "$img" /sbin/init >/dev/null
trap 'docker rm -f "$name" >/dev/null 2>&1; rm -rf "$fx"' EXIT

i=0
# Wait until the services this test talks to are up (netifd, rpcd).
until docker exec "$name" sh -c 'ubus list session && ubus list network.interface.lan' >/dev/null 2>&1; do
	i=$((i + 1)); [ $i -lt 60 ] || { echo "OpenWrt did not boot"; exit 1; }
	sleep 1
done
docker exec "$name" sh -c 'cat /etc/openwrt_release | grep DESCRIPTION'

# LuCI must be reachable from the host: put the LAN on the Docker interface.
ip="$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$name")"
docker exec "$name" sh -c "
	uci set network.lan.device=eth0
	uci set network.lan.ipaddr=$ip
	uci set network.lan.netmask=255.255.0.0
	uci commit network
	for i in 1 2 3 4 5; do /etc/init.d/network reload && exit 0; sleep 2; done
	exit 1"
i=0
until curl -s -o /dev/null --noproxy '*' "http://$ip/cgi-bin/luci/"; do
	i=$((i + 1)); [ $i -lt 30 ] || { echo "LuCI is not reachable at $ip"; exit 1; }
	sleep 1
done

"$here/install.sh" "$name" "$fx" "$tools"

start_114() {
	docker exec "$name" sh -c '
		/etc/init.d/rustdesk-server stop
		cp /opt/fixtures/1.1.14-hbbs /usr/bin/hbbs
		cp /opt/fixtures/1.1.14-hbbr /usr/bin/hbbr
		/etc/init.d/rustdesk-server enable
		/etc/init.d/rustdesk-server start
		sleep 1' >/dev/null 2>&1
}

rc=0
start_114
echo "### backend (ubus)"
"$here/run-tests.sh" "$name" || rc=1

start_114
echo "### LuCI page (browser)"
[ -n "$shots" ] && mkdir -p "$shots"
UCI_CMD="docker exec $name uci get" \
FAIL_CMD="docker exec $name touch /opt/fixtures/curl-fail" \
NO_PROXY='*' node "$here/ui-test.js" "http://$ip" "$shots" || rc=1

if [ "$rc" -ne 0 ]; then
	echo "### journal"
	docker exec "$name" sh -c 'cat /opt/rustdesk-updater/logs/*.log' | grep -v '^+ ' | tail -n 150
fi
exit "$rc"
