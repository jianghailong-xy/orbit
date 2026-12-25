# Landing gate: agents settle their own check failures

> Design for the owner's review. Nothing here is built yet, and no product code changed with it.
> Task: "Landing gate: agents settle their own check failures; the owner sees only decisions that
> are theirs" (35Dv29nsXeR4PkuxHcyOZ), 2026-12-13. Line numbers are at `30a0a6c458`.
> Board: [`docs/mocks/landing-agent-first/board.png`](mocks/landing-agent-first/board.png), rendered
> from `board.html` by `gen.py` and `render.mjs`.
> Extends [`docs/design/agent-first-landing.md`](design/agent-first-landing.md) (§7.2 state machine,
> §8 routing, §9.1 injection) and the 12-12 coordinator-first ruling
> (`docs/mocks/landing-card-needs-owner`, migration 2287).

## 0. On one page

**The owner's principle (2026-12-13).** On an Agent First platform the user only states intent, and
agents solve problems to achieve it. A person sees only decisions that are really theirs: accepting a
risk, a direction, an irreversible step. They see them with every check finished, and never with an
action the server will refuse.

**The rule this design adds.** A landing candidate may reach the owner (as an AWAITING_OWNER card the
owner holds, or as a coordinator question bound to it) only when the owner can actually merge it:

1. its policy is confirmed, and it was gated under the current policy revision;
2. it is prepared, and its plan verified exactly its tree;
3. verification is complete: every step in the current plan is `PASSED`, `REUSED`, `PREEXISTING`
   (new) or `NEEDS_OWNER`;
4. the gate signed `PASS` or `NEEDS_OWNER`.

The one exception is a `NEEDS_OWNER` verdict whose reason is `PROMPT_INJECTION`. It goes to the
owner even when (3) fails, and in that case it has no Merge button. The server computes one value,
`ownerActions = { merge, decline, clearInjection }`, with the same function that guards the merge
door. Routing, escalation, the bound-question door, the merge door and every client read that one
value. A button is drawn only when that value allows it, so a drawn button cannot be refused
(§2.4).

**What changes**

