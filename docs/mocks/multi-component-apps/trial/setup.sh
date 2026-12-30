. /work/trial/lib.sh
echo "kernel: $(uname -r)"; echo "me: $(id -u)"; grep -E 'Cap(Eff|Bnd)|NoNewPrivs' /proc/self/status; df -hT / /dev/shm | cat; ls /usr/lib/postgresql
echo "root start:"; $BIN/postgres -D /nope 2>&1 | head -2
id postgres || useradd -r postgres; id webapp 2>/dev/null || useradd -r webapp
mkdir -p /data /srv/web; chmod 755 /data; install -d -o postgres -g postgres -m 700 $PGD; touch /data/pg.log; chown postgres /data/pg.log
as postgres initdb -D $PGD --data-checksums -A trust | tail -3
cat >> $PGD/postgresql.conf <<C
fsync=on
synchronous_commit=on
full_page_writes=on
C
pgstart && q -c "select version()" -c "show shared_memory_type" -c "show dynamic_shared_memory_type" -c "show wal_sync_method" -c "show data_checksums"
q -c "create table acks(id bigint primary key, w int, pad text)" -c "create sequence s"
as postgres pg_test_fsync -s 1 -f /data/pg/fsync.tmp 2>&1 | head -14
