#!/bin/sh
# Stand-in for hbbs/hbbr in tests: reports its version and keeps running.
case "$1" in
	--version|-V) echo "${0##*/} @VERSION@"; exit 0 ;;
esac
while :; do sleep 3600; done
