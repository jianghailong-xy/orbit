#!/bin/bash
# RELAY-SLOW (task 359uHmaoUfHEkcWT74oXB): time the .3 exec relay and the worktree mount from a Cloud session.
# usage: relay-measure.sh <sandbox-id> <label> [poll]   — run from the session's worktree root.
# "poll" runs a tight `orbit sandbox list` poller (as on 2026-12-06 07:50Z) during the mount steps.
set -u
ID=$1; LABEL=$2; POLL=${3:-}
OUT=tmp/relay-slow; mkdir -p "$OUT"
now(){ date +%s.%N; }
el(){ python3 -c "print(f'{$2-$1:.3f}')"; }
log(){ echo "$(date -u +%H:%M:%S.%3N) [$LABEL] $*"; }

# The runner: the oldest process whose command line names orbit.
RP=$(ps -eo pid,etimes,args --no-headers | awk '/[o]rbit/ {print $2, $1}' | sort -rn | head -1 | awk '{print $2}')
log "runner pid $RP: $(tr '\0' ' ' </proc/$RP/cmdline | cut -c1-120)"
CG=/sys/fs/cgroup
log "cgroup cpu.max=$(cat $CG/cpu.max 2>/dev/null) memory.max=$(cat $CG/memory.max 2>/dev/null) nproc=$(nproc)"
log "worktree: $(git ls-files | wc -l) tracked files; $(find . -path ./.git -prune -o -print | wc -l) entries; $(du -sh --exclude=.git . | cut -f1)"

# Sampler: every 0.5 s, the runner's CPU ticks and RSS, the pod cgroup's throttling, memory and MemAvailable.
( while :; do
    s=$(awk '{print $14+$15}' /proc/$RP/stat 2>/dev/null); r=$(awk '/VmRSS/ {print $2}' /proc/$RP/status 2>/dev/null)
    io=$(awk '/^rchar|^wchar/ {printf "%s=%s ", substr($1,1,5), $2}' /proc/$RP/io 2>/dev/null)
    th=$(awk '/throttled_usec|nr_throttled|usage_usec/ {printf "%s=%s ", $1, $2}' $CG/cpu.stat 2>/dev/null)
    echo "$(date +%s.%N) ticks=$s rssKiB=$r $io$th memcur=$(cat $CG/memory.current 2>/dev/null) avail=$(awk '/MemAvailable/ {print $2}' /proc/meminfo) load=$(cut -d' ' -f1 /proc/loadavg)"
    sleep 0.5
  done ) > "$OUT/sample-$LABEL.txt" 2>&1 &
SAMPLER=$!
trap 'kill $SAMPLER 2>/dev/null; [ -n "${POLLER:-}" ] && kill $POLLER 2>/dev/null' EXIT

# 1. The exec relay without a mount: setup, then 32 MiB each way (the CLI process dials the apiserver itself).
t0=$(now); orbit sandbox exec "$ID" -- true; t1=$(now); log "exec setup (true): $(el $t0 $t1) s"
t0=$(now); n=$(orbit sandbox exec "$ID" -- sh -c 'head -c 33554432 /dev/zero' | wc -c); t1=$(now)
log "exec sandbox->runner: $n bytes in $(el $t0 $t1) s"
t0=$(now); n=$(head -c 33554432 /dev/zero | orbit sandbox exec "$ID" -- sh -c 'wc -c'); t1=$(now)
log "exec runner->sandbox: $n bytes in $(el $t0 $t1) s"

# A 64 MiB file in the worktree (tmp/ is git-ignored; the mount includes ignored files).
[ -f "$OUT/big.bin" ] || head -c 67108864 /dev/urandom > "$OUT/big.bin"

if [ "$POLL" = poll ]; then
  ( end=$((SECONDS+150)); c=0; while [ $SECONDS -lt $end ]; do orbit sandbox list --json >/dev/null 2>&1; c=$((c+1)); done; echo "poller: $c calls" ) &
  POLLER=$!; log "poller started"
