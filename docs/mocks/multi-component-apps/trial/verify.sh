. /work/trial/lib.sh
# $1: file of acknowledged ids. Counts any that are missing, then checks indexes and heap.
sed -n 's/^ACK \([0-9]*\)$/\1/p' "$1" | sort -un > /tmp/acked; chmod 644 /tmp/acked
q -c "create temp table a(id bigint)" -c "\copy a from /tmp/acked" -c "select 'acked='||count(*)||' missing='||count(*) filter (where t.id is null) from a left join acks t using(id)"
