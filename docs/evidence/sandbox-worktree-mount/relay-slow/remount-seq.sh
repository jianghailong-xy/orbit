#!/bin/bash
# RELAY-SLOW: replay REMOUNT-LIVE's 2026-12-06 sequence on .3 with timings: a mount with a local dir, a SIGKILL of
# the daemon and its remake, an explicit unmount, then mount again (twice). Run from a session process, not bg_run.
# usage: remount-seq.sh <sandbox-id> <label>
set -u
ID=$1; LABEL=$2; OUT=tmp/relay-slow; mkdir -p "$OUT"
now(){ date +%s.%N; }
el(){ python3 -c "print(f'{$2-$1:.3f}')"; }
log(){ echo "$(date -u +%H:%M:%S.%3N) [$LABEL] $*"; }
state(){ orbit sandbox list --json 2>/dev/null | python3 -c "
import json,sys
d=json.load(sys.stdin); d=d.get('sandboxes',d) if isinstance(d,dict) else d
for s in d:
    if s.get('id')=='$ID': m=s.get('mount') or {}; print(m.get('mountId'), m.get('state'), m.get('attached'), m.get('endReason'))
"; }
inside='grep -c " fuse" /proc/self/mountinfo; ps -eo pid,args | awk '"'"'$2=="/.orbit/init" && $3=="__mountd" {print "daemon", $1}'"'"
[ -f "$OUT/big.bin" ] || head -c 67108864 /dev/urandom > "$OUT/big.bin"
read64(){ orbit sandbox exec "$ID" -- sh -c 's=$(date +%s.%N); cat /mnt/worktree/tmp/relay-slow/big.bin > /dev/null; e=$(date +%s.%N); echo "$s $e"' 2>&1 | { read a b; [ -n "${b:-}" ] && log "$1: 64 MiB read in $(el $a $b) s" || log "$1: read failed: $a"; }; }
mount(){ t0=$(now); m=$(orbit sandbox mount "$ID" --local remount-local --json 2>&1); rc=$?; t1=$(now); log "$1: rc=$rc in $(el $t0 $t1) s: $(echo "$m" | tr -d '\n' | cut -c1-250)"; }

mount "mount A"; log "state: $(state)"; log "inside: $(orbit sandbox exec "$ID" -- sh -c "$inside" | tr '\n' ' ')"
read64 "mount A"
t0=$(now); k=$(orbit sandbox exec "$ID" -- sh -c 'P=$(ps -eo pid,args | awk '"'"'$2=="/.orbit/init" && $3=="__mountd" {print $1; exit}'"'"'); kill -KILL $P && echo killed $P' 2>&1); log "kill: $k"
for i in $(seq 1 30); do s=$(state); case "$s" in *RUNNING\ True*) log "remade after $(el $t0 $(now)) s: $s"; break;; esac; sleep 0.5; done
log "state: $(state)"; log "inside: $(orbit sandbox exec "$ID" -- sh -c "$inside" | tr '\n' ' ')"
read64 "remade"
t0=$(now); u=$(orbit sandbox unmount "$ID" --json 2>&1); log "unmount in $(el $t0 $(now)) s: $(echo "$u" | tr -d '\n' | cut -c1-200)"
sleep 3
mount "mount B"; sleep 1; log "state: $(state)"; log "inside: $(orbit sandbox exec "$ID" -- sh -c "$inside" | tr '\n' ' ')"
read64 "mount B"
sleep 15; log "state after 15 s: $(state)"
t0=$(now); u=$(orbit sandbox unmount "$ID" --json 2>&1); log "unmount in $(el $t0 $(now)) s: $(echo "$u" | tr -d '\n' | cut -c1-200)"
sleep 3
mount "mount C"; sleep 15; log "state after 15 s: $(state)"; read64 "mount C"
t0=$(now); u=$(orbit sandbox unmount "$ID" --json 2>&1); log "final unmount: $(echo "$u" | tr -d '\n' | cut -c1-200)"
