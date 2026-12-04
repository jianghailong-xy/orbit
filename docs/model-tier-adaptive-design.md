# Adaptive model tiers: a row moves up or down by how it performs

**Status**: design (2026-12-03), amended the same day with the owner's rulings on it. The owner first
ruled on the two open questions (§2 a, b). On reading the design the owner then ruled that no model may starve (§2 c:
own-tier exploration, §6.7 to §6.12), decided the four points of §12 as recommended (§2 d), and ruled out an
observe-only period (§2 e, §13). Later that day the owner set own-tier exploration's share to 20 % of an explored
tier's eligible first runs, twice a tier trial's (§2 f; §6.11 and §11 are recomputed for it), and approved the one
point the amendment had left open (§2 g, §12). The implementation follows §14.

> **Words.** A **row** is one model of the model tier table (`model_tier`,
> [`model-tier-table-design.md`](./model-tier-table-design.md)); its **tiers** are the sizes S / M / L / XL it serves,
> and its **top tier** is the highest of them. The **asked tier** of a run is the tier its route decision asked
> (`task_route_decision.level`); the **tier it ran at** is the tier of the pick's own row (`pick_level`, §1.3). A
> **sample** is one task's first counted work run (§3.1). The **bar** is what the other models achieved on the same
> kind of work at the same tier (§4.1). A **tier trial** is one run of a task of tier T+1 on a row whose top tier is
> T; an **episode** is the series of tier trials of one row at one tier. A **promotion** adds the tier above a row's
> top tier, a **demotion** removes its top tier, and a **benched** row is no longer routed automatically.
>
> A **cell** is one row at one of its tiers. A run that asked tier T and ran at T on the row is one of the row's
> **own-tier samples** there: a **regular sample** when the router picked the row, an **exploration sample** when a
> draw gave it the run (an **exploration run**, §6.7). A cell is **shown worse** when the demotion test of §4.3 holds
> at that tier; otherwise it is **below the minimum** while it has fewer than 20 own-tier samples, and **in the
> share** of its tier from 20 on (§6.7, §6.10).
>
> "Trial" already has two other meanings in Orbit, and neither is meant here: the one run that tests a blocked account
> ([`routing-account-health-design.md`](./routing-account-health-design.md) §6.5) and OpenCode's free-model trial.
> Every line this design writes says **tier trial**.

## 0. One-page summary

- **The request.** "If another model, such as DeepSeek V4.1 Flash, performs well, try giving it more advanced tasks;
  when it performs poorly, give it lower-level tasks afterwards." Today a row's tiers are static: Admin edits them and
  routing never reads how a model did.
- **The signal** (§3). A sample is a task's first counted work run, attributed to the tier the run ran at. It passes
  when the task is done with that one run and nothing was sent back; it fails as soon as a failure, a FAIL verdict, a
  send-back or a second run is recorded. Usage-limit, capacity, account, transport and admission failures count as
  nothing. Samples at a row's own tier are weighted with a 30-day half-life over a 90-day window. SubAgent ratings
  never move a row; a clearly poor rating record only stops a row from being tried higher.
- **The comparison** (§4). A row is compared with what the other models did at the same tier, never with a fixed pass
  rate. The test is an interval on the difference of the two pass rates (Newcombe's, built from two Wilson intervals)
  against a margin of 10 points.
  - *Promote* when 30 to 50 tier-trial samples show the row is not more than 10 points worse (one-sided 90 %).
  - *Demote* when 15 or more samples at its top tier show it is more than 10 points worse (one-sided 95 %).
  - One tier per change. 30 days between promotions, 3 days between demotions, 60 days before a failed tier is tried
    again. A row that fails at S, its only tier, is benched on 20 samples.
- **Tier trials** (§6.1 to §6.6). One eligible task in ten (a seeded draw on the task id) at tier T+1 runs on the row
  being tried, only on first runs of tasks accepted by a command or by evidence judgment. The seven in ten that no
  draw can take are the control arm, so a trial is compared with the same kind of task in the same weeks. At most 3
  trial runs a day and 50 per episode; the expected number of failed trial runs per episode is at most 11.5, and each
  costs one extra run at the asked tier. A trial is always exactly one tier below the asked tier, so it stays inside
  the one-tier floor, and a failed trial is re-run at the asked tier by the normal escalation rule.
- **No row starves** (§6.7 to §6.12; the owner, §2 c). Within a tier the router's order is fixed and an Agent's own
  engine keeps its runs, so most rows never ran at their own tier and were never judged (§1.5). A second band of the
  same draw, one eligible first run in five (the owner, §2 f), gives eligible first runs at tier T to the rows of T: first to the cell that has waited longest below 20
  own-tier samples, then to the row with the least evidence among those not shown worse. The second part is how a row
  that holds its own keeps a share of its tier. A drawn run takes the place of the Agent's own engine in the pick; it
  runs on a subscription where one offers the model and on a metered key only while the cell is below the minimum; it
  runs at exactly the asked tier; it goes only to an account with room. At most 3 runs a day per cell. SubAgent runs
  are not drawn: nothing accepts their result. A row shown worse ranks last in its tier; among the others the order
  is unchanged. At the task traffic read on 2026-12-03 the last row of tier M has the gate's 20 samples about 24 days
  after exploration starts, the last row of L after about 40 and the last row of S after about 106. S holds six of
  its eight rows at 20 at a time, and XL, with 1.2 eligible first runs a day, is not explored (§6.11).
- **Applying a change** (§7). A deterministic job on the leader apiserver evaluates once a day, writes the change to
  `model_tier` with its numbers and the tiers it replaced, and notifies every admin. The same job writes each cell's
  standing and each tier's exploration queue. Admin → Model tiers undoes the newest change of a row in one click,
  locks a row against automatic changes, and shows the history.
- **It depends on** `task_route_decision.pick_level` (orbit task 35873TxYHHFqUfzSgBTVZ, on `main` since 2026-12-03,
  §1.3): without the tier a run ran at, performance cannot be attributed. Evidence therefore starts on the day that
  column is deployed.
- **Checked numbers.** Every threshold was computed exactly (binomial enumeration, §11). A row equal to its
  peers is promoted by a trial 70 % of the time and wrongly demoted 0.8 % of the time; a row 30 points worse is
  demoted within 40 samples 88 % of the time and almost never promoted. Bringing a cell to the minimum costs no more
  failed runs than the normal pick would have had when the row is equal to its peers, and 15 to 17 when it fails
  every time, at which point it is cut off.
- **Decided** (§12). The owner decided the four points the first version asked about, and the one the amendment
  raised: a row shown worse below a top tier that cannot be measured (XL today) loses that top tier.
- **Plan** (§14): fifteen tasks after the prerequisite. Each piece is on from the day its code is deployed; nothing
  waits for an observation period (§13).

## 1. What exists today

Read on `origin/main` at `0b1757fb64` (2026-12-03), plus the two task branches named below. The amendment read the
router again at `5332365ec2` (§1.5), and once more at `943cabe768`, where both of those branches have landed: the
pick, the own-engine rule and the order within a fit are the same there.

### 1.1 The table and the three places a tier comes from

`model_tier` is server-wide: 19 rows as its migrations seed them (what Admin has edited on production since was not
read), each with a position, a name, its ids and rule keys, `tiers` (tier → effort), `measured_on`, and `added_by`
(`initial`, `admin` or `schedule`). Routing reads an in-memory copy that is at most 30 seconds old (`ModelTierTable`,
`REREAD_MS`). A candidate's tier comes from one of three places, and the difference matters for this design:

| Where the model is listed | Its tier | Source |
|---|---|---|
| A built-in engine's catalogue (Claude Code, Codex, Kimi, OpenCode, Antigravity, DeepSeek Harness, Cursor) | every tier of its row, each at the row's effort for that tier, clamped to the model's own levels (`modelTierRows`) | the table |
| The same, for a model the owner tiered by hand | one tier, the owner's (`withOwnerTiers`, `builtinModelTiers`) | the owner |
| A key's own model list | **one** tier and no effort: the preset's shipped tier, else the owner's (`model_provider.model_tiers`), else the **lowest** tier of the row (`keyModelRow`) | the preset, the owner, or the table |

So "DeepSeek V4.1 Flash at S and M" is true of the table row, and it is what an engine catalogue that lists one of its
three ids reads. On the `deepseek` API key, where the model runs in production, the preset ships `deepseek-flash` at
tier **M**, and that one tier is what routing uses there. §7.3 settles how a change of the row reaches each of the
three.

### 1.2 Quality is displayed, never routed on

`model-quality.ts` shows each owner, per provider × engine × model, the first-pass rate of the tasks done in the last
90 days (`taskFirstPassByModel`) and SubAgent ratings weighted with a 30-day half-life. `routeTaskRun` and
`routeSubagent` do not read them. Two limits of that view matter here: it counts only tasks that reached DONE, so a
task that never finishes is invisible, and it attributes a run to its model without regard to the tier it ran at.

### 1.3 The tier a run ran at (prerequisite)

Orbit task 35873TxYHHFqUfzSgBTVZ (not landed when this was written; it landed on `main` as `89a0e38315` while the
amendment was being written, and the task is done) adds `task_route_decision.pick_level` in migration 2194: the tier
of the pick's own row, NULL for an untiered pick, for an unrouted run and for every row written before the migration.
`readRunHistory` reads it back as `ranLevel`, and escalation starts from it: the next tier is `max(ran + 1, the tier
the task asks now)`, capped at XL. The same task adds the one-tier floor: a row more than one tier below the asked
tier is not a candidate, and a task with nothing in reach waits (`MODEL_TIER_UNAVAILABLE`). It sets
`MODEL_ROUTING_POLICY_VERSION` to 5.

This design reads `pick_level` for attribution (§3.3) and relies on both rules for trials and for exploration (§6.4,
§6.9). The names above were checked against `main` at `943cabe768`, where they are as written here; the rules are
described in [`model-routing-design.md`](./model-routing-design.md) §3.3 and §3.6.

### 1.4 The rules a trial has to live with

- **Own engine.** An Agent's own engine and credential keep a run while they can take it at the asked tier (owner,
  2026-11-20); the router's ranking decides only when they cannot (`ownPick` in `routeTaskRun`).
- **Subscription before key.** Every usable subscription is ranked before any metered key (`compareAccounts`). Orbit
  task 3586xWmddWq6lOcV7g57M (on `main` as `7d8beef52e`) extends the rule to delegate calls that name a workspace
  whose default is a key.
- **Dispatch stays pure.** Model selection at dispatch is a pure function with no network call; anything learned is
  written beforehand and read as input.
- **A pin is not routed.** A task that names a model runs as named.

### 1.5 A row the router never picks

Nothing about a model's results enters the order within a tier. A task run stays on the Agent's own engine and
credential while they offer a model at the asked tier (§1.4). When they do not, `compareTogether` ranks the rest: the
fit, a healthy account before a suspect one, every usable subscription before any metered key, among subscriptions
the quota that goes to waste first and then the most left, among keys the cheapest, and then the owner's provider
order, the engine, and the row's position in the table. A SubAgent in Balance or Intelligence chooses the model before
the account: by the owner's provider order, then an owner's own tier before the table's, then the table's position
(`modelFirstOrder`; Intelligence first takes the model whose tiers reach highest).

So a row that is neither on the Agents' own engine nor first in that order gets no run at its own tier. On the main
runner (`provider_list` for the workspace orbit-ws01, 2026-12-03) Claude Sonnet 5.5 takes S and M and Claude Fable 5.2
takes L and XL, while the same runner can run eight other rows at S, six at M, nine at L and eight at XL. On
production, between 05:13 UTC on 2026-12-03 and this amendment, 41 SubAgent routes and 11 task routes were made (as
the coordinator of the "Per-model tier table" project read them), and none picked a Gemini model, although seven
Gemini rows have tiers and the signed-in Antigravity on that runner offers six of them.

Under §4 such a row has no samples at all. It never reaches the gate's 20, so it is never tried one tier up and can
never be promoted; it is never demoted either; it is not judged. The owner: "if a model is not being used, you cannot
judge its quality, and over the long term it will starve to death." The design as first written called a row nobody
routes to "the right default"; §6.7 to §6.12 replace that.

## 2. The owner's decisions

All were made on 2026-12-03: (a) and (b) before the design was written, (c) to (e) on reading it, (f) and (g) later
that day, in the coordinator session of the "Per-model tier table" project.

**(a) Changes are automatic, and the owner is told.** Each change moves one tier, is written to the model tier table
marked as a performance adjustment with its numbers, and Admin → Model tiers can undo it in one click or lock a row
against automatic changes. *What follows:* there is no approval step, so the thresholds have to be safe unattended
(§4.4), every change has to be reversible from what the row itself records (§7.2), and a person's edit always
outranks the job (§7.4).

**(b) Tier trials.** About 10 % of the tasks one tier above a row's top tier are tried on it; only tasks with
automatic acceptance (an acceptance command, or evidence judgment); never verification, coordinator or foreman work,
OWNER_CONFIRMED or deploy work; a row stops being tried at a tier once it has enough samples there; a failed trial is
re-run by the normal escalation rule. *What follows:* promotion evidence comes from trials only, the draw makes the
tasks it leaves alone a control group (§4.1), and "enough samples" is a number (§4.3).

**(c) No model starves.** "If a model is not being used, you cannot judge its quality, and over the long term it will
starve to death." A row the router's order never reaches (§1.5) has to get runs at each tier it holds, and a row that
proves no worse than its peers has to keep getting them. *What follows:* own-tier exploration (§6.7 to §6.9); a share
of the tier for every row not shown worse, and an order within the tier that reads the record (§6.10); their numbers,
time and cost (§6.11); and, for the drawn runs only, an exception to the own-engine rule of 2026-11-20, stated
exactly in §6.9.

**(d) The four points of §12 are decided as recommended.** A learned change outranks a preset's shipped tier on a
key's list; a tier trial may spend a metered key when no subscription offers the model, within the caps; a row that
fails at S, its only tier, is benched automatically, with a notification and a one-click return; admins are who is
notified.

**(e) No observe-only period.** Tier trials, own-tier exploration and automatic changes are on as soon as their code
is deployed; the switches stay as emergency stops. *What follows:* the job has no mode that evaluates without applying
(§7.1), the rollout has no observation step (§13), and the page that undoes a change is deployed before the code that
makes one (§14).

**(f) Own-tier exploration takes 20 %.** One eligible first run in five at every explored tier goes to that tier's
exploration queue; a tier trial keeps its one in ten. The design as amended had given exploration a tenth as well.
*What follows:* the draw's exploration band is twice as wide (§6.2), the control arm of a trial is the seven in ten no
draw can take (§4.1), a tier is explored from 2 eligible first runs a day where a tenth needed 4 (§6.7), every cell is
measured in about half the time (§6.11), and the tables of §11 that depend on the share are recomputed.

**(g) The Demote rule may read below a top tier that cannot be measured.** The point §12 had left open is decided as
recommended there.

## 3. The signal

### 3.1 A sample is a task's first counted work run

