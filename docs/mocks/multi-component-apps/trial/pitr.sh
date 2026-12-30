. /work/trial/lib.sh
ms() { echo $(( ($(date +%s%N)-$1)/1000000 )); }
install -d -o postgres -g postgres -m 700 /data/bk /data/arch
q -c "drop table if exists pit" -c "show archive_mode" -c "show archive_timeout"
t=$(date +%s%N); as postgres pg_basebackup -h $SOCK -p 5433 -D /data/bk/pitr -c fast -X none 2>&1 | grep -v NOTICE; echo "base backup: $(ms $t) ms, $(du -sh /data/bk/pitr | cut -f1)"
q -c "create table pit(n int)" -c "insert into pit values(1)"; sleep 2; at=$(q -c "select now()"); sleep 2; q -c "delete from pit"; q -c "select pg_switch_wal()" >/dev/null; sleep 3
printf "%s\n" "restore_command='cp /data/arch/%f %p'" "recovery_target_time='$at'" "recovery_target_action=promote" "archive_mode=off" >> /data/bk/pitr/postgresql.auto.conf
as postgres touch /data/bk/pitr/recovery.signal
t=$(date +%s%N); pgstart /data/bk/pitr 5434 || tail -5 /data/pg.log
for i in $(seq 1 60); do r=$(P=5434 q -c 'select pg_is_in_recovery()' 2>/dev/null); [ "$r" = f ] && break; sleep .5; done
echo "PITR: live rows=$(q -c 'select count(*) from pit') restored rows=$(P=5434 q -c 'select count(*) from pit'), $(ms $t) ms"
as postgres pg_ctl -D /data/bk/pitr -m immediate -w stop >/dev/null; rm -rf /data/bk
q -c "create table if not exists acks(id bigint primary key, w int, pad text)"; q -c "create sequence if not exists s"
