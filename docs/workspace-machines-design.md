# Multi-Machine Workspaces & Source-First Creation: Design Document

> **Status:** Draft v1 (2026-12-11), ready for Fable review.
> **Baseline:** Orbit `main` (`docs/github-workspace-design.md`, `docs/first-workspace-contract.md`, `docs/managed-runner-no-default-workspace.md`, `docs/subagent-design.md` §10, `docs/workspace-default-model-design.md`).
> **Product thesis:** *What the user cares about is the Workspace; the Machine is merely a resource of the Workspace.*

---

## 0. One-Page Summary & Settled Decisions

Today Orbit binds every workspace 1:1 to a single `(runnerId, workDir)` pair. That leaks infrastructure into two places:

1. **Workspace creation is machine-first:** Onboarding and creation start inside a single machine's setup card (e.g. `Orbit Cloud` → `/home/orbit/<name>`), with **From GitHub** demoted below an `or` divider.
2. **One repository across multiple machines requires N separate workspaces:** Working on one codebase across a Linux server, Orbit Cloud, and a Mac mini duplicates sidebar items, prompts, permissions, wiki bindings, landing modes, and session folders — and forces cross-machine `delegate(needs=["os:darwin"])` to guess sibling workspaces by matching `repoUrl`.

This design separates **Workspace** (what the user works on) from **Machines** (ordered compute resources attached to that workspace), with two explicit workspace sources:

| Aspect | **From GitHub** (`source = GITHUB`) | **From a machine** (`source = MACHINE`) |
|---|---|---|
| Identity | A GitHub repository (`githubRepoId`) | A folder on one specific machine |
| Attached machines | **1 to N** (priority-ordered pool; 0 allowed if last machine is detached/uninstalled) | **Strictly 1** (locked to that machine) |
| Cross-machine scheduling | **Allowed** — sessions, tasks, and `delegate` schedule across attached machines | **Forbidden** — stays strictly on its single machine |
| Uncommitted code across machines | **Auto-commit and push** on the session branch (`orbit/...`) before handoff | N/A (cannot cross machines) |
| Default `enableWorktree` | `true` (isolated session branches on by default) | `false` (unchanged from `first-workspace-contract.md`) |

### Owner Rulings Already Settled (2026-12-11)

1. **Two creation modes:** Creation starts from source (**From GitHub** vs **From a machine**), not from a machine's directory form.
2. **Cross-machine boundary:** Only **GitHub-sourced** workspaces may attach multiple machines and cross machines, because GitHub-sourced workspaces can commit and push across machines by default via Orbit's GitHub App. Local-folder workspaces are restricted to one machine.
3. **Uncommitted code sync:** When crossing machines in a GitHub workspace, Orbit **automatically commits and pushes** to the session branch before handing work to the target machine.
4. **Session machine selection:** For the model/provider/engine expected by the workspace's settings, Orbit walks the workspace's attached machines in priority order and **selects the first matching machine** to create the session.
5. **Existing multi-machine workspace migration:** **Out of scope for now** (no merge/consolidation wizard for pre-existing separate workspaces; existing rows simply operate as 1-machine workspaces).

### Explicit Non-Goals (v1)

- Merging or migrating existing duplicate workspaces (e.g. `orbit-ws03` + `orbit-ws05`) into one workspace.
- Promoting a `MACHINE` workspace into a `GITHUB` workspace after creation (clean future follow-up, not v1).
- Non-GitHub Git remotes (GitLab, Bitbucket, SSH-only custom remotes) for multi-machine auto-clone/sync (`source` leaves room for future providers, same as `docs/github-workspace-design.md` §2).
- Mid-turn migration of a live engine process from one runner to another (an active session remains pinned to its `assignedRunnerId` for its lifetime; scheduling applies at session creation, task dispatch, and `delegate` handoff).

---

## 1. Current State & Codebase Anchors

| Current behavior | Code anchor | Impact on this design |
|---|---|---|
| `Workspace` carries a single `runnerId`, `workDir`, `cloneState`, `cloneError`, `cloneCredential`, `workDirExists/IsGit/FreeBytes` | `src/apiserver/prisma/schema.prisma:1558-1653` | Per-machine checkout columns move to `WorkspaceMachine` (with legacy mirror/fallback on `Workspace` during rollout). |
| `Workspace.runner` uses `onDelete: Cascade` | `schema.prisma:1561` | Unregistering one runner must **not** cascade-delete a multi-machine `GITHUB` workspace; only its `WorkspaceMachine` row is removed. |
| `SessionsService.create` sets `assignedRunnerId = dto.assignedRunnerId ?? workspace.runnerId` **before** engine/model preflight checks | `src/apiserver/src/sessions/sessions.service.ts:1697-2073` | Must resolve `(engine, credential, model, effort)` first, then pick the first eligible `WorkspaceMachine` when `assignedRunnerId` is not explicitly given. |
| Workspace default `(engine, provider, model)` is derived from the last human-opened session (`lastProviderByWorkspace`), not stored on `Workspace` | `src/apiserver/src/workspaces/workspace-provider.ts`, `docs/workspace-default-model-design.md` | Stays workspace-scoped! The derived seed + user's composer/task override defines "the model that matches the workspace's settings", which drives first-matching-machine selection. |
| `QueueService` reads `workspace.workDir`, `workspace.cloneState`, `workspace.autoCreateWorkDir`, `workspace.workDirFreeBytes` | `src/apiserver/src/queue/queue.service.ts:819, 1336` | Claim & dispatch gates read from the `WorkspaceMachine` row matching `(session.workspaceId, session.assignedRunnerId)`. |
| `GithubWorkspaceService` scopes `gitCredential`, `cloneRequestsFor`, `applyCloneReports`, and `retryClone` to `Workspace.runnerId` | `src/apiserver/src/github/github-workspace.service.ts:95-250` | Keyed by `WorkspaceMachine` (`(workspaceId, runnerId)`), keeping the exact single-repo 1-hour installation token security boundary. |
| Cross-workspace `delegate(needs=[...])` scans all enabled workspaces of `ownerId` with matching normalized `repoUrl` | `src/apiserver/src/runner-api/subagent-remote.ts:53-180`, `docs/subagent-design.md` §10 | For `GITHUB` workspaces, `delegate(needs)` and `delegate(machine)` resolve against **this workspace's** attached `WorkspaceMachine` rows, not other workspaces. |
| Remote SubAgents run on the target workspace's own `HEAD`, return text only, and discard local edits | `src/runner-go/subagent_remote.go:1167-1211` | Extended with runner-managed auto-commit/push from parent session branch, target fetch of `syncCommitSha`, and optional commit/push-back for write-capable runs. |
| Routing/SubAgent workspace fields are human-only (`HUMAN_ONLY_WORKSPACE_FIELDS`), refused by name on runner doors | `src/apiserver/src/runner-api/runner-agents.controller.ts:48, 205` (wiki `34veSl5pl9qW9dc2uWJRS`) | Adding, removing, reordering, or changing `schedulingMode` of workspace machines is strictly owner-only — never writable via runner/MCP agent tools. |
| Setup card (`MachineSetupCard`) shows machine folder first, then `or` → `From GitHub` | `src/web/src/components/MachineSetupCard.tsx:130-210` | Replaced by a source-first **Create workspace** flow (`From GitHub` \| `From a machine`), with Orbit Cloud quietly pre-selected when it is the owner's only machine. |

