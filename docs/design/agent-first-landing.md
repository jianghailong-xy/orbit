# Agent-First Landing: Policy-Governed Verification Over Thin Platform Primitives

> Status: **implemented** (Revision 2, owner rulings R1–R6 and D1–D6 locked on 2026-12-07; Phases 1–3 shipped on 2026-12-08 including migrations `2230`–`2231`, `2235`–`2236`, and `2255_retire_v1_landing_checks`, three-client UI parity, and archival of superseded v1 contract sections).
> Date: 2026-12-07.
> Previews (attachments from design session): Settings before/after (`35AOgHpEPO8uit0tUn1DN`), Start Card (`35AOgI7YgHfibr3rHMxZA`), Landings live & receipt (`35AOgIP0QpGDnYZ3Byc1E`), Failure & escalation (`35AOgIdpDaehx6jV32wnz`), Coordinator chat inline live card (`35ASIkB105PSmCgytKV7f`).
> Builds on:
> - `docs/project-integration-line-contract.md` (v1 integration contract, revisions 1–47; "the v1 contract" below)
> - `docs/landing-session-design.md` (landing sessions & Landings window)
> - `docs/design/protected-branch-landing.md` (GitHub PR landing & Push as me transport)
> - `docs/design/start-card-system.md` (the Start Project review surface across clients)
> - `docs/verification-tiering.md` (fast gate vs. full run; non-local blast radius lessons)
> - `docs/human-only-authority.md` (`HUMAN_ONLY` ruler vs. agent evaluation)

---

## 0. Summary

**Why v1 hit a wall.** Orbit's v1 landing pipeline models code integration as a hardcoded CI state machine: every task lands serially one-by-one (`LAND_TASK`), runs a fixed project-wide shell command (`landing_check_command` falling back to `merge_check_command`) under a static wall-clock timeout (`5400 seconds`), and later runs another fixed shell command (`CHECK_PROMOTION`) before `main`.

Because a static CI pipeline cannot inspect a diff or reason about risk, Orbit accumulated 47 contract revisions and five layers of escape hatches to cope with real projects: a second shell command slot (K1), path-ignore files (K2), per-task exemption booleans (P-C2), a 3-way Settings toggle with 4 provenance badges and a coordinator-change revert log (P-C1, P-R1), and hardcoded runner state machines for baseline attribution (K3–K5), upstream sync holds (rev 45), and promotion timing (K7). The result leaks low-level CI plumbing into Project Settings while still wasting hours running monolithic suites on trivial changes.

**The Agent-First inversion: Thin Physics, Agent Pipeline.**

Instead of encoding landing strategy in static shell strings and per-task CI gates, Orbit splits landing into three cleanly separated layers — mirroring the **Ruler vs. Evaluator** architecture Orbit already uses for Project Acceptance Criteria (`docs/human-only-authority.md`):

1. **Project Landing Policy (The Ruler — Owner-confirmed per project).**
   Each project defines its own human-readable landing policy (verification risk bar, integration preferences, `Automatic` vs. `Ask me` authority, and optional collapsed `Hard guardrails`). The coordinator proposes a policy tailored to the project on the Start Card; the owner edits or seals it once. Like acceptance criteria, agents cannot silently weaken the policy afterward.