**A run sent to a subscription behind pace is a sample like any other first run** (owner, 2026-12-04;
`model-routing-design.md` §6.1). It runs at the asked tier, on that tier's row, at the row's effort, so it measures
that cell as a normal pick would. Its decision carries `features.quotaPace`, so a later analysis can tell those runs
apart (or leave them out) without changing what the job counts now. The difference from the SubAgents' last-day
`wastesSoon` rule is in that section: pace is read across the whole window.

A work run is a session that starts the task's work (`session.starts_task_work`). A run is **counted** unless
`runNotCounted` (`common/run-not-counted.ts`) names it: `usage-limit`, `capacity`, `account`, `transport` or
`admission`. Those failures say nothing about the model, and the router already leaves them out of escalation. The
Quality view left out only the first two until task 2 of §14; it now leaves out the router's whole set, as the job
does (`notCountedSql`, the SQL form of `runNotCounted`).

Only the **first** counted run of a task is a sample. A second run works on a task that has already failed once: it is
harder than the tier's average, it inherits the first run's half-finished work, and its tier was set by escalation
rather than by the task. Counting it would compare models on different work. It still matters as the outcome of the
first run.

Three kinds of task are never samples: a task with a model pin (it is not routed and has no tier), a verification task
(its verdict judges someone else's work, not the verifier), and a foreman task (it runs for as long as its project
does; "done first time" means nothing for it). A shadow decision (`applied = false`) is not a sample: the run did not
use it.

### 3.2 Pass, fail, and neither

| The first counted run… | Counts as |
|---|---|
| ended without a failure, the task is DONE, and it is the task's only counted work run | **pass** |
| has a failed outcome as `readRunHistory` reads it: `FAILED`, `ACCEPTANCE_FAILED`, `VERIFICATION_FAILED` (a verifier's FAIL that belongs to it: the newest run started before the verdict) or `SENT_BACK` (the owner's send-back, attributed the same way) | **fail** |
| was followed by another counted work run of the same task | **fail** |
| has none of the above yet | pending: it is neither, until it settles |
| is still pending 14 days after it ended, or its task was cancelled, superseded or deleted with no failure recorded | dropped |

This is the task's definition of a first pass (DONE with no escalation, no FAIL verdict, no owner send-back) with one
addition: a failure counts as soon as it is known, not only once the task is done. Without that, a model whose tasks
are abandoned after a bad run would look better than one whose tasks are finished after a retry.

A pending run is dropped after 14 days because a task nobody has judged in two weeks says nothing about the model,
and an unbounded wait would let a row's newest, most relevant runs sit outside its evidence.

### 3.3 Which tier and which row a sample belongs to

The tier is the one the run ran at, read from its route decision:

| The decision | The run counts as |
|---|---|
| `level = pick_level = T`, the router's own pick | a **regular sample** of the pick's row at T |
| `level = pick_level = T`, an exploration run (`trial_arm = 'explore'`, §6.12) | an **exploration sample** of the row explored, at T. The rules read it with the regular samples as one set, the row's **own-tier samples** at T |
| a tier trial at T (`trial_arm = 'trial'`, §6.6) | a **trial sample** of the row tried, at T |
| `pick_level` above `level` (nothing in the asked tier could run, a higher row took it) | recorded, not counted: the task is easier than that tier's own work |
| `pick_level` below `level` and not a tier trial (the one-below fallback) | recorded, not counted: a harder task taken under scarcity, at the lower tier's effort |
| `pick_level` NULL (untiered pick, unrouted run, or a row written before migration 2194) | not counted |

`pick_level` is the candidate's tier wherever it came from (§1.1), so a run on a key's preset tier or on an owner's
hand-set tier is attributed to that tier. No value is back-filled for decisions written before 2194: the tier a
candidate held then depended on the owner's settings and the preset of that day, and a guess would be worse than a
later start. **Evidence therefore begins when 2194 is deployed**, and nothing can change in the first weeks after.

The row is the one whose rule keys hold the run's model (`modelTierRowOf(model, table, engine)`, evaluated when the job
runs, with the engine from the run's session so that an Antigravity id drops its level suffix). A row's several ids
are one model by the table's own definition, so their runs are pooled. A later version that only inherits a
predecessor's row has no row of its own: its runs count for no row and it is not adjusted until it is given one.

### 3.4 Window and decay

| | Value | Why |
|---|---|---|
| Window | 90 days | The Quality view's window (`MODEL_QUALITY_WINDOW_DAYS`), so what an owner sees there and what the job counts cover the same days. Few model versions stay unchanged longer. |
| Half-life | 30 days: weight `0.5 ^ (age in days / 30)` | The Quality view's (`MODEL_QUALITY_HALF_LIFE_DAYS`). A provider can change the model behind an id without notice, so the last month has to outweigh the two before it; a row that runs rarely still keeps enough weight to be judged. A run 30 / 60 / 89 days old weighs 0.50 / 0.25 / 0.13. |
| Sample size | effective size `(Σw)² / Σw²` | Weighted samples carry less information than their count; one run a day for 90 days has a weight of 38.3 and an effective size of 67.3. Every minimum in §4.3 is an effective size. |
| Age | measured from the end of the run | The outcome exists from then. |

Weighted counts enter the formulas of §4.2 as a pass rate `Σ(w · pass) / Σw` on the effective size. Samples of a tier
trial episode are not decayed: an episode lasts at most 60 days and is compared with a control arm from the same days.

### 3.5 SubAgent ratings: a brake, never a trigger

A rating (`subagent_rate`, 1 to 5) is one model's opinion of another's answer. It is subjective, it depends on the
rater, and a SubAgent run has no acceptance and often no tier of its own. So:

- A rating never promotes, demotes or benches a row.
- Ratings can **stop a row from being tried higher**. Each rating is first reduced by the mean score its rater model
  gave to all other models in the window, which removes a rater's own harshness or leniency. If the age-weighted mean
  of a row's adjusted ratings is −0.75 or lower over 15 or more ratings, the row does not pass the gate (§4.3) until
  it rises above that.

A brake can only delay a promotion, which is the cheap error. The threshold of three quarters of a point is about
three standard errors at 15 ratings if adjusted ratings spread by one point (an assumption; query Q4 in §10 measures
the real spread, and the threshold is to be reset to three standard errors of it). Fifteen is three times the view's
display minimum (`MODEL_QUALITY_MIN_RATINGS = 5`), because acting on a number needs more than showing it.

## 4. The comparison

### 4.1 The bar is what the other models did, at the same tier, on the same kind of work

An absolute bar ("80 % first pass") would be wrong in both directions: tier S work on a quiet server passes far more
often than tier XL work on a busy one, and the rates move when the owner's work changes. So a row is always compared
with its peers.

**For a tier trial the bar is the episode's control arm.** The draw of §6.2 splits the eligible first runs at the tier
tried, on which the row could have run: about one in ten is tried on the row, and the seven in ten that no draw can
take run on the router's normal pick and are the control arm (the remaining fifth is exploration's, and belongs to
neither arm). Both arms hold the same kind of task, from the same owners, in the same weeks, and nothing but a hash of
the task id decides which arm a task is in. That is a randomised comparison, so task difficulty needs no model.

**At a row's own tier the bar is every other model's own-tier samples at that tier**, in the same window with the same
decay. Regular traffic is not randomised: the own-engine rule and the money rule decide who runs what. Exploration
samples are drawn at random from the tier's eligible tasks (§6.8), on the same Agents whose own engine takes the
rest, so they compare more cleanly than regular samples do; both enter the one comparison. The bar is standardised to
the row's own mix:

- A stratum is acceptance kind (acceptance command, evidence judgment, owner confirmed, other) × where the tier came
  from (the coordinator's hint, the rule, a mode's minimum), the latter recorded as `features.tierSource` (§6.6).
- The bar is `Σ wₛ · pₛ`, where `pₛ` is the peers' pass rate in stratum s and `wₛ` the row's share of weight there.
- A stratum in which the peers hold fewer than 5 effective samples is left out on both sides: a rate from a handful
  of runs is noise, and it would enter the bar at the row's full weight for that stratum.
- The bar's size is `1 / Σ(wₛ² / nₛ)`, the size that would give the same variance from one sample.

Peers are all other models with a tier, with or without a row. **No bar, no change:** a comparison needs a bar of at
least 30 effective samples. At 30 samples and 80 % the bar's own one-sided 90 % bounds are 69 % and 88 %, about as wide
as the margin below; under that the test would mostly measure the bar's noise.

### 4.2 The interval and the margin

With `p₁` the row's pass rate on `n₁` samples and `p₀` the bar's on `n₀`, the difference is `d = p₁ − p₀`. Each rate
gets a Wilson score interval `[l, u]` at the chosen level, and the difference gets Newcombe's interval:

```
lower(d) = d − √((p₁ − l₁)² + (u₀ − p₀)²)        upper(d) = d + √((u₁ − p₁)² + (p₀ − l₀)²)
```

"One-sided 90 %" is z = 1.2816 and "one-sided 95 %" is z = 1.6449, in both steps. Wilson's interval is used because
the pass rates sit near 1 and the samples are small, where the plain normal interval is too narrow. Newcombe's
combination keeps that property for a difference and carries the bar's own uncertainty, so a row is never judged
against a bar measured on a handful of runs as if it were exact.

The **margin is 10 points**: a row counts as "no worse" when it is shown to be within 10 points of the bar, and as
"worse" when it is shown to be more than 10 points below. It is the smallest difference the sample sizes of §4.3 can
resolve. With a margin of 5 points a row exactly as good as its peers would be promoted by a full trial only 42 % of
the time; with 15 points a row 10 points worse would be promoted 39 % of the time (§11, table H).

### 4.3 The rules

Every rule needs a bar (§4.1) and reads a row that is neither locked nor benched.

| Rule | Reads | Fires when | Effect |
|---|---|---|---|
| **Gate** | own-tier samples at the row's top tier T, at least 20 | `lower(d)` at one-sided 90 % ≥ −10 points; no ratings brake (§3.5); T is not XL; no cooldown (§4.5) | the row may be tried at T+1 |
| **Promote** | the episode's trial samples, at least 30 and at most 50, against its control arm | `lower(d)` at one-sided 90 % ≥ −10 points | T+1 is added to the row |
| **Trial failed** | the episode's trial samples, at least 10 | `upper(d)` at one-sided 90 % < −10 points | the episode ends; nothing changes |
| **Trial not proven** | the episode | 50 trial samples, or 60 days, with neither of the two above | the episode ends; nothing changes |
| **Demote** | all samples at the row's top tier T, at least 15; when T has fewer, all samples at the highest tier of the row that has 15 (§12) | `upper(d)` at one-sided 95 % < −10 points | T is removed from the row (§4.6); a row whose only tier is S is benched instead |
| **Bench** | all samples of a row whose only tier is S, at least 20 | `upper(d)` at one-sided 95 % < −10 points | the row is no longer routed automatically (§4.6) |

Why each number:

- **Gate, 20 samples.** A row is tried one tier up only after it is shown to hold its own where it is: "performs
  well" in the owner's words. At 20 samples a row 10 points better than an 80 % bar qualifies 87 % of the time, an
  equal one 41 % (65 % by 40 samples), and one 20 points worse 2 %. The samples are the row's own-tier samples: a
  row the router does not pick by itself gets them from own-tier exploration (§6.7), and goes on getting them from
  its share of the tier (§6.10), which is what takes an equal row from 41 % to 65 %.
- **Promote, 30 to 50 trial samples.** Without a minimum a perfect record would satisfy the bound from 4 samples,
  which a short run of easy tasks produces. From 30 samples the bound needs 25 passes of 30 against an 80 % bar.
  The cap is 50 because the chance that an equal row is promoted rises from 43 % at a cap of 30 to 59 % at 40 and
  70 % at 50, and only to 74 % at 60: the gain per extra failed run falls off there. This is also the owner's
  "enough samples": at 50 a row stops being tried whatever the result.
- **Trial failed, from 10 samples.** A clear failure should not need 30 runs. Against an 80 % bar the episode stops at
  5 passes or fewer of 10. A row that truly passes half the time is stopped 97 % of the time, after 15 runs on
  average.
- **Not proven, 60 days.** The queue for a tier moves (§6.3), and both arms stay comparable. Reaching 30 samples in 60
  days at a 10 % share needs about five eligible first runs a day at that tier on which the row can run; with less
  traffic a tier cannot be tested at this share, and the share is the lever.
- **Demote, 15 samples at 95 %.** See §4.4 for why demotion is faster than promotion although its level is stricter.
  Against an 80 % bar it fires at 7 passes or fewer of 15, 10 of 20, 16 of 30.
- **Bench, 20 samples.** Removing a model from routing altogether is the largest step, so it needs more than a
  demotion does.

"All samples" at a tier are the row's own-tier samples (regular and exploration) and, while they are in the window,
the trial samples that earned it the tier, each in its stratum.

### 4.4 What the rules do

Computed exactly for a bar of 80 % measured on 120 samples, with the rule checked after every sample (the daily job
looks less often, so these are worst cases). Full tables are in §11.

| The row's true first-pass rate | 90 % | 80 % (equal) | 70 % | 60 % | 50 % |
|---|---|---|---|---|---|
| Passes the gate within 40 samples | 98 % | 65 % | 19 % | 3 % | |
| Promoted by a trial episode | 99 % | 70 % | 17 % | 1.3 % | 0.0 % |
| Trial stopped as failed | 0.2 % | 5 % | 30 % | 75 % | 97 % |
| Trial runs used, on average | 30 | 36 | 38 | 26 | 15 |
| Failed trial runs, on average | 3.0 | 7.3 | 11.3 | 10.3 | 7.6 |
| Demoted within 20 / 40 / 120 samples at its top tier | | 0.6 / 0.8 / 0.8 % | 8 / 12 / 15 % | 31 / 50 / 76 % | 65 / 88 / 99.6 % |

Read by column: a row 10 points better is almost always promoted; a row equal to its peers is promoted seven times in
ten and practically never demoted; a row 10 points worse sits at the margin, where the design is indifferent by
definition; a row 30 points worse never passes a trial and loses a tier it already holds within 40 samples most of the
time.

**Demotion is faster than promotion, and still stricter.** The task asks for asymmetric thresholds that demote faster.
Demotion is faster in everything that takes time:

| | Promotion | Demotion |
|---|---|---|
| Samples needed | 30 | 15 |
| Where they come from | a 10 % share of one tier's eligible first runs, at most 3 a day | all of the row's first runs at that tier |
| Soonest, from a standing start | 10 days | as soon as 15 samples exist: 3 days for a row that takes 5 first runs a day |
| Wait before the next one | 30 days | 3 days |

Its confidence level is nevertheless the stricter one, 95 % against 90 %. The promotion rule is tested at most 21
times, at 30 to 50 samples, and the episode then ends; the demotion rule is tested on every row every day for as long
as the row exists. At one-sided 80 % from 12 samples a row exactly equal to its peers would be demoted 10 % of the
time within its first 120 samples; at 90 % from 15, 2.7 %; at 95 % from 15, 0.8 % (table H). A lax level would make
the table flap for no reason, which costs more than the day or two a bad row keeps its tier: at 95 % a row 30 points
worse is still demoted 65 % of the time by its 20th sample.

