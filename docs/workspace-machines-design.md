# Multi-Machine Workspaces & Source-First Creation: Design Document

> **Status:** Revision 3 (2026-12-11) — signed off. Folds in Claude Fable 5.2's Revision 1 review (`35Ci68OYjNfyFSzja2rPD`), owner rulings R1–R10 (2026-12-11), and Fable's Revision 2 sign-off fixes N1–N5 + nits (`35CiqNHvvWtH0RkyuMaJD`, N5 confirmed by owner 2026-12-11).
> **Implementation plan:** [`docs/workspace-machines-plan.md`](workspace-machines-plan.md) (`T0`–`T31`, release gates `G1`–`G6`).
> **Baseline:** Orbit `main` (`docs/github-workspace-design.md`, `docs/first-workspace-contract.md`, `docs/managed-runner-no-default-workspace.md`, `docs/subagent-design.md` §10, `docs/workspace-default-model-design.md`).
> **Product thesis:** *What the user cares about is the Workspace; the Machine is merely a resource of the Workspace.*

---

## 0. One-Page Summary & Settled Rulings

Today Orbit binds every workspace 1:1 to a single `(runnerId, workDir)` pair. That creates two product frictions:

1. **Machine-first creation:** Onboarding and creation start inside one machine's folder form (`Orbit Cloud` → `/home/orbit/<name>`), with **From GitHub** demoted below an `or` divider.
2. **Duplicate workspaces across machines:** Using one repository on a Linux server, Orbit Cloud, and a Mac mini forces N separate workspaces with duplicated settings, prompts, wiki bindings, landing modes, and session folders — and forces cross-machine `delegate(needs=["os:darwin"])` to guess sibling workspaces by matching `repoUrl`.

This design separates **Workspace** (what the user works on) from **Machines** (an ordered pool of compute resources attached to that workspace), with two explicit workspace sources:

| Aspect | **From GitHub** (`source = GITHUB`) | **From a machine** (`source = MACHINE`) |
|---|---|---|
| Identity | A GitHub repository (`githubRepoId`) | A folder on one specific machine |
| Attached machines | **1 to N** priority-ordered pool (0 only if the runner itself is deleted) | **Strictly 1** (locked to that machine) |
| Cross-machine scheduling | **Allowed** — sessions, tasks, and `delegate` schedule across attached machines | **Forbidden** within the workspace (stays on its one machine) |
| Uncommitted code across machines | **Auto-commit and push** to `refs/orbit/sync/<session>/<run>` before handoff | N/A (cannot cross machines) |
| Default `enableWorktree` | `true` (isolated session branches on by default) | `false` (unchanged from `first-workspace-contract.md`) |

### Owner Rulings (2026-12-11)

**Core product rulings:**
1. **Two creation modes:** Creation starts from source (**From GitHub** vs **From a machine**), not from a machine's directory form.
2. **Cross-machine boundary:** Only **GitHub-sourced** workspaces may attach multiple machines and cross machines, because GitHub-sourced workspaces can commit and push across machines via Orbit's GitHub App. Local-folder workspaces are restricted to one machine.
3. **Uncommitted code sync:** Automatically commit and push when crossing machines in a GitHub workspace.
4. **Session & task machine selection:** Prioritize selecting the **first matching machine** in workspace priority order.
5. **Migration of existing duplicate workspaces:** Ignore for now (no merge/consolidation wizard; existing rows operate as 1-machine workspaces).

**Review rulings (R1–R10, all as recommended by Fable):**
- **R1 — Legacy `delegate(needs)` fallback (incl. N5):** Keep today's `repoUrl` cross-workspace fallback unchanged in v1 for `MACHINE` workspaces **and** for `GITHUB` workspaces that have **exactly 1** active machine (preserves existing GitHub-cloned duplicate Linux+Mac setups on deploy). Refuse with `NO_MATCHING_MACHINE` once a `GITHUB` workspace has **≥2** active machines.
- **R2 — Asleep Orbit Cloud at #1 vs. online self-hosted machine at #2:** Honor priority order and wake #1; skip only if a managed runner is `FAILED` and not coming back (`managed && !comingBack`).
- **R3 — Avoiding CI noise on handoff checkpoints:** Push handoffs to **`refs/orbit/sync/<session>/<run>`** (never `[skip ci]`, never touching `refs/heads/*` until landing; deleted on completion). Verify in the P2 live two-runner test that GitHub App installation tokens may write `refs/orbit/*`.
- **R4 — Detaching the last machine of a `GITHUB` workspace:** Refuse explicit detach of the last machine (*"delete the workspace instead"*); 0 machines can occur only if the runner itself is deleted.
- **R5 — Per-machine engine account slot columns:** Not in v1. Use Automatic per machine; workspace pins apply only on a runner reporting that slot; stop `claude-account-swap.ts` from rewriting the shared column on multi-machine workspaces.
- **R6 — Task runs:** First matching machine wins (same rule as interactive sessions, rather than comparing routed model tiers across later machines).
- **R7 — Authority for machine pool changes:** Follow Orbit's agent-first convention — **agent-callable behind an owner approval card** for attach, detach, `workDir`, and per-machine `env`; **free** for reorder; **human-only** for `schedulingMode` (`AUTO` ↔ `MANUAL`).
- **R8 — All attached machines offline:** Queue on the first `AUTO` machine with no hard refusal (Pass 3), preserving scheduled runs, overnight task dispatch, and Feishu.
- **R9 — Single-runner features in v1:** Wiki repo ops, conditions, schedules, main checkout, transcript import, help-ask, session move, free-model-trial, and `open-list-version` run on **`primaryAutoMachine`** (the lowest-position `AUTO` machine, waiting if offline — never on a `MANUAL` machine) in v1.
- **R10 — Secret scan before auto-commit handoff:** Refuse handoff and name the offending path(s) if an untracked file trips Orbit's secret scan.

### Explicit Non-Goals (v1)

- Merging or migrating pre-existing separate workspaces into one multi-machine workspace.
- Promoting a `MACHINE` workspace into a `GITHUB` workspace after creation (future follow-up; retires R1 when built).
- Non-GitHub Git remotes (GitLab, Bitbucket, SSH-only remotes) for multi-machine auto-clone/sync.
- Mid-turn migration of a live engine process from one runner to another (an active session remains pinned to its `Session.workspaceMachineId` and `assignedRunnerId` for its lifetime).

---

## 1. Current State & Codebase Anchors

Paths below are under `src/apiserver/src/` unless noted.