| # | Change | Effect on the 4fa1906 case |
|---|---|---|
| 1 | **Baseline comparison.** When a SHELL step fails, its job re-runs the same command in a *baseline view* (base tree content, candidate HEAD). If it fails the same way there, the step becomes `PREEXISTING`: it does not count against the candidate and does not skip later steps. | gofmt fails the same way on main, so it becomes `PREEXISTING` and the runner-go guardrail suite runs. |
| 2 | **Reviewer self-repair.** In Turn 2 the Policy Agent can call `policy_gate_amend_plan`, at most 2 rounds per candidate. Hard guardrails stay fixed. | If the baseline could not compare, the reviewer replaces its whole-file gofmt step with a changed-lines check and the run continues. |
| 3 | **Routing by completeness.** A `NEEDS_OWNER` verdict with any step unfinished becomes `FAILED` with `VERIFICATION_INCOMPLETE` and goes down the existing landing-fix path (the author's task session or the coordinator). It never goes to the owner. A verdict with no reason is read as `OWNER_JUDGMENT`. | Even if the reviewer still signed NEEDS_OWNER, an agent fixes it. No owner card. |
| 4 | **Owner card = a decision.** It shows a "What changes for you" brief written for the owner. Buttons come from `ownerActions`. "Review this landing yourself" and "Why it stopped" (the reviewer's first person) leave owner frames. | The one card left is the approval the owner's ASK_OWNER policy asks for: both buttons work, and the Auto-mode tradeoff is stated plainly. |
| 5 | **Injection stays with the owner.** An incomplete candidate gets "It's safe · let agents continue" instead of Merge. | Does not apply. |

**The case, before and after.** Today, 4fa1906 put one owner card in front of the owner. Its Merge
button was always refused, and the reviewer wrote that the red was its own plan's mistake. With this
design the gofmt failure produces no owner card at all. Three endings are possible:

- **AUTOMATIC policy:** the candidate merges with zero owner cards.
- **The project's real ASK_OWNER policy:** the owner sees one card, the approval their own policy
  asks for. Every check is done, and both buttons work.
- **Neither the baseline nor the reviewer settles it:** a coordinator or author fix, with zero owner
  cards.

The step-by-step walk is in §4.

## 1. The case and what it shows

### 1.1 What happened to 4fa1906

These facts come from production, read only, on 2026-12-13:

- **Project:** "Antigravity Auto Mode & Cross-Engine bg_run Gate Alignment" (35CavwIunNHkqyXQztqkK).
- **Landing policy:** `ASK_OWNER`, confirmed, revision 4, three hard guardrails, escalation 7200 s.
  The project has a coordinator session.
- **Candidate:** `2p5sx7XzIdBASzT1D5aYJ3`, created 09:41:39 UTC, base `30a0a6c458`, tree `4fa1906`.
- **Plan:** risk HIGH, 7 SHELL steps in 2 stages, 4 checks explicitly skipped (macOS/iOS,
  apiserver pg/full local-ci, Android, reuse of earlier receipts).
- **The plan's owner note** (`requiresOwnerNote`, written in Turn 1): "This change widens what runs
  without a card: in Antigravity Auto (and on bg_run for Cursor, DeepSeek Harness, Grok and
  Antigravity), routine shell commands start unasked, decided by a hand-written shell classifier
  that grew about 1,600 lines. […] A classifier miss lets an agent write outside the workspace
  without approval, so the owner should confirm the security tradeoff even when every check is
  green."

| Stage | Step | Hard guardrail | Result |
|---|---|---|---|
| 0 | gofmt clean on modified Go files | no | **FAILED**, exit 1, 126 s, output `src/runner-go/operation_catalog.go` |
| 0 | Docs check | no | PASSED (119 files, 0 issues) |
| 0 | Go build (Linux + Windows) and vet | **yes** | PASSED |
| 0 | Local CI (audit and agent-eval) | **yes** | PASSED |
| 1 | Go runner tests (clean env, unbuffered streaming) | **yes** | **SKIPPED_UPSTREAM_FAIL** |
| 1 | apiserver permission/agent-tools specs and web guide/copy tests | no | **SKIPPED_UPSTREAM_FAIL** |
| 1 | Real-CLI Antigravity linked-worktree Auto test actually passes (not skipped) | no | **SKIPPED_UPSTREAM_FAIL** |

**The gofmt step.** Its command was
`out=$(gofmt -l $(git diff --name-only 30a0a6c458… HEAD -- 'src/runner-go/*.go')); echo "$out"; test -z "$out"`.
The plan said it was "scoped to the files the candidate changed, so pre-existing drift elsewhere
does not count". The candidate's only edit to `operation_catalog.go` (two bg_run description lines)
is gofmt-clean. The same file has 52 lines of gofmt drift on main (the `catalogMCPExemptions` map
and the task property maps). The project's own policy text says gofmt should allow for that
pre-existing drift.

**Turn 2.** The reviewer signed `NEEDS_OWNER`, reason `OWNER_JUDGMENT`. In its words: "That gofmt
failure was a false red from my own plan, not a defect in the candidate. […] My step checked whole
files, not modified lines […] I am not signing FAIL either, since there is no evidence of a
candidate defect."

**Routing.** The candidate went to the owner (`owner_review_holder = OWNER`). `coordinatorFirst`
(`policy-gate.service.ts:1344-1346`) failed its *second* condition: the plan carried an owner note.
The reason was `OWNER_JUDGMENT`, not missing.

**The card.** It was `ownerReviewMode` → `'owner-review'`: "Review this landing yourself". Under
"Why it stopped:" it showed the reviewer's first-person summary. Its buttons were "Decline…" and
"Merge into main", plus the seal "✓ verified tree 4fa1906". Merge is always refused: under
`OWNER_APPROVE`, `assertLandTreePreconditions` (`landing-candidate.ts:465-474`) only lets
`NEEDS_OWNER` steps through. So pressing Merge returns `CANDIDATE_STEPS_NOT_PASSED`, "Cannot land
candidate: 4 verification step(s) are not PASSED or REUSED (…)". The one way forward was Decline →
"Needs changes".

**What happened next, by hand.** The session that filed this task asked the coordinator to fix it.
The coordinator filed a whitespace-only task (`gofmt -w operation_catalog.go`, 35Dv1yHpz3FjDtHDnPmuD)
and resubmitted. Candidate `3AhwCp1j8JEhXHEVWKCW5v` (tree `e22f192`) superseded 2p5sx7 at 10:18:12.
When this design was written, its gofmt step had PASSED and 7 of its 8 steps had passed, with the
runner-go suite still running. Its plan carries no owner note, so under ASK_OWNER it will still end
at the owner's approval card.

### 1.2 Two corrections to the task's premise

1. The owner routing came from the plan's owner note (`plan.requiresOwnerNote`), not from the
   reason. The verdict named `OWNER_JUDGMENT`. This design therefore changes routing on
   *completeness*, the thing that was actually wrong, rather than on the reason.
2. A plain re-run on the base checkout would have *blamed* the candidate. The step's exact command
   **passes** on a base checkout. There, `git diff --name-only <base> HEAD` is empty, `gofmt -l` gets
   no files, reads stdin and prints nothing, and the command exits 0 (proof `bgj_9f73c25c3e42`).
   Comparing against that would call the gofmt red "new". The baseline must keep the candidate's
   HEAD and swap in only the base *content* (§3.1). That view reproduces the failure exactly: the
   same one file, exit 1, and the same 52 drift lines (`bgj_e8424e667ebd`, `bgj_865ee45ec243`).

### 1.3 Four defects

| | Defect | Where |
|---|---|---|
| D1 | A red that is already on main counts against the candidate, and it skips every later stage, guardrails included. | `landing-candidate.service.ts:1212-1221` (onShellStepCompleted skips at once), `policy-gate.service.ts:900-911` |
| D2 | The reviewer cannot repair its own plan. It can only sign PASS, FAIL or NEEDS_OWNER, so "my step was wrong" becomes NEEDS_OWNER. | `policy-gate.ts:988-1061` (judging prompt), `landing_tools.go:429-450` |
| D3 | Routing ignores completeness. A NEEDS_OWNER with unfinished checks reaches the owner, either directly or by escalation after the coordinator holds it. | `policy-gate.service.ts:1336-1382`, `landing-candidate.service.ts:2907-2960` |
| D4 | The owner card offers a button the server refuses, shows the reviewer's reasoning instead of the owner's question, and never shows the plan's owner note (no web code reads `requiresOwnerNote`). | `CandidateReceiptCard.tsx:891-910, 964, 1007-1012`, `landingPolicy.ts:420-428` |

### 1.4 How common

Production, read only, from 2026-12-11 to 2026-12-13:

- **SHELL steps:** 366 across 57 candidates. 56 FAILED and 114 were `SKIPPED_UPSTREAM_FAIL`. Each
  FAILED step skipped about two more. 32 candidates ended `VERDICT_FAIL`. No baseline was ever
  recorded, so nobody knows how many of the 56 reds were already on main. They are the test corpus
  for §3.1's comparison rule.
- **NEEDS_OWNER verdicts:** 8. All 8 went to the owner. 4 had unfinished checks (3 with skipped
  steps, 1 with a skipped guardrail).
  - Reasons: only 1 named one (`OWNER_JUDGMENT`, this case). 0 were `PROMPT_INJECTION`. The other 7
    predate the reason column: 4fa1906 is the first candidate that recorded one, since the runner
    could not pass a reason before its release.
  - Outcomes: 2 LANDED, 1 DECLINED, 5 SUPERSEDED.
- **AWAITING_OWNER candidates right now:** 0.
- **The same pattern elsewhere:** the wiki pitfall "Upstream PG spec failure blocks full policy gate
  sign-off" (35DjsLlngNZSnbHNj7peh) records a pre-existing failure on base that forced FAIL even
  though the candidate's own suites passed. The 12-12 board started from the Wikova landing, where
  INCONCLUSIVE ×2 became NEEDS_OWNER and reached the owner with checks unfinished.

## 2. The rule: when a candidate may reach the owner

### 2.1 Definitions

- **Current plan:** the plan's steps minus `AMENDED` rows (§3.2). An amendment adds a revision. The
  steps it replaced stay as history and are never counted.
- **Verification:**
  - `IN_PROGRESS` if a current step is `PENDING` or `RUNNING`, or is `INCONCLUSIVE` and not finished.
  - Otherwise `COMPLETE` if every current step is `PASSED`, `REUSED`, `PREEXISTING` or `NEEDS_OWNER`.
  - Otherwise `INCOMPLETE`: some step is `FAILED`, `INCONCLUSIVE`, `SKIPPED_UPSTREAM_FAIL` or
    `CANCELLED`.
- **Landable by the owner:** `assertLandTreePreconditions` in `OWNER_APPROVE` mode would not throw
  for the CAS the client sends: `{ candidate.candidateTreeSha, candidate.policyRevision }`. With
  `PREEXISTING` accepted (§3.1), that is exactly conditions 1–4 of §0.

### 2.2 The rule

> **R1.** A candidate enters `AWAITING_OWNER` held by the owner, or keeps a bound coordinator
> question open, only if it is landable by the owner. The one exception is R3.
>
> **R2.** A `NEEDS_OWNER` verdict on a candidate that is not landable, whatever its reason other
> than `PROMPT_INJECTION`, or with no reason at all, becomes `FAILED` with `VERIFICATION_INCOMPLETE`.
> It goes to the landing-fix path: the author's task session when one task is to blame and its
> session can take it, otherwise the coordinator. It never goes to the owner.
>
> **R3.** `PROMPT_INJECTION` goes to the owner even when not landable. Its owner actions are then
> Decline and "It's safe · let agents continue". There is no Merge.
>
> **R4.** Whatever moves a waiting candidate out of "landable" also moves it off the owner in the
> same transaction. A policy revision change re-gates it (§3.6).

### 2.3 One predicate, read everywhere

`landing-candidate.ts` gains these pure functions:

```ts
export function landTreePreconditionFailure(input: LandTreeGatePreconditions): LandTreeRefusal | null; // today's checks, returned instead of thrown
export function assertLandTreePreconditions(input: LandTreeGatePreconditions): void;                 // throws landTreePreconditionFailure(input)
export function verificationOf(steps: readonly StepState[]): 'IN_PROGRESS' | 'COMPLETE' | 'INCOMPLETE';
export function ownerActionsFor(c: CandidateFacts, policy, plan, steps): OwnerActions | null {
  if (c.state !== 'AWAITING_OWNER') return null;
  const merge = landTreePreconditionFailure({ candidate: c, policy, plan, steps,
    mode: { kind: 'OWNER_APPROVE', candidateTreeSha: c.candidateTreeSha!, policyRevision: c.policyRevision } }) === null;
  const injection = c.needsOwnerReason === 'PROMPT_INJECTION';
  return { merge, decline: true, clearInjection: injection && verificationOf(steps) === 'INCOMPLETE' };
}
export function mayReachOwner(...same inputs): boolean; // merge || PROMPT_INJECTION
```

Six places read it:

| Reader | Use |
|---|---|
| `PolicyGateService.recordVerdict` | R1/R2: choose between the owner, the coordinator and the fix path. |
| `LandingCandidateService.surfaceOwnerReviewsDue` | Escalate a coordinator-held candidate only if it is still landable. |
| `ProjectOpenItemService.landingApprovalBindingFor` | Refuse to bind a question to a candidate that is not landable (`LANDING_CANDIDATE_NOT_LANDABLE`). |
| `LandingCandidateService.approveCandidate` | Unchanged: `assertLandTreePreconditions` *is* the same function. |
| `hydrateLandingCandidateDtos` | Writes `ownerActions` and `verification` onto the DTO. |
| Web, macOS/iOS and Android cards | Draw exactly the buttons `ownerActions` allows. |

### 2.4 Why no owner-facing button can be refused

`ownerActions.merge` is `assertLandTreePreconditions(OWNER_APPROVE)` evaluated without throwing,
for the same CAS the client sends. Merge is drawn exactly when the merge door's own check passes.
This table covers every refusal the approve door can return:

| Refusal | Can it hit a drawn Merge? |
|---|---|
| `LANDING_POLICY_UNCONFIRMED`, `LANDING_POLICY_REVISION_MISMATCH` | No. `merge` is false when the policy is unconfirmed or has moved, and R4 re-gates the candidate in the same transaction that moves the policy (§3.6). |
| `CANDIDATE_NOT_PREPARED`, `CANDIDATE_TREE_MISMATCH` | No. They are part of `merge`. A candidate's tree never changes once its plan is written. |
| `CANDIDATE_STEPS_NOT_PASSED` | No. `merge` requires `COMPLETE`. `PREEXISTING` is accepted by the assert too (§3.1), and `AMENDED` is ignored. |
| `CANDIDATE_GATE_VERDICT_REQUIRED` | No. `OWNER_APPROVE` accepts `PASS` and `NEEDS_OWNER`, which are the only verdicts that leave a candidate `AWAITING_OWNER`. |
| `LANDING_OWNER_APPROVAL_REQUIRED` | Never in `OWNER_APPROVE` mode. It guards `AUTOMATIC` and `INHERITED` landings only. |
| `CANDIDATE_APPROVAL_CAS_INVALID` / `_MISMATCH` | No. The client sends the tree and revision the server gave it. A mismatch needs a revision move, which R4 makes impossible while the candidate waits. |
| `LANDING_J1_SERIAL_CONFLICT` (outside the assert) | Closed by choice 8: the approval is recorded and the candidate lands when the serial line frees. The door no longer returns 409 to the owner. |
| `CANDIDATE_NOT_AWAITING_OWNER` | Not a refused *decision*. The card is stale (superseded, cancelled, or another client acted). The client refetches and shows "This landing moved on" instead of an error. |
| `refuseLandingCandidateActingSession` | Only requests that carry `X-Orbit-Session-Id`, that is, agents. The owner's clients never send it. |

The other owner actions:

- **Decline:** its door refuses only a state race (`assertValidCandidateTransition`) and agent
  callers.
- **"It's safe · let agents continue":** its new door accepts exactly the condition that sets
  `clearInjection`.
- **A bound question's approve option:** it reaches `approveCandidate` through
  `approveFromOwnerAnswer`. The binding is refused unless the candidate is landable, and the
  candidate cannot stop being landable while it waits (R4).

## 3. The new flow

### 3.1 Baseline comparison

**When.** A SHELL step's command exits non-zero. It did not time out, stall
(`STEP_OUTPUT_STALLED`), lose its sandbox (`STEP_SANDBOX_FAILED`) or change the tree
(`CHECK_MUTATED_TREE`). Those keep today's handling.

**Where it runs: the baseline view, in the same job.** `launchStageInTx` puts the base tree in every
`LANDING_STEP_SHELL` payload (`baselineTreeSha`). The runner already has the step's scratch worktree
at the candidate commit (`integrate_candidate.go` `landingStepShellOnce`). On a non-zero exit it:

1. runs `git read-tree --reset -u <baseTree>` in that worktree. HEAD stays the candidate commit, and
   the index and files become the base tree;
2. checks the files now match the base tree;
3. runs the identical command with the same environment and sandbox (a sandboxed step ships the
   base tree);
4. reports both runs in the one job result: `baseline: { exitCode, outputTail, durationMs }`, or
   `{ error }`.

There is no new job kind, no second checkout and no change to the serial key. An old runner ignores
the field, and the server reads the missing baseline as `NOT_COMPARABLE`, which is today's
behaviour.

**Why not a plain base checkout.** A step scoped to "the files the candidate changed" computes that
list from `git diff <base> HEAD`. On a base checkout the list is empty, so the step passes
vacuously and every failure looks new (proof `bgj_9f73c25c3e42`). In the baseline view that diff
still names the candidate's files while their *content* is main's. The command therefore asks the
right question: does main already fail this exact check on these exact files? The view is never
more lenient than today. A command that leans on `git diff HEAD` or `git status` would see the
reversed diff and fail differently, which reads as `DIFFERENT` and so as `FAILED`, as today.

**The comparison.** It runs on the server, in `onShellStepCompleted`, before anything is skipped.

- From each run's output, take the *problem lines*: lines that name a repository path (optionally
  `:line:col` and a message), or that carry a known failure marker. Markers include Go
  `--- FAIL:`, `FAIL<TAB>pkg` and `panic:`, TypeScript `error TS`, the vitest/jest `FAIL` and `×`
  forms, and ESLint/clippy-style `path:line:col`.
- Normalize those lines: strip ANSI codes, durations, timestamps, temp and checkout paths, commit
  hashes, and line and column numbers.
- `SAME`: both runs exit non-zero, and the candidate's problem lines are a sub-multiset of the
  base's. Every problem occurs on the candidate no more often than on main, and the candidate has
  at least one. If neither output has a problem line, `SAME` requires the two normalized outputs to
  be equal.
- `BASE_PASSED`: the base run exits 0, so the red is new.
- `DIFFERENT`: anything else.
- `NOT_COMPARABLE`: no baseline came back (old runner, view could not be built, or a sandbox error).

**Result.** `SAME` sets the step to `PREEXISTING`. Every other outcome sets it to `FAILED` and keeps
today's skip of later stages. The step row keeps both exit codes, the shared problem lines and the
base sha.

| Status | Counts against the candidate? | Skips later stages? | Card row |
|---|---|---|---|
| `PREEXISTING` (new) | No | No | "Fails the same way on main (30a0a6c): src/runner-go/operation_catalog.go · not caused by this change" |
| `FAILED` | Yes | Yes | as today |

**Hard guardrails** are never `PREEXISTING` (choice 2). A guardrail that fails the same way on main
becomes `FAILED` with `baselineFailure`, and the existing attribution sends it to the coordinator
(`landing-fix-handoff.ts:190`). The coordinator fixes main first. The owner's "must pass" rule
keeps its meaning, and the owner still sees nothing.

**Masking risk.** A red on main can stop a run before it reaches the candidate's change. For
example, a package that does not compile on main never runs its tests on either side. Four things
limit this:

1. `PREEXISTING` never skips later steps.
2. Guardrails are never `PREEXISTING`.
3. The judging prompt gets a duty. For each `PREEXISTING` step, the reviewer confirms that the step
   still exercised the candidate's changed code. If it cannot confirm that, it amends the plan with
   a narrower step (§3.2).
4. The sub-multiset rule means a candidate that *adds* a problem line is `DIFFERENT`.

**Cost.** One more run of a failing step, and only of a failing one. Passing steps never pay. For
4fa1906 that is one more gofmt run, inside a step that took 126 s.

### 3.2 Reviewer self-repair: `policy_gate_amend_plan`

There is a third Turn-2 outcome beside a verdict:

```
policy_gate_amend_plan({
  reason,                       // why the plan, not the candidate, was wrong
  replace: [{ stepId, with: InspectionStep | null, why }],   // null = drop, needs a diff-based reason
  add:     [InspectionStep],    // optional extra coverage
})
```

**Limits.**

- `MAX_PLAN_AMENDMENTS = 2` per candidate, counted on the candidate (`plan_amend_count`). The
  judging prompt shows the rounds left.
- Only current steps that are `FAILED`, `INCONCLUSIVE`, `PREEXISTING` or `NEEDS_OWNER` can be
  replaced or dropped, and never a hard-guardrail step. `enforceHardGuardrailsInPlan` and
  `enforceWikiTrustOnPlanSkips` run on the amended plan exactly as in Turn 1.
- `PASSED` and `REUSED` steps stay as they are. They are facts about this tree.

**Effect, in one transaction.**

- The plan revision goes up by one, and `plan.amendments` gains
  `{ round, reason, replaced[{ stepId, byStepId, why }], at }`.
- Replaced rows become `AMENDED`, kept for the reviewer fold and never counted.
- New rows are created as `PENDING`.
- Rows that were `SKIPPED_UPSTREAM_FAIL` go back to `PENDING` in place. They never ran and carry no
  result.
- The candidate goes `JUDGING → VERIFYING` (a new transition).
- The earliest stage with pending work launches through the existing `launchStageInTx`.
- When the work finishes, `launchPolicyGateForJudging` resumes the same Policy Agent session for
  Turn 2 again. It already resumes, so the session remembers what it amended and why.

**Exhausted.** With no rounds left, Turn 2 can only sign a verdict. An incomplete `NEEDS_OWNER`
becomes `FAILED` (`VERIFICATION_INCOMPLETE`) under R2.

### 3.3 Routing

| Gate result | Verification | Today | New |
|---|---|---|---|
| `FAIL` | any | `FAILED` → landing-fix path | unchanged |
| amend | — | not possible | `JUDGING → VERIFYING`, rerun, then Turn 2 again |
| `PASS` (only possible when `COMPLETE` and no `NEEDS_OWNER` step) | complete | AUTOMATIC without an owner note → `LANDING`; ASK_OWNER or owner note → owner | unchanged, and the owner card carries the owner brief |
| `NEEDS_OWNER`, `PROMPT_INJECTION` | complete | owner | owner: urgent frame, Decline + Merge |
| `NEEDS_OWNER`, `PROMPT_INJECTION` | incomplete | owner, with a Merge that is refused | owner: urgent frame, Decline + "It's safe · let agents continue" |
| `NEEDS_OWNER`, other or no reason | **incomplete** | owner, or coordinator first and later escalated | **`FAILED` (`VERIFICATION_INCOMPLETE`) → landing-fix path. Never the owner.** |
| `NEEDS_OWNER`, other or no reason | complete; no owner note; project has a coordinator | coordinator first (12-12), `OWNER_JUDGMENT` only | coordinator first (12-12), including no reason |
| `NEEDS_OWNER`, other or no reason | complete; plan has an owner note, or no coordinator | owner | owner, with the question in owner terms |

**A verdict that names no reason.** Three places disagree today:

- the judging prompt (`policy-gate.ts:999`) and the tool schema's description
  (`landing_tools.go:446-449`) say an omitted reason "is treated as PROMPT_INJECTION" (the
  description also calls the field "Required with NEEDS_OWNER", but nothing enforces that);
- the server stores `NULL` and routes it straight to the owner;
- the web card draws the plain owner-review frame, not the urgent one.

The new reading has three parts:

1. **Schema.** The runner refuses a `NEEDS_OWNER` call without `needsOwnerReason` before it reaches
   the server. The description loses the "treated as PROMPT_INJECTION" sentence.
2. **Server default.** If an older runner still sends none, `validateGateVerdictInput` stores
   `OWNER_JUDGMENT`, with `reasonDefaulted: true` on the integration event.
3. **Routing.** R2 applies first, so an incomplete no-reason verdict goes to agents. A complete one
   is coordinator-first.

Injection must be a claim the reviewer makes and can point at, so silence cannot mean it.

Reading silence as `OWNER_JUDGMENT` does not open a hole. A reviewer steered by an injection could
already write `OWNER_JUDGMENT` or `PASS` outright, so the default gives an attacker nothing new. The
gate's defence is the reviewer recognising the injection, and the platform physics, which stay
unchanged: every check must pass, and nothing lands on an unverified tree.

### 3.4 What the owner sees

Every owner frame follows the same rules:

- **Buttons** come from `ownerActions`.
- **The text block is "What changes for you".** It shows `ownerBrief`, falling back to the plan's
  owner note.
- **`ownerBrief`** is a new verdict field (at most 600 characters). It is written for the owner:
  what is different for them after this lands, with no first person and no step names. The judging
  prompt requires it whenever the result will wait for the owner: ASK_OWNER, an owner note, or
  `NEEDS_OWNER`.
- **The reviewer's own summary** moves into the "Reviewer's plan and sign-off" fold.
- **The tree seal** is drawn only when verification is `COMPLETE`: "✓ 7 checks done on tree
  4fa1906 · 1 already failing on main".

| Frame | When | Title | Buttons |
|---|---|---|---|
| **N1 Decision** (new; replaces "Review this landing yourself") | Owner-held and landable: PASS under ASK_OWNER or with an owner note, or a complete NEEDS_OWNER that the owner holds | "Ready to merge into main · 11 tasks", plus "What changes for you" | Decline… · Merge into main |
| **C Coordinator handling** (12-12) | Coordinator-held, now always complete | "Coordinator is sorting out one check" | "Decide myself ›" reveals Decline… · Merge, both of which work |
| **D One question** (12-12) | Bound question, now only on landable candidates | "One question before landing into main" | The question's options, whose approve option works |
| **E1 Untrusted, complete** | `PROMPT_INJECTION`, landable | "The diff tried to steer the reviewer." | Decline… · Merge into main |
| **E2 Untrusted, incomplete** (new) | `PROMPT_INJECTION`, not landable | same, plus "N checks didn't run" | Decline… · It's safe · let agents continue |
| **G Declined** (12-12) | `DECLINED` | "You declined this landing" | none |

Two cards are **not** owner cards and never enter Needs you:

- **F Agents are fixing a check before this can land:** `FAILED` with `VERIFICATION_INCOMPLETE`. It
  shows who is fixing it (the coordinator, or the author's session with the existing, unused
  `FIXING_IN_AUTHOR` copy) and has no buttons. The checks that never ran read "Didn't run yet · runs
  on the fixed landing", not "Waits for the check above".
- **The running card's `PREEXISTING` row:** "Exit 1 on this tree · checking whether main fails the
  same way…" while the baseline runs, then "Fails the same way on main (30a0a6c): <file> · not
  caused by this change" with an "On main" badge (board frame V).

**"It's safe · let agents continue"** is a new owner-only door,
`POST /projects/:id/landings/:candidateId/clear-injection`. It records `injection_cleared_at/by`,
moves the candidate `AWAITING_OWNER → FAILED` (`VERIFICATION_INCOMPLETE`, a new transition) and
opens the landing-fix item. The next candidate's planning prompt then carries a server-written fact:
"the owner reviewed the content flagged on tree <sha7> and cleared it at <time>". It is not
reachable by agents (`refuseLandingCandidateActingSession`).

### 3.5 Why prompt injection still goes straight to the owner

1. **The coordinator is in the attack's audience.** An injection is text written to steer an agent
   that reads it. The coordinator is such an agent, and the text that fooled or alarmed the
   reviewer would be in front of it too. An agent's "it's fine" about content aimed at agents is not
   independent evidence.
2. **The coordinator holds more power than the reviewer.** It files tasks, runs commands, proposes
   policy changes and asks bound merge questions whose approve option merges. Handing it injected
   content widens what a successful injection could reach. The reviewer is read-only by
   construction.
3. **It can mean a compromised run.** The diff came from an agent session in the owner's account.
   Deciding whether to trust that work, and whether to look for other damage, is an account-risk
   decision. Under the owner's principle that is theirs.
4. **It is rare, and still clean.** There were 0 such verdicts since 12-11. Even here the button
   rule holds: Merge only when every check is done, otherwise "It's safe · let agents continue",
   which hands the work back to agents instead of asking the owner to approve unverified code.

### 3.6 Closing the remaining refusal doors

- **The policy revision moves while a candidate waits.** Today `updateProjectLandingPolicy` and
  `sealProjectLandingPolicyOnStart` (`project-landing-policy.ts:350, 449`) bump the revision and
  leave waiting candidates in place, and then Merge is refused with
  `LANDING_POLICY_REVISION_MISMATCH`. New: in the same transaction, every `AWAITING_OWNER` candidate
  of the project on an older revision is resubmitted. It goes through the same path as
  `landing_submit_candidate`, which supersedes the waiting one. Passed steps on the same tree can be
  `REUSED` by the new plan. Its open items are settled as stale (choice 7).
- **The serial line is busy (J1).** Today another candidate `LANDING` on the same `repo#branch`, from
  any project, turns Merge into a 409. New: the approve door records the approval (who, when, the
  CAS) and returns `{ state: 'AWAITING_OWNER', approvalQueued: true }`. The job that frees the line
  promotes the queued approval to `LANDING` once `assertLandTreePreconditions` passes again. The
  card says "Approved · lands after the landing ahead" (choice 8). Since migration 2355 the candidate
  is stored `QUEUED_TO_LAND`, in one first-come queue per line
  ([parallel landing queue](design/parallel-landing-queue.md) §3.3); the answers stay as described here.
  A Policy Gate PASS that needs no owner press (an `AUTOMATIC` policy, or inherited owner approval)
  queues the same way: `policy_gate_record_verdict` records the verdict and returns
  `landingQueued: true` instead of a 409, since the judging session cannot wait for the line.
  `queued_by` records who queued a candidate (`OWNER`, `AUTOMATIC` or
  `INHERITED_OWNER_APPROVAL`), and it lands on that authority only: nothing but the owner's own press
  lands as an owner approval, and an unknown origin lands nothing. A queued candidate whose tree, steps
  or policy revision no longer match when the line frees is re-gated or goes to agents. One that only
  lost its authority (the policy now asks the owner) stops being queued and asks the owner.
  The owner neither approved a queued PASS nor is asked to, so every reader shows it as `LANDING` with
  `landingQueued: true` and no job, although it is stored `QUEUED_TO_LAND` (J1 allows one stored
  `LANDING` per line). `approvalQueued` is the owner's approval alone.

## 4. The 4fa1906 case, step by step

The walk starts at the real plan with the real policy (ASK_OWNER, revision 4, owner note present).
"Owner cards" counts cards in front of the owner.

**Path A: the baseline proves the red was already on main** (the main path)

| # | What happens | State | Owner cards |
|---|---|---|---|
| A1 | Turn 1 plans the same 7 steps. The prompt now asks that `requiresOwnerReview` be written for the owner. | PLANNING → VERIFYING | 0 |
| A2 | gofmt exits 1 with `src/runner-go/operation_catalog.go`. The same job stages the baseline view (HEAD 4fa1906's commit, files `30a0a6c`) and re-runs the identical command: exit 1, the same one problem line. `SAME` → **PREEXISTING**. Proof: `bgj_e8424e667ebd`. A plain base checkout would have exited 0 (`bgj_9f73c25c3e42`). | step PREEXISTING, nothing skipped | 0 |
| A3 | Docs check, Go build and vet (guardrail) and local CI (guardrail) pass, as they did. | stage 0 done | 0 |
| A4 | Stage 1 runs instead of being skipped: the runner-go suite (guardrail), the apiserver/web specs and the real-CLI test. A new red there is compared the same way. A red that is new on the candidate is `FAILED` → Turn 2 → FAIL or amend → landing-fix path. | VERIFYING | 0 |
| A5 | Turn 2 sees every step PASSED or PREEXISTING, confirms the gofmt step still covered the changed file (masking duty), and signs **PASS** with an `ownerBrief`, for example: "Antigravity Auto, and bg_run on Cursor, DeepSeek Harness, Grok and Antigravity, now start routine shell commands without asking you. A hand-written classifier decides what counts as routine. Antigravity Auto and Accept Edits also approve file edits anywhere under your Drive folders. If the classifier misses, an agent could write outside its workspace without a card." | JUDGING | 0 |
| A6a | **If the policy were AUTOMATIC with no owner note:** `canAutoLand` → `LANDING` → `LANDED`. | LANDED | **0** |
| A6b | **The project's real policy (ASK_OWNER) and the plan's owner note:** `AWAITING_OWNER`, held by the owner, frame **N1**. All checks are done, the brief says what Auto mode now does differently, and both Decline… and Merge into main are accepted. This card is the approval the owner's own policy asks for. Removing it would override their setting. The gofmt red added nothing to it. | AWAITING_OWNER | 1, from policy; **0 from the failure** |

**Path B: the baseline cannot compare** (an older runner, or a candidate that added files the
command names)

| # | What happens | State | Owner cards |
|---|---|---|---|
| B2 | gofmt is `FAILED` (`NOT_COMPARABLE`). Stage 1 is skipped as today. | JUDGING | 0 |
| B3 | Turn 2 knows its step checked whole files; it said so in the real summary. It calls `policy_gate_amend_plan`, round 1 of 2. "gofmt clean on modified Go files" is replaced by "No new gofmt drift on changed Go files": for each changed file, the lines `gofmt -d` would change are the same as on base. The three skipped steps go back to `PENDING`. | JUDGING → VERIFYING | 0 |
| B4 | The amended step passes. Its 52 drift lines are identical on base and candidate (`bgj_865ee45ec243`). Stage 1 runs, Turn 2 signs PASS, and the ending is A6a or A6b. | → as A6 | 0 |

**Path C: nobody settles it in the gate** (rounds spent, or the reviewer cannot see its mistake)

| # | What happens | State | Owner cards |
|---|---|---|---|
| C3 | Turn 2 signs `NEEDS_OWNER` with any reason except `PROMPT_INJECTION`, or with none, while 4 steps are not done. R2 records `FAILED` with `VERIFICATION_INCOMPLETE`. | FAILED | 0 |
| C4 | `openCandidateFailureItemInTx` attributes it. The author's task session gets it when one task is to blame and can take it; otherwise the coordinator does. The card shows frame F, with no buttons. | landing-fix | 0 |
| C5 | The agent runs `gofmt -w` on `operation_catalog.go` and resubmits. This is what the coordinator did by hand (35Dv1yHpz3FjDtHDnPmuD, candidate 3AhwCp1j). The new candidate supersedes the old one, and its gofmt step passes. | new candidate | **0** |

In all three paths the gofmt failure produces no owner card. Under the project's ASK_OWNER policy
the owner sees exactly one card. It comes after every check, it carries a question about their own
risk, and both of its buttons work.

## 5. State machines

### 5.1 Candidate

```mermaid
stateDiagram-v2
  [*] --> PREPARING
  PREPARING --> PLANNING
  PLANNING --> VERIFYING
  PLANNING --> JUDGING: every step REUSED
  VERIFYING --> JUDGING
  JUDGING --> VERIFYING: amend, ≤ 2 rounds (new)
  JUDGING --> LANDING: PASS, AUTOMATIC
  JUDGING --> AWAITING_OWNER: only if mayReachOwner (R1, R3)
  JUDGING --> FAILED: FAIL, or NEEDS_OWNER while incomplete (R2, new)
  AWAITING_OWNER --> LANDING: Merge, a bound answer, or a queued approval
  AWAITING_OWNER --> DECLINED: Decline
  AWAITING_OWNER --> FAILED: owner clears an injection (new)
  AWAITING_OWNER --> SUPERSEDED: resubmit, or policy revision moved (R4)
  AWAITING_OWNER --> CANCELLED
  LANDING --> PULL_REQUEST
  LANDING --> LANDED
  LANDING --> FAILED
  PULL_REQUEST --> LANDED
```

New entries in `CANDIDATE_TRANSITIONS`: `JUDGING → VERIFYING` and `AWAITING_OWNER → FAILED`. The
second is used only by the clear-injection door and the one-time deploy reconcile (§7).
`AWAITING_OWNER` keeps its meaning. What changes is the invariant: an owner-held `AWAITING_OWNER`
is always landable, unless it is an injection.

### 5.2 Step

```mermaid
stateDiagram-v2
  [*] --> PENDING
  PENDING --> RUNNING
  RUNNING --> PASSED: exit 0
  RUNNING --> PREEXISTING: exit ≠ 0, SAME in the baseline view (new)
  RUNNING --> FAILED: exit ≠ 0 and BASE_PASSED / DIFFERENT / NOT_COMPARABLE, or a guardrail
  RUNNING --> INCONCLUSIVE
  RUNNING --> NEEDS_OWNER: agent check
  PENDING --> SKIPPED_UPSTREAM_FAIL: an earlier stage has FAILED or INCONCLUSIVE
  SKIPPED_UPSTREAM_FAIL --> PENDING: amendment re-queues it (new)
  FAILED --> AMENDED: replaced by the reviewer (new)
  INCONCLUSIVE --> AMENDED
  PREEXISTING --> AMENDED
  NEEDS_OWNER --> AMENDED
```

What skips later stages:

- **Today:** `FAILED`, `INCONCLUSIVE` and `NEEDS_OWNER` (`policy-gate.service.ts:921-939`).
- **New:** only a final `FAILED` or `INCONCLUSIVE`. `NEEDS_OWNER` is a question, not a red, so the
  remaining checks still run and the candidate can reach the coordinator complete.

## 6. Today vs new

| | Today | New |
|---|---|---|
| A red already on main | `FAILED`; skips every later stage, guardrails included | `PREEXISTING` when the baseline view fails the same way; nothing skipped |
| The reviewer's own plan was wrong | Sign NEEDS_OWNER; a person sorts it out | Amend the plan, at most 2 rounds |
| NEEDS_OWNER with checks unfinished | Owner, or coordinator then owner on escalation | `FAILED` (`VERIFICATION_INCOMPLETE`) → author or coordinator |
| Verdict with no reason | Prompt says PROMPT_INJECTION; server routes to the owner; card shows plain review | Required in the schema; a missing one defaults to `OWNER_JUDGMENT` |
| Which buttons the owner sees | Approve and decline for every `AWAITING_OWNER` | `ownerActions`, the merge door's own check |
| Text on the owner card | The reviewer's first-person summary, "Why it stopped" | "What changes for you" (`ownerBrief`, or the plan's owner note) |
| The plan's owner note | Stored, routes the candidate, never shown on web | Shown as the question when there is no brief |
| A bound question on a candidate that is not landable | Allowed; its approve option ends STALE | Refused when asked (`LANDING_CANDIDATE_NOT_LANDABLE`) |
| Escalating a coordinator-held candidate | Any | Only if landable |
| Policy revision moves while a candidate waits | Merge refused (`LANDING_POLICY_REVISION_MISMATCH`) | Re-gated in the same transaction |
| J1 busy when the owner presses Merge | 409 error on the card | Approval queued; lands when the line frees |
| Injection with checks unfinished | Merge that is refused | "It's safe · let agents continue" |

## 7. The 12-12 coordinator-first ruling, and how this extends it

**What 12-12 decided.** The owner took every recommendation on
`docs/mocks/landing-card-needs-owner`. The server change was migration 2287; the web change was
`OWNER_REVIEW_LANDING_COPY` and frames C, D, E and G.

- `NEEDS_OWNER` goes to the coordinator first when the reason is `OWNER_JUDGMENT`, the plan did not
  ask for owner review, and the project has a coordinator.
- The owner sees it through the coordinator's bound question, or when it escalates after
  `exceptionEscalationSeconds` or the coordinator lets go.
- `PROMPT_INJECTION` and plan-requested reviews go straight to the owner.
- The question is in the card and in Needs you. "Decide myself ›" is quiet. Decline offers "Needs
  changes" or "Don't land", plus a note, and the coordinator is told why. The reviewer's text and the
  passed shell rows are folded. Web goes first, and the natives get their own boards.

**What it did not cover: completeness.** Under 12-12, a coordinator-held candidate could have
skipped checks. Its bound question's approve option was then refused (`approveFromOwnerAnswer` →
STALE). "Decide myself ›" revealed a refused Merge, and escalation surfaced the incomplete
candidate to the owner. A plan's owner note sent the candidate straight to the owner whatever its
checks said. That is how 4fa1906 got there.

