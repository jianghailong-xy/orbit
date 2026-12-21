#!/usr/bin/env bash
# Check that a resolved kernel config carries every required option of guest-kernel.fragment.
#
#   check-config.sh [FRAGMENT] CONFIG
#
# Exit 0 when the config has every option the fragment asks for, exit 1 listing each one that is
# missing or different. build-kernel.sh runs this on every config it resolves; run it by hand (or
# in CI) to prove a pinned config still carries the options the design requires — a kernel built
# without one fails silently, as findings 15 and 16 of docs/cloud-runner-microvm-spike.md showed.
set -euo pipefail
if [ "$#" = 1 ]; then
  FRAGMENT=$(cd "$(dirname "$0")" && pwd)/guest-kernel.fragment
  CONFIG=$1
elif [ "$#" = 2 ]; then
  FRAGMENT=$1
  CONFIG=$2
else
  echo "usage: check-config.sh [FRAGMENT] CONFIG" >&2
  exit 64
fi
[ -r "$FRAGMENT" ] || { echo "fragment not readable: $FRAGMENT" >&2; exit 64; }
[ -r "$CONFIG" ] || { echo "config not readable: $CONFIG" >&2; exit 64; }

fail=0
while IFS= read -r line; do
  case "$line" in
    CONFIG_*=*)
      grep -qxF "$line" "$CONFIG" || { echo "missing: $line" >&2; fail=1; } ;;
    "# CONFIG_"*" is not set")
      sym=${line#\# }; sym=${sym%% *}
      ! grep -q "^$sym=" "$CONFIG" || { echo "still set: $sym" >&2; fail=1; } ;;
  esac
done < "$FRAGMENT"
if [ "$fail" = 0 ]; then
  echo "check-config: all required options present in $CONFIG"
fi
exit "$fail"
