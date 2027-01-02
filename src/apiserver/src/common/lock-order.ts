import type { Prisma } from '@prisma/client';

/**
 * The one canonical lock order for Task, Session and dependency writes.
 *
 * Every deadlock this repo has taken in production was two transactions acquiring the same two
 * rows in opposite orders, and in both cases at least one of the two locks was never written in
 * any SQL statement — it was taken for the statement by a foreign key's internal constraint
 * trigger. So the order below is stated over RELATIONS and it counts implicit locks: an
 * `INSERT "task"` naming `creator_session_id` locks a `session` row exactly as surely as
 * `SELECT … FOR UPDATE` does, and `docs/postgres-lock-order.md` derives every entry from a real
 * `pg_locks` reading rather than from the SQL's appearance.
 *
 * The order is a partial order over relations; the invariants that make it executable are:
 *
 *  **I1 — the owner graph mutex comes first.** A transaction that writes more than one `task`
 *  row, or writes `task_dependency` at all, takes `lockOwnerTaskGraph` before anything else.
 *  That serializes the whole Task-writing family per owner: two transactions that both hold it
 *  cannot deadlock with each other no matter which rows they go on to touch, which is why the
 *  rest of this order only has to reason about Task-writer vs Session-writer.
 *
 *  **I2 — Session rows are locked before the first Task write.** A `task` write re-checks
 *  `task_creator_session_id_fkey` and takes `FOR KEY SHARE` on the creator Session. Taking those
 *  locks up front, sorted, at the strongest mode the transaction will need, is what stops a Task
 *  transaction from interleaving Session locks with Task locks — the shape of the 2026-08-21
 *  05:53:11 two-party cycle. An EDGE write used to need this too, because
 *  `task_dependency_dispatch_touch` made it re-write its dependent Task; since 0132 it writes no
 *  `task` row and takes no Session lock at all (its statement triggers advance only the
 *  `task_dispatch_epoch` rows of rank 70), so the pure edge paths take the mutex (ranks 10 and 12)
 *  and nothing else.
 *
 *  **I4 — a lock an insert's foreign key will take later is taken first, at the same mode.** A
 *  transaction that would otherwise reach a low rank only IMPLICITLY, through a foreign key that
 *  fires several statements in, takes that row as its first statement at the mode the key would
 *  have taken — the same row and mode, moved earlier, exactly as I2 does for a Task write — so it
 *  is never caught holding a higher rank while it asks for a lower one.
 *
 *  HISTORY — where I4 comes from (0132 to 2341). From 0132 a Coordinator dispatch locked a per-Task
 *  `task_dependency_revision` row at rank 70 FOR SHARE while it read the edge set, and its Session
 *  insert reached the owner row (10) through `session_owner_id_fkey`; without the owner taken first
 *  it deadlocked against an edge writer holding 10 and waiting for 70. Its only reader was
 *  `ProjectAuthorizationService.authorizeInTransaction` (project-authorization.service.ts:937 at
 *  `6418a1e5^`), called inside `ProjectTaskDispatcherService`'s dispatch transaction, which took
 *  the owner row first; both were deleted with the coordinator loop in `6418a1e5` (2026-08-23),
 *  and 2341 dropped the table with its triggers and functions. The path that starts
 *  a run today (`TasksService.execute` → `sessions.create` / `sessions.resume`) does not reach
 *  rank 70 in the transaction that inserts the Session. Afterwards `clearFailedForRetry` and
 *  `consumeRunAt` (tasks.service.ts) update `task` in statements of their own, and when they change
 *  `status` or `run_at` the trigger `task_dispatch_epoch_update` (0137; its function since 0154)
 *  advances `task_dispatch_epoch`, which is rank 70. What 0132 left in force is
 *  `session_dispatch_dependency_check`, which refuses at COMMIT a session whose task has a
 *  prerequisite that is not DONE.
 *
 *  **I3 — one write per Session row per transaction.** PostgreSQL skips a foreign key's re-check
 *  when no key column changed, *except* when the row being updated was written by the current
 *  transaction (`ri_triggers.c`, `RI_FKey_fk_upd_check_required`). So the SECOND write of one
 *  `session` row re-runs every Session foreign key and silently takes `FOR KEY SHARE` on `user`,
 *  `account`, `workspace`, `runner` and `task` — the reverse of I1/I2's direction, and the third edge of
 *  the 2026-08-21 05:47:43 cycle. A transaction that writes the row once takes none of them.
 *  Measured, not assumed: `lock-order.pg.spec.ts` reads the five locks appearing on the second
 *  write and being absent on the first.
 *
 * Rank order, lowest first. A transaction acquires locks in non-decreasing rank, and where it
 * needs several rows of one relation it takes them sorted by id in a single statement at the
 * strongest mode it will need (`orderedIds`), so two transactions can never take the same pair
 * of rows in opposite orders.
 */