---

## 2. Product Model: Workspace vs. Machine

### 2.1 Ownership Split

Every field belongs to **one** layer — either the logical workspace or a specific machine attachment:

**Workspace (logical unit of work — shared across all attached machines):**
- Identity & source: `name`, `description`, `source` (`GITHUB` | `MACHINE`), `repoUrl`, `githubRepoId`, `githubInstallationId`, `cloneRef`
- Collaboration & organization: `sessions`, `sessionFolders`, `assignedTasks`, `wikiSpaceBindings`, `projectMemberships`, `coordinatorForProjects`, `feishuAppDefaults`, `feishuChatRoutes`, `position` (sidebar order)
- Behavior & policy: `systemPrompt`, `appendSystemPrompt`, `disallowedTools`, `permissionRules`, `enableWorktree`, `defaultMergeTarget`, `landingMode` (`PUSH_AS_ME` | `PULL_REQUEST`), `pushAsMeRefusal`, `effort`, `modelRouting*`, `subagentsEnabled`, `workflowsEnabled`, `canCreateTasks`, `canDelegate`, `maxConcurrentTasks`, `enabled`
- Default provider/model derivation: `lastProviderByWorkspace` (last human-opened session in this workspace, regardless of which attached machine ran it)

**WorkspaceMachine (one compute resource attached to a workspace):**
- Binding & priority: `workspaceId`, `runnerId`, `position` (0-based priority order; lower = preferred)
- Scheduling policy: `schedulingMode` (`AUTO` | `MANUAL`)
  - `AUTO` (default): eligible for automatic session placement, task dispatch, and `delegate(needs=[...])`.
  - `MANUAL`: excluded from automatic selection; used only when a human explicitly picks this machine (or when explicitly targeted under §6.2). Protects production hosts or personal laptops.
- Machine-local checkout & health: `workDir`, `autoCreateWorkDir`, `autoInitGit`, `cloneState`, `cloneError`, `cloneStartedAt`, `cloneFinishedAt`, `cloneCredential`, `workDirExists`, `workDirIsGit`, `workDirProbedAt`, `workDirFreeBytes`, `workDirTotalBytes`
- Machine-local overrides: `env` (optional per-machine env map merged over workspace-level `env`, if any)
- Engine accounts: **not pinned on `Workspace` for multi-machine runs.** Engine logins and account slots are runner-local (`Runner.planUsage`, runner account directories). Each attached machine resolves accounts on that runner (defaulting to Automatic, using `automaticAccount` + `withAccountHealth`). Existing per-workspace account pin columns (`codexAccount`, `claudeAccount`, etc.) continue to work as before when a runner actually reports that slot ID, and fall back to Automatic/Default on runners that do not report it (already the documented behavior in `schema.prisma:1575-1577`).

### 2.2 Strict Source Invariants

1. `source = GITHUB` **iff** `githubRepoId IS NOT NULL` (enforced by DB `CHECK` constraint).
2. `source = MACHINE` workspaces may have **at most 1** active (`deletedAt IS NULL`) `WorkspaceMachine` row. Any API attempt to attach a second machine returns `409 WORKSPACE_SINGLE_MACHINE`.
3. `systemPurpose = 'DRIVE_CHAT'` (`docs/drive-chat-runs-on-cloud.md`) is always `source = MACHINE`, hidden by `VISIBLE_WORKSPACE`, and never accepts machine management calls.
4. New `GITHUB` workspaces default to **`enableWorktree = true`** so every session automatically gets an isolated `orbit/...` branch that can be committed and pushed across machines without colliding on `main` or dirtying a shared checkout. New `MACHINE` workspaces keep **`enableWorktree = false`** (`first-workspace-contract.md` §3.2).

---

