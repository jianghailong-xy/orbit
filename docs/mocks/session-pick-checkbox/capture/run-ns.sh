#!/bin/bash
set -e
ip link set lo up
WEB=$1
cd "$WEB"
../../node_modules/.bin/vite --host 127.0.0.1 --port 4392 --strictPort > /mnt/tmp/01a2-gmail/vite.log 2>&1 &
VITE=$!
trap "kill $VITE" EXIT
for i in $(seq 90); do curl -s -o /dev/null http://127.0.0.1:4392/ && break; sleep 1; done
ONLY=$ONLY STEP=$STEP node /mnt/tmp/01a2-gmail/board/capture.mjs "$WEB" "$2" 4392 2>&1 | grep -v "Warning\|Reparsing\|type.: .module\|trace-warnings"