export const LOCK_ORDER = [
  {
    rank: 10,
    relation: 'user',
    modes: 'FOR NO KEY UPDATE (the first half of the owner graph mutex; a settings write) · FOR UPDATE (account closure, account purge) · FOR KEY SHARE (a person key: session.creator_id FK)',
    why:
      'A person\'s own row, before the account they own things as (12): closing and purging an account start from it, '
      + 'and so does the graph mutex every multi-row Task write takes first (I1). The mutex takes it FOR NO KEY UPDATE, '
      + 'which FOR KEY SHARE does not conflict with: a transaction that inserted an owned row (12) and then a session, '
      + 'whose creator is checked here, would otherwise close a cycle with a mutex waiting for that account.',
  },
  {
    rank: 12,
    relation: 'account, account_member',
    modes: 'FOR UPDATE (owner graph mutex, account closure, account purge) · FOR KEY SHARE (every owner FK: task, session) · FOR NO KEY UPDATE (a Drive quota; a change to its plan or the plan\'s renewal; a user\'s name carried to their PERSONAL account) · FOR SHARE (one member\'s row, as a report of their sign-in on a team\'s runner is applied) · INSERT/DELETE (with the user)',
    why:
      'The row every `owner_id` key checks (2344 to 2353; the user row before), so this is where an insert of an owned '
      + 'row waits for the graph mutex. Right after `user`, because the triggers 2342 put on `user` write a person\'s '
      + 'PERSONAL account from the statement that has just written the user row (10): made with the user, renamed with it, '
      + 'deleted with it. The one other writer, an administrator\'s Drive quota (AdminController.setDriveQuota), locks one '
      + 'account row and then only appends an `activity` row, which waits on nothing. `billing_account` and `billing_period` '
      + '(2500) are written only under this lock (accounts/billing.service.ts), and by the purge, whose delete of the account '
      + 'clears the first; `billing_entry` (2501) is appended under it too, for compute and for Orbit models (accounts/billing-ledger.ts), and is a leaf: only the '
      + 'purge, and the delete of an administrator who acted (ON DELETE SET NULL), write one again. `billing_notice` (2550) is '
      + 'appended under the sandbox account lock too (accounts/billing-running.ts#applyAccountBillingEmailInTx), and its per-owner '
      + '`email_outbox` fan-out runs after commit in its own short transaction (`user` rank 10 -> `billing_notice` leaf) without '
      + 're-checking `account`. Before everything an account owns, so '
      + 'the purge takes the row here and not when its user delete reaches it. A sign-in on a team\'s runner '
      + '(runners/team-logins.ts#reportTeamSignIn) takes its member\'s row FOR SHARE first, then the runner, then writes the '
      + '`runner_login` row, and a member who leaves writes that row after their own (#signOutLeaver), so one waits for the '
      + 'other here. `runner_login` is a leaf: neither takes anything after it. Under a team\'s row its Cloud Machines are made, '
      + 'assigned and given back too (managed-runners/team-machines.ts): `managed_runner` and then `runner`, as the manager '
      + 'takes them.',
  },
  {
    rank: 13,
    relation: 'added_runner',
    modes: "FOR UPDATE (opening and closing a member's own runner, taking it back, deleting it) · FOR KEY SHARE (a machine attached to it) · INSERT/DELETE (with the runner or the membership)",
    why:
      'After `account` (12), under whose lock a team\'s members change: a runner is added, opened, closed and taken back by '
      + 'somebody who is a member while it commits (runners/added-runners.service.ts), and goes back when they leave '
      + '(accounts.service.ts#end, account-closure.ts). Before `workspace` (15) and `workspace_machine` (18): taking one back '
      + 'takes the row, then the workspaces with a machine there, then those machines, which its DELETE reaches through '
      + '`workspace_machine_added_runner_fkey` ON DELETE CASCADE, and last the sessions (30) whose merge nobody has picked '
      + 'up. A machine attached to such a runner names the row through that key, so the attach takes it FOR KEY SHARE before '
      + 'its workspace (I4), and a runner delete takes it before the workspaces it finds.',
  },
  {
    rank: 15,
    relation: 'workspace, model_provider',
    modes: 'FOR SHARE (unit L4 plan preflight; the workspace a SessionsService.move names) · FOR KEY SHARE (task.assignee_id FK)',
    why:
      'A plan is REFUSED when its assignee has been deleted or its provider disabled, and both of '
      + 'those are ordinary UPDATEs of a non-key column — which FOR KEY SHARE does not conflict '
      + 'with, so the FK lock a task INSERT takes anyway cannot keep the answer true. L4 takes both '
      + 'at FOR SHARE before the first write and re-reads them there. Rank 15 rather than a place '
      + 'of their own further down because the INSERT reaches them at 12 through account and would '
      + 'otherwise be locking upward after having locked at 40; neither relation waits on anything '
      + 'these paths hold (see LOCK_ORDER_COMPATIBLE), so this adds an ordering and no edge. A '
      + 'session moved to another workspace holds that workspace the same way, for the same reason, '
      + 'before its folder (25) and the session (30).',
  },
  {
    rank: 18,
    relation: 'workspace_machine',
    modes: 'FOR UPDATE (machine pool attach, reorder, detach, runner deletion, account purge) · FOR SHARE (session placement) · FOR KEY SHARE (session.workspace_machine_id FK)',
    why:
      'Strictly after `workspace` (15) and before `session` (30). Machine pool writes (attach, '
      + 'reorder, detach) and runner deletion lock the parent `workspace` row(s) at rank 15 first '
      + 'and then the `workspace_machine` rows sorted by id (`ORDER BY id FOR UPDATE`) so two '
      + 'concurrent reorders or a detach racing runner deletion cannot take the same rows in '
      + 'opposite orders. Below `session` because deleting a `workspace_machine` row reaches its '
      + 'sessions through `session_workspace_machine_id_fkey` ON DELETE SET NULL after it holds '
      + 'the machine row, and a session INSERT naming a machine takes it FOR KEY SHARE from a row '
      + 'nothing else can see yet — the same shape as `session_folder` (25).',
  },
  {
    rank: 20,
    relation: 'task_list',
    modes: 'FOR UPDATE (list policy write) · FOR KEY SHARE (task.list_id FK)',
    why: 'A pause writes the list row and then every Task in it, so the list is taken before its Tasks.',
  },
  {
    rank: 25,
    relation: 'session_folder',
    modes: 'FOR UPDATE (rename — `name` is in a unique index — and delete) · FOR KEY SHARE (SessionsService.move\'s pre-lock, and the session.folder_id FK)',
    why:
      'Below `session` because a folder delete reaches the sessions filed in it through '
      + '`session_folder_id_fkey` ON DELETE SET NULL, after it already holds the folder row. The '
      + 'one transaction that holds a session and wants a folder, `SessionsService.move`, therefore '
      + 'takes the folder first, at FOR KEY SHARE — the mode its UPDATE\'s FK check takes anyway, '
      + 'moved ahead of the session lock exactly as I2 moves the creator-session lock. Every other '
      + 'Session writer reaches a folder only through that FK, which I3 keeps from firing: a row '
      + 'written once re-checks no key whose column it did not change. A session INSERT naming a '
      + 'folder takes it FOR KEY SHARE too, from a row nothing else can see yet.',
  },
  {
    rank: 30,
    relation: 'session',
    modes: 'FOR UPDATE (runner lease fence, inbox, lifecycle) · FOR KEY SHARE (task.creator_session_id FK)',
    why: 'I2. Pre-locked before the first Task/edge write; the entire lock set of a runner events transaction (I3), '
      + 'besides the Open-list counter rows its Session write bumps, which it takes without waiting (open_list_epoch, '
      + 'LOCK_ORDER_COMPATIBLE).',
  },
  {
    rank: 40,
    relation: 'project',
    modes: 'FOR NO KEY UPDATE (K7 promotion requests and candidate creation, session capacity fence, verdict gate, reconcile, unit L3 scope fence) · FOR KEY SHARE (task/session FK, the X-E5 tick\'s SKIP LOCKED hold)',
    why:
      'Above `task` because that is the order every live taker of these two rows takes them in: ' +
      'session_admission_lock_order (0130) reaches the project row FOR NO KEY UPDATE from the same ' +
      'Session write whose task it then takes FOR SHARE, and this row\'s holders go on to reach for ' +
      'Task rows (SessionsService.resume takes the project and only then confirms its scope with ' +
      'FOR SHARE OF t NOWAIT; ProjectHandoffService.declare takes both project rows and then the ' +
      'tasks the declaration names). Below `session` because session_project_capacity_serialize is ' +
      'a BEFORE trigger on a Session write that is already holding its Session row. The pre-lock ' +
      'that first declared this order was ProjectAuthorizationService\'s, deleted with the ' +
      'coordinator loop in `6418a1e5` (2026-08-23).',
  },
  {
    rank: 45,
    relation: 'watch',
    modes: 'FOR UPDATE (the evaluator\'s landing; the coordinator swap re-pointing the outgoing coordinator\'s ACTIVE watches, sorted by id in one statement)',
    why:
      'Above `project` because the one transaction that holds a project and wants watches, the ' +
      'coordinator pointer swap in ProjectsService.coordinator, takes its Sessions (30) and the ' +
      'project (40) first and re-points the outgoing coordinator\'s ACTIVE watches last. Above ' +
      '`session` for the same reason a session delete reaches its watches through ' +
      'watch_observer_session_id_fkey ON DELETE CASCADE after it holds the session. The evaluator ' +
      'holds a watch row and then only reads the task and session rows it targets, and writes child ' +
      'rows (watch_target, watch_match, watch_delivery) — so no holder of a watch waits on anything ' +
      'ranked below it.',
  },
  {
    rank: 46,
    relation: 'coordinator_handoff',
    modes: 'FOR NO KEY UPDATE (the coordinator swap completing a handoff: one row by id, a CAS on HANDING_OVER)',
    why:
      'After `watch` because the one transaction that holds a project and writes a handoff row, the ' +
      'coordinator pointer swap in ProjectsService.coordinator, takes its Sessions (30), the project ' +
      '(40) and the outgoing coordinator\'s live watches (45) first and completes the handoff last. ' +
      'Every other write of the row (CoordinatorHandoffService) is one statement of its own that ' +
      'holds nothing else.',
  },
  {
    rank: 50,
    relation: 'task',
    modes: 'FOR UPDATE (delete) · FOR NO KEY UPDATE (update) · FOR SHARE (the admission and authority re-read: SessionsService.resume, taskWorkRefusalFor, ProjectHandoffService.declare, TasksService.assertPlanAuthorityUnchanged) · FOR KEY SHARE (edge + session.task_id FK, the X-E5 tick\'s SKIP LOCKED hold)',
    why: 'Multi-row selections are always taken sorted by id (orderedIds).',
  },
  {
    rank: 55,
    relation: 'project_codebase',
    modes: 'FOR UPDATE (the integration line: chosen by its owner, started by the first integration)',
    why:
      'A project\'s binding, between its Task and its children. Above `task` because the transaction '
      + 'that starts a line is the one that finishes a Task and already holds it; below rank 60 '
      + 'because a project update may write the line and then this project\'s criteria. One row per '
      + 'project, taken by `project-integration-line.ts` alone, and nothing further down is reached '
      + 'while it is held.',
  },
  {
    rank: 60,
    relation: 'task_dependency, task_comment, task_progress, task_completion_evidence, task_completion_evidence_idempotency, task_evidence_decision, task_acceptance_round, conversation_turn, background_job_wake, session_wakeup_loop, session_scheduled_wakeup, session_request, session_message_charge, run_event, attachment, project_event, project_handoff_approval, project_coordinator_wake, project_blocker, project_convergence_decision, project_standard_set_confirmation, project_open_item, project_open_item_delivery, project_integration_job, project_integration_job_log, project_integration_job_event, project_landing, project_landing_policy, project_landing_candidate, project_landing_candidate_ref_cleanup, project_landing_plan, project_landing_plan_step, project_promotion, project_promotion_request, project_task_status_count, project_rollup_candidate, project_fuse_episode, project_fuse_held_action, github_pull_request, landing_hold',
    modes: 'INSERT/UPDATE/DELETE · on `project_integration_job` also FOR UPDATE SKIP LOCKED (the claim, one job), FOR NO KEY UPDATE (the progress, release, output and fast-carry gates) and FOR SHARE SKIP LOCKED (the X-E5 insert) · on `project_landing_candidate` also FOR UPDATE (one candidate) and FOR UPDATE SKIP LOCKED (the landing queue, its head) · on `project_promotion` also FOR KEY SHARE SKIP LOCKED (the X-E5 tick\'s hold)',
    why:
      'Child rows whose FK parents are already held by this point, so they add no wait edge of their '
      + 'own. `project_integration_job` is here rather than at a rank of its own for that reason: '
      + 'enqueue runs in the transaction that wrote a Task DONE (50) and locked the codebase row '
      + '(55), and inserts here last. The claim path (`integration-job-relay.ts#claimOne`) is one '
      + 'autocommit statement whose candidate CTE joins the job to its source `session` and to the '
      + 'checkouts that may run it, but takes `FOR UPDATE OF c SKIP LOCKED`: it row-locks ONE job (60) '
      + 'and reads the session (30), the workspaces (15) and their machines (18) for their committed values, so a job gate '
      + 'never waits on — or is skipped by — a session lock, which is the requirement §2.9 LS2 puts '
      + 'on it. The narrowing was decided by the cancel-and-takeover task '
      + '(`34bVVGb6S37cw25OkI7lN`), with `projects/integration-job-claim-race.pg.spec.ts`: a session '
      + 'written concurrently can make the claim answer too early, never wrong, because the '
      + 'authority for J-T1e is the result gate (`landingJudgedTooEarly`), which re-reads the '
      + 'sessions against the claim\'s own instant before any too-early answer is written down. SKIP '
      + 'LOCKED never waits, so the statement adds no wait edge. The other half of LS2 still stands: '
      + 'the landing-session ensure runs in its own transaction after the claim statement has '
      + 'committed, never inside it. `project_landing` (0436) is here for the same reason: the '
      + 'enqueue that opens a subject runs inside the DONE transaction and writes only this row, '
      + 'while a settlement takes the canonical `session` (30) → `project_landing` (60) order in '
      + 'its own transaction after the landing/cancel fact committed — so no job gate ever waits '
      + 'on a session lock. '
      + '`project_integration_job_event` (0438) is the same shape: every fact is appended by the '
      + 'transaction that already holds or has just written its job row (60), and the two facts '
      + 'written after a claim statement commits — the claim and the takeover — are one more INSERT '
      + 'from that committed row in their own transaction. It adds no wait edge of its own, and no '
      + 'job gate ever waits on a session lock for it (§2.9 LS2). '
      + '`project_integration_job_log` (0437) is that shape again: the output gate holds its job row '
      + '(60) FOR NO KEY UPDATE — not FOR UPDATE, since a chunk writes no job column — and only then '
      + 'inserts the chunk and trims that check\'s older chunks. The chunk\'s foreign key takes the '
      + 'job FOR KEY SHARE, which that lock covers and which a child row written by another '
      + 'transaction is no longer made to wait behind; a second chunk, a report and a DELETE of the '
      + 'job still wait for it. It adds no wait edge of its own and never waits on a session lock '
      + '(§2.9 LS2). '
      + '`project_task_status_count` (0282) is the same shape one trigger over: the three '
      + '`project_task_status_count_sync` triggers fire on a Task write (50) and UPSERT it here, '
      + 'having already taken the project (40) through `task_project_id_fkey`. It is here rather '
      + 'than on `project` itself for exactly this reason — a column of `project` would be a rank-40 '
      + 'lock taken from inside a rank-50 write, inverting the order and putting a new wait edge '
      + 'between every Task write and every coordinator write. Rows are taken sorted by '
      + '(project_id, status) in one statement, so two concurrent bulk writes over overlapping '
      + 'projects cannot take the same pair in opposite orders. No other taker exists: the detail '
      + 'read only SELECTs it, and the UPDATE branch nets inserted against deleted, so a statement '
      + 'that moves no task between projects reaches this table not at all. '
      + '`landing_hold` (2522) is locked FOR UPDATE after its landing candidate and that candidate\'s jobs '
      + 'and pull request (docs/design/parallel-landing-queue.md §3.12.2), or alone; whoever holds one '
      + 'never locks a session (30): a merge that queues behind one, or is sent on its turn, has its session '
      + 'row first, a pull request that waits its own row, and a push the owner insists on its request row. Starting one, and letting a landing into the branch, takes a transaction advisory lock per '
      + 'account, repository and branch before any row. '
      + '`project_rollup_candidate` (0441) is reached from that same Task write (50), and from an edge '
      + 'DELETE or UPDATE (60), by four statement triggers that only ever INSERT new rows into it. It has '
      + 'no unique key and no foreign key, so an append takes no lock another transaction can hold and '
      + 'waits for nothing: it adds no wait edge. Its one other taker is the periodic rebuild '
      + '(`rebuildProjectRollupCandidates`), one autocommit statement that deletes the rows its snapshot '
      + 'sees — rows nothing else updates or deletes — and holds nothing else while it does. '
      + 'X-E5\'s clock (§4.6) is the same rank: one INSERT … SELECT, run in a transaction of its own '
      + 'under a `lock_timeout` of 200 ms (`LEASE_ALARM_LOCK_TIMEOUT_MS`), that writes one '
      + '`project_open_item` per claim whose lease has expired for more than fifteen minutes, and that '
      + 'takes every row the item\'s foreign keys check before the keys do, all of it SKIP LOCKED — the '
      + 'due claims\' projects (40), then their tasks (50), then their candidates (60) FOR KEY SHARE, '
      + 'each set sorted by id, in one CTE whose UNION ALL PostgreSQL runs branch by branch and which is '
      + 'read whole before the first job, and then the jobs FOR SHARE, in id order. That is the claim '
      + 'path\'s argument at the same rank: SKIP LOCKED does not queue for a lock held on the row '
      + 'version it reads, so neither J-T8\'s stop (`task_reopen` holds the task FOR UPDATE and then '
      + 'ends the same job) nor a project delete (the project FOR UPDATE, then the job through its '
      + 'cascade) holds the tick at a version of a row it reads — the two cycles the item\'s keys closed '
      + 'when they took the project and the task after the job, which `landing-lease-expired.pg.spec.ts` '
      + '(19) and (21) force. The cost is a deferral: a claim whose job another transaction is writing, '
      + 'or one of whose parents is held FOR UPDATE, being deleted or having a key changed, is the next '
      + 'tick\'s, a minute later. SKIP LOCKED does not cover a row\'s newer versions: PostgreSQL\'s FOR '
      + 'KEY SHARE also locks those an UPDATE made without changing a key, and waits for one held FOR '
      + 'UPDATE, being deleted or re-keyed by an open transaction. That wait comes before the statement '
      + 'holds any job or has written any item ((24)), with only parents taken in this rank order held, '
      + 'so it closes no cycle with a transaction that keeps the order. Once it holds a job, the one '
      + 'place left that waits is the unique index: for another tick\'s uncommitted insert of the same '
      + 'key, or for an open transaction ending or deleting a committed OPEN item of that key — and every '
      + 'tick inserts in job id order. Each of those waits is cut at the timeout, which cancels the '
      + 'statement with nothing written and leaves the whole tick\'s alarm to the next tick ((25)). Two '
      + 'windows remain, each as long as the statement runs — milliseconds, unless those rare waits '
      + 'lengthen it, each by no more than the timeout: a FOR UPDATE NOWAIT on a parent it holds (a '
      + 'supersession, a MOVE_TASK approval) is refused, and a card another replica opened and somebody '
      + 'closed while it ran is not seen through its snapshot, so the same key can be opened a second '
      + 'time ((26) forces a wait cut at the timeout, which opens nothing). A unique index over every '
      + 'state of the key is the complete fix of the second, and was not made. What would break this is '
      + 'a lock the alarm waits for — a parent or a job taken without SKIP LOCKED, a key on the item '
      + 'naming a row the CTE does not take, or a parent taken after the first job — and (19) and (21) '
      + 'are the cycles such a wait closed; the timeout would not keep them harmless, since the other '
      + 'side\'s deadlock check can come before it. It takes no session lock — the item\'s `session_id` '
      + 'is history, not a key — and the job gates that end such an item write it inside their own '
      + 'rank-60 transactions. '
      + '`session_wakeup_loop` (0458) is a session\'s child like the ticks it writes into '
      + '`session_scheduled_wakeup`, and every writer that takes both takes the session row (30) first, '
      + 'then the loop row, then its tick. createTurn (a tick\'s delivery), the revive (sessions.resume) '
      + 'and interrupt (the Stop that ends a loop) already hold the session FOR UPDATE when they reach the '
      + 'loop. The two writers that hold no session lock of their own take it FOR KEY SHARE as their first '
      + 'statement — the runner door (`runner-api/scheduled-wakeup.ts` `scheduleWakeup`: a replacing loop, '
      + 'and a one-shot wakeup superseding the waiting one) and the worker\'s own drop (`settleLoopTick`, '
      + 'from `missTick` and `endLoopAtTick`) — the mode and the row their tick insert\'s foreign key takes '
      + 'anyway, moved earlier, as I4 does. Taken at the insert instead, it came after the loop row (or the '
      + 'superseded wakeup), while createTurn and interrupt hold the session FOR UPDATE and then reach for '
      + 'that row: a deadlock cycle. A stop inserts nothing and takes no session lock: it ends the loop and '
      + 'cancels its tick, and meets the others on the loop row. The settlement of the wakeups filed onto '
      + 'a queued `bg-wake:` turn taken away unrun (`runner-api/wake-turn-withdraw.ts` `settleUnrunWakeTurns`) '
      + 'writes a loop\'s counts and then its ticks — loop rows sorted by id before any tick row — and takes no '
      + 'session lock of its own: every caller already holds the session, FOR UPDATE (interrupt, the '
      + 'withdrawal, turnComplete, finalize, transitionEnd) or FOR NO KEY UPDATE through the status UPDATE it '
      + 'has just made (ReaperService.forceFinalize). Rank 30, then 60, so it meets the worker\'s drop and a '
      + 'stop on the loop row, in their order. The one-shot wakeup it re-arms for an armed retry is an INSERT '
      + 'whose foreign key takes the session FOR KEY SHARE, which the held lock covers. `github_pull_request` (1527) is written beside the job row it belongs to, in the transaction that holds it: J-T14\'s runner result, the pull request door\'s J-T15, and a session\'s Merge result, which holds its session (30) first. '
      + 'A Smart Catch-Up moves the parent landing\'s open one to the child\'s landing under the parent candidate\'s row (`landing-candidate.service.ts` `handleUpstreamMoved`, rank 60 too). '
      + '`project_landing_candidate`, `project_landing_plan`, and `project_landing_plan_step` (2230, Agent-First Landing §10.2) stay strictly at rank 60: candidate/plan/step transactions pre-allocate deterministic UUIDs (`policy_session_id`, `verifier_session_id`) under the rank-60 row lock and never call `SessionsService.create`, `createTurn`, or `interrupt` (ranks 10–40) inside the transaction; every `POLICY_GATE` / `LANDING_VERIFIER` session spawn, turn, teardown, sandbox stop, and `settleCandidateLanding` (`session(30) → project_landing(60)`) runs strictly on the post-commit edge. The landing queue never adds a second candidate row to a transaction: a serial line is promoted by a transaction of its own, run after the one that queued a candidate or freed the line has committed, and it locks the head of the queue alone, SKIP LOCKED, so it waits for no candidate (docs/design/parallel-landing-queue.md §3.6). A fast carry (`attestFastCarry`, §3.9 there) holds one candidate and then that candidate\'s running job, the order a job\'s result takes them in, and inserts the carried candidate: it locks no second one.',
  },
  {
    rank: 70,
    relation: 'task_dispatch_epoch',
    modes: 'FOR NO KEY UPDATE (0137 advances the epoch after an edge or Task write; the auto-run sweep re-arms one Task\'s epoch after its run ended; a startWhen firing advances one Task\'s)',
    why:
      'The automatic doors\' request identity for one Task, and the last lock anybody takes. ' +
      'BELOW the edges (60) and the Task (50) because the statement triggers that advance it fire ' +
      'after the edge or Task write that moved it, so a writer always holds those first. One row ' +
      'per Task, advanced `ORDER BY task_id FOR NO KEY UPDATE` by a statement trigger and never ' +
      'held while anything below is reached for. Two writers are outside the triggers. The ' +
      'auto-run sweep\'s re-arm (`TasksService.rearmAutoRunMoment`) is an autocommit ' +
      'compare-and-set on a single row that holds nothing else while it waits. A startWhen ' +
      'firing (`TasksService.onStartWhenFired`) calls `task_dispatch_epoch_advance` for one Task ' +
      'inside the transaction that fires the condition, which holds that condition row FOR ' +
      'UPDATE. The rank advances from ' +
      '`task` as well as from `task_dependency`, so a single statement can move both a Task\'s own ' +
      'row and its dependents\' — and 0154 is why that is still one sorted acquisition rather than ' +
      'two: 0137 took the two halves in sequence, which is not a total order and deadlocked two ' +
      'ordinary status writes against each other. (Until 2341 the rank also held ' +
      '`task_dependency_revision`, 0132\'s dispatch version, which nothing had read since ' +
      '`6418a1e5`.)',
  },
] as const;