**How this extends it.**

1. A completeness gate (R2) runs *before* the 12-12 routing. Incomplete work goes to agents through
   the landing-fix path that already exists.
2. A missing reason now counts as `OWNER_JUDGMENT`, so it is coordinator-first when complete.
3. Bound questions and escalation require a landable candidate.
4. Every frame's buttons come from `ownerActions`, including "Decide myself ›".
5. The owner's text is written for the owner (`ownerBrief`).
6. The owner-review frame becomes N1, a decision with a question, and exists only when Merge works.

**What it keeps.** Coordinator-first for complete judgments, escalation timing, frames C, D and G,
decline reasons and kinds, `PROMPT_INJECTION` going to the owner, and plan-requested review going to
the owner. The last now goes there only when complete; the note becomes the question.

## 8. Data and DTO changes

### 8.1 Database (one additive migration)

The migration number is chosen at implementation time, after checking main, `project/*` and the
pushed `orbit/*` branches for collisions. It is additive: older apiservers never read the new
columns, and every existing row satisfies the new CHECKs.

- `project_landing_plan_step_status_chk` (from 2230) is restated with `'PREEXISTING'` and
  `'AMENDED'` added.
- `project_landing_plan_step` gains:
  - `baseline_outcome` (`SAME|BASE_PASSED|DIFFERENT|NOT_COMPARABLE`, NULL until a failing run
    reports);
  - `baseline_exit_code`;
  - `baseline_summary` (the shared problem lines, ≤ 2 KB);
  - `failure_fingerprint jsonb` (`{ exitCode, problemLines[] }`);
  - `plan_revision int NOT NULL DEFAULT 1`;
  - `amended_by_step_id uuid NULL`.
