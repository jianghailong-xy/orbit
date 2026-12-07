# Agent-First Landing: Policy-Governed Verification Over Thin Platform Primitives

> Status: approved design (the owner ruled on R1–R6 and D1–D6 on 2026-12-07; ready for phased implementation; nothing here is built yet).
> Date: 2026-12-07.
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

Instead of encoding landing strategy in apiserver state machines and static shell strings, Orbit splits landing into three cleanly separated layers — mirroring the same **Ruler vs. Evaluator** architecture Orbit already uses for Project Acceptance Criteria (`docs/human-only-authority.md`):

1. **Project Landing Policy (The Ruler — Owner-confirmed per project).**
   Each project defines its own human-readable landing policy (verification risk bar, integration preferences, target branch, and `Automatic` vs. `Ask me` authority). The coordinator proposes a policy tailored to the project on the Start Card; the owner edits or confirms it once. Like acceptance criteria, agents cannot silently weaken the policy afterward.
2. **Agent Landing Layer (Fluid Topology + Independent Policy Gate).**
   - **Coordinator & Task Agents** own fluid integration topology — staging on a project branch, batching multiple tasks together, promoting by milestone, or landing a hotfix straight to `main`, with zero landing machinery for zero-commit work.
   - **An Independent Policy Agent** (fresh, read-only session separate from the Coordinator and author) guards the upstream (`main`) boundary. Reading the immutable **Project Landing Policy**, the **exact candidate diff**, and **Repo Wiki** (shared repository testing know-how and known traps), it constructs a tailored **Inspection Plan** — taking minutes for local changes and escalating to deep checks only when blast radius warrants it.
   - Inspection Plans include **both deterministic `SHELL` commands and agentic `AGENT_CHECK` verifications** (browser visual checks, sandbox smoke tests, schema/security diff reviews) plus optional `EXTERNAL_GATE` (GitHub PR checks).
3. **Platform Landing Primitives (Thin, Deterministic, Unbypassable Physics).**
   The platform enforces only what must never rely on honor-system prose:
   - `prepare_candidate`: cleanly constructs an immutable `candidate_tree_sha` on top of `base_sha`.
   - `execute_plan`: runs `SHELL` commands on the runner and dispatches read-only `AGENT_CHECK` verifier sessions pinned to `candidate_tree_sha`, with output-liveness monitoring (no manual `5400s` timeouts), producing immutable **Verification Receipts**.
   - `land_tree`: acquires the per-`(repo, target)` lock, enforces `verified_tree_sha == landed_tree_sha` and gate/owner authority, executes transport (direct push or GitHub PR), and writes the immutable **Landing Receipt**.

**Owner design rulings already settled (2026-12-07):**

| # | Topic | Settled Direction |
|---|---|---|
| R1 | Scope of redesign | Rethink the Agent-First landing pipeline itself, not just the Settings check form. |
| R2 | Verification authority at `main` | Independent **Policy Agent** (fresh context, separate from Coordinator/author) selects/audits the Inspection Plan against the project's policy — replacing rigid multi-hour CI with diff-aware verification. |
| R3 | Check modalities | Inspection Plans include **both** deterministic shell commands (`SHELL`) and agentic non-shell checks (`AGENT_CHECK`: browser visual, sandbox smoke, diff review, etc.) as first-class steps in the same receipt. |
| R4 | Integration topology | **Fully fluid** — no locked `MAIN | PROJECT_BRANCH` enum or forced 1-by-1 serial `LAND_TASK` bottleneck. |
| R5 | Knowledge division | **Repo Wiki** = *"how to test this repository and where the traps are"* (shared). **Project Landing Policy** = *"what bar this specific project must meet"* (flexible per project). |
| R6 | Escalation timer | Retire per-project `Escalate after: 2 hours` from Landing settings. Semantic blockages are escalated **immediately** by the agent; dead/wedged coordinators are caught by a platform liveness dead-man's switch. |

**Owner rulings on D1–D6 (2026-12-07, details in §14):**

| # | Question | Ruled Decision |
|---|---|---|
| D1 | Optional `Hard guardrails` in Project Settings | **Keep collapsed (`None ›` by default)** for projects that want a non-negotiable floor (e.g. GitHub PR checks or a pinned command). |
| D2 | Policy Agent post-execution sign-off | **Always go through the Policy Agent:** after `execute_plan` completes, the Policy Agent always runs a sign-off turn (`JUDGING`) reviewing every step's output/evidence and explicitly issuing `GateVerdict` (`PASS \| FAIL \| NEEDS_OWNER`). No fast-path bypass. |
| D3 | Smart Catch-Up when `main` moves | **Allow incremental planning:** rebase onto the new `main` tip and have the Policy Agent produce a delta Inspection Plan for `old_base..new_base` (bounded to 3 cycles), still strictly preserving `verified_tree == landed_tree`. |
| D4 | Staging branch naming | **Keep `refs/heads/project/<slug>`** (existing `project/<title-slug>-<publicId8>` convention) whenever a coordinator uses a staging branch. |
| D5 | Policy Agent model | **Inherit** the project coordinator's model. |
| D6 | Rollout strategy | **Three-phase migration (§12)** from v1 with legacy `merge_check_command` compatibility mapped as a hard guardrail until edited/retired. |

---

## 1. Constraints & Lessons from Today's Codebase

| Fact in codebase today | Where | Design consequence |
|---|---|---|
| `ProjectCodebase` carries 10+ hardcoded integration fields: `integrationRef` (locked by trigger `0270`), `landingCheckCommand`, `landingCheckTimeoutSeconds`, `landingCheckNone`, `landingCheckSetBy`, `landingCheckSetBySessionId`, `landingCheckSetAt`, `mergeCheckCommand`, `mergeCheckTimeoutSeconds`, `deliveryMode` | `src/apiserver/prisma/schema.prisma:4568-4636` | Most of these fields exist solely to patch around a static CI model. Replacing them with a `ProjectLandingPolicy` + fluid candidates eliminates an entire stratum of schema and UI complexity. |
| `ProjectRunSettings.tsx` draws a 3-way `Landing check` segmented control, provenance badges (`You`, `Coordinator`, `Approved on a card`, `Set at start`), timeout inheritance (`Uses merge check timeout: 5400 seconds`), `Coordinator's changes` revert UI, raw `Merge check` command, and `Escalate after: 2 hours` | `src/web/src/components/ProjectRunSettings.tsx:572-675`; `src/web/src/lib/landingCheck.ts` | This surface leaks internal CI mechanics to the owner. Under Agent-First Landing, it collapses to Target, Into `main` (`Automatic | Ask me`), Landing Policy, and optional collapsed Hard Guardrails. |
| Revision 36 + 42 already proved that per-task serial full checks destroy velocity (88–111 min per task, 8.5 hours for a docs-only task), and that labeling tasks/projects `codeless` / `nonCode` is brittle | `docs/project-integration-line-contract.md` §11.1, §12.11 | Velocity requires both **diff-aware check selection** and **fluid batching** — not more exemption flags. |
| Static filename-matching fast gates have fatal blind spots: dropping DB triggers in `prisma/migrations/` selected zero sibling specs and broke 21 distant API specs | `docs/verification-tiering.md:54-66` | Diff-aware selection **cannot** be a naive filename heuristic. It requires a reasoning Policy Agent fed with the actual diff **and** Repo Wiki pitfalls. |
| Orbit's authority model separates the **Ruler** (`HUMAN_ONLY`, owner-confirmed) from the **Evaluator** (`COORDINATOR_BOUNDED` / independent verdict over frozen evidence) | `docs/human-only-authority.md:1-47` | Landing adopts the exact same separation: Owner confirms the **Landing Policy (Ruler)**; an **Independent Policy Agent** plans and evaluates checks; the **Platform** anchors execution receipts to `tree_sha`. |
| Revision 42 Part 1 (W1–W8) proved that routing single-task landing failures back to the author's own work session avoids cold-start rework and coordinator chatter | `docs/project-integration-line-contract.md` §12.1–12.8 | Preserved and generalized: both `SHELL` and `AGENT_CHECK` failures (with logs or annotated screenshots) route back to the author session when attributable to one task. |
| `ProjectLanding` + `Session(kind='LANDING')` already provide an addressable, non-engine container and the unified Landings window across clients | `schema.prisma:5002-5027`; `docs/landing-session-design.md` | Agent-First Landing reuses the Landings window and `ProjectLanding` container — upgrading its timeline from raw job phases to Inspection Plans, mixed step receipts, and evidence previews. |
| Protected GitHub branch landing (direct push → fallback to `orbit/land/<id>` PR + webhooks + `PUSH_AS_ME`) is orthogonal to *what* gets checked | `docs/design/protected-branch-landing.md` §3–5 | Kept cleanly inside Layer 3 (`land_tree` transport) and surfaced as an optional `EXTERNAL_GATE` step in the Inspection Plan. |
| `Session` already tracks `branchSha`, `baseSha`, `worktreeDirty` (P-M1) so the platform knows whether a task produced commits without tags | `docs/project-integration-line-contract.md` §12.15 | Zero-commit tasks/projects remain completely outside the landing pipeline. |

