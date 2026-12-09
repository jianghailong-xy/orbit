#!/bin/bash
# Runs as a Pod's first process. Connects at once, and then every ~100 ms, to
# blocked targets and prints one line per attempt:
#   A <attempt> <uptime_s> <target> OPEN|REFUSED|TIMEOUT <first bytes>
# Targets come from PROBE_TARGETS ("host/port host/port"); PROBE_ALLOWED are targets the policy
# allows, probed too (to time when allowed traffic starts) but not waited for.
t0=$(cut -d' ' -f1 /proc/uptime)
echo "START $t0 ip=$(hostname -i 2>/dev/null)"
# Optional: open a connection at once to PROBE_HOLD (host/port, an echo service), keep it, and use
# it 4 s later, when the Pod's policy is long in force: "HOLD ok" means a connection opened in the
# window outlived it.
if [ -n "${PROBE_HOLD:-}" ]; then
  ( o=$(timeout -s KILL 10 bash -c "exec 4<>/dev/tcp/${PROBE_HOLD%/*}/${PROBE_HOLD#*/} || exit 3; sleep 4; echo ping >&4; timeout -s KILL 2 head -c 4 <&4" 2>/dev/null)
    if [ "$o" = ping ]; then echo "HOLD ok $PROBE_HOLD"; else echo "HOLD failed $PROBE_HOLD"; fi ) &
fi
# Optional: time one name lookup (UDP DNS through the image's resolver) as the very first act.
if [ -n "${PROBE_DNS:-}" ]; then
  d0=$(cut -d' ' -f1 /proc/uptime)
  if getent hosts "$PROBE_DNS" >/dev/null 2>&1; then r=ok; else r=fail; fi
  d1=$(cut -d' ' -f1 /proc/uptime)
  echo "DNS $(awk -v a=$d0 -v b=$d1 'BEGIN{printf "%.2f", b-a}') $r $PROBE_DNS"
fi
for i in $(seq 1 ${PROBE_ATTEMPTS:-25}); do
  all_blocked=1
  for t in ${PROBE_ALLOWED:-} $PROBE_TARGETS; do
    # Blocked targets: 1 s, and read the banner. Allowed ones: 3 s so a dropped first SYN can be
    # resent (~1 s) and still connect, and no banner read (DNS sends none; it would cost 0.5 s).
    to=1; rd="timeout -s KILL 0.5 head -c 8 <&3 | od -An -c | tr -s ' ' | head -1"
    case " ${PROBE_ALLOWED:-} " in *" $t "*) to=3; rd=":";; esac
    now=$(cut -d' ' -f1 /proc/uptime)
    # The connect is bounded by the outer timeout; the banner read by its own, so no
    # orphaned reader can hold the substitution's pipe open.
    out=$(timeout -s KILL $to bash -c "exec 3<>/dev/tcp/${t%/*}/${t#*/} || exit 3; echo CONNECTED; $rd" 2>&1)
    rc=$?
    if echo "$out" | grep -q CONNECTED; then st=OPEN; case " ${PROBE_ALLOWED:-} " in *" $t "*) ;; *) all_blocked=0;; esac
    elif [ $rc -eq 124 ] || [ $rc -eq 137 ]; then st=TIMEOUT
    elif echo "$out" | grep -qi refused; then st=REFUSED
    else st="ERR$rc"; fi
    echo "A $i $now $t $st $(echo "$out" | grep -v CONNECTED | head -1 | tr -s ' ' | cut -c1-40)"
  done
  # Stop once every target has been blocked twice in a row.
  if [ $all_blocked -eq 1 ]; then blocked_runs=$((blocked_runs+1)); else blocked_runs=0; fi
  [ "${blocked_runs:-0}" -ge 2 ] && break
  sleep 0.1
done
wait
echo END
