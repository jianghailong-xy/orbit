/**
 * Exit conditions for every durable open blocker or signal understood by the API server.
 *
 * WHY THIS IS AN INVENTORY
 * ------------------------
 * Opening a state is easy to see at the call site; the transition that makes it stop being true
 * often belongs to a later event and a different service. That asymmetry has repeatedly produced
 * half state machines. This table makes the other edge part of declaring the type. The contract in
 * `blocker-signal-exit-inventory.spec.ts` derives the live `project_blocker.kind` set by replaying
 * migrations, derives durable signal-code declarations with a whole-source syntax scan, and
 * refuses a declaration that has no row here.
 *
 * This is intentionally an inventory, not a new runtime dispatcher. Some project-blocker kinds
 * survive the deleted coordinator control loop as database-compatible history, and this task does
 * not reintroduce or refactor that loop. `resolveWhen` states the predicate that ends an episode;
 * the service that owns that predicate remains the service that applies it. Besides its own
 * predicate, every open `PROJECT_BLOCKER` also ends when the account owner resolves it with a written
 * reason (`project-blocker-resolution.ts`, resolved_by = USER).
 *
 * SCOPE
 * -----
 * `PROJECT_BLOCKER` is the closed set enforced by `project_blocker_kind_chk`. `DURABLE_SIGNAL` is
 * a named `*_SIGNAL_CODE`, `*_SIGNAL_KIND`, or `*_SIGNAL_TYPE` (or an inline `signalCode` /
 * `signalKind` / `signalType` literal) whose episode can remain open after the producing call.
 * Coordinator wake events are append-only facts with a terminal receipt, not open states, and
 * therefore are not entries in this table.
 */

export type BlockerSignalFamily = 'PROJECT_BLOCKER' | 'DURABLE_SIGNAL';

export interface BlockerSignalExitRegistration {
  family: BlockerSignalFamily;
  type: string;
  /** A falsifiable condition for the open episode to end, not merely an imperative like "fix it". */
  resolveWhen: string;
}

