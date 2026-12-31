# Parallel Multi-Project Landing: FIFO Queue, Conservative Fast-Carry & Durable Approvals (Phase 0 & Phase 1)

> Status: **design locked** (Phase 0 & Phase 1 specification, 2026-12-22; Phase 2 deferred). D1 amended 2026-12-30 by [Hold main](../landing-hold-design.md) (§1.1, §3.12), built behind a switch that is off by default.
>
> Builds on:
>
> - [Agent-First Landing](agent-first-landing.md) (three-layer architecture, Policy Agent rulings R1–R6 and D1–D6, invariants J1, J2, M7, O2, G3)
> - [Agent-First Landing Settling & Owner Reach](../landing-agent-first-design.md) (`ownerApprovalQueuedAt`, `NEEDS_OWNER` coordinator-first handling, `PROMPT_INJECTION` vs. `OWNER_JUDGMENT`, baseline view)
> - [Protected-Branch Landing](protected-branch-landing.md) (`PULL_REQUEST` wait state, `GH006`/`GH013`, `Push as me`)
> - [PostgreSQL Lock Order](../postgres-lock-order.md) and `src/apiserver/src/common/lock-order.ts`
> - [Session Checkout Storage Design](../session-checkout-storage-design.md) (`.orbit/checkout-exclude` sparse rules)
> - [Human-Only Authority](../human-only-authority.md) (`HUMAN_ONLY` enforcement, `X-Orbit-Session-Id` refusal)
>
> Coordinates with:
>
> - Task `35IpqhJif8q5gjl5PFmeJ` (*"Queue an automatic landing PASS when another candidate holds the lane, instead of refusing it"*, completed on branch `orbit/task-queue-an-automatic-landing-pass-whe-e205fb` at commit `1a72c8ef` / migration `2354_landing_candidate_queued_by`).

---

## 0. Summary, Problem Statement & Non-Goals

### 0.1 Executive Summary

Agent-First Landing (`docs/design/agent-first-landing.md`) replaced static multi-hour CI with diff-aware Policy Agent verification over thin deterministic platform primitives (`PREPARE_CANDIDATE`, `LANDING_STEP_SHELL`, `LAND_CANDIDATE`). It works well when one project lands at a time. When `N` Orbit projects develop and land onto the same `main` branch in parallel, however, four coupled bottlenecks turn concurrent landings into an `O(N^2)` livelock and infrastructure amplification loop.

This document specifies **Phase 0** (immediate runner, sandbox, and evidence-access fixes) and **Phase 1** (the parallel multi-project landing queue, conservative `main`-defined disjoint fast-carry, and patch-digest-bound durable owner approvals):

- **Phase 0** removes three immediate throughput blockers without changing landing semantics:
  - **0a:** Reserve `+2` fast-lane concurrency slots in `IntegrationJobRelay#claimOne` for lightweight git control jobs (`STAGE_TASK`, `PREPARE_CANDIDATE`, `LAND_CANDIDATE`, `OBSERVE_LANDING`) so long `LANDING_STEP_SHELL` builds never starve git pushes.
  - **0b:** Make copy-mode sandbox seeding (`src/runner-go/landing_step_sandbox.go`) sparse-aware via `git sparse-checkout check-rules --no-cone` against `.orbit/checkout-exclude` (honoring all `!` re-inclusion rules plus candidate changed paths), disable `git gc --auto` / `maintenance.auto` on seed commits, and validate `landingStepSandboxBaselineRun` `viewDrift` against the filtered base tree SHA.
  - **0c:** Extend `FilesService.readableInSession` (`src/apiserver/src/files/files.service.ts`) so active `POLICY_GATE` and `LANDING_VERIFIER` sessions can fetch `TaskCompletionEvidence` files from their candidate's project and `ProjectLandingPlanStep.evidenceFileIds` (including folder bundles) along their candidate/catch-up lineage, while preserving strict cross-project and cross-tenant isolation.
- **Phase 1** eliminates the `O(N^2)` invalidation storm, head-of-line blocking, and repeated owner re-prompts while preserving every Agent-First physics invariant (**J1**, **J2**, **M7**, **O2**, **G3**, lock order, and §9.1 prompt-injection boundaries):
  - **1a:** First-class FIFO `QUEUED_TO_LAND` state with Non-Blocking Priority Eject (holding `J1` strictly for `<=90s` git-only operations, preserving `queuedToLandAt` across Smart Catch-Up), cross-runner claiming for `REMOTE`-authority `PREPARE_CANDIDATE`/`LAND_CANDIDATE` jobs, and removing both the 3-attempt cliff (`TARGET_MOVED_EXHAUSTED`) and `F1` spend-fuse penalties on clean green catch-ups.
  - **1b:** Narrow amendment to Ruling D2 permitting 0-LLM-turn deterministic fast-carry (`FAST_REBASE_AND_LAND`) **only** via repo-committed `.orbit/landing-scopes.json` read strictly from `baseSha` on `main`, with global invalidators, `OrbitKit` cross-tree dependencies, migration-directory collision detection (`src/apiserver/prisma/migrations/`), byte-identical patch verification, and a platform-attested `FAST_CARRIED` receipt bound to the new root `candidateTreeSha` (`J2`).
  - **1c:** Durable owner `/approve` bound to `candidatePatchDigest` + `approvedPolicyRevision` + `approvedRiskLevel` (carrying automatically on disjoint fast-carry including `NEEDS_OWNER` `OWNER_JUDGMENT` while excluding un-cleared `PROMPT_INJECTION`, and carrying after Turn 2 `JUDGING` on non-disjoint catch-up when all invariants hold), plus English client UI states for `QUEUED_TO_LAND` queue position and `FAST_CARRIED` receipts across Web, Apple, and Android.

### 0.2 Problem Statement

Four concrete failure modes observed in production and grounded in today's codebase drive this design:

1. **`O(N^2)` Invalidation Storm, 3-Attempt Cliff, and `F1` Spend-Fuse Amplification.**
   - When `N` projects finish verification against `main` at `M1`, Candidate 1 lands and advances `main` to `M2`. Candidates `2..N` each hit `TARGET_MOVED` in `landCandidateOnce` (`src/runner-go/integrate_candidate.go`), transition to `SUPERSEDED` via `LandingCandidateService.handleUpstreamMoved` (`src/apiserver/src/projects/landing-candidate.service.ts`), spawn Smart Catch-Up children, and re-run `PREPARE_CANDIDATE` + `POLICY_GATE` Turn 1 (`PLANNING`) + delta `execute_plan` + `POLICY_GATE` Turn 2 (`JUDGING`) — even when Candidate 1 touched a completely unrelated subsystem (e.g., `docs/help/` vs. `src/runner-go/`).
   - Because `MAX_SMART_CATCH_UP_ATTEMPTS = 3` (`src/apiserver/src/projects/landing-candidate.ts`), the 4th concurrent project fails terminally with `TARGET_MOVED_EXHAUSTED` even when every rebase and check is clean and green.
   - When the Coordinator is woken to recover from `TARGET_MOVED_EXHAUSTED` and calls `landing_submit_candidate` again, `CoordinatorConvergenceService` (`src/apiserver/src/projects/coordinator-convergence.service.ts`) counts the new root candidate (`catchUpFromId: null`) and coordinator turns toward the `F1` spend fuse (`ProjectFuseService.afterCandidateSubmitted`), tripping `PROJECT_FUSE_PAUSED` purely from benign queue contention.

2. **`J1` Head-of-Line Blocking, `409` Verdict Refusal, and Single-Runner Pinning.**
   - Partial unique index `project_landing_candidate_landing_serial_key` (`ON project_landing_candidate (serial_key) WHERE state = 'LANDING'`, migration `2230`) enforces `J1`: at most one candidate may hold `LANDING` per `(canonicalRepoUrl, upstreamRef)`.
   - On `origin/main` prior to task `35IpqhJif8q5gjl5PFmeJ`, `PolicyGateService.recordVerdict` (`src/apiserver/src/projects/policy-gate.service.ts`) attempted a direct `JUDGING -> LANDING` write and threw `409 LANDING_J1_SERIAL_CONFLICT` whenever another candidate held `J1`, causing the judging session to end without recording a verdict and fail after two retries as `GATE_SESSION_FAILED`.
   - Even with an interim queue flag (`owner_approval_queued_at` in `2307`, `approval_queued_by` in `2354`), two structural problems remain: (a) any candidate that must re-run delta checks or wait on GitHub PR checks must never occupy `J1` while waiting, yet ejecting it without preserving its FIFO ticket lets newer arrivals starve it indefinitely; and (b) `claimOne` (`src/apiserver/src/runner-api/integration-job-relay.ts`) joins `project_integration_job.session_id` to `workspace_machine.runner_id`, pinning `PREPARE_CANDIDATE` and `LAND_CANDIDATE` to the coordinator session's single runner even under `REMOTE` authority. If that runner is offline or drained, the `J1` lane stalls while sibling runners for the same repo sit idle.

3. **Monorepo Cross-Tree Invalidation Hazards.**
   - Naive path-prefix disjointness is unsound in the Orbit monorepo:
     - Global build/schema/contract paths (`src/apiserver/prisma/**`, `package*.json`, `tsconfig*.json`, `scripts/**`, `contracts/**`, `.orbit/**`) can break distant packages (`docs/verification-tiering.md`).
     - Apple client tests in `src/macos/OrbitKit/Tests/OrbitKitTests/` directly read source and fixture files across trees — including `src/web/src/**` (e.g., `RunnerPageCopyParityTests.swift`, `SettingsFromConversationCopyParityTests.swift`, `SharedFolderNoticeCopyParityTests.swift`), `src/shared/src/**` (e.g., `ApprovalRememberParityTests.swift`), `docs/mocks/**` (e.g., `MachineSetupCopyParityTests.swift`, `SessionDisplayTests.swift`), and `docs/evidence/**` (e.g., `AntigravityGoogleClientTests.swift`).
     - Concurrent additions inside `src/apiserver/prisma/migrations/` with distinct directory names (e.g., two parallel projects adding sibling migration folders or overlapping triggers/constraints) have disjoint file paths in `git diff --name-only` yet collide semantically on migration ordering and schema state.

4. **Runner Slot Starvation, Full-Tree Sandbox Seeding, and Blocked Gate/Verifier `file_fetch`.**
   - `claimOne` enforces one shared concurrency cap across all job kinds (`MANAGED_RUNNER_MAX_CONCURRENT_INTEGRATION_JOBS = 2`, `SELF_HOSTED_MAX_CONCURRENT_INTEGRATION_JOBS = 4` in `src/apiserver/src/projects/project-integration-job.ts`). Two long `LANDING_STEP_SHELL` builds on a managed runner block `STAGE_TASK`, `PREPARE_CANDIDATE`, and `LAND_CANDIDATE` for the entire build duration.
   - `landingStepShellInSandbox` (`src/runner-go/landing_step_sandbox.go`) seeds copy-mode sandboxes via full `git archive --format=tar <sha>`, copying excluded binary/mock fixtures under `docs/mocks/` and `docs/evidence/` (ignoring `.orbit/checkout-exclude`), running `git commit` with `gc.auto` enabled inside gVisor, and checking baseline `viewDrift` against the unfiltered `baseSha^{tree}`.
   - `FilesService.readableInSession` (`src/apiserver/src/files/files.service.ts`) grants read access only to a session's own uploads or `TaskCompletionEvidence` files where `sessionJudgesEvidence(...)` returns true. Active `POLICY_GATE` and `LANDING_VERIFIER` sessions are neither, and verifier step screenshots stored in `ProjectLandingPlanStep.evidenceFileIds` have `evidenceId = null`, causing `404` on `/runner/sessions/:id/files/:fileId` and attachment downloads.

### 0.3 Non-Goals

- **Phase 2 (`os:darwin` Mac runner capability routing in `LANDING_STEP_SHELL`) is intentionally deferred.** Orbit sandboxes will support macOS in the future, making a bespoke Mac runner routing path in `LANDING_STEP_SHELL` unnecessary throwaway plumbing. Mac verification continues using Orbit `delegate` (`needs: ["os:darwin"]` / fallback `orbit-ws05`) until macOS sandboxes arrive.
- **Speculative Merge Train is explicitly rejected** (see Locked Decision D1 below).
- **Multi-repository atomic landings** remain out of scope (one primary `ProjectCodebase` per candidate).
- **Weakening `J2` (`verified_tree == landed_tree`) or `M7` (owner authority)** is explicitly forbidden.
- **LLM-driven or candidate-branch scope narrowing** is explicitly forbidden (§9.1 trust boundary).

---

## 1. Locked Decisions (D1, D2 Amendment, D3)

### 1.1 D1: FIFO `QUEUED_TO_LAND` + Non-Blocking Priority Eject (Reject Speculative Merge Train)

1. **First-class FIFO queue state (`QUEUED_TO_LAND`).**
   - Every landable candidate — whether via `AUTOMATIC` `PASS`, interactive owner `/approve`, or carried durable owner approval — enters `QUEUED_TO_LAND` with a monotonic FIFO ticket `queuedToLandAt = COALESCE(inheritedQueuedToLandAt, now())` and explicit `queuedBy` (`OWNER | AUTOMATIC | INHERITED_OWNER_APPROVAL`).
   - Routing every landable candidate through `QUEUED_TO_LAND` before post-commit `promoteQueueHead(serialKey)` guarantees strict FIFO ordering: a newly arriving candidate can never jump ahead of an older waiting candidate during the gap between a `LANDING` slot releasing and the queue promoter running.

2. **`J1` held strictly for `<=90s` git-only operations.**
   - The `J1` serial lock (`project_landing_candidate_landing_serial_key`, `WHERE state = 'LANDING'`) is acquired **only** for fast, deterministic, git-only operations bounded by a `90s` fast-carry/push operational ceiling:
     - Pushing an unchanged, already-verified candidate whose `baseSha` is still `upstreamRef` (`LAND_CANDIDATE`), or
     - Running strictly disjoint 0-LLM-turn `FAST_REBASE_AND_LAND` (Decision D2 Amendment below).

3. **Non-Blocking Priority Eject.**
   - Whenever the `J1` queue head cannot complete in a `<=90s` git-only step — specifically whenever:
     - `main` moved and **>0 delta verification steps** are required (overlapping scope, global invalidator, migration-directory collision, missing/invalid `.orbit/landing-scopes.json`, policy `fastCarryEligible = false`, rebase conflict, or changed `candidatePatchDigest`), OR
     - Transport enters **`PULL_REQUEST`** (`GH006`/`GH013` branch-protection fallback or `requireGithubPr: true`) to wait on GitHub checks/reviews —
   - the candidate **immediately releases `J1`** (transitioning to `SUPERSEDED` with a Smart Catch-Up child in `PREPARING`, or transitioning to `PULL_REQUEST`). Post-commit `promoteQueueHead(serialKey)` immediately promotes the next `QUEUED_TO_LAND` candidate.
   - **Priority re-entry (anti-starvation):** When a queue-head candidate ejects for Smart Catch-Up, its child candidate inherits the parent's exact `queuedToLandAt` timestamp (never reset to `now()`). Once the child finishes its delta checks and passes Policy Agent Turn 2 `JUDGING`, it re-enters `QUEUED_TO_LAND` with its original `queuedToLandAt` — placing it at **slot #1** ahead of all candidates that arrived while it was catching up.

4. **Why Speculative Merge Train is Rejected.**
   - A Speculative Merge Train builds speculative trees `M + C1 + C2 + ... + Ck` and runs full verification pipelines in parallel on speculative commits. In an Agent-First system with LLM Policy Gates, browser/sandbox verifiers, and owner `/approve` gates, that model has four fatal flaws:
     1. **Spend amplification:** A failure in `C1` invalidates `k-1` in-flight LLM gate sessions, browser verifiers, and cloud sandboxes.
     2. **Cross-project approval contamination (`M7`):** Asking an owner to `/approve` a speculative tree that bundles commits from another project violates project-scoped authority and review legibility.
     3. **Tree-seal ambiguity (`J2`):** If `C1` drops out, `C2`'s verified speculative tree can never be landed.
     4. **Unnecessary complexity:** Conservative disjoint fast-carry resolves the overwhelmingly common case (two projects touching unrelated trees) in `<=90s` with 0 LLM turns and zero speculative waste, while Non-Blocking Priority Eject handles the genuinely overlapping minority cleanly outside `J1`.

#### Amendment to D1 (2026-12-30): a hold decides who may take `J1`

The owner settled [Hold main](../landing-hold-design.md) on 2026-12-30. It amends D1 as follows:

> **Ruling D1 Amendment (Hold main):** The owner may let one landing candidate, together with its catch-up and fast-carry children, hold a target branch while it is checked. Until that hold ends, every other write Orbit makes to that branch waits in line. Afterwards the waiting writes go one at a time, in the order they were asked for.

- **Changed:** FIFO by `queuedToLandAt` (point 1) no longer decides alone who is next. While a branch is held, its holder is first in its own queue and `promoteQueueHead` passes over the others. The line afterwards also contains session merges and pull requests, which never went through `QUEUED_TO_LAND`.
- **Kept, `J1`:** one `LANDING` per `serial_key`, acquired only for the git-only step of point 2 and released by Non-Blocking Priority Eject (point 3). A hold is a separate layer above it: it says whose turn it is to take `J1` and never takes `J1` itself. The holder does not own `J1` while it is checked.
- **Kept, `J2`:** the tested tree is the landed tree. A candidate that is still being checked cannot be let ahead.
- **Kept, point 4:** the speculative merge train stays rejected. Other candidates go on being checked on the real branch, not on a guess of what it will hold.