| Current behavior | Code anchor | Impact on this design |
|---|---|---|
| `Workspace` carries a single `runnerId`, `workDir`, `cloneState`, `cloneError`, `cloneCredential`, `workDirExists/IsGit/FreeBytes` | `src/apiserver/prisma/schema.prisma:1515-1709` | Per-machine columns move to `WorkspaceMachine`, with explicit dual-write mirror during rolling deploy (§3.3). |
| `removeRunner` / `deregister` hard-delete `Runner`, relying on `Workspace.runner` `ON DELETE CASCADE`; `ProjectCodebase.authorityRunner` (`:4602`) and `ProjectMember.agent` (`:5912`) have `Restrict` FKs | `runners/runners.service.ts:1630-1636`, `runner-api/runner-api.controller.ts:2141`, `schema.prisma:1561, 4602, 5912` | Two-release FK migration: app-side explicit delete of `MACHINE` workspaces + re-point of `GITHUB` workspaces first, then `ON DELETE SET NULL` (§3.2). |
| `SessionsService.create` sets `assignedRunnerId` before preflight and does not verify explicit `assignedRunnerId` belongs to `workspaceId`; `QueueService`, `workspaceCloneHoldSql`, and `sessionDiskHoldSql` read via `Workspace` | `sessions/sessions.service.ts:1697-2073`, `queue/queue.service.ts:819-823, 1336`, `common/workspace-clone-gate.ts:17`, `common/runner-disk-gate.ts:21` | Add `Session.workspaceMachineId`, validate explicit runner attachment, and evaluate seed/route/preflight per candidate machine in priority order (§3.2, §5). |
| Empty-workspace seed (`workspace-provider.ts:164-174`, `trial-default.ts`), task routing (`tasks/task-route-decision.ts:313-333, 716, 909, 1067`), and `claude-account-swap.ts:282` depend on `workspace.runnerId` | Same files | Per-machine resolution loop in §5.1; `claude-account-swap.ts` skips rewriting shared column on multi-machine workspaces (R5). |
| Tasks, forks, integration/landing jobs, wiki repo ops, conditions, schedules, main checkout, service tokens, and PATs assume 1 runner per workspace | `tasks/tasks.service.ts`, `tasks/task-fork.ts`, `runner-api/integration-job-relay.ts`, `runner-api/service-token.authorizer.ts:248`, `wiki-worker/wiki-repo-ops.ts`, `conditions/conditions.service.ts`, `workspaces/main-checkout.service.ts` | Covered explicitly in §6 (dedicated Phase P1.5) and §4.4. |
| `GithubWorkspaceService` keys `gitCredential`, `cloneRequestsFor`, `applyCloneReports`, and `retryClone` on `Workspace.runnerId` | `github/github-workspace.service.ts:95-250` | Keyed on active `WorkspaceMachine` rows, preserving single-repo 1-hour installation token security (§4.3). |
| `runnerId`, `workDir`, and `env` are agent-writable behind an owner approval card (`ORCHESTRATOR_WORKSPACE_CREATE_FIELDS`, `WORKSPACE_WRITE_CARD_FIELDS`); routing/SubAgent switches are `HUMAN_ONLY_WORKSPACE_FIELDS` | `runner-api/runner-agents.controller.ts:32-48, 205`, `runner-api/runner-workspace-approval.ts:56-63` (wiki `34veSl5pl9qW9dc2uWJRS`) | Attach/detach/`workDir`/per-machine `env` join the approval-card door; reorder is free; `schedulingMode` is human-only (R7). |
| `subagent-remote.ts` matches `needs` by scanning sibling workspaces with equal `repoUrl` (sorted by quota headroom), treats same-workspace as `local`, and `subagent_remote.go` runs on target HEAD and discards edits | `runner-api/subagent-remote.ts:53-289`, `src/runner-go/subagent_remote.go:1167-1211`, `docs/subagent-design.md` §10 | `GITHUB` workspaces route intra-workspace by `position`, sync via `refs/orbit/sync/<session>/<run>`, and support write-back (§7). |
| `worktree.go` only fetches on merge/push, not when creating a new session worktree | `src/runner-go/worktree.go:2830, 2884` | `GITHUB` workspaces perform a bounded fetch of merge target before creating a new session worktree (§5.4). |
| All 4 client sidebars are already flat; `MachineSetupCard` is machine-first; web composer hard-sends `assignedRunnerId: runner.id` | `src/web/src/components/MachineSetupCard.tsx:242-411`, `WorkspaceConsole.tsx:58-64`, `WorkspaceView.tsx:7843`, Android `ComposerApi.kt:82-93` | Source-first creation card, composer driven by `recommendedMachineId` (omitting `assignedRunnerId` for Auto), and graceful 0-machine UI (§9). |

---

## 2. Product Model: Workspace vs. Machine

### 2.1 Ownership Split

**Workspace (logical unit of work — shared across all attached machines):**
- Identity & source: `name`, `description`, `source` (`GITHUB` | `MACHINE`), `repoUrl`, `githubRepoId`, `githubInstallationId`, `cloneRef`
- Collaboration & organization: `sessions`, `sessionFolders`, `assignedTasks`, `wikiSpaceBindings`, `projectMemberships`, `coordinatorForProjects`, `feishuAppDefaults`, `feishuChatRoutes`, `position` (sidebar order)
- Behavior & policy: `systemPrompt`, `appendSystemPrompt`, `disallowedTools`, `permissionRules`, `enableWorktree`, `defaultMergeTarget`, `landingMode` (`PUSH_AS_ME` | `PULL_REQUEST`), `pushAsMeRefusal`, `effort`, `modelRouting*`, `subagentsEnabled`, `workflowsEnabled`, `canCreateTasks`, `canDelegate`, `maxConcurrentTasks`, `enabled`, `env` (workspace-level base env)
- Default provider/model derivation: `lastProviderByWorkspace` (last human-opened session in this workspace across all its machines)

**WorkspaceMachine (one compute resource attached to a workspace):**
- Binding & priority: `workspaceId`, `runnerId`, `position` (0-based priority order; lower = preferred)
- Scheduling policy: `schedulingMode` (`AUTO` | `MANUAL`)
  - `AUTO` (default): eligible for automatic session placement, task dispatch, schedules, Feishu, and agent `delegate`.
  - `MANUAL`: excluded from all automatic placement (sessions without explicit machine pick, task runs, schedules, Feishu, R9 primary-machine features, and both `delegate(needs)` and `delegate(machine)`). Used **only** when a human explicitly selects that machine through an owner-authenticated client door; runner-authenticated doors can **never** place work on a `MANUAL` machine. Protects production hosts and personal laptops.
- Machine-local checkout & health: `workDir`, `autoCreateWorkDir`, `autoInitGit`, `cloneState`, `cloneError`, `cloneStartedAt`, `cloneFinishedAt`, `cloneCredential`, `workDirExists`, `workDirIsGit`, `workDirProbedAt`, `workDirFreeBytes`, `workDirTotalBytes`
- Machine-local overrides: `env` (optional per-machine env map merged on top of `Workspace.env` at claim time)
- Engine accounts (R5): No per-machine account columns in v1. Each runner resolves accounts locally (Automatic by default); existing workspace-level account slot columns (`codexAccount`, `claudeAccount`, etc.) apply only on a runner that reports that slot ID, falling back to Automatic/Default on all other runners. `runners/claude-account-swap.ts:282` must skip rewriting `Workspace.claudeAccount` when a workspace has `source = GITHUB` and >1 active machine (or more generally, only rewrite for single-machine workspaces).

### 2.2 Strict Source Invariants

1. `source = GITHUB` **iff** `githubRepoId IS NOT NULL` (enforced by DB `CHECK` constraint).
2. `source = MACHINE` workspaces have **at most 1** active (`deletedAt IS NULL`) `WorkspaceMachine` row, enforced inside the mutating transaction under the `workspace` row lock (`SELECT ... FOR UPDATE`). Any attempt to attach a second machine returns `409 WORKSPACE_SINGLE_MACHINE`.
3. `systemPurpose = 'DRIVE_CHAT'` (`docs/drive-chat-runs-on-cloud.md`) is always `source = MACHINE`, hidden by `VISIBLE_WORKSPACE`, and refuses all machine management doors.
4. New `GITHUB` workspaces default to **`enableWorktree = true`** so every session automatically gets an isolated `orbit/...` branch. New `MACHINE` workspaces keep **`enableWorktree = false`** (`first-workspace-contract.md` §3.2).

---

## 3. Data Model & Rolling-Deploy Safety

### 3.1 Prisma Schema Additions