- `project_landing_plan` gains `revision int NOT NULL DEFAULT 1` and
  `amendments jsonb NOT NULL DEFAULT '[]'`.
- `project_landing_candidate` gains:
  - `plan_amend_count int NOT NULL DEFAULT 0`;
  - `owner_brief text NULL` (≤ 600);
  - `injection_cleared_at timestamptz NULL` and `injection_cleared_by_user_id uuid NULL`;
  - `owner_approval_queued_at timestamptz NULL` (choice 8);
  - `approval_queued_by text NULL` (migration 2354, §3.6).
    Migration 2355 replaced these two with `queued_to_land_at` and `queued_by`; they are no longer read or written.
- `failure_code` has no CHECK constraint. `VERIFICATION_INCOMPLETE` is added in code only.

### 8.2 Shared enums

- `src/shared/src/enums.ts:584`: `LANDING_PLAN_STEP_STATUSES` gains `PREEXISTING` and `AMENDED`.
- `CANDIDATE_FAILURE_CODES` (`landing-candidate.ts:33-47`) gains `VERIFICATION_INCOMPLETE`.
- New `BASELINE_OUTCOMES`.

### 8.3 DTO (`src/shared/src/dto.ts:6110-6230`)

```ts
ProjectLandingPlanStepDto += {
  baseline: { outcome: 'RUNNING' | BaselineOutcome; baseSha7: string; exitCode: number | null; summary: string | null } | null;
  planRevision: number;
  amendedByStepId: string | null;
}
ProjectLandingPlanDto += {
  revision: number;
  amendments: Array<{ round: number; reason: string; replaced: Array<{ stepId: string; byStepId: string | null; why: string }>; at: string }>;
}
ProjectLandingCandidateDto += {
  verification: 'IN_PROGRESS' | 'COMPLETE' | 'INCOMPLETE';
  ownerActions: { merge: boolean; decline: boolean; clearInjection: boolean } | null;  // null unless AWAITING_OWNER
  ownerBrief: string | null;
  planAmendCount: number;
  approvalQueued: boolean;
  landingQueued?: true;  // a queued PASS, shown as LANDING (§3.6)
}
```