/**
 * The two places a lock is knowingly taken out of rank order, each with the argument for why it
 * still cannot close a cycle. Written down rather than left implicit: an order with unstated
 * exceptions is not an order anybody can check a new call site against.
 */
export const LOCK_ORDER_EXCEPTIONS = [
  {
    where: 'TasksService.deleteAndStopRuns — task (50) before the cascade\'s session write (30)',
    why:
      'The task rows must be locked before the runs attached to them are read, or a dispatch ' +
      'lands between the scan and the DELETE and is stranded by the very code meant to stop that ' +
      '(a session INSERT takes FOR SHARE on the task, which FOR UPDATE conflicts with). The ' +
      'attached sessions are therefore pre-locked at rank 30 first, so the ordinary case takes ' +
      'them in rank order; only a run that attaches between that statement and the task lock is ' +
      'taken out of order, and this transaction holds the owner graph mutex, so its counterpart ' +
      'can never be another Task write.',
  },
  {
    where: 'project_event outbox inserts — project (40) after the task/session write (50/30)',
    why:
      'An outbox insert takes FOR KEY SHARE on the project through project_event_project_id_fkey, ' +
      'and FOR KEY SHARE conflicts with exactly one mode: FOR UPDATE. The holders of project FOR ' +
      'UPDATE are ProjectsService.remove (FOR UPDATE, then the DELETE), the coordinator pointer swap ' +
      'in ProjectsService.coordinator and a coordinator session\'s delete (SessionsService.purge, ' +
      'ReaperService.purgeTrash): `coordinator_session_id` is a key column, under ' +
      'project_coordinator_session_id_key, so the swap\'s UPDATE of it and the ON DELETE SET NULL of ' +
      'project_coordinator_session_id_fkey lock the row FOR UPDATE, while ' +
      'ProjectAcceptanceService.lockProject takes FOR NO KEY UPDATE, which FOR KEY SHARE does not ' +
      'conflict with. The swap takes both of its sessions before the project and no task or session ' +
      'row it does not already hold after it, but the two deletes can reach task rows while they hold ' +
      'the project, through ON DELETE SET NULL (the tasks discovered from a removed project, the tasks ' +
      'a deleted session created), so that is not what keeps this inversion out of a cycle. It has no ' +
      'taker: 0164 dropped project_event.',
  },
  {
    where: 'task_list_task_count_sync (0280) — task_list (20) after the task write (50)',
    why:
      'The three statement triggers that maintain task_list.task_count and task_list.task_done_count ' +
      'take FOR NO KEY UPDATE on the counted list, which is rank 20 reached from a rank 50 write. ' +
      'Same shape and same ' +
      'argument as the pause projector\'s watermark: every multi-row task write holds the owner ' +
      'graph mutex (I1) first, and the one path that takes task_list FOR UPDATE — ' +
      'TaskListsService.writePolicy — takes that mutex before it, so a task write can never ' +
      'be interleaved with it. A single-row delete takes no owner lock, but its counterpart would ' +
      'have to hold task_list in a conflicting mode AND wait on a task row, and neither holder ' +
      'does: writePolicy writes no task row at all since 0276, and the projector takes the ' +
      'watermark last. FOR NO KEY UPDATE also does not conflict with the FOR KEY SHARE that ' +
      'task_list_id_fkey already takes on the insert path, so two concurrent inserts into one ' +
      'list serialize on the counter rather than deadlocking on an upgrade. 0287 added the second ' +
      'number to the same statement, so it reaches the same row under the same lock; the only ' +
      'change to WHICH writes arrive is that a status write crossing DONE no longer nets to zero ' +
      'for both numbers and so now takes this lock — about five such statements a day on this ' +
      'deployment. It is the same edge, not a new one.',
  },
] as const;