```prisma
enum WorkspaceSource {
  GITHUB
  MACHINE
}

enum WorkspaceMachineSchedulingMode {
  AUTO
  MANUAL
}

model WorkspaceMachine {
  id                  String                         @id @default(uuid(7)) @db.Uuid
  workspaceId         String                         @map("workspace_id") @db.Uuid
  workspace           Workspace                      @relation(fields: [workspaceId], references: [id], onDelete: Cascade)
  runnerId            String                         @map("runner_id") @db.Uuid
  runner              Runner                         @relation(fields: [runnerId], references: [id], onDelete: Cascade)
  ownerId             String                         @map("owner_id") @db.Uuid

  /// Priority order within the workspace (0, 1, 2...). Lower = preferred on session create, tasks, and delegate(needs).
  position            Int                            @default(0)
  /// AUTO: eligible for automatic selection. MANUAL: explicit human selection only.
  schedulingMode      WorkspaceMachineSchedulingMode @default(AUTO) @map("scheduling_mode")

  workDir             String                         @map("work_dir")
  autoCreateWorkDir   Boolean                        @default(false) @map("auto_create_work_dir")
  autoInitGit         Boolean                        @default(false) @map("auto_init_git")
  /// Optional per-machine env overrides merged on top of Workspace.env at claim time.
  env                 Json?                          @map("env")

  // Per-machine clone lifecycle (Workspace.source = GITHUB; all NULL for MACHINE workspaces).
  cloneState          String?                        @map("clone_state")     // PENDING | CLONING | READY | FAILED
  cloneError          String?                        @map("clone_error")
  cloneStartedAt      DateTime?                      @map("clone_started_at") @db.Timestamptz(3)
  cloneFinishedAt     DateTime?                      @map("clone_finished_at") @db.Timestamptz(3)
  cloneCredential     String?                        @map("clone_credential") // machine | github-app

  // Per-machine heartbeat directory probe.
  workDirExists       Boolean?                       @map("work_dir_exists")
  workDirIsGit        Boolean?                       @map("work_dir_is_git")
  workDirProbedAt     DateTime?                      @map("work_dir_probed_at")
  workDirFreeBytes    BigInt?                        @map("work_dir_free_bytes")
  workDirTotalBytes   BigInt?                        @map("work_dir_total_bytes")

  createdAt           DateTime                       @default(now()) @map("created_at")
  deletedAt           DateTime?                      @map("deleted_at")

  sessions            Session[]
  subagentRuns        SubagentRun[]

  @@index([workspaceId, position])
  @@index([runnerId])
  @@index([ownerId])
  @@map("workspace_machine")
}
```

**Additional schema changes:**
1. **`Workspace.source`:** `WorkspaceSource NOT NULL DEFAULT 'MACHINE'` (backfilled during migration: `'GITHUB'` where `github_repo_id IS NOT NULL`, else `'MACHINE'`).
2. **`Session.workspaceMachineId` (B2, N3):**
   - `workspaceMachineId String? @map("workspace_machine_id") @db.Uuid`
   - `workspaceMachine WorkspaceMachine? @relation(fields: [workspaceMachineId], references: [id], onDelete: SetNull)`
   - Set at session creation for every workspace-backed session, and backfilled in the T1 migration for **every non-ended session**.
   - `QueueService.buildSession`, `workspaceCloneHoldSql`, `sessionDiskHoldSql`, `queued-reason-sql.ts`, `open-list-version.ts`, and integration/landing jobs all read through `Session.workspaceMachineId`.
   - For any live session with `workspaceMachineId IS NULL` (e.g., created by an N-1 replica during rolling deploy), fall back to the active `WorkspaceMachine` row matching `(workspaceId, assignedRunnerId)` — **never** to `Workspace` mirror columns (which shift on reorder) — and stamp `workspaceMachineId` lazily at claim.
   - Eliminates ambiguity when a runner is detached and later re-attached with a different `workDir`, and fixes today's bug where `sessionDiskHoldSql` can compare one workspace's free bytes against a different assigned runner's floor.
3. **`SubagentRun` sync columns (B6):**
   - `targetWorkspaceMachineId String? @map("target_workspace_machine_id") @db.Uuid`
   - `syncRef String? @map("sync_ref")` — e.g. `refs/orbit/sync/<sessionPublicId>/<runPublicId>`
   - `syncBaseSha String? @map("sync_base_sha")` — commit SHA pushed by parent before handoff
   - `syncResultSha String? @map("sync_result_sha")` — commit SHA pushed back by target (NULL for read-only or unchanged)
   - `syncWriteLock Boolean @default(false) @map("sync_write_lock")`
   - Partial unique index `subagent_run_sync_write_lock_key` on `(session_id) WHERE sync_write_lock = true AND status = 'RUNNING'` (matches `SubagentRun.status`, which defaults to `RUNNING` and has no `QUEUED` state).

**Migration SQL constraints & indexes:**
- `workspace_source_github_chk`: `(source = 'GITHUB' AND github_repo_id IS NOT NULL) OR (source = 'MACHINE' AND github_repo_id IS NULL)`.
- `workspace_machine_clone_state_chk`: `clone_state IS NULL OR clone_state IN ('PENDING', 'CLONING', 'READY', 'FAILED')`.
- `workspace_machine_clone_cred_chk`: `clone_credential IS NULL OR clone_credential IN ('machine', 'github-app')`.
- Partial unique index `workspace_machine_active_pair_key` on `(workspace_id, runner_id) WHERE deleted_at IS NULL`.
- Composite tenant-safe FKs `(workspace_id, owner_id) REFERENCES workspace(id, owner_id)` and `(runner_id, owner_id) REFERENCES runner(id, owner_id)` (matching `WikiSpaceWorkspace` in `schema.prisma:1705`).

### 3.2 Runner Deletion & Two-Release FK Migration (B1)

Today `removeRunner` (`runners/runners.service.ts:1630-1636`) and `deregister` (`runner-api/runner-api.controller.ts:2141`) run `prisma.runner.delete`, which hard-deletes workspaces via `Workspace.runner` `ON DELETE CASCADE` (sessions survive with `workspaceId` and `assignedRunnerId` nulled). Two `Restrict` FKs can already reject a runner delete: `ProjectCodebase.authorityRunner` (`schema.prisma:4602`) and `ProjectMember.agent` (`schema.prisma:5912`).

Because one FK has a single `ON DELETE` action and an old apiserver replica deleting a runner after an `ON DELETE SET NULL` migration would strand `MACHINE` workspaces with `runnerId = NULL`, the change rolls out across **two consecutive releases**:

1. **Release N (app-side explicit handling, FK still `CASCADE`):**
   - Update both `removeRunner` and `deregister` to run inside a single transaction (observing `lock-order.ts`):
     1. Lock affected workspaces of this runner.
     2. Delete all `source = MACHINE` workspaces attached to this runner explicitly via `prisma.workspace.deleteMany` — **including soft-deleted `MACHINE` workspaces**, so none are stranded with `runnerId = NULL` after Release N+1 (preserving existing `ProjectMember.agent` `Restrict` behavior; `ProjectCodebase.authorityRunner` `Restrict` still fires on `runner.delete` as today).
     3. Delete this runner's `WorkspaceMachine` rows on `source = GITHUB` workspaces, and immediately re-point each affected `GITHUB` workspace's legacy `runnerId` / `workDir` / `clone*` mirror to its next remaining active `WorkspaceMachine` (lowest `position`), or `NULL` if 0 machines remain.
     4. Execute `prisma.runner.delete`.
   - Update `runner-delete-approval.ts` copy to distinguish: *"Detached from N GitHub workspaces; removes M local-folder workspaces."*
2. **Release N+1 (once all Release N replicas are live and older replicas have drained):**
   - Migration changes `Workspace.runner` FK from `ON DELETE CASCADE` to `ON DELETE SET NULL`. `WorkspaceMachine.runner` keeps `ON DELETE CASCADE`.
   - From this point on, deleting a runner can never cascade-delete a `GITHUB` workspace, even if it was the last attached machine (leaving the `GITHUB` workspace intact with 0 machines and all its session history preserved).

### 3.3 Legacy Mirror & Rolling-Deploy Dual-Write (Gap 6)

Existing workspaces (where `runnerId IS NOT NULL`) are backfilled into `workspace_machine` (`position = 0`, copying `workDir`, `autoCreateWorkDir`, `autoInitGit`, `clone*`, `workDir*`) in an online migration — no merging of separate workspaces.

To stay safe while old and new apiserver replicas coexist during rollout:
- **Explicit dual-write policy & two separate feature flags (Gap 6, N2):**
  - Every write to a workspace's **`mirrorMachine`** (lowest-position active `WorkspaceMachine` row) — creation, clone reports, directory probes, reorder, detach — mirrors `runnerId`, `workDir`, `autoCreateWorkDir`, `autoInitGit`, `clone*`, and `workDir*` onto `Workspace` in the same transaction.
  - Both flags default **off** and are flipped as separate deploy steps (upgrades never turn a feature on):
    1. **`ORBIT_MULTI_MACHINE_READS`**: switches server read paths from `Workspace` to `WorkspaceMachine`. Flipped only after Release N is universal across all replicas (Gate G1).
    2. **`ORBIT_MULTI_MACHINE_ATTACH`**: enables attaching a second machine (`POST /workspaces/:id/machines` for >1) and reordering (`POST /workspaces/:id/machines/reorder`). Flipped only after P1 and P1.5 are deployed with `ORBIT_MULTI_MACHINE_READS` on (Gate G3), so a reorder can never strand work on code still reading `w.runner_id`.