export const BLOCKER_SIGNAL_EXIT_INVENTORY = [
  {
    family: 'PROJECT_BLOCKER',
    type: 'WHO_UNRESOLVED',
    resolveWhen:
      'The task ceases to be live work, or its latest dispatch is no longer refused as WHO_UNRESOLVED after an assignee is selected.',
  },
  {
    family: 'PROJECT_BLOCKER',
    type: 'WHO_NOT_IN_TEAM',
    resolveWhen:
      'The task ceases to be live work, or its latest dispatch is no longer refused as WHO_NOT_IN_TEAM after the assignee joins the project team or is replaced.',
  },
  {
    family: 'PROJECT_BLOCKER',
    type: 'WHO_DISABLED',
    resolveWhen:
      'The task ceases to be live work, or its latest dispatch is no longer refused as WHO_DISABLED after the assignee is enabled or replaced.',
  },
  {
    family: 'PROJECT_BLOCKER',
    type: 'PROVIDER_UNAVAILABLE',
    resolveWhen:
      'The task ceases to be live work, or a later dispatch no longer reports PROVIDER_UNAVAILABLE because the provider recovered or the task was pinned elsewhere.',
  },
  {
    family: 'PROJECT_BLOCKER',
    type: 'RUNTIME_REQUIREMENT_UNMET',
    resolveWhen:
      'The task ceases to be live work, or a later dispatch no longer reports RUNTIME_REQUIREMENT_UNMET after a runner satisfies the requirement or the requirement is removed.',
  },
  {
    family: 'PROJECT_BLOCKER',
    type: 'NO_PROJECT_WORKSPACE',
    resolveWhen:
      'The project has at least one enabled, non-deleted workspace, or the affected task ceases to be live work and no later dispatch repeats this refusal.',
  },
  {
    family: 'PROJECT_BLOCKER',
    type: 'NO_MATCHING_RUNNER',
    resolveWhen:
      'The task ceases to be live work, or a later dispatch finds an online runner satisfying the task and no longer reports NO_MATCHING_RUNNER.',
  },
  {
    family: 'PROJECT_BLOCKER',
    type: 'MERGE_CONFLICT',
    resolveWhen:
      'No non-obsolete branch evidence for the subject task still reports mergeStatus=conflict, normally because the branch merged or the attempt was replaced.',
  },
  {
    family: 'PROJECT_BLOCKER',
    type: 'TEST_FAILED',
    resolveWhen:
      'The exhausted task is settled, cancelled, or retired after review, so its terminal failure-budget condition is no longer part of the live project work.',
  },
  {
    family: 'PROJECT_BLOCKER',
    type: 'VERIFICATION_FAILED',
    resolveWhen:
      'The current verification consequence no longer raises a non-PASS condition because a later check passes, the verdict is revoked or replaced, or the subject becomes obsolete.',
  },
  {
    family: 'PROJECT_BLOCKER',
    type: 'BUDGET_EXHAUSTED',
    resolveWhen:
      'The rolling daily dispatch count falls below sessionBudgetPerDay because its oldest counted action leaves the window, or the configured budget is raised or removed.',
  },
  {
    family: 'PROJECT_BLOCKER',
    type: 'AWAITING_USER_APPROVAL',
    resolveWhen:
      'The referenced approval is approved, denied, expired, or withdrawn, leaving no unanswered approval request for this episode. Raised for a delivery that changed files outside its declaration (OUTSIDE_DECLARED_SCOPE), it ends when that task has a merge receipt that is landing evidence.',
  },
  {
    family: 'PROJECT_BLOCKER',
    type: 'AWAITING_USER_INPUT',
    resolveWhen:
      'The referenced session leaves AWAITING_INPUT, is deleted, or belongs to an attempt whose task has been retired or superseded.',
  },
  {
    family: 'PROJECT_BLOCKER',
    type: 'POLICY_MANUAL_HOLD',
    resolveWhen:
      'The project is no longer MANUAL, or no eligible task remains held because the work was manually started, settled, cancelled, or otherwise became ineligible. Raised for work whose stated criterion moved after it was declared (ACCEPTANCE_STANDARD_MOVED), it ends when that task has a merge receipt that is landing evidence.',
  },
  {
    family: 'PROJECT_BLOCKER',
    type: 'DEPENDENCY_CYCLE',
    resolveWhen:
      'The combined prerequisite and parent-child graphs contain no cycle for the project after an edge is removed or the affected work is retired.',
  },
  {
    family: 'PROJECT_BLOCKER',
    type: 'COORDINATOR_UNAVAILABLE',
    resolveWhen:
      'The project again has an enabled coordinator agent and usable coordination workspace, or a task-scoped refusal is superseded by a later admissible dispatch.',
  },
  {
    family: 'PROJECT_BLOCKER',
    type: 'COORDINATOR_NO_PROGRESS',
    resolveWhen:
      'Nothing raises this kind any more: the coordinator fuse counts agent spend, not wakes. Migration 0266 resolved, as AUTO, every row raised before that change.',
  },
  {
    family: 'PROJECT_BLOCKER',
    type: 'AGGREGATE_PARENT_UNSATISFIABLE',
    resolveWhen:
      'The aggregate parent gains or restores a child that can complete it, changes completion policy, or the parent itself is settled, cancelled, or retired.',
  },
  {
    family: 'PROJECT_BLOCKER',
    type: 'SUCCESSOR_OUTSIDE_SUBTREE',
    resolveWhen:
      'The replacement work is re-parented under the aggregate parent, the child retirement is cleared, the retired child is removed, or the parent ceases to be live work.',
  },
  {
    family: 'PROJECT_BLOCKER',
    type: 'VERIFICATION_REQUIRED',
    resolveWhen:
      'A live verification task is filed for the subject, its completion policy changes, or the subject is settled, cancelled, retired, or superseded.',
  },
  {
    family: 'PROJECT_BLOCKER',
    type: 'VERIFICATION_CANNOT_CONCLUDE',
    resolveWhen:
      'The check records a verdict, or that inconclusive check is cancelled, replaced, retired, or made obsolete with its subject.',
  },
  {
    family: 'PROJECT_BLOCKER',
    type: 'ENVIRONMENT_BROKEN',
    resolveWhen:
      'A later current-scope finding no longer classifies the environment as broken after repair, or the finding or its task is invalidated, retired, or superseded.',
  },
  {
    family: 'PROJECT_BLOCKER',
    type: 'HUMAN_DECISION_REQUIRED',
    resolveWhen:
      'The stored episode resolves when the task reaches a terminal status; the evidence-bound projection that used to raise it was removed with the judgment machinery on 2026-09-02. Raised before 2026-10-14 for a task that kept a completion criterion Orbit questioned, with a written reason (CRITERION_EXEMPTION_ARGUED, a coordinator delivery review since), it ends when that task has a merge receipt that is landing evidence.',
  },
  {
    family: 'PROJECT_BLOCKER',
    type: 'COMPLETION_ACK_STALE',
    resolveWhen:
      'The exact legacy v1 turn is ACKed and a matching DECIDED EXECUTABLE request/result canonically projects its PASS or FAIL outcome; the append-only incident and repair facts remain after the active projection and blocker close.',
  },
  {
    family: 'PROJECT_BLOCKER',
    type: 'SOURCE_UNRESOLVED',
    resolveWhen:
      'A later SOURCE resolution for the same subject reaches SELECTED — because the codebase binding was created or repointed, the ref exists again at its authority, or the prerequisite the closure needed landed — and no later dispatch repeats the refusal; or the affected task ceases to be live work. Retrying alone never ends it: all eight refusal codes routed here (the precise one is in the blocker detail) say a person must change configuration or land something first.',
  },
  {
    family: 'PROJECT_BLOCKER',
    type: 'UNKNOWN_FAILURE',
    resolveWhen:
      'The unclassified failure or dead-letter loss is acknowledged and cleared, or later attributable evidence replaces it and the original subject is settled or obsolete.',
  },
  {
    family: 'DURABLE_SIGNAL',
    type: 'ATTEMPT_ENDED_WITHOUT_JUDGMENT_PATH',
    resolveWhen:
      'The task is deleted, DONE or CANCELLED, or records a later FAILED decision; its timeline comment remains append-only audit evidence.',
  },
  {
    family: 'DURABLE_SIGNAL',
    type: 'EXECUTABLE_ACCEPTANCE_UNAVAILABLE',
    resolveWhen:
      'A later reserved EXECUTABLE turn records a comparable command result, or the task is explicitly failed, cancelled, retired, or otherwise ceases to await this criterion; the timeline comment remains append-only audit evidence.',
  },
  {
    family: 'DURABLE_SIGNAL',
    type: 'WORK_NOT_ON_BRANCH',
    resolveWhen:
      "The checkout's work reaches the branch: the ended session's Commit puts it there, a later run of the same task commits it, or it is committed by hand — each of which clears the session's worktreeDirty and so retires the Commit action this signal points at. The episode also ends when the task is cancelled or its work is abandoned. The timeline comment remains append-only audit evidence.",
  },
  {
    family: 'DURABLE_SIGNAL',
    type: 'TASK_DISPATCH_REFUSED',
    resolveWhen:
      "Another run is put on the task — any start door's applyWorkspaceRun clears task.dispatch_refusal unless the refusal is that very run's — and that run is not refused in turn; a run refused again replaces the fact with its own. Also ends when the task is deleted. The timeline comment and the TASK_DISPATCH_REFUSED wake row remain append-only audit evidence.",
  },
  {
    family: 'DURABLE_SIGNAL',
    type: 'HARNESS_FAULTS_HELD',
    resolveWhen:
      "A run of the task's work that did not fail on a HARNESS, SETUP or POLICY_GATE code joins its newest three: a run started by hand (Run Now / task_start) lifts the hold while it runs, and for good unless it too ends on one of those failure codes. The hold is derived from the runs (tasks/harness-fault-hold.ts), so nothing has to be cleared. Also ends when the task is DONE, CANCELLED or deleted. The timeline comment remains append-only audit evidence.",
  },
] as const satisfies readonly BlockerSignalExitRegistration[];