/**
 * Relations whose lock modes make them incapable of joining a cycle from these paths, so they
 * are deliberately NOT ranked above. Kept beside the order because "not listed" has to mean
 * "argued", not "forgotten"; `lock-order.spec.ts` asserts each claim still matches the source.
 */
export const LOCK_ORDER_COMPATIBLE = [
  {
    relation: 'workspace',
    why:
      'Ranked at 15 since unit L4, and still incapable of joining a cycle for the reason below. '
      + 'WorkspacesService.remove takes FOR UPDATE on the row and then waits for nothing — its only ' +
      'other statements are an unlocked count and the update of that same row. A transaction with ' +
      'no outgoing wait edge cannot be an element of a cycle. Every other path touches workspace ' +
      'at FOR KEY SHARE (FK) or FOR SHARE, which do not conflict with each other.',
  },
  {
    relation: 'runner',
    why:
      'Nothing in these paths takes FOR UPDATE on a runner row. Heartbeats write it (FOR NO KEY ' +
      'UPDATE), and FOR NO KEY UPDATE does not conflict with the FOR KEY SHARE a Session or ' +
      'Workspace FK check takes, so an FK check never waits on a heartbeat.',
  },
  {
    relation: 'run_event, conversation_turn, task_comment, task_completion_evidence, task_completion_evidence_idempotency, attachment',
    why:
      'Child rows only. They are inserted or updated by the transaction that already holds their ' +
      'Session row, so they introduce no lock their parent has not already given.',
  },
  {
    relation: 'open_list_epoch',
    why:
      'Written by the Open-list counter triggers on 29 tables (0484), at whatever rank the written ' +
      'row has, and in the order the transaction writes them. That is harmless only because a bump ' +
      'waits for nobody (0487): `open_list_bump` takes a counter row FOR UPDATE SKIP LOCKED, so a ' +
      'row another transaction holds is passed over, updates the row it then holds, and when every ' +
      'row is held inserts one keyed from `open_list_epoch_shard_seq`, a key no other insert can be ' +
      'holding. A lock nobody waits for is no edge of a wait graph. With 0484\'s single row per ' +
      '(owner, source), held to commit, it was both: writers of one account queued on it, and two ' +
      'taking two counters in opposite write orders deadlocked (open-list-version.pg.spec.ts). ' +
      'Some UPDATEs bump nothing at all: a landing\'s renewal (0512), a watch\'s clock (0641), and a ' +
      'session or conversation_turn write that changes only columns no Open list reads (1420), and a ' +
      'workspace write of a heartbeat\'s directory and disk probe alone (1428). Each decides that by ' +
      'comparing the statement\'s transition tables — 1428 also reads, without a lock, the ' +
      'workspace\'s PENDING sessions and their runners\' disk floors when its free bytes moved — so a ' +
      'skipped bump only removes the one lock above, never adds one. Since 1464 the per-session and ' +
      'per-workspace sources bump a key naming the workspace (`<source>@w:<ws>`, `<source>@c:<ws>`), found by ' +
      'lock-free reads of the transition tables and the session rows they name; `open_list_bump` is unchanged, ' +
      'so each of those keys is taken the same way, a statement in k workspaces takes k such rows, and none waits. ' +
      'Since 2000 a session UPDATE takes its keys through `open_list_bump_keys`, one statement that takes each ' +
      'as `open_list_bump` does: the first shard row no one holds, SKIP LOCKED, or a new one keyed from the sequence. ' +
      '2473 adds `project_landing_candidate` and `managed_sandbox`, whose UPDATEs compare the transition tables the same way: ' +
      'a candidate\'s bump takes the account\'s key, a sandbox\'s its session\'s workspace key.',
  },
] as const;