A wrong promotion is cheap to correct for the same reason: the row's own runs at the new tier (regular ones, and
exploration's where the router does not pick it, §6.7) go on being tested every day.

### 4.5 Hysteresis and cooldowns

| After… | The job waits | Before | Why |
|---|---|---|---|
| a promotion | 30 days, and the gate at the new top tier (20 own-tier samples there) | promoting that row again | One tier per change has to mean one tier per month, or a row would climb S → XL on the strength of trials alone, before its own runs at the new tier had confirmed any step. |
| a promotion | 7 days and 15 own-tier samples gathered at the new tier since | demoting that row from the tier it just gained | A promotion must not be undone by the trial's own unlucky tail. With this, a row promoted at a true rate of 60 % is demoted again within its next 60 samples 3.5 % of the time; at 70 % and above, practically never (table E). |
| a demotion | 3 days | demoting that row again | The row already has samples at the tier below, so a second demotion could fire the next day. Three days give an admin time to read the first notification and undo or lock. |
| a demotion from T, a failed trial at T, or a trial at T not proven | 60 days, counting only samples from after it | trying that row at T again | By then the old evidence weighs a quarter. A sooner retry would repeat an episode that costs about ten failed runs to learn the same thing. |
| a person's change to the row (an edit of its tiers, efforts or ids, or an undo) | 30 days, counting only samples from after it | any automatic change of that row | A person who sets a row has reasons the numbers do not hold. The row stays theirs for a month without needing a lock. |

### 4.6 One tier per change, the ceiling, the floor and the bench

- **One tier per change.** A promotion adds the tier above the top; a demotion removes the top. A row's tiers stay a
  contiguous range. If a demotion would leave a row with no tier (a row that serves only L), it is given the tier
  below (M) at that tier's effort, so the model moves down instead of disappearing.
- **Effort of an added tier.** The effort an owner's tier asks for at that size (`OWNER_TIER_EFFORT`: S low, M medium,
  L high, XL max), never lower than the row's effort at its current top, clamped per model at routing as every effort
  is. A trial runs at exactly that effort, so the promotion creates the configuration that was tested.
- **Only the top tier moves.** A row that is fine at its top but below its peers at a lower tier (possible, since
  efforts differ by tier) is flagged on the Admin page and left alone: that is a question about the tier's effort, for
  a person. Own-tier exploration measures the lower tiers too, so it will show this case: the cell leaves its tier's
  share and the row ranks last there (§6.10), the admins are told once (§7.5), and the row's tiers stay as they are.
  When the top tier itself cannot be measured, the Demote rule reads the highest tier with 15 samples and removes the
  top tier on that evidence (§12).
- **Ceiling.** A row that serves XL is never tried. **Floor.** S.
- **A row whose lowest tier fails is dropped from automatic routing: benched.** Decided by the owner (§2 d). A row
  that fails at S, and has nowhere lower to go, would otherwise keep taking S tasks, each of which then needs a
  second run on another model. Benched means: the row stays in the table with its tiers, every candidate it would
  give is removed with the reason "Benched: below the other tier S models (6 of 21 first runs passed)", it can still
  be chosen by name, and only an admin puts it back. A benched row must be removed before the router's "untiered
  default model" rule is applied, or the model would return through it as an untiered candidate (the same trap an
  empty tier set would spring, which is why a demotion never empties a row).

## 5. Confounders

| Confounder | How it is handled |
|---|---|
| **Task difficulty** | Trials are drawn at random from the eligible tasks, and compared with the runs no draw can take (§4.1): same tier, same kinds, same owners, same weeks. Exploration runs are drawn the same way (§6.8), so a row's exploration samples are a random part of its tier's eligible work. Own-tier comparisons are standardised over acceptance kind × tier source, and `features.tierSource` records whether the tier came from the coordinator's hint, the rule or a mode's minimum. A run whose asked tier is not the tier it ran at is never a sample (§3.3). |
| **Escalated second runs** | Only a task's first counted run is a sample. A second run exists only as the first one's failure. |
| **Runs that failed for reasons outside the model** | The five kinds of `runNotCounted` are neither a pass nor a fail, and do not make the next run a second run. |
| **Engine and provider** | The unit is the row: the model, pooled over its ids, providers and engines, because that is what the table can change. The evidence keeps the split by provider × engine × id. An automatic change is **skipped** when one engine with at least 12 samples of its own contradicts it: for a demotion, an engine on which the row is shown to be no worse; for a promotion, one on which it is shown to be worse (the same bounds, on that engine's samples). Admins are told once (§7.5), since the remedy is theirs: lock the row, or change which engines the provider runs on. Against an 80 % bar an engine shows "no worse" with 11 passes of 12 and "worse" with 6 or fewer; below a dozen samples a contradiction would rest on a perfect handful (8 of 8), which is why 12 is the least that counts (§11, table H). |
| **Several ids in one row** | Pooled: the row says they are one model. The split by id is in the evidence. |
| **Effort per tier** | A sample belongs to a tier, and a tier has one effort per row, so a row at L · high and the same row at XL · max are different cells. A trial runs at the effort the promotion would write (§4.6). On a key's list, which has no effort, both tiers are the same configuration and the trial tested exactly that. |
| **A model that rarely runs** | Below the minimums nothing happens: no bar, no gate, no demotion. Decay keeps a quiet row's old record from outvoting its recent runs, and an episode that gathers too little ends as not proven. A row the router's order never reaches no longer stays unjudged for that reason (the owner, §2 c): own-tier exploration brings each of its cells to the minimum and keeps it there (§6.7 to §6.11). What stays as a person set it is a cell no runner offers, and a cell of a tier too quiet to be explored (XL today); the Admin page says which (§7.6). |
| **A row that only inherits** | A later version without a row of its own counts for no row (§3.3). |
| **The owner's work changing** | The bar moves with it: both sides are measured in the same window. |
| **Several owners with different work** | Evidence is pooled across the server's owners, as the table is. Owner is not a stratum, to keep strata large; the evidence records how many owners a comparison rests on (§12, limit 1). |
| **A person's opinion of the result** | Send-backs and FAIL verdicts count as failures. Ratings only brake (§3.5). |

## 6. Tier trials and own-tier exploration

Two things take a run away from the router's normal pick, and nothing else in this design does: a **tier trial**
(§6.1 to §6.6), which tries a row one tier above its top, and an **exploration run** (§6.7 to §6.12), which gives a
row a run at a tier it already holds. They are two bands of one draw (§6.2), so a run is never both, and they share
the eligibility of §6.1, the daily cap, the recording and the reason lines.

### 6.1 Which runs are eligible

A run can be a tier trial only if all of these hold:

1. It is a routed task work run that starts a new session, and the task has **no earlier counted run**. A retry, an
   escalated run, a resumed or adopted session is never a trial.
2. The task is accepted automatically: its completion criterion is EXECUTABLE with an acceptance command, or
   EVIDENCE_JUDGMENT.
3. It is not a verification task and not a foreman task, and it is not OWNER_CONFIRMED. Deploy work is declared as
   OWNER_CONFIRMED with the reason DEPLOY, so the last test covers it; a coordinator's own turns are not task runs.
4. The task names no model. A provider or engine pin is respected: the candidates are taken from the pool the pin
   leaves (`taskRunPool`).
5. The router's normal pick for this run is **in the asked tier**. A trial replaces a pick; it never fills a gap
   (§6.4).
6. A row is being tried at this tier (§6.3), and one of its candidates can run on this Agent's runner, on an account
   that health neither blocks, suspects nor is itself testing.
7. The row's daily cap is not reached (§6.5).

The first six define the **eligible population**; every such run is recorded as belonging to the episode, drawn or
not (§6.6). A drawn run that the daily cap turns away runs on the normal pick and belongs to neither arm, and neither
does a run in exploration's band of the draw (§6.2), whether or not a cell took it: the control arm is exactly the
runs no draw can take. A run whose normal pick is the very row on trial (a key's list that ships it at the asked tier)
is in neither arm either: the row would be compared with itself. Tests 1 to 5 are also what makes a run eligible for
exploration (§6.8).

### 6.2 The draw

```
u = (first four bytes of sha256("tier-draw-v1:" + task id), as an unsigned integer) / 2³²

u < 0.10           a tier trial, when a row is being tried at the asked tier and tests 6 and 7 of §6.1 hold
0.10 ≤ u < 0.30    an exploration run, when a cell of the asked tier can take it (§6.8)
u ≥ 0.30           the normal pick, always
```

Each share is the owner's: 10 % for a tier trial (§2 b) and 20 % for exploration (§2 f). It is one draw with two
bands, and not two draws, for three reasons: a run cannot be both, so no rule has to say which wins; the control arm of
a trial is defined by `u` alone; and at most three eligible first runs in ten ever leave the normal pick. A band whose
condition does not hold gives the run to the normal pick. It is not handed to the other band, so each share stays what
it is whether or not the other is in use.

The draw is seeded by the task id for three reasons: dispatch stays a pure function with no state and no clock; the
same task gets the same answer however often it is dispatched, so a run repeated after a not-counted failure stays in
its arm and a trial cannot be dodged or forced by retrying; and anyone can recompute it from the decision record. The
version in the seed changes when a band does.

### 6.3 Which row is tried, and on which account

**One row per tier at a time.** The 10 % is the tier's budget, not each row's: two rows on trial would take a fifth
of the tier's eligible tasks and thin the control arm. When several rows have passed the gate for the same tier, the
job opens the episode of the one with the highest lower bound at the gate (ties by table position); the others wait.
An episode with fewer than 5 trial runs in its first 14 days ends as not proven, so a row that cannot actually be
reached does not hold the tier for 60 days.

**The account.** The row's candidates are the ones the routed pool already holds one tier below the asked tier (the
`lower` fit at distance 1). Among those that can run:

1. the Agent's own engine and credential, when it offers the row's model;
2. otherwise the router's own order: every usable subscription before any metered key, then quota, expiry, price and
   the owner's provider order (`compareAccounts`).

**The own-engine rule.** A drawn trial takes the run even when the Agent's own engine could have taken it at the
asked tier, as a verification's "fresh pair of eyes" already does. Without that, a model the Agent's own account does
not offer could never be tried, and that is the owner's example. The own engine keeps every undrawn run, and inside a
trial it is still preferred. §6.9 states the place of a drawn run in the pick exactly; it is the same for a tier
trial and for an exploration run.

**Subscription before key** (orbit task 3586xWmddWq6lOcV7g57M). Inside a trial the rule holds unchanged: a
subscription that offers the row's model runs the trial, and a key is spent only when none does. That is one of two
cases in which a run goes to a metered key while a subscription could have run the task (§6.9 has the other): it is
deliberate, it is what trying a key-only model means, the owner decided it (§2 d), and it is bounded by §6.5. Tier
trials are task runs only. A SubAgent run has no acceptance, so it is never a trial and never a sample, and that
task's change to remote SubAgents affects this design only through the ratings a row collects.

### 6.4 The one-tier floor, and a failed trial

- **A trial is exactly one tier below the asked tier**, because a row is only ever tried at its top tier plus one. It
  is therefore always inside the floor of orbit task 35873TxYHHFqUfzSgBTVZ, which allows a row one tier below and
  removes anything further down.
- **A trial never fills a gap.** If nothing in the asked tier can run, the fit order applies as it does today (a
  higher tier, an untiered default, one tier below). Should the one-below pick be the very row on trial, it is an
  ordinary fallback at the lower tier's effort: not a trial, not a sample. A task that waits for a tier
  (`MODEL_TIER_UNAVAILABLE`) is never released onto a trial.
- **A failed trial is re-run by the normal rule.** The trial's decision records `pick_level` = the row's own top tier
  (say M, for a trial at L), as any pick does. Escalation then gives `max(M + 1, the tier asked now)` = L: the task
  gets the run at the tier it asked for, on a regular model, without skipping to XL. Had the trial recorded the tier
  it was tried at, every failed trial would cost an XL run. The re-run cannot be a second trial, since the task now
  has a counted run (§6.1).
- **The re-run goes elsewhere.** An escalated run does not go to the row whose run just failed, while any other
  candidate in reach can run. Routing has no such rule today, and it is needed whether or not a trial was involved: a
  promoted row serves two neighbouring tiers, on a key at the very same configuration, so a task that failed on it at
  M could be escalated to L and land on it again (the wasted retry 35873 removes for the tier, repeated for the
  model). Reason line: "Not DeepSeek V4.1 Flash again: run 1 failed on it".

### 6.5 The cost bound

| Bound | Value | Why |
|---|---|---|
| Share | 10 % of the eligible first runs at a tier | the owner's number |
| Per row, per rolling 24 hours | 3 trial runs | A batch of forty tasks would otherwise start four trials at once, before one outcome is known; a model that fails would fail them together. Three a day still reaches 30 samples in 10 days. The count is read with the other dispatch inputs, and a batch counts its own picks. It is read, not locked: two dispatches at the same instant can pass it by one, which the cap of 50 absorbs. |
| Per episode | 50 trial runs, 60 days | §4.3. Dispatch counts the trial runs recorded since the episode began, a run that ended as not counted among them, and after the 50th the row is no longer tried: neither arm is recorded. The 60 days are the job's, which ends the episode. |
| Episodes at once | one per tier, so at most three (M, L, XL) and 9 trial runs a day on the whole server | §6.3 |
| Failed trial runs per episode | 11.5 expected at worst, whatever the model's true rate; 7.3 for a row equal to its peers | Table B. A row that fails often is stopped early; one that fails rarely fails few. |
| What a failed trial costs | one extra run at the asked tier, and its delay | §6.4 |
| Money on a metered key | at most 50 runs at that key's price per episode | Only when no subscription offers the model. The trial model sits one tier lower and is usually the cheaper one: `deepseek-flash` is listed at $0.6 per million output tokens. Query Q5 gives the real cost per run. |

### 6.6 How a trial is recorded and shown

**On the decision** (`task_route_decision`, two additive nullable columns and two keys of `features`):

| Field | Trial run | Control run (eligible, not drawn) |
|---|---|---|
| `level` | the asked tier, which is the tier tried | the asked tier |
| `pick_level` | the row's own top tier, one below | the asked tier |
| `trial_arm` | `trial` | `control` when `u` ≥ 0.30. NULL for a drawn run the daily cap turned away, and for a run in exploration's band that no cell took (`explore` when one did, §6.12) |
| `trial_row_id` | the row tried | the row tried |
| `features.tierTrial` | `{ tier, arm, draw }`: the tier, the arm and the value of `u` | the same |
| `features.tierSource` | `hint`, `rule`, `default` or `escalate`, on every routed decision | the same |

They are columns because the daily job reads both arms of an episode by row, across all owners. `features` stays free
of ids; the draw's value is kept there so the arm can be checked by hand.

**In the route reasons** of a trial run, with a new tag:

```
[coordinator] Tier L: suggested by the coordinator — …
[trial] Tier trial: DeepSeek V4.1 Flash, a tier M model, takes this tier L task (1 eligible task in 10; run 12 of at most 50). If it fails, the task runs again at tier L.
Runs on deepseek-flash on deepseek, a metered key: no subscription on this runner offers it
```

A control run gets no extra line: nothing about it differs for its owner. When a trial fails, the next run's
escalation line names it:

```
[escalate] Tier L — raised after run 1 (a tier trial of DeepSeek V4.1 Flash at L, which ran at M) failed
Not DeepSeek V4.1 Flash again: run 1 failed on it
```

`TaskRouteSummary` carries `tierTrial: { model, tier }` so a client can mark the run; the web already shows the
reasons. `MODEL_ROUTING_POLICY_VERSION` is bumped, since the pick changes.

### 6.7 Own-tier exploration: what it is, and which cells and tiers

A tier trial asks whether a row can do the tier above. Nothing in the design as first written asked how a row does at
the tiers it already has when the router's order never reaches it (§1.5), and the gate, the demotion and the bench
all read exactly that. Own-tier exploration asks it.

**An exploration run** is the first run of a task that asked tier T, drawn in exploration's band, running at T on a
row that holds T and that the normal pick did not choose. Its sample is one of the row's own-tier samples at T
(§3.3), and every rule reads it as it reads a regular sample.

**A cell's standing.** Once a day the job (§7.1) gives every cell of a row that is neither locked nor benched one of
three states, tested in this order:

| State | When | What follows |
|---|---|---|
| **shown worse** | the demotion test holds at that tier: at least 15 samples, and `upper(d)` at one-sided 95 % < −10 points against the tier's bar. For a row whose only tier is S it is the bench test: the same bound, from 20 samples | no exploration run, and the row ranks last at that tier (§6.10). At the row's top tier the Demote or Bench rule acts on the same samples as soon as its cooldowns allow |
| **below the minimum** | fewer than 20 own-tier samples | the cell is owed runs: the first part of the queue (§6.8) |
| **in the share** | 20 or more, and not shown worse | the cell keeps a share of its tier: the second part of the queue (§6.10) |

The minimum is 20 because that is the gate's and the bench's minimum, the largest any rule asks of a cell's own-tier
samples (the demotion asks 15): a cell at the minimum can be read by every rule. It is an effective size, as every
minimum is (§3.4): 21 runs when they come within a month (§11, table I). Without a bar (§4.1) no test can be made, so
no cell of that tier is shown worse.

**Which tiers are explored.** A tier is explored when it had at least 2 eligible first runs a day: the mean of the
last 30 days, which the job writes (of the days since migration 2194 while those are fewer, and of no fewer than 7).
A fifth of less than that cannot bring even one cell to the minimum in 60 days, which takes 0.385 runs a day (1.93
eligible first runs a day at this share), and under 1.5 a day it never does inside the window (table I): the first
cell's turn would never end, the cells behind it would get nothing, and the runs would be spent on a result the gate
could never read. At the traffic read on 2026-12-03 this leaves out XL, with 1.2 a day; S, M and L are explored (§6.11).

**SubAgent runs are not drawn.** The owner's task allowed them if measuring them could be justified, and it cannot:

1. A SubAgent run has no acceptance. Nothing says pass or fail, so it would give no sample (§3.5); a rating is one
   model's opinion, and ratings only brake.
2. Its answer goes straight into the parent's work. A poor answer from an explored model is neither detected nor
   re-run, so the cost of a draw could not be bounded the way §6.11 bounds a task run's.
3. A drawn SubAgent run would therefore spend another account's quota, and put a parent's work at risk, to learn
   nothing a rule can read.

So SubAgent routing is not changed by this amendment: its order (`modelFirstOrder`) and its policy version stay. The
SubAgent routes of §1.5 will go on choosing by the owner's provider order. What changes for them is that the rows
they pass over are now measured on task runs, and a row that the measurement removes from a tier, or benches, is
removed for SubAgents too, since they read the same table.

### 6.8 Which run goes to which cell

**Eligible runs.** Tests 1 to 5 of §6.1, unchanged: the first run of a task that is accepted by a command or by
evidence judgment, is not verification, foreman or OWNER_CONFIRMED work, names no model, and whose normal pick is in
the asked tier. Two more: the asked tier is explored (§6.7), and the task has had no exploration run before. A task
is explored at most once: if that run ended as not counted, the task's next dispatch takes the normal pick, so no
task waits twice for the server's benefit.

**The queue.** For each explored tier the job writes an order of that tier's cells, and dispatch reads it with the
table copy:

1. the cells **below the minimum**, the one that has been below it longest first (ties by table position);
2. then the cells **in the share**, the one with the fewest own-tier samples first (ties by table position).

Cells shown worse are not in it, nor are the cells of locked and benched rows. A drawn run goes to the first cell of
the queue that can take it, which means all of:

- the cell's row is not this run's normal pick (that run is a regular sample of it already);
- a candidate of the row stands at the asked tier in this run's pool, after any provider or engine pin, and can run
  on this Agent's runner;
- its account is one that health neither blocks, suspects nor is itself testing, and that has room (§6.9);
- the money rule allows it (§6.9);
- the cell has had fewer than 3 exploration runs in the last 24 hours.

When no cell can, the run takes the normal pick and nothing is recorded.

**The rotation is by turns, not run by run.** The cell at the head keeps its tier's exploration runs, up to 3 a day
(what is left over goes to the next cell), until it has its 20; then the next cell has its turn. Spreading the runs
evenly would bring every cell to the minimum at the same late moment, and on a thin tier never: at S a fifth is 1.67
runs a day, which over eight cells is 0.21 a day each and holds an effective size of 14 for ever, while by turns the
first cell has its 20 after 14 days (§6.11). A cell that cannot take a run (no runner offers it, its account has no
room) does not hold the queue up: the run goes to the next cell, and the cell keeps its place.

**Runs still open.** A run that has started and has no outcome yet counts toward the 20 for the queue, so a cell is
not sent more runs than it needs while outcomes are open. If the run is later dropped or not counted (§3.2), the cell
is owed it again and keeps its place.

**Old evidence.** A cell's count is an effective size, and there a new sample outweighs old ones: 21 samples that are
60 days old count as 21 until a fresh run joins them, and as 17 after it (table I). So a cell in the share whose
evidence has aged falls below the minimum when it is next drawn, moves to the first part of the queue and is topped
up. That is intended: the share refreshes old evidence before it adds to recent evidence.

**A cell no task reaches.** A cell at the head of its queue that got none of its tier's exploration runs for 14 days,
while cells behind it did, is shown as such on the Admin page (§7.6). On that server no runner that had eligible work
offers the model at that tier; the remedy is a person's.

### 6.9 The run: the own engine, the account, money, the floor, the limits

**The own-engine rule, exactly.** Today `routeTaskRun` picks

```
fresh ?? ownPick ?? the first runnable candidate of the ranking
```

that is: a verification's other engine; else the Agent's own engine and credential, when they hold a model at the
asked tier; else the head of the ranking. With this design it picks

```
fresh ?? drawn ?? ownPick ?? the first runnable candidate of the ranking
```

where `drawn` is the candidate of a tier trial (§6.3) or of an exploration run, and exists only for a run that passed
the eligibility tests and whose `u` fell in that band. This is the whole exception to the owner's ruling of
2026-11-20: for a drawn run, and for no other, the draw outranks the Agent's own engine. Every other run (at least
seven eligible first runs in ten, and every run that is not eligible) computes and applies `ownPick` exactly as
today, save for the second exception, which came later (owner, 2026-12-04; `model-routing-design.md` §6.1): a task's
first run that would go to `ownPick` and is in neither arm of a draw goes instead to a subscription at least 20 points
behind pace for its week or month. It is decided after the draw and never touches a drawn run, so a trial's control
arm is the same set of runs it was. `fresh` and `drawn` never meet, because a verification task is not eligible. The exception is needed for the
reason §1.5 gives: on most Agents the own engine holds a model at every tier, so without it no row outside that
engine would ever be explored.

