#!/bin/sh
# Runs every backend action through ubus (the same calls LuCI makes) inside
# an OpenWrt container prepared by install.sh, and checks the results.
# usage: run-tests.sh CONTAINER
c="$1"
pass=0
failed=0

x() { docker exec "$c" sh -c "$*"; }
call() { x "ubus call luci.rustdesk-updater $1 '${2:-{\}}'"; }
field() { sed -n "s/^[[:space:]]*\"$1\": \"\{0,1\}\([^\",]*\)\"\{0,1\},\{0,1\}$/\1/p" | head -n 1; }

ok() { pass=$((pass + 1)); echo "  ok   $*"; }
bad() { failed=$((failed + 1)); echo "  FAIL $*"; }
check() { # check DESCRIPTION ACTUAL EXPECTED
	if [ "$2" = "$3" ]; then ok "$1"; else bad "$1: got '$2', expected '$3'"; fi
}

# Starts an action and waits for its result. Prints the token.
run_bg() { # run_bg METHOD JSON
	out="$(call "$1" "$2")"
	tok="$(echo "$out" | field token)"
	if [ -z "$tok" ]; then
		echo "$out" >&2
		return 1
	fi
	i=0
	while [ $i -lt 120 ]; do
		[ "$(x "jq -r .token /opt/rustdesk-updater/last-task.json 2>/dev/null")" = "$tok" ] && { echo "$tok"; return 0; }
		sleep 1
		i=$((i + 1))
	done
	echo "timeout waiting for $1" >&2
	return 1
}

st() { call get_status | field "$1"; }
code() { x "jq -r .exit_code /opt/rustdesk-updater/last-task.json"; }
journal_has() { x "grep -q -- \"$1\" /opt/rustdesk-updater/logs/updater\$(date +%Y%m%d).log"; }

reset_installed() { # reset_installed VERSION
	x "/etc/init.d/rustdesk-server stop; rm -f /opt/fixtures/curl-fail /opt/fixtures/curl-delay;
	   cp /opt/fixtures/$1-hbbs /usr/bin/hbbs; cp /opt/fixtures/$1-hbbr /usr/bin/hbbr;
	   /etc/init.d/rustdesk-server start; sleep 1" >/dev/null 2>&1
}

echo "== check"
reset_installed 1.1.14
out="$(call run_action '{"action":"check"}')"
check "check succeeds" "$(echo "$out" | field success)" "true"
check "check state" "$(st last_check_status)" "update_available"

echo "== update 1.1.14 -> 1.1.15"
run_bg run_action '{"action":"update"}' >/dev/null || bad "update did not finish"
check "update exit code" "$(code)" "0"
check "update state" "$(st last_check_status)" "updated"
check "hbbs version" "$(st hbbs_version)" "1.1.15"
check "service running" "$(st running)" "true"
x "[ -f /opt/rustdesk-updater/backups/1.1.14/hbbs ]" && ok "backup 1.1.14 made" || bad "backup 1.1.14 missing"

echo "== reinstall 1.1.15"
run_bg run_action '{"action":"reinstall"}' >/dev/null || bad "reinstall did not finish"
check "reinstall exit code" "$(code)" "0"
check "reinstall state" "$(st last_check_status)" "reinstalled"
check "service running" "$(st running)" "true"

echo "== rollback to 1.1.14"
run_bg rollback_version '{"version":"1.1.14"}' >/dev/null || bad "rollback did not finish"
check "rollback exit code" "$(code)" "0"
check "rollback state" "$(st last_check_status)" "rolled_back"
check "hbbs version" "$(st hbbs_version)" "1.1.14"

echo "== delete"
run_bg run_action '{"action":"delete"}' >/dev/null || bad "delete did not finish"
check "delete exit code" "$(code)" "0"
check "delete state" "$(st last_check_status)" "deleted"
check "binaries present" "$(st present)" "false"
check "hbbs running" "$(st hbbs_running)" "false"