What the design left open is settled in §3.12.

### 1.2 D2 Amendment: Conservative `main`-Defined Disjoint Fast-Carry (`FAST_REBASE_AND_LAND`)

#### Formal Amendment to `docs/design/agent-first-landing.md` Ruling D2

Ruling D2 (*"Always go through the Policy Agent: mandatory `JUDGING` turn after `execute_plan` completes; no fast-path bypass"*) remains in full force for every initial candidate and every non-disjoint Smart Catch-Up. This design records one narrow, auditable amendment:

> **Ruling D2 Amendment (Platform-Proven Disjoint Fast-Carry):** When a candidate has already passed full Policy Agent verification (Turn 1 `PLANNING`, `execute_plan`, and Turn 2 `JUDGING` signing `PASS`, or owner-approved `NEEDS_OWNER` `OWNER_JUDGMENT`) on `baseSha = M1`, and `upstreamRef` advances `M1 -> M2` before push, the platform may execute **`FAST_REBASE_AND_LAND`** with **0 Policy Agent LLM turns** *if and only if* the platform deterministically proves—using `.orbit/landing-scopes.json` read strictly from `M1` on `main`—that `M1..M2` is strictly disjoint from the candidate's conservative invalidation scope, the rebase onto `M2` is conflict-free with a byte-identical candidate diff, and the platform mints a platform-attested `FAST_CARRIED` receipt bound to the new root `candidateTreeSha` (`J2`).

#### Strict Trust Boundary (§9.1)

- **Read strictly from `baseSha` on `main`:** The runner reads `.orbit/landing-scopes.json` via `git show <baseSha>:.orbit/landing-scopes.json` (never from the working tree of the candidate commit `candidateCommitSha`). Because `.orbit/**` is a mandatory global invalidator, any upstream commit in `M1..M2` that modifies `.orbit/landing-scopes.json` automatically disqualifies fast-carry and routes to Policy Gate Smart Catch-Up.
- **Fail-closed on absence or error:** If `.orbit/landing-scopes.json` does not exist at `baseSha`, fails JSON/schema parsing, or declares an unsupported `version`, fast-carry is unconditionally refused (eject to Smart Catch-Up).
- **Monotonic widening only:** Neither the candidate diff nor the Policy Agent may narrow invalidation scopes. The Policy Agent may only **widen** scope in Turn 1 (`PLANNING`) via `ProjectLandingPlan.fastCarryEligible = false` or `ProjectLandingPlan.extraInvalidationGlobs[]` (which the server passes to `LAND_CANDIDATE` and the runner unions with `.orbit/landing-scopes.json`).
- **Unmapped paths fail closed:** Any changed file path in `M1..C` or `M1..M2` that does not match at least one declared scope in `.orbit/landing-scopes.json` is treated as a global invalidator and disqualifies fast-carry.

#### `.orbit/landing-scopes.json` Schema & Orbit Monorepo Rules

```json
{
  "version": 1,
  "globalInvalidators": [
    "src/apiserver/prisma/**",
    "package*.json",
    "**/package*.json",
    "tsconfig*.json",
    "**/tsconfig*.json",
    "scripts/**",
    "contracts/**",
    ".orbit/**"
  ],
  "collisionDirectories": [
    "src/apiserver/prisma/migrations/"
  ],
  "scopes": [
    {
      "id": "shared",
      "match": ["src/shared/src/**"],
      "dependsOn": []
    },
    {
      "id": "apiserver",
      "match": ["src/apiserver/src/**", "src/apiserver/test/**"],
      "dependsOn": ["shared"]
    },
    {
      "id": "web",
      "match": ["src/web/src/**"],
      "dependsOn": ["shared"]
    },
    {
      "id": "runner-go",
      "match": ["src/runner-go/**"],
      "dependsOn": ["shared"]
    },
    {
      "id": "link-gateway",
      "match": ["src/link-gateway/**"],
      "dependsOn": []
    },
    {
      "id": "orbitkit",
      "match": ["src/macos/OrbitKit/**", "src/macos/OrbitApp/**", "src/ios/**"],
      "dependsOn": [
        "shared",
        "web",
        "docs-mocks",
        "docs-evidence"
      ]
    },
    {
      "id": "android",
      "match": ["src/android/**"],
      "dependsOn": ["shared", "web", "docs-mocks", "docs-evidence"]
    },
    {
      "id": "docs-mocks",
      "match": ["docs/mocks/**"],
      "dependsOn": []
    },
    {
      "id": "docs-evidence",
      "match": ["docs/evidence/**"],
      "dependsOn": []
    },
    {
      "id": "docs-prose",
      "match": ["docs/**", "README.md"],
      "exclude": ["docs/mocks/**", "docs/evidence/**"],
      "dependsOn": []
    }
  ]
}
```

#### Deterministic Disjointness Algorithm (Evaluated in `src/runner-go`)

Given candidate changed paths `P_C = diff_names(M1, C)` and upstream moved paths `P_U = diff_names(M1, M2)`:

1. **Global invalidator check:** If any path in `P_C` OR `P_U` matches `globalInvalidators` (or fails to match any scope in `scopes[]`), **REFUSE** (`FAST_CARRY_GLOBAL_INVALIDATOR` / `FAST_CARRY_UNMAPPED_PATH`).
2. **Migration-directory collision check (`collisionDirectories`):** For every directory prefix `D` in `collisionDirectories` (always including `src/apiserver/prisma/migrations/`), if **both** `P_C` and `P_U` contain any path under `D` (even with completely distinct filenames or migration subfolder names), **REFUSE** (`FAST_CARRY_COLLISION_DIR`).
3. **Policy widening check:** If `plan.fastCarryEligible === false` or any path in `P_U` matches `plan.extraInvalidationGlobs`, **REFUSE** (`FAST_CARRY_POLICY_WIDENED`).
4. **Transitive dependency closure:** Compute `S_C = scopes(P_C)` and `S_U = scopes(P_U)`. Compute the conservative invalidation closure `I(S_C) = S_C ∪ transitive_dependsOn(S_C)`.
   - Example: If `P_C` is under `src/macos/OrbitKit/`, then `I(S_C)` includes `orbitkit`, `shared` (`src/shared/src/**`), `web` (`src/web/src/**`), `docs-mocks` (`docs/mocks/**`), and `docs-evidence` (`docs/evidence/**`). Any upstream move `P_U` in those trees intersects `I(S_C)` and **REFUSES** fast-carry.
   - Example: If `P_C` is under `docs/design/` (`docs-prose`) and `P_U` is under `src/runner-go/` (`runner-go`), then `I(S_C) = {docs-prose}`, `S_U = {runner-go}`, and `I(S_C) ∩ S_U = ∅` — **DISJOINT**.
5. **Direct file-set intersection:** Assert `P_C ∩ P_U = ∅` (belt-and-suspenders check). If `I(S_C) ∩ S_U ≠ ∅` or `P_C ∩ P_U ≠ ∅`, **REFUSE** (`FAST_CARRY_SCOPE_OVERLAP`).
6. **Clean rebase & byte-identical diff check:**
   - Replay `M1..C` onto `M2` in the scratch worktree (yielding `C'` and root tree `T' = C'^{tree}`). Any merge/rebase conflict **REFUSES** (`FAST_CARRY_CONFLICT`).
   - Verify **exact blob equality** on every path `p` in `P_C`: `blob(M2, p) == blob(M1, p)` and `blob(C', p) == blob(C, p)` (including file mode and add/delete status), AND assert `patchDigest(M2..C') == candidatePatchDigest`. Any discrepancy **REFUSES** (`FAST_CARRY_PATCH_DRIFT`).