**The account.** Among the candidates of the drawn row at the asked tier that can run: the Agent's own engine and
credential when it offers that model (an exploration of Claude Opus 5.5 on a Claude Agent stays on the Agent's own
account, and only the model differs); otherwise the router's own order of accounts (`compareAccounts`): a healthy
account before a suspect one, every usable subscription before any metered key, then quota, expiry, price and the
owner's provider order.

**Subscription before key.** The rule holds inside the draw as it does inside a trial: where a subscription offers
the row's model at the asked tier, the exploration run uses it and no key is considered. A row that only a metered
key offers is explored **only while its cell is below the minimum**. Money buys the measurement, about 21 runs, and
buys it again when that evidence has left the window; it does not buy a standing share. This is the second case in
which a metered key runs a task that a subscription could have taken. It follows the owner's decision for tier trials
(§2 d, point 2) and is narrower than it. The queue does not put cells on a subscription ahead of key-only cells: that
would leave a key-only row last in every tier (at S, about seven months), and the owner's own example, DeepSeek V4.1
Flash, is a key-only row.

**The one-tier floor.** An exploration run is at exactly the asked tier: `pick_level` = `level` = T, at the row's
effort for T. It is never a step down, so the floor of orbit task 35873TxYHHFqUfzSgBTVZ is not touched. And it never
fills a gap: when nothing at the asked tier can run, the fit order applies as it does today, and a task that waits
for a tier (`MODEL_TIER_UNAVAILABLE`) is not released onto an exploration run.

**Usage limits.** An exploration run goes only to an account with room. The pool has already removed an account at
the routing limit (`ENGINE_QUOTA_LIMIT`, 90 %) and a model whose own window is at it; exploration also passes over an
account the router marks as near its limit (`nearLimit`), which a normal pick would still use, last. Exploration is
optional work, so it stops before that account's regular work is squeezed: the cell keeps its place, and the run goes
to the next cell or to the normal pick. A run that ends on a usage limit all the same is not counted (§3.1): it is no
sample, the account's health deals with the account, and the task returns to the normal pick.

**A failed exploration run** is a failed run like any other. The task is raised a tier by the normal rule (`max(ran +
1, the tier asked now)`, which is T+1 since the run ran at T), and the re-run does not go to the row that just failed
(§6.4). It costs one extra run, as a failure of the normal pick would have.

### 6.10 A row that holds its own keeps a share

**The share.** Exploration does not end at the minimum. Every cell in the share stays in the queue, in its second
part, and whatever the cells below the minimum do not need of the tier's fifth goes to it, the cell with the least
evidence first. That is the share a measured row keeps. At the traffic of §6.11 each of tier M's six cells gets about
one run a day for as long as it is not shown worse (1.03 a day, 3.3 % of the tier's eligible first runs),
which holds about 69 effective samples; each of tier L's nine gets 0.60 a day (2.2 %), which holds about 40. So a row
that is no worse than its peers keeps being used and keeps being measured, wherever it stands in the table, and each
new sample is read by the gate and by the demotion test.

**Least evidence first** divides the share evenly without a counter: the cell that was drawn gains a sample and is no
longer the least. It also sends the runs where they tell the most: an equal row passes the gate 41 % of the time at
20 samples and 65 % by 40 (table D).

**A key-only row** has no standing share (§6.9). Its share is the re-measurement: about 21 runs each time its
evidence has left the window. Its regular runs, where it has them, count as always (DeepSeek V4.1 Flash on its own
Agents, §9.1).

**Shown worse.** A cell leaves the share when the demotion test holds at its tier. What follows depends on the tier:

- **The row's top tier.** The Demote rule (§4.3) reads the same samples and removes the tier; a row whose only tier
  is S is benched. Until a cooldown (§4.5) or the engines check (§5) lets the rule act, the cell is simply out of the
  share.
- **A lower tier.** Only the top tier moves (§4.6), so the row's tiers stay. The cell gets no exploration run, the
  row ranks last at that tier, and the admins are told once (§7.5). Its samples leave the window after 90 days; the
  cell is then below the minimum again and takes a turn at the end of the queue. A model that was changed behind its
  id is found again that way, at a cost of at most 15 to 17 failed runs per cell and quarter (§6.11).

**The order within a tier reads the record.** For a task run, a candidate whose cell is shown worse ranks after every
candidate of the same fit whose cell is not. The key sits in the ranking of `compareTogether` directly after the two
that outrank it:

```
fit → a healthy account before a suspect one → a subscription before a metered key
    → not shown worse before shown worse
    → quota, expiry and price → the owner's provider order → the engine → the table position
```

- It comes before quota and the provider order because those say which account is cheaper to use, not which model
  does the work. It comes after the money rule because that rule is the owner's. In Intelligence mode, which ranks
  the model that reaches highest where the other modes have the money rule, it sits directly after health.
- **The own-engine rule is unchanged.** `ownPick` is the first candidate of the Agent's own engine and credential at
  the asked tier in that ranking, so among that engine's models the one not shown worse is the one kept (on a Claude
  Agent, Opus in place of Fable at L, should Fable ever be shown worse there).
- **A cell shown worse at T counts as shown worse at each higher tier the row holds**, until the row has 15 samples
  of its own there. A row that fails tier L work is not put ahead of others for XL work on the strength of no
  evidence, and XL is where evidence is scarcest (§6.11). The presumption is also why the Demote rule removes the top
  tier of such a row, one tier per change (§12).
- **Among candidates not shown worse the order stays what it is**, down to the table position. Ranking them by pass
  rate was considered and rejected: by definition their differences lie inside the margin, so the order would follow
  noise, and "best first" gives the whole tier to one row again, which is the starvation this amendment removes. What
  the table position no longer decides is whether a row is used at all: the share does.
- SubAgent routing is not changed (§6.7).

### 6.11 The numbers, the time and the cost

**The numbers, and why each.**

| | Value | Why |
|---|---|---|
| Share | 20 % of an explored tier's eligible first runs: the band 0.10 ≤ `u` < 0.30 | The owner's number (§2 f), twice a tier trial's: what a tier's traffic may spend on learning which of its rows hold their own. One number for every explored tier is also easier to hold than a schedule per tier. With a trial open, three eligible first runs in ten at most leave the normal pick. It is more than one measurement needs where the work is: measuring every cell of M once per window takes 4.6 % of M's eligible first runs, and of L 7.8 %, so most of the fifth there is the standing share of §6.10. S would take 22 %, just over the fifth, and XL more than it has (below). |
| Minimum per cell | 20 own-tier samples (an effective size); 21 runs when they come within a month | The gate's and the bench's minimum: a cell at it can be read by every rule (§6.7). |
| Cut-off | shown worse: from 15 samples (20 for a row whose only tier is S) | The demotion's own test and level, so the design has one meaning of "worse". |
| Per cell, per rolling 24 hours | 3 exploration runs | The trial cap, for its reason (§6.5): outcomes should be known before more runs are spent. It still fills a cell in 7 days. Counted and read as the trial cap is. |
| Per task | 1 exploration run | §6.8: no task waits twice. |
| Rotation | by turns: the cell longest below the minimum first, then the least evidence first; the order is rewritten daily | Spread evenly, every cell would reach the minimum at the same late moment, and on a thin tier never (§6.8). Least evidence first divides the share evenly and sends the runs where they tell the most (§6.10). |
| A tier is explored from | 2 eligible first runs a day | §6.7: under that a fifth settles nothing. |
| A key-only cell | only while below the minimum | §6.9: money buys the measurement, not a share. |

