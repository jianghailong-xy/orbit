/**
 * The Postgres preset of a hosted service (docs/cloud-services-design.md §9.9): one component Orbit configures whole.
 * The App that asks for it gives a name and nothing else.
 */

/** A new minor version is a new pin here, taken by the next deploy that names the preset. A new major version is not: it needs pg_upgrade. */
export const POSTGRES_IMAGE = 'postgres:17.12-bookworm@sha256:b05ed042e6779f57c6a9b67eb475035c254a7ac8b6dfb1280491aa5bd83da3b8';
export const POSTGRES_PORT = 5432;
export const POSTGRES_DATA_PATH = '/var/lib/postgresql/data';
/** Where the database leaves its log for the backups (src/sandbox-init/service_wal.go). */
const POSTGRES_ARCHIVE = `${POSTGRES_DATA_PATH}/archive`;
/** Kept with the App's secrets, and given to this component alone. */
export const POSTGRES_PASSWORD = 'POSTGRES_PASSWORD';
/** What Orbit gives each component that starts after the database. */
export const DATABASE_URL = 'DATABASE_URL';

/**
 * The first start makes the cluster beside its final place and renames it once it is whole, so a start cut short begins
 * again. Single-user mode exits 0 whatever its statements did, so it is asked whether the database is there. `app` owns
 * that database and is no superuser. The password is letters, digits, "-" and "_".
 *
 * /dev/shm is 64 MB, which parallel queries overrun: their memory is mapped from files instead (§9.3).
 *
 * Each segment of the log goes to POSTGRES_ARCHIVE, compressed and synced, and service-backups.ts sends it on. One is
 * finished at least every minute there is a change. checkpoint_timeout is a part of that: the process that looks at
 * archive_timeout sleeps that long after a start, which by default is 5 minutes. A segment is kept only while someone
 * collects them, which the file `wanted` says: on a server without backups they would fill the volume.
 */
export const POSTGRES_COMMAND = `set -eu
bin=/usr/lib/postgresql/17/bin data=${POSTGRES_DATA_PATH}/pgdata
umask 077
if [ ! -s "$data/PG_VERSION" ]; then
  rm -rf "$data.new"
  "$bin/initdb" -D "$data.new" -U postgres --auth-local=peer --auth-host=scram-sha-256 --data-checksums \\
    --encoding=UTF8 --locale-provider=builtin --locale=C.UTF-8
  printf '%s\\n' "CREATE ROLE app LOGIN PASSWORD '$${POSTGRES_PASSWORD}'" 'CREATE DATABASE app OWNER app' 'SELECT datname FROM pg_database' |
    "$bin/postgres" --single -D "$data.new" -c log_min_error_statement=panic -c dynamic_shared_memory_type=mmap postgres |
    grep 'datname = "app"' >/dev/null
  sync
  mv "$data.new" "$data"
  sync
fi
unset ${POSTGRES_PASSWORD}
mkdir -p ${POSTGRES_ARCHIVE}
exec "$bin/postgres" -D "$data" -c listen_addresses=localhost -c port=${POSTGRES_PORT} \\
  -c unix_socket_directories=/tmp -c dynamic_shared_memory_type=mmap \\
  -c archive_mode=on -c archive_timeout=60 -c checkpoint_timeout=60 \\
  -c archive_command='d=${POSTGRES_ARCHIVE} f=$d/%f; [ -n "$(find $d/wanted -mmin -1440)" ] || exit 0; gzip -1 <%p >$f.tmp && touch -r %p $f.tmp && sync $f.tmp && mv $f.tmp $f.gz && sync $d'`;

/** The address by the database's name in /etc/hosts. */
export const databaseUrl = (component: string, password: string): string =>
  `postgresql://app:${password}@${component}:${POSTGRES_PORT}/app`;

/** Whether this database hands over its log. One deployed before it did takes that up with its next deploy. */
export const archivesLog = (command: string): boolean => command.includes('-c archive_mode=on');