Clients must treat a missing `ownerActions` from an older server as `{ merge: true, decline: true,
clearInjection: false }`, which is today's behaviour.

### 8.4 Runner protocol and tools

- **`LANDING_STEP_SHELL` payload** gains `baselineTreeSha`. The result gains
  `baseline: { exitCode, outputTail, durationMs } | { error }`.
- **`policy_gate_record_verdict`** gains `ownerBrief`. Its `needsOwnerReason` description drops
  "Omitted is treated as PROMPT_INJECTION" and says the field is required with `NEEDS_OWNER`.
- **`policy_gate_amend_plan`** is a new tool, added to:
  - the POLICY_GATE allowlist: `landing-mcp-allowlist.guard.ts`, `mcp_landing_allowlist_test.go`;
  - the operation catalog: `operation_catalog.go:274-296` and the entry near `:5310`;
  - the runner-api route the tool calls.

## 9. Migration and rollout

1. **Migration** (§8.1), additive.
2. **Deploy-time reconcile.** One idempotent pass moves any `AWAITING_OWNER` candidate that is not
   `PROMPT_INJECTION` and not landable to `FAILED` (`VERIFICATION_INCOMPLETE`) and opens its
   landing-fix item. Production had 0 such rows on 2026-12-13; the pass is there for whatever is
   waiting on deploy day.