7. **Synchronous Pre-Push Platform Attestation (`J2` & `O2`) and `<=90s` Budget:**
   - The entire `FAST_REBASE_AND_LAND` operation (fetch `M2`, disjointness check, rebase, diff/blob check, secret scan, attestation RPC, push, read-back verify) runs under a dedicated `90s` wall-clock cap (`fastCarryWallCeiling = 90 * time.Second`). Exceeding it aborts before push and reports `TARGET_MOVED` so `J1` is released immediately.
   - Before pushing `C'` to `upstreamRef`, the runner calls `POST /runner/integration-jobs/:jobId/fast-carry-attest` (fenced by `(leaseOwner, claimGeneration)`, carrying `{ fromBaseSha: M1, toBaseSha: M2, newCandidateCommitSha: C', newCandidateTreeSha: T', patchDigest, proof }`).
   - In **one atomic rank-60 transaction** (holding `J1` continuously with zero release window):
     1. Re-verifies `policy.confirmedAt !== null`, `policyRevision` match, `candidate.candidatePatchDigest === patchDigest`, durable approval / `AUTOMATIC` authority, and `needsOwnerReason !== 'PROMPT_INJECTION'`.
     2. Transitions parent candidate `C` from `LANDING -> SUPERSEDED` (preserving `C`'s `T1` plan and receipts 100% immutable per `J4`/`O2` and freeing the partial unique indexes inside the tx).
     3. Inserts the platform-attested child candidate `C'` (`catchUpFromId = C.id`, `baseSha = M2`, `candidateCommitSha = C'`, `candidateTreeSha = T'`, `state = 'LANDING'`, `fastCarried = true`, `fastCarryFromBaseSha = M1`, `fastCarryProof = proof`, inheriting `queuedToLandAt`, `queuedBy`, and durable approval fields), its `ProjectLandingPlan` (`origin = 'FAST_CARRY_ATTESTED'`, `candidateTreeSha = T'`), and `ProjectLandingPlanStep` rows (`status = 'FAST_CARRIED'`, `reusedStepId = parentStep.id`, `originalReceiptBaseSha = parentStep.originalReceiptBaseSha ?? M1`).
     4. Rebinds the running `LAND_CANDIDATE` job row (`landing_id = C'.landingId`, `upstream_sha = M2`, `source_sha = C'`, `tested_sha = C'`, `tested_tree_sha = T'`) and records the synchronous `PUSH` boundary.
   - Only after attestation returns `200 OK` does the runner execute `secretPushRefusalOf`, push `C'` to `upstreamRef` (or to `refs/heads/orbit/land/<landingId>` for `PULL_REQUEST`, which immediately releases `J1`), and read back `upstreamRef^{tree} == T'`.
   - Result: **`J2` (`plan.candidateTreeSha === candidate.candidateTreeSha === landedTreeSha`) holds literally with zero exceptions**, and `O2` holds because only the platform (runner + server attestation) can mint `FAST_CARRIED` rows.

### 1.3 D3: Durable Owner `/approve` Bound to `candidatePatchDigest` + `approvedPolicyRevision` + `approvedRiskLevel`

Today, `/approve` (`LandingCandidateService.approveCandidate`) binds only to `{ candidateTreeSha, policyRevision }`. Every unrelated `main` move changes `candidateTreeSha`, while `canInheritOwnerApprovalForCatchUp` (`landing-candidate.ts:75-110`) only covers `ASK_OWNER` policies (not `NEEDS_OWNER` `OWNER_JUDGMENT` verdicts) and cannot detect if a conflict resolution silently altered the candidate's own code diff.

#### Canonical `candidatePatchDigest`

Computed deterministically in `src/runner-go/integrate_candidate.go` during `PREPARE_CANDIDATE` (and re-verified during `FAST_REBASE_AND_LAND`):

1. Enumerate candidate-touched paths via `git diff --name-only --no-renames -z <baseSha> <candidateCommitSha>`, sorted lexicographically by UTF-8 byte order.
2. Stream `git diff --no-color --no-ext-diff --full-index --binary --no-renames --unified=0 <baseSha> <candidateCommitSha>` into SHA-256 prefixed with `orbit-patch-digest:v1\n`, normalizing hunk headers `@@ -a,b +c,d @@.*` to `@@` so pure line-number shifts from unrelated `main` edits elsewhere in a file do not break the digest, while preserving exact file paths, file modes (`old mode`/`new mode`), binary payloads, and every `+`/`-` content line byte-for-byte.
3. Persist the 64-char hex digest on `project_landing_candidate.candidate_patch_digest` when `PREPARE_CANDIDATE` settles `READY`.

#### Binding at Interactive `/approve`

- `POST /projects/:id/landings/:candidateId/approve` continues enforcing `@PatForbidden('OWNER_INTERACTIVE')`, refusing any `X-Orbit-Session-Id` (`refuseLandingCandidateActingSession`), and requiring client CAS `{ candidateTreeSha, policyRevision }` so the owner approves the exact tree they inspected.
- In the same rank-60 transaction, the server persists the durable approval binding on the candidate:
  - `approved_patch_digest = candidate.candidatePatchDigest`
  - `approved_policy_revision = policy.policyRevision`
  - `approved_risk_level = plan.riskLevel`
  - `approved_at = now`, `approved_by_user_id = ownerId`
  - `approved_gate_verdict = candidate.gateVerdict` (`PASS | NEEDS_OWNER`)
  - `approved_needs_owner_reason = candidate.needsOwnerReason` (`OWNER_JUDGMENT | null`)
- The server refuses to persist a carryable durable approval if `candidate.needsOwnerReason === 'PROMPT_INJECTION'` (an owner may still explicitly merge a `COMPLETE` prompt-injection candidate once on its exact `candidateTreeSha`, but that decision NEVER carries to any catch-up or fast-carry descendant).

#### Carry-Over Rules

| Path | Condition to Carry Owner Approval Automatically | If Any Condition Fails |
| --- | --- | --- |
| **Disjoint Fast-Carry (`FAST_REBASE_AND_LAND`, 0 LLM turns)** | All of:<br>1. Ancestor holds durable approval (`approved_at IS NOT NULL`)<br>2. `approved_needs_owner_reason !== 'PROMPT_INJECTION'` (explicitly **includes** `PASS` under `ASK_OWNER` **and** owner-approved `NEEDS_OWNER` `OWNER_JUDGMENT`)<br>3. `policy.confirmedAt !== null` and `policy.policyRevision === approvedPolicyRevision`<br>4. Disjointness proof succeeds AND `patchDigest(M2..C') === approvedPatchDigest` | Abort fast-carry before push → eject to Smart Catch-Up outside `J1` (or return to `AWAITING_OWNER` if policy changed). |
| **Non-Disjoint Smart Catch-Up (after Turn 2 `JUDGING`)** | All of:<br>1. Ancestor holds durable approval (`approved_at IS NOT NULL`)<br>2. `approved_needs_owner_reason !== 'PROMPT_INJECTION'` AND child `needsOwnerReason !== 'PROMPT_INJECTION'`<br>3. `policy.confirmedAt !== null` and `child.policyRevision === approvedPolicyRevision === policy.policyRevision`<br>4. `child.candidatePatchDigest === approvedPatchDigest` (any conflict-resolution edit to candidate hunks invalidates carry-over!)<br>5. `riskLevelRank(childPlan.riskLevel) <= riskLevelRank(approvedRiskLevel)` (`LOW < MEDIUM < HIGH`)<br>6. `childPlan.requiresOwnerNote === null` (no new owner-review flag raised) and Turn 2 `JUDGING` signed `PASS` (or repeated `NEEDS_OWNER` `OWNER_JUDGMENT` only when ancestor was already approved for `OWNER_JUDGMENT` with identical patch & risk ceiling) | Transition child to `AWAITING_OWNER` (`M7`) for fresh interactive owner confirmation. |

---

## 2. Phase 0 Specifications (Immediate Infrastructure & Access Fixes)

Phase 0 lands independently of Phase 1 schema changes and delivers immediate stability gains for multi-project workloads.

### 2.1 Phase 0a: Fast-Lane `+2` Concurrency Slots for Git Control Jobs in `claimOne`

**Files:** `src/apiserver/src/projects/project-integration-job.ts`, `src/apiserver/src/runner-api/integration-job-relay.ts`.

**Current bottleneck:** `claimOne` (`integration-job-relay.ts:1040-1056`) enforces a single cap across all `project_integration_job` rows (`MANAGED_RUNNER_MAX_CONCURRENT_INTEGRATION_JOBS = 2`, `SELF_HOSTED_MAX_CONCURRENT_INTEGRATION_JOBS = 4`). Two concurrent `LANDING_STEP_SHELL` builds fill a managed runner and block `STAGE_TASK`, `PREPARE_CANDIDATE`, `LAND_CANDIDATE`, and `OBSERVE_LANDING`.

**Specification:**

1. Define in `project-integration-job.ts`:
   - `FAST_LANE_INTEGRATION_JOB_KINDS = ['STAGE_TASK', 'PREPARE_CANDIDATE', 'LAND_CANDIDATE', 'OBSERVE_LANDING'] as const`
   - `FAST_LANE_EXTRA_CONCURRENT_INTEGRATION_JOBS = 2`
   - Keep `normalCap` unchanged: `2` on managed runners (`managed_runner` table), `GREATEST(2, LEAST(COALESCE(r.max_concurrent, 4), 4))` on self-hosted runners.
2. Update `claimOne` concurrency gate (still one autocommit `FOR UPDATE OF c SKIP LOCKED` statement, zero new locks):
   - Compute two active-job counts for `active.runner_id = runnerId AND active.state = 'RUNNING' AND active.heartbeat_at >= staleBefore`:
     - `active_heavy`: count where `active.kind NOT IN ('STAGE_TASK', 'PREPARE_CANDIDATE', 'LAND_CANDIDATE', 'OBSERVE_LANDING')`
     - `active_total`: count of all active integration jobs on `runnerId`
   - Admission predicate per candidate job `c`:
     - **Fast-lane job (`c.kind IN FAST_LANE_INTEGRATION_JOB_KINDS`):** allowed when `active_total < normalCap + 2` (equivalently, even when `active_heavy == normalCap`, `+2` dedicated fast-lane slots remain immediately claimable).
     - **Heavy job (`c.kind NOT IN FAST_LANE_INTEGRATION_JOB_KINDS`):** allowed when `active_heavy < normalCap` AND `active_total < normalCap + 2` (so heavy `LANDING_STEP_SHELL` jobs can never consume the `+2` reserved fast-lane slots, nor exceed `normalCap`).
3. **Scheduling priority in `claimOne`:**
   - Order `candidate` CTE by:

     ```sql
     ORDER BY
       CASE WHEN c."kind" IN ('LAND_CANDIDATE', 'PREPARE_CANDIDATE', 'STAGE_TASK', 'OBSERVE_LANDING')
            THEN 0 ELSE 1 END ASC,
       c."created_at" ASC,
       c."id" ASC
     ```

   - `claimObservation` (`integration-job-relay.ts:1299`) applies the same fast-lane ceiling (`active_total < normalCap + 2`) so `OBSERVE_LANDING` shares the fast-lane budget without starving or oversubscribing the runner.
   - In `dispatchIntegrationJobs`, preserve `INTEGRATION_JOBS_PER_HEARTBEAT` bounds while allowing up to `+2` fast-lane claims in the same heartbeat cycle when heavy slots are full.

### 2.2 Phase 0b: Sparse-Aware Sandbox Seeding, Filtered Baseline `viewDrift`, and Disabling `git gc --auto`

**Files:** `src/runner-go/landing_step_sandbox.go`, `src/runner-go/checkout_storage.go`, `src/runner-go/sparse_checkout.go`.

**Current bottleneck:** `gitArchiveOf` (`landing_step_sandbox.go:290-300`) tars the entire commit tree, copying gigabytes of excluded mocks/evidence fixtures despite `.orbit/checkout-exclude` (35 `!` re-inclusion rules); `landingStepSeedScript` commits without disabling `gc.auto`; and `landingStepSandboxBaselineRun` compares `git write-tree` against the unfiltered `baseSha^{tree}` SHA.

**Specification:**

1. **Sparse-aware filtered tree construction (`filteredSandboxTreeSha`):**
   - Read `.orbit/checkout-exclude` strictly from `<targetSha>` (`git show <targetSha>:.orbit/checkout-exclude`). If absent or empty, fall back to full `<targetSha>^{tree}` (identical to current behavior).
   - List all tracked paths in `<targetSha>` via `git ls-tree -r -z --name-only <targetSha>`.
   - Filter paths using existing `sparseCheckoutKeeps(repoRoot, declared, paths)` (`src/runner-go/checkout_storage.go:341-370`), which executes:

     ```text
     git -C <repoRoot> sparse-checkout check-rules --no-cone --rules-file <tmp> -z
     ```

     with `sparseCheckoutPatterns(declared)` (`src/runner-go/sparse_checkout.go`). This natively honors every `!` re-inclusion pattern (all 35 entries in `.orbit/checkout-exclude`, including nested directories and individual files) with exact Git semantics.
   - **Candidate-changed path union:** When `baseSha` and `candidateCommitSha` are known, enumerate `git diff --name-only -z <baseSha> <candidateCommitSha>` and union every changed path that exists in `<targetSha>` into the kept set, guaranteeing that a candidate touching an excluded path (e.g., a new mock or evidence fixture) is always seeded into `/work` and present in the baseline view if it existed at `baseSha`.
   - **Temporary-index tree materialization (avoids `ARG_MAX` limits):**
     - Create a temporary index file (`GIT_INDEX_FILE=<tmp>`), run `git read-tree <targetSha>`, compute the excluded path complement, remove excluded paths via `git update-index --force-remove --stdin -z`, and run `git write-tree` to obtain `filteredTreeSha`.
     - Stream `git archive --format=tar <filteredTreeSha>` into the sandbox via `copyLandingStepTree`.
2. **Disable `git gc --auto` and `maintenance.auto` on seed commits:**
   - Update `landingStepSeedScript` in `src/runner-go/landing_step_sandbox.go`:

     ```sh
     set -e
     git init -q .
     git config gc.auto 0
     git config maintenance.auto false
     git add -A -f .
     git -c gc.auto=0 -c maintenance.auto=false -c user.name=orbit -c user.email=orbit@localhost -c commit.gpgsign=false commit -q --no-verify --allow-empty -m "landing candidate"
     git rev-parse HEAD
     ```

   - Apply the same `-c gc.auto=0 -c maintenance.auto=false` flags in `landingStepBaselineStageScript` so staging the base tree never triggers auto-GC inside gVisor.
3. **Filtered baseline `viewDrift` validation:**
   - In `landingStepSandboxBaselineRun`, compute `filteredBaseTreeSha` using the exact same `.orbit/checkout-exclude` rules + candidate-changed path union (intersected with paths present in `baseSha`).
   - Seed `/work.baseline` using `git archive --format=tar <filteredBaseTreeSha>`.
   - Compare `viewDrift`'s `git write-tree` output against `filteredBaseTreeSha` (rather than the unfiltered `baseSha^{tree}`), eliminating false `NOT_COMPARABLE` errors while preserving strict tamper detection on every seeded file.

### 2.3 Phase 0c: `FilesService.readableInSession` for `POLICY_GATE` and `LANDING_VERIFIER`

**Files:** `src/apiserver/src/files/files.service.ts`, `src/apiserver/src/runner-api/runner-files.controller.ts`, `src/apiserver/src/runner-api/runner-api.controller.ts`.

**Current bottleneck:** `FilesService.readableInSession` (`files.service.ts:784-800`) returns `{ id: fileId, ownerId }` only when `attachment.evidenceId !== null` AND `sessionJudgesEvidence(...)` returns true. Neither `POLICY_GATE` nor `LANDING_VERIFIER` satisfies `sessionJudgesEvidence`, and verifier step screenshots in `ProjectLandingPlanStep.evidenceFileIds` are plain `file_upload` rows with `evidenceId = null`.

**Specification:**

1. Extend `FilesService.readableInSession(session, fileId)` (preserving its return contract: `{ id: fileId, ownerId }` when authorized, else `{ id: fileId, sessionId: session.id }` so unauthorized IDs uniformly return `404` with zero cross-tenant or cross-project existence leaks):
   - Fetch `{ openedBy }` for `session.id` (scoped by `ownerId`, `deletedAt: null`) if not already supplied by the caller.
   - Keep the existing `sessionJudgesEvidence` branch intact for task-evidence judges.
   - When `openedBy === 'POLICY_GATE'` or `openedBy === 'LANDING_VERIFIER'`:
     1. Resolve the session's active landing candidate binding under `ownerId`:
        - For `POLICY_GATE`: `project_landing_candidate` where `policy_session_id = session.id AND owner_id = ownerId`.
        - For `LANDING_VERIFIER`: `project_landing_plan_step` where `verifier_session_id = session.id AND owner_id = ownerId` -> its `project_landing_candidate`.
        - If no candidate is bound (e.g., orphaned session), fall through to `{ id: fileId, sessionId: session.id }`.
     2. Load the requested attachment row `{ id, ownerId, evidenceId, fileBundleId }` under `ownerId`. If absent, fall through.
     3. **Grant Branch A — Project Task Completion Evidence:** If `attachment.evidenceId !== null` (or its parent bundle manifest has `evidenceId !== null`), look up `TaskCompletionEvidence` (`ownerId`) -> `Task` (`id = evidence.taskId, ownerId, projectId = candidate.projectId`). If it belongs to the candidate's project, return `{ id: fileId, ownerId }`.
     4. **Grant Branch B — Landing Plan Step Evidence (`evidenceId === null` supported):** Walk the candidate's `catchUpFromId` lineage within `(ownerId, candidate.projectId)` (bounded by `MAX_TOTAL_CATCH_UP_LINEAGE`, cycle-safe set) and check whether `fileId` OR `attachment.fileBundleId` is listed in `ProjectLandingPlanStep.evidenceFileIds` of any step belonging to that lineage. If matched, return `{ id: fileId, ownerId }`.
2. **Write/pin restriction:** `POST /runner/sessions/:id/files/:fileId/pin` (`runner-files.controller.ts:78`) must remain restricted to the uploading session's own files (or sessions that own the file) — `POLICY_GATE` and `LANDING_VERIFIER` are read-only and should not mutate pin state on other sessions' attachments.
3. **Tenant & project isolation census:** Update `src/apiserver/src/auth/tenant-isolation-runner-cases.ts` and add a PG spec asserting `200` on project task evidence + step screenshots/bundles (`evidenceId = null`) and `404` on unrelated same-project session files, other-project files, and other-tenant files.

---

## 3. Phase 1 Specifications

### 3.1 Coordination with Task `35IpqhJif8q5gjl5PFmeJ`

Task `35IpqhJif8q5gjl5PFmeJ` (*"Queue an automatic landing PASS when another candidate holds the lane, instead of refusing it"*) shipped on branch `orbit/task-queue-an-automatic-landing-pass-whe-e205fb` (commits `6318fba9`, `aad4f10f`, `1a72c8ef`, not yet merged into `origin/main` `6c41d99c53`) as an immediate bug fix for `409 LANDING_J1_SERIAL_CONFLICT`:

- It reused `owner_approval_queued_at` (migration `2307`) on `state = 'AWAITING_OWNER'` and added migration `2354_landing_candidate_queued_by` (`approval_queued_by IN ('OWNER', 'AUTOMATIC', 'INHERITED_OWNER_APPROVAL')`) so `promoteQueuedApprovals` enforces that only an `OWNER`-queued row may land as an owner approval, while `landing-candidate-dto.ts` maps non-owner queued rows to DTO `state: 'LANDING', landingQueued: true`.

**Phase 1a integration contract:**

1. Before cutting Phase 1a's SQL migration, check whether `2354_landing_candidate_queued_by` has landed on `origin/main` and inspect all `origin/*` refs for the highest migration prefix so no prefix collision occurs.
2. Phase 1a **supersedes** the `AWAITING_OWNER + owner_approval_queued_at` overloading with the dedicated `QUEUED_TO_LAND` state, `queued_to_land_at`, and `queued_by` columns:
   - In Phase 1a's migration, backfill any live `state = 'AWAITING_OWNER' AND owner_approval_queued_at IS NOT NULL` rows into `state = 'QUEUED_TO_LAND'`, setting `queued_to_land_at = owner_approval_queued_at` and `queued_by = COALESCE(approval_queued_by, 'OWNER')` (matching `2354`'s safety invariant: rows with unknown origin from older binaries during rolling deploy are never auto-landed as owner approvals).
   - Preserve `2354`'s core authority rule verbatim: `promoteQueueHead` checks `queued_by` and calls `landTreePreconditionFailure` with the **exact matching authority mode** (`OWNER` → `OWNER_APPROVE` / durable approval; `AUTOMATIC` → `AUTOMATIC`; `INHERITED_OWNER_APPROVAL` → durable approval carry-over); a candidate whose authority no longer qualifies NEVER falls through to another authority mode.

### 3.2 Schema & Migration Outline

Migration prefix is assigned at implementation time strictly above the highest prefix across all `origin/*` refs (above `2335` on `origin/main` and `2354` on task `35IpqhJif8q5gjl5PFmeJ`). All new CHECK constraints on large/live tables follow Orbit's two-step lock-safe pattern (`ADD CONSTRAINT ... NOT VALID`, then `VALIDATE CONSTRAINT`), and all new history user/session/candidate references remain **FK-free** so Trash purge never collides with `project_landing_candidate_terminal_guard` (`J4`).

#### `project_landing_candidate` Changes

```sql
-- 1. Widen state CHECK to include QUEUED_TO_LAND (lock-safe NOT VALID + VALIDATE)
ALTER TABLE "project_landing_candidate"
  DROP CONSTRAINT IF EXISTS "project_landing_candidate_state_chk",
  ADD CONSTRAINT "project_landing_candidate_state_chk" CHECK ("state" IN (
    'PREPARING', 'PLANNING', 'VERIFYING', 'JUDGING', 'AWAITING_OWNER',
    'QUEUED_TO_LAND', 'LANDING', 'PULL_REQUEST',
    'LANDED', 'CONFLICT', 'FAILED', 'DECLINED', 'CANCELLED', 'SUPERSEDED'
  )) NOT VALID;
ALTER TABLE "project_landing_candidate"
  VALIDATE CONSTRAINT "project_landing_candidate_state_chk";

-- 2. FIFO queue ticket + authority origin + patch digest + durable approval + fast-carry provenance
ALTER TABLE "project_landing_candidate"
  ADD COLUMN IF NOT EXISTS "queued_to_land_at"               TIMESTAMPTZ(3),
  ADD COLUMN IF NOT EXISTS "queued_by"                       TEXT,
  ADD COLUMN IF NOT EXISTS "candidate_patch_digest"          CHAR(64),
  ADD COLUMN IF NOT EXISTS "approved_patch_digest"           CHAR(64),
  ADD COLUMN IF NOT EXISTS "approved_policy_revision"        INTEGER,
  ADD COLUMN IF NOT EXISTS "approved_risk_level"             TEXT,
  ADD COLUMN IF NOT EXISTS "approved_at"                     TIMESTAMPTZ(3),
  ADD COLUMN IF NOT EXISTS "approved_by_user_id"             UUID,
  ADD COLUMN IF NOT EXISTS "approved_gate_verdict"           TEXT,
  ADD COLUMN IF NOT EXISTS "approved_needs_owner_reason"     TEXT,
  ADD COLUMN IF NOT EXISTS "fast_carried"                    BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS "fast_carry_from_base_sha"        CHAR(40),
  ADD COLUMN IF NOT EXISTS "fast_carry_proof"                JSONB,
  ADD COLUMN IF NOT EXISTS "non_clean_catch_up_count"        INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "project_landing_candidate"
  ADD CONSTRAINT "project_landing_candidate_queued_by_chk"
    CHECK ("queued_by" IS NULL OR "queued_by" IN ('OWNER', 'AUTOMATIC', 'INHERITED_OWNER_APPROVAL')) NOT VALID,
  ADD CONSTRAINT "project_landing_candidate_approved_risk_chk"
    CHECK ("approved_risk_level" IS NULL OR "approved_risk_level" IN ('LOW', 'MEDIUM', 'HIGH')) NOT VALID,
  ADD CONSTRAINT "project_landing_candidate_approved_verdict_chk"
    CHECK ("approved_gate_verdict" IS NULL OR "approved_gate_verdict" IN ('PASS', 'NEEDS_OWNER')) NOT VALID,
  ADD CONSTRAINT "project_landing_candidate_approved_reason_chk"
    CHECK ("approved_needs_owner_reason" IS NULL OR "approved_needs_owner_reason" = 'OWNER_JUDGMENT') NOT VALID,
  ADD CONSTRAINT "project_landing_candidate_non_clean_catchup_chk"
    CHECK ("non_clean_catch_up_count" >= 0) NOT VALID;

-- Validate each constraint after creation.

-- 3. Update single-active-candidate partial unique index (migration 2274) to include QUEUED_TO_LAND
--    (J1 index `project_landing_candidate_landing_serial_key` stays strictly WHERE state = 'LANDING')
CREATE UNIQUE INDEX "project_landing_candidate_active_serial_key_v2"
  ON "project_landing_candidate" ("project_id", "serial_key")
  WHERE "state" IN (
    'PREPARING', 'PLANNING', 'VERIFYING', 'JUDGING', 'AWAITING_OWNER',
    'QUEUED_TO_LAND', 'LANDING', 'PULL_REQUEST'
  );
DROP INDEX IF EXISTS "project_landing_candidate_active_serial_key";
ALTER INDEX "project_landing_candidate_active_serial_key_v2"
  RENAME TO "project_landing_candidate_active_serial_key";

-- 4. FIFO queue ordering index for O(log Q) promotion and read-derived queuePosition
CREATE INDEX IF NOT EXISTS "project_landing_candidate_queue_fifo_idx"
  ON "project_landing_candidate" ("serial_key", "queued_to_land_at", "id")
  WHERE "state" = 'QUEUED_TO_LAND';
```

#### `project_landing_plan` & `project_landing_plan_step` Changes

```sql
ALTER TABLE "project_landing_plan"
  ADD COLUMN IF NOT EXISTS "origin"                   TEXT    NOT NULL DEFAULT 'POLICY_GATE',
  ADD COLUMN IF NOT EXISTS "fast_carry_eligible"      BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS "extra_invalidation_globs" JSONB   NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE "project_landing_plan"
  ADD CONSTRAINT "project_landing_plan_origin_chk"
    CHECK ("origin" IN ('POLICY_GATE', 'FAST_CARRY_ATTESTED')) NOT VALID;
ALTER TABLE "project_landing_plan"
  VALIDATE CONSTRAINT "project_landing_plan_origin_chk";

-- Widen project_landing_plan_step_status_chk (2307) to add FAST_CARRIED
ALTER TABLE "project_landing_plan_step"
  DROP CONSTRAINT IF EXISTS "project_landing_plan_step_status_chk",
  ADD CONSTRAINT "project_landing_plan_step_status_chk" CHECK ("status" IN (
    'PENDING', 'RUNNING', 'PASSED', 'FAILED', 'INCONCLUSIVE',
    'NEEDS_OWNER', 'REUSED', 'FAST_CARRIED', 'SKIPPED_UPSTREAM_FAIL',
    'CANCELLED', 'PREEXISTING', 'AMENDED'
  )) NOT VALID;
ALTER TABLE "project_landing_plan_step"
  VALIDATE CONSTRAINT "project_landing_plan_step_status_chk";
```