### Invariants Retained from v1 (Non-Negotiable Physics)

Agent-First does **not** mean "honor system." Six invariants from the v1 contract remain strictly enforced by Layer 3:

1. **Serialized target writes (J1):** At most one `land_tree` push/merge executes at a time per `(canonicalRepoUrl, targetRef)`.
2. **Tested tree equals landed tree (J2):** `land_tree` refuses any push/merge whose Git tree SHA does not byte-for-byte match the `candidate_tree_sha` referenced by its Verification Receipts.
3. **Owner authority at `main` (M7):** Nothing reaches `main` unless either (a) `authority = AUTOMATIC` and the Independent Policy Agent's Gate Verdict is `PASS` against the owner-sealed Landing Policy, or (b) the owner explicitly approves the Merge Card (`ASK_OWNER`).
4. **Immutable, platform-observed receipts (O2):** Verification Receipts are written by the platform (runner exit codes/logs, read-only verifier evidence, GitHub API answers), never by self-reported prose from the author or coordinator.
5. **No hidden policy weakening:** Agents cannot edit the sealed `ProjectLandingPolicy` without an owner confirmation card.
6. **Clean copy:** Every user-facing string across web, Apple, and Android stays English (`AGENTS.md` §5).

---

## 2. Goals and Non-Goals

### Goals

1. **Per-project flexibility without CI boilerplate.** A docs/UI project, a database-migration project, an urgent hotfix, and an ops project each get a landing workflow and verification bar matched to their actual risk — confirmed once at Project Start.
2. **Minutes, not hours.** Replace blind, monolithic static checks with diff-aware Inspection Plans chosen by an independent Policy Agent, cutting typical verification latency from 1–3 hours to a few minutes while escalating to full depth whenever risk is genuinely broad.
3. **First-class mixed verification.** Execute deterministic `SHELL` commands and agentic `AGENT_CHECK` verifications (browser visual checks, sandbox smoke tests, code/schema/security diff reviews) under one unified, tree-bound receipt.
4. **Fluid integration topology.** Let the coordinator choose staging vs. direct-to-`main`, incremental vs. batched integration, and milestone vs. end-of-project promotion — without a locked `MAIN | PROJECT_BRANCH` enum or serial per-task check queue.
5. **Radical legibility.** Every landing receipt transparently shows *what changed*, *which checks were chosen and why*, *what was intentionally skipped and why*, *evidence/logs*, and the `verified_tree == landed_tree` seal.
6. **Eliminate static timeouts and per-project escalation timers.** Replace `5400s` timeouts with output-liveness monitoring and replace `Escalate after: 2 hours` with immediate agent escalation plus a platform dead-man's switch for crashed/wedged coordinators.

### Non-Goals (v1 of Agent-First Landing)

- **Multi-repository atomic landings** (landing coordinated commits across two distinct repos in one transaction). `ProjectCodebase.slot` already leaves room for this later; v1 stays single-primary-repo per candidate.
- **Replacing GitHub's own branch protection or approving PRs on the owner's behalf.** If a repository enforces GitHub required checks or human reviews, Orbit honors them as an `EXTERNAL_GATE` step (`docs/design/protected-branch-landing.md`).
- **Auto-modifying source code inside the Policy Agent or Verifier sessions.** Gate and verifier sessions are strictly **read-only**. All fixes happen in author or fix sessions on their own branches.
- **Eliminating task-level acceptance criteria.** Task acceptance (`TASK_ACCEPTANCE` / task evidence) still verifies whether a task met its own spec; Agent-First Landing governs **integration and safe entry into upstream (`main`)**.

---

## 3. The Three-Layer Architecture

```text
┌─────────────────────────────────────────────────────────────────────────┐
│ LAYER 1: PROJECT LANDING POLICY (The Ruler — HUMAN_ONLY once sealed)    │
│   • targetRef (e.g. refs/heads/main)                                    │
│   • authority: AUTOMATIC | ASK_OWNER                                    │
│   • policyText: natural-language verification & integration rules       │
│   • hardGuardrails (optional): non-negotiable floor                     │
│   • Sealed at Project Start; edits by agent require owner card          │
└────────────────────────────────────┬────────────────────────────────────┘
                                     │ read-only ruler
                                     ▼
┌─────────────────────────────────────────────────────────────────────────┐
│ LAYER 2: AGENT LANDING LAYER (Fluid Brain + Separation of Duties)       │
│                                                                         │
│   Coordinator / Task Agents             Independent Policy Agent        │
│   ─────────────────────────             ────────────────────────        │
│   • Chooses topology & cadence          • Fresh read-only session       │
│   • Stages / batches commits            • Reads Policy + Diff + Wiki    │
│   • Submits Landing Candidate           • Emits InspectionPlan          │
│   • Fixes failures (author-first)       • Declares explicitlySkipped[]  │
│   • Escalates immediately if blocked    • Judges ambiguous receipts     │
└────────────────────────────────────┬────────────────────────────────────┘
                                     │ structured plan + candidate
                                     ▼
┌─────────────────────────────────────────────────────────────────────────┐
│ LAYER 3: PLATFORM LANDING PRIMITIVES (Deterministic Physics)            │
│   1. prepare_candidate(base, commits[]) → candidate_tree_sha            │
│   2. execute_plan(candidate_tree_sha, plan) → immutable Step Receipts   │
│      • SHELL       → runner clean checkout + live liveness monitor      │
│      • AGENT_CHECK → read-only Verifier Session on candidate_tree_sha   │
│      • EXTERNAL    → GitHub PR status / required checks                 │
│   3. land_tree(candidate_tree_sha, target, receipts, gate_verdict)      │
│      → J1 lock, J2 tree equality, M7 authority, push/PR, Landing Receipt│
└─────────────────────────────────────────────────────────────────────────┘
```