3. **Order.** The server comes first. A runner release then carries the baseline view, the amend
   tool and the verdict schema. The server handles old runners: no baseline means `NOT_COMPARABLE`;
   no amend tool means the reviewer only has verdicts, and R2 still routes incomplete work to
   agents; a missing reason defaults to `OWNER_JUDGMENT`.
4. **Clients.**
   - Web ships with the server.
   - The natives (macOS/iOS `InlineLandingCandidateCardView.swift:58-59`, Android
     `InlineLandingCardView.kt`) draw approve and decline for every `awaitingOwner`. After the server
     change, the only owner-held candidate they could draw a refused Merge on is E2 (injection,
     incomplete), and that has had 0 production cases. Choice 9 decides whether the small native
     change ships with the server (read `ownerActions.merge` and hide Merge when it is false) or
     waits for their boards.
5. **Copy.** New strings go in `OWNER_REVIEW_LANDING_COPY`, which is web-only and outside the
   parity test, until the natives port them (12-12 Q5).

## 10. Every place that changes

Line numbers are at `30a0a6c458`.

**`src/apiserver/src/projects/policy-gate.service.ts`**

- **`submitPlan` (382-790).** Extract the plan validation it runs into `validatePlanSteps(...)`:
  - `enforceHardGuardrailsInPlan` (409);
  - the sandbox refusal (413-424);
  - `enforceWikiTrustOnPlanSkips` (470-479);
  - the REUSED checks (525-602).

  `amendPlan` runs the same validation. Steps are created with `plan_revision = 1` (606-689).
