#!/usr/bin/env bash
# Move every visible task list into labels and projects: run scripts/task-list-migration.sql batch after batch until
# it answers `done` (docs/task-list-removal-design.md §4). It writes production rows, needs the owner's go, and runs
# after the release that answers 410 to list writes. Read scripts/task-list-migration-dry-run.sql's report first.
#
#   PSQL="docker compose exec -T postgres psql -U orbit -d orbit" scripts/task-list-migration.sh <new directory>
#   DATABASE_URL=postgresql://… scripts/task-list-migration.sh <new directory>
#
# The directory must not exist yet. It gets the rows as they were, as CSV, to put them back by hand if it ever comes
# to that; list titles and instructions are in them, so it stays on the database's host. A batch that fails is tried
# again after 1 s, up to 10 times in a row; a refusal stops at once. Safe to run again: it carries on where it
# stopped, into another new directory.
set -euo pipefail

DIR="${1:?name a new directory for the rows as they are now}"
SQL="$(dirname "${BASH_SOURCE[0]}")/task-list-migration.sql"
if [ -n "${PSQL:-}" ]; then
  read -r -a PSQL_CMD <<<"$PSQL"
else
  : "${DATABASE_URL:?set DATABASE_URL, or PSQL to the command that reaches the database}"
  PSQL_CMD=(psql "$DATABASE_URL")
fi
run() { "${PSQL_CMD[@]}" -X -v ON_ERROR_STOP=1 -At -f -; }

umask 077
mkdir "$DIR"
save() { run <<<"COPY ($2) TO STDOUT WITH (FORMAT csv, HEADER)" >"$DIR/$1.csv"; }
save task_list "SELECT * FROM task_list ORDER BY id"
save task_list_revision "SELECT * FROM task_list_revision ORDER BY id"
save task "SELECT id, list_id, labels, auto_run_when_ready, dispatch_hold FROM task WHERE list_id IS NOT NULL ORDER BY id"
save project "SELECT id, instructions, max_concurrent_tasks FROM project
  WHERE id IN (SELECT project_id FROM task WHERE list_id IS NOT NULL) ORDER BY id"
echo "saved the rows as they were in $DIR"

failures=0
while :; do
  if out="$(run <"$SQL" 2>&1)"; then
    failures=0
    result="$(grep -E '^(done$|list )' <<<"$out" | tail -1)" || { echo "no result in: $out" >&2; exit 1; }
    echo "$result"
    [ "$result" != done ] || break
    continue
  fi
  echo "batch failed: $out" >&2
  if grep -q TASK_LIST_MIGRATION_REFUSED <<<"$out"; then exit 1; fi
  failures=$((failures + 1))
  [ "$failures" -lt 10 ] || exit 1
  sleep 1
done