/**
 * Dedupe and sort ids so several rows of one relation are always taken in the same order by
 * every transaction. `sort()` on uuid text is a total order and is the same one PostgreSQL's
 * `ORDER BY id` produces for the `uuid` type on the ids this codebase mints (all lowercase hex
 * with dashes, so byte order and text order agree).
 */
export function orderedIds(ids: ReadonlyArray<string | null | undefined>): string[] {
  return [...new Set(ids.filter((id): id is string => !!id))].sort();
}

/**
 * The owner graph mutex (I1). Locking the owner's own rows serializes every dependency-graph
 * mutation for one account: it is what makes concurrent A->B and B->A edge writes see each other's
 * result instead of both passing cycle detection against the same stale graph, and it is what
 * keeps two multi-row Task writes from taking the same Tasks in opposite orders.
 *
 * The `account` row FOR UPDATE is the mutex: every owner key checks that row, so an insert of
 * anything the account owns waits for the holder. The `user` row comes first (10 before 12) because
 * a holder can still reach it, through `session.creator_id`, and closing or purging the account
 * takes the two in that order. FOR NO KEY UPDATE, not FOR UPDATE: see rank 10. It is also the row an
 * apiserver of the release before 2344 takes as the whole mutex, so the two exclude each other while
 * both serve. A team's account has no user row, and the account alone is the mutex.
 */
