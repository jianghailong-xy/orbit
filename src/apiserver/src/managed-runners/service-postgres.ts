/**
 * The Postgres preset of a hosted service (docs/cloud-services-design.md §9.9): one component Orbit configures whole.
 * The App that asks for it gives a name and nothing else.
 */

/** A new minor version is a new pin here, taken by the next deploy that names the preset. A new major version is not: it needs pg_upgrade. */
export const POSTGRES_IMAGE = 'postgres:17.12-bookworm@sha256:b05ed042e6779f57c6a9b67eb475035c254a7ac8b6dfb1280491aa5bd83da3b8';
export const POSTGRES_PORT = 5432;
export const POSTGRES_DATA_PATH = '/var/lib/postgresql/data';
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
exec "$bin/postgres" -D "$data" -c listen_addresses=localhost -c port=${POSTGRES_PORT} \\
  -c unix_socket_directories=/tmp -c dynamic_shared_memory_type=mmap`;

/** The address by the database's name in /etc/hosts. */
export const databaseUrl = (component: string, password: string): string =>
  `postgresql://app:${password}@${component}:${POSTGRES_PORT}/app`;