**Time, at the traffic read on 2026-12-03.** The traffic is the owner's tasks created in the 21 days from 2026-11-12
to 2026-12-02 that are accepted by evidence judgment or by an acceptance command, name no model, provider or engine,
and are not verification tasks, by the tier their coordinator suggested (§10 says what this stands in for and what it
misses). The cells are those the main runner can run besides the router's own pick (§1.5). The days come from running
the queue of §6.8 day by day over those 21 days, repeated (the script of §11, part L): every cell needs its full 21
runs, every drawn run finds its cell, and an outcome is known by the next daily look. Day 0 is the first evaluation
after exploration is deployed; a range is the 5th to the 95th percentile.

| Tier | Eligible first runs a day | Exploration runs a day | Cells owed runs | The first cell has its 20 | **The last cell has its 20** | In the long run |
|---|---|---|---|---|---|---|
| S | 8.3 | 1.67 | 8 | day 14 (10 to 19): Gemini 3.8 Flash | **day 106 (94 to 118): Gemini 4 Hydrogen.** Claude Haiku 5.5, second: day 27 (22 to 34) | 6 of the 8 hold 20 at a time; each is measured afresh about every 100 days |
| M | 30.8 | 6.15 | 6 | day 8 (7 to 10): Kimi K3 | **day 24 (21 to 28): Gemini 4 Hydrogen** | all 6 hold 20; 1.03 runs a day each |
| L | 26.9 | 5.37 | 9 | day 8 (7 to 10): Claude Opus 5.5 | **day 40 (36 to 44): GPT-6.2 Astra.** Gemini 4 Neon, second: day 11 (9 to 14). Gemini 4 Carbon, sixth: day 28 (24 to 32) | all 9 hold 20; 0.60 runs a day each |
| XL | 1.2 | none | 8 | not explored | | judged only where the router picks a row by itself |

At a perfectly even flow the last cells are one to three days earlier (day 21 at M, 39 at L, 104 at S): a busy day is
capped at 3 runs a cell, and a quiet day gives none. The cap now shows at M and L, where the fifth is more than 3 runs
a day: no cell has its 20 before day 7, and the next cell fills beside the first (at an even flow M's six have theirs
on days 7, 7, 14, 14, 21 and 21). For other traffic, the last cell's day is about 21 × the number of cells ÷ (0.20 ×
the tier's eligible first runs a day), plus about five days for the cap and for uneven days.

So **the row ranked last in its tier has the gate's minimum about 24 days after exploration starts at M, 40 at L and
106 at S.** Every row the main runner can run has been measured at one of its tiers within 40 days. The rows the gate
can send higher are those whose top tier is M (and Claude Haiku 5.5 at S), and M is the tier that fills first. XL is
the exception: it is not explored, so its last row never has 20 samples there. No gate is read at XL, which has no
tier above it; what goes unread is the demotion of a row whose top tier is XL (§12).

**What a fifth does not reach.** S has eight cells and 1.67 exploration runs a day: its rows are measured in turn,
about 13 days each, and six hold their 20 at any time. Measuring all eight once per window would take 1.87 runs a
day, 22 % of the tier's eligible first runs, just over the share. XL has 1.2 eligible first runs a day: a fifth of it
holds an effective size of 16 for a single cell, short of the minimum for ever, so the first cell's turn would never
end and the other seven would get nothing; and measuring its eight cells once per window would take more runs than
the tier has (1.87 a day against 1.2). By turns, a larger share of XL alone could do it: with a third of XL's eligible
first runs the first cell has its 20 about day 57 (43 to 84) and the last of the eight about day 482 (425 to 566),
sixteen months, with one cell or none holding 20 at a time; with a half, day 37 and day 297 (266 to 331), with one or
two. The design does not spend that: XL is the hardest work, a run that fails there
is re-run at XL again because no tier is above it, and one or two measured rows of eight would not order the tier.
XL is therefore not explored; what that leaves open is in §12. The share is the lever in both cases, and it is one
number in the draw.

**The cost bound.**

| What | Bound | Why |
|---|---|---|
| Runs taken from the normal pick | 20 % of the eligible first runs of an explored tier. At today's traffic 13.2 a day (1.67 at S, 6.15 at M, 5.37 at L) of 66 | the share |
| Failed runs while one cell is brought to the minimum | For a row equal to its peers, none beyond what the normal pick would have failed (4 of 20 at 80 %). Beyond that: 2.0 for a row 10 points worse, 3.8 at 20 points, 5.2 for one that passes half the time, 7.6 at 30 %, 12 for one that fails every time | Table K. A row that fails is cut off at 15 samples, the first moment the demotion test can hold. |
| The most one cell can cost | 15 failed runs with the rule read after every sample; 17 with a daily look and outcomes known by the next one; never more than the 23 runs a turn can start | A cell gets at most 3 runs a day, and started runs count toward its 20 (§6.8). |
| What a failed exploration run costs | one extra run at the next tier, and its delay | §6.9: the same as a failure of the normal pick. |
| A row in the share | no failures beyond the normal pick's while it is no worse. One that is bad is shown worse as a demotion is found: on 20 samples 31 % of the time at 20 points worse and 65 % at 30 points; on 40, 50 % and 88 %. Earlier, better samples delay that until they have decayed | Table C: the demotion test, every day. |
| A cell shown worse at a lower tier | measured again once its samples have left the window: 15 to 17 failed runs per cell and quarter at most | §6.10 |
| Money on a metered key | at most 3 runs a day and 23 a turn per cell, a turn no sooner than every 90 days. Today three cells: Gemini 3.8 Flash at S, DeepSeek V4.1 Flash at S, Kimi K3.1 Pro at L | §6.9. Query Q5 gives the cost of a run. |
| Quota of a subscription | an exploration run spends another subscription's quota in place of the Agent's own, and never an account near its limit | §6.9 |
| The whole server, if every explored row failed every time | 13.2 extra runs a day at today's traffic, each cell ending after its 15 to 17 | the share and the cut-off together |

### 6.12 How an exploration run is recorded and shown

**On the decision**, in the columns and keys of §6.6:

| Field | Exploration run |
|---|---|
| `level` | the asked tier T |
| `pick_level` | T, the tier of the pick's own row, as on any decision |
| `trial_arm` | `explore` |
| `trial_row_id` | the row explored |
| `features.tierExplore` | `{ tier, draw, part }`: the tier, the value of `u`, and `below` or `share` for the part of the queue that gave the run |
| `features.tierSource` | as on every routed decision |

`level` = `pick_level` makes the run an own-tier sample with no special case in §3.3. `trial_arm` tells it from a
regular one, and `trial_row_id` gives the job a cell's exploration runs, and dispatch the cell's count for the daily
cap, by row. A run in exploration's band that no cell took is an ordinary decision with nothing added: `u` can be
recomputed from the task id. Exploration has no control arm: a cell is compared with its tier's bar (§4.1).

**In the route reasons**, with a new tag. For a cell below the minimum:

```
[coordinator] Tier L: suggested by the coordinator — …
[explore] Own-tier exploration: Gemini 4 Neon, a tier L model with 7 of the 20 first runs it needs at tier L, takes this task (1 eligible task in 5). If it fails, the task is raised a tier, as after any failed run.
Runs on gemini-4-neon · high on antigravity
```

For a cell in the share:

```
[explore] Own-tier share: Gemini 4 Neon holds its own at tier L (19 of 21 first runs passed) and has the fewest first runs there; it takes this task (1 eligible task in 5). If it fails, the task is raised a tier, as after any failed run.
```

On a metered key the account line says why: "Runs on kimi-k3.1-pro on moonshot, a metered key: no subscription on
this runner offers it, and it is short of its 20 first runs at tier L". When an exploration run fails, the next run's
lines name it:

```
[escalate] Tier XL — raised after run 1 (tier L, own-tier exploration of Gemini 4 Carbon) failed
Not Gemini 4 Carbon again: run 1 failed on it
```

A row that ranks last for being shown worse is named where the router says why its pick came first: "Gemini 4 Carbon
is below the other tier L models (7 of 16 first runs passed)".

`TaskRouteSummary` carries `tierExplore: { model, tier }` beside `tierTrial`, so a client can mark the run; the web
already shows the reasons. `MODEL_ROUTING_POLICY_VERSION` is bumped for the draw and for the order of §6.10, since
both change the pick.

## 7. Applying a change

### 7.1 The job

One job on the leader apiserver (`ControlPlaneLeader.leads()`, as the other singleton sweeps run). It wakes hourly and
evaluates when the last evaluation is 24 hours old, so a restart or a change of leader neither skips a day nor runs
one twice. Daily is enough: every wait in §4.5 is counted in days, a daily look keeps the repeated-look error below
the worst case of §4.4, and between two looks at most 3 further trial runs, and 3 exploration runs per cell, can
start (§6.5, §6.11).

It is a server job and not an agent schedule (as the daily new-model schedule is) because the work is arithmetic over
the database with fixed rules: an agent would add cost and variation, and it would need a read across all owners that
no owner's agent has.

