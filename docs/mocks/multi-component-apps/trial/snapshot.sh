. /work/trial/lib.sh
ms() { echo $(( ($(date +%s%N)-$1)/1000000 )); }
q -c "create table if not exists big as select g id, repeat(md5(g::text),30) t from generate_series(1,600000) g" -c checkpoint
echo "data: $(du -sh $PGD | cut -f1)"; before=$(q -c "select count(*)||':'||sum(hashtext(t)) from big")
as postgres pg_ctl -D $PGD -m fast -w stop >/dev/null
t=$(date +%s%N); cp -a --reflink=always $PGD /data/ref 2>/tmp/e && echo "reflink copy: $(ms $t) ms" || { echo "reflink: unavailable ($(tail -1 /tmp/e | cut -c1-100))"; rm -rf /data/ref; }
t=$(date +%s%N); cp -a $PGD /data/snap; sync; echo "plain copy: $(ms $t) ms"
pgstart; q -c "alter table big drop column t" -c "drop table acks"; as postgres pg_ctl -D $PGD -m fast -w stop >/dev/null; echo "bad migration applied"
t=$(date +%s%N); mv $PGD /data/failed; mv /data/snap $PGD; pgstart; echo "swap back and start: $(ms $t) ms"
[ "$before" = "$(q -c "select count(*)||':'||sum(hashtext(t)) from big")" ] && echo "restored data identical" || echo "RESTORE DIFFERS"
rm -rf /data/failed
# Point-in-time restore from a base backup and archived WAL.
install -d -o postgres -g postgres /data/arch
q -c "alter system set archive_mode=on" -c "alter system set archive_command='test ! -f /data/arch/%f && cp %p /data/arch/%f'" -c "alter system set archive_timeout='60s'"
as postgres pg_ctl -D $PGD -m fast -w stop >/dev/null; pgstart
t=$(date +%s%N); as postgres pg_basebackup -h $SOCK -p 5433 -D /data/base -c fast -X none 2>/dev/null; echo "base backup: $(ms $t) ms"
q -c "create table pit(n int)" -c "insert into pit values(1)"; sleep 2; at=$(q -c "select now()"); sleep 2; q -c "delete from pit" -c "select pg_switch_wal()" >/dev/null; sleep 3
as postgres bash -c "cp -a /data/base /data/pitr && chmod 700 /data/pitr && touch /data/pitr/recovery.signal && echo \"restore_command='cp /data/arch/%f %p'
recovery_target_time='$at'
recovery_target_action=promote
archive_mode=off\" >> /data/pitr/postgresql.auto.conf"
t=$(date +%s%N); pgstart /data/pitr 5434 && sleep 1 && echo "PITR: live rows=$(q -c 'select count(*) from pit') restored rows=$(P=5434 q -c 'select count(*) from pit') in $(ms $t) ms"
as postgres pg_ctl -D /data/pitr -m immediate -w stop >/dev/null; rm -rf /data/pitr /data/base
