#!/bin/bash
# On .3, as root: what the volume's daemon (host/qsd-start.sh NAME, started with QSD_ADMIN=1) says through librbd's
# admin socket, on one line:
#
#   librbd-counters.sh NAME [LABEL]
#
#   LIBRBD <label> wr=<writes> flush=<flushes> ... policy=<rbd_cache_policy> until_flush=<...> cache=<rbd_cache>
#
# The counters are librbd's own (the "librbd-*" section of perf dump): every request the guest's flushes became at the
# daemon is counted there, so two readings around a guest command give the flushes that reached librbd. The config is
# the daemon's effective value of each option, wherever it was set.
set -euo pipefail
NAME=${1:?usage: librbd-counters.sh NAME [LABEL]}
SOCK=/run/orbit-microvm-spike/$NAME-admin/ceph.asok
[ -S "$SOCK" ] || { echo "no admin socket at $SOCK (start the daemon with QSD_ADMIN=1)" >&2; exit 1; }
a() { timeout 20 ceph --admin-daemon "$SOCK" "$@"; }
counters=$(a perf dump | jq -r '
  [to_entries[] | select(.key | startswith("librbd-")) | .value | to_entries[]
   | select(.key == "wr" or (.key | test("flush")))
   | "\(.key)=\(if (.value | type) == "object" then (.value.avgcount // .value) else .value end)"] | join(" ")')
cfg=""
for opt in rbd_cache_policy rbd_cache_writethrough_until_flush rbd_cache; do
  cfg+=" $opt=$(a config get "$opt" | jq -r --arg o "$opt" '.[$o]')"
done
echo "LIBRBD ${2:-$NAME} $counters |$cfg"