Each evaluation, inside one transaction holding the advisory lock Admin's writes hold (`pg_advisory_xact_lock(4002143,
0)`, so an admin's edit and the job never interleave):

1. reads the evidence with one aggregate query (counts only, across owners), and each tier's eligible first runs a
   day;
2. for each row that is not locked: closes or continues its episode, then tests bench, demote, promote and gate in
   that order, and applies **at most one change per row**;
3. opens an episode at each tier that has none and a row past the gate;
4. writes each cell's standing as the tiers now are, and for each explored tier the queue (§6.7, §6.8);
5. writes one event per decision (§7.2), and for an applied change the row itself;
6. refreshes the table copy; other apiserver processes see the change within 30 seconds.

Whether an evaluation is due is read inside that transaction, from the date the last one wrote, so two processes that
both believe they lead evaluate once: the second waits for the lock, finds the date and stops. The notifications of
step 5 are sent after the commit, each at most once. The job is `providers/model-tier-job.ts`; what one evaluation
finds is a pure function of what the job read (`tasks/model-tier-evaluation.ts`): the table, the stored standings and
the evidence, and for the rules the job's own decisions of the window that were not undone (the waits of §4.5 count
from them), the SubAgent ratings (§3.5), and for each open episode the trial runs it has started, counted as dispatch
counts them for its cap (§6.5). Task 8 of §14 built steps 1, 4 and 6 and, of step 5, the `SHOWN_WORSE` event; task 11
built steps 2 and 3 and the rest of step 5.

How step 2 reads the rules where §4 leaves a choice:

- **One change per row, in the order of §4.3.** A row shown worse at its top tier on the day its episode would promote
  it is demoted (or benched), which ends the episode; the demotion's entry says so (`endedTrial`). A row that was
  changed is not put through the gate that day.
- **An episode ends as not proven** at 50 trial samples, at 60 days, when its 50 trial runs are all started and
  settled with fewer than 50 of them counted, or when fewer than 5 were started in its first 14 days (§6.3). The entry
  says which (`endedBy`: `runs`, `days` or `unreached`).
- **"Samples from after it"** (§4.5) is read to the day, as the evidence is: a sample counts from after an instant when
  its day began after it. A demotion from T, a failed trial at T and a trial at T not proven each start that count
  for the row at T, and a person's change starts it for the whole row.
- **An undone change starts no wait of its own.** The undo is a person's change, and its 30 days hold the row.
- **The engines check** (§5) is made before a demotion, a bench and a promotion. A change it holds back is one
  `SKIPPED_ENGINES_DISAGREE` entry and one notification when the state begins, and none while it lasts: the cell's
  standing keeps a mark (`skipped`) for that. An episode whose promotion is held back goes on to its end, and ends as
  not proven.
- **A single-tier row that loses its tier** is given the tier below at that tier's effort (§4.6); its notification
  says which tier it serves now.

There are three switches, set on Admin → Model tiers and kept in a one-row table (as the server's mail settings are,
in `EmailSettings`). **Adaptive tiers** is the main one. Off, the job does not evaluate, dispatch draws nothing and
reads no standing, and routing is what it was before this design, with the table as it stands. **Tier trials** and
**Own-tier exploration** each stop their own draw and nothing else: with one of them off the job still measures, and
still applies what the evidence it already has supports. With Tier trials off the job opens no episode, since no run
would be drawn for it and it could only run out; an episode already open is still judged on the runs it has. All three are on from the moment their code is deployed
(the owner, §2 e). They are emergency stops, not stages: the job has no mode that evaluates without applying, and it
writes no event for a change it did not make.

### 7.2 What the row and the history record

`model_tier` gains (all additive, §8):

| Column | Meaning |
|---|---|
| `auto_locked` | The lock: the job neither tries nor moves this row. |
| `base_tiers` | The tiers a person last set, kept while an automatic change is in effect; NULL when none is, and NULL again once the row's tiers equal it. It is what marks the row as performance-adjusted, and what §7.3 reads. |
| `adjustment_event_id` | The newest applied change that has not been undone: the one Undo reverses. |
| `benched_at` | Set while the row is benched. |
| `evidence_since` | Only samples after this count for the row: set by a person's change (§4.5). |
| `trial_tier`, `trial_started_at` | The open episode, if any. |
| `standing` | Per tier of the row, what the job last found (§6.7): the state (`below`, `share` or `worse`), since when, the cell's place in its tier's queue when it has one with the part of the queue it stands in (`part`: `below` or `share`, counted with its open runs, §6.8), and the counts behind it (passes and samples, raw and effective; runs still open). The raw counts are every first run the row has at the tier, which is what it is compared on; the effective ones are its own-tier samples, which the minimum reads. NULL until the first evaluation. Dispatch reads the queue and the order of §6.10 from it; the page reads the counts. The cell at the head of its tier's queue also holds since when it is (`headSince`), which only the next evaluation reads, to find a cell no task reaches (§6.8). A locked or benched row keeps the counts it had and loses its places. |

What Admin → Model tiers reads beyond these columns is in the shared wire types (`src/shared/src/dto.ts`), and the job
writes it there: in a `standing` cell, `bar` (the other models' raw passes and samples) and `unreached` (§6.8); while a
trial is open, a `standing` entry at the tier being tried, which counts the trial's runs; in an event's `evidence`, the
keys of `ModelTierEventEvidence`. The page leaves out of a sentence any number it is not given.

`added_by` keeps saying who added the row. Who adjusted it is the event `adjustment_event_id` points at, and the wire
shape gives it as `adjustedBy: 'performance'` with that event.

`model_tier_event` is the history, one row per decision, never updated except to mark an undo:

| Column | Meaning |
|---|---|
| `row_id`, `row_name` | The row, and its name when written (the history outlives a deleted row). |
| `kind` | `PROMOTE`, `DEMOTE`, `BENCH`, `TRIAL_OPENED`, `TRIAL_FAILED`, `TRIAL_NOT_PROVEN`, `SKIPPED_ENGINES_DISAGREE`, `SHOWN_WORSE` (a cell left its tier's share and ranks last there, §6.10; written once, when the state begins), and a person's `UNDO`, `LOCK`, `UNLOCK`, `PUT_BACK`. |
| `tier` | The tier added, removed, tried or shown worse. |
| `tiers_before`, `tiers_after` | The row's tier → effort map on each side: **the previous tiers Undo restores**. |
| `evidence` | The numbers: passes and samples (raw and effective) of the row and of the bar, both bounds, the margin and levels, the window, the strata used and left out, the number of owners, the split by provider × engine × id, and the rule version. |
| `actor_id` | NULL for the job, else the admin. |
| `undone_at`, `undone_by_id` | Set by Undo. |

### 7.3 Where a change takes effect

A change is defined on the row's top tier T, and it reaches a candidate according to where that candidate's tier came
from (§1.1):

| The candidate's tier comes from | Promotion (T+1 added) | Demotion (T removed) |
|---|---|---|
| the table, in an engine's catalogue | the catalogue reads the row, so the model gains a candidate at T+1 | it loses its candidate at T |
| a key's own list (the preset's tier, or the row's lowest) | **where the model stands at T on that list**, it also serves T+1; elsewhere nothing changes | **where it stands above the row's new top**, it moves down to that top; elsewhere nothing changes |
| the owner's hand-set tier | nothing | nothing |

Stated as code would read it, for a key's list, with B the single tier the list gives the model today and `base` the
top of `base_tiers`: when the row's top is above `base` and B = `base`, the model serves B up to the row's top; when
the row's top is below B, it serves the row's top; otherwise B, as today. With `base_tiers` NULL nothing differs from
today.

| Case | Before | After the change |
|---|---|---|
| `deepseek-flash` on the `deepseek` key (preset M); the row S, M is promoted to S, M, L | M | M and L |
| the same; the row is demoted to S | M | S |
| `kimi-k3` on a Moonshot key (the row's lowest, S); the row S, M, L, XL loses XL | S | S |
| `kimi-k3.1-pro` on that key (L); its row L, XL loses XL, and later L (becoming M) | L | L, then M |
| a key model at its row's lowest tier S; the row S, M is promoted to S, M, L | S | S |

The reasoning: a trial runs on the candidates that stand one tier below the asked tier, so a list on which the model
stands at the row's top took part in the trial and has earned the tier, and one on which it stands lower was not
tested there. This keeps today's routing byte for byte until a change happens.

Two precedence questions follow, both answered by the owner's ruling of 2026-11-19 ("the user's hand-set tier, then
the learned tier, then the family rule"):

- **The owner's own tier wins.** A model the owner tiered by hand is not moved. Its runs still count as samples of the
  row.
- **A learned change outranks a preset's shipped tier.** Today a preset's tier is final on a key's list
  (`editable: !preset?.tier`). A preset is a shipped guess of the same kind as a seeded row; a measurement on this
  server outranks it. Without this the owner's own example could not work: in production DeepSeek V4.1 Flash runs on
  a key whose preset fixes it at M. Decided by the owner (§2 d).

### 7.4 Undo, lock, put back

- **Undo**, one click, on a row whose tiers still equal the `tiers_after` of its newest applied change: restores
  `tiers_before` (or lifts the bench), marks the event undone, clears `base_tiers` if nothing automatic remains, and
  starts the 30-day wait of §4.5 with fresh evidence. Earlier changes are undone by editing the row's tiers, as today.
- **Lock** sets `auto_locked`: any open episode ends, the row's cells leave the exploration queues, and the job
  leaves the row alone until it is unlocked. Its runs still count in other rows' bars. **Unlock** resumes with the
  evidence gathered meanwhile.
- **Put back** is the undo of a bench.
- **Any edit of a row's tiers, efforts or ids by an admin** makes those values the base: `base_tiers` is cleared, an
  open episode ends, and the 30-day wait starts. The job never contests a person's edit.

### 7.5 Notifications

The table is server-wide, so the people told are the server's admins (on the owner's server, the owner; decided by
the owner, §2 d). Each applied change sends one notification through the existing owner notification (`notifyOwner`,
the `notify` kind every client already shows), linking to Admin → Model tiers. No new push kind is needed, which
matters because the Android client drops kinds it does not know. Trials opening and ending are history, not
notifications, and so is every exploration run: a cell's standing is on the page. One standing is announced, because
only a person can act on it: a cell shown worse at a tier the rules cannot remove (§6.10). Texts:

| Event | Title | Body |
|---|---|---|
| Promote | DeepSeek V4.1 Flash now also serves tier L | In its tier trial, 27 of 32 tier L tasks passed first time (84 %), against 80 % for the other models on the same kind of task (96 of 120). Undo or lock it in Admin → Model tiers. |
| Demote | Kimi K3 no longer serves tier XL | 8 of 16 first runs at tier XL passed (50 %), against 82 % for the other tier XL models (90 of 110). It still serves S, M and L. Undo or lock it in Admin → Model tiers. |
| Demote, read at a lower tier | Gemini 4 Carbon no longer serves tier XL | Tier XL has too few runs of its own, so the row was read at tier L: 7 of 16 first runs at tier L passed (44 %), against 83 % for the other tier L models (400 of 480). It still serves L. Undo or lock it in Admin → Model tiers. |
| Demote, of a row that served one tier | Claude Opus 5.5 no longer serves tier L | 7 of 16 first runs at tier L passed (44 %), against 83 % for the other tier L models (100 of 120). It now serves tier M instead. Undo or lock it in Admin → Model tiers. |
| Bench | Claude Haiku 5.5 is no longer routed automatically | At tier S, its only tier, 6 of 21 first runs passed (29 %), against 83 % for the other tier S models (250 of 300). It can still be chosen by name. Put it back in Admin → Model tiers. |
| Skipped | DeepSeek V4.1 Flash was not moved: its results differ by engine | At tier M, 4 of 14 first runs passed on opencode and 31 of 36 on claude. Lock the row, or change which engines its provider runs on. |
| Shown worse | Gemini 4 Carbon is below the other tier L models | 7 of 16 first runs at tier L passed (44 %), against 83 % for the other tier L models (400 of 480). It keeps tiers L and XL: only a model's top tier is changed automatically, and tier XL has too few runs to judge it there. It now ranks last at both and gets no more exploration runs at L. Change its tiers or lock it in Admin → Model tiers. |

The numbers in a notification are raw counts over the window, which a person can check against the task list; the
decision itself uses the weighted ones, and the history shows both. "Skipped" and "Shown worse" are sent once per row
and state, not daily.

### 7.6 Admin → Model tiers

A visible change, so a design board comes before the build (§14, task 9). The page gains:

- on a tier the job added, a mark that tells it from a hand-set one ("L · by performance, 27 of 32"), and a struck
  mark for a tier it removed;
- per row: **Undo** (when §7.4 allows it), **Lock** / **Unlock**, **History** (the events of §7.2 with their numbers);
- a row's state when it has one: "Tried at tier L: 12 runs, 30 to 50 needed", "Locked", "Not routed: below the other
  tier S models" with **Put back**;
- per cell, its standing (§6.7) with the counts behind it: "7 of the 20 first runs it needs", "Holds its own: 19 of
  21 first runs passed", "Below the other tier L models: 7 of 16 first runs passed", and for a cell no task reaches
  (§6.8) "No eligible task could run on it in 14 days";
- per tier, whether it is explored: "Tier XL: 1.2 eligible first runs a day; not explored below 2";
- for the page: the three switches of §7.1 (Adaptive tiers, Tier trials, Own-tier exploration).

All copy English. The API is the existing admin controller's (`AdminRoleGuard`), with routes for undo, lock, unlock,
put back, history and the switches.

The owner's own Model tiers view (in Settings, on the web, macOS, iOS and Android) already says where each tier comes
from. A tier that performance set is marked there too, as the ruling of 2026-11-19 asks ("M · learned from 12
runs"). The wire shape gains an optional field beside `source` instead of a new `source` value, so a client released
before the change keeps decoding the list. The field is `learned` on each model of `GET /providers/subagent-tiers`:
`[{tier, removed?, runs}]`, the tiers performance added to the model as it is listed there, or, when it added none, the
ones it removed (`removed: true`), with `runs` the change's `rowRuns`. It is absent on a model performance did not
move and on a tier the owner set.

### 7.7 Audit

`model_tier_event` is the audit trail: every automatic decision with the numbers it rests on and the rule version,
every admin action with its actor, nothing deleted. It holds counts, never a task or an owner. Each trial run and
each exploration run is traceable in both directions: from a task's route reasons to the row (`trial_row_id`, with
`trial_arm` saying which of the two it was), and from an event to the decisions it counted (that row id within the
event's window). A cell's standing is not history: the row holds the newest one (§7.2), and the event `SHOWN_WORSE`
records the one standing that changes the order.

## 8. Schema changes

All additive, each in a data-safe migration numbered above the highest on `origin/main` when it is written (2194 is
taken by `pick_level`). An older server neither reads nor writes any of it.

| Change | Shape |
|---|---|
| `task_route_decision.trial_arm`, `trial_row_id` | Nullable, no default. A CHECK on `trial_arm` (`trial`, `control`, `explore`) added NOT VALID, then validated, as 2194 does. A partial index on `(trial_row_id, created_at) WHERE trial_row_id IS NOT NULL`, which also serves the daily cap's count. No foreign key: a decision outlives a deleted row. |
| `model_tier.auto_locked` | `BOOLEAN NOT NULL DEFAULT false` (a constant default rewrites nothing). |
| `model_tier.base_tiers`, `adjustment_event_id`, `benched_at`, `evidence_since`, `trial_tier`, `trial_started_at` | Nullable, no default. |
| `model_tier.standing` | Nullable JSONB, no default (§7.2). Written by the job only. |
| `model_tier_event` | New table (§7.2), indexed on `(row_id, created_at)`. |
| `model_tier_adaptive_state` | New one-row table: the three switches (each `BOOLEAN NOT NULL DEFAULT true`), the last evaluation, the rule version, and each tier's eligible first runs a day as last counted. |

`features.tierSource`, `features.tierTrial` and `features.tierExplore` are keys of an existing JSON column. A new
table and a server-wide periodic writer each trip the repository's censuses (the migration ledger, the database write
inventory, public-id coverage, the tenant-isolation write trap); the tasks of §14 that add them carry that work.

## 9. Worked examples

The production picture is as read on 2026-12-03: the table from its migrations and design document, the Agents and
providers through `agent_list` and `provider_list`, and for the amendment the owner's task list (§10). **The counts
of passes and samples below are invented to show the arithmetic.** No production run was counted for this document;
§10 gives the queries that would. The days are those of §6.11, counted from the start of exploration.

### 9.1 DeepSeek V4.1 Flash (row 10: S low, M medium; three ids)

- **Today.** The model runs through the `deepseek` API key, on the engines claude, opencode and dsh. The preset fixes
  `deepseek-flash` at M there, beside one other tier M model and `deepseek-v4-pro` at L. Eleven of the 21 Agents are
  on that key (their last provider, as `agent_list` shows it), and the own-engine rule keeps their tier M tasks on it:
  the row's M cell is where its samples will be.
- **Own-tier exploration.** At M the row is owed nothing: its own Agents' regular runs are its samples there, and its
  cell stays above the minimum without a draw (should they stop, it is second in M's queue). At S it is owed runs.
  On the key the preset holds the model at M, so its S cell exists only where an engine's own catalogue lists one of
  its ids (OpenCode, DeepSeek Harness), and the router bills both as keys. A key-only cell is explored only while it
  is below the minimum (§6.9): fourth in S's queue, it gets its 21 runs between about day 40 and day 54, and no
  standing share after that.
- **Gate.** Suppose 43 of its 50 regular samples at M passed, against a standardised bar of 300 of 360. The
  difference is +2.7 points and its lower bound at 90 % is −5.1, above −10: the row may be tried at L.
- **Trial.** One eligible tier L task in ten, on any Agent whose pool holds the key, runs on `deepseek-flash` at the
  key's own effort. No subscription offers the model, so the key is spent: at most 3 runs a day, 50 in all. On those
  eleven Agents the trial normally replaces the tier L model of the same key (`deepseek-v4-pro`, listed at $1.98 per
  million output tokens against $0.6); on a Claude Agent it replaces a subscription's model, which is the bounded
  exception of §6.3.
- **If it does well.** 27 of 32 trial samples pass, against 96 of 120 in the control arm: +4.4 points, lower bound
  −6.4, above −10 with at least 30 samples. The row becomes S, M, L; on the key `deepseek-flash` serves M and L
  (§7.3), and as the cheaper tier L model there it now takes those Agents' tier L tasks. The admins get the Promote
  text of §7.5. The next promotion, to XL, is at least 30 days and a passed gate at L away.
- **If it does badly.** Suppose that at a daily look 9 of 20 have passed: −35 points, upper bound −20.0, below −10.
  The episode ends as failed, 11 tasks were re-run at L, nothing changes, and L is not tried again for 60 days.
- **If it later fails at M itself**, against the other tier M models: the row becomes S and `deepseek-flash` moves to
  S on the key, which is the owner's "give it lower-level tasks afterwards".

### 9.2 Kimi K3 (row 8: S low, M high, L high, XL max)

The widest row, so it shows the ceiling and the downward path. It already serves XL: it is never tried.

- **Own-tier exploration** gives it runs at S, M and L, on its Kimi subscription: it is first in M's queue (its 20 by
  about day 8), fourth in L's (day 19) and third in S's (day 40). At XL it gets none, since XL is not explored
  (§6.11).
- **The downward path, as the rules read.** Suppose 8 of its 16 first runs at XL passed, against 90 of 110 for the
  other tier XL models: −31.8 points, upper bound at 95 % −11.6, below −10. XL is removed and the row becomes S, M,
  L. If L then fails too, the next demotion is at least 3 days later, on its own evidence at L. At the traffic read
  for §6.11 the row would not have those 16 runs at XL: this path needs a server with more XL work than ours, or the
  rule §12 decides.
- **What exploration will show instead.** Suppose 8 of its 16 first runs at L passed, against 400 of 480: −33.3
  points, upper bound at 95 % −14.1. The cell is shown worse at L, which is not the row's top tier. The tiers stay S,
  M, L, XL; the row gets no more exploration runs at L and ranks last at L and, by the presumption of §6.10, at XL;
  the admins get the Shown worse text of §7.5. With the rule §12 decides (task 15) the job instead removes XL, and
  three days later L.
- **On a key.** On a Moonshot key `kimi-k3` stands at the row's lowest tier, S, and none of these steps touches it:
  the row's evidence at L and XL came from the Kimi engine at its efforts there and says nothing about the key's
  default effort at S. M and L share one effort in this row, so the rule that an escalated run avoids the row that
  just failed (§6.4) matters here today, before any promotion.

### 9.3 The Gemini rows

Seven rows, and none of them was picked by any of the routes of §1.5. On the main runner the signed-in Antigravity, a
subscription, offers six of them, so their exploration runs spend no key.

- **Gemini 4 Hydrogen** (row 16: S, M; `measured_on` is NULL, and this design treats measured and unmeasured rows
  alike, since what moves a row is its record here). It is the last row of the table at M, so it is the last of M's
  six cells: its turn ends about day 24 (21 to 28). Three outcomes of the 21 runs of that turn, against 250 of 300:
  - *19 of 21 passed.* +7.1 points, lower bound at 90 % −4.5, above −10. It holds its own and passes the gate: it may
    be tried at L when L's trial is free, and meanwhile it keeps its share at M.
  - *18 of 21.* +2.4 points, lower bound −10.2: just short of the gate, and not shown worse. It stays in the share at
    about a run a day, and with 30 of 36 two weeks later (0.0 points, lower bound −9.7) it passes.
  - *10 of 21.* −35.7 points, upper bound at 95 % −18.1: shown worse at its top tier. M is removed, the row serves S,
    and the admins get the Demote text.

  Part-way through the turn the earlier example still holds: 12 of 18 is −16.7 points with an upper bound of −1.2, so
  nothing happens yet, and exploration goes on to 20. At S the row is the last of eight: day 106.
- **Gemini 3.8 Flash** (row 4: S, M). Antigravity does not list it. On this runner only the `gemini` key on OpenCode
  does, and a key's list gives a model its row's lowest tier, S (§1.1). So it is explored at S, on the key, and only
  while below the minimum: first in S's queue, its 21 runs by about day 14. Its M cell has no candidate anywhere on
  this runner: no task can reach it, the gate, which reads the top tier, never opens, and the page says so (§7.6).
  The lever is a person's: an engine that lists the model, or the owner's own tier M for it on the key.
- **Gemini 4 Neon** (row 5: L, XL). Second in L's queue, behind Claude Opus 5.5: its 20 by about day 11. Suppose 19
  of 21 passed, against 400 of 480: +7.1 points, lower bound −4.4. It holds its own at L and keeps a share there,
  0.60 runs a day. It already serves XL, so it is not tried higher.
- **Gemini 4 Carbon** (row 15: L, XL). Sixth in L's queue: its turn ends about day 28. Suppose that at a daily look 7
  of its 16 runs have passed: −39.6 points, upper bound at 95 % −19.6. It is shown worse at L: no more exploration
  runs, last at L and by presumption at XL, nine tasks were re-run at XL, and the admins get the Shown worse text.
  Its tiers stay L and XL, because the rule moves only the top tier and XL has no samples. This is the case §12
  decides: from task 15 the row loses XL, and three days later L.
- **The three Orchestrator rows** (L, XL) are fifth, seventh and eighth in L's queue: days 23, 32 and 36.
- **At XL** none of the six is explored (§6.11).
- **Quota.** Antigravity's quotas are per model. An exploration run never goes to a model or an account near its
  limit (§6.9), so a cell whose model is out of quota waits while the run goes to the next cell: its day is then
  later than the one above, and the others' sooner. Antigravity ids carry a level suffix; `modelTierRowOf` drops it
  when given the engine, which is why the job passes the run's engine.

## 10. Production numbers this design needs

The production database was not read for this document, in either version. The amendment read two things in its
place.

**The task traffic, from the owner's task list** (`orbit task list --json --all` for the owner's account, on
2026-12-03): the 1,669 tasks created in the 21 days from 2026-11-12 to 2026-12-02. Of them 1,608 have the shape a
draw needs (1,543 accepted by evidence judgment and 93 by an acceptance command, less those that name a model or
verify another task), and 1,428 of those pin neither a provider nor an engine:

| Tier the coordinator suggested | S | M | L | XL | none |
|---|---|---|---|---|---|
| Tasks in the 21 days | 175 | 646 | 564 | 25 | 18 |
| A day | 8.3 | 30.8 | 26.9 | 1.2 | 0.9 |
| Median day; quietest; busiest | 7; 2; 18 | 31; 5; 62 | 26; 5; 54 | 1; 0; 5 | |

§6.11 uses these as each tier's eligible first runs a day. They stand in for it, and differ from it in known ways:
they count tasks created, not first runs started (237 of the 1,608 were still open when read); the tier is the
coordinator's hint, which a mode's minimum can raise at dispatch; whether the normal pick was in the asked tier (test
5 of §6.1) cannot be read from a task; they leave out the 180 tasks with a provider or engine pin, which a draw can
still take for a row inside the pin; and they are one owner's tasks, about nine in ten of them on Agents of the main
runner. Q2 below gives the real figure once `pick_level` is recorded.

**The routes since 05:13 UTC on 2026-12-03** (41 SubAgent routes and 11 task routes, none on a Gemini model) are as
the coordinator of the "Per-model tier table" project read them and stated them in this amendment's task; they were
not read again here.

Each query below is read-only and runs against the production database; `failed(s)` stands for
`releaseWasFailureSql('s')` (`common/session-release.ts`) and `not_counted(s)` for `notCountedSql('s')`, the SQL form
of `runNotCounted` (`common/run-not-counted.ts`). The module's own query is `readTierEvidence`
(`tasks/model-tier-evidence-query.ts`).

**Q1. How much traffic each tier and model has, and how it does** (works today; it attributes by the asked tier, which
is all there is before 2194). It decides whether the minimums of §4.3 are reachable.

```sql
WITH counted AS (
  SELECT s.id, s.task_id, s.provider, coalesce(s.engine, s.provider) AS engine, s.model, s.created_at,
         failed(s) AS run_failed,
         row_number() OVER (PARTITION BY s.task_id ORDER BY s.created_at, s.id) AS ordinal,
         count(*)     OVER (PARTITION BY s.task_id) AS counted_runs
    FROM session s
   WHERE s.starts_task_work AND NOT not_counted(s)
)
SELECT d.level AS asked_tier, c.provider, c.engine, c.model, t.completion_criterion,
       count(*) AS first_runs,
       count(*) FILTER (WHERE t.status = 'DONE' AND c.counted_runs = 1 AND NOT c.run_failed) AS passed,
       count(*) FILTER (WHERE c.run_failed OR c.counted_runs > 1) AS failed
  FROM counted c
  JOIN task t ON t.id = c.task_id AND t.verifies_task_id IS NULL AND NOT t.is_foreman AND t.model IS NULL
  JOIN task_route_decision d ON d.session_id = c.id AND d.applied AND d.level IS NOT NULL
 WHERE c.ordinal = 1 AND c.created_at >= now() - interval '90 days'
 GROUP BY 1, 2, 3, 4, 5
 ORDER BY 1, first_runs DESC;