- **Zero-machine state (`runnerId: null` after runner deletion):** Clients must check `workspace.source === 'GITHUB' && workspace.machines.length === 0` before entering the legacy "Shared / config-only" path, and render a clear *"No machines attached — Add a machine"* card instead of failing (specifically fixing Android `ComposerApi.kt:82-93`).

---

## 4. API & Authority Contract

All paths are under `/api`. Every ID (including arrays in `reorder` and `runnerIds`) is decoded via `PublicIdPipe` (avoiding the public-ID decode pitfall in wiki `34ZoW7gmu208fjlPPktqI`) and listed in `PUBLIC_ID_FIELDS`.

### 4.1 Workspace Creation (`POST /workspaces`, `POST /sessions` with `newWorkspace`)

```ts
// Mode 1: From GitHub
{
  source: 'GITHUB',
  name?: string, // defaults to repo name
  github: { repoId: string, ref?: string, folder?: string },
  // Optional: 1+ machines in priority order. If omitted, Orbit picks the owner's default
  // initial machine (Orbit Cloud if provisioned & comingBack, else first online runner).
  runnerIds?: string[],
  runnerId?: string, // legacy single-runner alias
}

// Mode 2: From a machine
{
  source: 'MACHINE',
  name: string,
  runnerId: string,
  workDir?: string,    // mutually exclusive with newFolder
  newFolder?: string,
}
```

- When `source` is omitted (shipped clients): inferred as `'GITHUB'` if `github` is present, else `'MACHINE'`.
- For `source: 'GITHUB'`:
  - Defaults `enableWorktree: true` unless explicitly passed as `false`.
  - Resolves each runner's clone root via `cloneRootFor` (`src/shared/src/dto.ts:1569`), extended with a managed-runner fallback (`MANAGED_RUNNER_HOME` + `/orbit-repos` / `/home/orbit`) so a still-provisioning managed runner can accept a GitHub clone immediately just like `newFolder` (`managed-runner-no-default-workspace.md` #6/#11).
  - Creates the `Workspace` row and one `WorkspaceMachine` row per runner in `runnerIds` (`position: 0, 1, ...`), each with `cloneState = 'PENDING'`, in one atomic transaction. Rejects any self-hosted runner lacking `clone-workdir/v1` or `reposRoot` with `409 CLONE_UNSUPPORTED`.

### 4.2 Managing Attached Machines

| Endpoint | Authority (R7) | Purpose & Rules |
|---|---|---|
| `GET /workspaces/:id/machines` | `workspaces:read` (owner & agent read) | Active machines ordered by `position ASC, createdAt ASC, id ASC`, with runner presence, capabilities, clone state, disk headroom, `schedulingMode`. |
| `POST /workspaces/:id/machines` | Owner direct (`workspaces:write`, `workspaceConfinable: false`); **agent-callable behind owner approval card** | Attach a machine to a `GITHUB` workspace.<br>Body: `{ runnerId, folder?, workDir?, schedulingMode?: 'AUTO' \| 'MANUAL', env? }`.<br>• Acquires workspace row lock (`FOR UPDATE`).<br>• `409 WORKSPACE_SINGLE_MACHINE` if `workspace.source !== 'GITHUB'`.<br>• `409 MACHINE_ALREADY_ATTACHED` if an active row exists for `(workspaceId, runnerId)`.<br>• `404` if `runnerId` is not owned by caller.<br>• **Clone mode (default):** `workDir = <cloneRoot>/<folder ?? repoName>`, `cloneState = 'PENDING'`, wakes runner + marks runner changed.<br>• **Existing checkout mode (`workDir` set — Gap 3):** in v1, `workDir` must lie inside the runner's home or `reposRoot` (matching `orbitWorkDirTarget` in `src/runner-go/create_workdir.go:46`). Sets `cloneState = 'PENDING'`, reusing `clone_workdir.go:238-243`'s matching-origin fast path (already marks matching repo `READY` without re-cloning, and rejects mismatched folders). Note: attaching a new `GITHUB` workspace to the folder of an old duplicate workspace overwrites `.git/orbit-github-workspace`, which is harmless for the same repository.<br>• Sets `position = max(position) + 1`. |
| `PATCH /workspaces/:id/machines/:machineId` | Owner direct (`workspaces:write`); `workDir`/`env` agent-callable **with approval card**; `schedulingMode` **human-only** | Update `schedulingMode`, `env`, or `workDir` (refused while `cloneState === 'CLONING'`). Runner doors refuse `schedulingMode` by name (`400 HUMAN_ONLY_WORKSPACE_FIELD`). |
| `POST /workspaces/:id/machines/reorder` | Owner direct (`workspaces:write`) or agent (**free**, no card — does not grow authority) | Body: `{ machineIds: string[] }` (all active machine IDs of this workspace). Updates `position = index` in one transaction and refreshes legacy mirror on `Workspace`. |
| `DELETE /workspaces/:id/machines/:machineId` | Owner direct (`workspaces:write`); **agent-callable behind owner approval card** | Soft-deletes attachment (`deletedAt = now()`).<br>• `409 WORKSPACE_SINGLE_MACHINE` on `MACHINE` workspaces.<br>• **R4:** `409 CANNOT_DETACH_LAST_MACHINE` (*"Cannot remove the last machine from a workspace. Delete the workspace instead."*) if this is the last active machine.<br>• Does not delete files on disk; live sessions pinned to this `workspaceMachineId` finish normally. |
| `POST /workspaces/:id/machines/:machineId/clone/retry` | `workspaces:write` | `FAILED` → `PENDING`, clears `cloneError`, wakes runner. Legacy `POST /workspaces/:id/clone/retry` forwards to the first `FAILED` machine (or primary). |
| `POST /workspaces/:id/resolve-machine` | `workspaces:read` | Dry-run preview of §5 machine selection for `{ engine?, provider?, model? }`, returning `{ machineId, runnerId, reason?, machines[] }` for composer UI. |

**Legacy `agent_update { runnerId, workDir }` on runner doors (Gap 2):**
- Continues to work (with approval card) on single-machine `MACHINE` workspaces.
- On a **1-machine `GITHUB` workspace**, maps `{ runnerId, workDir }` onto that single `WorkspaceMachine` row (with approval card, preserving compatibility before a second machine is attached).
- On a `GITHUB` workspace with **≥2** active machines, refuses with `409 USE_WORKSPACE_MACHINES_API` so an agent cannot accidentally overwrite the machine pool through a single-runner field.

### 4.3 Runner Protocol Changes

1. **Heartbeat `cloneRequests` (`RunnerHeartbeatResponse`):**
   - Queries `workspace_machine` where `{ runnerId, deletedAt: null, cloneState: { in: ['PENDING', 'CLONING'] }, workspace: { deletedAt: null, source: 'GITHUB' } }`.
   - Keeps wire shape `{ workspaceId, workDir, url, ref, state }` and adds optional `workspaceMachineId`. Older `clone-workdir/v1` runners work without change because `(workspaceId, runnerId)` is unique among active attachments.
2. **Heartbeat `cloneReports` & `agentDirs`:**
   - `applyCloneReports` updates the active `WorkspaceMachine` matching `(workspaceId, runnerId)` (and mirrors to `Workspace` if primary).
   - `agentDirs` lists every active `WorkspaceMachine.workDir` for that runner; directory probe reports update that `WorkspaceMachine` row (and mirror if primary).
3. **`POST /runner/git-credential`:**
   - Looks up `workspaceMachine.findFirst({ where: { workspaceId, runnerId: runner.id, ownerId: runner.ownerId, deletedAt: null, workspace: { deletedAt: null, source: 'GITHUB' } } })`.
   - All other checks (`host === 'github.com'`, 10-minute `ownerSees`, `githubRepoPath` match, single-repo 1h installation token) remain unchanged (`github-workspace.service.ts:104-115`). Detaching a machine immediately revokes that runner's credential access for that repo.

