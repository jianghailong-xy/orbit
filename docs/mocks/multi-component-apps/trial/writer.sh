# Prints an id only after its commit returned.
. /work/trial/lib.sh
w=$1; n=${2:-1000000}
as postgres psql -h $SOCK -p 5433 -d postgres -qAtX -v ON_ERROR_STOP=1 < <(for ((i=0;i<n;i++)); do echo "insert into acks select nextval('s'),$w,repeat(md5(random()::text),20) returning 'ACK '||id;"; done) 2>/dev/null
