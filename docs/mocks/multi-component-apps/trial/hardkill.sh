#!/bin/bash
# Runs on the runner: acknowledged ids are kept here, outside the sandbox.
O=/root/.orbit/bin/orbit; S=3iys1zmXFOEgYaoS6QDuUg; D=/tmp/apptrial
state() { $O sandbox list --query $S --json | python3 -c 'import json,sys; r=json.load(sys.stdin)["sandboxes"][0]; print(r["state"], r["stopReason"], r["failure"])'; }
$O sandbox cp $D/pitr.sh $S:/work/trial; $O sandbox cp $D/hog.py $S:/work/trial
echo "=== pitr"; timeout 200 $O sandbox exec $S -- bash /work/trial/pitr.sh 2>&1
rm -f $D/ext.*; for r in 1 2 3; do
  echo "=== forced stop $r"
  for w in 1 2 3; do $O sandbox exec $S -- bash /work/trial/writer.sh $w > $D/ext.$r.$w 2>/dev/null & done
  sleep 8; timeout 90 $O sandbox exec $S -- python3 /work/trial/hog.py >/dev/null 2>&1; echo "hog exit $?"
  for i in $(seq 1 30); do s=$(state); case $s in RUNNING*) sleep 3;; *) break;; esac; done; echo "after hog: $s"
  case $s in RUNNING*) echo "sandbox did not stop"; kill $(jobs -p) 2>/dev/null; exit 2;; esac
  wait; for i in $(seq 1 30); do case $(state) in STOPPED*|FAILED*) break;; esac; sleep 3; done
  $O sandbox wake $S >/dev/null || exit 3
  until $O sandbox exec $S -- true 2>/dev/null; do sleep 3; done
  cat $D/ext.*.? > $D/extall; echo "acks recorded outside: $(wc -l < $D/extall)"; $O sandbox cp $D/extall $S:/work/trial
  $O sandbox exec $S -- bash -c '. /work/trial/lib.sh; ls $PGD/postmaster.pid && echo "unclean stop confirmed"; rm -f $PGD/postmaster.pid; t=$(date +%s%N); pgstart || tail -8 /data/pg.log; echo "recovered in $(( ($(date +%s%N)-t)/1000000 )) ms"; grep -c "not properly shut down\|was interrupted" /data/pg.log; bash /work/trial/verify.sh /work/trial/extall; as postgres pg_amcheck -h $SOCK -p 5433 -d postgres --install-missing --heapallindexed && echo amcheck=ok' 2>&1
done
$O sandbox exec $S -- bash -c '. /work/trial/lib.sh; as postgres pg_ctl -D $PGD -m fast -w stop >/dev/null; as postgres pg_checksums --check -D $PGD' 2>&1 | grep -i bad