- **New `amendPlan(...)`, the Turn-2 tool handler.** It checks the rounds and the replaceable
  statuses, sets `AMENDED`, re-queues the skipped steps, raises the plan revision, moves the
  candidate `JUDGING → VERIFYING` and launches through `launchStageInTx`.
- **`advanceAfterStepFinished` (801-1047).**
  - 900-911 still skips after a final `FAILED`. `PREEXISTING` is a different status, so it never
    triggers.
  - 921-939 `stageHadProblem` drops `NEEDS_OWNER`. Only `FAILED` and `INCONCLUSIVE` skip later
    stages.
  - Every read of "the steps" filters out `AMENDED` (901, 914, 921, 944, 952-1000).
- **`launchPolicyGateForJudging` (1055-1195) and `buildStepJudgingReceipts` (2495-2565).** Receipts
  carry `PREEXISTING` with its baseline evidence (base sha, both exit codes, the shared problem
  lines), the amendment history and the rounds left.
- **`recordVerdict` (1201-1578).**
  - 1226 reads `ownerBrief` and the defaulted reason.
  - 1274-1287 also selects each step's `finishedAt` and status for `verificationOf`.
  - 1336-1382 puts R2 first: an incomplete non-injection verdict becomes `FAILED`
    (`VERIFICATION_INCOMPLETE`) through `openCandidateFailureItemInTx`, reusing the FAIL branch's
    shape at 1291-1334. `coordinatorFirst` keeps its three 12-12 conditions, with a missing reason
    now read as `OWNER_JUDGMENT`. `owner_brief` is stored.
  - 1385 `assertStepsAllowPassVerdict` accepts `PREEXISTING` and ignores `AMENDED`.
  - 1425-1446 store `owner_brief` on the PASS → owner path.
  - 1548-1564 need no change: the FAILED path already delivers its item, and the owner is pushed
    only when the owner holds the candidate.
- **`handlePolicyGateSessionEnded` (1588-1726).** A Turn-2 session that ends after a successful
  amend (candidate `VERIFYING`) is not a gate failure, and its retry budget is per turn.
- **`launchStageInTx` (1859-1957).** The SHELL job payload gains `baselineTreeSha`.

**`src/apiserver/src/projects/landing-candidate.ts`**

- `CANDIDATE_FAILURE_CODES` (33-47) gains `VERIFICATION_INCOMPLETE`.
- `CANDIDATE_TRANSITIONS` (106-120) gains `JUDGING → VERIFYING` and `AWAITING_OWNER → FAILED`.
- `assertLandTreePreconditions` (419-527) is split into the pure `landTreePreconditionFailure` and a
  thin throw. At 465-468, `PREEXISTING` is accepted and `AMENDED` ignored. The doc comment at
  419-431 is updated.
- New `verificationOf`, `ownerActionsFor` and `mayReachOwner` (§2.3).
- `awaitingOwnerCandidateTitle` (612-622), the title of the Needs-you item and the push, becomes
  owner terms:
  - `NEEDS_OWNER`: "Landing into main needs your decision";
  - injection: "The diff tried to steer the reviewer · landing into main";
  - PASS: unchanged.

**The Policy Agent prompt: `src/apiserver/src/projects/policy-gate.ts`**

- **`renderPolicyGatePlanningPrompt` and `renderPlanningPrompt` (532-642)** gain a section "How a failing step is judged":
  - a failing SHELL step is re-run in a baseline view (base content, candidate HEAD);
  - prefer commands whose failure output names one problem per line;
  - a check meant to ignore pre-existing drift must check changed lines, not whole files;
  - `requiresOwnerReview` is shown to the owner verbatim as "What changes for you", so write it in
    their terms.
- **`renderJudgingPrompt` (988-1061)** explains:
  - the `PREEXISTING` and `AMENDED` statuses;
  - the amend tool and the rounds left;
  - "do not sign NEEDS_OWNER for your own plan's mistake: amend it";
  - that an incomplete `NEEDS_OWNER` goes to agents, never the owner;
  - the masking duty for `PREEXISTING` steps;
  - the `ownerBrief` duty.

  "Leaving it out is treated as `PROMPT_INJECTION`." becomes "needsOwnerReason is required with
  NEEDS_OWNER; use PROMPT_INJECTION only when you can name the untrusted content".
- **New `MAX_PLAN_AMENDMENTS = 2`**, next to `MAX_POLICY_GATE_RETRIES` (35).
- **`StepJudgingReceipt` (948)** gains the baseline fields.
- **`NEEDS_OWNER_REASONS` (1501)**: its documentation changes; the values stay.
- **`validateGateVerdictInput` (1504-1546)** adds `ownerBrief` (≤ 600) and defaults a missing reason.
- **`assertStepsAllowPassVerdict` (1548-1559)** accepts `PREEXISTING` and ignores `AMENDED`.
- **New `validateAmendment`** reuses `enforceHardGuardrailsInPlan` (1406-1446) and
  `enforceWikiTrustOnPlanSkips` (1458-1494).

**`src/web/src/components/CandidateReceiptCard.tsx`**

- **`ownerButtons` (891-910)** draws Merge only when `ownerActions.merge`, Decline when
  `ownerActions.decline`, and "It's safe · let agents continue" when `ownerActions.clearInjection`.
- **The owner-review block (961-1073):**
  - 964: `why` becomes the owner brief (`ownerBrief ?? plan.requiresOwnerNote`) under "What changes
    for you".
  - 1007-1012: "Why it stopped" leaves the owner frames. The 12-12 coordinator frame C keeps it.
  - 1044-1068: the foot draws the seal only when `verification === 'COMPLETE'`. "Decide myself ›"
    reveals the `ownerActions` buttons.
- **The full card (1075-1231):**
  - The owner-held PASS card gets the "What changes for you" block above the steps.
  - The foot at 1189-1199 uses the same seal rule and `ownerActions`.
- **`stepRow` (654-717):**
  - a `PREEXISTING` glyph, an "On main" badge and the sub-line;
  - "…checking whether main fails the same way…" while `baseline.outcome === 'RUNNING'`.
- **The fold (720-722):** `PREEXISTING` rows stay visible next to the folded passed rows. `AMENDED`
  rows appear only in the reviewer fold, as "Replaced by the reviewer".
- **`errorAlert` (879):** `CANDIDATE_NOT_AWAITING_OWNER` refetches and shows "This landing moved
  on" instead of an error.
- **New frame F** for `VERIFICATION_INCOMPLETE`, using `FIXING_IN_AUTHOR` or "Coordinator is fixing a
  check".

**`src/web/src/lib/landingPolicy.ts`**

- **`ownerReviewMode` (420-428):**
  - `'owner-review'` becomes `'decision'`, returned only when `ownerActions.merge`;
  - an owner-held PASS with an owner brief also returns `'decision'` (today it returns `null` at
    428);
  - `'untrusted'` stays and splits into E1 or E2 by `ownerActions.clearInjection`.
