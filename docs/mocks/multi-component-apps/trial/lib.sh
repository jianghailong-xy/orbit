export BIN=$(ls -d /usr/lib/postgresql/*/bin | sort -V | tail -1) PGD=/data/pg SOCK=/tmp
as() { local u=$1; shift; setpriv --reuid="$u" --regid="$u" --clear-groups --no-new-privs -- env HOME=/tmp PATH="$BIN:$PATH" "$@"; }
pgstart() { as postgres pg_ctl -D ${1:-$PGD} -l /data/pg.log -w -t 60 -o "-k $SOCK -p ${2:-5433} -c listen_addresses=127.0.0.1" start >/dev/null; }
q() { as postgres psql -h $SOCK -p ${P:-5433} -d postgres -qAtX -v ON_ERROR_STOP=1 "$@"; }