### 4.4 Service Tokens & PATs (Gap 4)

- **`assertWorkspaceOnRunner`** (`runner-api/service-token.authorizer.ts:248`): checks whether `runner.id` has an active `WorkspaceMachine` on `workspaceId`, instead of comparing `workspace.runnerId === runner.id`.
- **PAT confinement:** `machineId` and `machineIds` are registered in `PUBLIC_ID_FIELDS` and `@PatScope`. `POST /workspaces/:id/machines` uses `workspaceConfinable: false` so a workspace-confined PAT cannot widen its own workspace onto new hosts.

---

## 5. Session Creation & Ordered Machine Selection

### 5.1 Per-Machine Resolution Loop (B3, R2, R6)

Because empty-workspace seeds (`workspace-provider.ts:164-174`, `trial-default.ts`), task routing (`tasks/task-route-decision.ts:313-333, 716, 909, 1067`), and runner-local accounts (`automaticAccount` + `withAccountHealth`) all depend on the runner, machine selection runs as a **per-machine evaluation loop** in priority order rather than resolving the model before looking at runners:

1. **Explicit machine (`dto.assignedRunnerId` or `dto.machineId` passed with `dto.workspaceId`):**
   - Look up the active `WorkspaceMachine` matching `(workspaceId, runnerId)` (or `machineId`).
   - If none exists → refuse `409 RUNNER_NOT_ATTACHED` (*"That machine is not attached to this workspace."*). *(Legacy no-workspace sessions with `assignedRunnerId` alone keep their existing path.)*
   - Explicit picks on `MANUAL` machines are allowed **only** on owner-authenticated client doors; runner-authenticated doors can never place work on a `MANUAL` machine (`409 MACHINE_MANUAL_ONLY`). Resolve seed/provider/model/account and run normal preflight on that one machine; stamp `Session.workspaceMachineId` and `Session.assignedRunnerId`.
2. **Automatic selection (interactive sessions without explicit machine, task runs, coordinators, schedules, Feishu):**
   - Load all active `WorkspaceMachine` rows of the workspace ordered by `position ASC, createdAt ASC, id ASC`, with `Runner`, live presence (`RUNNER_PRESENCE`), managed-runner state, and account health.
   - If the request carries a **hard runner constraint** (e.g., `forkRunnerId` from `tasks/task-fork.ts:196-210` / `sessions.service.ts:1890`), filter candidates to that `runnerId` first (refusing `409 FORK_RUNNER_NOT_ATTACHED` if absent).
   - For each candidate machine `m` with `m.schedulingMode === 'AUTO'`:
     - Resolve `(engine, credential, model, effort)` **on `m.runner`**: request/task pin → smart model selection (if enabled) → anchor (`docs/workspace-default-model-design.md` §2.1, using `m.runner` for empty-workspace / managed-runner seed) → fallback.
     - Resolve runner-local account via `automaticAccount` + `withAccountHealth` on `m.runner`.
     - Classify `m` into **three gate classes (N1)** so single-machine queueing behavior is preserved byte-for-byte:

| Class | Conditions | Behavior |
|---|---|---|
| **Hard refusal** *(what `POST /sessions` refuses today)* | • `schedulingMode === 'MANUAL'` (excluded from auto passes)<br>• Managed runner `FAILED && !comingBack` (`MANAGED_RUNNER_FAILED`)<br>• Engine unsupported/missing (Cursor/DSH runner gates, `assertManagedFirstSessionRuntime` `MODEL_UNAVAILABLE`)<br>• Region blocked (`engine === CLAUDE && credentialIsAnthropicBound(credential)` and `claudeRegionCreateRefusal(m.runner) !== null`)<br>• Signed out on an **online** runner (`signedOutEngineRefusal(...) !== null`)<br>• Worktree required (e.g., wiki chat) and `m.workDirIsGit === false` | Never selected; if every `AUTO` machine hits a hard refusal, return `409`. |
| **Soft-deferrable** *(queues today; never 409 on its own)* | • `cloneState IN ('PENDING', 'CLONING')` (**Pass 2**)<br>• Offline self-hosted runner (**Pass 3**)<br>• `cloneState === 'FAILED'` (queues as `WORKSPACE_CLONE_FAILED`, **Pass 3**)<br>• Known `workDirFreeBytes` below `m.runner.minFreeDiskMb` (held by `sessionDiskHoldSql`, **Pass 3**)<br>• Built-in subscription accounts currently paused/exhausted (**Pass 3**)<br>• Online runner's reported `modelCatalog` excludes a requested/pinned `model` (**Pass 3**) | Skip if a later `AUTO` machine passes; otherwise queue on the first such machine in priority order. |
| **Ready now** | Online runner **or** wakeable managed runner (`asleep`/`waking`/`provisioning` per R2), `cloneState IN (NULL, 'READY')`, zero hard refusals, zero soft-deferrable conditions | Selected immediately (**Pass 1**). |

### 5.2 Three-Pass Priority Selection (B4, N1, R2, R6, R8)

Walk `AUTO` candidates in `position ASC, createdAt ASC, id ASC` order:

- **Pass 1 — Ready now:** First `AUTO` machine in the **Ready now** class. If it is an asleep managed runner (R2), Orbit wakes it (`wakeManagedRunner`) and queues the claim until awake.
- **Pass 2 — Currently cloning:** If Pass 1 finds none, pick the first `AUTO` machine with no hard refusal and whose only soft-deferrable condition is `cloneState IN ('PENDING', 'CLONING')`. Session is created on that `workspaceMachineId` and held in queue with `WORKSPACE_CLONING`.
- **Pass 3 — Soft-deferrable queue (R8, N1):** If Pass 1 and Pass 2 find none, pick the first `AUTO` machine with no hard refusal (offline, clone `FAILED`, disk below floor, paused/exhausted accounts, or catalog mismatch) and queue the session there. This preserves today's exact queueing behavior for 1-machine workspaces, scheduled runs, overnight task dispatch, and Feishu.
- **Hard refusal (`409`):** Returned only when **every** `AUTO` machine hits a hard refusal (or 0 `AUTO` machines exist — `409 WORKSPACE_NO_MACHINE`).
  - For a **1-machine workspace**, return the exact existing single-machine refusal (`EngineSignedOutConflict`, `ClaudeRegionConflict`, `MODEL_UNAVAILABLE`, etc.).
  - For a **multi-machine workspace**, return `409 NO_MATCHING_MACHINE` carrying the **first machine's legacy error `code` and recovery `action` at the top level** (so existing sign-in/retry buttons keep working), plus a full per-machine breakdown `machines: [{ machineId, runnerId, name, code, reason, action? }]`.

### 5.3 Task Auto-Run Sweep (B4)

Before a task creates a session, the auto-run sweep (`tasks/tasks.service.ts:13495-13589`) checks workspace clone readiness. Update this pre-session check to an **"any `AUTO` machine ready"** check (`EXISTS` active `AUTO` `WorkspaceMachine` with `cloneState IS NULL OR cloneState = 'READY'`), and once a session is created, `workspaceCloneHoldSql` checks `Session.workspaceMachineId`.

### 5.4 Fresh Base on Secondary Machines (Gap 1 — Ships in P1, Task T12)

Today `src/runner-go/worktree.go` only runs `git fetch` at merge (`:2884`) and push (`:2830`), so a new session created on a second machine would branch from whatever stale `HEAD` that clone last saw.

- For claims whose workspace has `source = GITHUB` (signaled on `ClaimedSession`, runner capability `workspace-fresh-base/v1`), before creating a new session worktree in `setupCheckout`, the runner executes a bounded-timeout fetch (`30s`) via `networkGitArgs`:
  ```sh
  git fetch --no-tags origin <mergeTarget>
  ```
- **Safety rules:**
  - Base the new session branch on `FETCH_HEAD` **only when** the local merge target is an ancestor of `FETCH_HEAD` (fast-forwardable; never silently discard local ahead commits).
  - **Never** move the shared checkout's local branch pointer (`main` / `workDir` HEAD).
  - **Skip** fresh-base fetch for sessions whose source commit/ref is already pinned (project tasks, forks, landing candidate commits).