- **`ownerReviewStagePills` (457-473)** labels the `'decision'` mode.
- **`candidateStagePills` (476+)** counts `PREEXISTING` as done and leaves `AMENDED` out of the
  totals.
- **`OWNER_REVIEW_LANDING_COPY` (197-250)** gains:
  - `WHAT_CHANGES_FOR_YOU`, `FAILS_SAME_ON_MAIN(sha7)`, `CHECKING_MAIN`, `ON_MAIN_BADGE`;
  - `CHECKS_DONE(n, sha7)`, `ALREADY_ON_MAIN(k)`;
  - `LET_AGENTS_CONTINUE`, `CHECKS_DIDNT_RUN(n)`;
  - `AGENTS_FIXING`, `MOVED_ON`, `REPLACED_BY_REVIEWER`, `APPROVED_WAITS_FOR_LINE`.

  It loses `REVIEW_YOURSELF`.

**Also changed**

- **`landing-candidate.service.ts`:**
  - `onShellStepCompleted` (~1150-1256) classifies a failure with its baseline *before* the skip at
    1212-1221 and stores the outcome;
  - `approveCandidate` (1293-1475) queues the approval on J1;
  - new `clearInjection` door;
  - `surfaceOwnerReviewsDue` (2907-2960) surfaces only landable candidates.
- **`landing-fix-handoff.ts`:** `attributeCandidateFailure` (180-241) attributes
  `VERIFICATION_INCOMPLETE` by its FAILED and INCONCLUSIVE steps; with none, the coordinator gets it.
  `openCandidateFailureItemInTx` (532-705) and `candidateLandingFixMessage` (800) name the checks
  that never ran.
- **`project-open-item.service.ts`:** `landingApprovalBindingFor` (1949-2003) refuses a candidate
  that is not landable.
- **`project-landing-policy.ts`:** at 350 and 449, waiting candidates are re-gated in the same
  transaction.
- **`landing-candidate-dto.ts`:** `hydrateLandingCandidateDtos` (137+, 368-369) writes the new
  fields.
- **`landing-candidate.controller.ts`:** a new `@Post(':candidateId/clear-injection')` next to
  81-123.
- **Runner:**
  - `src/runner-go/integrate_candidate.go`: `landingStepShellOnce` (367+) gets the baseline view;
  - `src/runner-go/landing_tools.go`: the schemas (359-450) and handlers (531-580);
  - allowlists and catalog as in §8.4.
- **Natives:** choice 9.

## 11. Open choices

Each choice has a recommended default. Accepting all defaults is one answer.

| # | Choice | A | B | Recommended |
|---|---|---|---|---|
| 1 | How a pre-existing red is recorded | A new step status, `PREEXISTING`, shown as "Fails the same way on main" | Reuse `PASSED` with a `preexisting` flag | **A**. A red is not a pass. Clients, receipts and the prompt can tell them apart without a second field. |
| 2 | Hard guardrails and `PREEXISTING` | A guardrail that fails the same way on main is still `FAILED` (`baselineFailure`), and the coordinator fixes main first | Treat guardrails like any step | **A**. The owner's "must pass" keeps its meaning, and the owner is still not involved. |
| 3 | When two failures count as the same | Problem lines: the candidate's are a sub-multiset of main's, with an exact-output fallback | The whole normalized output must be equal | **A**. Test suites print passing lines a candidate legitimately adds, so B misses every pre-existing test failure (the pg spec case). A still catches any *added* problem. |
| 4 | Amendment rounds per candidate | 2 | 1 | **A**. One round to fix the plan and one to fix the fix. Each round is a full rerun, so more costs time. |
| 5 | A `NEEDS_OWNER` with no reason | Read as `OWNER_JUDGMENT`; the schema requires the field | Refuse the verdict, and the reviewer must re-sign | **A**. Old runners cannot send the field. Refusing risks `GATE_SESSION_FAILED` for nothing, and an attacker gains nothing (§3.3). |
| 6 | Who writes the owner's question | The reviewer's `ownerBrief`, falling back to the plan's owner note | The coordinator always writes it | **A**. The reviewer is the independent reader of the diff. The coordinator still writes its own bound questions (frame D). |
| 7 | The policy revision moves while a candidate waits | Re-gate automatically in the same transaction | Supersede, and the coordinator resubmits | **A**. No agent turn is needed, and steps passed on the same tree can be reused. |
| 8 | J1 busy when the owner presses Merge | Queue the approval; it lands when the line frees | Keep the 409, with a clearer message | **A**. B is still a refused button. |
| 9 | Natives (macOS/iOS, Android) | Ship the `ownerActions` gating with the server release (hide Merge when false); full frames later with their own boards | Wait for the native boards | **A**. It is a few lines per client and closes the last refused button. The 12-12 Q5 order is kept for the frames themselves. |
| 10 | An injection with checks unfinished | Decline plus "It's safe · let agents continue" | Decline only | **A**. B hides the way forward behind Decline → "Needs changes", which was the 4fa1906 problem. |

## 12. How the implementation will be verified

- **Equivalence test.** For every combination of candidate state, step statuses (over a small
  alphabet), verdict, reason, policy revision and confirmation, `ownerActions.merge === true` if and
  only if `assertLandTreePreconditions(OWNER_APPROVE)` does not throw. This is the acceptance
  criterion "no owner-facing button can be refused", written as a test.
- **Routing spec** (`recordVerdict`):
  - an incomplete `NEEDS_OWNER` → `FAILED`/`VERIFICATION_INCOMPLETE` plus an item, for every reason
    except `PROMPT_INJECTION` and for none;
  - a complete one → coordinator-first;
  - an injection → owner.

  Plus `surfaceOwnerReviewsDue` and `landingApprovalBindingFor` with a candidate that is not
  landable.
- **Baseline.**
  - A runner test builds a fixture repository that copies 4fa1906's shape: a file with gofmt drift
    on base, and a candidate that edits it cleanly. It asserts `SAME`. A twin with a new drift line
    asserts `DIFFERENT`.
  - A server unit test checks the comparison against the 56 FAILED step outputs recorded since
    12-11.
- **Amend.** Rounds, guardrail immutability, wiki trust on dropped steps, re-queue of skipped steps,
  and `JUDGING → VERIFYING → JUDGING` on a resumed session.
- **Web.** A card with `ownerActions.merge === false` draws no Merge. N1 draws the brief. The copy
  test stays green.

## 13. Sources

All production reads were read only, on 2026-12-13.

- **Production rows:** candidate `2p5sx7XzIdBASzT1D5aYJ3` (state, verdict, reason, holder, plan,
  steps, gate summary), project 35CavwIunNHkqyXQztqkK's landing policy, candidate
  `3AhwCp1j8JEhXHEVWKCW5v`, and the counts in §1.4.
- **Proofs**, run on this task's runner:
  - `bgj_865ee45ec243`: merge-tree reproduces tree 4fa1906; all 17 changed runner-go files exist on
    base; candidate and scoped-base both list `operation_catalog.go` with identical 52-line
    `gofmt -d` hunks; 23 runner-go files fail `gofmt -l` on base.
  - `bgj_9f73c25c3e42`: the step's exact command at base HEAD prints nothing and exits 0.
  - `bgj_e8424e667ebd`: the baseline view (HEAD = candidate, index = `30a0a6c458^{tree}`) lists
    `operation_catalog.go`, exits 1, and has the same 52 lines.
- **Wiki:**
  - "Upstream PG spec failure blocks full policy gate sign-off" (35DjsLlngNZSnbHNj7peh);
  - "Owner approval overrides NEEDS_OWNER on landing merge" (35DhPCi1kSrR4A5fMTALw). This design
    keeps that decision: an owner can still approve a `NEEDS_OWNER` judgment, but never a red or
    unfinished check.
- **Noticed, not changed here:** the runner's verdict handler forwards only `notes` and
  `needsOwnerReason` (`landing_tools.go`, `copyIfPresent`). The apiserver also accepts
  `attributedTaskId` and `baselineFailure`, but they never arrive from a reviewer today.