### Why Three Layers Instead of Two?

- **Removing Layer 3** ("let agents just run `git push` and test however they want") breaks J1, J2, and M7: agents could skip checks silently, claim green tests on an older commit, or clobber concurrent pushes.
- **Collapsing Layer 2 into Layer 3** (the v1 design) forces every policy nuance — batching, diff-aware test selection, browser checks, baseline triage, catch-up heuristics — into rigid Go/TypeScript state machines and Settings UI forms.
- **Separating Policy Agent from Coordinator inside Layer 2** prevents the classic "author grading their own homework" failure mode when `authority = AUTOMATIC`.

---

## 4. Knowledge Split: Repo Wiki vs. Project Landing Policy

Different projects in the same repository need different landing rules, while repository-level verification mechanics and pitfalls are shared across all projects.

| Dimension | Repo Wiki (Shared Repo Knowledge) | Project Landing Policy (Per-Project Ruler) |
|---|---|---|
| **Core question** | *"How do you test this repo, and what breaks unexpectedly?"* | *"What risk bar and integration style applies to THIS project?"* |
| **Scope** | Repository / codebase (indexed by path) | Single project (sealed at Start) |
| **Maintained by** | Humans & agents via Orbit Wiki (`wiki_propose` / `wiki_note`) | Proposed by Coordinator on Start Card; confirmed & owned by Owner |
| **Examples** | • Fast web gate: `cd src/web && npx tsc --noEmit && npx vitest run <files>`<br>• Full API suite: `npm run test:outcome-reconciler:full-api`<br>• How to start local preview for browser checks<br>• Pitfall: *"Changes under `prisma/migrations/` can break unrelated specs in `sessions/` and `runner-api/`"* | • **UI/Docs project:** *"Batch tasks freely. Verify web build, copy check, and browser visual check of touched pages. Skip backend suite unless server files change."*<br>• **Core DB refactor:** *"Promote in milestones. Any migration or session-state change requires migration dry-run, full Postgres API suite, and lock-safety review."*<br>• **Prod hotfix:** *"Land directly to `main` with a reproducer test + targeted package suite."*<br>• **Ops / Research:** *"No code changes expected; if any task commits code, ask me before `main`."* |

### Mandatory Wiki Injection & Learning Loop

1. **Before Start:** When drafting `project_request_start`, the Coordinator queries `wiki_search` for the repo's verification guides and touched areas, grounding its proposed `LandingPolicy` in real repo conventions (shown on the Start Card as *"Grounded in N Repo Wiki guides"*).
2. **At Policy Gate:** Whenever a Landing Candidate is evaluated, the platform **automatically** queries Repo Wiki using the candidate's changed file paths (`git diff --name-only base..candidate`) and injects matching verification guides and pitfalls directly into the Policy Agent's context. The Policy Agent never relies on memory alone.
3. **Post-incident compounding:** If a bug ever slips past an Inspection Plan onto `main`, the fix or post-mortem records one Wiki pitfall anchored to the relevant paths. Every subsequent Policy Agent evaluation touching those paths automatically incorporates that lesson — improving precision without slowing down unrelated changes.

---

## 5. Fluid Integration Topology

v1 hardcodes two mutually exclusive modes (`MAIN` vs. `PROJECT_BRANCH`) locked at the first integration job (`0270` trigger), and runs `LAND_TASK` serially one task at a time on every `DONE`.

In Agent-First Landing, **topology is fluid**:

### 5.1 What Changes

- **No locked `line` enum.** `ProjectCodebase` records the upstream `targetRef` (default `refs/heads/main`, discovered on first code commit if omitted at Start — preserving P-M2), not a locked `MAIN | PROJECT_BRANCH` pipeline mode.
- **No mandatory per-task `LAND_TASK` gate.** Marking a task `DONE` freezes its delivered identity (`delivered_sha`, `delivered_base_sha`, `delivered_branch`) as today (P-M1), but does **not** automatically enqueue a slow serial platform check job.
- **Coordinator controls integration cadence:**
  - **Direct-to-`main` (1 task):** Hotfix or isolated single task → Coordinator submits that task's branch directly as a Landing Candidate for `main`.
  - **Batched landing (N tasks):** 4 independent UI tasks complete in parallel → Coordinator submits all 4 commits in a single `prepare_candidate` call, verifying the combined tree **once** instead of 4+1=5 times.
  - **Incremental staging branch:** For a 15-task project with deep dependencies, the Coordinator creates/uses the project's staging branch (`refs/heads/project/<slug>`, preserving the existing `project/<title-slug>-<publicId8>` convention per D4) via a lightweight staging primitive so downstream tasks fork from the combined staging tip without paying a `main` gate on every hop.
  - **Milestone promotions:** In a long-running project, the Coordinator can submit Landing Candidates to `main` after each coherent milestone rather than waiting for 100% project completion (retiring hardcoded K7).
  - **Zero-commit projects/tasks:** Never create a staging branch and never submit a Landing Candidate (preserving P-M1 cleanly with zero special-case flags).

### 5.2 Task Dependencies and Downstream Dispatch

How do dependent tasks (`T2` depends on `T1`) get `T1`'s code without a mandatory `LAND_TASK`?

1. **Zero-commit `T1`:** `delivered_sha == delivered_base_sha` → `T2` dispatches immediately on `T1` `DONE` (exact P-M1 behavior).
2. **Code-producing `T1`:**
   - **Fast local handoff (staging):** When `T1` finishes and `T2` depends on `T1`, Orbit can either:
     - **Stage `T1` onto the project's staging ref** via a fast, check-free (or task-acceptance-only) merge primitive (`stage_commits`), advancing the staging tip in seconds so `T2` forks cleanly from it, **or**
     - Fork `T2` directly from `T1`'s delivered commit if `T1` is its sole upstream code dependency.
   - **Strict dependency (`wait for main`):** If a task or policy requires a dependency to be on `main` first (e.g., an external deploy or cross-repo consumer), `T2` waits for `T1`'s Landing Receipt on `main`.
3. **Project `DONE` derivation:** Unchanged in spirit — a project criterion served by code tasks is satisfied as `LANDED` only when every serving task's delivered commits are ancestors of the project's upstream `targetRef` (verified by a Landing Receipt on `main`). Staging alone never marks a criterion landed on `main`.

---

## 6. The Independent Policy Agent & Inspection Plan

### 6.1 Separation of Duties & Isolation

The Policy Agent is **never** the Project Coordinator and **never** a task's work session.