echo "== delete again (nothing installed)"
run_bg run_action '{"action":"delete"}' >/dev/null || bad "second delete did not finish"
check "second delete exit code" "$(code)" "0"
check "second delete state" "$(st last_check_status)" "not_installed"

echo "== install after delete"
run_bg run_action '{"action":"update"}' >/dev/null || bad "install did not finish"
check "install exit code" "$(code)" "0"
check "hbbs version" "$(st hbbs_version)" "1.1.15"
check "service running" "$(st running)" "true"

echo "== busy: second task is refused while one runs"
x "echo 4 > /opt/fixtures/curl-delay"
tok="$(call run_action '{"action":"reinstall"}' | field token)"
[ -n "$tok" ] && ok "reinstall started" || bad "reinstall did not start"
check "is_busy" "$(call is_busy | field busy)" "true"
out="$(call run_action '{"action":"delete"}')"
check "delete refused as busy" "$(echo "$out" | field busy)" "true"
journal_has "отклонён" && ok "refusal in journal" || bad "refusal not in journal"
i=0; while [ "$(x "jq -r .token /opt/rustdesk-updater/last-task.json")" != "$tok" ] && [ $i -lt 60 ]; do sleep 1; i=$((i+1)); done
check "reinstall finished" "$(code)" "0"
x "rm -f /opt/fixtures/curl-delay"

echo "== download failure is reported"
x "touch /opt/fixtures/curl-fail"
run_bg run_action '{"action":"reinstall"}' >/dev/null || bad "failing reinstall did not finish"
check "failure exit code" "$(code)" "1"
check "failure state" "$(st last_check_status)" "error"
journal_has "Could not resolve host" && ok "curl error in journal" || bad "curl error not in journal"
check "old version kept" "$(st hbbs_version)" "1.1.15"
x "rm -f /opt/fixtures/curl-fail"

echo "== stale lock held by a foreign process"
x "(flock /var/lock/rustdesk-updater.lock sleep 30 </dev/null >/dev/null 2>&1 &) ; sleep 1"
run_bg run_action '{"action":"delete"}' >/dev/null || bad "delete with stale lock did not finish"
check "delete with stale lock" "$(code)" "0"
journal_has "Блокировка пересоздаётся" && ok "stale lock logged" || bad "stale lock not logged"
x "pkill -f 'sleep 30'" 2>/dev/null

echo "== damaged pair (different versions) can be removed and reinstalled"
x "cp /opt/fixtures/1.1.14-hbbs /usr/bin/hbbs; cp /opt/fixtures/1.1.15-hbbr /usr/bin/hbbr"
check "mismatch flagged" "$(st mismatch)" "true"
run_bg run_action '{"action":"update"}' >/dev/null || bad "repair did not finish"
check "repair exit code" "$(code)" "0"
check "repaired version" "$(st hbbs_version)" "1.1.15"

echo "== debug mode traces commands"
x "uci set rustdesk-updater.main.debug=1; uci commit rustdesk-updater"
call run_action '{"action":"check"}' >/dev/null
journal_has "^+ " && ok "trace lines in journal" || bad "no trace lines"
x "uci set rustdesk-updater.main.debug=0; uci commit rustdesk-updater"

echo "== read-only methods"
check "list_logs" "$(call list_logs | field success)" "true"
check "get_log" "$(call get_log "{\"date\":\"$(date +%Y%m%d)\"}" | field success)" "true"
check "get_log bad date" "$(call get_log '{"date":"x"}' | field success)" "false"
call get_backups_details | grep -q '1.1.14|' && ok "get_backups_details lists 1.1.14" || bad "backup list"
check "rollback bad version" "$(call rollback_version '{"version":"1;reboot"}' | field success)" "false"
check "unknown action" "$(call run_action '{"action":"rm"}' | field success)" "false"

echo
echo "passed: $pass, failed: $failed"
[ "$failed" -eq 0 ]
