/**
 * Why each trigger function exists: hand-written, keyed by the `function` of TRIGGER_WRITE_SOURCES
 * in `db-write-inventory.ts`.
 *
 * That list is generated from the migrations and says which triggers are installed and what they
 * reach for; it cannot say what they are for. This file does, once per function, because many
 * triggers share one function (the `open_list_bump_*` family alone runs 105 triggers). Nothing
 * generates or rewrites this file: `scripts/sync-db-trigger-inventory.mjs --write` leaves it alone.
 * `db-trigger-purposes.spec.ts` fails when a function in the list has no entry here, or an entry
 * here names a function no trigger runs, so a new trigger cannot land without saying why.
 *
 * Each entry was written from the function's current body (the last migration that restated it),
 * not from the migration that first installed it.
 */

/**
 * - `guard`: refuses a write (the sentence names the refusal code, or the SQLSTATE condition where
 *   the message carries no code), or drops it without an error (`RETURN NULL` in a BEFORE ROW
 *   trigger, which the sentence says).
 * - `rollout guard`: protects rows from an older runner or server during a rollout; it also states
 *   when it can be removed.
 * - `effect`: changes other rows as a business consequence.
 * - `derived`: keeps a computed value or counter in step.
 * - `event`: records that something changed, for another reader.
 * - `serializer`: only takes locks, to fix an order between writers.
 *
 * A function that does two of these takes the class a writer most needs to know, and its sentence
 * names the other.
 */
export type TriggerPurposeClass = 'guard' | 'rollout guard' | 'effect' | 'derived' | 'event' | 'serializer';

export interface TriggerPurpose {
  class: TriggerPurposeClass;
  /** One plain sentence: what the function does to a write, and why. */
  purpose: string;
  /**
   * Rollout guards only: what has to be true before the guard can go, stated as a fact about what it
   * protects against (which setting or capability the code that replaces it declares), never as a
   * version or a date.
   */
  removalCondition?: string;
}

