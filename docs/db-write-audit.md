# The database write audit

Every place the API server writes to PostgreSQL, what each one locks, and what each one does about
a conflict the server itself raised.

The list is not this document. It is
[`src/apiserver/src/common/db-write-inventory.ts`](../src/apiserver/src/common/db-write-inventory.ts),
because a list in prose is a list that stops being true. This page says what the shape of that
inventory means, what the audit found, and how to re-run the evidence.

## Why a list

"Retry a transaction the server threw away" is one sentence, and it is not enough on its own.
Whether re-running a unit of work is *correct* depends on three things that cannot be read off the
code's shape:

- **identity** — what makes a re-run the same request rather than a second one;
- **replayability** — whether everything the closure decides is re-derived inside it, from rows it
  locked, rather than carried in from a snapshot the server has discarded;
- **effects** — whether anything outside the database was already told the first attempt happened.

So each is stated per entry, and `db-write-inventory.spec.ts` re-scans the tree and fails when a
write appears, moves or changes shape without its entry moving with it.

## What is in it

| | what it is |
|---|---|
| `TRANSACTION_UNITS` | Owns a transaction. This is where the retry decision lives. |
| `TRANSACTION_PARTICIPANTS` | Writes only through a transaction client its caller owns. |
| `STATEMENT_UNITS` | Runs outside any transaction, in one of the classes `STATEMENT_CLASSES` describes. |
| `TRIGGER_WRITE_SOURCES` | Every live trigger, derived by replaying the migrations in order. |

For how many entries each one has, and how many triggers there are of each class, run

```
node scripts/sync-db-trigger-inventory.mjs --show
```

The trigger list is the half no scan of the TypeScript could find, and it is the half both
production deadlocks turned on: in each of them at least one wait edge came from a lock no
statement spelled. `takes` records what a trigger reaches for in *other* relations, following the
functions it calls — which is what makes
the cross-relation effects of every live trigger visible. Migration `0182_project_done_gate_acceptance_only` deliberately removes the
task/acceptance triggers: task-list writes are no longer acceptance writes and no longer reach
a project through that path.

## Reading a table's triggers

Before changing a write to a table, read what the write sets off:

```
node scripts/sync-db-trigger-inventory.mjs --show task
```

For each live trigger on the table it prints the class and purpose, the event, level and `WHEN`
condition, the function and the arguments passed to it, what it locks, writes or notifies elsewhere,
the migration that last restated the function, and the function's current body, followed by the
bodies of the functions it calls. `db-trigger-functions.pg.spec.ts` holds those bodies to a migrated
database's `pg_proc.prosrc`.

## Adding a trigger

1. Write the migration that creates the function and the trigger.
2. Run `node scripts/sync-db-trigger-inventory.mjs --write`, which rewrites `TRIGGER_WRITE_SOURCES`.
   Read the new entry's `takes` against [the canonical lock order](postgres-lock-order.md).
3. Add the function to `TRIGGER_PURPOSES` in
   [`db-trigger-purposes.ts`](../src/apiserver/src/common/db-trigger-purposes.ts): a class, and one
   sentence saying what it does to a write and why. The classes are described at the top of that
   file. The unit suite fails while a function has no entry.
4. A `rollout guard` also needs a `removalCondition`: what has to be true before the guard can go,
   stated as a fact about the code it protects against, not as a version or a date.

A migration that restates a function or drops a trigger needs step 2 as well, and the purpose
corrected or removed to match. `--show <table>` then prints the result.

## What the audit found

**One deadlock, in `WorkspacesService.reorder`.** It wrote its position updates in the order the
caller dragged them into. Two drags that move the same workspaces opposite ways send exactly
reversed arrays, so the two transactions took the same `workspace` rows in opposite orders — a
40P01 with no trigger and no foreign key in it, reaching a person as an unexplained failure on a
sidebar drag. The statements are now sorted by id, which changes when a row is locked and not what
it ends up saying; `RunnersService.reorderRunners` already did this, and
`SessionTagsService.setForSession` now orders its link inserts for the same reason.

`deadlock/reorder.pg.spec.ts` replays both: the pre-fix sequence, asserted to still produce exactly
one 40P01 with the two wait edges that close the ring, and the ordered sequence from both arrival
orders, asserted to commit with the stored positions still a permutation belonging to one whole
request.

**Every transaction boundary is retried unless its entry says why not.** A `TX_RETRIED` unit is pure
database work — the spec proves the "pure" half by scanning every closure for an external call — so
it re-runs whole through `withTransactionRetry`. A `TX_BARE` unit gets one attempt, and its entry
states that decision. Two units cap themselves at 2 attempts rather than 4: `TaskListsService.remove`
and `TasksService.deleteAndStopRuns` each carry a 60s per-attempt deadline for a cascade that can
run through tens of thousands of rows, and a cascade that size should absorb one collision rather
than spend four deadlines on the same one.

**No autocommit statement is retried, and that is structural rather than a judgement.** A single
statement has no transaction to re-run; wrapping one in `$transaction` purely so a retry loop had
something to hold would change what the statement is. They are covered by the global boundary's
typed 503 instead. The classes and their exposure are in `STATEMENT_CLASSES`.

**N12's device delivery is an inventoried outbox, not an exception to that rule.** The request
trigger writes the in-app item and push ledger inside the evidence transaction. The worker's
autocommit fences then (1) claim one due row with `FOR UPDATE SKIP LOCKED`, (2) record the APNs
outcome only while that lease and OPEN request still match, and (3) retire a repeated worker-crash
lease as DEAD. APNs is called between claim and receipt, never inside a retried transaction; the
stable logical/collapse keys make replay one notification rather than a second business fact.

**The former task-status residual is retired.** Migration `0182_project_done_gate_acceptance_only` removes the `AFTER` trigger that
used to take a project lock from a task-status write. This is a semantic change, not merely a lock
repair: [project completion](project-done-gate.md) no longer treats task-list state as an acceptance
fact, so there is no project acceptance write for `clearFailedForRetry` to serialize.

## Running the evidence

```
# unit, contract and static-guard suites (no database needed)
npm test -w @orbit/apiserver

# the real-PostgreSQL barriers, on a disposable server this script provisions and removes
scripts/deadlock-barrier.sh reorder     # the reversed sidebar reorder: control, then fix
scripts/deadlock-barrier.sh all         # every barrier gate, in the order they must run
```

`scripts/deadlock-barrier.sh` refuses to point at an Orbit business database: the role, database
and `system_identifier` are re-checked before the first write
(`src/apiserver/src/projects/coordinator-pg-test-safety.ts`). A run that is killed by its timeout
is red, never a pass.

## What the guard catches

Each of these was checked by breaking it on purpose:

| change | the test that fails |
|---|---|
| a new `updateMany` with no inventory entry | *every database write in the tree is in the inventory* |
| a unit that stops calling `withTransactionRetry` | the same test, on the shape mismatch |
| a `publishForUser` moved inside a closure | *nothing outside the database happens inside a transaction* |
| a local `e.code === '40P01'` helper | *40P01, 40001 and P2034 are decided in one place* |
| a migration widening a trigger's column list | *the installed triggers are the ones the inventory describes* |
| that widening accepted into the inventory | *the trigger that makes a task status write a two-lock operation…* |

## Related

- [The canonical lock order](postgres-lock-order.md) — the partial order the `locks` field of every
  entry is stated against, including the FK and trigger locks it counts.
- [The barrier fixture](postgres-deadlock-barrier.md) — the multi-connection harness every one of
  these replays runs on.