- If the fetch times out or fails (e.g., temporary GitHub outage), fall back to local `HEAD` and emit a visible one-line session note (*"Could not fetch latest `<branch>` from GitHub; branched from local checkout `<shortSha>`."*).

---

## 6. Tasks, Projects, Landing & Single-Runner Features (B5, Gap 5, R9)

Every server subsystem that currently reads `Workspace.runnerId` or `Workspace.workDir` follows one of two clear rules:

### 6.1 Session-Bound & Task-Bound Machinery (Runs on the Session's `workspaceMachineId`)

| Subsystem | Code anchor | Multi-machine contract |
|---|---|---|
| Frozen task run plans | `tasks/tasks.service.ts:868, 16951` | Store `workspaceMachineId` alongside `runnerId`; treat plan as stale only if the resolved machine/runner changes. |
| Per-runner task budgets & concurrency | `tasks/tasks.service.ts:12074, 12811, 12936` | Accounted against the selected `WorkspaceMachine.runnerId` (resolved via §5.1). |
| "Runnable" workspace predicates | `tasks/tasks.service.ts` (~10 queries reading `a.runner_id IS NOT NULL`) | Replace with `EXISTS (SELECT 1 FROM workspace_machine wm WHERE wm.workspace_id = a.id AND wm.deleted_at IS NULL AND wm.scheduling_mode = 'AUTO')` (or `deleted_at IS NULL` for explicit display). |
| Forked task / session placement | `tasks/task-fork.ts:196-210`, `sessions/sessions.service.ts:1890` | Treat `forkRunnerId` as a hard constraint on machine selection (§5.1): select the workspace's active `WorkspaceMachine` on `forkRunnerId`, else refuse. |
| Integration & landing jobs | `runner-api/integration-job-relay.ts:910-916, 1076`, `landing-observation.ts:463-506`, `project-integration-line.ts:1229`, `dispatch-pause.service.ts:128`, `managed-runners/managed-runner-work.ts:83-117` | Claimed by and executed in the **source session's `workspaceMachineId`** (`wm.runner_id`, `wm.work_dir`), fixing the mismatch between `job.runnerId` (`session.assignedRunnerId`) and `workspace.runnerId`. |

### 6.2 `mirrorMachine` vs. `primaryAutoMachine` Rule in v1 (R9, N4)

Split primary selection into two distinct shared helpers so automatic features never run on a `MANUAL` machine:

- **`mirrorMachine(workspaceId)`**: lowest-position active `WorkspaceMachine` (regardless of `schedulingMode`) — used **only** for keeping `Workspace` legacy mirror columns synchronized (§3.3).
- **`primaryAutoMachine(workspaceId)`**: lowest-position active **`AUTO`** `WorkspaceMachine` — used by every R9 single-runner subsystem below. When `primaryAutoMachine` is offline, these features **wait** rather than falling back to a `MANUAL` host:
  - **Wiki repo ops** (`wiki-worker/wiki-repo-ops.ts:282-312, 655-711, 1610-1661`, `wiki/wiki-articles.ts:869`, `wiki/wiki-plan-waiting.ts`)
  - **Conditions** (`conditions/conditions.service.ts:257-336, 539`) — avoids duplicate probes across every attached machine
  - **Schedule start checks** (`schedules/schedule-start-check.ts:81-136`, `schedules/schedules.service.ts:501`)
  - **Main checkout** (`workspaces/main-checkout.service.ts:591-609`, `read` / `act` / `cancel`) — defaults to `primaryAutoMachine`; all three doors accept optional `machineId`
  - **Transcript import by `workDir` prefix** (`sessions/sessions.service.ts:2600-2700`) — matches against any active `WorkspaceMachine.workDir` on the reporting runner
  - **Help-ask redaction (across every attached `workDir`), session move (`SessionMoveTarget`), `free-model-trial.controller.ts:38`, `runners/attention-fix.ts:153`, `owner-requests/git-identity.ts:125`, `open-list-version.ts:270`** (`open-list-version` disk/clone triggers read `Session.workspaceMachineId` for existing sessions)

---

## 7. In-Session Cross-Machine Scheduling & Auto-Commit/Push Sync

### 7.1 `delegate` Tool Contract & Target Selection (Gap 9, R1)

Extend `delegate` (`docs/subagent-design.md` §2, §10) with `machine?: string`:

```ts
delegate({
  description: string,
  prompt: string,
  type?: string,             // "explore" | "general" | definition name
  size?: "S" | "M" | "L" | "XL",
  sizeReason?: string,
  model?: string,
  background?: boolean,
  resume?: string,
  needs?: string[],          // e.g. ["os:darwin"], ["gpu"], ["docker"]
  machine?: string,          // NEW: runner displayName/name or machineId attached to THIS workspace
  workspace?: string,        // Existing: explicit different workspace (cross-repo)
})
```

**Resolution rules:**
1. **`MACHINE` workspace (`source = MACHINE`):**
   - `delegate(machine=...)` is refused with `409 WORKSPACE_SINGLE_MACHINE` (*"Local-folder workspaces run on one machine. Create a workspace from GitHub to schedule across machines."*).
   - **R1:** `delegate(needs=[...])` keeps today's legacy cross-workspace `repoUrl` fallback (`subagent-remote.ts`) unchanged in v1.
   - `delegate(workspace="<other>")` works as today (cross-repo, target HEAD only, no uncommitted sync).
2. **`GITHUB` workspace (`source = GITHUB`):**
   - **`machine` named** (mutually exclusive with `workspace` and `needs`; `400` if combined):
     - Match active `WorkspaceMachine` on **this** workspace by `runner.displayName`, `runner.name`, `machine.id`, or `runner.id`.
     - If matched runner is the parent session's runner → run locally (same cwd, no push).
     - If `schedulingMode === 'MANUAL'` → refuse `409 MACHINE_MANUAL_ONLY` (*"<machine> is set to manual-only and cannot be scheduled by an agent."*).
     - Must be online and `cloneState === 'READY'`.
   - **`needs` given (without `workspace`):**
     - If the parent session's own runner reports all `needs` → run locally (zero network sync).
     - Otherwise, walk **this workspace's** active `WorkspaceMachine` rows in **`position` order** (deliberate change from today's quota-headroom sort in `subagent-remote.ts:272-280`, consistent with ruling 4/R6): filter to `schedulingMode === 'AUTO'`, online, `cloneState === 'READY'`, reports all `needs`, and passes `routeSubagent` on that runner. Pick the **first** match.
     - If none match:
       - **N5 (owner confirmed 2026-12-11):** When this `GITHUB` workspace has **exactly 1** active machine, fall back to today's legacy `repoUrl` cross-workspace lookup so existing GitHub-cloned duplicate setups keep working on deploy.
       - When this `GITHUB` workspace has **≥2** active machines, refuse with `409 NO_MATCHING_MACHINE` naming what each attached machine lacked (do **not** scan other workspaces).
   - **Server plumbing fix (Gap 9):** Update `chooseSubagentWorkspace` (`subagent-remote.ts:205, 289`) and `remoteSubagentExec` to target `(workspaceId, workspaceMachineId, runnerId)` instead of assuming `targetWorkspace.id === parentWorkspace.id` means `local`.

### 7.2 Auto-Commit & Push Protocol via `refs/orbit/sync/*` (B6, R3, R10)

Requires runner capability **`workspace-machine-sync/v1`** on both parent and target runners.

#### Pre-Condition
- Parent session belongs to a `GITHUB` workspace and has an isolated session branch (`session.branch != null`).
- If the owner manually turned `enableWorktree` off on a `GITHUB` workspace, refuse with `409 CROSS_MACHINE_REQUIRES_WORKTREE`.

#### Step 1: Parent Pre-Handoff Sync (Parent Runner)
Executed by the parent runner before opening/dispatching the remote `SubagentRun`:

1. Inspect `git status --porcelain=v1 -uall` in the parent session's worktree.
2. **Untracked & modified safety scan (B6, R10):**
   - Respect `.gitignore` (ignored build outputs are never staged).
   - Skip nested git repositories (untracked dirs containing `.git`) and record a warning note.
   - Check every non-ignored untracked file against:
     1. **Secret scan (R10):** run Orbit's existing secret detector (reusing the upload-door secret scanner) across untracked file paths/names (e.g. `.env*`, private keys) and contents. If any untracked file trips the scanner, **refuse the handoff immediately** and name the offending path(s) so the agent or owner can add them to `.gitignore` or remove them.
     2. **Size guard:** refuse any staged or non-ignored untracked file exceeding **`50 MiB`** (below GitHub's 100 MiB push limit), naming the path(s).
3. **Auto-commit if dirty (B6):**
   - Stage vetted tracked changes and vetted untracked files (never blind `git add -A` on unvetted paths).
   - Commit with hooks and GPG signing disabled, using repo git identity if set else fixed Orbit identity (`Orbit <orbit@local>`):
     ```sh
     git -c commit.gpgsign=false [-c user.name=Orbit -c user.email=orbit@local] \
       commit --no-verify -m "chore(orbit): checkpoint before <targetMachine> run (<description>)"
     ```
4. **Always push to temporary sync ref (B6, R3):**
   - Even when the working tree was already clean (ensuring the target's `--force-with-lease` always has a real remote ref to compare against!), push via `networkGitArgs` (machine credential first, then Orbit's single-repo GitHub App token via `POST /runner/git-credential`):
     ```sh
     git push --porcelain origin HEAD:refs/orbit/sync/<sessionPublicId>/<runPublicId>
     ```
   - Why `refs/orbit/sync/<session>/<run>` (R3): GitHub push-branch Actions triggers and branch-protection/creation rulesets fire on `refs/heads/*` and `refs/tags/*`, not custom namespaces, and we never pollute commits with `[skip ci]` (which would otherwise skip required PR checks on landing). *(P2 live two-runner verification confirms GitHub App installation tokens with `contents: write` can create/update/delete `refs/orbit/sync/*`; if GitHub ever rejects custom namespaces, fall back to a dedicated `orbit-sync/` branch deleted on completion.)*
   - Record `syncRef` and `syncBaseSha = <HEAD SHA>` on `SubagentRun`. If push fails, fail the `delegate` call immediately without launching the target runner.

#### Step 2: Target Fetch & Execution (Target Runner)
When the target runner claims the remote `SubagentRun`:

1. In `WorkspaceMachine.workDir`, fetch the exact sync ref via `networkGitArgs` + `POST /runner/git-credential`:
   ```sh
   git fetch --no-tags origin <syncRef>:refs/orbit/remote/<runPublicId>
   ```
   Verify `syncBaseSha` exists (`git cat-file -e <syncBaseSha>^{commit}`).
2. Create an isolated worktree at `~/.orbit/remote-subagents/<runPublicId>/tree` checked out detached at `syncBaseSha` (honoring `.orbit/checkout-exclude` and copy-on-write cloning per `src/runner-go/subagent_remote.go:1181`).
3. Spawn the subagent engine:
   - **Read-only (`explore`, `readonly: true`):** read-only tool/sandbox restrictions unchanged from `subagent-design.md` §10.2.
   - **Write-capable (`general`, non-readonly):** system preamble informs the subagent it is on `<targetMachine>` at `<syncBaseSha>`, that Orbit will commit and sync its changes back automatically on finish, and not to switch branches or run `git push`.

#### Step 3: Completion, Sync-Back & Ref Cleanup
- **Read-only runs:**
  - Target pushes nothing, returns text + `file_upload` artifacts (plus `Discarded changes:` if Bash dirtied files), and removes its worktree.
  - The **parent runner** (which created `refs/orbit/sync/<session>/<run>`) deletes the remote sync ref (`git push origin :refs/orbit/sync/<session>/<run>`) once the run ends; the 24h sweep covers crashes.
- **Write-capable runs:**
  1. Check `git status --porcelain=v1` and `git rev-parse HEAD` in the target worktree.
  2. If dirty or new commits were made:
     - Run the same secret scan (R10), 50 MiB cap, and nested-`.git` check. If some untracked paths fail the secret scan or size cap, **commit the vetted paths** and append a withheld-paths line to the returned result (matching `Discarded changes:`) so vetted work is not lost.
     - If vetted dirty files exist, auto-commit with `--no-verify`, `-c commit.gpgsign=false`, and Orbit identity fallback.
     - Push `HEAD:<syncRef>` via `networkGitArgs` with `--force-with-lease=<syncRef>:<syncBaseSha>` (never blind `--force`).
     - Report `syncResultSha = <new HEAD SHA>` on run completion.
  3. **Parent pull-back:** Before returning the `delegate` result (or starting the background wakeup turn), when `syncResultSha != null`:
     - Parent runner runs `git fetch --no-tags origin <syncRef>` via `networkGitArgs`.
     - If parent worktree is clean and `HEAD == syncBaseSha`, runs `git merge --ff-only <syncResultSha>` so remote edits land seamlessly on `session.branch`.
     - If parent worktree is dirty or `HEAD != syncBaseSha` (e.g., parent kept editing during a `background: true` run), leaves parent worktree untouched and appends a clear note to the tool result: *"Remote changes from `<targetMachine>` were fetched at `<shortSha>`, but could not fast-forward because your working tree moved. Run `git merge <shortSha>` or `git cherry-pick <shortSha>`."*
     - Delete the remote sync ref (`git push origin :<syncRef>`) once the parent has fetched `syncResultSha` (and run a periodic server/runner cleanup sweep to reap orphaned `refs/orbit/sync/*` refs older than 24h from crashed runs).

#### Step 4: Remote `resume` (B6)
When `delegate(resume=runId)` targets a finished synced cross-machine run:
1. Verify `targetWorkspaceMachineId` is still attached, `AUTO`, online, and `READY` (refuse `409 MACHINE_DETACHED` if detached).
2. Perform a fresh Step 1 parent sync to a new `refs/orbit/sync/<session>/<newRunId>` with a fresh `syncBaseSha`.
3. Target fetches the new `syncRef` and rebuilds the worktree at the same path (`subagent-design.md` §10.2) checked out at the new `syncBaseSha`, preserving the engine's conversation state directory.

### 7.3 Concurrency & Lock Semantics (B6)

- **Parallel read-only runs:** Unlimited concurrency (within runner `maxConcurrent`); each run gets its own `refs/orbit/sync/<session>/<runId>` (or shares the pushed SHA cleanly).
- **Write-capable remote runs:** At most one active write-capable remote `SubagentRun` per session at a time, enforced by the DB partial unique index `subagent_run_sync_write_lock_key` on `(session_id) WHERE sync_write_lock = true AND status = 'RUNNING'`. A second concurrent write-capable remote call returns `409 CROSS_MACHINE_WRITE_IN_FLIGHT`.
- **Honest scope of the lock:** A local write-capable SubAgent or the parent's own edits during a `background: true` remote run can still advance the parent worktree while a remote writer is running; the lock prevents two remote writers from racing, while Step 3's fast-forward check + merge/cherry-pick handoff safely handles parent divergence without losing work.

---

## 8. Security, Censuses & Test Gates

1. **Authority split (R7):**
   - `POST /workspaces/:id/machines`, `DELETE /workspaces/:id/machines/:machineId`, and `PATCH` (`workDir`, `env`) are owner-direct on `/workspaces/*` and **card-gated** on runner doors (`WORKSPACE_WRITE_CARD_FIELDS`).
   - `POST /workspaces/:id/machines/reorder` is free (no authority growth).
   - `schedulingMode` (`AUTO` ↔ `MANUAL`) is **human-only** (`HUMAN_ONLY_WORKSPACE_FIELDS`).
2. **GitHub App token scope:** Single-repo, `contents: write`, 1-hour TTL, memory-only cache, revoked immediately on machine detach (`POST /runner/git-credential` requires an active `WorkspaceMachine` row). Never enters `.git/config`, remote URLs, or agent env.
3. **Required census & invariant updates (Gap 8):**
   - `tenant-isolation-cases.ts` + `tenant-isolation-fixtures.ts`: cross-account checks on every `/workspaces/:id/machines*` endpoint and cross-tenant `runnerId` rejection (`404`).
   - `db-write-inventory.ts`: register all `workspaceMachine` writes, `Session.workspaceMachineId`, and `SubagentRun` sync fields.
   - `lock-order.ts`: assign `workspace_machine` lock rank (strictly after `workspace`, before `session`) for runner deletion and reorder transactions.
   - `account-purge.ts`: ensure `workspace_machine` purges cleanly in FK order.
   - `route-census.ts` + `runner-link-required.spec.ts` + `src/runner-go/link_mode_test.go`: keep daemon/HTTPS route parity green.
   - `link-heartbeat.ts`: mark runner changed on machine attach, detach, and clone retry.
   - `workspace-visibility-census.spec.ts`: preserve `VISIBLE_WORKSPACE` everywhere.
   - `PUBLIC_ID_FIELDS` & `@PatScope`: register `machineId`, `machineIds`, `runnerIds`.

---

## 9. Client UX (Web, iOS, macOS, Android)

All shipped copy is English (`src/web/src/copyLanguage.test.ts`). Before implementing P3 web UI, produce and sign off a design board under `docs/mocks/workspace-machines/`.

### 9.1 Create Workspace & Onboarding

Replace the machine-first `MachineSetupCard` (`MachineSetupCard.tsx:242-411`) with a **source-first Create Workspace** card/modal:

- **Two peer modes:**
  1. **From GitHub**
     - Connect GitHub (if not connected) → Repository picker (search, recent push order, Private badge, optional Branch) → Workspace name.
     - Machine selection: silently pre-selected when the owner has only 1 machine (e.g., Orbit Cloud provisioning banner on first run); compact multi-select when 2+ machines exist (*"Run on: Orbit Cloud · Add more anytime"*).
     - Helper copy: *"Clone from GitHub. You can attach more machines to this workspace later."*
  2. **From a machine**
     - Machine picker (Orbit Cloud, enrolled machines, or *Connect a machine*) → Existing folder (dir-probe) or New folder → Workspace name.
     - Helper copy: *"Uses a folder on this machine. Stays on this machine."*

### 9.2 Sidebar & Machines Infrastructure (Gap 7)

- All four clients' sidebars are **already flat** (Workspace-first). On multi-machine `GITHUB` workspaces, add a quiet secondary badge (e.g., `2 machines`, or warning dot when all `AUTO` machines are offline/failed).
- **Settings → Machines** stays the infrastructure home (enrollment, versions, disk, engines, quotas). Starting "Add workspace" from a machine opens Create Workspace pre-filled with that machine.

### 9.3 Workspace Settings → Machines Panel

- **`GITHUB` workspaces:**
  - Drag-to-reorder priority list (`POST /workspaces/:id/machines/reorder`), with a *1st priority* label on row 0.
  - Each row: machine name, OS/capability chips (`Linux`, `macOS`, `GPU`), online/asleep/provisioning indicator, `workDir`, clone status (`Ready` / `Cloning 42%` / `Failed · Retry`), `Auto` / `Manual only` toggle, and *Remove* (disabled with tooltip on the last remaining machine per R4).
  - **+ Add machine:** pick unattached runner → default *Clone automatically* or toggle *Use existing folder (under home or repos root)* → *Add*.
  - Zero-machine state (possible only after runner deletion): *"No machines attached. Add a machine to start new sessions in this workspace."*
- **`MACHINE` workspaces:** Read-only card showing its single machine and folder (*"Local-folder workspaces run on one machine."*).

### 9.4 Composer & SubAgent Transcript (Gap 7 — Critical Fix)

- **Composer engine/model/account lookup (`WorkspaceConsole.tsx:58-64`, Swift, Kotlin):** Drive the runner lookup from `workspace.recommendedMachineId` (falling back to the primary machine) instead of `workspace.runnerId`.
- **Web session submit (`WorkspaceView.tsx:7843`):** Today web unconditionally sends `assignedRunnerId: runner.id`, which would bypass server-side ordered selection. Change to **omit `assignedRunnerId`** when the machine pill is set to *Auto (priority order)*, and send `assignedRunnerId` (or `machineId`) **only** when the user explicitly overrides to a specific machine.
- **Composer machine pill (when `machines.length > 1`):** Shows `Auto · <recommendedMachine>` with dropdown to switch to any attached machine (including `MANUAL` machines) and see live per-machine availability reasons.
- **0-machine graceful handling:** When `source === 'GITHUB' && machines.length === 0`, disable composer submit with an inline *Add a machine* button (prevents Android `ComposerApi.kt:82-93` error path).
- **SubAgent block:** Displays target machine + synced SHA (`Mac mini · synced 8f3a1c2`, and `returned 9d0e4b1` when write-capable changes synced back).

---

## 10. Phased Implementation Plan

The full 32-task plan (`T0`–`T31`) with exact file lists, dependencies, parallel tracks, and release gates (`G1`–`G6`) lives in [`docs/workspace-machines-plan.md`](workspace-machines-plan.md). High-level phase summary:

| Phase | Scope | Release Gate / Key Verification |
|---|---|---|
| **P0 (`T0`–`T6`) — Schema, Dual-Write & Machine CRUD** | Migration (`WorkspaceSource`, `WorkspaceMachine`, `Session.workspaceMachineId`, non-ended session backfill); dual-write mirror + `mirrorMachine`/`primaryAutoMachine`; machine CRUD + reorder (behind `ORBIT_MULTI_MACHINE_ATTACH`) + R4/R7 authority; Release N app-side runner deletion (incl. soft-deleted `MACHINE` rows); service tokens/PATs; `claude-account-swap.ts` guard; censuses. | **Gate G1** (Release N universal across all replicas). `pg.spec` + all censuses green. |
| **P0b (`T7`) — FK Cutover (Release N+1)** | Migration changing `Workspace.runner` FK to `ON DELETE SET NULL`; flip `ORBIT_MULTI_MACHINE_READS`. | **Gate G2**. `pg.spec`: deleting last runner leaves `GITHUB` workspace intact with 0 machines. |
| **P1 (`T8`–`T12`) — Clone, Credentials, 3-Pass Selection & Fresh Base** | `GithubWorkspaceService` on `WorkspaceMachine`; `cloneRootFor` managed fallback; pure `selectWorkspaceMachine` per-machine loop + N1 3-class/3-pass selection; `Session.workspaceMachineId` gates; `resolve-machine`; runner `workspace-fresh-base/v1` (`T12`). | `pg.spec`: first matching machine wins; 1-machine refusals byte-identical; Pass 2/3 queueing; `git-credential` revoked on detach; Go fresh-base tests. |
| **P1.5 (`T13`–`T18`) — Tasks, Projects, Integration & R9 Sites** | Task budgets/frozen plans/sweep, fork hard constraint, integration/landing jobs on `Session.workspaceMachineId`; R9 features on `primaryAutoMachine`; `workspace-runner-read-census.spec.ts`. | **Gate G3** (flip `ORBIT_MULTI_MACHINE_ATTACH`). `pg.spec` + read-census green. |
| **P2 (`T19`–`T25`) — Cross-Machine `delegate` & `refs/orbit/sync/*`** | Server `delegate(machine)` + `RUNNING` write-lock + N5 fallback; runner staging vetter/secret scan + `workspace-machine-sync/v1` (parent & target) + 24h orphan sweep + runner release (`T24` → **Gate G4**) + live Linux + Mac mini GitHub App test (`T25` → **Gate G6**). | Go tests + apiserver `pg.spec` + live two-runner GitHub App test confirming `refs/orbit/sync/*` with installation token. |
| **P3 (`T26`–`T29`) — Web Client** | Mock board (`docs/mocks/workspace-machines/` → **Gate G5**); source-first Create Workspace & onboarding; Machines panel & 0-machine state; composer `recommendedMachineId` + omit `assignedRunnerId` for Auto; SubAgent sync line. | Vitest + `copyLanguage.test.ts` + after-shots against board. |
| **P4 (`T30`–`T31`) — Native Clients (iOS, macOS, Android)** | Parity with P3 in `OrbitKit`/`OrbitApp`/`src/ios` and Android (incl. `ComposerApi.kt` 0-machine fix). | `swift test` / `xcodebuild` on `orbit-ws05` + Android Gradle unit/build. |