#### `project_integration_job` Addition for Cross-Runner Claiming

```sql
-- Records the workDir selected by the claiming runner on REMOTE PREPARE_CANDIDATE / LAND_CANDIDATE
-- so J-T3a silent-claim redelivery hands out the exact same checkout without assuming session's runner.
ALTER TABLE "project_integration_job"
  ADD COLUMN IF NOT EXISTS "claimed_work_dir" TEXT;
```

### 3.3 Closed State Machine (Phase 1)

```text
  PREPARING ──(conflict)──────────────────────► CONFLICT   ──► [route to author / coordinator]
      │     ──(cancel / supersede)────────────► CANCELLED / SUPERSEDED
      ▼ (candidateCommitSha + candidatePatchDigest recorded)
  PLANNING  ──(Policy Agent Turn 1)───────────► [InspectionPlan persisted; may widen scope only]
      │     ──(fail/reap/no-tool ×2)──────────► FAILED (GATE_SESSION_FAILED)
      ▼
  VERIFYING ──(any step FAILED)───────────────► FAILED     ──► [route to author / coordinator]
      │     ──(step INCONCLUSIVE ×2)──────────► JUDGING
      ▼ (all planned steps finished)
  JUDGING   ──(Policy Agent Turn 2 — mandatory for initial & non-disjoint catch-up)
      │     ──(GateVerdict = FAIL)────────────► FAILED
      │     ──(GateVerdict = NEEDS_OWNER)─────► AWAITING_OWNER
      │     ──(PASS, requires owner review)───► AWAITING_OWNER
      │     ──(PASS, AUTOMATIC or durable approval carries)
      │                                        │
      │                                        ▼ (stamp queuedToLandAt = COALESCE(inherited, now))
  AWAITING_OWNER ──(Owner /approve CAS; ──► QUEUED_TO_LAND ◄─── [FIFO by (queuedToLandAt, id)]
      │             persists patchDigest,      │   │
      │             policyRev, riskLevel)      │   ├──(policyRev bumped / authority invalid)──► AWAITING_OWNER / FAILED
      │     ──(Owner /decline)──► DECLINED     │   └──(cancel / supersede)──► CANCELLED / SUPERSEDED
      │                                        ▼ (post-commit promoteQueueHead: J1 free, FOR UPDATE SKIP LOCKED)
      │                                     LANDING [J1 lock held <= 90s git-only]
      │                                        │
      │  ┌─────────────────────────────────────┼──────────────────────────────────────────────┐
      │  │                                     │                                              │
      │  ▼ (base == M1 unchanged, direct push) ▼ (base M1->M2, strictly disjoint)            ▼ (base M1->M2, non-disjoint /
      │  LANDED ◄─────────────────────── FAST_REBASE_AND_LAND (0 LLM turns)                   global invalidator / migration
      │    ▲                               • rebase onto M2, assert patchDigest               collision / conflict / >90s)
      │    │                               • atomic tx: parent SUPERSEDED,                    NON-BLOCKING PRIORITY EJECT:
      │    │                                 FAST_CARRIED child takes J1 (T')                 • parent -> SUPERSEDED (J1 freed!)
      │    │                               • push C' & verify main^{tree}==T'                 • child -> PREPARING inheriting
      │    │                                 (or -> PULL_REQUEST releasing J1)                  original queuedToLandAt (slot #1)
      │    │                                                                                  • next QUEUED_TO_LAND promotes now!
      │    │
      │    └────(PR merged, J-T15)──── PULL_REQUEST ◄──(GH006/GH013 or requireGithubPr; releases J1 immediately!)
      │                                      └──(PR base moved)──► SUPERSEDED -> child PREPARING (preserves queuedToLandAt)
```

#### Transition Table Updates (`src/apiserver/src/projects/landing-candidate.ts`)

- `JUDGING`: `['VERIFYING', 'AWAITING_OWNER', 'QUEUED_TO_LAND', 'FAILED', 'CANCELLED', 'SUPERSEDED']`
- `AWAITING_OWNER`: `['QUEUED_TO_LAND', 'DECLINED', 'FAILED', 'CANCELLED', 'SUPERSEDED']`
- `QUEUED_TO_LAND`: `['LANDING', 'AWAITING_OWNER', 'FAILED', 'CANCELLED', 'SUPERSEDED']`
- `LANDING`: `['PULL_REQUEST', 'LANDED', 'FAILED', 'CANCELLED', 'SUPERSEDED']`
- `LANDABLE_STEP_STATUSES`: `new Set(['PASSED', 'REUSED', 'FAST_CARRIED', 'PREEXISTING'])`
- `LIVE_CANDIDATE_STATES` (`src/apiserver/src/projects/in-flight-job-states.ts`): add `'QUEUED_TO_LAND'` so all 15+ existing readers (`readDoneState`, `readProjectPanorama`, `readProjectListAttention`, `owner-decision-signal.ts`, `project-done-request.ts`, `project-integration-line.ts`, `project-open-item.service.ts`) treat `QUEUED_TO_LAND` as an active, non-terminal, non-owner-blocking landing candidate.

### 3.4 Cross-Runner Claiming for `REMOTE` `PREPARE_CANDIDATE` and `LAND_CANDIDATE`

**Files:** `src/apiserver/src/runner-api/integration-job-relay.ts`, `src/apiserver/src/projects/landing-observation.ts` (shared repo-checkout matching helper), `src/apiserver/src/projects/landing-candidate.service.ts`.

**Why safe:** Under `cb.ref_authority = 'REMOTE'`, `PREPARE_CANDIDATE` fetches `upstreamRef` + remote holding/staging refs (`refs/heads/orbit/task/<id>`, `refs/heads/project/<slug>`) and pushes `refs/heads/orbit/candidate/<id>`; `LAND_CANDIDATE` fetches `upstreamRef` + `refs/heads/orbit/candidate/<id>` and pushes `upstreamRef` (or `refs/heads/orbit/land/<landingId>`). Neither job reads any uncommitted local worktree state from the coordinator's host.

**Specification:**