export async function lockOwnerTaskGraph(
  tx: Prisma.TransactionClient,
  ownerId: string,
): Promise<void> {
  await tx.$queryRaw`SELECT "id" FROM "user" WHERE "id" = ${ownerId}::uuid FOR NO KEY UPDATE`;
  await tx.$queryRaw`SELECT "id" FROM "account" WHERE "id" = ${ownerId}::uuid FOR UPDATE`;
}

/**
 * I2: take the Session rows a Task/edge write will foreign-key check, before it writes.
 *
 * `FOR KEY SHARE` is exactly the mode `task_creator_session_id_fkey` takes, so this pre-lock
 * neither strengthens nor weakens what the write does — it only moves WHEN it happens, out of
 * the middle of the Task writes and into one ordered statement ahead of them. It therefore
 * cannot block a reader, cannot block another Task transaction (they take the same mode), and
 * conflicts with exactly one thing: the `FOR UPDATE` a runner holds while it owns the Session.
 *
 * One statement, `ORDER BY "id"`: the LockRows node sits above the sort, so the rows are locked
 * in id order whatever the planner picked to find them. One statement rather than several is
 * itself part of the guarantee — a second statement is a second chance to be interleaved.
 */
export async function lockCreatorSessions(
  tx: Prisma.TransactionClient,
  ownerId: string,
  sessionIds: ReadonlyArray<string | null | undefined>,
): Promise<void> {
  const ids = orderedIds(sessionIds);
  if (ids.length === 0) return;
  // The writer's own Sessions only. A Task of this owner can only name a creator Session of this
  // owner, so nothing a write needs is left out — and an id a caller sent from another account
  // (a session header, a predecessor's creator) takes no lock on that account's row.
  await tx.$queryRaw`
    SELECT "id" FROM "session"
    WHERE "id" = ANY(${ids}::uuid[]) AND "owner_id" = ${ownerId}::uuid
    ORDER BY "id"
    FOR KEY SHARE`;
}