fi

# Inside the sandbox: every 0.2 s for 40 s, the bytes read and written by `ctl` and the daemon (__mountd).
sbsample(){
  orbit sandbox exec "$ID" -- sh -c 'for i in $(seq 1 200); do t=$(date +%s.%N); ps -eo pid,args | awk '"'"'$2=="/.orbit/init" && ($3=="ctl" || $3=="__mountd") {print $1, $3"_"$4}'"'"' | while read p a; do echo "$t $p $a $(awk '"'"'/^rchar|^wchar/ {printf "%s=%s ", substr($1,1,5), $2}'"'"' /proc/$p/io 2>/dev/null)"; done; sleep 0.2; done' > "$OUT/sandbox-$LABEL-$1.txt" 2>&1
}
mountround(){
  local k=$1
  sbsample $k & SB=$!; sleep 2
  t0=$(now); m=$(orbit sandbox mount "$ID" --json 2>&1); rc=$?; t1=$(now)
  log "mount $k: rc=$rc in $(el $t0 $t1) s: $(echo "$m" | tr -d '\n' | cut -c1-300)"
  t0=$(now); r=$(orbit sandbox exec "$ID" -- sh -c 'grep -c " fuse" /proc/self/mountinfo; s=$(date +%s.%N); wc -c < /mnt/worktree/tmp/relay-slow/big.bin; e=$(date +%s.%N); echo "cold $s $e"; s=$(date +%s.%N); cat /mnt/worktree/tmp/relay-slow/big.bin > /dev/null; e=$(date +%s.%N); echo "readall $s $e"; s=$(date +%s.%N); cat /mnt/worktree/tmp/relay-slow/big.bin > /dev/null; e=$(date +%s.%N); echo "again $s $e"' 2>&1); t1=$(now)
  echo "$r" | while read -r w a b; do case $w in cold|readall|again) log "mount $k: $w read of 64 MiB in $(el $a $b) s";; *) log "mount $k: $w $a $b";; esac; done
  t0=$(now); u=$(orbit sandbox unmount "$ID" --json 2>&1); t1=$(now)
  log "unmount $k: in $(el $t0 $t1) s: $(echo "$u" | tr -d '\n' | cut -c1-200)"
  wait $SB 2>/dev/null
  log "sandbox-side samples $k: $(wc -l < "$OUT/sandbox-$LABEL-$k.txt") lines"
  sleep 3
}
mountround 1; mountround 2; mountround 3
[ -n "${POLLER:-}" ] && { kill $POLLER 2>/dev/null; wait $POLLER 2>/dev/null; }
kill $SAMPLER; wait $SAMPLER 2>/dev/null
# Summary of the samples: runner CPU % per interval at its highest, throttling, memory.
python3 - "$OUT/sample-$LABEL.txt" <<'PY'
import sys,re
rows=[]
for line in open(sys.argv[1]):
    p=line.split(); t=float(p[0]); kv=dict(x.split('=',1) for x in p[1:] if '=' in x)
    rows.append((t,kv))
hz=100; cpu=[]
for (t0,a),(t1,b) in zip(rows,rows[1:]):
    try: cpu.append(100*(int(b['ticks'])-int(a['ticks']))/hz/(t1-t0))
    except: pass
f=lambda k:[int(kv[k]) for _,kv in rows if kv.get(k,'').isdigit()]
th=f('throttled_usec'); av=f('avail'); rss=f('rssKiB'); mc=f('memcur')
print(f"samples={len(rows)} runnerCPU% max={max(cpu or [0]):.0f} mean={sum(cpu)/max(len(cpu),1):.0f}")
if th: print(f"cgroup throttled_usec delta={th[-1]-th[0]} nr_throttled delta={f('nr_throttled')[-1]-f('nr_throttled')[0]}")
if av: print(f"MemAvailable KiB min={min(av)} max={max(av)}; runner RSS KiB max={max(rss or [0])}; memory.current max={max(mc or [0])}")
PY