export const TRIGGER_PURPOSES: Readonly<Record<string, TriggerPurpose>> = {
  account_member_changed: {
    class: 'event',
    purpose: 'Notifies the affected people on orbit_account_member when a team membership changes, so the server can refresh their account access.',
  },
  account_member_team_pools: {
    class: 'derived',
    purpose: 'Keeps the people of a team’s Codex pools equal to the team’s members, an ADMIN or OWNER as pool ADMIN, when a membership starts, changes role or ends; a person taken out takes their pool keys, ChatGPT logins and session tokens with them.',
  },
  provider_pool_team_people: {
    class: 'derived',
    purpose: 'Makes the team’s members the people of a Codex pool made in a team or moved into one, reading them under the team’s account row FOR SHARE so that no membership change is missed.',
  },
  user_pool_usage: {
    class: 'effect',
    purpose: 'Deletes what a deleted user spent on the keys of personal accounts’ pools. In a team’s pool the rows stay, as the team’s record and what a key’s share cap counts, and their user id names nobody.',
  },
  user_personal_account_insert: {
    class: 'effect',
    purpose: 'Creates a personal account with the user’s id and its OWNER membership when a user is inserted.',
  },
  user_personal_account_update: {
    class: 'derived',
    purpose: 'Keeps the personal account name and drive quota in step with changes to the user during rollout.',
  },
  user_personal_account_delete: {
    class: 'effect',
    purpose: 'Deletes the personal account belonging to a deleted user.',
  },
  user_personal_account_truncate: {
    class: 'effect',
    purpose: 'Deletes the personal accounts when the user table is truncated.',
  },
  work_people_default: {
    class: 'derived',
    purpose: 'On insert, names the people of a session, task, project or schedule: in a personal account its one person as requester and responsible, whatever the statement said, and in a team the requester as responsible unless the statement names someone.',
  },
  work_visibility_changed: {
    class: 'event',
    purpose: 'Announces a team account on orbit_work_visibility when a session, task, project or schedule of it changes its visibility, its people or the parent it follows, so every server ends the streams whose reader no longer sees the work; a personal account announces nothing.',
  },
  billing_entry_append_only: {
    class: 'guard',
    purpose: 'Refuses with BILLING_ENTRY_APPEND_ONLY to delete an entry of an account’s balance, or to change anything of it but its reason and its actor, which may only be cleared, as erasing an account does: the balance is the sum of the entries.',
  },
  codex_rate_limit_reset_operation_guard: {
    class: 'guard',
    purpose: 'Refuses with SQLSTATE `check_violation` (no message code) a change to a Codex rate-limit reset operation\'s identity columns, any change once the operation has settled, a `consume_state` or `refresh_state` move outside its forward-only steps, a rewrite of a recorded `consume_outcome` or `consume_confirmed_at`, and a lower `claim_generation`.',
  },
  condition_ended_with_task: {
    class: 'effect',
    purpose: 'When a task moves to DONE, CANCELLED or FAILED, marks every `condition` row of that task that is not already ENDED as ENDED.',
  },
  condition_probe_changed: {
    class: 'event',
    purpose: 'When a condition is created, ends, or is deleted while not ended, wakes the runner of the condition\'s workspace by sending `pg_notify(\'orbit_runner_wake\')` from inside the writing transaction, with the `c` flag that tells every apiserver, the one that made the write included, to act on it when it is delivered at COMMIT.',
  },
  executable_runtime_dead_man_expectation_guard: {
    class: 'guard',
    purpose: 'Refuses every insert on `executable_dead_man_event` with SQLSTATE `undefined_table`: it was written to check a watchdog event against its runtime expectation and heartbeat and to stamp the event\'s deadline, check time, digest and id, but it cannot compile since the heartbeat table it declares a variable of (`executable_runtime_heartbeat`) was dropped; no application code writes this table any more.',
  },
  executable_runtime_expectation_event_insert_guard: {
    class: 'guard',
    purpose: 'Refuses an `executable_runtime_expectation_event` whose scope, order or identity is wrong (`EXECUTABLE_RUNTIME_EXPECTATION_EVENT_SCOPE_INVALID`, `EXECUTABLE_RUNTIME_EXPECTATION_REACTIVATION_FORBIDDEN`, `EXECUTABLE_RUNTIME_EXPECTATION_NOT_ACTIVE`, `EXECUTABLE_RUNTIME_EXPECTATION_EVENT_IDENTITY_INVALID`) and stamps `recorded_at`; no application code writes this table any more.',
  },
  executable_runtime_expectation_insert_guard: {
    class: 'guard',
    purpose: 'Refuses an `executable_runtime_expectation` whose metadata is not an object or is oversized (`EXECUTABLE_RUNTIME_METADATA_INVALID`, or `EXECUTABLE_RUNTIME_METADATA_TOO_LARGE` after redaction) or whose metadata or digests do not match their recomputed values (`EXECUTABLE_RUNTIME_EXPECTATION_IDENTITY_INVALID`) and stamps its activation time, startup deadline and `recorded_at`; no application code writes this table any more.',
  },
  guard_antigravity_runner_claim: {
    class: 'rollout guard',
    purpose: 'Drops without an error (`RETURN NULL`) the QUEUED to IN_FLIGHT claim of an Antigravity session (its engine, or with no engine its provider or an enabled provider whose runtime is antigravity) unless the transaction declared `orbit.runner_supports_antigravity` = 1, so a server that does not know Antigravity cannot claim it as Claude.',
    removalCondition: 'No apiserver that claims sessions without declaring `orbit.runner_supports_antigravity` (QueueService.trySessionClaim sets it from the runner\'s supported providers) still writes to this database.',
  },
  guard_cursor_runner_acquisition: {
    class: 'rollout guard',
    purpose: 'Drops without an error (`RETURN NULL`) the claim or inbox-lease write of a Cursor session unless the transaction declared `orbit.runner_supports_cursor` = 1 and the assigned runner\'s persisted capabilities include `provider:cursor` (a runner row locked by someone else also drops it), so neither an older server nor a runner without Cursor support takes it.',
    removalCondition: 'Every apiserver that claims sessions or writes inbox leases on this database declares `orbit.runner_supports_cursor` and itself checks that the assigned runner\'s persisted capabilities include `provider:cursor`, as QueueService.trySessionClaim and the runner lease routes do.',
  },
  guard_dsh_runner_acquisition: {
    class: 'rollout guard',
    purpose: 'Drops without an error (`RETURN NULL`) the claim or inbox-lease write of a DeepSeek Harness session (engine dsh, or with no engine the built-in dsh provider or a provider whose runtime is dsh) unless the transaction declared `orbit.runner_supports_dsh` = 1, the provider is still enabled, and the assigned runner\'s persisted capabilities include `provider:dsh` (a runner row locked by someone else also drops it), so neither an older server nor a runner without DeepSeek Harness support takes it.',
    removalCondition: 'Every apiserver that claims sessions or writes inbox leases on this database declares `orbit.runner_supports_dsh` and itself checks that the assigned runner\'s persisted capabilities include `provider:dsh`, as QueueService.trySessionClaim and the runner lease routes do, and the lease routes also refuse a session whose provider is disabled, as the claim query does.',
  },
  guard_grok_runner_acquisition: {
    class: 'rollout guard',
    purpose: 'Drops without an error (`RETURN NULL`) the claim or inbox-lease write of a Grok session unless the transaction declared `orbit.runner_supports_grok` = 1 and the assigned runner\'s persisted capabilities include `provider:grok` (a runner row locked by someone else also drops it), so neither an older server nor a runner without Grok support takes it.',
    removalCondition: 'Every apiserver that claims sessions or writes inbox leases on this database declares `orbit.runner_supports_grok` and itself checks that the assigned runner\'s persisted capabilities include `provider:grok`, as QueueService.trySessionClaim and the runner lease routes do.',
  },
  guard_opencode_runner_claim: {
    class: 'rollout guard',
    purpose: 'Drops without an error (`RETURN NULL`) the QUEUED to IN_FLIGHT claim of an OpenCode session (engine opencode, or with no engine provider opencode) unless the transaction declared `orbit.runner_supports_opencode` = 1, so a server that does not know OpenCode cannot claim it as Claude.',
    removalCondition: 'No apiserver that claims sessions without declaring `orbit.runner_supports_opencode` (QueueService.trySessionClaim sets it from the runner\'s supported providers) still writes to this database.',
  },
  guard_pi_runner_acquisition: {
    class: 'rollout guard',
    purpose: 'Drops without an error (`RETURN NULL`) the claim or inbox-lease write of a Pi session unless the transaction declared `orbit.runner_supports_pi` = 1 and the assigned runner\'s persisted capabilities include `provider:pi` (a runner row locked by someone else also drops it), so neither an older server nor a runner without Pi support takes it.',
    removalCondition: 'Every apiserver that claims sessions or writes inbox leases on this database declares `orbit.runner_supports_pi` and itself checks that the assigned runner\'s persisted capabilities include `provider:pi`, as QueueService.trySessionClaim and the runner lease routes do.',
  },
  guard_session_engine_acquisition: {
    class: 'rollout guard',
    purpose: 'For a session with a recorded engine, drops without an error (`RETURN NULL`) its QUEUED to IN_FLIGHT claim and refuses a new inbox lease owner or generation with SQLSTATE `object_not_in_prerequisite_state` ("this API version does not read session engines"), unless the transaction declared `orbit.claim_reads_session_engine` = 1, so a server that derives the engine from the provider slug cannot run it.',
    removalCondition: 'No apiserver that claims sessions or writes inbox leases without declaring `orbit.claim_reads_session_engine` (that is, one that derives the engine from the provider slug instead of reading `session.engine`) still writes to this database.',
  },
  managed_runner_team_shared_account_check: {
    class: 'guard',
    purpose: 'Refuses with SQLSTATE `check_violation` (constraint `managed_runner_team_shared_account_chk`) an insert or update on `managed_runner` that sets `team_shared = true` for an account whose `kind` is not `TEAM`, so a Team Cloud Machine can exist only on a team account.',
  },
  managed_volume_pool_forward_only: {
    class: 'guard',
    purpose: 'Refuses with SQLSTATE `check_violation` (no message code) a change to a pooled volume\'s identity or, once set, to the claim, persistent volume, handle, mapping or runner it went to, and any state move other than PREPARING to READY or FAILED, READY to CLAIMED or FAILED, and CLAIMED to BOUND or FAILED.',
  },
  open_list_bump_landing_candidate: {
    class: 'event',
    purpose: 'Once per statement, bumps the list-freshness epoch (`open_list_epoch`) of the owner of each landing candidate an update moved between waiting on the owner, in flight and settled, or whose owner, project, target branch, source tasks or commits, or creation time changed, or whose verdict changed while the owner is asked; its other steps, counters and summaries bump nothing.',
  },
  open_list_bump_owner: {
    class: 'event',
    purpose: 'Once per statement, bumps the list-freshness epoch (`open_list_epoch`, through `open_list_bump`, which takes a free shard with SKIP LOCKED or opens a new one) of every account whose rows changed in the table it is attached to, so their open lists reload; for `workspace` it keys the bump by workspace, for `session_request` by the peers\' workspace and listed-ness, and on `project_integration_job` it ignores an update of a job that stays RUNNING when only its heartbeat, `updated_at`, phase, round, step, step start, output time or current check moved.',
  },
  open_list_bump_sandbox: {
    class: 'event',
    purpose: 'Once per statement, bumps the list-freshness epoch (`open_list_epoch`) for the workspace of each session that gained or lost a sandbox, or whose sandbox moved between waiting for room, on its way, up and at rest; activity, disk, deadline and queue bookkeeping bumps nothing.',
  },
  open_list_bump_session: {
    class: 'event',
    purpose: 'Once per statement, bumps the list-freshness epoch (`open_list_epoch`) of the accounts whose conversation sessions were inserted, deleted, or changed in a column a list draws, keyed by workspace and listed-ness, plus the account-wide `session` key when a conversation is re-rooted or deleted with children.',
  },
  open_list_bump_via_project: {
    class: 'event',
    purpose: 'Once per statement, bumps the list-freshness epoch (`open_list_epoch`) of the owner of each project whose coordinator wakes, acceptance criterion definitions or task status counts changed.',
  },
  open_list_bump_via_session: {
    class: 'event',
    purpose: 'Once per statement, bumps the list-freshness epoch (`open_list_epoch`) of the owners of the sessions whose approvals, tag links, conversation turns or scheduled wake-ups changed, keyed by the session\'s workspace and listed-ness, ignoring turn updates that touch only delivery, lease, translation or context bookkeeping.',
  },
  open_list_bump_watch: {
    class: 'event',
    purpose: 'Once per statement, bumps the list-freshness epoch (`open_list_epoch`) for the observer session\'s workspace when a RESUME_SESSION watch is inserted, deleted, or changes state, action, observer or owner.',
  },
  open_list_bump_workspace_machine: {
    class: 'event',
    purpose: 'Once per statement, bumps the workspace\'s list-freshness epoch (`open_list_epoch`) when a workspace machine is added or removed, or when its clone state, free disk or deletion changes whether a queued session bound to it shows a clone failure or a low-disk hold.',
  },
  open_list_bump_workspace_update: {
    class: 'event',
    purpose: 'Once per statement, bumps the workspace\'s list-freshness epoch (`open_list_epoch`) when a workspace update moves it to another owner or changes any column other than its work directory path and that path\'s create and git-init settings, its work-directory probe, and its clone and repository bookkeeping.',
  },
  open_list_evidence_review_turn: {
    class: 'derived',
    purpose: 'When a conversation turn whose client turn id is `evidence-review:v1:<evidence id>` is inserted, copies the turn\'s creation time to that completion evidence\'s `review_turn_at`, so the open-list version can tell when the review window closes without joining turns; the review hold itself reads the turn, not this column.',
  },
  outcome_append_only_guard: {
    class: 'guard',
    purpose: 'Refuses every update and delete on `executable_dead_man_event`, `executable_runtime_expectation` and `executable_runtime_expectation_event` with `OUTCOME_APPEND_ONLY_VIOLATION`, keeping those ledgers append-only; no application code writes these tables any more.',
  },
  project_acceptance_definition_normalize: {
    class: 'derived',
    purpose: 'Trims a project acceptance criterion\'s text, verification method and override reason, starts its revisions at 1 on insert, raises `revision` when the text, method or satisfied-by mode changes and `semantic_revision` only when the text or satisfied-by mode does, recomputes `content_hash` and `semantic_hash`, and stamps `updated_at` on an update.',
  },
  project_action_commit_immutable: {
    class: 'guard',
    purpose: 'Refuses any update of a ratified action commit, and its delete unless its project is already gone, with `RATIFIED_ACTION_COMMIT_IMMUTABLE`.',
  },
  project_action_intent_bind_full_revision: {
    class: 'guard',
    purpose: 'Refuses a ratified action intent whose contract digest is not the project\'s current completion contract with `RATIFIED_ACTION_BINDING_STALE` (SQLSTATE `serialization_failure`), and otherwise fills in that contract\'s revision.',
  },
  project_action_intent_immutable: {
    class: 'guard',
    purpose: 'Refuses any update of a ratified action intent, and its delete unless its project is already gone, with `RATIFIED_ACTION_INTENT_IMMUTABLE`.',
  },
  project_blocker_escalation_once: {
    class: 'guard',
    purpose: 'Refuses changing a project blocker\'s `escalated_at` once it is set with `BLOCKER_ALREADY_ESCALATED`, so a blocker escalates once.',
  },
  project_blocker_resolution_final: {
    class: 'guard',
    purpose: 'Refuses rewriting a resolved project blocker\'s resolution, kind, dedupe key, generation or first-seen time with `BLOCKER_RESOLVED_IMMUTABLE`.',
  },
  project_codebase_config_guard: {
    class: 'guard',
    purpose: 'Refuses re-pointing a project codebase binding to another project or owner, or changing a root commit once observed, with `CODEBASE_AUTHORITY_INVALID`, and keeps `config_revision` in step: 0 on insert, plus one whenever a repository or ref setting changes.',
  },
  project_codebase_integration_lock: {
    class: 'guard',
    purpose: 'Refuses with `INTEGRATION_LINE_LOCKED` changing a codebase\'s `upstream_ref` while a landing candidate is active on it, and, once integration has started, clearing `integration_started_at` or changing the repository URL, root commit, ref authority, remote name or authority runner.',
  },
  project_completion_contract_definition_trigger: {
    class: 'derived',
    purpose: 'At COMMIT (deferred constraint trigger), refreshes the project\'s `project_completion_contract` snapshot and revisions after one of its acceptance criterion definitions is inserted, updated or deleted, unless the project is gone, locking the project row (FOR NO KEY UPDATE) and then the contract row to do it.',
  },
  project_completion_contract_member_trigger: {
    class: 'derived',
    purpose: 'At COMMIT (deferred constraint trigger), refreshes the `project_completion_contract` snapshot of the project, or of both projects when a member moves, after a project member is inserted, updated or deleted.',
  },
  project_completion_contract_project_trigger: {
    class: 'derived',
    purpose: 'Refreshes the project\'s `project_completion_contract` snapshot and revisions when a project is inserted or its goal, instructions, budgets, limits, convergence thresholds or config revision change.',
  },
  project_coordinator_identity_window_repair: {
    class: 'rollout guard',
    purpose: 'Before a project\'s coordinator workspace changes, records the outgoing workspace as `project_runtime.coordinator_identity_landing_id` when the identity is DERIVED, none is recorded yet, and that workspace holds the project\'s COORDINATOR membership, so that the reconcile at COMMIT does not take a coordinator an older server derived from the workspace for one a person chose.',
    removalCondition: 'No apiserver that seats a project\'s coordinator without recording `project_runtime.coordinator_identity_landing_id` still writes to this database, and no DERIVED `project_runtime` row without that value is left whose COORDINATOR member is the project\'s coordinator workspace.',
  },
  project_coordinator_pointer_guard: {
    class: 'guard',
    purpose: 'Refuses a project coordinator session pointer that names a missing session or one of another owner (`COORDINATOR_POINTER_INVALID`), or a session outside the project\'s coordination workspace (`COORDINATOR_POINTER_RELOCATED`).',
  },
  project_coordinator_reconcile: {
    class: 'effect',
    purpose: 'At COMMIT (deferred constraint trigger) after a project is inserted or its coordinator session or workspace changes, brings `project_runtime` (coordinator session, generation, identity source and landing) and the project\'s COORDINATOR `project_member` row in step with the final project row, refusing with SQLSTATE `ORB01` when an explicitly chosen coordinator agent is no longer a live agent of the account.',
  },
  project_fuse_episode_resumed_guard: {
    class: 'guard',
    purpose: 'Refuses any update of a project fuse episode once it has resumed with `PROJECT_FUSE_EPISODE_RESUMED`.',
  },
  project_handoff_approval_criterion_guard: {
    class: 'guard',
    purpose: 'Refuses changing the criterion a project handoff approval asks about with `PROJECT_HANDOFF_IMMUTABLE`.',
  },
  project_handoff_approval_guard: {
    class: 'guard',
    purpose: 'Allows a project handoff approval only the moves PENDING to APPROVED or DENIED, APPROVED to DENIED by a person, and APPROVED to APPLIED on a named task, refusing anything else with `PROJECT_HANDOFF_SPENT`, `PROJECT_HANDOFF_IMMUTABLE`, `PROJECT_HANDOFF_DECISION`, `PROJECT_HANDOFF_APPLY` or `PROJECT_HANDOFF_TRANSITION`, and stamps `updated_at`.',
  },
  project_integration_job_event_append_only: {
    class: 'guard',
    purpose: 'Refuses any update of an integration job event, and its delete unless its job is already gone, with `INTEGRATION_JOB_EVENT_APPEND_ONLY`.',
  },
  project_integration_job_terminal_guard: {
    class: 'guard',
    purpose: 'Refuses any update of an integration job that is no longer QUEUED, RUNNING or PULL_REQUEST with `PROJECT_INTEGRATION_JOB_TERMINAL`; a retry is a new job.',
  },
  project_landing_candidate_terminal_guard: {
    class: 'guard',
    purpose: 'Refuses any update of a landing candidate that is LANDED, CONFLICT, FAILED, DECLINED, CANCELLED or SUPERSEDED with `PROJECT_LANDING_CANDIDATE_TERMINAL`; a retry is a new candidate.',
  },
  project_member_ratification_project_lock: {
    class: 'serializer',
    purpose: 'Before a project member is inserted, updated or deleted, locks its project row (both rows in id order when it moves) FOR NO KEY UPDATE, so membership writes queue behind the project the same way the completion-contract refresh does.',
  },
  project_open_item_terminal_guard: {
    class: 'guard',
    purpose: 'Refuses any update of a project open item that is no longer OPEN with `PROJECT_OPEN_ITEM_TERMINAL`.',
  },
  project_promotion_terminal_guard: {
    class: 'guard',
    purpose: 'Refuses any update of a project promotion that is MERGED, DECLINED, CANCELLED or SUPERSEDED with `PROJECT_PROMOTION_TERMINAL`.',
  },
  project_rollup_candidate_note_edges: {
    class: 'derived',
    purpose: 'Once per statement, when task dependency edges are updated or deleted, appends each OPEN project task that depended through them to `project_rollup_candidate`, the superset of tasks whose lane the project list has to work out for itself instead of counting by status.',
  },
  project_rollup_candidate_note_insert: {
    class: 'derived',
    purpose: 'Once per statement, appends each inserted project task that is OPEN, or is a non-verifier VERIFICATION_PASSED task not CANCELLED or FAILED, to `project_rollup_candidate`, the superset of tasks whose lane the project list has to work out for itself instead of counting by status.',
  },
  project_rollup_candidate_note_update: {
    class: 'derived',
    purpose: 'Once per statement, appends to `project_rollup_candidate`, the superset of tasks whose lane the project list has to work out for itself instead of counting by status, each project task that is OPEN or a live non-verifier VERIFICATION_PASSED task and whose status, owner, project, policy or verification subject changed, and each OPEN dependent of a task that just became DONE, terminal or superseded.',
  },
  project_task_status_count_sync: {
    class: 'derived',
    purpose: 'Once per statement, keeps `project_task_status_count` (tasks per project and status) in step with task inserts, deletes and status or project moves.',
  },
  protect_builtin_antigravity_provider_guard: {
    class: 'rollout guard',
    purpose: 'Refuses deleting or renaming the `antigravity` model provider row with SQLSTATE `check_violation` (no message code), because the row is a fence for an older server that does not know Antigravity is built in: looked up there as a custom provider, its deliberately invalid key fails before Antigravity work can run as Claude, and its unique slug keeps an account from taking the name.',
    removalCondition: 'No apiserver that does not know `antigravity` as a built-in engine, and so would look it up in `model_provider` or let a provider be created under it, still uses this database.',
  },
  protect_builtin_cursor_provider_guard: {
    class: 'rollout guard',
    purpose: 'Refuses deleting or renaming the `cursor` model provider row with SQLSTATE `check_violation` (no message code), because the row is a fence for an older server that does not know Cursor is built in: looked up there as a custom provider, its deliberately invalid key fails before Cursor work can run as Claude, and its unique slug keeps an account from taking the name.',
    removalCondition: 'No apiserver that does not know `cursor` as a built-in engine, and so would look it up in `model_provider` or let a provider be created under it, still uses this database.',
  },
  protect_builtin_grok_provider_guard: {
    class: 'rollout guard',
    purpose: 'Refuses deleting or renaming the `grok` model provider row with SQLSTATE `check_violation` (no message code), because the row is a fence for an older server that does not know Grok is built in: looked up there as a custom provider, its deliberately invalid key fails before Grok work can run as Claude, and its unique slug keeps an account from taking the name.',
    removalCondition: 'No apiserver that does not know `grok` as a built-in engine, and so would look it up in `model_provider` or let a provider be created under it, still uses this database.',
  },
  protect_builtin_opencode_provider_guard: {
    class: 'rollout guard',
    purpose: 'Refuses deleting or renaming the `opencode` model provider row with SQLSTATE `check_violation` (no message code), because the row is a fence for an older server that does not know OpenCode is built in: looked up there as a custom provider, its deliberately invalid key fails before OpenCode work can run as Claude, and its unique slug keeps an account from taking the name.',
    removalCondition: 'No apiserver that does not know `opencode` as a built-in engine, and so would look it up in `model_provider` or let a provider be created under it, still uses this database.',
  },
  protect_builtin_orbit_provider_guard: {
    class: 'rollout guard',
    purpose: 'Refuses deleting or renaming the `orbit` model provider row with SQLSTATE `check_violation` (no message code), because the row is a fence for an older server that does not know `orbit` is the platform\'s own provider for landing sessions: looked up there as a custom provider, its deliberately invalid key fails before a landing session can run as Claude, and its unique slug keeps an account from taking the name.',
    removalCondition: 'No apiserver that does not know `orbit` as the platform\'s landing-session provider, and so would look it up in `model_provider` or let a provider be created under it, still uses this database.',
  },
  protect_builtin_pi_provider_guard: {
    class: 'rollout guard',
    purpose: 'Refuses deleting or renaming the `pi` model provider row with SQLSTATE `check_violation` (no message code), because the row is a fence for an older server that does not know Pi is built in: looked up there as a custom provider, its deliberately invalid key fails before Pi work can run as Claude, and its unique slug keeps an account from taking the name.',
    removalCondition: 'No apiserver that does not know `pi` as a built-in engine, and so would look it up in `model_provider` or let a provider be created under it, still uses this database.',
  },
  provider_dispatch_slug_guard: {
    class: 'guard',
    purpose: 'Under a per-slug advisory lock, refuses a model provider, account pool or retired provider alias slug that one of the other two tables already holds, with SQLSTATE `unique_violation` on constraint `provider_dispatch_slug_key`, so one dispatch slug names one thing.',
  },
  run_event_ingestion_provenance_guard: {
    class: 'guard',
    purpose: 'Sets a run event\'s `ingested_at` from the database clock on insert, and refuses changing it afterwards (`RUN_EVENT_INGESTED_AT_DB_OWNED`) or changing the ingesting runner or lease generation (`RUN_EVENT_INGESTION_PROVENANCE_IMMUTABLE`).',
  },
  runner_link_credential_revoke: {
    class: 'effect',
    purpose: 'When a runner is deleted or its token hash changes, records the old link credential in `runner_link_revocation` (RUNNER_DELETED or CREDENTIAL_REPLACED) and removes any revocation of the new one.',
  },
  session_admission_lock_order: {
    class: 'guard',
    purpose: 'Before a task session becomes live or stops being live (insert, delete, or a change of task, deletion, finish or work flag), takes its task\'s project and then the task in a fixed order with NOWAIT, refusing when either is busy or the task moved project (`SESSION_PROJECT_BUSY`, `SESSION_TASK_BUSY`, `SESSION_TASK_MOVED`, all SQLSTATE `lock_not_available`, retryable), and refuses a work session for a task that completes by aggregating its subtasks (`TASK_AGGREGATE_PARENT`).',
  },
  session_dispatch_dependency_check: {
    class: 'guard',
    purpose: 'At COMMIT (deferred constraint trigger), refuses a newly inserted task-work session whose task still has a prerequisite whose supersession tail is not satisfied, with `DISPATCH_DEPENDENCY_CHANGED`.',
  },
  session_engine_from_task_pin: {
    class: 'rollout guard',
    purpose: 'On insert of a task-work session with no engine, copies the engine its task pins when the task\'s provider is the session\'s provider, so a session created by an older server that knows no engine column does not start on an engine other than the pinned one.',
    removalCondition: 'No apiserver that inserts a task-work session without recording `session.engine` still writes to this database.',
  },
  session_engine_immutable: {
    class: 'guard',
    purpose: 'Refuses changing a session\'s engine once recorded, unless the same write clears its runtime session id and sets `seed_from_record`, with SQLSTATE `check_violation` on constraint `session_engine_immutable`.',
  },
  session_help_ask_guard: {
    class: 'guard',
    purpose: 'Refuses any change of a session\'s `help_ask`, which makes it a help Ask, after it was created, with `HELP_ASK_IMMUTABLE`.',
  },
  session_listed_at_on_settle: {
    class: 'derived',
    purpose: 'Moves a session\'s `listed_at` to now when it finishes, when its finish time is rewritten while its earlier run had not failed, or when it is completed.',
  },
  session_merge_projection_checkpoint_authority: {
    class: 'guard',
    purpose: 'For a convergence-managed task, refuses a session update that marks it merged or records a new merged source commit when the task has no accepted checkpoint at that commit, with `CHECKPOINT_AUTHORITY_REQUIRED`.',
  },
  session_merge_receipt_checkpoint_accepted: {
    class: 'guard',
    purpose: 'Refuses a MERGED or ALREADY_MERGED receipt that names no checkpoint for a checkpoint-managed task (`CHECKPOINT_AUTHORITY_REQUIRED`), names a checkpoint that is not ACCEPTED (`CHECKPOINT_NOT_ACCEPTED`), or lands a commit other than the one the checkpoint verified (`BRANCH_TIP_MISMATCH`).',
  },
  session_merge_receipt_immutable: {
    class: 'guard',
    purpose: 'Refuses any update of a merge receipt with `MERGE_RECEIPT_IMMUTABLE`, except one that only clears `task_id`, `checkpoint_id` or both, which is what the receipt\'s own foreign keys do when a task is deleted with its checkpoints.',
  },
  session_phase_from_facts: {
    class: 'derived',
    purpose: 'Recomputes a session\'s `phase` from its finish time, turn state, engine turn, running subagents and background jobs, and retry time on every insert and on any change to those columns.',
  },
  session_project_capacity_serialize: {
    class: 'serializer',
    purpose: 'Before a task session becomes live or stops being live, touches `updated_at` on its task\'s project (both projects when it moves) so session admissions to one project queue on that project row.',
  },
  session_request_asker_stopped: {
    class: 'effect',
    purpose: 'When an asking session ends, is completed, archived or deleted, or loses its pending retry, sets `reply_comment_due_at` on its closed session requests whose held reply was never delivered, so the reply is posted as a comment instead.',
  },
  session_request_outcome_guard: {
    class: 'guard',
    purpose: 'Refuses changing a session request\'s state, reply, excerpt, close reason or close time once it is no longer OPEN, with `SESSION_REQUEST_CLOSED`.',
  },
  session_request_recipient_ended: {
    class: 'effect',
    purpose: 'When a session that was asked something ends, is completed, archived or deleted, closes its OPEN session requests as RECIPIENT_ENDED with its last reply as the excerpt and a close reason derived from how it ended.',
  },
  session_schedule_chat_guard: {
    class: 'guard',
    purpose: 'Refuses any change of a session\'s `schedule_chat_at`, which makes it the Scheduled page chat, after it was created, with `SCHEDULE_CHAT_IMMUTABLE`.',
  },
  session_source_freeze_guard: {
    class: 'guard',
    purpose: 'Refuses with `SOURCE_PIN_IMMUTABLE` changing a session\'s SOURCE selector after creation, changing its pinned base once set, and any SOURCE state move other than SELECTED to PINNED or REFUSED.',
  },
  session_superseded_task_guard: {
    class: 'guard',
    purpose: 'Refuses starting or reviving a live session for a task that is retired or superseded, or for a check of a retired or superseded task, with `TASK_SUPERSEDED`, after locking the task and its subject FOR SHARE (inserting a user-opened session that does not start task work is let through).',
  },
  session_wiki_chat_space_guard: {
    class: 'guard',
    purpose: 'Refuses any change of a session\'s `wiki_chat_space_id`, which makes it a chat about that wiki space, after it was created, with `WIKI_CHAT_SPACE_IMMUTABLE`.',
  },
  sync_session_completed_at: {
    class: 'rollout guard',
    purpose: 'Keeps `session.archived_at` and `session.completed_at` equal, copying whichever one an update changed into the other and letting `completed_at` win on insert and when both change, so that servers from before `completed_at` and servers that write it see the same sessions as completed.',
    removalCondition: 'No apiserver that completes or restores a session through `archived_at` alone, or that reads `archived_at` without `completed_at`, still uses this database.',
  },
  task_aggregate_parent_child_delete_touch: {
    class: 'serializer',
    purpose: 'Before a subtask is deleted, locks its parent\'s project and then the parent with NOWAIT (`TASK_AGGREGATE_PROJECT_BUSY`, `TASK_AGGREGATE_PARENT_BUSY`, `TASK_AGGREGATE_SCOPE_MOVED`, all SQLSTATE `lock_not_available`, retryable) and touches the parent\'s `updated_at`, so the delete is ordered against the aggregate-parent shape check.',
  },
  task_aggregate_parent_shape_guard: {
    class: 'guard',
    purpose: 'Refuses with `TASK_AGGREGATE_PARENT_ACTIVATION` a task write that would hand the completion of a task with a live work session to its subtasks, after locking the projects and the old and new parent in a fixed order (waiting on insert; NOWAIT on update, refusing with `TASK_AGGREGATE_PROJECT_BUSY` or `TASK_AGGREGATE_PARENT_BUSY`), refuses either write with `TASK_AGGREGATE_SCOPE_MOVED` when one of those tasks changed project meanwhile (all three SQLSTATE `lock_not_available`, retryable), and touches `updated_at` on the parents it moves between.',
  },
  task_attempt_checkpoint_guard: {
    class: 'guard',
    purpose: 'Refuses closing a task attempt as SUCCEEDED without an ACCEPTED checkpoint, or closing one asked to wind down with neither a checkpoint nor a reason, with `ATTEMPT_CHECKPOINT_REQUIRED`.',
  },
  task_attempt_fence: {
    class: 'guard',
    purpose: 'Refuses a task attempt that names a scope revision or attempt generation other than the task\'s current one (`STALE_SCOPE_REVISION`, `STALE_ATTEMPT_GENERATION`), or repeats the previous non-transient attempt\'s hypothesis on the same revision (`ATTEMPT_HYPOTHESIS_UNCHANGED`).',
  },
  task_attempt_result_guard: {
    class: 'guard',
    purpose: 'Refuses rewriting a closed attempt\'s result (`ATTEMPT_OUTCOME_IMMUTABLE`) and, on any attempt, moving its status backwards (`ATTEMPT_STATUS_MONOTONIC`), changing its budget (`ATTEMPT_BUDGET_FROZEN`), lowering its steer count (`ATTEMPT_STEERS_MONOTONIC`) or withdrawing a wind-down request (`ATTEMPT_WIND_DOWN_IRREVOCABLE`), and stamps `updated_at`.',
  },
  task_checkpoint_immutable: {
    class: 'guard',
    purpose: 'Refuses any update of a task checkpoint with `CHECKPOINT_IMMUTABLE`; a new state is a new checkpoint.',
  },
  task_claimed_project_move_guard: {
    class: 'guard',
    purpose: 'Refuses moving a task that has a live session to another project with `TASK_CLAIMED_PROJECT_MOVE`, unless the transaction names in `orbit.move_task_handoff_id` an unspent MOVE_TASK handoff approval a person gave for exactly that task and move.',
  },
  task_comment_mention_delivery_file: {
    class: 'event',
    purpose: 'When a version-1 task comment is inserted, files one `task_comment_mention_delivery` row per mentioned workspace, which the mention delivery reads to notify them.',
  },
  task_convergence_counters_monotonic: {
    class: 'guard',
    purpose: 'Refuses lowering a task\'s scope revision (`SCOPE_REVISION_MONOTONIC`) and, while the scope revision stays the same, lowering its attempt generation (`ATTEMPT_GENERATION_MONOTONIC`) or a convergence counter (`CONVERGENCE_COUNTER_REGRESSED`), except that a write recording new progress may set a resettable counter to zero.',
  },
  task_convergence_decision_fence: {
    class: 'guard',
    purpose: 'Refuses a convergence decision that names a scope revision or attempt generation other than the task\'s current one, with `STALE_SCOPE_REVISION` or `STALE_ATTEMPT_GENERATION`.',
  },
  task_convergence_decision_immutable_guard: {
    class: 'guard',
    purpose: 'Refuses any update of a convergence decision with `CONVERGENCE_DECISION_IMMUTABLE`.',
  },
  task_dispatch_epoch_bump_edges_delete: {
    class: 'derived',
    purpose: 'Once per statement, advances `task_dispatch_epoch` for each task that lost a dependency edge, so a run request made before the change no longer matches.',
  },
  task_dispatch_epoch_bump_edges_insert: {
    class: 'derived',
    purpose: 'Once per statement, advances `task_dispatch_epoch` for each task that gained a dependency edge, so a run request made before the change no longer matches.',
  },
  task_dispatch_epoch_bump_edges_update: {
    class: 'derived',
    purpose: 'Once per statement, advances `task_dispatch_epoch` for the waiting task (`task_id`) of each updated dependency edge, both the one it named before the update and the one it names after, so a run request made before the change no longer matches; the prerequisite\'s epoch is not touched.',
  },
  task_dispatch_epoch_bump_update: {
    class: 'derived',
    purpose: 'Once per statement, advances `task_dispatch_epoch` for each task whose `run_at` or status changed and for each dependent of a task whose status changed, so a run request made before the change no longer matches.',
  },
  task_dispatch_epoch_seed: {
    class: 'derived',
    purpose: 'Once per statement, inserts a `task_dispatch_epoch` row for each new task.',
  },
  task_done_canonical_writer_fence: {
    class: 'guard',
    purpose: 'Refuses lowering a task\'s `completion_fence_revision` (`TASK_COMPLETION_FENCE_REVISION_DOWNGRADE`) and, for a fenced task, moving it to DONE without the completion fact its completion criterion or completion policy asks for (a verdict, a confirmed current evidence revision, an owner confirmation, all children done, or a passing verifier) with `TASK_DONE_CANONICAL_FACT_REQUIRED`; for an EXECUTABLE task it checks only that an acceptance command and expected exit code are declared, not that the command ran.',
  },
  task_fork_guard: {
    class: 'guard',
    purpose: 'Refuses changing where a task was forked from after it was created with `TASK_FORK_IMMUTABLE`.',
  },
  task_legacy_evidence_import_immutable: {
    class: 'guard',
    purpose: 'Refuses any update of a legacy evidence import row with `TASK_LEGACY_EVIDENCE_IMPORT_IMMUTABLE`.',
  },
  task_list_task_count_sync: {
    class: 'derived',
    purpose: 'Once per statement, keeps `task_list.task_count` and `task_done_count` in step with task inserts, deletes and moves between lists or into and out of DONE.',
  },
  task_owner_confirmation_review_reviewer_ended: {
    class: 'effect',
    purpose: 'When a reviewer session ends, is completed, archived or deleted, stamps `reviewer_ended_at` on its owner-confirmation reviews that have no REVIEW or RETURN record yet.',
  },
  task_progress_epoch_advance: {
    class: 'derived',
    purpose: 'When a DONE, CANCELLED or FAILED task is reopened, starts a new `task_progress` lifecycle epoch and clears the reported phase, counts, message and last progress time.',
  },
  task_provenance_immutable: {
    class: 'guard',
    purpose: 'Refuses changing a task\'s trigger event, or its discovered-from project, source task or source session other than clearing one whose target is gone, with `TASK_PROVENANCE_IMMUTABLE`.',
  },
  task_scope_freeze_guard: {
    class: 'guard',
    purpose: 'Refuses changing the title, description or acceptance criteria of a task that has a recorded scope revision and is IN_PROGRESS or ever had an attempt, unless the write moves it to a recorded revision that holds exactly that text (`SCOPE_FROZEN`, `SCOPE_REVISION_NOT_RECORDED`, `SCOPE_REVISION_CONTENT_MISMATCH`), and refuses raising any task\'s `scope_revision` to an unrecorded one while its text stays the same (`SCOPE_REVISION_NOT_RECORDED`).',
  },
  task_scope_revision_authority_guard: {
    class: 'guard',
    purpose: 'Refuses a task scope revision after the first unless a USER authorized it, with `SCOPE_CHANGE_REQUIRES_USER`.',
  },
  task_scope_revision_immutable_guard: {
    class: 'guard',
    purpose: 'Refuses any update of a task scope revision with `SCOPE_REVISION_IMMUTABLE`.',
  },
  task_supersession_guard: {
    class: 'guard',
    purpose: 'Refuses a task naming a successor unless it is CANCELLED or FAILED and the successor exists with the same owner and project, closes no cycle and keeps the chain within 256 hops (`TASK_SUPERSESSION_NOT_TERMINAL`, `TASK_SUPERSESSION_UNKNOWN_SUCCESSOR`, `TASK_SUPERSESSION_CROSS_TENANT`, `TASK_SUPERSESSION_CROSS_PROJECT`, `TASK_SUPERSESSION_CYCLE`, `TASK_SUPERSESSION_CHAIN_TOO_LONG`).',
  },
  task_supersession_live_session_guard: {
    class: 'guard',
    purpose: 'Refuses retiring or superseding a task while a live work session runs it or a live check of it, with `TASK_RETIRED_WHILE_RUNNING`.',
  },
  task_supersession_project_lock_order: {
    class: 'serializer',
    purpose: 'Before a task\'s terminal reason, successor or project changes, locks the old and new project rows in id order with NOWAIT, refusing when one is busy with `TASK_SUPERSESSION_PROJECT_BUSY` (SQLSTATE `lock_not_available`, retryable).',
  },
  task_supersession_successor_move_guard: {
    class: 'guard',
    purpose: 'Refuses moving a task that replaces another to a different project or owner than its predecessor with `TASK_SUPERSESSION_SUCCESSOR_MOVED`.',
  },
  task_verdict_revision_advance: {
    class: 'derived',
    purpose: 'Sets `verdict_revision` to 1 when a task is inserted with a verdict and a revision of 0, and raises it by one when an update sets a different verdict and the writer did not move the revision itself; clearing a verdict does not raise it.',
  },
  task_verdict_revision_monotonic: {
    class: 'guard',
    purpose: 'Refuses lowering a task\'s `verdict_revision` with `VERDICT_REVISION_NOT_MONOTONIC`.',
  },
  task_verdict_revoked_on_reopen: {
    class: 'derived',
    purpose: 'Clears the verdict of a task that leaves DONE with its verdict unchanged, and refuses that move for a verifier task with `VERIFIER_STATUS_DERIVED_FROM_VERDICT`, whose status follows its verdict.',
  },
  task_verification_carrier_status_derive: {
    class: 'derived',
    purpose: 'For a verifier task, forces completion criterion VERIFICATION and policy MANUAL with no acceptance command, and derives its status from its verdict (DONE with one, OPEN again without), refusing to attach a task that already has completion evidence (`VERIFIER_ATTACH_COMPLETION_EVIDENCE_EXISTS`), a new verdict on a cancelled, retired or superseded verifier (`RETIRED_VERIFIER_VERDICT_REFUSED`) and a status other than DONE beside a verdict (`VERIFIER_STATUS_DERIVED_FROM_VERDICT`).',
  },
  task_verification_finding_fence: {
    class: 'guard',
    purpose: 'Refuses a verification finding that names a scope revision other than the task\'s current one with `STALE_SCOPE_REVISION`.',
  },
  task_verification_finding_immutable_guard: {
    class: 'guard',
    purpose: 'Refuses any update or delete of a verification finding with `FINDING_IMMUTABLE`, except while `orbit.account_purge` names the finding\'s owner.',
  },
  task_verification_subject_guard: {
    class: 'guard',
    purpose: 'Refuses pointing a task\'s check at itself (`TASK_VERIFICATION_SELF`), at a retired or superseded task (`TASK_VERIFICATION_SUBJECT_SUPERSEDED`), at a check or from a task that is already checked (`TASK_VERIFICATION_OF_VERIFICATION`), and refuses when the subject is being written (`TASK_VERIFICATION_SUBJECT_BUSY`, SQLSTATE `lock_not_available`, from a FOR SHARE NOWAIT lock).',
  },
  task_verification_verdict_atomic: {
    class: 'guard',
    purpose: 'Refuses a verifier task that becomes DONE without a verdict with `VERDICT_REQUIRED_WITH_DONE`.',
  },
};