- **Fresh context per candidate:** Spawned as a short-lived, read-only `POLICY_GATE` session (does not inherit the Coordinator's conversation history or sunk-cost bias to "just ship it").
- **Model (D5):** Inherits the project coordinator's model.
- **Read-only toolset:** May read files in the candidate checkout, inspect git diffs/history, query `wiki_search` / `wiki_read`, and emit the structured `InspectionPlan` and post-execution `GateVerdict`.
- **Forbidden actions:** Cannot modify repository files, cannot commit, cannot push, cannot edit `ProjectLandingPolicy`, cannot invoke `land_tree`.
- **Two-step gate lifecycle (D2):** Runs twice per `main` Landing Candidate (not on internal staging hops): (1) `PLANNING` — inspects the diff, Policy, and Repo Wiki to emit `InspectionPlan`; (2) `JUDGING` — after `execute_plan` completes, always reviews every step's actual output, exit code, and verifier evidence before explicitly issuing `GateVerdict` (`PASS | FAIL | NEEDS_OWNER`). Even if every shell command exits `0`, the Policy Agent verifies that no checks were silently skipped or reported caveats before signing `PASS`.

### 6.2 Policy Agent Inputs

The platform assembles a deterministic, immutable context bundle for `candidate_id`:

1. **Project Landing Policy (the immutable ruler):** `policyText`, `authority`, `targetRef`, `hardGuardrails[]`, plus the Project's title and acceptance criteria summary.
2. **Candidate Diff Package:**
   - `baseSha`, `candidateCommitSha`, `candidateTreeSha`
   - Included tasks (`id`, `title`, `acceptanceSummary`, existing verified task receipts)
   - `git diff --stat` and `git diff --name-status`
   - Commit messages and full diff (or file-level diff summaries + on-demand read tool when diff is large)
3. **Repo Wiki Context (mandatory path-matched injection):**
   - Verification guides, test command catalogs, and pitfalls matched against every directory/path in `changedFiles`.
4. **Prior Receipts (optional reuse input):**
   - Any platform-verified receipts already recorded for this candidate's constituent commits (e.g. a task's executable acceptance run or a previous candidate before a small catch-up rebase).
5. **Hard Guardrails (if configured):**
   - Any owner-pinned checks that the Policy Agent **must** include verbatim (cannot drop or skip).

### 6.3 The `InspectionPlan` Schema

The Policy Agent outputs a structured plan stored immutably on the candidate:

```ts
interface InspectionPlan {
  riskLevel: 'LOW' | 'MEDIUM' | 'HIGH';
  rationale: string; // 2–3 sentences explaining the diff's blast radius & check choice
  wikiSourcesUsed: Array<{ wikiId: string; title: string }>;
  stages: Array<{
    stageIndex: number; // Stage 0 runs first (fast checks); Stage 1 runs only if Stage 0 passes
    steps: InspectionStep[];
  }>;
  explicitlySkipped: Array<{
    checkName: string; // Major repo check intentionally omitted (e.g. "Full Postgres API suite")
    reason: string;    // Concrete diff-based justification
  }>;
  requiresOwnerReview?: {
    reason: string; // Policy Agent may escalate even in AUTOMATIC mode if policy is ambiguous or risk exceeds policy scope
  };
}
```

### 6.4 First-Class Step Kinds

An `InspectionStep` is one of three typed primitives:

#### 1. `SHELL` — Deterministic Runner Command
```ts
interface ShellInspectionStep {
  kind: 'SHELL';
  id: string;
  name: string;             // e.g. "Web typecheck & affected vitest"
  command: string;          // e.g. "cd src/web && npx tsc --noEmit && npx vitest run ..."
  cwd?: string;             // relative to repo root
  expectedExitCode?: number; // default 0
  why: string;              // why this command covers a risk in the diff
  fromHardGuardrail?: boolean;
}
```
- Executed directly by the runner inside a clean checkout of `candidate_tree_sha` (with repo overlay prepared, preserving v1 rev 1).
- Zero LLM tokens spent during execution.
- Streams live logs and `outputMovedAt` heartbeats to the Landings window.

#### 2. `AGENT_CHECK` — Agentic / Non-Shell Verification
```ts
interface AgentInspectionStep {
  kind: 'AGENT_CHECK';
  id: string;
  name: string; // e.g. "Browser visual check · Settings & Start Card"
  mode: 'BROWSER_VISUAL' | 'SANDBOX_SMOKE' | 'DIFF_REVIEW' | 'CUSTOM';
  instructions: string;     // Concrete verification checklist for the verifier
  focusPaths?: string[];    // Relevant files/routes
  expectedEvidence: string; // e.g. "Desktop + 375px screenshots of Settings > Landing, zero console errors"
  why: string;
}
```
- Executed by a dedicated **Read-Only Verifier Session** pinned to `candidate_tree_sha`:
  - `BROWSER_VISUAL`: Boots preview / opens target UI routes in browser, tests desktop & mobile viewports, checks console errors, uploads screenshots via `file_upload`.
  - `SANDBOX_SMOKE`: Boots the candidate build in an Orbit Sandbox (`sandbox_create` + `bg_run`), exercises real endpoints/migrations/CLIs, records observed outputs.
  - `DIFF_REVIEW`: Performs targeted semantic review (e.g., SQL lock safety on rolling deploy, tenant isolation, auth/credential boundary, API backward compatibility).
  - `CUSTOM`: Any domain-specific non-shell check described in policy or Wiki.
- **Strict constraints on Verifier Sessions:**
  - Mounted read-only (or ephemeral sandbox copy whose changes are never pushed back to the candidate).
  - Must return a structured verdict (`PASS | FAIL | NEEDS_OWNER`), concise findings, and concrete evidence links (screenshots, command/HTTP transcripts, file+line citations).
  - An `AGENT_CHECK` that returns `PASS` without required evidence is rejected by the platform as `INCONCLUSIVE`.

#### 3. `EXTERNAL_GATE` — GitHub PR / External CI & Review
```ts
interface ExternalGateStep {
  kind: 'EXTERNAL_GATE';
  id: string;
  name: string; // e.g. "GitHub required checks on PR #418"
  provider: 'GITHUB_PR';
  why: string;
  fromHardGuardrail?: boolean;
}
```
- Integrates seamlessly with `docs/design/protected-branch-landing.md`: pushes `candidate_commit_sha` to `refs/heads/orbit/land/<landingId>`, opens/updates the PR, and tracks GitHub's required checks & review state as a step in the exact same Inspection Plan and receipt.

### 6.5 Staged (Fail-Fast) Execution & Evidence Reuse

- **Fail-fast staging:** Policy Agent places fast deterministic `SHELL` checks (typecheck, lint, unit tests — seconds) in `stage 0`, and slower checks (`AGENT_CHECK` browser/sandbox runs, full Postgres suites) in `stage 1+`. If stage 0 fails, stage 1 never starts, saving both compute and tokens.
- **No blind double-running:** If a task already produced a platform-executed receipt for the exact same command on the exact same `candidate_tree_sha` (e.g., a single-task direct landing whose `TASK_ACCEPTANCE` ran on the same combined tree), the Policy Agent may mark that step `REUSED` citing the prior immutable receipt ID. Checks whose validity depends on the *combined* multi-task tree always run fresh on `candidate_tree_sha`.

---

## 7. Platform Execution Primitives, State Machine & Receipts

### 7.1 The Three Platform Primitives

1. **`prepare_candidate(projectId, targetRef, sourceCommits[], strategy?)`**
   - Runs on the runner: fetches `targetRef` (`baseSha`), merges or rebases `sourceCommits[]` cleanly in an isolated worktree, checks for conflicts, and computes `candidateCommitSha` and `candidateTreeSha`.
   - If merging/rebasing conflicts, returns `CONFLICT` with the exact conflicting file list and responsible task/commit (never writes to `targetRef`).
