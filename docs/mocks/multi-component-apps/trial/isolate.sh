. /work/trial/lib.sh
try() { local name=$1; shift; if "$@" >/tmp/o 2>&1; then echo "$name: ALLOWED"; else echo "$name: blocked ($(tail -1 /tmp/o | cut -c1-90))"; fi; }
PG=$(head -1 $PGD/postmaster.pid)
as postgres env DB_SECRET=topsecret sleep 60 & sleep .5; S=$(pgrep -u postgres -x sleep | head -1)
echo "web id: $(as webapp id)"
try "web reads database files" as webapp ls $PGD
try "web reads db process environment" as webapp cat /proc/$S/environ
try "web kills Postgres" as webapp kill -9 $PG
try "web becomes root" as webapp setpriv --reuid=0 true
try "web writes its own dir" as webapp true
as webapp bash -c 'id -u; grep CapEff /proc/self/status'
echo "db over localhost: $(as webapp psql -h 127.0.0.1 -p 5433 -U postgres -d postgres -Atc 'select 1' 2>&1)"
grep -q ' db$' /etc/hosts || echo '127.0.0.1 db' >> /etc/hosts; echo "alias db: $(as webapp psql -h db -p 5433 -U postgres -d postgres -Atc 'select 1' 2>&1)"
echo "clean stop with an open client:"; (as webapp psql -h 127.0.0.1 -p 5433 -U postgres -d postgres -c 'select pg_sleep(90)' >/dev/null 2>&1 &) ; sleep 1
s=$(date +%s); kill -TERM $PG; for i in $(seq 1 22); do kill -0 $PG 2>/dev/null || break; sleep 1; done; kill -0 $PG 2>/dev/null && echo "SIGTERM: still up after $(( $(date +%s)-s )) s" || echo "SIGTERM: down in $(( $(date +%s)-s )) s"
if kill -0 $PG 2>/dev/null; then s=$(date +%s%N); kill -INT $PG; while kill -0 $PG 2>/dev/null; do sleep .1; done; echo "SIGINT: down in $(( ($(date +%s%N)-s)/1000000 )) ms"; fi
pgstart