```

The FAIL-verdict and send-back clauses of `taskFirstPassByModel` are added to `failed` in the real module; they are
left out here to keep the query readable.

**Q2. How long a trial and a turn of exploration would take.** The same `counted` set, restricted to
`t.completion_criterion = 'EVIDENCE_JUDGMENT' OR (t.completion_criterion = 'EXECUTABLE' AND t.acceptance_command IS
NOT NULL)`, counted per `d.level` and day. A tier with N such first runs a day gives `min(0.10 × N, 3)` trial runs a
day; 30 samples take `30 /` that many days. It gives `0.20 × N` exploration runs a day, of which one cell takes at
most 3: the figure §6.11 took from the task list, which says whether a tier is explored (N of 2 or more) and how long
its queue is.

**Q3. The evidence itself, once 2194 is deployed:** Q1 with `d.pick_level = d.level` added and grouped by
`d.pick_level`. Comparing Q1 and Q3 over the same days shows how many runs the asked tier would have attributed to the
wrong tier.

**Q4. The spread of ratings per rater**, to set the brake of §3.5: from `subagent_run` where `rating_score IS NOT
NULL` and `rated_at` is in the window, the mean and standard deviation of `rating_score` per rater model (the rater's
engine, provider and model are stored beside the rating) and per rated model after subtracting the rater's mean.

**Q5. What a trial run or an exploration run costs on a key:** `avg(s.cost_usd)` and its 90th percentile over counted
first runs of the last 30 days where `s.provider = 'deepseek'`, per `d.level`; the same for the providers `moonshot`
and `gemini`, which hold today's other key-only cells (§6.11).

**Q6. Which cells starve, once 2194 is deployed:** Q3 grouped by `d.pick_level`, provider, engine and model, with
`count(*)` as the cell's own-tier first runs in the window, `count(*) FILTER (WHERE d.trial_arm = 'explore')` of
them, and `max(c.created_at)`, ordered by the count, fewest first. A row × tier of the table that is absent from the
result has had no own-tier run at all. Before exploration starts that is every cell of §1.5; afterwards it is a cell
no eligible task could reach (§6.8).

## 11. The numbers behind the thresholds

Every probability in this document was computed by exact enumeration of the binomial outcomes under the rules of §4.3,
with the rule checked after each sample. The script (`tier-adaptive-numbers.py`, standard-library Python) is attached
to this design's task evidence (orbit task 35879NGZJUpUroM6JJ3UR); task 2 of §14 turned its functions into the evidence
module (`tasks/model-tier-evidence.ts`) and its tables into that module's spec fixtures. The bar is measured on 120
samples unless said; a control arm seven times the size of a trial arm (210, the seven in ten of §6.2) gives slightly
better figures (an equal row promoted 71.5 % of the time in place of 69.7 %).

The amendment's figures come from a second script (`tier-explore-numbers.py`, standard-library Python, attached to
the evidence of orbit task 3589Yj69IuCKwW6kVg7Vq). It first rebuilds the rules from their definitions here and
re-derives rows of tables A to D, the figures of §3.4 and the control-arm figure above, so that what it adds is known
to come from the same rules. Then it computes tables I to K below, the days of §6.11 (its part L: the queue of §6.8
run day by day, once at an even flow and 400 times over the 21 measured days, seeded) and the bounds quoted in §9
(its part M). Task 2 of §14 took its functions and fixtures as well.

**The figures at a share of 20 %** (§2 f) come from that second script with its share set to 0.20 and its threshold
to 2 (the copy is attached to the evidence of orbit task 358Cun3KiDIGuog5AA902). What moves is what depends on the
share: the column of table I that is tier S's flow and the rates quoted under it, the threshold of §6.7, and every
day and run count of §6.11 and §9. Tables J and K ask what a cell's samples show and cost, which no share changes;
recomputed, they are as they were. `tasks/model-tier-evidence.spec.ts` runs the same enumeration and the same queue
on the module's own functions, with the script's seed, and holds each table below and each day of §6.11 to the
figure printed here.

**A. The rules in observed passes.**

| Bar | Promote at 30 / 40 / 50 samples, at least | Trial fails at 10 / 20 / 30, at most | Demote at 15 / 20 / 30 / 40 / 60, at most |
|---|---|---|---|
| 84 of 120 (70 %) | 22 / 29 / 36 | 3 / 8 / 14 | 5 / 8 / 13 / 18 / 28 |
| 96 of 120 (80 %) | 25 / 33 / 40 | 5 / 11 / 17 | 7 / 10 / 16 / 22 / 34 |
| 108 of 120 (90 %) | 27 / 36 / 44 | 6 / 13 / 20 | 9 / 12 / 19 / 27 / 41 |

**B. One trial episode, bar 80 %.**

| True rate | Promoted | Stopped as failed | Not proven | Mean trial runs | Mean failed trial runs |
|---|---|---|---|---|---|
| 90 % | 99.4 % | 0.2 % | 0.5 % | 30.4 | 3.0 |
| 85 % | 92.1 % | 1.3 % | 6.6 % | 32.6 | 4.9 |
| 80 % | 69.7 % | 4.8 % | 25.5 % | 36.4 | 7.3 |
| 75 % | 39.5 % | 13.4 % | 47.1 % | 38.9 | 9.7 |
| 70 % | 16.6 % | 29.5 % | 54.0 % | 37.6 | 11.3 |
| 60 % | 1.3 % | 74.7 % | 24.1 % | 25.7 | 10.3 |
| 50 % | 0.0 % | 97.3 % | 2.6 % | 15.3 | 7.6 |
| 30 % | 0.0 % | 100.0 % | 0.0 % | 10.2 | 7.2 |

The worst mean number of failed trial runs over every true rate from 5 % to 99 % is 11.5.

**C. Demotion of a row at a tier it serves, bar 80 %.**

| True rate | Demoted by 20 samples | by 40 | by 60 | by 120 |
|---|---|---|---|---|
| 80 % | 0.6 % | 0.8 % | 0.8 % | 0.8 % |
| 75 % | 2.7 % | 3.7 % | 4.0 % | 4.1 % |
| 70 % | 7.8 % | 11.9 % | 13.6 % | 15.2 % |
| 60 % | 31.2 % | 49.7 % | 59.9 % | 76.3 % |
| 50 % | 65.3 % | 87.7 % | 95.1 % | 99.6 % |
| 40 % | 90.0 % | 99.1 % | 99.9 % | 100.0 % |

**D. The gate, bar 80 %.**

| True rate | Qualified by 20 samples | by 40 | by 60 |
|---|---|---|---|
| 90 % | 86.7 % | 98.3 % | 99.8 % |
| 80 % | 41.1 % | 65.3 % | 78.1 % |
| 75 % | 22.5 % | 39.1 % | 48.7 % |
| 70 % | 10.7 % | 19.1 % | 23.1 % |
| 60 % | 1.6 % | 2.6 % | 2.8 % |

**E. Flapping: promoted, then demoted within the next 60 own-tier samples** (a reversal needs 15 new samples).

| True rate | Promoted | Demoted afterwards, given promoted |
|---|---|---|
| 80 % | 69.7 % | 0.0 % |
| 70 % | 16.6 % | 0.0 % |
| 60 % | 1.3 % | 3.5 % |

**H. The chosen values beside their neighbours, bar 80 %.**

| Margin | Promoted when equal | when 10 points worse | when 20 points worse |
|---|---|---|---|
| 5 points | 41.6 % | 4.9 % | 0.2 % |
| **10 points** | 69.7 % | 16.6 % | 1.3 % |
| 15 points | 89.1 % | 38.5 % | 5.5 % |

| Cap on trial samples | Promoted when equal | Mean failed trial runs when equal |
|---|---|---|
| 30 | 42.7 % | 5.8 |
| 40 | 59.1 % | 6.7 |
| **50** | 69.7 % | 7.3 |
| 60 | 74.4 % | 7.7 |

| Demotion rule | An equal row demoted within 120 samples | A 50 % row demoted within 40 |
|---|---|---|
| one-sided 80 %, from 12 samples | 10.2 % | 98.3 % |
| one-sided 90 %, from 15 samples | 2.7 % | 94.4 % |
| **one-sided 95 %, from 15 samples** | 0.8 % | 87.7 % |

| One engine's own samples | Shown no worse from | Shown worse up to |
|---|---|---|
| 8 | 8 passes | 3 passes |
| **12** | 11 passes | 6 passes |
| 20 | 17 passes | 11 passes |

Also from the script: without a minimum, a perfect record would satisfy the promotion bound from 4 samples; a bar of
24 of 30 has one-sided 90 % bounds of 69.2 % and 87.7 %; under the decay of §3.4 one sample a day gives a weight of
38.3 and an effective size of 67.3.

**I. Runs a cell needs for 20 effective samples, by how fast they come** (the decay of §3.4).

| Runs a day to one cell | 3 | 1.67 | 1 | 0.5 | 0.385 | 0.30 | 0.25 |
|---|---|---|---|---|---|---|---|
| Runs needed | 21 | 21 | 21 | 22 | 24 | 27 | never |
| Days they take | 7 | 12 | 20 | 42 | 60 | 87 | |

A cell takes at most 3 runs a day; 1.67 a day is the whole of tier S's fifth. One cell inside 60 days needs 0.385
runs a day, which is a fifth of 1.93 eligible first runs a day; inside the 90-day window 0.297, a fifth of 1.49. A
steady flow holds 67.3 effective samples per run a day: 0.297 runs a day hold 20, 0.223 hold 15, 1.03 hold 69, 0.60
hold 40, 0.24 hold 16 and 0.21 hold 14. A new sample outweighs old ones: 21 samples that are 60 days old have an effective size of 21.0, with
one fresh sample beside them 16.9, with three 15.8, with ten 20.6.

**J. What a cell shows at one look, at its 20th sample, bar 80 %.**

| True rate | Not worse (passes the gate) | Neither | Shown worse |
|---|---|---|---|
| 90 % | 86.7 % | 13.3 % | 0.0 % |
| 85 % | 64.8 % | 35.2 % | 0.0 % |
| 80 % | 41.1 % | 58.6 % | 0.3 % |
| 70 % | 10.7 % | 84.5 % | 4.8 % |
| 60 % | 1.6 % | 73.9 % | 24.5 % |
| 50 % | 0.1 % | 41.1 % | 58.8 % |
| 30 % | 0.0 % | 1.7 % | 98.3 % |

At 20 samples a cell is not worse from 17 passes and shown worse up to 10; at 15 samples it is shown worse up to 7.
Most cells are "neither" at the minimum, which is why the share (§6.10) goes on adding samples.

**K. Bringing one cell to the minimum: 20 samples, unless it is shown worse first (from 15), bar 80 %.**

| True rate | Cut off before 20 | Mean runs | Mean failed runs | Failed beyond a pick that passes 80 % |
|---|---|---|---|---|
| 90 % | 0.0 % | 20.0 | 2.0 | −2.0 |
| 80 % | 0.6 % | 20.0 | 4.0 | 0.0 |
| 70 % | 7.8 % | 19.7 | 5.9 | 2.0 |
| 60 % | 31.2 % | 18.8 | 7.5 | 3.8 |
| 50 % | 65.3 % | 17.2 | 8.6 | 5.2 |
| 30 % | 98.7 % | 15.2 | 10.6 | 7.6 |
| 0 % | 100.0 % | 15.0 | 15.0 | 12.0 |

A row whose only tier is S is cut off from 20 samples, not 15 (§6.7), so it always runs its 20. With the rule read
once a day and 3 runs a day at most, a cell that fails every time ends after 15 to 17 runs.

## 12. Decided, open, and known limits

**Decided by the owner** (2026-12-03, on reading this design, §2 d). The document followed the recommendation in each
case, so nothing in it changed with the decision.

1. **A learned change outranks a preset's shipped tier on a key's list** (§7.3). It follows the ruling of 2026-11-19,
   and DeepSeek V4.1 Flash, which runs on a key whose preset fixes its tier, could not be moved otherwise. The
   alternative, dropping the preset tiers of models that have a row, would have changed today's routing at once
   (`deepseek-flash` would fall to S on the key, its row's lowest tier).
2. **A tier trial may spend a metered key when no subscription offers the model** (§6.3, §6.5), within the caps: it is
   what trying a key-only model means. The amendment applies the same decision to own-tier exploration, more
   narrowly: only while the cell is below the minimum (§6.9).
3. **A row that fails at S, its only tier, is benched automatically** (§4.6), on 20 samples, with a notification and a
   one-click return.
4. **Admins are who is notified** (§7.5), since the table is the server's.

**Decided by the owner (2026-12-03, §2 g): the one point the amendment raised.** The answer is yes, and task 15
implements it (`demoteReadsTier` picks the tier; the daily job reads it; §4.3, §4.6, §6.10, §7.5 and §9 follow it).

- **A row whose top tier cannot be measured.** Ten of the nineteen rows have XL as their top tier, and XL is not
  explored at today's traffic (§6.11). When a row's top tier has fewer than 15 samples, the Demote rule reads the
  highest tier of the row at which it has 15, and a row shown worse there loses its top tier, one tier per change
  as always (Gemini 4 Carbon: L, XL → L, then three days later → M, where it is measured again). Everything else
  stays as before: the cooldowns (3 days between demotions, 30 days after a person's change, 7 days after a
  promotion of the top tier, which waits for 15 own-tier samples only when the top tier is the one read), the
  engines check, and one change a row a day. The event is a `DEMOTE` at the tier removed, and its numbers carry
  `readTier` when that is another tier; the notification says so (§7.5). The reasoning is the presumption of §6.10:
  a model that fails a tier's work is not better at the tier above. A row with no tier of 15 samples is left alone.

**Known limits.**

1. **Several owners.** Evidence is pooled across the server's owners. If two owners' work differs a lot and each
   favours different models, a row is compared with peers on other work; the evidence shows the owner count, and
   adding owner to the strata of §4.1 is a change to one function. Likewise a trial or an exploration run on a key
   spends the key of the account whose task it is; a server whose owners pay for their own keys would want an
   account-level opt-out, which this version does not have.
2. **Deploy work not declared as such.** A deploy task filed with an acceptance command instead of OWNER_CONFIRMED
   cannot be told from any other task and can be drawn.
3. **Low traffic.** A tier with fewer than about five eligible first runs a day cannot finish a trial at a 10 % share
   (§4.3), and one with fewer than two is not explored (§6.7). At the traffic read on 2026-12-03 that is XL, with
   1.2 a day: its rows are judged only where the router picks them by itself, 30 trial samples there would take about
   250 days, so no row is promoted to XL, and the point decided above follows from it. Nothing breaks.
4. **A thin tier is measured in turn.** At S a fifth holds six of eight rows at 20 at a time, and measures each row
   again about every 100 days (§6.11). The lever is the share; holding all eight would take 22 %.
5. **A cell no runner offers** cannot be explored: on the main runner Gemini 3.8 Flash at M, Kimi K3.1 Pro at XL, and
   Grok 4.7 anywhere. The page says so (§7.6); what an owner signs in to, and which keys they hold, is theirs to
   change.
6. **A model changed behind its id.** The row keeps its old evidence at falling weight; a real change of quality shows
   within one to two half-lives.
7. **One row on trial per tier** means a queue: with several rows past the gate for tier L, the last waits for the
   others' episodes.
8. **The first weeks.** Evidence starts with migration 2194; until the minimums are met the job changes nothing
   (§13).
9. **The traffic behind §6.11 is a stand-in** (§10): tasks created, by the coordinator's hint, for one owner. Q2
   replaces it after deployment (§14, task 14), and the days of §6.11 move in proportion.

## 13. Rollout

The owner ruled out an observe-only period (§2 e): each piece acts from the day its code is deployed. The routing
convention is that a new policy runs in shadow first, and this design departs from it on the owner's word. Three
things stand in for the shadow period: no rule can act before its minimum of samples exists; the page that undoes a
change is deployed before the code that makes one, and the notification with it; and three switches stop things at
once.

1. **Record.** `pick_level` is on `main` (35873) and records from the day it is deployed. Task 1 adds the draw's
   columns and `tierSource`. Nothing behaves differently, and evidence starts here.
2. **The order within a tier and the re-run rule** (tasks 3 and 4). The re-run rule acts at once. The order has
   nothing to read until a standing is written.
3. **Own-tier exploration** (tasks 5 and 8). From the first evaluation after both are deployed, one eligible first
   run in five at each explored tier goes to that tier's queue: at today's traffic 13.2 runs a day, at S, M and L. The
   last cell of M has its 20 about 24 days later, the last of L after about 40 (§6.11). A cell shown worse ranks last
   from the evaluation that finds it.
4. **Tier trials and automatic changes** (tasks 6 and 11, after 7 and 10). From the first evaluation, the rules act.
   A row that already has 15 samples at its top tier and is shown worse there is demoted that day, and the admins are
   told with the numbers and the way to undo it. The first tier trial needs a row past the gate (20 own-tier
   samples), and the first promotion 30 trial samples after that: 10 days at least.

**The switches** (§7.1) are Adaptive tiers, Tier trials and Own-tier exploration, all on when deployed. They are for
stopping, not for staging.

**Backing out.** Adaptive tiers off stops the job, both draws and the reading of standings, and leaves the table as
it stands; each row's automatic change can be undone on the page; all migrations are additive. The table is never
left in a state the code before it cannot read.

**Afterwards.** Task 14 reads production (Q1 to Q6) two weeks after exploration starts and again when the first
episode has ended, and reports to the owner. Nothing waits for it.

## 14. Implementation plan

Sizes are the routing tiers. The prerequisite, **orbit task 35873TxYHHFqUfzSgBTVZ** (`pick_level`, the one-tier
floor), was in flight when this amendment began and finished during it: the task is done and its work is on `main`
(`89a0e38315` and the four commits after it; migration 2194; `MODEL_ROUTING_POLICY_VERSION` 5). So task 1 can start
now, on the names of §1.3 as they landed. Deploying 35873 was not part of that task: evidence starts on the day
migration 2194 reaches production. Orbit task 3586xWmddWq6lOcV7g57M has landed too (`7d8beef52e`), and nothing here
depends on it.

| # | Task | Depends on | Size | Why this size |
|---|---|---|---|---|
| 1 | **Record what attribution and the draw need.** `features.tierSource` on every routed decision; the columns `trial_arm` (`trial`, `control`, `explore`) and `trial_row_id` with their migration; `readRunHistory` and `TaskRouteSummary` carry them. No behaviour change. | 35873 (landed) | M | One additive migration with its census specs and a recording change in one module, but in the dispatch path, where a mistake breaks every task start. |
| 2 | **The evidence module.** Pure functions for §3, §4 and a cell's standing (§6.7): pass / fail / pending, decay, strata, Wilson and Newcombe, every rule, the three states, the order of a queue, a tier's eligible first runs a day; unit specs pinned to the tables of §11 and to the queue runs of its second script; the aggregate query with a pg spec; the Quality view moved to the same not-counted set. | 1 | L | The statistical core: an error here moves a tier or starves a row silently, and the query joins sessions, tasks, verdicts and decisions across owners. |
| 3 | **Adjustment state and the Admin API.** The `model_tier` columns, `standing` among them, `model_tier_event`, the state table with its three switches; undo, lock, unlock, put back, history and the switches in the admin service and controller; routing honours `benched_at`; the key-list rule of §7.3 in `keyModelRow`. | 1 | L | A migration with three censuses, and two changes to what routing reads from the table (bench, key lists), each needing pg and routing specs. |
| 4 | **The order within a tier, and the re-run rule.** `compareTogether` ranks a candidate whose cell is shown worse after the others, with the presumption for higher tiers and its reason line (§6.10); an escalated run avoids the row that just failed (§6.4); the policy version. | 3 | M | Two small rules, but in the ranking every task run passes through, each to be proven against the own-engine rule and the money rule. |
| 5 | **Own-tier exploration in the router.** The draw and its bands (§6.2); eligibility; the queue read from the table copy; which cell can take a run; the account and the money rule; the daily cap (read with the dispatch inputs, counted within a batch); `drawn` before `ownPick` (§6.9); the recording and the reason lines (§6.12). | 1, 3, 4 | L | It changes the core pick of `routeTaskRun` against the owner's own-engine ruling, with five conditions per cell and a count shared within a batch. |
| 6 | **Tier trials on the same draw.** The trial band; the candidate one tier below, at the effort the promotion would write; the episode's caps; both arms recorded; the reason lines of §6.6. | 5 | M | It reuses task 5's draw, eligibility, cap and place in the pick; what is new is the candidate one tier below and the two arms. |
| 7 | **Notifications.** The five texts of §7.5 to every admin through `notifyOwner`: once per applied change, and once per standing that is announced. | 3 | S | One call per event with fixed copy and its specs; no new push kind, so no client change. |
| 8 | **The daily job, measuring.** Leader-only evaluation under the advisory lock: the evidence, each tier's eligible first runs, every cell's standing, the queues, the `SHOWN_WORSE` event with its notification, the table refresh; pg specs over seeded histories; the tenant-isolation exemption for a server-wide writer. **Own-tier exploration starts when this task and task 5 are deployed.** | 2, 3, 7 | L | The design's first server-wide periodic writer: one lock with Admin's writes, idempotent across restarts and leader changes, and what it writes steers one eligible run in ten. |
| 9 | **Design board for Admin → Model tiers.** The row states, the cell standings, the marks, actions, history and switches of §7.6, and the mark in the owner's own view, drawn from the real console, for the owner to approve. | this document | M | A visible change to an admin page with several new states; a board, not code. |
| 10 | **Admin → Model tiers, web.** Build the approved board on the API of task 3. | 3, 9 | M | One page: new row and cell states, three actions, three switches and a history drawer, with their tests. |
| 11 | **The daily job, deciding.** Episodes, the rules in order, cooldowns, the engines check, one change per row, events, applied changes with their notifications; pg specs over seeded histories. **Tier trials and automatic changes start when this task is deployed**, so it lands after the page that undoes them. | 6, 7, 8, 10 | L | It joins every piece above and writes the table unattended from its first evaluation. There is no observe step to catch a mistake, so its specs carry that weight. |
| 12 | **The owner's Model tiers view marks a tier that performance set**, on the web, macOS, iOS and Android, from an optional wire field beside `source` (§7.6). | 3, 9 | M | Small on each client, but four of them, each with its own tests and copy check, and a wire shape older clients must keep reading. |
| 13 | **Documents and help.** `model-tier-table-design.md`, `model-routing-design.md` and `subagent-design.md` point here where they describe tiers, fits, the own-engine rule and reasons; the help center's pages on models and tiers (`docs/help/models-keys-and-accounts/`), English source and translated copy. | 5, 6, 11 | S | Text only, across known files. |
| 14 | **Production numbers, after deployment.** Run Q1 to Q6 two weeks after exploration starts, and again when the first episode has ended; compare them with §6.11 and with the job's events; report to the owner, with any number that should move (the share at S, the brake of §3.5). Nothing waits for it. | 8, 11 | M | Production reads and a judgment on them; no new code, and no switch to throw. |
| 15 | **The point of §12, which the owner approved (2026-12-03):** the Demote rule reads the highest tier with 15 samples when the top tier has fewer. The pure rule is task 2's (`demoteReadsTier`); this task makes the job act on it, with its specs, its notification text, and this document. | 2, 11 | S | One condition in the job where it picks the tier to read, and its fixtures. |

Tasks 2 and 3 can run side by side after 1, and 4 follows 3. Task 9 can start now. Task 12 is not on the way to
task 11 and can land after it. Nothing ships behind a switch that is off: a task's code acts from its deployment
(§13), which is why 10 comes before 11 and 7 before 8.