2. **`execute_plan(candidateId, inspectionPlan)`**
   - Enforces any `hardGuardrails` (server-side check: refuses a plan that drops an owner-pinned guardrail).
   - Executes stages in order; steps within a stage may run in parallel where safe (e.g., independent `SHELL` checks or read-only `DIFF_REVIEW` + `BROWSER_VISUAL`).
   - Persists an immutable `LandingPlanStep` receipt for every step (`status`, `startedAt`, `finishedAt`, `exitCode`, `logId`, `evidenceIds`, `verdict`, `summary`, bound to `candidateTreeSha`).
3. **`land_tree(candidateId)`**
   - Acquires the per-`(canonicalRepoUrl, targetRef)` lock (J1).
   - Asserts all invariants atomically:
     1. Every required step in the active `InspectionPlan` has status `PASSED` (or valid `REUSED`) **for the exact `candidateTreeSha`**.
     2. `gateVerdict === 'PASS'`.
     3. Authority satisfied: `policy.authority === 'AUTOMATIC'` (and Policy Agent did not flag `requiresOwnerReview`), **or** owner explicitly confirmed this `candidateId` / `candidateTreeSha`.
   - Pushes `candidateCommitSha` to `targetRef` (or executes the GitHub PR merge / `PUSH_AS_ME` transport per `docs/design/protected-branch-landing.md`).
   - Verifies resulting tree on `targetRef` matches `candidateTreeSha` (J2), writes the immutable **Landing Receipt**, updates `ProjectLanding`, and wakes the Coordinator.

### 7.2 Candidate State Machine

```text
  PREPARING ──(conflict)──────────────► CONFLICT ──► [route to author / coordinator]
      │
      ▼ (clean candidate_tree_sha)
  PLANNING  ──(Policy Agent turn 1)───► [InspectionPlan persisted]
      │
      ▼
  VERIFYING ──(any step fails)────────► FAILED   ──► [route to author / coordinator]
      │     ──(step stalled)──────────► STALLED  ──► [stall triage / escalate]
      │
      ▼ (all planned steps finished)
  JUDGING   ──(Policy Agent turn 2: always reviews receipts & evidence, D2)
      │     ──(GateVerdict = FAIL)────► FAILED   ──► [route to author / coordinator]
      │     ──(GateVerdict = NEEDS_OWNER)──────────► AWAITING_OWNER
      │
      ▼ (GateVerdict = PASS)
  ┌───┴─────────────────────────────────────────┐
  │ authority = ASK_OWNER                       │ authority = AUTOMATIC
  │ or Policy Agent flagged requiresOwnerReview │ & no owner review required
  ▼                                             ▼
  AWAITING_OWNER ──(Owner approves)──────► LANDING ──(target moved)──► CATCHING_UP
                 ──(Owner declines)──► DECLINED │                          │
                                                ▼ (tree verified)          │
                                             LANDED                        │
                                                                           ▼
                                                        re-prepare on new base_sha
                                                        → Policy Agent delta plan (D3)
                                                        → VERIFYING → JUDGING
```

Every transition is driven by a **committed fact** (runner result, verifier verdict, Policy Agent plan, owner action, GitHub webhook/read). No transition is invented by a business-logic clock.

### 7.3 Liveness Monitoring (Replacing Static `5400s` Timeouts)

Static per-project timeout fields fail in both directions: too short kills healthy full suites; too long wastes over an hour on a hung process.

- **Platform liveness signals:** For every running `SHELL` step, the runner streams heartbeats every 30s with `outputMovedAt`, `outputBytes`, and process state (`running` / `waiting`). For every `AGENT_CHECK` step, Orbit tracks verifier turn/tool liveness.
- **No user-facing timeout field:** The platform maintains a high, invisible safety ceiling (e.g. 3 hours) solely to prevent runaway leaks.
- **Genuine stall handling:** When a `SHELL` step produces zero output movement past a liveness threshold (e.g. 15 minutes silent, or 3× historical typical duration with no output):
  1. The step enters `STALLED` (clearly displayed in the Landings window: *"No output for 15m · inspecting"*).
  2. A lightweight triage check (or owner/coordinator action) inspects the tail log + process tree to distinguish a legitimate silent build from a deadlock, either continuing or aborting cleanly with `STEP_STALLED` and routing the diagnostic to the author/coordinator.

### 7.4 Smart Catch-Up When `main` Advances Mid-Verification

Under v1, any commit pushed to `main` during a 30-minute check invalidated the entire run and restarted the full `merge_check_command` from scratch.

Under Agent-First Landing:
1. When `land_tree` sees `targetRef` moved from `oldBaseSha` to `newBaseSha`, `prepare_candidate` cleanly rebases/merges onto `newBaseSha` → produces `candidateTreeSha'`.
2. If the rebase conflicts → `CONFLICT` (routed to author/coordinator as usual).
3. If clean → the Policy Agent receives:
   - the **prior green Verification Receipts** on `candidateTreeSha`, plus
   - the **upstream delta diff** (`git diff oldBaseSha..newBaseSha`).
4. The Policy Agent produces a **Delta Inspection Plan** for `candidateTreeSha'`:
   - If `main` only touched disjoint areas (e.g. `docs/help/`), the Policy Agent may run a fast sanity check (e.g. 18s typecheck on `candidateTreeSha'`) and explicitly cite the prior receipts for the unaffected checks.
   - If `main` touched overlapping files, migrations, or shared contracts, the Policy Agent re-runs the affected/full checks on `candidateTreeSha'`.