## 3. Data Model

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

  /// Priority order within the workspace (0, 1, 2...). First matching machine wins on session create and delegate(needs).
  position            Int                            @default(0)
  /// AUTO: eligible for automatic session/task/delegate selection. MANUAL: explicit selection only.
  schedulingMode      WorkspaceMachineSchedulingMode @default(AUTO) @map("scheduling_mode")

  workDir             String                         @map("work_dir")
  autoCreateWorkDir   Boolean                        @default(false) @map("auto_create_work_dir")
  autoInitGit         Boolean                        @default(false) @map("auto_init_git")
  /// Optional machine-specific environment overrides merged on top of Workspace.env at claim time.
  env                 Json?                          @map("env")

  // Per-machine clone lifecycle (for Workspace.source = GITHUB; all NULL for MACHINE workspaces).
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

  @@index([workspaceId, position])
  @@index([runnerId])
  @@index([ownerId])
  @@map("workspace_machine")
}
```

**Database constraints (in migration SQL, since Prisma cannot express partial indexes / cross-column checks):**
1. `workspace.source`: `WorkspaceSource NOT NULL DEFAULT 'MACHINE'` (backfilled during migration: `'GITHUB'` where `github_repo_id IS NOT NULL`, else `'MACHINE'`).
2. `workspace_source_github_chk`: `(source = 'GITHUB' AND github_repo_id IS NOT NULL) OR (source = 'MACHINE' AND github_repo_id IS NULL)`.
3. `workspace_machine_clone_state_chk`: `clone_state IS NULL OR clone_state IN ('PENDING', 'CLONING', 'READY', 'FAILED')`.
4. `workspace_machine_clone_cred_chk`: `clone_credential IS NULL OR clone_credential IN ('machine', 'github-app')`.
5. Partial unique index `workspace_machine_active_pair_key` on `(workspace_id, runner_id) WHERE deleted_at IS NULL` — a runner can be attached to a workspace at most once at a time (soft-deleting and re-attaching is allowed).
6. Composite FK `(workspace_id, owner_id) REFERENCES workspace(id, owner_id)` and `(runner_id, owner_id)` (mirroring `WikiSpaceWorkspace`'s tenant-safe FK in `schema.prisma:1705`) — makes cross-tenant machine attachment impossible at the database layer.

### 3.2 Runner Deletion Semantics (`onDelete`)

- Today `Workspace.runner` has `onDelete: Cascade`: deleting a runner deletes all its workspaces.
- Under `WorkspaceMachine`:
  - `WorkspaceMachine.runner` has `onDelete: Cascade` (deleting a runner removes its attachments).
  - `Workspace.runner` changes to **`onDelete: SetNull`** for `GITHUB` workspaces (or `runnerId` is simply updated to the next remaining `WorkspaceMachine`'s `runnerId`, or `NULL` if 0 remain). Deleting one machine **never** destroys a GitHub workspace or its sessions/history!
  - For `MACHINE` workspaces (which have only 1 machine and cannot exist without it), deleting that runner continues to soft-delete / clean up the workspace as today (`runner-delete-approval.ts` updated to reflect the difference: *"Detached from N GitHub workspaces; removes M local-folder workspaces"*).

### 3.3 Legacy Column Compatibility (Zero-Downtime Rollout)

Existing workspaces (where `runnerId IS NOT NULL`) are backfilled into `workspace_machine` (`position = 0`, copying `workDir`, `autoCreateWorkDir`, `autoInitGit`, `clone*`, `workDir*`) in a batched/online migration — no merging of separate workspaces.

While older clients and rolling apiserver replicas still read `Workspace.runnerId`, `Workspace.workDir`, and `Workspace.cloneState`:
- For any workspace with ≥1 active `WorkspaceMachine`, the **first** machine (`position` lowest) mirrors `runnerId`, `workDir`, and `clone*` onto `Workspace` on write (or `GET /workspaces` projects the primary machine's values into those top-level fields alongside the new `machines: WorkspaceMachineDto[]` array).
- All new server reads (`SessionsService`, `QueueService`, `GithubWorkspaceService`, `subagent-remote.ts`, `MainCheckoutService`) read from `WorkspaceMachine`.

### 3.4 `SubagentRun` Additions for Cross-Machine GitHub Sync

Add nullable columns to `SubagentRun` (all NULL for local runs and non-synced legacy cross-workspace runs):
- `targetWorkspaceMachineId String? @map("target_workspace_machine_id") @db.Uuid`
- `syncBranch String? @map("sync_branch")` — the parent session's branch (e.g. `orbit/...`)
- `syncBaseSha String? @map("sync_base_sha")` — commit SHA pushed by parent before handoff
- `syncResultSha String? @map("sync_result_sha")` — commit SHA pushed back by target after write-capable completion (NULL for read-only or no changes)
- `syncWriteLock Boolean @default(false) @map("sync_write_lock")` — partial unique index on `(session_id) WHERE sync_write_lock = true AND status IN ('QUEUED', 'RUNNING')` to serialize concurrent write-capable cross-machine subagents on one session branch (§6.4).

---

## 4. API Contract

All paths are under `/api`. Every ID is a public ID decoded via `PublicIdPipe` (including array bodies such as `reorder`, avoiding the public-ID decode pitfall noted in wiki `34ZoW7gmu208fjlPPktqI`).

### 4.1 Workspace Creation

#### `POST /workspaces`
Supports two explicit shapes (plus legacy compatibility):

```ts
// Mode 1: From GitHub
{
  source: 'GITHUB',
  name?: string, // defaults to repo name (not numbered, matching POST /workspaces today)
  github: { repoId: string, ref?: string, folder?: string },
  // Optional: 1+ machines to attach immediately (in priority order).
  // If omitted, Orbit picks the owner's default initial machine (Orbit Cloud if provisioned, else first online runner).
  runnerIds?: string[],
  // Legacy single-runner alias still accepted:
  runnerId?: string,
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
  - Sets `enableWorktree: true` unless explicitly passed as `false`.
  - Creates the `Workspace` row and one `WorkspaceMachine` row per runner in `runnerIds` (`position: 0, 1, ...`), each with `workDir = <reposRoot>/<folder>` and `cloneState = 'PENDING'`.
  - Rejects any runner in `runnerIds` that lacks `clone-workdir/v1` or `reposRoot` with `409 CLONE_UNSUPPORTED` (unless it is a managed runner still provisioning, whose `reposRoot` is known as `/home/orbit/orbit-repos` per `managed-runner-no-default-workspace.md` #6/#11).
  - Transactions roll back atomically on any refusal.
- `POST /sessions` with `newWorkspace` accepts the same `github` (with optional `runnerIds` or `assignedRunnerId`) vs `workDir` / `newFolder` shapes for native clients.

### 4.2 Managing Attached Machines (Owner-Only)

All endpoints below require `JwtAuthGuard`, `workspaces:write` (or `workspaces:read` for `GET`), and **are NOT exposed on `/runner/*` agent-tool controllers** (human-only, matching `HUMAN_ONLY_WORKSPACE_FIELDS` / wiki `34veSl5pl9qW9dc2uWJRS`).

| Endpoint | Purpose | Key Rules & Refusals |
|---|---|---|
| `GET /workspaces/:id/machines` | List active machines attached to the workspace, ordered by `position ASC, createdAt ASC` | Includes runner presence (`online`, `managedState`), capabilities (`os:darwin`, etc.), clone state, disk headroom, `schedulingMode`. |
| `POST /workspaces/:id/machines` | Attach a machine to a `GITHUB` workspace | Body: `{ runnerId, folder?, workDir?, schedulingMode?: 'AUTO' \| 'MANUAL', env? }`.<br>• `409 WORKSPACE_SINGLE_MACHINE` if `workspace.source !== 'GITHUB'`.<br>• `409 MACHINE_ALREADY_ATTACHED` if an active `WorkspaceMachine` already exists for `(workspaceId, runnerId)`.<br>• `404` if runner is not owned by caller.<br>• **Clone mode (default, `folder` omitted or set):** `workDir = <reposRoot>/<folder ?? repoName>`, `cloneState = 'PENDING'`, triggers runner wake (`notifyRunnerWake`) and marks runner changed so next heartbeat delivers `cloneRequests`.<br>• **Existing checkout mode (`workDir` set):** skips clone only if `dir-probe` / runner confirms `workDir` is already a git repo with matching `origin` (`githubRepoId` / normalized `repoUrl`); otherwise `409 WORKDIR_REPO_MISMATCH` (or `cloneState = 'PENDING'` with runner-side `origin` match check from `github-workspace-design.md` §6 step 2, which already fast-paths matching existing checkouts to `READY`!).<br>• Assigned `position = max(position) + 1`. |
| `PATCH /workspaces/:id/machines/:machineId` | Update `schedulingMode` or per-machine `env` | `400` on invalid mode. `workDir` cannot be edited while `cloneState === 'CLONING'`. |
| `POST /workspaces/:id/machines/reorder` | Set priority order | Body: `{ machineIds: string[] }` (decoded via `PublicIdPipe`). Must contain all active machine IDs of this workspace; updates `position = index` in one transaction. |
| `DELETE /workspaces/:id/machines/:machineId` | Detach a machine from a `GITHUB` workspace | Soft-deletes (`deletedAt = now()`).<br>• `409 WORKSPACE_SINGLE_MACHINE` on `MACHINE` workspaces (delete the workspace instead).<br>• Does **not** delete files on the runner's disk.<br>• In-flight sessions already assigned to that runner finish normally (`deletedAt` not filtered on live session runtime lookups, matching `Workspace.deletedAt` semantics in `schema.prisma:1659`). |
| `POST /workspaces/:id/machines/:machineId/clone/retry` | Retry a failed clone on one machine | Moves `FAILED` → `PENDING`, clears `cloneError`, wakes runner. `409 CLONE_NOT_FAILED` otherwise. Legacy `POST /workspaces/:id/clone/retry` forwards to the first `FAILED` machine (or primary machine). |

### 4.3 Runner Protocol Changes

1. **Heartbeat `cloneRequests` (`RunnerHeartbeatResponse`):**
   - Queries `workspace_machine` where `{ runnerId, deletedAt: null, cloneState: { in: ['PENDING', 'CLONING'] }, workspace: { deletedAt: null, source: 'GITHUB' } }`.
   - Wire item keeps `workspaceId`, `workDir`, `url`, `ref`, `state` and adds optional `workspaceMachineId` (since `(workspaceId, runnerId)` is unique among active rows, older `clone-workdir/v1` runners already work with zero breaking change!).
2. **Heartbeat `cloneReports` & `agentDirs` directory probe:**
   - `applyCloneReports` updates the active `WorkspaceMachine` row matching `(workspaceId, runnerId)` (and mirrors to `Workspace` if it is the primary machine).
   - `agentDirs` in the heartbeat response lists every active `WorkspaceMachine.workDir` owned by that runner; incoming directory probes write `workDirExists/IsGit/FreeBytes/TotalBytes` onto that `WorkspaceMachine` row.
3. **`POST /runner/git-credential`:**
   - Lookup changes from `workspace.findFirst({ where: { id: workspaceId, runnerId, ownerId, deletedAt: null } })` to:
     ```ts
     workspaceMachine.findFirst({
       where: { workspaceId, runnerId: runner.id, ownerId: runner.ownerId, deletedAt: null, workspace: { deletedAt: null, source: 'GITHUB' } },
       include: { workspace: { select: { id: true, ownerId: true, githubRepoId: true } } },
     })
     ```
   - Every other check (`host === 'github.com'`, 10-minute `ownerSees` re-verification, `githubRepoPath` match, single-repo 1-hour installation token) stays identical (`github-workspace.service.ts:104-115`).
4. **Main checkout reads (`GET /workspaces/:id/main-checkout`):**
   - Accepts optional `?machineId=<id>`; defaults to the first active `WorkspaceMachine` (`position` lowest).

---

## 5. Session Creation & Ordered Machine Selection

This is the core scheduling rule when a session (or task run, coordinator, schedule, or Feishu session) starts in a workspace.

### 5.1 Resolution Order

In `SessionsService.create` (and the task dispatcher):

1. **Resolve the expected `(engine, credential, model, effort)` first** — independent of runner:
   - Explicit request / task pin → Smart model selection (if enabled) → Anchor (`docs/workspace-default-model-design.md` §2.1: coordinator for project tasks, parent for child sessions, last human-opened session in this workspace for interactive sessions) → fallback (`claude`).
   - Note: `model` may be explicitly requested, derived from `lastModel`, or `null` (meaning the runner/provider's default model for that engine).
2. **Determine candidate machines:**
   - **Explicit machine (`dto.assignedRunnerId` or `dto.machineId` passed):** Verify the runner has an active `WorkspaceMachine` on this workspace (or is allowed by caller's legacy `assignedRunnerId`-without-workspace path). `MANUAL` machines **are** allowed when explicitly chosen by a human. Skip priority scan and run normal preflight on that one machine.
   - **Automatic selection (default):** Load all active `WorkspaceMachine` rows of the workspace, ordered by `position ASC, createdAt ASC, id ASC`, along with their `Runner` rows, live presence (`RUNNER_PRESENCE`), managed-runner state, and account health (`withAccountHealth`).
3. **Evaluate each candidate machine against the workspace's expected settings:**

A machine is **eligible** for `(engine, credential, model)` when **all** of the following hold:

| # | Gate | Exact rule |
|---|---|---|
| 1 | Scheduling mode | `machine.schedulingMode === 'AUTO'` |
| 2 | Runner availability | `runnerIsOnline(runner, now)` **OR** it is a managed runner in a wakeable/provisioning state (`managed && comingBack` — i.e., asleep, waking, provisioning, or waiting for capacity; NOT `FAILED && !comingBack`, per `managed-runner-demand.ts:58-65`). |
| 3 | Clone readiness | `cloneState === null \|\| cloneState === 'READY'` (Pass 1) or `cloneState IN ('PENDING', 'CLONING')` (Pass 2, see §5.2). `FAILED` is never eligible. |
| 4 | Engine installed & supported | Engine is installed/supported on this runner (e.g., Cursor CLI gate, DeepSeek Harness gate, `assertManagedFirstSessionRuntime` for first session on managed runner). |
| 5 | Region eligibility | If `engine === CLAUDE && credentialIsAnthropicBound(credential)` (wiki `34z3UcB4rluWZWS586Kws`), `claudeRegionCreateRefusal(runner)` is `null`. |
| 6 | Sign-in & account health | `signedOutEngineRefusal(...)` is `null`, and if using a built-in runner subscription, `automaticAccount(...)` (with `withAccountHealth`) finds a non-paused, non-exhausted account slot (or the credential brings its own key/pool). |
| 7 | Model availability | If a specific `model` is requested (or carried from `lastModel` when pinned), the runner's `modelCatalog` (or custom provider's model list) includes that model and it is not withheld/unhealthy on that runner. *(If `runner.modelCatalog` is null because a managed runner is asleep/not yet reported, treat catalog as unknown/eligible rather than rejecting.)* |
| 8 | Disk headroom | `workDirFreeBytes` (when known) satisfies `runner.minFreeDiskMb` (`schema.prisma:938`). |
| 9 | Worktree / non-git | If session requires a worktree (e.g. wiki chat), `machine.workDirIsGit !== false`. |

### 5.2 Two-Pass Priority Selection (First Matching Machine Wins)

To honor **"prioritize selecting the first matching machine"** without blocking on a brand-new clone when another machine is already ready — while still allowing a brand-new GitHub workspace (whose only machine is `PENDING`/`CLONING`) to accept its first prompt immediately:

- **Pass 1 (Ready machines):** Walk `machines` in `position` order. Pick the **first** machine that passes Gates 1–9 with `cloneState` in `{null, 'READY'}` and is **online** (or wakeable managed runner if no online machine matches — wait: if Machine #1 is an asleep Orbit Cloud runner and Machine #2 is an online Mac mini, Orbit Cloud *is* Machine #1 in the user's priority order, so Pass 1 includes wakeable managed runners at their priority position and wakes them!).
- **Pass 2 (Cloning machines):** Only if Pass 1 finds no match, walk `machines` in `position` order and pick the **first** machine that passes Gates 1–2 and 4–9 with `cloneState` in `{'PENDING', 'CLONING'}`. The session is created on that machine and queues with `WORKSPACE_CLONING` until the clone finishes (`github-workspace-design.md` §6).
- **No match:** Throw `409 NO_MATCHING_MACHINE` (or `409 WORKSPACE_NO_MACHINE` if 0 active machines exist) with a structured per-machine breakdown:
  ```json
  {
    "code": "NO_MATCHING_MACHINE",
    "message": "No attached machine in this workspace can run Claude (claude-opus-5-5) right now.",
    "machines": [
      { "machineId": "...", "runnerId": "...", "name": "HPC", "code": "RUNNER_OFFLINE", "reason": "Offline" },
      { "machineId": "...", "runnerId": "...", "name": "Orbit Cloud", "code": "CLAUDE_REGION_BLOCKED", "reason": "Claude cannot reach Anthropic from this machine's region" }
    ]
  }
  ```
  For a **1-machine workspace** (including all `MACHINE` workspaces), preserve the exact single-machine refusal codes (`EngineSignedOutConflict`, `ClaudeRegionConflict`, `MODEL_UNAVAILABLE`, etc.) so existing client sign-in / retry buttons continue to work unchanged!

### 5.3 Composer Preview & Override

`GET /workspaces` and `GET /workspaces/:id` include `machines[]` plus a server-computed `recommendedMachineId` (for the workspace's current seed) so all clients show the exact machine that will be chosen before the user hits Send, without re-implementing the 9 gates in TypeScript/Swift/Kotlin. When `dto.model` or `dto.provider` changes in the composer on a multi-machine workspace, clients can either call a lightweight read endpoint `POST /workspaces/:id/resolve-machine` (`{ engine?, provider?, model? }` → `{ machineId, reasons[] }`) or let `POST /sessions` resolve it on submit.

---

## 6. In-Session Cross-Machine Scheduling & Auto-Commit/Push Sync

### 6.1 Scope & Guardrails

- **GitHub-sourced workspaces only (`workspace.source === 'GITHUB'`).**
- **Local-folder workspaces (`source === 'MACHINE'`):**
  - Intra-workspace cross-machine scheduling is impossible (at most 1 machine).
  - Calling `delegate(machine=...)` on a `MACHINE` workspace is refused with `409 WORKSPACE_SINGLE_MACHINE` (*"Local-folder workspaces run on one machine. Create a workspace from GitHub to schedule across machines."*).
  - Existing explicit cross-workspace `delegate(workspace="<other-workspace>")` (from `subagent-design.md` §10) remains untouched for cross-repo orchestration, and keeps its existing "target HEAD only, no uncommitted sync" behavior.

### 6.2 `delegate` Tool Interface & Machine Selection

Extend `delegate` (`docs/subagent-design.md` §2, §10) with an optional `machine` parameter alongside `needs`:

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
  machine?: string,          // NEW: name/displayName/id of a machine attached to THIS workspace
  workspace?: string,        // Existing: explicit different workspace (cross-repo)
})
```

**Target resolution inside a `GITHUB` workspace:**
1. **`machine` named** (mutually exclusive with `workspace` and `needs`; `400` if combined):
   - Find the active `WorkspaceMachine` on the parent session's workspace matching `machine` (by `runner.displayName`, `runner.name`, or `machine.id` / `runner.id`).
   - If the matched machine is the parent session's own runner → run locally (same cwd, no push needed).
   - If `schedulingMode === 'MANUAL'` → **refuse** `409 MACHINE_MANUAL_ONLY` (*"<machine> is set to manual-only and cannot be scheduled by an agent. Ask the owner to run there or switch it to Auto."*). This prevents an agent from autonomously executing on a production host attached as `MANUAL`.
   - Must be online and `cloneState === 'READY'`.
2. **`needs` given (without `workspace`)**:
   - First check if the parent session's **own** runner already reports all `needs` (if so, run locally — zero network sync overhead!).
   - Otherwise, walk this workspace's active `WorkspaceMachine` rows in **`position` order**:
     - Filter to `schedulingMode === 'AUTO'`, `runnerIsOnline`, `cloneState === 'READY'`, reports all `needs`, and can run the requested/routed model (via `routeSubagent` on that runner's engines/accounts/quota).
     - Pick the **first** matching machine.
   - *(Compatibility note: if a `GITHUB` workspace has only 1 attached machine, do **not** silently fall back to scanning other workspaces by `repoUrl` — refuse with `NO_MATCHING_MACHINE` naming the missing capability and suggesting attaching a machine to this workspace. Legacy `MACHINE` workspaces that rely on `subagent-design.md` §10's `repoUrl` fallback can either keep that legacy fallback temporarily or be phased out; see §10 Open Question 1.)*
3. **Neither `machine`, `needs`, nor `workspace` given:** Run locally on the parent session's runner in the same worktree (unchanged).

### 6.3 Auto-Commit & Push Protocol (Parent → GitHub → Target → Parent)

Requires runner capability **`workspace-machine-sync/v1`** on both parent and target runners.

#### Pre-Condition
- Parent session must belong to a `GITHUB` workspace and have an isolated session branch (`session.branch`, non-null).
- If the owner manually turned `enableWorktree` off on a `GITHUB` workspace and the working tree is dirty, refuse with `409 CROSS_MACHINE_REQUIRES_WORKTREE` (*"Cross-machine handoff requires an isolated session branch. Enable worktree isolation on this workspace."*).

#### Step 1: Parent Pre-Handoff Sync (Parent Runner)
Executed by the parent runner inside `orbit mcp` `delegate` **before** dispatching the run to the target runner (or during a `SYNCING` phase before target claim):

1. Check `git status --porcelain=v1 -uall` in the parent session's worktree.
2. **Safety scan on untracked/modified files** (before `git add`):
   - Respect `.gitignore` (standard git behavior — ignored build dirs like `node_modules/`, `target/`, `.build/` are never staged).
   - Refuse if any staged or non-ignored untracked file exceeds **`50 MiB`** (safely below GitHub's 100 MiB hard push limit), returning an actionable error naming the path(s) so the agent can add them to `.gitignore` or remove them.
   - Skip nested git repositories (untracked dirs containing `.git`) rather than silently adding broken gitlinks; report them in a warning note.
3. **Auto-commit if dirty:**
   - Run `git add -A` (for the vetted working tree) and commit:
     ```
     chore(orbit): checkpoint before <targetMachine> run (<description>)

     Orbit-Sync-Session: <sessionPublicId>
     ```
   - Use the existing repo git author/committer, falling back to `Orbit <orbit@local>` if unset.
4. **Push session branch to `origin`:**
   - Run `git push --porcelain origin HEAD:refs/heads/<sessionBranch>` via `networkGitArgs` (which tries machine credentials first, then Orbit's single-repo GitHub App token from `POST /runner/git-credential` — never exposed to the agent's shell or `.git/config`).
   - Record `syncBranch = session.branch` and `syncBaseSha = <HEAD SHA>`.
   - If push fails (network error, GitHub App uninstalled, non-fast-forward rejection), fail the `delegate` call immediately with the redacted error — never launch the target runner against stale code!

#### Step 2: Target Fetch & Execution (Target Runner)
When the target runner claims the remote `SubagentRun` (carrying `workspaceId`, `workDir`, `syncBranch`, `syncBaseSha`, `readonly`):

1. In `workDir` (the target machine's clone of the repo), fetch the exact commit/branch via `networkGitArgs` + `POST /runner/git-credential`:
   ```sh
   git fetch --no-tags origin refs/heads/<syncBranch>:refs/orbit/remote/<runId>
   ```
   Verify `syncBaseSha` is present (`git cat-file -e <syncBaseSha>^{commit}`).
2. Create an isolated worktree at `~/.orbit/remote-subagents/<runId>/tree` checked out at `syncBaseSha` (detached HEAD, honoring `.orbit/checkout-exclude` and copy-on-write cloning just like `addRemoteSubagentTree` in `src/runner-go/subagent_remote.go:1181`).
3. Spawn the chosen subagent engine in that worktree.
   - **Read-only runs (`explore`, `readonly: true`):** identical read-only tool/sandbox restrictions as `subagent-design.md` §10.2.
   - **Write-capable runs (`general`, non-readonly):** system preamble tells the subagent it is on `<targetMachine>` at `<syncBaseSha>` of `<syncBranch>`, that Orbit will automatically commit and push its changes back to `<syncBranch>` when it finishes, and not to switch branches or run `git push` itself.

#### Step 3: Target Completion & Sync-Back
- **Read-only runs:**
  - Never push. Return text output + any `file_upload` artifacts (plus `Discarded changes:` line if Bash unexpectedly dirtied files). Remove temporary worktree.
- **Write-capable runs:**
  1. Check `git status --porcelain=v1` and `git rev-parse HEAD` in the target worktree.
  2. If the subagent created commits or left dirty files:
     - Run the same safety scan (`.gitignore`, 50 MiB cap, no nested `.git`).
     - If dirty, auto-commit: `chore(orbit): changes from <targetMachine> (<description>)`.
     - Push `HEAD:refs/heads/<syncBranch>` via `networkGitArgs` using **`--force-with-lease=refs/heads/<syncBranch>:<syncBaseSha>`** (never blind `--force`!).
     - Record `syncResultSha = <new HEAD SHA>` on the completion report.
     - **If push is rejected because `<syncBranch>` moved** (e.g., parent made new commits while a background remote run was executing): push instead to a non-colliding recovery branch `refs/heads/<syncBranch>-<shortRunId>`, record `syncResultSha` + `syncResultBranch`, and include an explicit note in the returned result telling the parent agent to cherry-pick or merge it. No work is ever lost and nothing is overwritten.
  3. **Parent pull-back:** Before returning the `delegate` result (or before starting the wakeup turn for a background run), the parent runner sees `syncResultSha != null`:
     - Runs `git fetch --no-tags origin <syncResultSha>` via `networkGitArgs`.
     - If the parent worktree is clean and `HEAD == syncBaseSha`, runs `git merge --ff-only <syncResultSha>` so the remote changes appear seamlessly in the parent's working tree!
     - If the parent worktree is dirty or `HEAD != syncBaseSha` (possible after a `background: true` run), does **not** touch the parent worktree; injects a note into the `<orbit-subagent-finished>` result: *"Remote changes were pushed to `<branch>` at `<shortSha>` and fetched locally, but could not fast-forward because your working tree changed. Run `git merge <shortSha>` or `git cherry-pick <shortSha>`."*

### 6.4 Concurrency & Lock Rules

- **Multiple read-only cross-machine runs:** Fully parallel! Two `explore` / verification runs (e.g., iOS tests on `Mac mini` + Docker integration tests on `Linux`) share the same pushed `syncBaseSha` and run concurrently.
- **Write-capable cross-machine runs:** At most **one** write-capable cross-machine `SubagentRun` may be `QUEUED` or `RUNNING` per session at a time (enforced by the DB partial unique index on `SubagentRun.syncWriteLock`). A second concurrent write-capable remote call is refused with `409 CROSS_MACHINE_WRITE_IN_FLIGHT` (*"Wait for the active write-capable run on <machine> to finish before starting another remote edit on this branch."*).
- **Landing cleanliness:** Because every checkpoint commit lives on the session's `orbit/...` branch, Orbit's standard landing flow (`PULL_REQUEST` or `PUSH_AS_ME`) merges or squashes them cleanly into the target branch.

---

## 7. Security, Isolation & Censuses

1. **Human-only machine management:** Adding, removing, reordering, or toggling `schedulingMode` on `WorkspaceMachine` rows is strictly owner-only (`/workspaces/:id/machines*`). Runner-facing `agent_create` / `agent_update` doors (`runner-agents.controller.ts`) refuse any machine-pool fields with `400 HUMAN_ONLY_WORKSPACE_FIELD`.
2. **GitHub token boundary unchanged:**
   - Installation tokens remain scoped to `repository_ids: [repoId]`, `permissions: { contents: write, metadata: read }`, 1-hour expiry, memory-only cache.
   - `POST /runner/git-credential` only mints a token for a runner with an active `WorkspaceMachine` row on that GitHub workspace. Detaching a machine immediately revokes that runner's ability to request tokens for that repository.
   - Tokens never enter `.git/config`, remote URLs, or agent shell environments (`github-workspace-design.md` §7).
3. **Tenant isolation census (`tenant-isolation-cases.ts`):** Add cross-account tests for every `/workspaces/:id/machines*` endpoint and verify `POST /workspaces/:id/machines` rejects a `runnerId` owned by another user (`404`).
4. **DB write inventory (`db-write-inventory.ts`):** Register all `workspaceMachine` write sites and `SubagentRun` sync-lock updates.
5. **Heartbeat delivery census (`link-heartbeat.ts`):** Mark runner changed on `POST /workspaces/:id/machines`, `DELETE /workspaces/:id/machines/:machineId`, and `POST /workspaces/:id/machines/:machineId/clone/retry` so `cloneRequests` and `agentDirs` reconcile immediately.
6. **Workspace visibility census (`workspace-visibility-census.spec.ts`):** All owner-facing workspace reads continue to apply `VISIBLE_WORKSPACE` (`deletedAt: null, systemPurpose: null`).

---

## 8. Client UX (Web, iOS, macOS, Android)

All shipped UI copy is English (`src/web/src/copyLanguage.test.ts`).

### 8.1 Create Workspace & First-Run Onboarding

Replace the machine-first setup card (`MachineSetupCard`) with a **source-first Create Workspace** experience:

- **Header:** *Create workspace* (or *Welcome to Orbit, `<Name>`* on first run).
- **Mode switcher (two peer cards/tabs):**
  1. **From GitHub**
     - Connect GitHub (if not connected) → Repository picker (search, recent push order, Private badge, optional Branch) → Workspace name (defaults to repo name).
     - **Machines selector:**
       - If the user has only 1 machine (e.g., Orbit Cloud provisioning on first run): silently pre-selected, showing the status banner (*"Orbit is setting up Orbit Cloud. Your repository will clone as soon as it's ready."*) without forcing a machine dropdown.
       - If the user has 2+ machines: compact multi-select / default picker (*"Run on: Orbit Cloud (+ Add more later)"*).
     - Helper line: *"Clone from GitHub. You can attach more machines to this workspace later."*
  2. **From a machine**
     - Machine picker (Orbit Cloud, enrolled machines, or *Connect a machine*).
     - Folder step: existing folder (with dir-probe) or new folder (`<home>/<name>`).
     - Workspace name.
     - Helper line: *"Uses a folder on this machine. Stays on this machine."*

### 8.2 Workspace-First Sidebar & Machines Infrastructure

- **Sidebar:** Lists **Workspaces** flat (in `Workspace.position` drag order), not nested under machines.
  - A GitHub workspace appears once; if it has multiple machines attached, a subtle secondary indicator shows machine count / health (e.g., `2 machines`, or a warning dot if all attached machines are offline).
- **Machines page (Settings → Machines):** Remains the home for enrolling new machines, viewing runner versions, disk usage, engine logins, and provider quotas. Adding a workspace from a Machine's page opens the same Create Workspace flow pre-filled with that machine.

### 8.3 Workspace Settings → Machines Tab

- **For `GITHUB` workspaces:**
  - Ordered list with drag handles (persisted via `POST /workspaces/:id/machines/reorder`). Top row carries a subtle *1st priority* label.
  - Each row shows: machine name, OS/capability chips (`Linux`, `macOS`, `GPU`), online/asleep dot, `workDir`, clone status (`Ready` / `Cloning 42%` / `Failed · Retry`), and an `Auto` / `Manual only` toggle + overflow menu (*Remove*).
  - **+ Add machine** button opens a compact modal: pick an unattached machine → default *Clone automatically (`~/orbit-repos/<repo>`)* or toggle *Use existing folder on machine* → *Add*.
  - Banner when 0 machines remain: *"No machines attached. Add a machine to start new sessions in this workspace."*
- **For `MACHINE` workspaces:**
  - Shows the single machine + `workDir` read-only card with a quiet note: *"Local-folder workspaces run on one machine."* (No `+ Add machine` button.)

### 8.4 Session Composer & SubAgent Transcript

- **Composer (when `workspace.machines.length > 1`):** Displays a compact machine pill next to the model picker showing the auto-resolved machine (e.g. `Auto · HPC`). Clicking opens a menu: *Auto (priority order)* + each attached machine with live status/reason if unavailable (allows manual override, including `MANUAL` machines).
- **SubAgent block in transcript:** Shows target machine + synced SHA when cross-machine sync occurred (e.g., `Mac mini · synced 8f3a1c2`), plus whether changes were pushed back (`returned 9d0e4b1`).

---

## 9. Phased Implementation Plan

| Phase | Scope | Key Verification |
|---|---|---|
| **P0 — Schema & Machine CRUD** | Migration (`WorkspaceSource`, `WorkspaceMachine`, constraints, backfill of existing workspaces as 1-machine rows); `WorkspacesService` machine CRUD + reorder; `HUMAN_ONLY_WORKSPACE_FIELDS` enforcement; `onDelete: SetNull` for GitHub workspaces on runner deletion. | `pg.spec`: 1-machine cap on `MACHINE`, multi-machine on `GITHUB`, tenant isolation census, public-ID reorder, runner deletion preserves `GITHUB` workspace. |
| **P1 — Multi-Machine Clone, Credentials & Ordered Selection** | `GithubWorkspaceService` keyed by `WorkspaceMachine`; heartbeat `cloneRequests`/`cloneReports`/`agentDirs`; `SessionsService.create` + `QueueService` two-pass first-matching-machine selection + `NO_MATCHING_MACHINE` diagnostics; `POST /workspaces/:id/resolve-machine`. | `pg.spec`: first matching machine wins when #1 is offline/region-blocked/signed-out/missing model; Pass 2 queues on `CLONING`; single-machine refusal compatibility; `git-credential` revoked on detach. |
| **P2 — Cross-Machine `delegate` & Auto-Commit/Push** | `SubagentRun` sync columns & write-lock partial unique index; `subagent-remote.ts` intra-workspace `machine` & `needs` selection (`MANUAL` refusal); runner `workspace-machine-sync/v1` (safety scan, auto-commit, push, target fetch, write-back with `--force-with-lease`, parent fast-forward); runner release bump. | Go unit tests (dirty tree, >50 MiB guard, nested `.git`, push failure, concurrent write refusal, diverged background push fallback) + apiserver `pg.spec` + live two-runner test (Linux + Mac mini). |
| **P3 — Web Client** | Source-first Create Workspace & onboarding card, Workspace-first sidebar, Workspace Settings → Machines (drag reorder, `+ Add machine`, `Auto`/`Manual`), composer machine pill, SubAgent sync display. | Vitest unit/layout tests + `copyLanguage.test.ts` green. |
| **P4 — Native Clients (iOS, macOS, Android)** | Parity with P3 across Swift (`OrbitKit`, `OrbitApp`, `src/ios`) and Android. | `swift test` / `xcodebuild` on `orbit-ws05` + Android unit/build checks. |

---

## 10. Open Questions for Review

1. **Legacy `delegate(needs)` fallback on `MACHINE` workspaces:** Today `subagent-design.md` §10 allows a local git workspace to match another local workspace by `repoUrl` when `delegate(needs=["os:darwin"])` is called. Under this design, should `MACHINE` workspaces **keep** that legacy cross-workspace `repoUrl` fallback (until users adopt GitHub workspaces) or **remove** it immediately so the "local folders never cross machines" rule has zero exceptions? *(Recommendation: keep `delegate(workspace="...")` explicit cross-workspace calls, and decide cleanly whether `needs` on `MACHINE` workspaces stays legacy or is retired.)*
2. **Managed runner (Orbit Cloud) priority when asleep vs. an online self-hosted machine:** If a user orders their machines as `[1. Orbit Cloud (asleep), 2. Mac mini (online)]`, §5.2 wakes Orbit Cloud because it is #1 in priority order. Is waking #1 always preferred over picking #2 (already awake), or should an asleep managed runner rank after online machines unless it is the only match?
3. **Checkpoint commits on `orbit/...` branches and GitHub Actions CI:** Pushing checkpoint commits to `refs/heads/orbit/...` on GitHub will trigger any GitHub Actions workflow configured on `push: branches: ['**']`. Should checkpoint commits append `[skip ci]` in the commit message (or push to a non-branch ref `refs/orbit/sync/<sessionId>` when only read-only verification is running) to avoid burning CI minutes on intermediate handoffs?
4. **Detaching the last machine of a `GITHUB` workspace:** §4.2 allows detaching down to 0 machines (consistent with runner deletion leaving a GitHub workspace intact with 0 machines). Confirm whether `DELETE /workspaces/:id/machines/:machineId` should allow going to 0, or require ≥1 machine unless the runner itself is being deleted.
5. **Per-session vs. per-machine engine account overrides:** Confirm whether `WorkspaceMachine` needs per-machine account slot columns (`claudeAccount`, `codexAccount`, etc.) in v1, or if Automatic per machine (with workspace-level legacy columns ignored when the runner doesn't report that slot) is sufficient for v1.
