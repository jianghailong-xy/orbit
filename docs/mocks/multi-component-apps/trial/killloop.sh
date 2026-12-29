. /work/trial/lib.sh
: > /tmp/acks.log
for r in $(seq 1 15); do
  for w in 1 2 3 4; do bash /work/trial/writer.sh $w >> /tmp/acks.$w.log & done
  sleep $(awk -v s=$RANDOM 'BEGIN{print 0.7+(s%1500)/1000}')
  pkill -9 -u postgres -x postgres; wait 2>/dev/null
  while pgrep -u postgres -x postgres >/dev/null; do sleep .1; done; rm -f $PGD/postmaster.pid
  t=$(date +%s%N); pgstart || { echo "round $r FAILED TO START"; tail -5 /data/pg.log; exit 1; }
  echo "round $r recovered in $(( ($(date +%s%N)-t)/1000000 )) ms"
done
cat /tmp/acks.[1-4].log > /tmp/acks.log; bash /work/trial/verify.sh /tmp/acks.log
as postgres pg_amcheck -h $SOCK -p 5433 -d postgres --install-missing --heapallindexed && echo amcheck=ok
as postgres pg_ctl -D $PGD -m fast -w stop >/dev/null; as postgres pg_checksums --check -D $PGD; pgstart