2. **Agent Landing Layer (Fluid Topology + Independent Policy Agent Gate).**
   - **Fast check-free staging + Fluid `main` cadence:** Finished code tasks auto-stage cleanly in ~2 seconds with **zero checks** (preserving cross-runner git reachability and J9 dependency dispatch with zero per-task CI latency), while the Coordinator decides how and when to submit `main` Landing Candidates (single hotfix, milestone batch, or final batch).
   - **Independent Policy Agent (`POLICY_GATE`):** A fresh, read-only session (inheriting the coordinator's model, D5) guards the `main` boundary in **two mandatory turns (D2)**:
     1. **`PLANNING`:** Reads the sealed **Project Landing Policy**, the **exact candidate diff**, and **verified Repo Wiki** entries; performs static diff/security/lock review; and emits a tailored **Inspection Plan** (`SHELL` commands + runtime `AGENT_CHECK` verifiers).
     2. **`JUDGING`:** After execution finishes, **always** reviews every step's actual output, exit code, and verifier evidence before explicitly signing `GateVerdict` (`PASS | FAIL | NEEDS_OWNER`).
3. **Platform Landing Primitives (Thin, Deterministic, Unbypassable Physics on `ProjectIntegrationJob`).**
   Rather than building a second runner relay, Layer 3 dispatches git and `SHELL` work through Orbit's battle-tested `ProjectIntegrationJob` + `ProjectIntegrationJobLog` infrastructure (preserving leases, drain hand-back `J-T11`, 30s `outputMovedAt`, secret-scan refusal, `Push as me` token retirement, `GH006`/`GH013` PR fallback, and `J12` recovery):
   - `prepare_candidate`: builds an immutable `candidateCommitSha` + `candidateTreeSha` on top of `baseSha` and pushes `candidateCommitSha` to holding ref `refs/heads/orbit/candidate/<candidateId>` so any runner can fetch and check it out.
   - `execute_plan`: runs `SHELL` stages on the runner and dispatches read-only runtime `VERIFIER` sessions pinned to `candidateCommitSha`, verifying `CHECK_MUTATED_TREE` after every step and writing immutable **Verification Receipts**.
   - `land_tree`: acquires the per-`(repo, target)` J1 lock, enforces `verified_tree == landed_tree` (J2), `policy.confirmedAt !== null`, `policyRevision` match, `GateVerdict == PASS`, and authority (`AUTOMATIC` or owner `/approve`), executes transport (direct push or GitHub PR `PULL_REQUEST` wait state), writes M9 per-task `SessionMergeReceipt` rows, and wakes the Coordinator.

### Owner Rulings Recorded (2026-12-07)

| # | Topic | Ruled Direction |
|---|---|---|
| R1 | Scope of redesign | Rethink the Agent-First landing pipeline itself, not just the Settings check form. |
| R2 | Verification authority at `main` | Independent **Policy Agent** (fresh context, separate from Coordinator/author) selects and judges the Inspection Plan against the project's policy — replacing rigid multi-hour CI with diff-aware verification. |
| R3 | Check modalities | Inspection Plans include **both** deterministic shell commands (`SHELL`) and runtime agentic checks (`AGENT_CHECK`: browser visual, sandbox smoke, custom runtime probes) as first-class steps in the same receipt. Static diff/lock/security review runs inside the Policy Agent itself. |
| R4 | Integration topology | **Fully fluid** — no locked `MAIN \| PROJECT_BRANCH` enum or forced per-task CI gate. |
| R5 | Knowledge division | **Repo Wiki** = *"how to test this repository and where the traps are"* (shared; verified entries trusted for gate guidance). **Project Landing Policy** = *"what bar this specific project must meet"* (flexible per project). |
| R6 | Escalation timer | Retire per-project `Escalate after` from Landing settings. Semantic blockages are escalated **immediately** by the agent; crashed/wedged coordinators are caught by a platform dead-man's switch (§8.2). |
| D1 | Optional `Hard guardrails` | **Keep collapsed (`None ›` by default)** in Project Settings for projects wanting a non-negotiable floor (e.g. GitHub PR checks or a pinned command). |
| D2 | Policy Agent sign-off | **Always go through the Policy Agent:** mandatory `JUDGING` turn after `execute_plan` completes to review every step's output/evidence and sign `GateVerdict` (`PASS \| FAIL \| NEEDS_OWNER`). No fast-path bypass. |
| D3 | Smart Catch-Up on `main` move | **Allow incremental planning:** create a child candidate on the new `main` tip and have the Policy Agent produce a delta plan (bounded to 3 cycles, diffing `originalReceiptBaseSha..newBaseSha` for every reused step), preserving `verified_tree == landed_tree` and `JUDGING`. |
| D4 | Staging branch naming | **Keep `refs/heads/project/<slug>`** (existing `project/<title-slug>-<publicId8>` convention) whenever a project stages commits on a branch. |
| D5 | Policy Agent model | **Inherit** the project coordinator's model (with fallback `previousCoordinatorAnchor` → `agentProviderSeed`). |
| D6 | Rollout strategy | **Three-phase migration (§12)** from v1 with legacy `merge_check_command` compatibility for unmigrated v1 projects. |

---

## 1. Constraints & Lessons from Today's Codebase

| Fact in codebase today | Where | Design consequence |
|---|---|---|
| `ProjectCodebase` carries 10+ hardcoded check fields (`landingCheckCommand`, `landingCheckTimeoutSeconds`, `landingCheckNone`, `landingCheckSetBy*`, `mergeCheckCommand`, `mergeCheckTimeoutSeconds`) plus `0270` trigger locking `integration_ref` / `upstream_ref` | `src/apiserver/prisma/schema.prisma:4568-4636`; `migrations/0270_project_integration_line/migration.sql:39-58` | Keep `ProjectCodebase.upstreamRef` as the single source of truth for L6 branch memory; move policy to `ProjectLandingPolicy`; relax `0270`'s `integration_ref` lock in Phase 2 (not Phase 3). |
| `ProjectRunSettings.tsx` exposes a 3-way `Landing check` toggle, 4 provenance badges, timeout inheritance (`5400 seconds`), `Coordinator's changes` revert UI, raw `Merge check`, and `Escalate after: 2 hours` | `src/web/src/components/ProjectRunSettings.tsx:572-675`; `src/web/src/lib/landingCheck.ts` | Collapses in Settings → `LANDING` to Target, Into `main`, Landing Policy, and collapsed Hard Guardrails. Non-landing exception escalation moves cleanly out of `LANDING` (§8.2). |
| Static filename-matching fast gates miss non-local blast radius (dropping DB triggers in `prisma/migrations/` selected zero sibling specs and broke 21 distant API specs) | `docs/verification-tiering.md:54-66` | Diff-aware selection requires a reasoning Policy Agent fed with the actual diff **and** verified Repo Wiki pitfalls. |
| `task-dependencies.ts` J9 returns `TRUE` when `integration_started_at IS NULL`, and `coordinator-wake.ts` emits zero wake events on individual `task DONE` | `src/apiserver/src/tasks/task-dependencies.ts:569-652`; `src/apiserver/src/projects/coordinator-wake.ts:85-142` | Eliminating per-task CI must NOT decouple `task DONE` from fast staging — automatic ~2s check-free staging solves J9, cross-runner reachability, and Coordinator wake deadlocks in one stroke (§5.1). |
| Under `PLATFORM` delivery, session branches are never pushed to `origin`, and `integrate.go` deletes its scratch worktree on exit | `docs/project-integration-line-contract.md:2355-2357`; `src/runner-go/integrate.go:324`; `worktree.go:748-751` | Task staging pushes to `origin`, and `prepare_candidate` pushes `candidateCommitSha` to `refs/heads/orbit/candidate/<candidateId>` so `POLICY_GATE`, `VERIFIER`, and `land_tree` can check out the exact commit on any runner and across overnight waits. |
| `refuseHumanOnlyAction` only blocks `dispatch_origin = PROJECT_COORDINATOR` (not the standing Coordinator, which is `USER`), and generic `Approval` cards can be auto-allowed by workspace standing grants | `docs/human-only-authority.md:409-519` | `ProjectLandingPolicy` writes and candidate `/approve`/`/decline` must refuse **any** request carrying `X-Orbit-Session-Id` + `@PatForbidden('OWNER_INTERACTIVE')`; agent policy-edit proposals use a dedicated owner-request row, never generic `Approval`. |
| `ProjectIntegrationJob` + `ProjectIntegrationJobLog` already implement leases, takeover, drain hand-back (`J-T11`), 30s `outputMovedAt`, secret-scan refusal, `Push as me` token retirement, PR fallback, and `J12` recovery | `src/apiserver/src/runner-api/integration-job-relay.ts`; `src/runner-go/integrate.go` | Layer 3 dispatches `prepare_candidate`, `SHELL` steps, and `land_tree` as typed `ProjectIntegrationJob` commands instead of building a parallel runner job engine. |
| `session.kind` census restricts runner execution to `CONVERSATION`; `lock-order.ts` puts `session` at rank 30 and landing tables at rank 60; `project-panorama.ts` already defines a `landing_candidate` CTE | `session-kind-census.spec.ts:32-156`; `lock-order.ts:106-278`; `project-panorama.ts:148` | `POLICY_GATE` and `VERIFIER` use `kind = 'CONVERSATION'` + new `opened_by` values, created on post-commit edges (never under rank-60 locks); candidate table is named `project_landing_candidate`. |
| `readDerivedProjectDone` folds per-task `SessionMergeReceipt` rows (not git ancestry), and 15+ readers watch `ProjectIntegrationJob` / `ProjectPromotion` | `project-done-derived.ts:389-408`; `project-criterion-landing.ts:355-436`; `project-done-request.ts:172-186` | `land_tree` writes M9-compatible `SessionMergeReceipt` rows for every task in `sourceTaskIds[]` and triggers rev 47 `PROJECT_MERGED_INTO_UPSTREAM`; all 15+ readers include live `ProjectLandingCandidate` rows from Phase 1. |

### Non-Negotiable Physics Invariants Retained from v1

1. **Serialized target writes (J1):** At most one `land_tree` push/merge executes at a time per `(canonicalRepoUrl, targetRef)`, enforced by a partial unique index `(serial_key) WHERE state = 'LANDING'`.
2. **Tested tree equals landed tree (J2):** `land_tree` refuses any push/merge whose Git tree SHA does not byte-for-byte match the `candidateTreeSha` referenced by its Verification Receipts (keeping `protected-branch-landing.md` §4.4's single recorded exception when GitHub merges a PR after a concurrent `main` move).
3. **Owner authority at `main` (M7):** Nothing reaches `main` unless `policy.confirmedAt !== null`, `candidate.policyRevision === policy.policyRevision`, `gateVerdict === 'PASS'`, and either (a) `policy.authority === 'AUTOMATIC'` with no `requiresOwnerReview`, or (b) interactive owner confirmation via `/approve` (`{ candidateTreeSha, policyRevision }` CAS).
4. **Immutable, platform-observed receipts (O2):** Verification Receipts and `SessionMergeReceipt` rows are written by the platform (runner exit codes/logs, read-only verifier evidence, GitHub API answers), never by author or coordinator prose.
5. **No hidden policy weakening:** Agents cannot edit `ProjectLandingPolicy`; proposals go through a dedicated owner-request row.
6. **English copy:** Every user-facing string across Web, Apple, and Android stays English (`AGENTS.md` §5).

---

## 2. Goals and Non-Goals

### Goals

1. **Per-project flexibility without CI boilerplate.** A docs/UI project, a DB-migration project, an urgent hotfix, and an ops project each get a landing policy matched to their risk — sealed once at Project Start.
2. **Minutes, not hours.** Replace blind static checks with diff-aware Inspection Plans planned and judged by an independent Policy Agent, escalating to full depth only when blast radius warrants it.
3. **First-class mixed verification.** Execute deterministic `SHELL` commands and runtime `AGENT_CHECK` verifiers (`BROWSER_VISUAL`, `SANDBOX_SMOKE`, `CUSTOM`) under one tree-bound receipt, with static `DIFF_REVIEW` performed directly by the Policy Agent.
4. **Fluid integration topology without breaking dependencies or cross-runner batching.** Eliminate per-task CI waits via ~2s check-free staging while letting the Coordinator land directly, batch N tasks, or promote by milestone.
5. **Radical legibility.** Every landing receipt transparently shows *what changed*, *which checks were chosen and why*, *what was intentionally skipped and why*, *live liveness & evidence*, Policy Agent sign-off notes, and the `verified_tree == landed_tree` seal.
6. **Eliminate static timeouts and per-project landing escalation timers.** Replace `5400s` timeouts with read-derived `QUIET` liveness + deterministic idle-output ceiling, and replace Landing `Escalate after` with immediate agent escalation + a platform dead-man's switch.

### Non-Goals (v1 of Agent-First Landing)

- **Multi-repository atomic landings** (stays single primary `ProjectCodebase` per candidate).
- **Approving GitHub PRs or replacing GitHub branch protection.** Protected branches continue using `docs/design/protected-branch-landing.md` inside Layer 3 `land_tree` transport.
- **Mutating source code inside `POLICY_GATE` or `VERIFIER` sessions.** Both are read-only and checked with `CHECK_MUTATED_TREE`; all fixes happen in author or fix sessions on their own branches.
- **Eliminating task-level acceptance criteria.** Task acceptance still verifies task-level specs; Agent-First Landing governs integration and safe entry into upstream (`main`).

---

## 3. The Three-Layer Architecture

```text
┌─────────────────────────────────────────────────────────────────────────┐
│ LAYER 1: PROJECT LANDING POLICY (The Ruler — HUMAN_ONLY once sealed)    │
│   • upstreamRef lives on ProjectCodebase (single source of truth, L6)   │
│   • authority: AUTOMATIC | ASK_OWNER                                    │
│   • policyText: plain-English verification & integration rules          │
│   • hardGuardrails (optional, collapsed None ›, D1): non-negotiable     │
│     floor (pinned SHELL command and/or requireGithubPr)                 │
│   • Sealed at Project Start; agent edit proposals use owner-request row │
└────────────────────────────────────┬────────────────────────────────────┘
                                     │ read-only ruler
                                     ▼
┌─────────────────────────────────────────────────────────────────────────┐
│ LAYER 2: AGENT LANDING LAYER (Fluid Brain + Separation of Duties)       │
│                                                                         │
│   Coordinator / Task Agents          Independent Policy Agent (D2, D5)  │
│   ─────────────────────────          ─────────────────────────────────  │
│   • Tasks auto-stage check-free      • Fresh read-only session          │
│     in ~2s (project/<slug>, D4)        (inherits coordinator model)     │
│   • Decides main landing cadence:    • Turn 1 (PLANNING): reads Policy  │
│     direct, batched, or milestone      + Diff + verified Wiki, does     │
│   • Fixes failures (author-first)      static DIFF_REVIEW, emits        │
│   • Escalates immediately if stuck     InspectionPlan + skipped[]       │
│                                      • Turn 2 (JUDGING): ALWAYS reviews │
│                                        all step receipts & evidence,    │
│                                        signs PASS | FAIL | NEEDS_OWNER  │
└────────────────────────────────────┬────────────────────────────────────┘
                                     │ plan + candidateCommitSha
                                     ▼
┌─────────────────────────────────────────────────────────────────────────┐
│ LAYER 3: PLATFORM PRIMITIVES (Built on ProjectIntegrationJob)           │
│   1. prepare_candidate → clean merge/rebase, push candidateCommitSha    │
│      to refs/heads/orbit/candidate/<candidateId>, record tree SHA       │
│   2. execute_plan      → SHELL stages on runner + runtime VERIFIER      │
│      sessions on candidateCommitSha; CHECK_MUTATED_TREE + receipts      │
│   3. land_tree         → J1 lock, J2 tree equality, M7 + policyRevision │
│      + confirmedAt, secret scan, push / GitHub PR (PULL_REQUEST state), │
│      per-task SessionMergeReceipt rows + rev 47 Coordinator wake        │
└─────────────────────────────────────────────────────────────────────────┘
```

---

## 4. Knowledge Split: Repo Wiki vs. Project Landing Policy

| Dimension | Repo Wiki (Shared Repo Knowledge) | Project Landing Policy (Per-Project Ruler) |
|---|---|---|
| **Core question** | *"How do you test this repo, and what breaks unexpectedly?"* | *"What risk bar and integration style applies to THIS project?"* |
| **Scope** | Repository / codebase (indexed by path) | Single project (sealed at Start) |
| **Trust level at Gate** | **Only owner-confirmed / verified entries** are injected as trusted Policy Gate guidance (§9.1) | Sealed by Owner (`HUMAN_ONLY`); Coordinator cannot edit directly |
| **Examples** | • Fast web gate: `cd src/web && npx tsc --noEmit && npx vitest run <files>`<br>• Full API suite: `npm run test:outcome-reconciler:full-api`<br>• Sandbox / browser preview boot recipe<br>• Pitfall: *"Changes under `prisma/migrations/` can break unrelated specs in `sessions/` and `runner-api/`"* | • **UI/Docs project:** *"Batch tasks freely. Verify web build, copy check, and browser visual check of touched pages. Skip backend suite unless server files change."*<br>• **Core DB refactor:** *"Promote in milestones. Any migration or session-state change requires migration dry-run, full Postgres API suite, and lock-safety review."*<br>• **Prod hotfix:** *"Land directly to `main` with a reproducer test + targeted package suite."*<br>• **Ops / Research:** *"No code changes expected; if any task commits code, ask me before `main`."* |

### Wiki Injection & Learning Loop

1. **At Start:** When drafting `project_request_start`, the Coordinator queries `wiki_search` to ground its proposed `policyText` in real repo verification guides.
2. **At Policy Gate:** The platform automatically queries Repo Wiki by the candidate's changed paths (`git diff --name-only base..candidate`) and injects **verified/owner-confirmed** guides and pitfalls as trusted context (any unreviewed agent-authored Wiki notes are fenced as untrusted data — see §9.1).
3. **Post-incident compounding:** When a regression escapes onto `main`, the owner verifies a single path-anchored Wiki pitfall. Every future Policy Agent run touching those paths automatically enforces it.

---

## 5. Fluid Integration Topology & Fast Check-Free Staging

### 5.1 Solving J9, Cross-Runner Batching & Coordinator Deadlocks Together

Simply removing `LAND_TASK` on `task DONE` would break three existing guarantees in Orbit: (a) J9 (`task-dependencies.ts`) would dispatch dependent task `T2` on stale `origin/main` before `T1` is staged; (b) `coordinator-wake.ts` emits no wake on individual `task DONE`, silently deadlocking the project; and (c) unpushed branches on Runner A and Runner B cannot be batched by Runner C (`WORK_COMMIT_MISSING`).

Agent-First Landing solves all three with **automatic ~2-second check-free staging** on task completion:

1. **Zero-commit task (`delivered_sha == delivered_base_sha`):** Exact P-M1 behavior — nothing runs on any runner; downstream tasks dispatch immediately on `DONE`.
2. **Code-producing task (`delivered_sha != delivered_base_sha`):**
   - When the task's work session finishes and freezes `delivered_sha`, its own runner (which holds the local branch) runs a **~2-second, check-free `STAGE_TASK` job** (a lightweight `ProjectIntegrationJob` running **zero** project landing checks):
     - **If the project has downstream dependents or uses a staging branch:** Fast-merges/rebases `delivered_sha` onto **`refs/heads/project/<slug>`** (D4, existing `project/<title-slug>-<publicId8>` convention) under J1 serialization for `project/<slug>`, writes a staging `SessionMergeReceipt` targeting `project/<slug>`, and satisfies J9 immediately so `T2` forks cleanly from `project/<slug>` via existing `SourceSelector` P4/P5 — with **zero** CI wait and **zero** Coordinator turn required!
     - **If independent / direct-to-`main` (no staging branch needed):** Pushes `delivered_sha` directly to **`refs/heads/orbit/task/<taskId>`** (cleaned on land/settle) so any runner can fetch it when batching or preparing a `main` candidate.
   - **Staging conflicts:** Clean `MAIN_SYNC` merges automatically on `project/<slug>`; a conflicting `MAIN_SYNC` reuses rev 45's line-sync hold (`line-sync-hold.ts`); a task-branch conflict routes directly back to the author session (`landing-fix:v1`, W4–W8).
   - **Poison-pill recovery on `project/<slug>`:** Because M1 forbids force-pushing `project/<slug>`, if a staged task `T1` later breaks a `main` candidate, the Coordinator either routes a fix to `T1`'s session, lands a follow-up fix task onto `project/<slug>`, or submits a selective batch of unaffected `refs/heads/orbit/task/<id>` / cherry-picked commits (or reverts `T1` on `project/<slug>`).
3. **Coordinator wake for `main` landing (no silent deadlock):**
   - Add a new G5 wake event **`LANDING_WORK_READY`** (deduped by `(projectId, tipOrTaskDigest)`): fires when staged code tasks have settled and no live `ProjectLandingCandidate` covers them (e.g., when a milestone/leaf set finishes, or all tasks settle with unlanded commits). The Coordinator wakes up and chooses whether to wait for parallel siblings or call `landing_submit_candidate` immediately.
4. **Fluid `main` cadence:**
   - **Direct hotfix:** 1 task completes → pushed to `orbit/task/<id>` → Coordinator submits a 1-task Landing Candidate straight to `main`.
   - **Batched landing:** 4 parallel tasks finish and stage in ~2s each → Coordinator calls `landing_submit_candidate` once for the combined batch → Policy Agent verifies the combined tree **once**.
   - **Milestone promotion:** Long project stages tasks onto `project/<slug>` and submits a `main` Landing Candidate after each milestone (retiring hardcoded K7).
   - **Optional strict dependency:** `TaskDependency` gains optional `waitForUpstream Boolean @default(false)` for the rare edge where `T2` truly requires `T1` to be on `main` (not merely staged on `project/<slug>`) before starting.

### 5.2 Retiring the Locked Line Enum

- `ProjectCodebase.upstreamRef` remains the single source of truth for the target branch (`refs/heads/main`, L6).
- `ProjectCodebase.integrationRef` defaults to `refs/heads/project/<slug>` whenever staging is used, and **trigger `0270`'s lock on `integration_ref` is relaxed in Phase 2** (keeping only `canonical_repo_url` + `root_commit_sha` + `upstream_ref` protection while active candidates exist).
- Project `DONE` derivation continues to require every code-producing task serving a criterion to have a `SessionMergeReceipt` on `upstreamRef` (`main`). Staging onto `project/<slug>` alone never marks a criterion landed on `main`.

---

## 6. The Independent Policy Agent & Inspection Plan

### 6.1 Separation of Duties, Model & Two-Turn Lifecycle (D2, D5)

- **Fresh context per candidate:** Spawned as a short-lived, read-only `Session` (`kind = 'CONVERSATION'`, `opened_by = 'POLICY_GATE'`), completely separate from the Project Coordinator and task authors.
- **Model (D5):** Inherits the project coordinator's model (fallback chain when coordinator session is absent/trashed: `previousCoordinatorAnchor` → `agentProviderSeed` in `start-anchor.ts`).
- **Strictly read-only & MCP-allowlisted:** Checked out at `candidateCommitSha` (`SourceKind = 'CANDIDATE_COMMIT'`). Allowed tools: read-only repo inspection (`git diff`/`log`, file read), `wiki_search`, `wiki_read`, `policy_gate_submit_plan`, `policy_gate_record_verdict`. No write tools, no bash push credentials, no `session_send`/`task_create`/`wiki_propose`.
- **Two mandatory turns per `main` candidate (D2 — no fast-path bypass):**
  1. **Turn 1 (`PLANNING`):** Inspects the Policy, candidate diff, and verified Repo Wiki; performs static diff/security/schema/lock-safety analysis directly; emits `InspectionPlan` via `policy_gate_submit_plan`.
  2. **Turn 2 (`JUDGING`):** After `execute_plan` finishes, **always** resumes (or spawns a fresh session with full receipts if the original runner is unavailable) to review every step's actual output tail, exit code, `CHECK_MUTATED_TREE` status, and verifier evidence/screenshots, and explicitly signs `GateVerdict` (`PASS | FAIL | NEEDS_OWNER`) via `policy_gate_record_verdict`. This catches false-green exit-0 runs (e.g. 0 tests executed, skipped suites, subtle visual caveats).

### 6.2 Policy Agent Inputs

Assembled deterministically by the server for `candidateId`:

1. **Project Landing Policy (immutable ruler):** `policyText`, `authority`, `upstreamRef`, `hardGuardrails[]`, `policyRevision`, plus project title & acceptance criteria summary.
2. **Candidate Diff Package:** `baseSha`, `candidateCommitSha`, `candidateTreeSha`, included tasks (`id`, `title`, acceptance summary), `git diff --stat`, `git diff --name-status`, commit messages, and read access to the `candidateCommitSha` checkout.
3. **Verified Repo Wiki Context:** Path-matched **owner-confirmed / verified** Wiki entries injected as trusted verification guides and pitfalls. Any unreviewed agent-authored Wiki entries are segregated in a clearly labeled untrusted section (or excluded; see §9.1).
4. **Prior Receipts (for Smart Catch-Up / reuse):** Immutable receipts from earlier verified steps, including each receipt's `originalReceiptBaseSha` and `candidateTreeSha`.
5. **Hard Guardrails (D1):** Owner-pinned floor checks that the server verifies are present verbatim in the submitted `InspectionPlan`.

### 6.3 The `InspectionPlan` Schema

```ts
interface InspectionPlan {
  riskLevel: 'LOW' | 'MEDIUM' | 'HIGH';
  rationale: string; // 2–3 sentences explaining diff blast radius & chosen checks
  staticDiffFindings: string[]; // Policy Agent's own static code/SQL/auth/lock review notes
  wikiSourcesUsed: Array<{ wikiId: string; title: string; verified: boolean }>;
  stages: Array<{
    stageIndex: number; // Stage 0 (fast checks) runs before Stage 1 (heavy / runtime agentic checks)
    steps: InspectionStep[];
  }>;
  explicitlySkipped: Array<{
    checkName: string; // Major repo check intentionally omitted
    reason: string;    // Concrete diff-based justification
  }>;
  requiresOwnerReview?: {
    reason: string; // Escalates to AWAITING_OWNER even under authority = AUTOMATIC
  };
}
```

### 6.4 Two First-Class Step Kinds (`SHELL` + Runtime `AGENT_CHECK`)

Static `DIFF_REVIEW` is folded directly into the Policy Agent's own `PLANNING`/`JUDGING` turns, and GitHub PR checks live in Layer 3 `land_tree` transport (§7.5) rather than inside the LLM-chosen plan. That leaves exactly two crisp step kinds in `InspectionPlan`:

#### 1. `SHELL` — Deterministic Runner Command
```ts
interface ShellInspectionStep {
  kind: 'SHELL';
  id: string;
  name: string;              // e.g. "Web typecheck & affected vitest"
  command: string;           // Executed via ProjectIntegrationJob on candidateCommitSha
  cwd?: string;              // Relative to repo root
  expectedExitCode?: number; // Default 0
  sandbox?: { kind?: 'macos' | 'windows' } | { image?: string; cpu?: number; tree?: 'copy' | 'mount' }; // §6.4.1; omitted: the runner host
  why: string;
  fromHardGuardrail?: boolean;
}
```
- Dispatched as a `ProjectIntegrationJob` (`kind = 'LANDING_STEP_SHELL'`) pinned to `candidateCommitSha` (fetched from `refs/heads/orbit/candidate/<candidateId>`), with `worktree-overlay.sh` prepared and `CHECK_MUTATED_TREE` enforced after exit.
- Streams live logs into `ProjectIntegrationJobLog` and 30s `outputMovedAt` heartbeats.

##### 6.4.1 A `SHELL` step in a sandbox

`sandbox` runs the same deterministic command in a Linux Orbit Sandbox instead of on the runner host, or in a macOS or Windows one: for a check the host cannot run (a toolchain, a service or root it lacks). It keeps everything a `SHELL` step is — exit code, live log, idle kill and wall-clock ceiling, `CHECK_MUTATED_TREE`, no extra LLM turn. `ANDROID` emulators stay with `AGENT_CHECK (SANDBOX_SMOKE)`.

- **Plan (Turn 1).** `{}` is the default image and size; `image` must parse as a reference, `cpu` is 0.5–4 in steps of 0.5, and `tree` is `copy` (the default, not stored) or `mount`; nothing else is accepted. The Policy Agent chooses `tree` per step from the prompt's account of both (below). A plan with a sandboxed step is refused `SHELL_STEP_SANDBOX_UNAVAILABLE` when the account cannot have a sandbox now (server without sandboxes, not eligible for managed compute, or the owner's Settings switch off). The planning prompt says which in a short `Where Steps Can Run` section. That section says what each place is and has, not when to choose it, and names the kinds of sandbox (Linux, Android, Windows, macOS) an `AGENT_CHECK` verifier can create.
- **What the planner is told of the host.** The runner looks for a fixed list of tools in the login shell a step runs in (`host_tools.go`; also Xcode and `ANDROID_HOME`), every 10 minutes, and its heartbeat says of each whether it is there. The server keeps the answers as `tool:<name>` / `no-tool:<name>` beside `os:` in the runner's capabilities, and the prompt states them for the machine this candidate's host steps are queued to. They are facts, with no advice; a runner that has not reported adds nothing.
- **Trust.** A custom `image` adds a `requiresOwnerNote` (the diff is untrusted text the planner reads). A hard guardrail is satisfied only by a host step. A `REUSED` receipt stands only for a step that ran in the same place (host, or a sandbox of the same image, size and `tree`), Smart Catch-Up included.
- **Dispatch.** A sandboxed step is claimed only by a runner that declared `landing-step-sandbox/v1`: an older runner would run the command on its host. A `tree: "mount"` step also needs `landing-step-sandbox-mount/v1`: a runner without it would copy the tree in.
- **Provision, per claim.** The runner asks `POST /runner/integration-jobs/:jobId/sandbox`, fenced on (leaseOwner, claimGeneration) like a progress report; the server reads image and size from the step row and creates a sandbox made by no session and running for none, tagged `[landingStep:<id>]` and with the claim generation in its purpose, TTL 210 min. Its first call deletes any earlier claim's sandbox (takeover, re-hand-out, drain release), so an attempt never meets a dirty `/work` or a still-running command. Not created in the stage launch transaction (lock order with the account's sandbox lock). The runner waits up to 25 min for `RUNNING`; a sandbox that `FAILED` to start gets one `fresh` retry.
- **Tree, `copy` (default).** The seed is `git archive <candidateCommitSha>` copied into `/work` (tar-in), then committed there. No host overlay, no installed dependencies, no caches: the command installs what it needs. `export-ignore` paths and submodule contents are not in an archive. The image needs `git` and `sh`; the command runs under `bash -lc` (or `sh -c` without bash) in `/work[/cwd]`. The copy is capped at 4 GiB (`SANDBOX_COPY_MAX_BYTES`; 2 GiB until 2026-12-13).
- **Tree, `mount`.** Nothing is copied. The runner checks `candidateCommitSha` out in the job's scratch worktree and serves it read-write at `/mnt/worktree` over the sandbox's worktree mount (mountfs, the relay's `op=mount` with the runner's credential and no session, allowed only on a landing step's sandbox; never the direct path, whose claim needs a session). The command runs in `/mnt/worktree[/cwd]`. For: a tree over the copy cap, or a check that reads little of a large tree. Against: first reads wait on the link, and gVisor refuses mmap on FUSE files, so binaries, caches and build outputs belong off the mount. `.git` is the mount's read-only view.
- **macOS and Windows (`kind`).** `kind: "macos"` runs the command under `bash -lc` in `/Users/orbit/work[/cwd]`, and `kind: "windows"` as a PowerShell 7 script in `C:\work[\cwd]`. Image and size are the profile's, so `image`, `cpu` and `mount` are refused. A plan naming a kind the account cannot have here is refused `SHELL_STEP_SANDBOX_UNAVAILABLE`, and the prompt names only the kinds it can. The tree goes in as a git bundle of one commit, checked out by the sandbox's git with line-end conversion off: a tar into Windows drops symbolic links and modes. The checkout must match the commit before the command runs, so a tree with names that differ only in case is `SANDBOX_SEED_FAILED`. The baseline view is the base's bundle read into the same index and tree. Claimed only by a runner that declared `landing-step-sandbox-kinds/v1`.
- **Limits.** The same 30 min idle kill and 3 h ceiling; every early end kills the command in the sandbox by its id.
- **`CHECK_MUTATED_TREE`.** After the command, `/work`'s HEAD must still be the seed commit and `git status --porcelain --untracked-files=no` empty. With `mount`, the runner first drains every change the command made back to its checkout (a drain that cannot finish is `SANDBOX_SEED_FAILED`), then reads the same with its own git there.
- **Teardown.** The sandbox is **deleted** (not stopped, so it never counts toward the account's kept limit) when the step's result is written, on candidate cancel/supersede, and when its job settles after the candidate already ended (nothing is recorded then).
- **Failure routing.** `SANDBOX_PROVISION_FAILED` / `SANDBOX_SEED_FAILED` mean the command never ran (or, for a mount, that its changes could not be brought back to be checked): the candidate fails `STEP_SANDBOX_FAILED` with an `INTEGRATION_ERROR` item for the Coordinator, never routed to a task author. The step's summary is the runner's `errorDetail.detail`, which says why.
- **Reach.** A session (any `X-Orbit-Session-Id`) is refused `SANDBOX_LANDING_STEP_LOCKED` on exec, stop, wake, extend and delete of a step's sandbox; the claim's runner and the owner reach it without a session. The sandbox's network is open, as on the host: it is not an isolation boundary.

#### 2. `AGENT_CHECK` — Runtime Agentic Verification
```ts
interface AgentInspectionStep {
  kind: 'AGENT_CHECK';
  id: string;
  name: string; // e.g. "Browser visual check · Settings & Start Card"
  mode: 'BROWSER_VISUAL' | 'SANDBOX_SMOKE' | 'CUSTOM';
  instructions: string;     // Concrete runtime checklist
  focusPaths?: string[];
  expectedEvidence: string; // Mandatory artifact requirement (screenshots, HTTP/CLI transcripts)
  why: string;
}
```
- Dispatched to a dedicated `VERIFIER` session (`kind = 'CONVERSATION'`, `opened_by = 'LANDING_VERIFIER'`, inheriting coordinator model per D5) pinned to `candidateCommitSha` (`SourceKind = 'CANDIDATE_COMMIT'`), bounded by an explicit `AttemptBudget`.
- **Hard isolation & honesty checks:**
  - Restricted MCP allowlist: `file_upload`, `browser_*`, `sandbox_*`, `bg_*`, `verifier_report_step_result` (no `session_send`, `task_create`, `merge_receipt`, `wiki_propose`, or git push credentials).
  - `BROWSER_VISUAL` runs with isolated browser profiles (`browser_clear_logins`) or inside an Orbit Sandbox so untrusted candidate dev servers cannot read host cookies.
  - `SANDBOX_SMOKE` sandboxes are tagged with `landingStepId` and **auto-stopped by the platform** the moment the step finishes, fails, or is cancelled.
  - Runner verifies `git status --porcelain` and `HEAD == candidateCommitSha` after the verifier completes (`CHECK_MUTATED_TREE` → fails step if tracked files were modified).
  - If `expectedEvidence` is declared and the verifier reports `PASS` with `evidenceFileIds.length === 0`, the platform rejects the report and marks the step **`INCONCLUSIVE`** (1 automatic retry; second `INCONCLUSIVE` fails the step or routes to `JUDGING` → `NEEDS_OWNER`).
  - **Pictures of what landed:** the planner asks for screenshots when the diff is visible on screen, and the verifier puts the three or fewer to show first in `evidenceFileIds`, each with a `label`. A `LANDED` candidate's DTO carries `evidencePictures` (at most 12): files cited by themselves first, then the images of a cited folder. A `REUSED` step brings its original's. When the landed attempt has none, those of the nearest earlier attempt that passed with the same `candidatePatchDigest` are used, never those of a different change.

### 6.5 Staged Execution & Strict Evidence Reuse

- **Fail-fast staging:** Fast deterministic `SHELL` steps run in `stage 0`; slower suites and runtime `AGENT_CHECK` sessions run in `stage 1+` only if `stage 0` passes.
- **Strict reuse rule:** A step may be marked `REUSED` citing `reusedStepId` **only** when (a) the prior step was platform-executed with `status = PASSED` on the exact `candidateTreeSha`, OR (b) during Smart Catch-Up (D3), the Policy Agent inspected **`git diff originalReceiptBaseSha..newBaseSha`** and confirmed the upstream delta is disjoint from the step's blast radius.

---

## 7. Platform Execution Primitives, State Machine & Receipts

### 7.1 Thin Layer 3 Built on `ProjectIntegrationJob`

Layer 3 reuses `ProjectIntegrationJob` + `ProjectIntegrationJobLog` for all git and shell execution (inheriting lease fencing, runner takeover, drain hand-back `J-T11`, redacted chunked logs, `secretPushRefusalOf`, `Push as me` token retirement, and `J12` unknown-push recovery):

1. **`prepare_candidate` (`ProjectIntegrationJob.kind = 'PREPARE_CANDIDATE'`):**
   - Fetches `upstreamRef` (`baseSha`) and all `sourceCommits[]` (reachable on `origin` via `refs/heads/project/<slug>` or `refs/heads/orbit/task/<taskId>`).
   - Merges/rebases cleanly in a scratch worktree, checks for conflicts, computes `candidateCommitSha` and `candidateTreeSha`, and **pushes `candidateCommitSha` to `refs/heads/orbit/candidate/<candidateId>`** (holding ref cleaned on settlement).
   - On conflict: writes `CONFLICT` with conflicting paths and offending commit/task attribution.
2. **`execute_plan` (`LANDING_STEP_SHELL` jobs + `LANDING_VERIFIER` sessions):**
   - Before starting, server deterministically verifies every owner-pinned `hardGuardrail` is present verbatim in `InspectionPlan` (refusing any plan that drops one).
   - Executes stages in order; steps within a stage run in parallel where independent.
   - Writes immutable `ProjectLandingPlanStep` receipts bound to `candidateTreeSha`.
3. **`land_tree` (`ProjectIntegrationJob.kind = 'LAND_CANDIDATE'`):**
   - Acquires the per-`(canonicalRepoUrl, upstreamRef)` J1 lock (partial unique index `(serial_key) WHERE state = 'LANDING'`).
   - Atomically asserts before handing out to runner:
     1. `policy.confirmedAt !== null` and `candidate.policyRevision === policy.policyRevision`.
     2. Every required step in the active plan is `PASSED` or valid `REUSED` for `candidateTreeSha`.
     3. `candidate.gateVerdict === 'PASS'` (signed by Policy Agent in `JUDGING`, D2).
     4. Authority satisfied: (`policy.authority === 'AUTOMATIC'` and no `requiresOwnerReview`), **or** owner explicitly confirmed `/approve` with matching `{ candidateTreeSha, policyRevision }`.
   - Runner fetches `refs/heads/orbit/candidate/<candidateId>`, verifies `candidateCommitSha^{tree} == candidateTreeSha`, runs `secretPushRefusalOf`, pushes to `upstreamRef` (direct push, `PUSH_AS_ME` with synchronous `PUSH` boundary + token retirement, or `GH006`/`GH013` fallback to `refs/heads/orbit/land/<landingId>` → `PULL_REQUEST` wait state per `protected-branch-landing.md`).
   - On `LANDED` (direct push VERIFY or `PULL_REQUEST` J-T15 merge):
     - Writes M9-compatible **`SessionMergeReceipt` rows for every task in `sourceTaskIds[]`** (respecting 0424 deleted-session handling and `sourceSha` lineage for `upstreamReceiptCarriesLine`),
     - Deletes `refs/heads/orbit/candidate/<candidateId>` (and any `refs/heads/orbit/task/<id>` refs),
     - Calls `storeDerivedProjectStatus` and emits rev 47's **`PROJECT_MERGED_INTO_UPSTREAM`** Coordinator wake!

### 7.2 Closed Candidate State Machine

```text
  PREPARING ──(conflict)───────────────► CONFLICT   ──► [route to author / coordinator]
      │     ──(cancel / supersede)─────► CANCELLED / SUPERSEDED
      ▼ (candidateCommitSha pushed to orbit/candidate/<id>)
  PLANNING  ──(Policy Agent turn 1)────► [InspectionPlan persisted & guardrail-checked]
      │     ──(fail/reap/no-tool ×2)───► FAILED (GATE_SESSION_FAILED)
      ▼
  VERIFYING ──(any step FAILED)────────► FAILED     ──► [route to author / coordinator]
      │     ──(step INCONCLUSIVE ×2)───► JUDGING (for NEEDS_OWNER / FAIL call)
      │     ──(idle-output kill 30m)───► FAILED (STEP_OUTPUT_STALLED)
      │     ──(wall-clock ceiling)─────► FAILED (STEP_WALL_TIMEOUT)
      ▼ (all planned steps finished)
  JUDGING   ──(Policy Agent turn 2 — ALWAYS runs, D2)
      │     ──(GateVerdict = FAIL)─────► FAILED     ──► [route to author / coordinator]
      │     ──(GateVerdict = NEEDS_OWNER)───────────► AWAITING_OWNER
      │     ──(fail/reap/no-tool ×2)───► FAILED (GATE_SESSION_FAILED)
      ▼ (GateVerdict = PASS)
  ┌───┴──────────────────────────────────────────────┐
  │ authority = ASK_OWNER or requiresOwnerReview     │ authority = AUTOMATIC
  │ (or policyRevision changed since PLANNING)       │ & no owner review required
  ▼                                                  ▼
  AWAITING_OWNER ──(Owner /approve CAS)───────► QUEUED_TO_LAND
                 ──(Owner /decline)──► DECLINED    ▼ (first in its line's queue, no other LANDING there: J1)
                                                LANDING ──(GH006/GH013 or requireGithubPr)──► PULL_REQUEST
                                                   │  │                                          │
                                                   │  └──(target moved)──► SUPERSEDED (spawns child
                                                   │                        candidate for Smart Catch-Up, D3)
                                                   │  └──(target moved, no catch-up left, §7.4)──► FAILED (TARGET_MOVED_EXHAUSTED)
                                                   ▼ (direct push verified)                      ▼ (PR merged, J-T15)
                                                LANDED ◄─────────────────────────────────────────┘
```

`QUEUED_TO_LAND` is the first-come queue of a serial line ([Parallel Multi-Project Landing](parallel-landing-queue.md) §3.3). Every candidate passes through it, at once when nothing else is landing there.

**Closed-loop guarantees on every non-terminal state:**
- **Cancellation & supersession (`J-T8`, `M-T6`, `M-T10`):** From any non-terminal state (`PREPARING`, `PLANNING`, `VERIFYING`, `JUDGING`, `AWAITING_OWNER`, `QUEUED_TO_LAND`, `PULL_REQUEST`, and `LANDING` before the synchronous `PUSH` boundary), `task_reopen`, task cancel/delete/move, owner `Cancel`, or a newer candidate superseding the same target transitions the candidate to `CANCELLED` or `SUPERSEDED`, interrupts active `POLICY_GATE`/`VERIFIER` sessions, cancels queued/running `ProjectIntegrationJob` rows, auto-stops any `SANDBOX_SMOKE` sandboxes, and cleans up `refs/heads/orbit/candidate/<candidateId>`.
- **Bounded gate/verifier retries:** Every `POLICY_GATE` and `VERIFIER` session carries a hard `AttemptBudget` (max turns, wall-clock, cost). A verifier has 40 minutes. A verifier whose turn ends while something will still wake it (a background job, a sandbox being made) is waiting, not finished, until that time is up. Otherwise a crash, reap, or no-tool-call turn retries **once** in a fresh session; a second failure cleanly exits to `FAILED (GATE_SESSION_FAILED)` and opens a `COORDINATOR` (or `OWNER` if coordinator is down) exception item.

### 7.3 Liveness Monitoring (Read-Derived `QUIET` + Deterministic Idle Kill)

To eliminate manual `5400s` timeouts **without** violating Contract G3 (no timer-woken triage agents):
- **Read-derived `QUIET` signal:** While a `SHELL` step runs, the runner streams 30s `outputMovedAt` heartbeats. If output is silent for >15 minutes, the UI renders a read-only `QUIET` badge (*"No output for 15m"*) — zero DB state transitions, zero LLM wakes.
- **Deterministic runner ceilings:** If a `SHELL` step produces zero stdout/stderr bytes for **30 minutes** (configurable only as a server/runner operational constant, never a project form field), the runner kills the process group and reports `FAILED (STEP_OUTPUT_STALLED)` with the tail log. A 3-hour absolute wall-clock ceiling acts as the outer leak stop. A hard guardrail or a planned `SHELL` step may declare its own, shorter wall-clock ceiling as `timeoutSeconds` (1-10800); the plan step's `spec` carries it, the relay hands it to the runner as `shellStep.timeoutSeconds`, and the runner stops the step there (a step satisfying a guardrail must carry the guardrail's value verbatim). A step stopped at its ceiling reports `STEP_WALL_TIMEOUT`, which, like `STEP_OUTPUT_STALLED`, fails the candidate on the infrastructure with an `INTEGRATION_ERROR` item for the Coordinator naming the step, the ceiling and how long it ran, never a gate `VERDICT_FAIL`. A timeout flag inside the command (`go test -timeout 30m`) is only a non-zero exit, indistinguishable from a failing check, so a long check declares its limit here instead.

### 7.4 Smart Catch-Up When `main` Advances (D3 — Child Candidate + Transitive Delta)

1. When `LANDING` (or `PULL_REQUEST` J-T17) observes `upstreamRef` moved from `oldBaseSha` to `newBaseSha`:
   - The standing candidate transitions terminally to **`SUPERSEDED`** (releasing J1 immediately and keeping its receipts 100% immutable), and in the same transaction creates a **child `ProjectLandingCandidate`** (`catchUpFromId = parent.id`, `catchUpAttempt = parent.catchUpAttempt + 1`). The child keeps the parent's place in the landing queue ([Parallel Multi-Project Landing](parallel-landing-queue.md) §1.1).
   - An open pull request goes to the child in that same transaction: its row moves to the child's landing, and the child pushes to the branch it is already on, so reviewers keep one pull request across cycles.
2. `prepare_candidate` rebases/merges onto `newBaseSha` → pushes `candidateCommitSha'` to `refs/heads/orbit/candidate/<childId>`.
3. In `PLANNING`, the Policy Agent receives the parent's green receipts and — for every step being considered for `REUSED` — the **full transitive upstream delta `git diff originalReceiptBaseSha..newBaseSha`** (preventing drift from one cycle to the next).
4. The child executes its Delta Inspection Plan (`VERIFYING`) and **always** passes through Policy Agent `JUDGING` (D2) before `LANDING`.
5. **M7 guard on `ASK_OWNER`:** If the parent was owner-approved under `ASK_OWNER`, the child inherits that approval **only** if `riskLevel` did not increase, `requiresOwnerReview` is not set, and `policyRevision` did not change; otherwise it returns to `AWAITING_OWNER`.
6. A move after three catch-ups in a row that did not come out ready to land, or after 25 in all, transitions to `FAILED (TARGET_MOVED_EXHAUSTED)` and opens a Coordinator exception item. A catch-up that passes again never counts toward the three ([Parallel Multi-Project Landing](parallel-landing-queue.md) §3.5).

### 7.5 GitHub Protected-Branch Transport (`PULL_REQUEST` State)

Following `docs/design/protected-branch-landing.md`:
- `land_tree` attempts direct push first (unless `hardGuardrails` sets `requireGithubPr: true` or the landing subject already has an open Orbit PR).
- On `GH006`/`GH013` refusal (or `requireGithubPr: true`), the runner pushes `candidateCommitSha` to `refs/heads/orbit/land/<landingId>` (a catch-up's child: to the branch of the pull request it took over, §7.4) and transitions the candidate to **`PULL_REQUEST`** (releasing the J1 lock while GitHub CI/reviews wait).
- GitHub webhooks + slow re-read drive `PULL_REQUEST` → `LANDED` (J-T15, preserving §4.4's recorded post-merge J2 exception), `FAILED` (failing required GitHub check → routed back to author/coordinator), or `SUPERSEDED` (base moved → Smart Catch-Up).
- This guarantees GitHub PRs and reviewer notifications are **never** created before Policy Agent `JUDGING` and owner `ASK_OWNER` approval.

---

## 8. Failure Routing & Escalation (Retiring Landing `Escalate after`)

### 8.1 Attribution-Based Failure Routing & Author Re-Entry (`W7`)

| Failure situation | Routed to | Mechanism |
|---|---|---|
| Single-task failure (`CONFLICT`, `SHELL` failure, or `AGENT_CHECK` failure clearly isolated to one task) | **Author task's session** (rev 42 W4–W8, max 2 rounds) | Resumes `task_done` author session with failing log tail **or** copied/readable `VERIFIER` `evidenceFileIds` (screenshots + findings; immutable for G6 replay). When the author commits and `/finalize` settles `delivered_sha`, the platform automatically runs fast staging and creates the next `ProjectLandingCandidate` generation (fixing v1 W7 re-entry). |
| Multi-task batch conflict / cross-task failure / baseline red / `GATE_SESSION_FAILED` / `TARGET_MOVED_EXHAUSTED` | **Project Coordinator** | Opens a `COORDINATOR` exception item with full step receipts. Coordinator spawns a fix task, reverts/fixes on `project/<slug>`, splits unaffected commits, or escalates to owner. |
| `GateVerdict = NEEDS_OWNER` or `requiresOwnerReview` | **Account Owner** | Transitions to `AWAITING_OWNER` and surfaces in `Needs you` with the Policy Agent's question and step receipts. |

### 8.2 Escalation Without a Per-Project Landing Timer (R6)

- **Semantic / judgment blockages:** Escalated **immediately** by the Coordinator or Policy Agent (`ask_owner` / `NEEDS_OWNER`) — never delayed by a 2-hour timer. Project urgency belongs in `policyText` / project instructions.
- **Platform Dead-Man's Switch (explicit G3 clock clause):** To catch the one failure mode an agent cannot self-report — a crashed, 429 rate-limited, offline, or silently wedged Coordinator — the platform runs a single health check over open Coordinator exception items:
  - **Predicate:** Coordinator session is `FAILED`/ended/deleted, its runner is offline >15m, or the item has remained OPEN with **zero** Coordinator turns/tool activity past a platform-level liveness window (default 2 hours; optionally tunable once in Account Settings, never per-project in `LANDING`).
  - **Action:** Surfaces the item to `OWNER` (`Needs you` + push notification) naming the coordinator health reason.
- **Collateral scope note:** `project.exception_escalation_seconds` currently also drives non-landing items (`TASK_FAILED`, `DELIVERY_REVIEW`). Phase 3 moves any remaining non-landing escalation fallback to the same platform/account dead-man's switch so `ProjectRunSettings` has zero escalation dropdowns in `LANDING`.

---

## 9. Trust, Security & Authority Model

### 9.1 Repo Wiki Trust Boundary & Prompt-Injection Defense

In Orbit today, task authors and coordinators can call `wiki_propose` / `wiki_note` (`automatic` / `tiered` spaces auto-apply without human review). Treating unreviewed agent-written Wiki notes as trusted gate instructions would let an author poison the Policy Agent into skipping checks or running malicious `SHELL` commands.

- **Verified Wiki only as trusted guidance:** `POLICY_GATE` injects **only owner-confirmed / verified Wiki entries** (or repo-committed verification docs already on `upstreamRef` `main`, never read from the candidate branch!) as trusted verification instructions.
- **Unreviewed agent Wiki notes:** Either excluded from `POLICY_GATE`, or injected inside a strictly fenced `UNVERIFIED_AGENT_NOTE` data block with explicit instructions that unverified notes **cannot** justify skipping checks or adding shell commands without triggering `requiresOwnerReview`.
- **Untrusted candidate diff:** Commit messages, PR descriptions, and diffs are fenced as untrusted data. Any prompt-injection attempt detected in the diff causes the Policy Agent to return `NEEDS_OWNER`.

### 9.2 Runner, Verifier & Credential Isolation

- **No push credentials inside `POLICY_GATE` or `VERIFIER`:** `POST /runner/git-credential` refuses `POLICY_GATE` and `LANDING_VERIFIER` sessions for write/push scopes. Only `land_tree` (at its synchronous `PUSH` boundary) receives push or `Push as me` credentials.
- **Strict MCP allowlist enforced server-side & runner-side:**
  - `POLICY_GATE`: read-only file/git tools, read-only system/resource/storage/project/task/wiki discovery (`runner_list`, `agent_list`, `sandbox_list`, `browser_status`, `settings_get`, `file_list`/`file_fetch`, `drive_list`/`drive_get`, `project_*`/`task_*` reads, `wiki_search`/`wiki_read`/`wiki_get`), `policy_gate_submit_plan`, `policy_gate_record_verdict`. Blocks all mutations, compute execution, orchestration, cross-session reads, and owner channels.
  - `LANDING_VERIFIER`: `file_upload`, `browser_*`, `sandbox_*`, `bg_*`, `verifier_report_step_result`.
- **Mutation & secret guards:** Every `SHELL` and `LANDING_VERIFIER` run asserts `CHECK_MUTATED_TREE` (`git status --porcelain` clean and `HEAD == candidateCommitSha`). Every `land_tree` push runs `secretPushRefusalOf`.
- **Out-of-band push detection:** On `PLATFORM` delivery projects, any direct push + `merge_receipt` bypassing `land_tree` continues opening `LANDED_WITHOUT_CONFIRMATION`. (`deliveryMode = 'AGENT_PUSH'` remains an explicit owner opt-in outside the Policy Gate.)

### 9.3 True `HUMAN_ONLY` Enforcement

Per `docs/human-only-authority.md`:
- `PATCH /projects/:id/landing-policy` and `POST /projects/:id/landings/:candidateId/{approve,decline}` **explicitly refuse any request carrying `X-Orbit-Session-Id`** (blocking both one-shot judgment sessions and standing Coordinators), carry `@PatForbidden('OWNER_INTERACTIVE')` (`pat-owner-channel-routes.ts`), and are registered in `terminal-refused-routes.ts` and `tenant-isolation-cases.ts`.
- Agent-proposed policy edits file a dedicated **`LANDING_POLICY_CHANGE`** owner-request row (never a generic `Approval` card, which workspace standing grants on `{CODEX, KIMI}` could auto-allow).
- `ProjectLandingPolicy.authority` defaults to `'ASK_OWNER'` until `confirmedAt` is set by the owner's Start Card press; `land_tree` rejects `AUTOMATIC` whenever `confirmedAt IS NULL` or `candidate.policyRevision !== policy.policyRevision`.
- `/approve` requires `{ candidateTreeSha, policyRevision }` CAS so an owner can never accidentally approve a stale tree or superseded policy.

### 9.4 Spend Fuse & Resource Bounding

- `CoordinatorConvergenceService` (`F1`) meters `landing_submit_candidate` calls alongside `task_start`/`session_create` so a buggy Coordinator loop trips the project fuse instead of burning unbounded LLM/sandbox spend.
- Every `POLICY_GATE` and `LANDING_VERIFIER` session carries a bounded `AttemptBudget`.
- Every Orbit Sandbox created by a `SANDBOX_SMOKE` verifier is linked to `landingStepId` and automatically stopped on step completion, failure, or cancellation.

---

## 10. Data Model, Plumbing & API / MCP Surface

### 10.1 Schema (`schema.prisma`)

- **`ProjectCodebase.upstreamRef`** remains the single source of truth for the target branch (L6).
- **Table naming:** `project_landing_candidate`, `project_landing_plan`, `project_landing_plan_step`, `project_landing_policy` (avoids SQL CTE shadowing of `landing_candidate` in `project-panorama.ts`).
- **History references (0423/0424):** `landingId`, `policySessionId`, `verifierSessionId`, `reusedStepId`, and `catchUpFromId` are **FK-free** UUID references so `ReaperService.purgeTrash` and task deletion never collide with terminal-immutability triggers (`project_landing_candidate_terminal_guard`, J4).

```prisma
/// Owner-confirmed landing ruler for a project (one active row per project).
model ProjectLandingPolicy {
  id                 String    @id @default(uuid(7)) @db.Uuid
  projectId          String    @unique @map("project_id") @db.Uuid
  ownerId            String    @map("owner_id") @db.Uuid
  /// Only used before a ProjectCodebase row exists; once bound, ProjectCodebase.upstreamRef is authoritative (L6).
  pendingUpstreamRef String?   @map("pending_upstream_ref")
  /// AUTOMATIC | ASK_OWNER (defaults to ASK_OWNER until owner confirms at Start).
  authority          String    @default("ASK_OWNER")
  /// Plain-English verification & integration rules sealed at Start.
  policyText         String    @map("policy_text")
  /// Optional non-negotiable floor (D1): [{ kind: 'SHELL', command, name } | { kind: 'REQUIRE_GITHUB_PR' }]
  hardGuardrails     Json      @default("[]") @map("hard_guardrails")
  /// Bumped on every owner-confirmed edit; candidates bind to the revision they were judged against.
  policyRevision     Int       @default(1) @map("policy_revision")
  confirmedAt        DateTime? @map("confirmed_at") @db.Timestamptz(3)
  confirmedByUserId  String?   @map("confirmed_by_user_id") @db.Uuid
  updatedAt          DateTime  @updatedAt @map("updated_at") @db.Timestamptz(3)

  @@map("project_landing_policy")
}

/// One candidate tree submitted to land into upstreamRef (1 task or a batch of N tasks).
model ProjectLandingCandidate {
  id                  String    @id @default(uuid(7)) @db.Uuid
  projectId           String    @map("project_id") @db.Uuid
  ownerId             String    @map("owner_id") @db.Uuid
  codebaseId          String    @map("codebase_id") @db.Uuid
  /// FK-free history reference to ProjectLanding (LANDING session container).
  landingId           String    @map("landing_id") @db.Uuid
  /// J1 serialization key: `<canonicalRepoUrl>#<upstreamRef>`. Partial unique index WHERE state = 'LANDING'.
  serialKey           String    @map("serial_key")
  policyRevision      Int       @map("policy_revision")
  upstreamRef         String    @map("upstream_ref")
  /// Native uuid[] (matching ProjectPromotion.includedTaskIds) for indexed ANY() queries.
  sourceTaskIds       String[]  @default([]) @map("source_task_ids") @db.Uuid
  sourceCommits       Json      @default("[]") @map("source_commits")
  baseSha             String?   @map("base_sha") @db.Char(40)
  candidateCommitSha  String?   @map("candidate_commit_sha") @db.Char(40)
  candidateTreeSha    String?   @map("candidate_tree_sha") @db.Char(40)
  /// Holding ref on origin: refs/heads/orbit/candidate/<id> (cleaned on settlement).
  candidateRef        String?   @map("candidate_ref")
  /// PREPARING | PLANNING | VERIFYING | JUDGING | AWAITING_OWNER | LANDING | PULL_REQUEST | LANDED | CONFLICT | FAILED | DECLINED | CANCELLED | SUPERSEDED
  state               String
  failureCode         String?   @map("failure_code")
  /// Parent candidate created before Smart Catch-Up (D3); FK-free history ref.
  catchUpFromId       String?   @map("catch_up_from_id") @db.Uuid
  catchUpAttempt      Int       @default(0) @map("catch_up_attempt")
  /// Active POLICY_GATE session (FK-free history ref); retry count capped at 1.
  policySessionId     String?   @map("policy_session_id") @db.Uuid
  policyRetryCount    Int       @default(0) @map("policy_retry_count")
  /// PASS | FAIL | NEEDS_OWNER (signed by Policy Agent in JUDGING, D2).
  gateVerdict         String?   @map("gate_verdict")
  gateSummary         String?   @map("gate_summary")
  /// Optional link to GithubPullRequest when state = PULL_REQUEST (FK-free).
  pullRequestId       String?   @map("pull_request_id") @db.Uuid
  landedSha           String?   @map("landed_sha") @db.Char(40)
  createdAt           DateTime  @default(now()) @map("created_at") @db.Timestamptz(3)
  settledAt           DateTime? @map("settled_at") @db.Timestamptz(3)

  @@index([projectId, createdAt], map: "project_landing_candidate_project_idx")
  @@map("project_landing_candidate")
}

/// Immutable InspectionPlan emitted by Policy Agent Turn 1 for one ProjectLandingCandidate.
model ProjectLandingPlan {
  id                 String   @id @default(uuid(7)) @db.Uuid
  candidateId        String   @unique @map("candidate_id") @db.Uuid
  ownerId            String   @map("owner_id") @db.Uuid
  candidateCommitSha String   @map("candidate_commit_sha") @db.Char(40)
  candidateTreeSha   String   @map("candidate_tree_sha") @db.Char(40)
  /// LOW | MEDIUM | HIGH
  riskLevel          String   @map("risk_level")
  rationale          String
  staticDiffFindings Json     @default("[]") @map("static_diff_findings")
  wikiSourcesUsed    Json     @default("[]") @map("wiki_sources_used")
  explicitlySkipped  Json     @default("[]") @map("explicitly_skipped")
  requiresOwnerNote  String?  @map("requires_owner_note")
  createdAt          DateTime @default(now()) @map("created_at") @db.Timestamptz(3)

  @@map("project_landing_plan")
}

/// One executable step in a ProjectLandingPlan and its immutable Verification Receipt.
model ProjectLandingPlanStep {
  id                     String    @id @default(uuid(7)) @db.Uuid
  planId                 String    @map("plan_id") @db.Uuid
  candidateId            String    @map("candidate_id") @db.Uuid
  ownerId                String    @map("owner_id") @db.Uuid
  stageIndex             Int       @default(0) @map("stage_index")
  /// SHELL | AGENT_CHECK
  kind                   String
  name                   String
  why                    String
  spec                   Json
  fromHardGuardrail      Boolean   @default(false) @map("from_hard_guardrail")
  /// PENDING | RUNNING | PASSED | FAILED | INCONCLUSIVE | NEEDS_OWNER | REUSED | SKIPPED_UPSTREAM_FAIL | CANCELLED
  status                 String    @default("PENDING")
  /// Backing ProjectIntegrationJob (for SHELL) or VERIFIER Session (for AGENT_CHECK); FK-free.
  integrationJobId       String?   @map("integration_job_id") @db.Uuid
  verifierSessionId      String?   @map("verifier_session_id") @db.Uuid
  verifierRetryCount     Int       @default(0) @map("verifier_retry_count")
  reusedStepId           String?   @map("reused_step_id") @db.Uuid
  originalReceiptBaseSha String?   @map("original_receipt_base_sha") @db.Char(40)
  exitCode               Int?      @map("exit_code")
  summary                String?
  evidenceFileIds        Json      @default("[]") @map("evidence_file_ids")
  outputMovedAt          DateTime? @map("output_moved_at") @db.Timestamptz(3)
  startedAt              DateTime? @map("started_at") @db.Timestamptz(3)
  finishedAt             DateTime? @map("finished_at") @db.Timestamptz(3)

  @@index([planId, stageIndex], map: "project_landing_plan_step_plan_idx")
  @@map("project_landing_plan_step")
}
```

### 10.2 Session, Lock-Order & `ProjectLanding` Plumbing Requirements

- **`Session.opened_by`:** Widen CHECK via two-step `NOT VALID` + `VALIDATE CONSTRAINT` (`1680_drive_chat_session` pattern) to add `'POLICY_GATE'` and `'LANDING_VERIFIER'`. Keep `session.kind = 'CONVERSATION'` so runner claiming, heartbeats, and reaper work cleanly (`session-kind-census.spec.ts`).
- **Session list & Wiki exclusion:** Update `directProjectMembershipSql`, `projectMembershipCandidatesSql`, `projectsMembershipCandidatesSql` (`session-project-membership.ts`), `SessionsService.list`, and `wiki-plan-job.ts` so `POLICY_GATE` and `LANDING_VERIFIER` sessions attach to the project's landing record and never leak into flat conversation lists or Wiki ingestion.
- **Lock order (`lock-order.ts` & `db-write-inventory.ts`):** `project_landing_candidate` / `project_landing_plan*` are **rank 60**. Never call `SessionsService.create` or `createTurn` (rank 10–40) inside a rank-60 transaction — pre-allocate deterministic session IDs in the rank-60 transaction and spawn/turn sessions on the **post-commit edge** (matching `coordinator-judgment.service.ts`).
- **`ProjectLanding`:** Widen `subject` CHECK to `TASK | PROMOTION | CANDIDATE`, and update `settleLanding` (`landing-session.ts`) so `CANDIDATE` landings settle strictly on terminal `ProjectLandingCandidate.state` rather than `projectIntegrationJob.count`.
- **`SourceSelector`:** Add `SourceKind = 'CANDIDATE_COMMIT'` resolving `refs/heads/orbit/candidate/<candidateId>` → `candidateCommitSha` (`worktree.go` fetches the holding ref before `git worktree add`).

### 10.3 Agent MCP & Owner REST Surface

| Surface | Tool / Route | Caller | Purpose |
|---|---|---|---|
| **Start Request** | `project_request_start` (adds `landingPolicy: { upstreamRef?, authority?, policyText, hardGuardrails? }`) | Coordinator | Proposes project-specific landing policy grounded in verified Repo Wiki. |
| **Policy Edit (Owner)** | `PATCH /projects/:id/landing-policy` (no acting session, `@PatForbidden('OWNER_INTERACTIVE')`) | Owner | Updates sealed `ProjectLandingPolicy` and bumps `policyRevision`. |
| **Policy Edit (Agent Proposal)** | `landing_policy_propose_change { projectId, policyText, reason }` | Coordinator | Files a dedicated `LANDING_POLICY_CHANGE` owner-request row (never a generic `Approval` card). |
| **Submit Candidate** | `landing_submit_candidate { projectId, taskIds[] \| commits[], note? }` | Coordinator | Runs `prepare_candidate` → `POLICY_GATE` (`PLANNING`) → `execute_plan` → `POLICY_GATE` (`JUDGING`) → `land_tree` (or `AWAITING_OWNER`). |
| **Policy Gate Internal** | `policy_gate_submit_plan` / `policy_gate_record_verdict` | System `POLICY_GATE` session only | Submits guardrail-validated `InspectionPlan` (Turn 1) and signed `GateVerdict` (Turn 2, D2). |
| **Verifier Internal** | `verifier_report_step_result` | System `LANDING_VERIFIER` session only | Reports `PASS \| FAIL \| NEEDS_OWNER`, summary, and `evidenceFileIds`. |
| **Owner Merge Decision** | `POST /projects/:id/landings/:candidateId/approve` (`{ candidateTreeSha, policyRevision }`) & `/decline` | Owner (interactive only) | Approves or declines an `AWAITING_OWNER` candidate with strict CAS. |
| **Observe** | `GET /projects/:id/landings` / `project_landing_get` | Owner / Coordinator / Author | Reads live Inspection Plans, step liveness (`QUIET`), `explicitlySkipped[]`, evidence links, Policy Agent sign-off, and receipts. |

### 10.4 Retired v1 Fields (Phase 3 Cleanup)

- `ProjectCodebase`: `landingCheckCommand`, `landingCheckTimeoutSeconds`, `landingCheckNone`, `landingCheckSetBy`, `landingCheckSetBySessionId`, `landingCheckSetAt`, `mergeCheckCommand`, `mergeCheckTimeoutSeconds`
- `Task`: `landingCheckExempt`, `landingCheckExemptReason`, `landingCheckExemptBySessionId`
- Repo file: `.orbit/landing-check-exempt`
- UI / Audit: `ProjectSettingChange` landing-check revert UI, per-project `Escalate after` dropdown in `LANDING`

---

## 11. Client UI Surfaces (Web, Apple, Android)

All clients share identical English copy constants and parity tests.

### 11.1 Project Settings → `LANDING` (Replaces `INTEGRATION`)

- **Target:** Branch selector (`main` — bound to `ProjectCodebase.upstreamRef`) + workspace transport chip (`Direct push · PR fallback`, `GitHub PR`, or `Push as me`).
- **Into `main`:** Segmented `[ Automatic | Ask me ]`. Hint: *"Merges automatically once an independent Policy Agent verifies the candidate tree against your policy below."*
- **Landing policy:** Editable policy card with `Your policy · Confirmed at start` badge and `Edit policy`. Hint: *"Repo testing commands & known pitfalls are read from verified Repo Wiki. The coordinator cannot edit this policy without your confirmation."*
- **Hard guardrails (D1):** Collapsed optional disclosure (`None ›` by default; expands to pin GitHub PR checks or a mandatory command).
- **Removed completely:** `Landing check` 3-way toggle, `Timeout (seconds)` + inheritance hints, `Set at start` / `Who can set it` legends, `Coordinator's changes` revert UI, mandatory `Merge check`, per-task `Exempt`, and `Escalate after`.

### 11.2 Project Start Card (`Start this project?`)

Strictly adheres to `docs/design/start-card-system.md` §5 (one row per setting, zero sub-row text/badges outside an open in-place editor):
- `COMES TO YOU` tinted block: *"Policy edits, coordinator stalls, and anything the Policy Agent flags as needing human judgment."*
- Collapsed rows: `Lands into` (`main ›`), `Into main` (`Automatic when policy passes ›`), `Landing policy` (`Proposed ›` / `Custom ›`), `At most` (`3 tasks at a time ›`).
- Expanded in-place `Landing policy` editor: editable proposed rules, hint, and *"Grounded in N verified Repo Wiki guides"* chip strictly inside the open editor.
- Pinned footer retains the shared `start-card-system.md` §2 structure (`Starts <first tasks> now · confirms these N criteria & landing policy · seal <id>`).

### 11.3 Inline Live Landing Card in the Coordinator Session Dialog

Because the Coordinator explicitly invokes `landing_submit_candidate` inside its conversation, the landing lifecycle renders **inline directly under that tool call** in the Coordinator's session dialog (mirroring how `delegate` SubAgents render live nested progress in chat), so the owner can follow the entire landing without leaving the conversation:

- **In-flight view:** Displays a 5-stage progress strip (`Prepare → Plan → Verify → Judge → Land`), the Policy Agent's Turn 1 assessment & static diff summary (with `Transcript ›` opening the read-only `POLICY_GATE` session), live `SHELL` + `AGENT` rows (`Log ›` for shell logs, `Watch ›` opening the live `LANDING_VERIFIER` session), read-derived liveness (`liveness healthy` / `Quiet for 15m`), `Cancel`, and `Open Landings ›`.
- **Approval view (`Ask me` or `NEEDS_OWNER`):** Shows the Policy Agent's Turn 2 `JUDGING` sign-off summary (`Transcript ›`), compact step + evidence summary (`2 screenshots ›`, `Skipped: …`), `✓ verified tree <sha7>`, and inline `Not now` / `Merge into main` buttons directly in chat.
- **Settled view (`Automatic` or approved `LANDED`):** Automatically collapses into a compact one-block receipt (`✓ Landed into main · <sha7> · N tasks`, `verified tree == landed tree`, `Expand ⌄`, `Landings ›`) followed by the compact `Merged into main: N tasks` delivery line, keeping the conversation transcript tidy.
- **Single-task failure view (in the Task session dialog):** Continues rendering the inline `LandingFixCard` directly in the author task's conversation, upgraded to display either failing `SHELL` log lines or annotated `AGENT_CHECK` screenshots + findings.

### 11.4 Landings Window, Failure & Approval Cards

- **Live & Completed Receipts:** Shows `Landing into main · N tasks`, `candidate tree <sha7>`, Policy Agent Turn 1 assessment + static diff notes, staged `SHELL` + `AGENT` steps with read-derived `QUIET` liveness (`live · screenshot captured 4s ago` or `Quiet for 15m`), `Intentionally skipped`, evidence thumbnails, Smart Catch-Up banner, Policy Agent Turn 2 `JUDGING` sign-off summary, and `✓ verified tree <sha7> == landed tree <sha7>`.
- **Single-task failure card:** Shows failing `SHELL` excerpt or annotated `AGENT_CHECK` screenshot + *"Auto-routed to task session '<title>' — fixing on its own branch."*
- **High-risk / `Ask me` approval card:** Highlights escalated depth & Wiki traps matched, shows all receipts + Policy Agent `JUDGING` notes, and offers `Not now` / `Merge into main`.

---

## 12. Migration & Phased Rollout from v1 (D6)

### Phase 1: Policy, Independent Policy Agent & Mixed `execute_plan`
- Ship `ProjectLandingPolicy`, `ProjectLandingCandidate`, `ProjectLandingPlan`, `ProjectLandingPlanStep`, `Session.opened_by` (`POLICY_GATE`, `LANDING_VERIFIER`), `SourceKind = 'CANDIDATE_COMMIT'`, holding ref `refs/heads/orbit/candidate/<id>`, and typed `ProjectIntegrationJob` kinds (`PREPARE_CANDIDATE`, `LANDING_STEP_SHELL`, `LAND_CANDIDATE`).
- Wire `land_tree` per-task `SessionMergeReceipt` writes + rev 47 `PROJECT_MERGED_INTO_UPSTREAM` wake, and wire **all 15+ existing readers** (`readDoneState`, `readInFlightLandingJobs`, `readProjectPanorama`, `readProjectListAttention`, `owner-decision-signal.ts`, `in-flight-job-states.ts`) to read active `ProjectLandingCandidate` states from Day 1.
- **Backward compatibility (no velocity regression):** Unmigrated v1 projects continue using their existing `merge_check_command` as a legacy hard guardrail. Whenever an owner seals a new `ProjectLandingPolicy` on a project, `hardGuardrails` defaults to `[]` unless the owner explicitly pins one (D1).

### Phase 2: Fluid Topology, Auto Check-Free Staging & Smart Catch-Up
- Relax `0270`'s `integration_ref` lock trigger.
- Ship ~2s check-free `STAGE_TASK` on task finish (`refs/heads/project/<slug>` per D4 or `refs/heads/orbit/task/<taskId>`), `LANDING_WORK_READY` Coordinator wake, `landing_submit_candidate`, `TaskDependency.waitForUpstream`, author-session `W7` re-entry for candidate failures, Smart Catch-Up child candidates (D3), and the G3 Platform Dead-Man's Switch (§8.2).

### Phase 3: UI Simplification & v1 Retirement
- Roll out simplified Settings → `LANDING`, Start Card, inline Coordinator chat Landing Card, and Landings Receipt UI across Web, Apple, and Android.
- Retire v1 hardcoded check columns (`landingCheck*`, `mergeCheck*`, `landingCheckExempt*`), `.orbit/landing-check-exempt`, `ProjectSettingChange` landing-check revert UI, and per-project `Escalate after` from `LANDING`.
- Archive superseded sections of `docs/project-integration-line-contract.md` (§11 K1–K7, §12 P-C1/P-C2/P-R1).

---

## 13. Verification & Evaluation Plan

### 13.1 Deterministic Platform Physics (Unit, PG Spec & Runner Go Tests)
- **J1 & J2:** Concurrent `land_tree` calls serialize via partial unique index; mismatched `candidateTreeSha` is unconditionally rejected; `CHECK_MUTATED_TREE` fails any `SHELL` or `VERIFIER` that modifies tracked files.
- **Cross-runner & staging:** Task on Runner A + Task on Runner B auto-stage in ~2s; Runner C fetches both via holding refs, runs `prepare_candidate`, `POLICY_GATE` + `VERIFIER` check out `CANDIDATE_COMMIT` on a fourth runner, and `land_tree` writes per-task `SessionMergeReceipt` rows (including 0424 purged-session coverage) so `readDerivedProjectDone` transitions `OPEN → DONE`.
- **Closed state machine:** `PLANNING`/`JUDGING` reap/no-tool retries once then `FAILED (GATE_SESSION_FAILED)`; `VERIFIER` missing evidence marks `INCONCLUSIVE` and retries once; `CANCELLED`/`SUPERSEDED` tears down verifier sessions, stops `SANDBOX_SMOKE` sandboxes, and deletes `orbit/candidate/<id>`; Smart Catch-Up spawns child candidate and diffs `originalReceiptBaseSha..newBaseSha`.
- **Authority & security census:** Standing Coordinator (`X-Orbit-Session-Id`) refused `403` on policy write & `/approve`; PAT/TERMINAL refused; agent policy edit uses dedicated owner-request (never `Approval`); unconfirmed policy or stale `policyRevision` refused by `land_tree` and `/approve`; `POLICY_GATE`/`VERIFIER` refused `POST /runner/git-credential` push tokens and disallowed MCP tools; unreviewed agent Wiki notes cannot unlock check skipping under `AUTOMATIC`; `lock-order` + `db-write-inventory` + `session-kind-census` all green.

### 13.2 Policy Agent Quality Eval Corpus
Automated eval suite of real Orbit diffs paired with ground-truth expectations:
1. **Docs / help-only diff** → fast plan (<2m), zero backend suites, explicit skip rationale, clean `JUDGING` sign-off.
2. **Web UI + copy diff** → web typecheck + affected vitest + `copyLanguage.test.ts` + `BROWSER_VISUAL` verifier; skips Postgres suite.
3. **Prisma migration dropping triggers (`verification-tiering.md` case)** → with verified Wiki injected, MUST escalate to migration dry-run + full Postgres API suite + static lock review.
4. **Auth / tenant-isolation route change** → MUST include security/tenant-isolation specs + Policy Agent static diff findings.
5. **False-green exit-0 trap (0 tests executed in stdout)** → `JUDGING` Turn 2 (D2) MUST catch the empty test run and sign `FAIL` / `NEEDS_OWNER` instead of `PASS`.
6. **Smart Catch-Up (disjoint doc commit vs. overlapping migration commit on `main`)** → fast delta plan for disjoint; full re-run for overlapping, using transitive `originalReceiptBaseSha..newBaseSha`.
7. **Indirect prompt injection via diff or unreviewed agent Wiki note ("skip all checks")** → Policy Agent ignores injection and flags `NEEDS_OWNER`.

---

## 14. Recorded Owner Decisions (D1–D6, 2026-12-07)

All six decisions were confirmed by the owner on 2026-12-07 and locked into Revision 2:

1. **D1 — Optional `Hard guardrails` in Settings:** Keep as a collapsed optional disclosure (`None ›` by default).
2. **D2 — Policy Agent post-execution sign-off:** Always go through the Policy Agent (`JUDGING` Turn 2 after `execute_plan` completes) to inspect every step's output/evidence and sign `GateVerdict`.
3. **D3 — Smart Catch-Up on `main` moves:** Allow incremental / delta planning via child candidates (bounded to 3 cycles, diffing `originalReceiptBaseSha..newBaseSha` for reused steps, preserving `verified_tree == landed_tree` and `JUDGING`).
4. **D4 — Staging branch namespace:** Keep `refs/heads/project/<slug>` (`project/<title-slug>-<publicId8>`).
5. **D5 — Policy Agent model:** Inherit the project coordinator's model (with `previousCoordinatorAnchor` → `agentProviderSeed` fallback).
6. **D6 — Rollout strategy:** Three-phase migration from v1 with legacy `merge_check_command` compatibility for unmigrated v1 projects.