/**
 * I2 for the other FK endpoint a Task write re-checks under a lock somebody else takes at
 * `FOR UPDATE`: the list. `TaskListsService` writes the list row and then every Task in it, so a
 * Task write that names a list has to take the list first or the two meet head-on.
 */
export async function lockTaskLists(
  tx: Prisma.TransactionClient,
  listIds: ReadonlyArray<string | null | undefined>,
): Promise<void> {
  const ids = orderedIds(listIds);
  if (ids.length === 0) return;
  await tx.$queryRaw`
    SELECT "id" FROM "task_list"
    WHERE "id" = ANY(${ids}::uuid[])
    ORDER BY "id"
    FOR KEY SHARE`;
}

/**
 * The creator Sessions of a set of Tasks — what I2 needs before touching those Tasks.
 *
 * Read rather than assumed, because the Session a Task's foreign key names is not something the
 * caller usually has: a caller knows task ids, and each of those rows carries whatever creator
 * Session it was born with. Read inside the same transaction and under the owner graph mutex, so
 * the answer is still true when the write lands.
 */
export async function creatorSessionsOf(
  tx: Prisma.TransactionClient,
  ownerId: string,
  taskIds: ReadonlyArray<string | null | undefined>,
): Promise<string[]> {
  const ids = orderedIds(taskIds);
  if (ids.length === 0) return [];
  // The owner's own Tasks: a Task id named from another account reads as no Task at all.
  const rows = await tx.$queryRaw<Array<{ creatorSessionId: string | null }>>`
    SELECT "creator_session_id" AS "creatorSessionId"
    FROM "task"
    WHERE "id" = ANY(${ids}::uuid[]) AND "owner_id" = ${ownerId}::uuid AND "creator_session_id" IS NOT NULL`;
  return orderedIds(rows.map((r) => r.creatorSessionId));
}