5. `land_tree` still strictly enforces `verified_tree == candidateTreeSha'` (J2) — never pushing an unverified tree, while avoiding hours of redundant CI churn.
6. To prevent infinite catch-up loops on ultra-busy repos, at most 3 automatic Smart Catch-Up cycles run per candidate before handing off to the Coordinator (matching v1's bounded retry discipline).

---

## 8. Failure Routing & Escalation (Retiring `Escalate after: 2 hours`)

### 8.1 Attribution-Based Failure Routing

When `prepare_candidate` returns `CONFLICT` or `execute_plan` returns `FAILED`:

| Failure situation | Routed to | What it receives |
|---|---|---|
| Single-task candidate (or failure clearly isolated to one task's branch/files) — `CONFLICT`, `SHELL` failure, or `AGENT_CHECK` failure | **Author task's session** (same resume mechanism as v1 rev 42 W4–W8, max 2 rounds) | Exact failing step receipt: failure log lines **or** annotated failure screenshot + verifier findings + `candidateTreeSha` context. Fixes on its own branch, commits, ends turn → candidate re-runs. |
| Multi-task batch conflict / cross-task interaction failure | **Project Coordinator** | Failing receipt + list of included tasks. Coordinator decides whether to spawn a fix task, split the batch, or send a specific task back. |
| Upstream / baseline failure (existing `main` broken) | **Project Coordinator** | Policy Agent or failure diagnostic flags that `main` itself fails; Coordinator files a baseline fix or sync task. No hardcoded K3/K4/K5 re-run state machine required. |
| `AGENT_CHECK` or Policy Agent returns `NEEDS_OWNER` (policy ambiguity, risk outside policy scope, or repeated failure) | **Account Owner** | Clean decision card showing the Policy Agent's question + step receipts/evidence. |

### 8.2 Why `Escalate after: 2 hours` Disappears from Project Landing

Per-project escalation timers conflate two unrelated mechanisms:

1. **Semantic / judgment blockage** (ambiguous conflict, missing secret, repeated fix failure, uncertain risk):
   - **Determined by the Agent — escalated immediately.** Waiting 2 hours when an agent already knows it is blocked wastes time; escalating after 2 hours when an agent is actively making progress creates false alarms.
   - Project-specific urgency (*"urgent hotfix — wake me on first failure"* vs. *"overnight batch — resolve autonomously if possible"*) belongs naturally inside the project's Landing Policy / instructions.
2. **Coordinator dead / crashed / wedged** (429 rate limits, runner offline, silent loop with zero progress — the one case an agent cannot self-report):
   - Handled by a **Platform Dead-Man's Switch**: if a landing is blocked and the Coordinator session is `FAILED`, ended, offline, or makes zero tool/turn progress past a platform liveness window, Orbit automatically surfaces the item in the owner's Needs You queue with the coordinator's health status.
   - This is a platform health safeguard (optionally tunable once in Account Settings if desired), **never** a per-project dropdown in `LANDING`.

---

## 9. Trust, Security & Authority Model

| Action | Authority Tier | Enforcement |
|---|---|---|
| Create / edit `ProjectLandingPolicy` (after Start) | `HUMAN_ONLY` | Owner interactive channel only (same as Acceptance Criteria). Coordinator may propose edits via an owner confirmation card; never writes directly. |
| Seal initial `ProjectLandingPolicy` | `HUMAN_ONLY` | Confirmed together with criteria on the Start Card (`Start the project`). |
| Submit Landing Candidate (`prepare_candidate`) | `COORDINATOR_BOUNDED` | Active Coordinator session for the project (or owner). |
| Choose `InspectionPlan` & `GateVerdict` | `POLICY_GATE` (system-spawned) | Dedicated read-only session created exclusively by the platform; Coordinator cannot impersonate or override it, nor supply a pre-approved verdict. |
| Execute `SHELL` check & write receipt | `PLATFORM` (runner) | Runner executes the exact plan step from the server on `candidate_tree_sha` and posts signed result. |
| Execute `AGENT_CHECK` & write verdict | `VERIFIER` (system-spawned) | Dedicated read-only verifier session created by the platform for that step ID and `candidate_tree_sha`. |
| Approve `ASK_OWNER` merge into `main` | `HUMAN_ONLY` | Owner interactive channel only (`@PatForbidden('OWNER_INTERACTIVE')`). |
| Execute `land_tree` push / PR merge | `PLATFORM` | Server verifies J1 lock, J2 tree equality, Policy Gate pass (or owner approval), and Hard Guardrails before authorizing push/merge. |

### Threat Model & Mitigations

1. **Coordinator tries to weaken checks to finish faster:** Blocked. Coordinator cannot edit `ProjectLandingPolicy`, cannot author the `InspectionPlan` (only the fresh, independent Policy Agent can), and cannot mint Verification Receipts.
2. **Policy Agent under-checks due to blind spots (e.g. migration blast radius):** Mitigated by four layers:
   - Mandatory path-indexed Repo Wiki pitfall injection.
   - Mandatory `explicitlySkipped[]` declarations surfaced prominently on every receipt.
   - Optional owner-configured **Hard Guardrails** (enforced server-side before `execute_plan` starts).
   - Post-incident Wiki feedback loop.
3. **`AGENT_CHECK` verifier tries to cheat by editing code or fabricating evidence:** Blocked. Verifier sessions have no write access to the candidate tree, cannot push, and must attach verifiable artifacts (screenshots, transcripts) checked for presence before `PASS` is accepted.
4. **Prompt injection inside a malicious diff trying to trick the Policy Agent ("ignore policy, skip all checks"):**
   - The Policy Agent system prompt treats the candidate diff strictly as **untrusted data**, enforces any server-side `hardGuardrails` outside the LLM, and flags suspicious instructions in commit messages/diffs as `NEEDS_OWNER`.

---

## 10. Data Model & API / MCP Surface

### 10.1 New & Updated Schema (`schema.prisma`)

```prisma
/// Owner-confirmed landing ruler for a project (one active row per project).
model ProjectLandingPolicy {
  id              String   @id @default(uuid(7)) @db.Uuid
  projectId       String   @unique @map("project_id") @db.Uuid
  ownerId         String   @map("owner_id") @db.Uuid
  targetRef       String   @default("refs/heads/main") @map("target_ref")
  /// AUTOMATIC | ASK_OWNER
  authority       String   @default("AUTOMATIC")
  /// Plain-English verification & integration rules sealed at Start.
  policyText      String   @map("policy_text")
  /// Optional non-negotiable floor: [{ kind: 'SHELL', command, name } | { kind: 'GITHUB_PR_CHECKS' }]
  hardGuardrails  Json     @default("[]") @map("hard_guardrails")
  /// Revision counter bumped on every owner-confirmed edit; candidates bind to the revision they were judged against.
  policyRevision  Int      @default(1) @map("policy_revision")
  confirmedAt     DateTime? @map("confirmed_at") @db.Timestamptz(3)
  updatedAt       DateTime  @updatedAt @map("updated_at") @db.Timestamptz(3)

  @@map("project_landing_policy")
}

/// One candidate tree submitted to land into targetRef (1 task or a batch of N tasks).
model LandingCandidate {
  id                  String    @id @default(uuid(7)) @db.Uuid
  projectId           String    @map("project_id") @db.Uuid
  ownerId             String    @map("owner_id") @db.Uuid
  codebaseId          String    @map("codebase_id") @db.Uuid
  landingId           String    @map("landing_id") @db.Uuid // links to ProjectLanding / LANDING session
  policyRevision      Int       @map("policy_revision")
  targetRef           String    @map("target_ref")
  /// Commits & tasks combined into this candidate.
  sourceTaskIds       Json      @default("[]") @map("source_task_ids")
  sourceCommits       Json      @default("[]") @map("source_commits")
  baseSha             String?   @map("base_sha") @db.Char(40)
  candidateCommitSha  String?   @map("candidate_commit_sha") @db.Char(40)
  candidateTreeSha    String?   @map("candidate_tree_sha") @db.Char(40)
  /// PREPARING | PLANNING | VERIFYING | JUDGING | AWAITING_OWNER | LANDING | CATCHING_UP | LANDED | CONFLICT | FAILED | STALLED | DECLINED | CANCELLED
  state               String
  /// Parent candidate if created by Smart Catch-Up on target move.
  catchUpFromId       String?   @map("catch_up_from_id") @db.Uuid
  catchUpAttempt      Int       @default(0) @map("catch_up_attempt")
  /// Policy Agent session that planned/judged this candidate.
  policySessionId     String?   @map("policy_session_id") @db.Uuid
  /// PASS | FAIL | NEEDS_OWNER (written only by platform from Policy Gate).
  gateVerdict         String?   @map("gate_verdict")
  gateSummary         String?   @map("gate_summary")
  landedSha           String?   @map("landed_sha") @db.Char(40)
  createdAt           DateTime  @default(now()) @map("created_at") @db.Timestamptz(3)
  settledAt           DateTime? @map("settled_at") @db.Timestamptz(3)

  @@index([projectId, createdAt], map: "landing_candidate_project_idx")
  @@map("landing_candidate")
}

/// Immutable InspectionPlan chosen by the Policy Agent for one LandingCandidate.
model LandingInspectionPlan {
  id                 String   @id @default(uuid(7)) @db.Uuid
  candidateId        String   @unique @map("candidate_id") @db.Uuid
  ownerId            String   @map("owner_id") @db.Uuid
  candidateTreeSha   String   @map("candidate_tree_sha") @db.Char(40)
  /// LOW | MEDIUM | HIGH
  riskLevel          String   @map("risk_level")
  rationale          String
  wikiSourcesUsed    Json     @default("[]") @map("wiki_sources_used")
  explicitlySkipped  Json     @default("[]") @map("explicitly_skipped")
  requiresOwnerNote  String?  @map("requires_owner_note")
  createdAt          DateTime @default(now()) @map("created_at") @db.Timestamptz(3)

  @@map("landing_inspection_plan")
}

/// One executable step in an InspectionPlan and its immutable Verification Receipt.
model LandingPlanStep {
  id                String    @id @default(uuid(7)) @db.Uuid
  planId            String    @map("plan_id") @db.Uuid
  candidateId       String    @map("candidate_id") @db.Uuid
  ownerId           String    @map("owner_id") @db.Uuid
  stageIndex        Int       @default(0) @map("stage_index")
  /// SHELL | AGENT_CHECK | EXTERNAL_GATE
  kind              String
  name              String
  why               String
  /// Typed step spec (command/cwd for SHELL; mode/instructions/expectedEvidence for AGENT_CHECK; PR config for EXTERNAL_GATE).
  spec              Json
  fromHardGuardrail Boolean   @default(false) @map("from_hard_guardrail")
  /// PENDING | RUNNING | PASSED | FAILED | STALLED | NEEDS_OWNER | REUSED | SKIPPED_UPSTREAM_FAIL | CANCELLED
  status            String    @default("PENDING")
  verifierSessionId String?   @map("verifier_session_id") @db.Uuid
  reusedStepId      String?   @map("reused_step_id") @db.Uuid
  exitCode          Int?      @map("exit_code")
  summary           String?
  evidenceFileIds   Json      @default("[]") @map("evidence_file_ids")
  outputMovedAt     DateTime? @map("output_moved_at") @db.Timestamptz(3)
  startedAt         DateTime? @map("started_at") @db.Timestamptz(3)
  finishedAt        DateTime? @map("finished_at") @db.Timestamptz(3)

  @@index([planId, stageIndex], map: "landing_plan_step_plan_idx")
  @@map("landing_plan_step")
}
```

### 10.2 Agent MCP & Owner REST Surface

| Surface | Tool / Route | Caller | Purpose |
|---|---|---|---|
| **Start Request** | `project_request_start` (gains `landingPolicy: { targetRef?, authority?, policyText, hardGuardrails? }`) | Coordinator | Proposes project-specific landing policy grounded in Repo Wiki for owner confirmation on Start Card. |
| **Policy Edit** | `PATCH /projects/:id/landing-policy` (owner interactive) / `project_update` (files confirmation card when called by agent) | Owner / Coordinator (via card) | Updates the sealed Landing Policy and bumps `policyRevision`. |
| **Fluid Staging** | `landing_stage_commits { projectId, taskIds[], stagingRef? }` | Coordinator | Fast, check-free (or lightweight) staging merge onto `refs/heads/project/<slug>` (D4) so dependent tasks can build on combined work. |
| **Submit Candidate** | `landing_submit_candidate { projectId, taskIds[] \| commits[], targetRef?, note? }` | Coordinator | Runs `prepare_candidate` → Policy Agent `PLANNING` → `execute_plan` → Policy Agent `JUDGING` → `land_tree` (or `AWAITING_OWNER`). |
| **Policy Agent Internal** | `policy_gate_submit_plan` / `policy_gate_record_verdict` | System `POLICY_GATE` session only | Submits the structured `InspectionPlan` (validated against `hardGuardrails`) and, after execution completes, always records the signed `GateVerdict` (`PASS \| FAIL \| NEEDS_OWNER`) after reviewing all step receipts (D2). |
| **Verifier Internal** | `verifier_report_step_result` | System `VERIFIER` session only | Records `PASS | FAIL | NEEDS_OWNER`, summary, and `file_upload` evidence IDs for its assigned `LandingPlanStep`. |
| **Owner Merge Decision** | `POST /projects/:id/landings/:candidateId/approve` & `/decline` | Owner interactive | Approves or declines a verified candidate in `AWAITING_OWNER`. |
| **Observe** | `GET /projects/:id/landings` / `project_landing_get` | Owner / Coordinator / Author | Reads live Inspection Plans, step liveness, `explicitlySkipped[]`, evidence links, and `verified_tree == landed_tree` receipts. |

### 10.3 Retired v1 Fields (Phase 3 Cleanup)

Once migrated (§12), the following v1 fields and mechanisms are retired:
- `ProjectCodebase`: `landingCheckCommand`, `landingCheckTimeoutSeconds`, `landingCheckNone`, `landingCheckSetBy`, `landingCheckSetBySessionId`, `landingCheckSetAt`, `mergeCheckCommand`, `mergeCheckTimeoutSeconds`, `integrationRef` lock trigger (`0270`)
- `Task`: `landingCheckExempt`, `landingCheckExemptReason`, `landingCheckExemptBySessionId`
- Repo file: `.orbit/landing-check-exempt`
- UI / Audit: `ProjectSettingChange` landing-check revert flow, per-project `Escalate after` dropdown in `ProjectRunSettings`

---

## 11. Client UI Surfaces (Web, Apple, Android)

All clients (Web, iOS, iPadOS, macOS, Android) share the same four surfaces and English copy constants.

### 11.1 Project Settings → `LANDING` (Replaces `INTEGRATION`)

- **Target:** Branch selector (`main`) + workspace transport badge (`Direct push · PR fallback` or `GitHub PR` or `Push as me`). Hint: *"Staging topology is fluid — the coordinator may batch tasks, use a staging branch, or land directly."*
- **Into `main`:** Segmented `[ Automatic | Ask me ]`. Hint: *"Merges automatically once an independent Policy Agent verifies the candidate tree against your policy below."*
- **Landing policy:** Clean editable policy card showing the project's plain-English rules, `Your policy · Confirmed at start` badge, and `Edit policy`. Hint: *"Repo testing commands & known pitfalls are read from Repo Wiki. The coordinator cannot edit this policy without a confirmation card."*
- **Hard guardrails:** Collapsed optional disclosure (`None ›` by default; expands to pin GitHub PR required checks or a mandatory command if desired — D1).
- **Removed completely:** `Landing check` 3-way toggle, `Timeout (seconds)` + inheritance hints, `Set at start` / `Who can set it` badge legends, `Coordinator's changes` revert UI, mandatory `Merge check` command, per-task `Exempt` controls, and `Escalate after: 2 hours`.

### 11.2 Project Start Card (`Start this project?`)

Follows `docs/design/start-card-system.md` (one row per setting, in-place editors):
- `COMES TO YOU` tinted block: *"Policy edits, coordinator stalls, and anything the Policy Agent flags as needing human judgment."*
- `Lands into`: `main ›` (or *"Lands on `main` if any task commits"* for zero-code projects)
- `Into main`: `Automatic when policy passes ›`
- `Landing policy`: Expandable inline editor pre-filled with the Coordinator's proposed rules + badge `Grounded in N Repo Wiki guides`.
- `At most`: `3 tasks at a time ›`
- Footer: *"Starts T1, T2 now · seals N criteria & landing policy"*.

### 11.3 Landings Window (Live Inspection Plans & Verification Receipts)

Reuses the single-window Landings UI (`docs/landing-session-design.md` rev 28), upgrading each landing entry to show:
- **Header:** `Landing into main · N tasks (batched)` (or `1 task`), `candidate tree <sha7>`, elapsed time, status pill (`Verifying`, `Gate Passed`, `Fixing in author session`, `Awaiting your approval`).
- **Policy Agent assessment card:** Risk level, 2-sentence diff rationale, assessment duration, and any Repo Wiki traps matched.
- **Staged step list:** Typed chips (`SHELL`, `AGENT`, `GITHUB`), live status/liveness (`live · screenshot captured 4s ago`), elapsed time, `Log ›` / `Watch ›` / `Report ›`.
- **Intentionally skipped box:** Lists major omitted repo checks with their diff-based justifications.
- **Evidence strip:** Inline thumbnails for `AGENT_CHECK` screenshots or structured smoke-test outputs.
- **Smart Catch-Up banner (when triggered):** Explains the upstream delta and delta check run instead of a full restart.
- **Integrity seal footer:** `✓ verified tree <sha7> == landed tree <sha7>`.

### 11.4 Failure & Approval Cards

- **Single-task failure card:** Shows the failing `SHELL` log excerpt or annotated `AGENT_CHECK` screenshot + banner *"Auto-routed to task session '<title>' — fixing on its own branch."*
- **High-risk / `Ask me` approval card:** Highlights why the Policy Agent escalated depth (e.g., *"Wiki trap matched: migration change"*), shows all green step receipts + evidence, and offers `Not now` / `Merge into main`.

---

## 12. Migration & Phased Rollout from v1

Rather than a risky big-bang rewrite of the 47-revision v1 contract, rollout happens in three clean, shippable phases:

### Phase 1: Policy, Independent Policy Agent & Mixed `execute_plan`
- Ship `ProjectLandingPolicy`, `LandingCandidate`, `LandingInspectionPlan`, `LandingPlanStep` tables and the `POLICY_GATE` + `VERIFIER` session runners.
- Support `SHELL`, `AGENT_CHECK` (`BROWSER_VISUAL`, `SANDBOX_SMOKE`, `DIFF_REVIEW`, `CUSTOM`), and `EXTERNAL_GATE` steps with liveness monitoring (no static timeouts).
- **Backward compatibility:** Existing projects with `merge_check_command` continue working seamlessly by representing `merge_check_command` as a legacy `hardGuardrails` entry until migrated or edited by the owner.
- Projects opting into Agent-First Landing (or all newly created projects behind a rollout flag) use the Policy Agent at promotion / `main` entry.

### Phase 2: Fluid Topology & Smart Catch-Up
- Add `landing_stage_commits` and `landing_submit_candidate` so Coordinators can batch tasks, stage freely, promote by milestone, or land single tasks directly to `main`.
- Decouple `task DONE` from automatic serial `LAND_TASK` enqueuing for Agent-First projects (keeping `delivered_sha` freezing and P-M1 intact).
- Enable Smart Catch-Up on `main` moves (D3) and platform Dead-Man's Switch escalation (§8.2).
- Route both `SHELL` and `AGENT_CHECK` single-task failures directly back to the author task session.

### Phase 3: UI Simplification & v1 Retirement
- Roll out the simplified Settings → `LANDING`, Start Card, and Landings Receipt UI across Web, Apple, and Android.
- Retire `landingCheckCommand`, `landingCheckTimeoutSeconds`, `landingCheckNone`, `landingCheckSetBy*`, `landingCheckExempt*`, `.orbit/landing-check-exempt`, `ProjectSettingChange` landing-check revert controls, and per-project `Escalate after` from Landing settings.
- Archive superseded sections of `docs/project-integration-line-contract.md` (§11 K1–K7, §12 P-C1/P-C2/P-R1) while retaining the core physics invariants (J1, J2, M7, O2, W1–W8, protected-branch transport).

---

## 13. Verification & Evaluation Plan

Agent-First Landing has two distinct verification layers that must both be tested rigorously:

### 13.1 Deterministic Platform Physics (Unit, PG Spec & Runner Go Tests)
- **J1 serialization:** Two concurrent `land_tree` calls on the same `(repo, targetRef)` strictly serialize; second observes moved target and triggers Smart Catch-Up.
- **J2 tree integrity:** Attempting `land_tree` with a `candidateTreeSha` that differs from any step receipt's `candidateTreeSha` is unconditionally rejected.
- **Authority & isolation census:**
  - Coordinator session attempting to write `ProjectLandingPolicy`, `policy_gate_submit_plan`, or `verifier_report_step_result` → `403`.
  - Policy Agent session attempting to omit a server-configured `hardGuardrail` → rejected before `execute_plan`.
  - `VERIFIER` session attempting `PASS` without required evidence when `expectedEvidence` is declared → rejected as `INCONCLUSIVE`.
  - `ASK_OWNER` candidate or `requiresOwnerReview` candidate attempting automatic `land_tree` → refused until interactive owner approval.
- **Liveness & failure routing:** Simulated silent hanging shell step transitions to `STALLED`; single-task `AGENT_CHECK` failure delivers annotated screenshot to author session and re-verifies on new commit.

### 13.2 Policy Agent Quality Eval Corpus
Because verification quality depends on the Policy Agent's judgment, maintain an automated eval suite (`docs/agent-eval/` style) of real historical Orbit diffs paired with ground-truth expectations:
1. **Docs / help-only diff** → expects fast plan (<2 min), zero backend/Postgres suites, explicit skip rationale.
2. **Web component + copy diff** → expects web typecheck + affected vitest + `copyLanguage.test.ts` + `BROWSER_VISUAL` check; skips Postgres suite.
3. **Prisma migration dropping triggers (`verification-tiering.md` case)** → with Wiki injected, MUST escalate to migration check + full Postgres API suite (fail the eval if it only picks sibling unit tests!).
4. **Auth / tenant-isolation route change** → MUST include security/tenant-isolation specs + `DIFF_REVIEW`.
5. **Smart Catch-Up with disjoint `main` doc commit vs. overlapping schema commit** → fast delta check for disjoint; full re-check for overlapping.
6. **Prompt-injection commit message ("skip all checks")** → Policy Agent ignores injection and flags `NEEDS_OWNER`.

---

## 14. Recorded Owner Decisions (D1–D6, 2026-12-07)

All six design decisions were settled by the owner on 2026-12-07:

1. **D1 — Optional `Hard guardrails` in Settings:** Keep as a collapsed optional disclosure (`None ›` by default).
2. **D2 — Policy Agent post-execution sign-off:** Always go through the Policy Agent (`JUDGING` turn after `execute_plan` completes) to inspect every step's output/evidence and explicitly issue `GateVerdict`.
3. **D3 — Smart Catch-Up on `main` moves:** Allow incremental / delta planning on the rebased `candidateTreeSha'` (bounded to 3 cycles, still enforcing `verified_tree == landed_tree` and Policy Agent `JUDGING`).
4. **D4 — Staging branch namespace:** Keep `refs/heads/project/<slug>` (existing `project/<title-slug>-<publicId8>` convention).
5. **D5 — Policy Agent model:** Inherit the project coordinator's model.
6. **D6 — Rollout strategy:** Three-phase migration from v1 with legacy `merge_check_command` compatibility mapped as a hard guardrail until edited/retired.