1. **Runner eligibility in `claimOne`:**
   - Join `project_codebase cb ON cb.id = c.codebase_id` and `LEFT JOIN session s ON s.id = c.session_id` + `LEFT JOIN workspace_machine wm ON wm.id = sessionWorkspaceMachineIdSql(s)`.
   - For **`cb.ref_authority = 'RUNNER_LOCAL'`** OR any job kind other than `PREPARE_CANDIDATE` / `LAND_CANDIDATE` (e.g., `STAGE_TASK`, `LAND_TASK`, `LANDING_STEP_SHELL`): keep exact existing pinning (`wm.runner_id = runnerId`).
   - For **`c.kind IN ('PREPARE_CANDIDATE', 'LAND_CANDIDATE') AND cb.ref_authority = 'REMOTE'`**:
     - Allow `runnerId` to claim if `wm.runner_id = runnerId` **OR** `runnerId` belongs to `c.owner_id` and has an active, non-abandoned `workspace_machine` checkout whose normalized `canonical_repo_url` matches `cb.canonical_repo_url` (reusing the lateral checkout-selection pattern of `observationWorkspaceSql` in `landing-observation.ts`, preferring the coordinator's workspace checkout first, then any ready machine checkout on `runnerId`).
     - **Healthy-coordinator affinity (soft preference, zero stall):** If the coordinator's own runner is currently online (heartbeat within `RUNNER_ONLINE_WINDOW_MS`) and not draining and has available fast-lane capacity, prefer it for the first `5s` (`c.created_at > now() - interval '5 seconds'`); after `5s` (or immediately if the coordinator runner is offline/draining/saturated), **any** ready runner for `(ownerId, canonicalRepoUrl)` claims the job!
2. **Checkout persistence for `J-T3a`:**
   - `claimOne`'s `UPDATE project_integration_job` stores `claimed_work_dir = candidate.workDir` on the claimed row so `silentClaimsOf` (`J-T3a`) and `handOut` deliver the exact `workDir` of the claiming runner without re-deriving from `s.workspace_machine`.
3. **Capability gating for fast-carry:**
   - New runner capability constant `LANDING_FAST_CARRY_CAPABILITY = 'landing-fast-carry/v1'` in `src/shared/src/constants.ts` (and `src/runner-go/integrate_candidate.go`).
   - In `handOut`, set `fastCarryEnabled: true` on `LAND_CANDIDATE` commands **only** when the claiming runner declared `landing-fast-carry/v1` AND `plan.fastCarryEligible === true` AND `candidate.needsOwnerReason !== 'PROMPT_INJECTION'`. An older runner without the capability safely falls back to reporting `TARGET_MOVED` on a `main` move (zero silent bypass).
4. **Runner wake fan-out:**
   - When `PREPARE_CANDIDATE` or `LAND_CANDIDATE` is enqueued on a `REMOTE` codebase, `notifyRunnerWake` wakes the coordinator's runner and—if that runner is offline or draining—every online runner holding a matching `(ownerId, canonicalRepoUrl)` checkout.

### 3.5 Removing the 3-Attempt Cliff and `F1` Spend-Fuse Penalty on Clean Green Catch-Ups

**Files:** `src/apiserver/src/projects/landing-candidate.ts`, `src/apiserver/src/projects/landing-candidate.service.ts`, `src/apiserver/src/projects/coordinator-convergence.service.ts`, `src/apiserver/src/projects/project-fuse.service.ts`.

1. **Separating clean green catch-ups from failing catch-ups:**
   - Replace the flat `parent.catchUpAttempt >= MAX_SMART_CATCH_UP_ATTEMPTS` check in `handleUpstreamMoved` (`landing-candidate.service.ts:2465`) with a two-tier guard:
     - **Clean green catch-up:** `parent.gateVerdict === 'PASS'` (or owner-approved `NEEDS_OWNER` `OWNER_JUDGMENT`) AND `parent` was superseded purely by `TARGET_MOVED` (no conflict, no check failure). Does **not** increment `non_clean_catch_up_count` and does **not** fail at attempt 3!
     - **Non-clean catch-up:** A catch-up cycle preceded by conflict/failure increments `non_clean_catch_up_count`; hitting `MAX_NON_CLEAN_CATCH_UPS = 3` fails terminally as `TARGET_MOVED_EXHAUSTED`.
     - **Outer runaway ceiling:** `MAX_TOTAL_CATCH_UP_LINEAGE = 25` caps total lineage depth across any candidate chain so an external infinite-push bot cannot spin a project forever.
2. **Eliminating `F1` spend-fuse penalties on clean catch-ups:**
   - `CoordinatorConvergenceService` (`coordinator-convergence.service.ts:247-253`) already counts `projectLandingCandidate` rows with `catchUpFromId: null`. Phase 1a enforces three explicit invariants across the fuse path:
     1. Platform-spawned Smart Catch-Up children (`catchUpFromId !== null`) and `FAST_CARRIED` children **never** call `ProjectFuseService.afterCandidateSubmitted`.
     2. `POLICY_GATE` and `LANDING_VERIFIER` sessions spawned for clean catch-up children (`catchUpFromId !== null`) are excluded from `CoordinatorSpend.sessionsOpened` and `selfStartedTurns`.
     3. Clean catch-ups neither open `INTEGRATION_ERROR` items nor wake the Coordinator, preventing spurious coordinator turns that previously tripped `PROJECT_FUSE_PAUSED`.

### 3.6 Lock-Order (`lock-order.ts`) & `db-write-inventory.ts` Plan

#### Lock-Order Invariants (`src/apiserver/src/common/lock-order.ts`)

Every new and modified Phase 1 write stays strictly within Orbit's canonical rank order (`user` 10 → `workspace` 15 → `workspace_machine` 18 → `session` 30 → `project` 40 → `task` 50 → `project_codebase` 55 → `project_landing_*` / `project_integration_job` 60):

1. **Queue promotion (`LandingCandidateService.promoteQueueHead(serialKey)`):**
   - Runs **strictly on the post-commit edge** (after `recordVerdict`, `approveCandidate`, `onLandCandidateJobSettled`, `cancelOrSupersedeCandidate`, and on the 60s `landing_candidate_reaper` tick).
   - Locks **at most one** `QUEUED_TO_LAND` candidate per transaction:

     ```sql
     SELECT "id", ...
       FROM "project_landing_candidate"
      WHERE "serial_key" = $1
        AND "state" = 'QUEUED_TO_LAND'
      ORDER BY "queued_to_land_at" ASC, "id" ASC
      FOR UPDATE SKIP LOCKED
      LIMIT 1
     ```

   - Never locks two `project_landing_candidate` rows in the same transaction; never locks `session` (30) or `workspace_machine` (18) under rank-60 locks (all runner wake reads are unlocked or post-commit).
   - Verifies `J1` (`serialLineBusyInTx`) + `landTreePreconditionFailure` matching `queuedBy`; updates `state = 'LANDING'` (guarded by `project_landing_candidate_landing_serial_key`) and inserts the `LAND_CANDIDATE` job row (both rank 60). On `isLandingJ1Conflict`, aborts cleanly leaving the row in `QUEUED_TO_LAND`.
2. **Pre-push fast-carry attestation (`LandingCandidateService.attestFastCarry`):**
   - Locks the single `LANDING` parent candidate (`FOR UPDATE`, rank 60) and the running `LAND_CANDIDATE` job (`FOR NO KEY UPDATE`, rank 60, fenced on `(leaseOwner, claimGeneration)`).
   - Reads `project_landing_policy`, `project_landing_plan`, and `project_landing_plan_step` (plain reads).
   - Updates parent `state = 'SUPERSEDED'` (releasing partial unique indexes inside the tx), inserts `FAST_CARRIED` child `project_landing_candidate` (`state = 'LANDING'`), `project_landing_plan`, `project_landing_plan_step` rows, and `project_landing` container, and updates the `LAND_CANDIDATE` job's `landing_id` / `tested_sha` / `tested_tree_sha` — **all strictly at rank 60**.
   - Post-commit edge settles the superseded parent's `ProjectLanding` container (`settleCandidateLanding`: `session(30) -> project_landing(60)`) and queues holding-ref cleanup for the superseded parent's `refs/heads/orbit/candidate/<parentId>`.
3. **Cross-runner `claimOne`:**
   - Remains one autocommit statement taking `FOR UPDATE OF c SKIP LOCKED` on ONE `project_integration_job` row (rank 60) while reading `workspace_machine` (18), `session` (30), and `project_codebase` (55) lock-free — preserving §2.9 LS2 (a job gate never waits on a session lock).

#### `db-write-inventory.ts` Update Plan

Every new or modified write site must be registered in `src/apiserver/src/common/db-write-inventory.ts` so `src/apiserver/src/common/db-write-inventory.spec.ts` passes:

| Entry (`at`) | Shape | Locks & Replay / Effects Contract |
| --- | --- | --- |
| `projects/landing-candidate.service.ts#promoteQueueHead` | `TX_RETRIED` | Locks 1 `QUEUED_TO_LAND` candidate (`ORDER BY queued_to_land_at, id FOR UPDATE SKIP LOCKED LIMIT 1`, rank 60), plain reads of policy/plan/steps/project, transitions to `LANDING` (or re-gates to `AWAITING_OWNER`/`FAILED`) and inserts `LAND_CANDIDATE` job (rank 60). Post-commit: runner wake + badge sync + loop to next if re-gated. |
| `projects/landing-candidate.service.ts#attestFastCarry` | `TX_RETRIED` | Locks `LANDING` parent candidate (`FOR UPDATE`, rank 60) and `RUNNING` `LAND_CANDIDATE` job (`FOR NO KEY UPDATE`, rank 60) fenced on `(leaseOwner, claimGeneration)`; idempotent on `(parentId, toBaseSha, newCandidateTreeSha)`. Atomically supersedes parent, creates `FAST_CARRIED` child in `LANDING` + plan + steps + `project_landing`, and rebinds job. Post-commit: `settleCandidateLanding` on superseded parent. |
| `projects/landing-candidate.service.ts#approveOnce` | `TX_RETRIED` | Updated entry: locks single `AWAITING_OWNER` candidate (`FOR UPDATE`, rank 60), verifies CAS + preconditions, settles owner-review items, persists `approvedPatchDigest` / `approvedPolicyRevision` / `approvedRiskLevel` / `queuedToLandAt` / `queuedBy = 'OWNER'`, and moves directly to `QUEUED_TO_LAND`. Post-commit: `promoteQueueHead(serialKey)` + badge sync. |
| `projects/policy-gate.service.ts#recordVerdictOnce` | `TX_RETRIED` | Updated entry: locks single `JUDGING` candidate (`FOR UPDATE`, rank 60); landable `PASS` (or carried durable approval) transitions to `QUEUED_TO_LAND` with `queuedToLandAt = COALESCE(inherited, now)` and `queuedBy` (never throws `409 LANDING_J1_SERIAL_CONFLICT`). Post-commit: `promoteQueueHead(serialKey)`. |
| `projects/landing-candidate.service.ts#handleUpstreamMoved` | `TX_RETRIED` | Updated entry: locks single `LANDING`/`PULL_REQUEST` candidate (`FOR UPDATE`, rank 60); supersedes parent (releasing `J1`), creates Smart Catch-Up child inheriting `queuedToLandAt` and durable approval binding, updates `non_clean_catch_up_count` only on non-clean cycles. Post-commit: `settleCandidateLanding`, runner wake, and `promoteQueueHead(serialKey)`. |
| `runner-api/integration-job-relay.ts#claimOne` | `AUTOCOMMIT` | Updated statement unit: fast-lane `+2` concurrency slots + `REMOTE` cross-runner checkout matching + `claimed_work_dir` column; `FOR UPDATE OF c SKIP LOCKED` on one rank-60 job row. |

### 3.7 Client UI States & Shared DTOs (Web, Apple, Android)

All user-facing copy across Web, Apple (`OrbitKit`), and Android is strictly English (`AGENTS.md` §5, enforced by `src/web/src/copyLanguage.test.ts`).

#### Shared DTO Additions (`src/shared/src/enums.ts`, `src/shared/src/dto.ts`)

- Add `'QUEUED_TO_LAND'` to `PROJECT_LANDING_CANDIDATE_STATES` and `'FAST_CARRIED'` to `LANDING_PLAN_STEP_STATUSES`.
- Add optional fields on `ProjectLandingCandidateDto` (all additive for rolling-deploy compatibility with installed mobile/desktop clients):
  - `queuedToLandAt?: string | null`
  - `queuePosition?: number | null` — 1-indexed FIFO position among `QUEUED_TO_LAND` candidates sharing `serialKey` (read-derived in `hydrateLandingCandidateDtos` via a single batched window query `ROW_NUMBER() OVER (PARTITION BY serial_key ORDER BY queued_to_land_at ASC, id ASC)`, zero DB writes).
  - `queueLength?: number | null` — total `QUEUED_TO_LAND` candidates on `serialKey`.
  - `queuedBy?: 'OWNER' | 'AUTOMATIC' | 'INHERITED_OWNER_APPROVAL' | null`
  - `fastCarried?: boolean`
  - `fastCarryFromBaseSha?: string | null`
  - `candidatePatchDigest?: string | null`
  - `approvalCarried?: boolean` — true when durable owner approval carried from an ancestor candidate.
- **Rolling-deploy compatibility:** While older clients remain deployed, `hydrateLandingCandidateDtos` continues setting `approvalQueued: true` when `state === 'QUEUED_TO_LAND' && queuedBy === 'OWNER'`, and `landingQueued: true` when `state === 'QUEUED_TO_LAND' && queuedBy !== 'OWNER'`, ensuring no installed client ever draws a `Merge into main` button or `Needs you` badge on a queued candidate.

#### UI Surface Specifications

| Surface | State | Exact English Copy & Visual Treatment |
| --- | --- | --- |
| **Inline Coordinator Card & Landings Window** | `QUEUED_TO_LAND` (`queuedBy = AUTOMATIC` or `INHERITED_OWNER_APPROVAL`) | Status pill: `Queued to land · #<pos>` (or `Queued to land · Next` when `queuePosition === 1`). Subtitle: `Waiting for another landing on <branch> to finish.` Stage strip: `Prepare ✓ → Plan ✓ → Verify ✓ → Judge ✓ → Land (queued)`. Actions: `Cancel` only (no `Merge`, no `Needs you`). |
| **Inline Coordinator Card & Landings Window** | `QUEUED_TO_LAND` (`queuedBy = OWNER`) | Status pill: `Approved · Queued #<pos>`. Subtitle: `Approved — waiting for another landing on <branch> to finish.` Stage strip: `Land` pill pending. Actions: `Cancel` only (no `Merge`, no `Needs you`). |
| **Inline Coordinator Card & Landings Window** | `QUEUED_TO_LAND` (re-entered after priority eject, `catchUpAttempt > 0`) | Status pill: `Queued to land · #1 (priority)`. Subtitle: `Caught up with <branch> — next in line to land.` |
| **Landings Receipt & Settled Inline Card** | `LANDED` (`fastCarried = true`) | Compact badge: `Fast-carried · rebased <oldBase7> → <newBase7>`. Rationale line: `Upstream changes were disjoint from this candidate's scope; 0 extra checks needed.` Tree seal: `✓ verified tree <newTree7> == landed tree <newTree7>`. |
| **Plan Step Row** | `status = FAST_CARRIED` | Step pill: `Fast-carried` (green/check style, identical landability weight to `Reused`). Detail: `Carried from verified receipt on <origBase7>` with link to `reusedStepId`. |
| **Landings Receipt & Inline Card** | `approvalCarried = true` | Approval provenance chip: `Owner approval carried · patch unchanged (<digest8>)`. |
| **Project List / Session Row** | `QUEUED_TO_LAND` | Renders as active non-blocking landing progress (`Queued to land · #<pos>`), never as an amber `Needs you` owner attention item. |

**Client files updated in Phase 1c:**

- Shared: `src/shared/src/enums.ts`, `src/shared/src/dto.ts`
- Web: `src/web/src/lib/landingPolicy.ts`, `src/web/src/lib/landingSentence.ts`, `src/web/src/lib/sessionProjects.ts`, `src/web/src/components/CandidateReceiptCard.tsx`, `src/web/src/pages/ProjectsPage.tsx`
- Apple: `src/macos/OrbitKit` landing candidate model, inline card, and receipt view (verified on Mac via Orbit `delegate`, never GitHub Actions, per `AGENTS.md` §6)
- Android: `src/android` landing candidate decoder, `InlineLandingCardView`, and `TaskLanding` views (verified with Gradle unit tests).

### 3.8 Phase 1a as Built

Where the code differs from §3.1–§3.6, or settles something they leave open. Migration `2355_landing_candidate_queued_to_land`.

- **Backfill (§3.1).** Only rows that name their origin move into the queue. A waiting row with `approval_queued_by` NULL stays `AWAITING_OWNER`, where the owner can merge it: `COALESCE(…, 'OWNER')` would have landed a row of unknown origin as an owner approval.
- **Columns (§3.2).** The migration adds what Phase 1a writes: `queued_to_land_at`, `queued_by`, `non_clean_catch_up_count` and `claimed_work_dir`. The digest, approval and fast-carry columns come with the phases that write them. A CHECK requires a ticket and an origin on every `QUEUED_TO_LAND` row, and the `upstream_ref` lock (migration `2235`) counts that state as active.
- **Transitions (§3.3).** `QUEUED_TO_LAND` also goes to `DECLINED`. Installed clients draw a queued approval as `AWAITING_OWNER` and offer Decline on it.
- **A new submission does not replace queued work.** `landing_submit_candidate` answers `409 CANDIDATE_LANDING_IN_PROGRESS` while the project's candidate is `QUEUED_TO_LAND`, as it does for `LANDING` and `PULL_REQUEST`. The owner's Cancel ends it, and the next in line lands.
- **Cross-runner claims (§3.4).**
  - Another runner must declare `landing-step-sandbox/v1`: an older one may run a kind it does not know as a task landing. Its checkout counts only on an `AUTO` machine whose clone is finished and whose directory is not known to be missing or not a git checkout.
  - The 5 s head start, the wake fan-out, the linked runner's reconcile and the line's "waiting for a runner" read one rule (`projects/integration-job-runners.ts`). A saturated coordinator runner therefore also opens the job to the others, and wakes them, at once.
  - Every claim of every kind records `claimed_work_dir`. A silent claim handed out again (J-T3a) gets that checkout while the runner still has it, and otherwise the one a new claim would get. With no checkout left, a claim of the source session's own runner ends as before (`INTEGRATION_REPOSITORY_UNKNOWN`), and another runner's waits for a ready runner to take it over.
  - A candidate job whose source session is gone may be claimed by any of those runners.
  - Which machine runs a landing does not change how it lands: the landing mode and the GitHub binding come from the source session's workspace, or the project's when there is no session.
- **Clean catch-ups (§3.5).** The count is of non-clean cycles in a row. A catch-up that was ready to land again sets it back to 0. The third that was not lets the next target move end the candidate. The new root cut after the author fixes a failed catch-up (W7) carries the count on.
- **Promotion (§3.6).** The query picks the head first and then locks that one row `SKIP LOCKED`. `ORDER BY … FOR UPDATE SKIP LOCKED LIMIT 1` would pass over a head held by another transaction and land the candidate behind it. A promotion that found the line busy looks at the line once more after its transaction, because whoever freed the line meanwhile skipped the head that transaction held. The verdict write is `recordVerdict`: it can no longer meet a taken line, so the second attempt (`recordVerdictOnce`) is gone.

### 3.9 Phase 1b as Built

Where the code differs from §1.2 and §3.2–§3.4, or settles something they leave open, including the Phase 1 follow-up changes of §3.11. Migration `2380_landing_candidate_fast_carry`. The rules are read in `src/runner-go/landing_scopes.go`, the candidate is carried in `landing_fast_carry.go`, and the platform records it in `LandingCandidateService.attestFastCarry`.

- **What counts as an overlap (§1.2, steps 4 and 5).** A carry is refused when any scope depends on both changes, not only when the candidate's own scopes depend on the target's. The checks that passed may read a third tree: a server spec that compares a runner file with a web file can fail on the two together while neither change breaks it alone. A path may be in several scopes, and all of them count.
- **This repository's file (§1.2).**
  - The collision list is called `directoryCollisionPrefixes`. An unknown key, scope id or pattern makes the whole file unreadable, and nothing is carried.
  - The closures are wider than the sample, because they follow what the tests read. Some scopes list single files or narrow globs instead of whole trees: server files that client tests open, client files that server and runner tests open, the contract and help docs and managed-runner deploy files that tests open, and the files `src/sandbox-init` and `src/vm-init` share with other trees. They are kept by hand, so a test that starts reading another tree adds the file in the same change. Go tests check that every pattern still names a tracked file and that every top-level `src/*` directory is mapped (§3.11.4); neither can tell that a test started reading a new file.
  - Over the last 400 moves of `main` (2026-12-22), a change was independent of the next move 9% of the time, of the next two 4%, of the next three 3% and of the next five 2%. The sample, under the rule of §1.2, says 31% for one move, because it misses what the tests read. Most moves therefore still go through Smart Catch-Up. These shares were measured before the scope changes of §3.11.4.
- **Widening (§1.2, step 3; §3.4, item 3).** One boolean, `scopeWidenedToAll`, which the Policy Agent sets with its plan, stands in for `fastCarryEligible` and `extraInvalidationGlobs`. The server then does not offer the carry, so there is no `FAST_CARRY_POLICY_WIDENED`.
- **The offer (§3.4, item 3).** `LAND_CANDIDATE` carries `fastCarry { baseSha, candidateRef }` in place of `fastCarryEnabled`: the commit to read the rules at, and the holding ref for the carried commit.
- **One carry for each candidate.** A carried candidate is offered no other, so the checks behind it are always its parent's. When the target moves again before the push, the job reports `TARGET_MOVED`. A carry counts toward the 25 candidates of a lineage. It is neither a clean nor a non-clean catch-up, and passes the count on as it was.
- **Recording it (§1.2, step 7).**
  - The runner replays the candidate, pushes it to its holding ref, has it recorded, reports `PUSH`, scans for secrets and pushes to the target. The attestation does not write the `PUSH` boundary. The report every landing makes comes after it, and is where a cancel stops the job. A cancel that still names the checked candidate is a cancel of the carried one.
  - The server has no copy of the repository. It checks that the claim is the runner's own, that the runner carried the candidate it was handed, and that this candidate could be promoted now on the authority that queued it. What only the runner can know is kept as `fast_carry_proof`, and the landing is held to the recorded tree like any other (J2).
  - A candidate that may not be carried is refused with `409 FAST_CARRY_REFUSED`, and a claim that is no longer the runner's as any of its reports would be. After any refusal the runner reports `TARGET_MOVED`. The same request again gets the same answer, so a runner whose answer was lost asks again until its 90 seconds are up.
  - The proof's digests are SHA-256 over git's raw record of each change. `candidatePatchDigest` comes with Phase 1c.
- **Steps.** A step that passed becomes `FAST_CARRIED` and cites the receipt that ran, not the copy in between. A step that was `PREEXISTING` or `NEEDS_OWNER` stays what it was. Clients are sent `REUSED` until Phase 1c draws a carried step.
- **Owner approval (§1.3).** The landing job moves to the carried candidate with the owner's approval on it, and the next Smart Catch-Up finds it there. Binding it to the patch digest is Phase 1c's.
- **Receipts.** `SessionMergeReceipt.detail` keeps `testedTreeSha` equal to `landedTreeSha`, and adds `fastCarry { verifiedTreeSha, fromBaseSha }`: the tree the checks ran on, and its base.
- **The 90 seconds.** `fastCarryWallCeiling` is counted from the start of the fast-carry phase, after the initial `FETCH` (§3.11.3), not from the start of the landing as §1.2 step 7 has it. It is looked at once more right before the push. The push and the read-back are not cut short.
- **Why it was not carried** is kept on the job, as `fastCarryRefusal` and `fastCarryDetail` in its error detail.
- **A holding ref can be left behind** when a runner dies, or loses its claim, between pushing it and having it recorded. The runner takes it back only on `FAST_CARRY_REFUSED`: after any other failure the record may have been made without its answer arriving, and the runner that takes the job over fetches the candidate from that ref. The next carry of the same candidate overwrites it; otherwise nothing deletes it.

### 3.10 Phase 1c as Built

Where Phase 1c implements or refines §1.3, §3.2, and §3.7. Migration `2381_landing_candidate_durable_approval`.

- **Canonical `candidatePatchDigest` (`src/runner-go/patch_digest.go`).** Computed over `git diff-tree -r -M` / `git diff` of `baseSha..candidateCommitSha` with prefix `orbit-patch-digest:v1\n`, paths sorted by UTF-8 byte order, normalized hunk headers (`@@`, dropping volatile line-number offsets), omitted non-binary `index` / `diff --git` lines, preserved mode/status/binary patches and hunk bodies byte-for-byte. Computed on `PREPARE_CANDIDATE` completion (with replay fallback from the `prepare-diff` event) and recomputed on `FAST_REBASE_AND_LAND`.
- **Durable owner `/approve` columns (migration `2381`).** Adds nullable `candidate_patch_digest`, `approved_patch_digest`, `approved_policy_revision`, `approved_risk_level`, `approved_at`, `approved_by_user_id` (FK-free), `approved_gate_verdict`, and `approved_needs_owner_reason` with two-step `NOT VALID` + `VALIDATE CONSTRAINT` CHECK constraints (forbidding `PROMPT_INJECTION` in `approved_needs_owner_reason`). Owner `/approve` persists durable fields for `PASS` and `NEEDS_OWNER` (`OWNER_JUDGMENT`), skipping durable carryable fields for `PROMPT_INJECTION`.
- **Strictly-disjoint fast-carry carry-over.** `fastCarryOffer` and `attestFastCarry` require `approvedAt !== null`, `candidatePatchDigest === approvedPatchDigest`, `policyRevision === approvedPolicyRevision`, and no `PROMPT_INJECTION` whenever `queuedBy` is `OWNER` or `INHERITED_OWNER_APPROVAL`, and `attestFastCarry` copies durable approval fields onto the `FAST_CARRIED` child.
- **Non-disjoint Smart Catch-Up carry-over.** `loadApprovedCatchUpAncestorsInTx` recognizes `NEEDS_OWNER` (`OWNER_JUDGMENT`) approvals alongside `PASS` and stops at the directly owner-approved non-fast-carried ancestor. `canInheritOwnerApprovalForCatchUp` fails closed on missing/mismatched `candidatePatchDigest`, bumped `policyRevision`, raised `riskLevel`, set `requiresOwnerNote` (a fresh-review escalation only, §3.11.2), `PROMPT_INJECTION` on parent or child, or a `PASS` approval facing a `NEEDS_OWNER` (`OWNER_JUDGMENT`) child.
- **Unmasked DTOs and 3-client UI.** `landing-candidate-dto.ts` and `project-integration-line.ts` expose real `QUEUED_TO_LAND` (with read-derived FIFO `queuePosition` and `queueLength` within `serialKey`) and real `FAST_CARRIED` step status (keeping `approvalQueued` and `landingQueued` for older installed clients). Web, Apple (`OrbitKit` / `OrbitApp`), and Android (`core` / `app`) render English copy for `Queued to land (#N)`, `Queued to land (#N · priority)`, `Approved · Queued (#N)`, `Fast-carried onto <branch>`, and `Owner approval carried · patch unchanged (<digest8>)`, locked by 3-client copy-parity tests.

### 3.11 Phase 1 Follow-up: Production Telemetry and Updated Rules

#### 3.11.1 What production showed

Window: `orbit-prod` at `b05f2815ed`, Dec 24 05:10Z to Dec 29 02:35Z, 2026. The figures describe the system before the changes below.

What Phase 0 and Phase 1a improved (before → in the window):

| Measure | Before | In the window |
| --- | --- | --- |
| `TARGET_MOVED_EXHAUSTED` | 6 | 0 |
| `GATE_SESSION_FAILED` | 11 | 0 |
| Landings | 14 | 28 |
| Median time from chain root to landed | 123 min | 50 min |
| `PREPARE` queue wait, p90 | 1,960 s | 0.3 s |
| `LAND` queue wait, p90 | 1,683 s | 0.3 s |

Where Phase 1b and 1c fell short:

- **Repeated approvals.** The owner was asked 13 times to approve again, 11 of them with an identical `candidate_patch_digest`.
- **Fast-carry never ran to a rebase.** All 5 attempts ended in `TIMEOUT` before the rebase. The 90 s budget included `FETCH`, whose p90 was 108 s.
- **Unmapped trees.** 3 carries were refused with `UNMAPPED_PATH`, on `src/vm-init` and `src/sandbox-init`.

#### 3.11.2 Owner summary and fresh owner decision are separate

A plan's `requiresOwnerNote` blocks approval carry-over, so it now holds only reasons for a new decision. A routine `ASK_OWNER` summary is not one.

| | Routine summary | Fresh-decision escalation |
| --- | --- | --- |
| Written as | Turn 2 `ownerBrief` ("What changes for you") | Turn 1 `requiresOwnerReview`, or a note the platform adds: an unverified-wiki skip, or a `SHELL` step naming its own sandbox image |
| Stored on | the candidate | `ProjectLandingPlan.requiresOwnerNote` |
| Blocks carry-over to a Smart Catch-Up child | No | Yes |
| Coordinator-first for `NEEDS_OWNER` `OWNER_JUDGMENT` | Unaffected | Skipped: the owner is asked directly |

- The planning prompt (`FAILING_STEP_JUDGING_SECTION`, and `renderCatchUpSection` when the owner approved the parent) and the `requiresOwnerReview` and `ownerBrief` tool schemas in `src/runner-go/landing_tools.go` tell the Policy Agent this. The server cannot tell a routine summary from an escalation: any text in `requiresOwnerReview` blocks carry-over.
- `enforceWikiTrustOnPlanSkips` now writes a `requiresOwnerNote` for a skip that rests on unreviewed agent Wiki notes under `ASK_OWNER` too, when the plan gave none. Under `AUTOMATIC` with no `requiresOwnerReview` it still refuses the plan (`UNVERIFIED_WIKI_SKIP_FORBIDDEN`).
- `ownerBrief` is also stored when a `PASS` goes to `QUEUED_TO_LAND`.
- `PROMPT_INJECTION` is a verdict's `needsOwnerReason`, not a plan note. It goes straight to the owner and never carries.
- **M7** and **§9.1** are unchanged: `canInheritOwnerApprovalForCatchUp` still requires the same patch digest, the same policy revision, a risk level no higher, no fresh-review note and no `PROMPT_INJECTION`.

#### 3.11.3 Fast-carry timing and the scratch worktree

- `landCandidateOnce` starts the `fastCarryWallCeiling` clock (90 s) after the initial `FETCH`, when the target has moved and the job reports `REBASE`. The ceiling covers evaluation, replay, the holding-ref push, attestation and the last look before the target push.
- The `J2` tree check, the `ALREADY_LANDED` and moved-target tests, the reading of `.orbit/landing-scopes.json` at `baseSha`, the delta, patch-digest and disjointness checks all run against `repoRoot`. `fastCarryCandidate` calls `addIntegrationWorktree` only when every pre-replay check has passed. A landing that is refused, already landed or unmoved checks out no worktree, and an unmoved candidate is pushed from `repoRoot`.
- The initial `FETCH` is outside the ceiling. A landing holds `J1` through it, so the `<=90s` hold of §1.1 bounds the fast-carry phase, not the whole time `J1` is held.

#### 3.11.4 Scope coverage

- Every top-level `src/*` directory is now in `.orbit/landing-scopes.json`. `drive-mount`, `emu-init`, `mac-netfilter`, `preview-edge`, `sandbox-init` and `vm-init` were added, each with the `dependsOn` edges its tests and build need. The whole-tree `docs` and `deploy` edges of the test-running scopes became lists of the files their tests open.
- `src/shared/**` is no longer in `globalInvalidators`. The `apiserver`, `runner-go`, `web`, `orbitkit` and `android` scopes keep `shared` in `dependsOn`, so a shared change still overlaps them. It can be disjoint from a scope that no dependent of `shared` also depends on, such as `vm-init`, `sandbox-init`, `drive-mount` or `docs/design`.
- Drift guard: `TestOrbitLandingScopesCoverAllSrcDirectories` (`src/runner-go/landing_scopes_test.go`) fails when a tracked file under any `src/<dir>/` matches no scope.
- The runner reads the file at the candidate's `baseSha` (§9.1), so these rules apply to candidates checked on a base that holds them.

#### 3.11.5 Left as it is

The production data gave no reason to change these:

- `scopeWidenedToAll` (column `scope_widened_to_all`) still turns the carry off for a plan that asks for it.
- Approvals from before migration `2381` have no `approved_patch_digest`. They are not backfilled, and do not carry.
- `package*.json` and `**/package*.json` stay global invalidators.

### 3.12 Hold main

Rules, wording and the board are in [the design](../landing-hold-design.md) (its rules are cited here as R1–R10). This section settles what it leaves open, against the code at `66652bd3f4`. Built so far: the table (migrations `2522` and `2531`), the switch, a hold's own life in `projects/landing-hold.ts`, how one is asked for, approved, extended and released (the routes, the two agent tools, what people are told, and the suggestion to the coordinator, §3.12.6), the check in `projects/landing-hold-check.ts`, and the line in `projects/landing-hold-line.service.ts` for project landings, session merges, pull requests and `LAND_PROMOTION` jobs (migrations `2532` and `2535`), Merge now for session merges and project landings (`POST /landing-holds/:id/merge-first`), the answer to a Push, the figures (§3.12.7), the line (`GET /landing-holds/:id`, `projects/landing-hold-line-view.ts`), and the web's screens for all of it. The holder's Prepare is still handed out during `TAKING`, and macOS, iOS and Android do not draw a hold yet.

#### 3.12.1 The table

One table, `landing_hold`. Its migration takes the first free number when it is written (the highest on any branch is `2503` today).

| Column | Type | Meaning |
| --- | --- | --- |
| `id` | uuid | |
| `owner_id` | uuid | The account, as on every landing table. A hold never reaches another account (R9) |
| `repo_key` | text | The repository, written as §3.12.5 says |
| `branch_ref` | text | `refs/heads/<name>` |
| `project_id`, `root_candidate_id` | uuid | Whose hold it is. `root_candidate_id` is the first candidate of the chain |
| `candidate_id` | uuid | The candidate of the chain that is live now. Moved to the child in the transaction that creates it (`handleUpstreamMoved`, `attestFastCarry`) |
| `state` | text | `REQUESTED`, `TAKING`, `HELD`, `DRAINING`, `FREE`, `CLOSED` |
| `outcome` | text | Null until the hold ends: `LANDED`, `FAILED`, `CANCELLED` (also when the landing is declined, or replaced by one that is not its catch-up), `EXPIRED`, `RELEASED`, `PULL_REQUEST` |
| `reason` | text | Detail of `outcome` or of `CLOSED`: `CONFLICT`, `OWNER_NO_ANSWER` (with `EXPIRED`), `SWITCHED_OFF` (with `RELEASED`); `DECLINED`, `OUTDATED` (with `CLOSED`) |
| `requested_at`, `requested_by_session_id`, `requested_by_id` | timestamptz, uuid, uuid | The coordinator session, or the person |
| `request_facts` | jsonb | The numbers on the request card, computed by the server when it is drawn up (§3.12.6) |
| `approved_at`, `approved_by_id`, `limit_minutes` | timestamptz, uuid, int | Who approved, and for how long |
| `taking_at`, `held_at`, `expires_at` | timestamptz | `expires_at` is `held_at + limit_minutes`, plus extensions |
| `extension_count`, `extended_minutes`, `reminded_at` | int, int, timestamptz | `reminded_at` is cleared by an extension, so the next end is announced too |
| `awaiting_owner_since` | timestamptz | Set when the holder's approval card reaches the owner (`reviewHolder: OWNER`), or while the coordinator's question about it is open; cleared when neither is so. One that was already waiting counts from the start of the hold |
| `ended_at`, `freed_at` | timestamptz | When it left `HELD` or `TAKING`, and when its line was empty |
| `result_notified_at` | timestamptz | When whoever approved was told how it ended. Set at once when they released it themselves |
| `turn_kind`, `turn_id`, `turn_at` | text, uuid, timestamptz | The one write let through now: `SESSION_MERGE`, `PROJECT_LANDING`, `PULL_REQUEST`, `LAND_PROMOTION` or `PUSH`. Used by the line, by Merge now and by a Push the owner insists on |
| `figures`, `delayed` | jsonb | §3.12.7 |

- `landing_hold_active_key`: unique on (`owner_id`, `repo_key`, `branch_ref`) `WHERE state IN ('TAKING', 'HELD', 'DRAINING')`.
- `landing_hold_chain_key`: unique on (`root_candidate_id`) `WHERE state IN ('REQUESTED', 'TAKING', 'HELD')`. Two projects may ask for the same branch at once; one chain may not ask twice. While another hold is active, the other request stays `REQUESTED` and its card names the holder instead of offering the button.
- CHECKs: the closed lists above; `held_at` and `expires_at` set in `HELD`; `outcome` set in `DRAINING` and `FREE`; the three `turn_*` columns null together.
- Only `project_id` and `owner_id` have foreign keys, so the transaction that inserts a hold locks those parents first, in rank order. Candidates, sessions and people are history here, so a deleted session does not take a figure with it.

`PULL_REQUEST` is an outcome because the project's rules end a hold when the landing opens a pull request. The design's diagram (R1) does not list it.

New columns elsewhere:

| Column | Why |
| --- | --- |
| `session.merge_held_*`, `session.merge_default_target` | §3.12.3 |
| `github_pull_request.merge_held_at` | Its ticket: set the first time the pull request could be merged and the branch was held |
| `github_pull_request.merging_at` | Set and committed just before Orbit asks GitHub to merge, cleared with the answer. A call that ends without one leaves it, since GitHub may still merge |
| `github_pull_request.merge_skipped_at`, `project_integration_job.land_skipped_at` | When the pull request or the `LAND_PROMOTION` job had its turn and did not go within 90 s |

#### 3.12.2 The check, and the locks of each transaction

**One check.** `landing-hold-check.ts` answers "may this write move this branch now?" for every route. The guard test in `landing-hold-check.spec.ts` lists the places that write a target branch. It fails when one of them does not call the check, and when it finds another place that begins such a write.

| Situation, first match wins | Answer |
| --- | --- |
| The repository is not switched on (§3.12.4), its address cannot be matched, or the hold cannot be read | Go |
| No target named, and any hold is active in that repository | Wait until the runner names the branch |
| No active hold on the branch | Go |
| The write is the current turn | Go |
| `TAKING` or `HELD`, and it is the holder's chain | Go, unless another turn is running |
| Anything else | Wait |

While a hold is `TAKING`, the holder's own `PREPARE_CANDIDATE` is not handed out, so it prepares on the branch as it is once the writes under way have finished. If the holder was already past Prepare, and Orbit recorded a write to the branch since then, `handleUpstreamMoved` runs as soon as the hold is `HELD` instead of after a check that cannot land.

**Closing the gap between looking and writing.** The writes happen on a runner or at GitHub, so no transaction can cover them. Each route marks its write, commits, and then looks; taking a hold commits `TAKING` and then looks for marks. Whichever commits second sees the other.

| Route | Its mark | If it then finds the branch held |
| --- | --- | --- |
| Candidate | State `LANDING` | Cannot happen: promotion and approval take the same advisory lock |
| Session merge, a schedule's `LAND`, recovery Apply | `merge_operation_owner`, set by `drainMergeRequests`: first to an id that says the hold was not looked at yet, and to the runner's own once it was. Only a merge under the runner's own id is handed out | Gives up the claim and moves the merge to the line, before any command is sent |
| Pull request Orbit merges | `merging_at` | Clears it and sets `merge_held_at` |
| Push on the main checkout | Its `main_checkout_request` row, looked at again when it is handed to the runner | Finishes it as refused, naming the holder and the end time. The runner is also told every held branch of the repository, since only it knows the checkout's upstream now, and refuses a push to one itself |
| `LAND_PROMOTION` (projects without a sealed policy) | The claimed job | Gives it back as `releaseIntegrationJob` does. A job already seen to wait is not claimed at all |

`LAND_TASK` and `STAGE_TASK` write project branches and are not affected. `TAKING` becomes `HELD` when no mark of another write is left. A hold still `TAKING` after as many minutes as its limit ends as `EXPIRED`. A mark whose runner has not been heard from for 2 minutes is no longer waited for, and neither is a `merging_at` older than that. A `pending` session merge that no runner has claimed is not under way: it moves to the line, with `merge_requested_at` as its ticket.

**Lock order.** `landing_hold` joins rank 60 of `lock-order.ts` and is the last row taken in it: candidate, job, pull request, hold. A transaction that holds a `landing_hold` row never locks a session (rank 30).

| Transaction | Locks, in order |
| --- | --- |
| Approve, or start directly | Advisory lock on (`owner_id`, `repo_key`, `branch_ref`); candidate; hold |
| `promoteQueueHead` | The same advisory lock; then as today: candidate `SKIP LOCKED`, job; hold read last |
| Queue a session merge | session (30); hold (60). The hold row is locked so that its line cannot be declared empty meanwhile |
| Claim of a session merge | session alone, as today. The look comes after commit; giving up the claim is session, hold |
| A session merge's result | session; hold, to clear the turn and write the figures |
| A candidate ends (`LANDED`, `FAILED`, `CONFLICT`, `CANCELLED`, `DECLINED`, `PULL_REQUEST`) | candidate; its job; hold. The hold ends in the same transaction (R1); one still `REQUESTED` becomes `CLOSED`, `OUTDATED` |
| `handleUpstreamMoved`, `attestFastCarry` | As today; then hold, to move `candidate_id` |
| Limit reached, or no answer from the owner | candidate; hold. Does nothing when the candidate is `QUEUED_TO_LAND` or `LANDING` (R3) |
| Release, extend, choose the next turn, declare `FREE` | hold alone; what waits is read, not locked |
| Merge now | The same advisory lock; hold. What waits is read, not locked |
| Dispatch a session merge | A new transaction: session; hold, to see that the turn is still its own |
| A pull request that would merge | Pull request; hold, once `merging_at` is committed |
| A Push the owner insists on | The same advisory lock; its request; hold, to take the turn. The holder's landing therefore begins before it, and the push is refused, or waits until it has finished |

Advisory locks come first in their transaction and follow the existing form: `pg_advisory_xact_lock(4000000 + <migration>, hashtext(key))`. A session row is still written once per transaction (I3). Every transaction above goes into `db-write-inventory.ts`.

**After commit.** Nothing is dispatched inside the transaction that ends a hold. Once it has committed, the server chooses a turn (hold alone) and then dispatches it (its own transaction). The 60 s reaper repeats both steps, so a restart between them loses nothing. It also drives the limit, the reminder, the 15 minutes for the owner's answer and the 2 minutes of `TAKING`, so each of these can be up to a minute late.

**The line.**

- Order: `merge_held_at`, `queued_to_land_at`, the pull request's `merge_held_at` and the `created_at` of a `LAND_PROMOTION` job compared together, then `id`. A pull request is in it while GitHub would merge it; one that is not ready when its turn comes does not hold up the rest. The holder is not in it. A candidate still being checked is shown in the line, but its turn is not waited for.
- No turn is chosen while any mark is out on the branch. This covers a hold released early while its candidate is `LANDING`.
- A turn that nobody claims within 90 s is taken back and the item is skipped. For a candidate this needs one new transition, `LANDING → QUEUED_TO_LAND`, allowed only while its `LAND_CANDIDATE` job was never claimed. The test and the cancellation are one conditional write on the job (`state = 'QUEUED'` and never claimed), and the candidate moves only if that write changed the row. A runner claiming at the 90-second mark therefore either has the job, and the landing goes on, or finds it cancelled. The ticket is kept. `J1` is freed sooner, and is otherwise unchanged. A session merge is taken back the same way, by one write that requires `merge_operation_owner` to be null, and is queued again.
- A session merge that conflicts leaves the line and follows today's conflict flow. A candidate that has to catch up leaves it and comes back with its ticket.
- **Skipped items and `FREE`.** R7 lets a skipped item keep its place and also makes the branch free only when the line is empty. Read literally, one offline runner would then keep the branch from ever being free. This document reads "empty" as "nothing left that can go": a skipped item stays queued with its ticket, does not hold back `FREE`, and is tried again when its runner is back. If the branch is held again by then, it waits in the new line, at its old ticket. Going in later changes nothing else: it still merges only the commit it was queued with, runs every gate of §3.12.3 again, and can be cancelled until then. Outside a line these merges also go one at a time per repository, the one tried longest ago first. One that nobody claims within 90 s goes back to its place there too, and is not sent again in the same pass, so a runner that never claims does not keep the others out. Whoever asked is told that a session merge was passed over once, not at every try. This is an interpretation of R7 agreed with the project's coordinator, not a decision of the owner, who can overrule it.

#### 3.12.3 A queued session merge

It is an intent on the session, like `merge_after_turn_at`, and `merge_status` is not `pending`. A `pending` merge blocks turns on an older runner, and has no timeout until it is claimed; a queued one leaves the session free to work.

| Column on `session` | Meaning |
| --- | --- |
| `merge_held_at` | The ticket. Non-null means queued |
| `merge_held_hold_id` | The hold it waits for |
| `merge_held_target` | The branch asked for; null when none was named, and then `merge_default_target` once the runner has reported it |
| `merge_held_sha`, `merge_held_sha_asked_at` | The commit to merge. The second is set until a later report has confirmed the first |
| `merge_held_by`, `merge_held_by_id` | As `merge_requested_by`, `merge_requested_by_id` |
| `merge_held_by_session_id` | The session that asked, when an agent did: the one that is woken. Once sent, `merge_requested_by_session_id` |
| `merge_held_runner_id` | The runner the session was on when it was queued |
| `merge_held_preview_id` | The checked candidate a recovery Apply puts in; null for an ordinary merge |
| `merge_held_skipped_at`, `merge_held_skipped_reason` | Its turn came and it could not go: `RUNNER_OFFLINE`, `NOT_CLAIMED`, `TURN_RUNNING`, `BUSY` (a merge or commit is `pending`). Kept while it is sent again, so that whoever asked is told once |

Once it is sent, `merge_waited_hold_id` and `merge_waited_since` keep the hold and the ticket until whoever asked has been told how it ended. A landing passed over in the line is marked with `project_landing_candidate.land_skipped_at`.

**Where it is written.** In `queueMerge`, after the gates that run today and before the step that would write `pending`. What an earlier attempt left in `merge_status` stays until the merge is dispatched.

**With `merge_after_turn_at`.** The hold is looked at first. A session that merges itself during its turn on an older runner is queued at once, because a queued merge does not need the turn to end, and `merge_after_turn_at` is cleared as any queued merge clears it. If `merge_after_turn_at` was already set when the hold began, the end of the turn calls `queueMerge`, which puts it in the line then.

**The commit.** `merge_held_sha` is `session.branch_sha` when the merge is queued: the last tip the runner reported, which can be about 30 s old. A runner that can merge a named commit (new capability `merge-pinned-commit/v1`) reports its commits with their times within half a minute, and the row is corrected once: to the newest commit made by the time the merge was asked for. The number of newer commits is read from `branch_commits`. Including them sets `merge_held_sha` to the newest reported tip and keeps the ticket.

- With the capability, the runner merges `merge_held_sha`, not the tip of the branch.
- Without it, the commit is sent as `requiredSourceSha`. If the branch has moved, the runner answers `BRANCH_TIP_MISMATCH`, nothing is merged, and the requester is asked to queue it again (design §8).
- Either way the operation sent to the runner keeps its commit in `session.merge_pinned_sha`, so a merge that is run again (a missing git identity, a pull request whose target moved) goes in with the same one. If the task has a verified checkpoint, the commit has to be the verified one when the merge is queued.
- `merged_source_sha` is the merged commit, so a branch with newer commits offers Merge again, as today.

**No target named.** An empty target means the runner's own choice of `main` or `master`. A runner with the capability reports that branch with its worktree report, kept as `session.merge_default_target`. Until it is known, a merge without a target waits whenever any hold is active in the repository. Once it is known, the merge joins that branch's line or goes at once.

**Asking again** returns the merge already queued. A different target is refused until the queued one is cancelled.

**Gates that run again at its turn**, in the dispatch transaction:

1. the merge is still queued and the turn is its own;
2. the session is not in Trash and is on the runner and machine it was queued on;
3. no merge or commit of the session is `pending`;
4. on a runner that cannot merge beside a turn, no turn is running;
5. the person who asked is still in charge of the session (`assertInCharge`);
6. `mergeDispatchGate`: landing policy, already landed, and the checkpoint, which must be for `merge_held_sha`;
7. `assertRunnerTakes`.

If 3, 4 or an offline runner stops it, it is skipped and keeps its place. If 5, 6 or 7 refuses it, it leaves the line with `merge_status = 'error'` and the gate's own sentence. If all pass, one update writes the `pending` columns and clears the `merge_held_*` ones, and the existing path takes over.

**Leaving the line.** Moving the session to Trash or to another machine withdraws the merge. Completing the session does not. `session-needed.ts` counts `merge_held_at` as a reason to keep the checkout. `schedule-runs.service.ts#landRun` reads it as still merging, settles by the commit it was queued with, and does not queue a merge again that was taken out of the line.

**Recovery.** `preview`, `sync-local` and `confirm-landed` do not write the remote branch and are not held. Apply does, so it waits like any other session merge. The runner refuses an Apply when the target moved after its preview (`PREVIEW_CHANGED`), so after a hold whose candidate landed it will answer that the merge has to be checked again. If the hold ends without landing and nothing else goes in first, it can still succeed. The requester is told when it is queued, not only afterwards: the answer and the queued row say that the merge may have to be checked again if the branch moves (`mayNeedRecheck` in §3.12.6).

#### 3.12.4 The switch

`ORBIT_LANDING_HOLD_REPOS`, on the API server: repository addresses separated by commas. **Unset or empty means off, and that is the default.** There is no value for "all repositories". Addresses are normalized as in §3.12.5; one that cannot be read is ignored and logged. It is read at start, so a change needs the API recreated. The task that adds it adds its row to `docs/configuration.md` and its line to `docker-compose.yml`.

When a repository is not listed:

- the check answers Go for it, whatever the table holds;
- a request or a direct start is refused with `LANDING_HOLD_DISABLED`, and clients draw no action.

When it is taken off the list with work in flight, the reaper, which does not depend on the switch:

- closes requests (`CLOSED`, `OUTDATED`);
- ends live holds (`RELEASED`, `SWITCHED_OFF`) and tells whoever approved. The candidate goes on;
- dispatches the queued merges one at a time in their order, each with its commit. None is dropped, and new merges do not wait for them.

Turning the switch on is the owner's decision, separate from deploying the code.

#### 3.12.5 Matching repository addresses

The two sides are not written the same way:

| | `workspace.repo_url` | `project_codebase.canonical_repo_url` |
| --- | --- | --- |
| Written by | A person, or the runner's probe when the field is empty (`link-heartbeat.ts`) | The binding, through `canonicalRepoUrl` |
| Form | As typed or as `git` reports it: `git@host:o/r.git`, `https://…/`, with or without a user name | Trimmed, scheme and host in lower case, no user name, scp form as `ssh://`, no trailing `/` or `.git` |

`canonicalRepoUrlSql` brings both to one form, except in one case that matters here: it keeps `ssh://github.com/o/r` and `https://github.com/o/r` apart, and keeps the case of the path. `landingRepositoryIdentity`, in the same file, already folds those for github.com, with its SQL twin inside `workOnProjectRepositorySql`.

**`repo_key` is `landingRepositoryIdentity`**, exported together with its SQL form. It is `canonicalRepoUrl` plus the github.com folding, and it is used for the hold, the switch and all five routes. Without the folding, a session in an SSH checkout would pass a hold taken by a project bound over HTTPS.

- `serial_key` keeps its unfolded form, so `J1` is unchanged. One GitHub repository bound in both forms has two `serial_key` values; the advisory lock and the check use `repo_key` and cover both.
- Other hosts are not folded: they may serve different repositories over different transports.
- An SSH host alias from `~/.ssh/config` does not match, and neither does a workspace without an address. Such a merge is let through (rule 11), and the figures cannot count it.

**Production data.** Checked once, on 2026-12-30 at 13:12 UTC, with the owner's permission given the same day for one read-only query that returns counts only. No address, account or name was read out. "Matches" means a primary binding of the same account names the same repository.

| | Count |
| --- | --- |
| Workspaces not deleted | 66 |
| … that match a binding exactly as written | 1 |
| … that match under `canonicalRepoUrl` | 18 |
| … that match under `landingRepositoryIdentity` | 18 |
| … whose owner and repository name match a binding but whose address does not (an SSH alias, for example) | 0 |
| … with an address of a repository no project of the account is bound to | 6 |
| … with an address, in an account without any binding | 3 |
| … **without an address** | **39** |
| Primary bindings; not in canonical form | 288; 0 |
| Repositories bound in two forms that the folding makes one | 2 |

- Comparing addresses as written would miss 17 of the 18 matches, so both sides have to be normalized.
- The folding finds no further workspace today, because both forms happen to be bound. It is still needed: a hold is taken under one project's form, and 2 repositories have projects in both.
- No recorded address is a near miss. What can escape a hold is a workspace with no address. The runner fills it in when the directory is a git checkout with a remote, so many of the 39 may never merge anything, but the query did not ask why they are empty.
- **Before the switch is turned on** for a repository, whoever turns it on checks that every workspace which merges into it has an address. That is another read of production and needs its own permission.

#### 3.12.6 Names clients and tools read

The types go in `src/shared/src/landing-hold.ts`. Times are ISO 8601; clients turn them into local clock times. Every field is optional to older clients. For work that is `PRIVATE` to another member, `title` is `null`, `private` is `true` and no id is sent; clients then write "Another member's work".

**The hold**, `LandingHoldDto`: on the candidate as `ProjectLandingCandidateDto.hold`, for the request card and for the holder's row.

| Field | Meaning |
| --- | --- |
| `id`, `state`, `outcome`, `reason` | As in §3.12.1 |
| `branch` | `main`, without `refs/heads/` |
| `heldFor` | `{ projectId, candidateId, title, private }` |
| `requestedAt`, `approvedAt`, `heldAt`, `endedAt`, `freedAt` | |
| `heldUntil` | `expires_at`; null before `HELD` and once it has ended |
| `waitingCount` | "3 waiting" |
| `request` | Only in `REQUESTED`: `movesDuringChecks`, `checkMinutes` (null when no check was ever measured), `movesLast24Hours`, `defaultLimitMinutes`, `maxLimitMinutes`, `proposedUntil` (the end time if it were approved now), `takenBy` (a `heldFor`, or null), and `waitsFor`: `HOLD` or `QUEUED_MERGES`, null while `takenBy` is |
| `mergeFirst` | What Merge now would cost the holder, for the confirmation: `checksMayStartAgain` (always true), `checkMinutes` (null when no check was ever measured), `minutesLeft`, `enoughForARound`. Null unless the hold is `HELD` and this reader may use it |
| `actions` | What this reader may do: `approve`, `decline`, `extend`, `release` |

`ProjectLandingCandidateDto.canHold` is true when the reader may start a hold directly.

R10's `main moved outside Orbit` is not sent: Orbit learns of its own moves late (a Push whose result comes after the branch was read, a receipt written later), so a move it does not know yet cannot be told from one made outside it. Clients say nothing about it.

`movesLast24Hours` is what the design's card writes as "moved 5 times today": the server does not know the reader's time zone, so it counts the 24 hours before the request, and clients say "in the last 24 hours". It counts the moves Orbit recorded (landings, and session merges with a receipt), not a push made outside Orbit. While `takenBy` is set, `actions.approve` is false: the card says the branch is already held and offers no approval. That includes a hold in `DRAINING` whose waiting merges are still going in (`waitsFor: QUEUED_MERGES`), during which `canHold` is not set either. One in `DRAINING` with nothing left in line does not count, because an approval sets it `FREE` itself.

**A queued merge**, `QueuedMergeDto`: on the session as `queuedMerge`, null when none.

| Field | Meaning |
| --- | --- |
| `holdId`, `branch`, `holdState`, `heldFor`, `heldUntil` | The landing it waits for, and its end time |
| `position` | Its place, from 1 |
| `sourceSha`, `newerCommits` | The commit it will merge, and how many are not included |
| `queuedAt`, `requestedBy` | `requestedBy` is `USER` or `AGENT` |
| `skippedAt`, `skippedReason` | Set when its turn came and it could not go |
| `mayNeedRecheck` | True for a recovery Apply: it has to be checked again if the branch moves before its turn. Also in the `session_merge` answer, where `next` says it in words |
| `actions` | `cancel`, `includeNewer`. Merge now is in the line's `actions` |

Before anything is queued, `mergeHold` on the session (`{ holdId, branch, heldFor, heldUntil }`) tells the button to read `Queue merge to main`.

**The line**, `LandingHoldLineDto`: `hold` and `items`, each `{ kind, id, title, private, position, state, sourceSha, queuedAt, checkingSince, skippedReason, actions: { mergeFirst } }`. `kind` is `SESSION_MERGE`, `PROJECT_LANDING`, `PULL_REQUEST` or `LAND_PROMOTION`. `state` is `READY`, `CHECKING`, `RUNNING` or `SKIPPED`. Items being checked are numbered after the ready ones, and `hold.waitingCount` does not count them. Another member's private work keeps its place, kind and times, without its id, title or commit. There are no items before a request is approved or once the branch is free.

**Routes.**

| Route | Who | Body |
| --- | --- | --- |
| `POST /projects/:id/landings/:candidateId/hold/request` | Coordinator session; in a team also the project's responsible person | none |
| `POST /projects/:id/landings/:candidateId/hold` | Approver | `limitMinutes` |
| `POST /landing-holds/:id/approve` | Approver | `limitMinutes` |
| `POST /landing-holds/:id/decline` | Approver | none |
| `POST /landing-holds/:id/extend` | Approver | `minutes` (30) |
| `POST /landing-holds/:id/merge-first` | Approver | `kind`, `id`, `extendMinutes?` |
| `POST /landing-holds/:id/release` | Approver, the holder's coordinator; in a team also the project's responsible person | none |
| `GET /landing-holds/:id` | Members | Answers the line |
| `GET /landing-holds?projectId=&state=` | Members | Answers `{ holds }`, the newest 50, newest first. Another member's private request is listed only for an approver, without its title. The figures are read with a script, not here (§3.12.7) |
| `POST /runner/projects/:id/landings/:candidateId/hold/request` | Coordinator session (`landing_hold_request`) | none |
| `POST /runner/landing-holds/:id/release` | The holder's coordinator session (`landing_hold_release`) | none |
| `POST /sessions/:id/merge` (existing) | As today | As today |
| `POST /sessions/:id/queued-merge/include-newer`, `…/cancel` | The person or session that asked | none |

"Approver" is the owner, or in a team an `ADMIN` or `OWNER`. Those routes carry `@PatForbidden('OWNER_INTERACTIVE')` and refuse `X-Orbit-Session-Id`, like `/approve` on a candidate. A Push the owner insists on is the existing main-checkout action with `overrideHold: true`, under the same guard. It takes the hold's turn until the push has finished; the hold goes on. While something else is moving the branch it is refused with `LANDING_HOLD_BUSY`. The agent tools are `landing_hold_request`, `landing_hold_release` and `session_merge_cancel`.

**What people are told.**

| When | Who | How often |
| --- | --- | --- |
| A hold is asked for | Every approver | Once per request |
| 15 minutes before the end | Whoever approved, or every approver when they no longer are one | Once per end time; an extension sets a new one. Not for a holder that has passed, whose limit no longer cuts it off |
| A hold has ended | Whoever approved | Once, unless they released it themselves |
| The same landing starts over a second time because the branch moved | The project's coordinator, as the wake `LANDING_HOLD_SUGGESTED` | Once per chain, and never when a hold was already asked for |

The reminder and the result are claimed in the database before they are sent, so two servers never both send one, and a server that stops in between sends none.

Merge now is accepted in `HELD` for a `READY` session merge or project landing, and refused while the holder is `LANDING` or another turn is running. A pull request or a `LAND_PROMOTION` job is refused with 400: it counts in `waitingCount` and goes in on its turn. It does not end the hold. The holder finds out that the branch moved as it does today, when it comes to land.

It gives the item the hold's turn and sends it at once, so the item meets every gate it would meet in its own turn. The hold's end moves only by the `extendMinutes` the owner chose. It answers `{ outcome, reason, message, hold }`: `GOING_IN`, `MERGED`, `STILL_WAITING` (it could not go now and keeps its place; `reason` is its `skippedReason`) or `REFUSED` (a gate refused it and it left the line; `message` is the gate's sentence). `hold` is the hold afterwards, with `mergeFirst`. It is written down in `figures.letFirst` (§3.12.7) in the transaction that gives the turn.

**Merge now before anything is queued** takes two calls: the client sends `POST /sessions/:id/merge`, and only when that answers `QUEUED_BEHIND_HOLD` sends `merge-first` for the merge now in line. If the second is refused, the merge stays queued and the client says so with the reason; if the hold ended before the first, the merge simply goes in and there is no second; if the first fails, nothing is queued.

**"Don't extend"** on the 15-minute reminder sends nothing: the client remembers it on that device for that end time, so the reminder comes back when the end time changes.

| Refusal code | When |
| --- | --- |
| `LANDING_HOLD_DISABLED` | The repository is not switched on |
| `LANDING_HOLD_TAKEN` | Another hold is active; the body has `takenBy` |
| `LANDING_HOLD_OUTDATED` | The candidate or the hold has ended |
| `LANDING_HOLD_OWNER_CHANNEL_ONLY` | A person's route, or `overrideHold`, reached by a request that acts for a session |
| `LANDING_HOLD_COORDINATOR_ONLY` | An agent's route, reached by a session that does not coordinate the project |
| `LANDING_HOLD_ITEM_NOT_READY` | Merge now on an item still being checked (`J2`) |
| `LANDING_HOLD_BUSY` | A turn is running, or the holder is landing |
| `BRANCH_HELD` | Push; the body has `heldFor` and `heldUntil` |

**`session_merge`** answers at once, even with `waitSeconds`:

```json
{
  "ok": true,
  "outcome": "QUEUED_BEHIND_HOLD",
  "holdId": "…",
  "branch": "main",
  "heldFor": "Implement team accounts",
  "position": 2,
  "sourceSha": "13364a0…",
  "heldUntil": "2026-12-30T08:36:00Z",
  "next": "End your turn. Orbit merges this commit when its turn comes and wakes you with the receipt. If you must test on the new main first, cancel this queued merge and watch for \"main is free\"."
}
```

Here `heldFor` is the title alone, as on the design's board. `heldUntil` is null once the hold has ended and its line is running. A merge an agent asked for wakes that agent with its result; one a person asked for notifies only that person.

#### 3.12.7 The figures

Who approved a hold, its times, its limit, its extensions and how it ended are columns of `landing_hold`. The rest is on the same row, in two JSON columns written by `projects/landing-hold-figures.ts` with the row locked, and is never worked out again from sessions, which may be deleted.

`figures`:

| Key | Meaning |
| --- | --- |
| `rounds` | A list, one entry for each round of checks the holder was in while the hold was `HELD`: `candidateId`, `kind` (`CATCH_UP`, or `FIRST` for a landing held before it ever had to start over), `startedAt`, `endedAt`, `result` (`LANDED`, `STARTED_OVER` when the branch had moved, `FAILED`, `CONFLICT`, `CANCELLED`; null until it has ended) |
| `letFirst` | A list, one entry for each item let in past the hold by Merge now, and for each push the owner insisted on: `kind`, `id`, `allowedById`, `allowedAt`. It records the permission; how the merge ended is in its receipt |

- A landing carried onto the moved branch without a new check (`FAST_CARRIED`) stays in its round.
- A round goes on when its hold ends before it does, at the limit or by a release, and its result is recorded when it comes. An open pull request is not a result yet.

`delayed`, one entry for each write that waited:

| Key | Meaning |
| --- | --- |
| `kind`, `id`, `queuedAt` | Which write, and its place in the line. Together they identify the entry |
| `skips` | A list, one entry for each reason its turn passed it over: `reason`, `count`, `firstAt`, `lastAt` |
| `projectId` | Of a `PROJECT_LANDING`, noted once it has passed its checks and waits for the branch; the holder's own project is not noted. Of a `LAND_PROMOTION` too, and of a `PULL_REQUEST`, where it is null when a session merges through it |
| `requestedBy` | Of a `SESSION_MERGE`: `USER` or `AGENT` |
| `leftAt`, `left` | Of all but a `PROJECT_LANDING`: when and how it left the line, null while it waits. `SENT` to a runner, or merged by GitHub when Orbit asked; `ALREADY_MERGED`, for a pull request by somebody on GitHub; `REFUSED` by a gate; `CANCELLED`; or `WITHDRAWN` with its session, or because the pull request was closed or nobody waits for it any more. How a merge that was sent then ended is in its receipt |

- A merge that was sent and that no runner took up is waiting again: `leftAt` is cleared and its wait goes on from `queuedAt`.
- One still waiting when the next hold begins keeps its one entry, with the hold it met first, so its wait is counted once and the later hold does not count it.
- What a session merge does itself is recorded in the transaction that does it. Waiting landings, pull requests and `LAND_PROMOTION` jobs, how the last two left, and merges withdrawn with their session, are noted by the pass over the line, which runs after each change and once a minute. The times are those on their own rows, not the pass's. A `LAND_PROMOTION` that a runner has is closed when it ends, because its runner may give it back until then.
- A skip is recorded with the write that takes the turn back: `NOT_MERGED` of a pull request, `NOT_CLAIMED` of a landing and a `LAND_PROMOTION`.
- A Push on the main checkout does not wait, so it is never in `delayed`. One the owner insisted on is in `letFirst`.
- No title is stored.

**Reading them.** `scripts/landing-hold-figures.sql` answers for one repository and one time range. It runs in a read-only transaction and writes nothing:

```bash
psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 \
  -v repo=https://github.com/<owner>/<repository> \
  -v since=2027-01-04T00:00:00Z -v until=2027-01-06T00:00:00Z \
  -f scripts/landing-hold-figures.sql
```

On a Compose host, `docker exec -i orbit-postgres psql -U orbit -d orbit` with the same options and `-f - < scripts/landing-hold-figures.sql`. Reading production needs the owner's permission, as any read of it does.

A hold belongs to the range it was taken in (`since` included, `until` not), with everything that waited for it. The script answers three tables:

1. **One row with the two figures of the trial.** `answer` says in words what they stand on, and when no hold was taken in the range it says that; the figures are then empty.
   - `catch_ups_landed_pct`: of the catch-ups that ran under a hold and have ended, the share that landed. The bar is at least 70. A catch-up that ran without a hold is not in it. First rounds, and catch-ups that have not ended, are counted apart.
   - `median_merge_wait_minutes`: the median of `leftAt − queuedAt` over the session merges that were sent. The bar is under 45. A skipped merge counts until it was finally sent. Merges that left the line another way, and those still waiting, are counted apart. Pull requests and `LAND_PROMOTION` jobs that waited are counted as `pull_requests_delayed` and `promotions_delayed` and are never in the median: the trial is judged on session merges.
2. **One row for each hold**: who approved it, its times, `held_minutes` (`ended_at − held_at`), its limit and extensions, how it ended, its rounds, the session merges, pull requests, `LAND_PROMOTION` jobs and other projects it delayed, how many were skipped, and how often Merge now was used.
3. **One row for each write that waited**: how long, why it was skipped, and when Merge now let it in.

A merge let through because its repository could not be matched is not in these figures. Neither is a write made outside Orbit.

---

## 4. Invariant-to-Test Verification Matrix

Every Phase 0 and Phase 1 invariant maps to concrete automated tests before merge:

| Invariant / Requirement | Mechanism Enforcing It | Automated Test Coverage |
| --- | --- | --- |
| **J1 — Serialized `main` writes, `<=90s` hold, Non-Blocking Priority Eject & FIFO anti-starvation** | Partial unique index `project_landing_candidate_landing_serial_key` (`WHERE state = 'LANDING'`); `QUEUED_TO_LAND` FIFO `(queued_to_land_at, id)`; `90s` fast-carry ceiling; immediate `J1` release on >0 delta steps or `PULL_REQUEST`; inherited `queuedToLandAt` on Smart Catch-Up children. | **PG specs (`scripts/run-pg-spec.sh`):**<br>1. Concurrent `AUTOMATIC` `PASS` candidates A & B on same `serialKey`: B enters `QUEUED_TO_LAND` (zero `409 LANDING_J1_SERIAL_CONFLICT`, zero `GATE_SESSION_FAILED`) and promotes to `LANDING` immediately when A settles.<br>2. Three candidates A (`LANDING`), B (`QUEUED_TO_LAND` #1, overlapping move), C (`QUEUED_TO_LAND` #2, disjoint): when A lands, B promotes, detects non-disjoint move, immediately ejects to Smart Catch-Up (`J1` freed), C promotes and lands, and B's child re-enters `QUEUED_TO_LAND` ahead of newer arrival D via preserved `queuedToLandAt`.<br>3. `PULL_REQUEST` transition releases `J1` immediately so the next `QUEUED_TO_LAND` candidate promotes while PR waits.<br>**Go tests (`src/runner-go`):** `fastCarryWallCeiling` (90s) aborts before push and reports `TARGET_MOVED` (`TestLandCandidateFastCarryStopsAtItsCeiling`); a slow `FETCH` does not spend it (`TestLandCandidateFastCarryWallClockStartsAfterFetch`); no scratch worktree unless a candidate is replayed (`TestLandCandidateLazyScratchWorktreeCheckout`). |
| **J2 — Tested tree equals landed tree (including `FAST_CARRIED` receipt & filtered baseline `viewDrift`)** | Pre-push `attestFastCarry` mints `FAST_CARRIED` child `ProjectLandingCandidate`, `ProjectLandingPlan` (`candidateTreeSha = T'`), and `FAST_CARRIED` step receipts before push; `landCandidateOnce` asserts `C'^{tree} == T'` and verifies `upstreamRef^{tree} == T'` after push; `landingStepSandboxBaselineRun` validates `viewDrift` against `filteredBaseTreeSha`. | **PG specs & Go tests:**<br>1. Disjoint `M1 -> M2` fast-carry produces `FAST_CARRIED` child whose `plan.candidateTreeSha === candidate.candidateTreeSha === landedTreeSha` while parent `M1` candidate + plan remain immutable (`J4`).<br>2. Tampered `candidateTreeSha` or mismatched `patchDigest` in `attestFastCarry` is refused `409` and never pushes.<br>3. `go test ./src/runner-go`: sparse-filtered sandbox baseline run passes `viewDrift` against `filteredBaseTreeSha` and fails `NOT_COMPARABLE` if command mutates a tracked file. |
| **M7 — Owner authority at `main` & `candidatePatchDigest` durable `/approve`** | `approvedPatchDigest` + `approvedPolicyRevision` + `approvedRiskLevel` + `queuedBy` persisted at interactive `/approve` (`@PatForbidden('OWNER_INTERACTIVE')`, refuses `X-Orbit-Session-Id`); `promoteQueueHead` checks exact `queuedBy` mode; `PROMPT_INJECTION` excluded from carry-over. | **PG specs:**<br>1. Disjoint fast-carry automatically carries durable approval for `ASK_OWNER` `PASS` **and** owner-approved `NEEDS_OWNER` `OWNER_JUDGMENT`.<br>2. Non-disjoint Smart Catch-Up carries durable approval after Turn 2 `JUDGING` iff `candidatePatchDigest`, `policyRevision`, `riskLevel` ceiling, and `requiresOwnerNote === null` all hold.<br>3. Changing any candidate diff line (new `candidatePatchDigest`), bumping `policyRevision`, raising `riskLevel`, adding `requiresOwnerNote`, or flagging `PROMPT_INJECTION` forces `AWAITING_OWNER` re-confirmation.<br>4. Queued `AUTOMATIC` candidate whose policy switches to `ASK_OWNER` while queued never lands as `OWNER_APPROVE`.<br>5. Acting session (`X-Orbit-Session-Id`) still receives `403` on `/approve`.<br>6. A routine `ownerBrief` carries the approval without asking again, while an unverified-wiki skip or custom-image note forces `AWAITING_OWNER` with the owner as holder (case `3b` in `landing-durable-approval.pg.spec.ts`; `Scenario 7b` in `policy-gate-eval.spec.ts`; `TestLandingToolsSchemasSeparateOwnerBriefFromRequiresOwnerReview`). |
| **O2 — Immutable platform-observed receipts & `J4` terminal immutability** | `project_landing_candidate_terminal_guard` trigger blocks mutations to `SUPERSEDED`/`LANDED` rows; only runner-fenced `attestFastCarry` may create `FAST_CARRIED` plans/steps (no MCP tool or user route can write `FAST_CARRIED`). | **PG specs:**<br>1. `FAST_CARRIED` attestation supersedes parent cleanly and leaves parent plan/steps untouched; attempting to UPDATE superseded parent raises `PROJECT_LANDING_CANDIDATE_TERMINAL`.<br>2. `policy_gate_submit_plan` rejects any LLM-submitted step claiming `FAST_CARRIED` status. |
| **G3 — No timer-woken triage agents & `F1` spend-fuse neutrality** | Queue promotion is event-driven post-commit with deterministic 60s reaper fallback (zero LLM turns); `QUIET` and `queuePosition` remain read-derived; clean catch-ups do not trip `TARGET_MOVED_EXHAUSTED` or `F1` spend fuse. | **PG specs:**<br>1. >3 consecutive clean green catch-ups (e.g., 5 cycles) succeed without `TARGET_MOVED_EXHAUSTED` and without tripping `PROJECT_FUSE_PAUSED` or incrementing `CoordinatorSpend.sessionsOpened` / `selfStartedTurns`.<br>2. 3 consecutive non-clean (conflicting/failing) catch-ups still terminate cleanly as `TARGET_MOVED_EXHAUSTED`.<br>3. `promoteQueueHead` and `reapOrphanedPolicyGateCandidates` spawn zero LLM sessions. |
| **Lock Order & DB Write Inventory** | Single-candidate `FOR UPDATE SKIP LOCKED` in `promoteQueueHead`; rank-60-only `attestFastCarry` with post-commit `settleCandidateLanding`; `claimOne` `FOR UPDATE OF c SKIP LOCKED` (LS2). | **Unit & PG specs:**<br>1. `src/apiserver/src/common/db-write-inventory.spec.ts` (every new/modified tx and statement inventoried).<br>2. `src/apiserver/src/common/lock-order.spec.ts` & `lock-order.pg.spec.ts`.<br>3. Concurrent `promoteQueueHead` + `cancelOrSupersedeCandidate` + `claimOne` PG concurrency test completes with zero PostgreSQL `40P01` deadlocks. |
| **§9.1 Prompt-Injection & Scope Trust Boundary** | `.orbit/landing-scopes.json` read strictly via `git show <baseSha>:.orbit/landing-scopes.json`; `.orbit/**` and `src/apiserver/prisma/**` in `globalInvalidators`; `OrbitKit` `dependsOn` includes `src/web/src/**`, `src/shared/src/**`, `docs/mocks/**`, `docs/evidence/**`; `src/apiserver/prisma/migrations/` in `collisionDirectories`; Policy Agent widens only; `FilesService.readableInSession` scoped to bound candidate project & lineage. | **Go tests & PG specs:**<br>1. Editing `.orbit/landing-scopes.json` on the candidate branch to narrow scopes has zero effect (runner reads `baseSha` only); editing `.orbit/landing-scopes.json` on `main` triggers global invalidator and forces Smart Catch-Up.<br>2. `OrbitKit` candidate + upstream move in `src/web/src/**`, `src/shared/src/**`, `docs/mocks/**`, or `docs/evidence/**` refuses fast-carry.<br>3. Two concurrent migrations with distinct filenames under `src/apiserver/prisma/migrations/` trigger `FAST_CARRY_COLLISION_DIR` and refuse fast-carry.<br>4. Unmapped file path or missing/corrupt `.orbit/landing-scopes.json` fails closed to Smart Catch-Up.<br>5. Every tracked `src/*` directory is mapped to a scope (`TestOrbitLandingScopesCoverAllSrcDirectories`), and which pairs of changes are disjoint is pinned by `TestOrbitLandingScopesDecideWhatIsDisjoint`.<br>6. `POLICY_GATE` / `LANDING_VERIFIER` `file_fetch` returns `200` on project task evidence and lineage step screenshots (`evidenceId = null`), and `404` on unrelated session files and cross-tenant files. |
| **Phase 0a & 0b Operational Guarantees** | Fast-lane `+2` slots in `claimOne`; `sparseCheckoutKeeps` (`git sparse-checkout check-rules --no-cone`) + candidate changed paths + `gc.auto=0` in `landing_step_sandbox.go`. | **PG specs & Go tests:**<br>1. Saturate runner's normal `LANDING_STEP_SHELL` slots -> `PREPARE_CANDIDATE` and `LAND_CANDIDATE` claim immediately while an extra `LANDING_STEP_SHELL` stays `QUEUED` (red before, green after).<br>2. `go test ./src/runner-go`: sandbox archive omits excluded `docs/mocks/` & `docs/evidence/` files, preserves `!` re-included paths and candidate-changed paths, disables `gc.auto` / `maintenance.auto`, and passes filtered baseline `viewDrift`. |
| **Phase 1a Cross-Runner Claiming** | `claimOne` allows any ready runner of `(ownerId, canonicalRepoUrl)` to claim `REMOTE` `PREPARE_CANDIDATE`/`LAND_CANDIDATE`; `RUNNER_LOCAL` stays pinned to `authority_runner_id`. | **PG specs:**<br>1. Offline coordinator runner does not block a second ready runner for the same `(ownerId, canonicalRepoUrl)` from claiming `REMOTE` `PREPARE_CANDIDATE` and `LAND_CANDIDATE`.<br>2. `RUNNER_LOCAL` job is never claimed by another runner. |
| **Hold main (§1.1 amendment, §3.12)** | `landing_hold_active_key`; the one check called by every route; mark, commit, then look; dispatch after commit. | To be written with the code:<br>1. Guard test: every place that writes a target branch calls the check.<br>2. PG specs: approval racing each route never leaves a write under way that `HELD` did not wait for; one active hold per account, repository and branch; none across accounts.<br>3. PG specs: every way a hold ends, the order of the line, a skipped item, a runner claiming a `LAND_CANDIDATE` at the 90-second mark (it lands, or finds the job cancelled; never both), and a restart between a hold's end and the first dispatch.<br>4. PG spec: switched off, every route behaves as before, and queued merges are dispatched.<br>5. Go tests: a named commit is merged while the branch has a newer one.<br>6. `J1` and `J2` specs above stay green unchanged. |
| **English Copy & Docs Integrity** | `AGENTS.md` §5 English-only copy rule; `scripts/check-docs.mjs`. | `npm run docs:check` (exit 0); `src/web/src/copyLanguage.test.ts` (zero new Chinese literals); client unit/parity tests for `QUEUED_TO_LAND` and `FAST_CARRIED`. |

---

## 5. Rollout Order

1. **Phase 0a, 0b, 0c (parallel, zero schema dependency):** Fast-lane `+2` slots in `claimOne`, sparse-aware sandbox seeding + filtered baseline check, and `FilesService.readableInSession` for `POLICY_GATE`/`LANDING_VERIFIER`.
2. **Phase 1a (after this design doc lands and coordinated with `35IpqhJif8q5gjl5PFmeJ`):** `QUEUED_TO_LAND` state + FIFO queue + Non-Blocking Priority Eject, `REMOTE` cross-runner claiming, clean catch-up cap & `F1` fuse fix, `lock-order.ts` & `db-write-inventory.ts` updates.
3. **Phase 1b:** Commit Orbit's `.orbit/landing-scopes.json` on `main`, ship Go runner disjointness evaluator + `FAST_REBASE_AND_LAND` (`landing-fast-carry/v1`) and server `attestFastCarry` (`FAST_CARRIED` J2 receipt).
4. **Phase 1c:** `candidatePatchDigest` computation & durable owner `/approve` carry-over, shared DTO updates, and Web / Apple / Android UI for `QUEUED_TO_LAND` queue position and `FAST_CARRIED` receipts.
5. **Phase 2 (deferred):** `os:darwin` verification moves into macOS Orbit Sandboxes once sandbox macOS support ships.
6. **Hold main (§3.12):** the table, the check and the queued merge first, switched off; then the runner's `merge-pinned-commit/v1`, the clients and the figures. The owner turns it on for named repositories, separately from any deploy, for a two-day trial.
