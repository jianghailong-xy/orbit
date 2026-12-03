# Adaptive model tiers: a row moves up or down by how it performs

**Status**: design proposal (2026-12-03). No code yet. The owner ruled on the two open questions the same day (§2);
four consequences of those rulings are listed for confirmation in §12 and the document follows the recommended answer
to each.

> **Words.** A **row** is one model of the model tier table (`model_tier`,
> [`model-tier-table-design.md`](./model-tier-table-design.md)); its **tiers** are the sizes S / M / L / XL it serves,
> and its **top tier** is the highest of them. The **asked tier** of a run is the tier its route decision asked
> (`task_route_decision.level`); the **tier it ran at** is the tier of the pick's own row (`pick_level`, §1.3). A
> **sample** is one task's first counted work run (§3.1). The **bar** is what the other models achieved on the same
> kind of work at the same tier (§4.1). A **tier trial** is one run of a task of tier T+1 on a row whose top tier is
> T; an **episode** is the series of tier trials of one row at one tier. A **promotion** adds the tier above a row's
> top tier, a **demotion** removes its top tier, and a **benched** row is no longer routed automatically.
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
  nothing. Regular samples are weighted with a 30-day half-life over a 90-day window. SubAgent ratings never move a
  row; a clearly poor rating record only stops a row from being tried higher.
- **The comparison** (§4). A row is compared with what the other models did at the same tier, never with a fixed pass
  rate. The test is an interval on the difference of the two pass rates (Newcombe's, built from two Wilson intervals)
  against a margin of 10 points.
  - *Promote* when 30 to 50 tier-trial samples show the row is not more than 10 points worse (one-sided 90 %).
  - *Demote* when 15 or more samples at its top tier show it is more than 10 points worse (one-sided 95 %).
  - One tier per change. 30 days between promotions, 3 days between demotions, 60 days before a failed tier is tried
    again. A row that fails at S, its only tier, is benched on 20 samples.
- **Tier trials** (§6). One eligible task in ten (a seeded draw on the task id) at tier T+1 runs on the row being
  tried, only on first runs of tasks accepted by a command or by evidence judgment. The undrawn nine in ten are the
  control arm, so a trial is compared with the same kind of task in the same weeks. At most 3 trial runs a day and 50
  per episode; the expected number of failed trial runs per episode is at most 11.5, and each costs one extra run at
  the asked tier. A trial is always exactly one tier below the asked tier, so it stays inside the one-tier floor, and
  a failed trial is re-run at the asked tier by the normal escalation rule.
- **Applying a change** (§7). A deterministic job on the leader apiserver evaluates once a day, writes the change to
  `model_tier` with its numbers and the tiers it replaced, and notifies every admin. Admin → Model tiers undoes the
  newest change of a row in one click, locks a row against automatic changes, and shows the history.
- **It depends on** `task_route_decision.pick_level` (orbit task 35873TxYHHFqUfzSgBTVZ, §1.3): without the tier a run
  ran at, performance cannot be attributed. Evidence therefore starts on the day that column is deployed.
- **Checked numbers.** Every threshold was computed exactly (binomial enumeration, §11). A row equal to its
  peers is promoted by a trial 70 % of the time and wrongly demoted 0.8 % of the time; a row 30 points worse is
  demoted within 40 samples 88 % of the time and almost never promoted.
- **Plan** (§14): eleven tasks after the prerequisite, rolled out observe-first (§13).

## 1. What exists today

Read on `origin/main` at `0b1757fb64` (2026-12-03), plus the two task branches named below.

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

Orbit task 35873TxYHHFqUfzSgBTVZ (commit `1b577636fe` on its branch, not landed when this was written) adds
`task_route_decision.pick_level` in migration 2194: the tier of the pick's own row, NULL for an untiered pick, for an
unrouted run and for every row written before the migration. `readRunHistory` reads it back as `ranLevel`, and
escalation starts from it: the next tier is `max(ran + 1, the tier the task asks now)`, capped at XL. The same task
adds the one-tier floor: a row more than one tier below the asked tier is not a candidate, and a task with nothing in
reach waits (`MODEL_TIER_UNAVAILABLE`). It sets `MODEL_ROUTING_POLICY_VERSION` to 5.

This design reads `pick_level` for attribution (§3.3) and relies on both rules for trials (§6.4). The names above are
that branch's; if they change before it lands, this document follows them.

### 1.4 The rules a trial has to live with

- **Own engine.** An Agent's own engine and credential keep a run while they can take it at the asked tier (owner,
  2026-11-20); the router's ranking decides only when they cannot (`ownPick` in `routeTaskRun`).
- **Subscription before key.** Every usable subscription is ranked before any metered key (`compareAccounts`). Orbit
  task 3586xWmddWq6lOcV7g57M (commit `52e3ec4107` on its branch) extends the rule to delegate calls that name a
  workspace whose default is a key.
- **Dispatch stays pure.** Model selection at dispatch is a pure function with no network call; anything learned is
  written beforehand and read as input.
- **A pin is not routed.** A task that names a model runs as named.

## 2. The owner's decisions

Both were made on 2026-12-03.

**(a) Changes are automatic, and the owner is told.** Each change moves one tier, is written to the model tier table
marked as a performance adjustment with its numbers, and Admin → Model tiers can undo it in one click or lock a row
against automatic changes. *What follows:* there is no approval step, so the thresholds have to be safe unattended
(§4.4), every change has to be reversible from what the row itself records (§7.2), and a person's edit always
outranks the job (§7.4).

**(b) Tier trials.** About 10 % of the tasks one tier above a row's top tier are tried on it; only tasks with
automatic acceptance (an acceptance command, or evidence judgment); never verification, coordinator or foreman work,
OWNER_CONFIRMED or deploy work; a row stops being tried at a tier once it has enough samples there; a failed trial is
re-run by the normal escalation rule. *What follows:* promotion evidence comes from trials only, the draw makes the
undrawn tasks a control group (§4.1), and "enough samples" is a number (§4.3).

## 3. The signal

### 3.1 A sample is a task's first counted work run

A work run is a session that starts the task's work (`session.starts_task_work`). A run is **counted** unless
`runNotCounted` (`common/run-not-counted.ts`) names it: `usage-limit`, `capacity`, `account`, `transport` or
`admission`. Those failures say nothing about the model, and the router already leaves them out of escalation. The
Quality view leaves out only the first two (`limitFailure`); the job uses the router's wider set, and the view should
follow (§14, task 2).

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
| `level = pick_level = T`, not a tier trial | a **regular sample** of the pick's row at T |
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
tried, on which the row could have run, into two groups: about one in ten is tried on the row, the rest run on the
router's normal pick. Both arms hold the same kind of task, from the same owners, in the same weeks, and nothing but a
hash of the task id decides which arm a task is in. That is a randomised comparison, so task difficulty needs no
model.

**For regular traffic the bar is every other model's regular samples at that tier**, in the same window with the same
decay. Regular traffic is not randomised: the own-engine rule and the money rule decide who runs what. The bar is
therefore standardised to the row's own mix:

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
| **Gate** | regular samples at the row's top tier T, at least 20 | `lower(d)` at one-sided 90 % ≥ −10 points; no ratings brake (§3.5); T is not XL; no cooldown (§4.5) | the row may be tried at T+1 |
| **Promote** | the episode's trial samples, at least 30 and at most 50, against its control arm | `lower(d)` at one-sided 90 % ≥ −10 points | T+1 is added to the row |
| **Trial failed** | the episode's trial samples, at least 10 | `upper(d)` at one-sided 90 % < −10 points | the episode ends; nothing changes |
| **Trial not proven** | the episode | 50 trial samples, or 60 days, with neither of the two above | the episode ends; nothing changes |
| **Demote** | all samples at the row's top tier T, at least 15 | `upper(d)` at one-sided 95 % < −10 points | T is removed from the row (§4.6); a row whose only tier is S is benched instead |
| **Bench** | all samples of a row whose only tier is S, at least 20 | `upper(d)` at one-sided 95 % < −10 points | the row is no longer routed automatically (§4.6) |

Why each number:

- **Gate, 20 samples.** A row is tried one tier up only after it is shown to hold its own where it is: "performs
  well" in the owner's words. At 20 samples a row 10 points better than an 80 % bar qualifies 87 % of the time, an
  equal one 41 % (65 % by 40 samples), and one 20 points worse 2 %.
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

"All samples" at a tier are the row's regular samples and, while they are in the window, the trial samples that
earned it the tier, each in its stratum.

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

A wrong promotion is cheap to correct for the same reason: the row's regular traffic at the new tier is a much larger
sample than the trial was.

### 4.5 Hysteresis and cooldowns

| After… | The job waits | Before | Why |
|---|---|---|---|
| a promotion | 30 days, and the gate at the new top tier (20 regular samples there) | promoting that row again | One tier per change has to mean one tier per month, or a row would climb S → XL on the strength of trials alone, before its regular traffic had confirmed any step. |
| a promotion | 7 days and 15 regular samples gathered at the new tier since | demoting that row from the tier it just gained | A promotion must not be undone by the trial's own unlucky tail. With this, a row promoted at a true rate of 60 % is demoted again within its next 60 samples 3.5 % of the time; at 70 % and above, practically never (table E). |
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
  a person.
- **Ceiling.** A row that serves XL is never tried. **Floor.** S.
- **A row whose lowest tier fails is dropped from automatic routing: benched.** Decided yes. A row that fails at S,
  and has nowhere lower to go, would otherwise keep taking S tasks, each of which then needs a second run on another
  model. Benched means: the row stays in the table with its tiers, every candidate it would give is removed with the
  reason "Benched: below the other tier S models (6 of 21 first runs passed)", it can still be chosen by name, and
  only an admin puts it back. A benched row must be removed before the router's "untiered default model" rule is
  applied, or the model would return through it as an untiered candidate (the same trap an empty tier set would
  spring, which is why a demotion never empties a row).

## 5. Confounders

| Confounder | How it is handled |
|---|---|
| **Task difficulty** | Trials are drawn at random from the eligible tasks, and compared with the undrawn ones (§4.1): same tier, same kinds, same owners, same weeks. Regular comparisons are standardised over acceptance kind × tier source, and `features.tierSource` records whether the tier came from the coordinator's hint, the rule or a mode's minimum. A run whose asked tier is not the tier it ran at is never a sample (§3.3). |
| **Escalated second runs** | Only a task's first counted run is a sample. A second run exists only as the first one's failure. |
| **Runs that failed for reasons outside the model** | The five kinds of `runNotCounted` are neither a pass nor a fail, and do not make the next run a second run. |
| **Engine and provider** | The unit is the row: the model, pooled over its ids, providers and engines, because that is what the table can change. The evidence keeps the split by provider × engine × id. An automatic change is **skipped** when one engine with at least 12 samples of its own contradicts it: for a demotion, an engine on which the row is shown to be no worse; for a promotion, one on which it is shown to be worse (the same bounds, on that engine's samples). Admins are told once (§7.5), since the remedy is theirs: lock the row, or change which engines the provider runs on. Against an 80 % bar an engine shows "no worse" with 11 passes of 12 and "worse" with 6 or fewer; below a dozen samples a contradiction would rest on a perfect handful (8 of 8), which is why 12 is the least that counts (§11, table H). |
| **Several ids in one row** | Pooled: the row says they are one model. The split by id is in the evidence. |
| **Effort per tier** | A sample belongs to a tier, and a tier has one effort per row, so a row at L · high and the same row at XL · max are different cells. A trial runs at the effort the promotion would write (§4.6). On a key's list, which has no effort, both tiers are the same configuration and the trial tested exactly that. |
| **A model that rarely runs** | Below the minimums nothing happens: no bar, no gate, no demotion. Decay keeps a quiet row's old record from outvoting its recent runs, and an episode that gathers too little ends as not proven. A row nobody routes to stays as a person set it, which is the right default. |
| **A row that only inherits** | A later version without a row of its own counts for no row (§3.3). |
| **The owner's work changing** | The bar moves with it: both sides are measured in the same window. |
| **Several owners with different work** | Evidence is pooled across the server's owners, as the table is. Owner is not a stratum, to keep strata large; the evidence records how many owners a comparison rests on (§12, limit 1). |
| **A person's opinion of the result** | Send-backs and FAIL verdicts count as failures. Ratings only brake (§3.5). |

## 6. Tier trials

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
not (§6.6). A drawn run that the daily cap turns away runs on the normal pick and belongs to neither arm, so the
control arm is exactly the undrawn runs.

### 6.2 The draw

```
u = (first four bytes of sha256("tier-trial-v1:" + task id), as an unsigned integer) / 2³²
the run is a tier trial when u < 0.10
```

The share is the owner's 10 %. The draw is seeded by the task id for three reasons: dispatch stays a pure function
with no state and no clock; the same task gets the same answer however often it is dispatched, so a run repeated
after a not-counted failure stays in its arm and a trial cannot be dodged or forced by retrying; and anyone can
recompute it from the decision record. The version in the seed changes when the share does.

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
trial it is still preferred.

**Subscription before key** (orbit task 3586xWmddWq6lOcV7g57M). Inside a trial the rule holds unchanged: a
subscription that offers the row's model runs the trial, and a key is spent only when none does. That is the one case
in which a run goes to a metered key while a subscription could have run the task: it is deliberate, it is what
trying a key-only model means, and it is bounded by §6.5. Tier trials are task runs only. A SubAgent run has no
acceptance, so it is never a trial and never a sample, and that task's change to remote SubAgents affects this design
only through the ratings a row collects.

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
| Per episode | 50 trial runs, 60 days | §4.3 |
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
| `trial_arm` | `trial` | `control` (NULL for a drawn run the daily cap turned away) |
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

## 7. Applying a change

### 7.1 The job

One job on the leader apiserver (`ControlPlaneLeader.leads()`, as the other singleton sweeps run). It wakes hourly and
evaluates when the last evaluation is 24 hours old, so a restart or a change of leader neither skips a day nor runs
one twice. Daily is enough: every wait in §4.5 is counted in days, a daily look keeps the repeated-look error below
the worst case of §4.4, and between two looks at most 3 further trial runs can start (§6.5).

It is a server job and not an agent schedule (as the daily new-model schedule is) because the work is arithmetic over
the database with fixed rules: an agent would add cost and variation, and it would need a read across all owners that
no owner's agent has.

Each evaluation, inside one transaction holding the advisory lock Admin's writes hold (`pg_advisory_xact_lock(4002143,
0)`, so an admin's edit and the job never interleave):

1. reads the evidence with one aggregate query (counts only, across owners);
2. for each row that is not locked: closes or continues its episode, then tests bench, demote, promote and gate in
   that order, and applies **at most one change per row**;
3. opens an episode at each tier that has none and a row past the gate;
4. writes one event per decision (§7.2), and for an applied change the row itself;
5. refreshes the table copy; other apiserver processes see the change within 30 seconds.

It has three modes, set on Admin → Model tiers and kept in a one-row table (as the server's mail settings are, in
`EmailSettings`): **Off**, **Observe** (every promotion, demotion and bench is evaluated and written as an event
marked not applied; no tier changes, no notification) and **On**. Tier trials have their own switch, which decides
whether episodes open and trial runs start; the mode decides whether their result is applied. Observe is how the
rules are checked against real traffic before they act (§13), following the routing convention that a new policy runs
in shadow first.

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

`added_by` keeps saying who added the row. Who adjusted it is the event `adjustment_event_id` points at, and the wire
shape gives it as `adjustedBy: 'performance'` with that event.

`model_tier_event` is the history, one row per decision, never updated except to mark an undo:

| Column | Meaning |
|---|---|
| `row_id`, `row_name` | The row, and its name when written (the history outlives a deleted row). |
| `kind` | `PROMOTE`, `DEMOTE`, `BENCH`, `TRIAL_OPENED`, `TRIAL_FAILED`, `TRIAL_NOT_PROVEN`, `SKIPPED_ENGINES_DISAGREE`, and a person's `UNDO`, `LOCK`, `UNLOCK`, `PUT_BACK`. |
| `applied` | False for what Observe mode would have done. |
| `tier` | The tier added, removed or tried. |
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
  a key whose preset fixes it at M. To be confirmed (§12).

### 7.4 Undo, lock, put back

- **Undo**, one click, on a row whose tiers still equal the `tiers_after` of its newest applied change: restores
  `tiers_before` (or lifts the bench), marks the event undone, clears `base_tiers` if nothing automatic remains, and
  starts the 30-day wait of §4.5 with fresh evidence. Earlier changes are undone by editing the row's tiers, as today.
- **Lock** sets `auto_locked`: any open episode ends, and the job leaves the row alone until it is unlocked. Its runs
  still count in other rows' bars. **Unlock** resumes with the evidence gathered meanwhile.
- **Put back** is the undo of a bench.
- **Any edit of a row's tiers, efforts or ids by an admin** makes those values the base: `base_tiers` is cleared, an
  open episode ends, and the 30-day wait starts. The job never contests a person's edit.

### 7.5 Notifications

The table is server-wide, so the people told are the server's admins (on the owner's server, the owner). Each applied
change sends one notification through the existing owner notification (`notifyOwner`, the `notify` kind every client
already shows), linking to Admin → Model tiers. No new push kind is needed, which matters because the Android client
drops kinds it does not know. Trials opening and ending are history, not notifications. Texts:

| Event | Title | Body |
|---|---|---|
| Promote | DeepSeek V4.1 Flash now also serves tier L | In its tier trial, 27 of 32 tier L tasks passed first time (84 %), against 80 % for the other models on the same kind of task (96 of 120). Undo or lock it in Admin → Model tiers. |
| Demote | Kimi K3 no longer serves tier XL | 8 of 16 first runs at tier XL passed (50 %), against 82 % for the other tier XL models (90 of 110). It still serves S, M and L. Undo or lock it in Admin → Model tiers. |
| Bench | Claude Haiku 5.5 is no longer routed automatically | At tier S, its only tier, 6 of 21 first runs passed (29 %), against 83 % for the other tier S models (250 of 300). It can still be chosen by name. Put it back in Admin → Model tiers. |
| Skipped | DeepSeek V4.1 Flash was not moved: its results differ by engine | At tier M, 4 of 14 first runs passed on opencode and 31 of 36 on claude. Lock the row, or change which engines its provider runs on. |

The numbers in a notification are raw counts over the window, which a person can check against the task list; the
decision itself uses the weighted ones, and the history shows both. "Skipped" is sent once per row and state, not
daily.

### 7.6 Admin → Model tiers

A visible change, so a design board comes before the build (§14, task 7). The page gains:

- on a tier the job added, a mark that tells it from a hand-set one ("L · by performance, 27 of 32"), and a struck
  mark for a tier it removed;
- per row: **Undo** (when §7.4 allows it), **Lock** / **Unlock**, **History** (the events of §7.2 with their numbers);
- a row's state when it has one: "Tried at tier L: 12 runs, 30 to 50 needed", "Locked", "Not routed: below the other
  tier S models" with **Put back**;
- for the page: the mode (Off, Observe, On) and the tier trials switch.

All copy English. The API is the existing admin controller's (`AdminRoleGuard`), with routes for undo, lock, unlock,
put back, history and the mode.

The owner's own Model tiers view (in Settings, on the web, macOS, iOS and Android) already says where each tier comes
from. A tier that performance set is marked there too, as the ruling of 2026-11-19 asks ("M · learned from 12
runs"). The wire shape gains an optional field beside `source` instead of a new `source` value, so a client released
before the change keeps decoding the list.

### 7.7 Audit

`model_tier_event` is the audit trail: every automatic decision with the numbers it rests on and the rule version,
every admin action with its actor, nothing deleted. It holds counts, never a task or an owner. Each trial run is
traceable in both directions: from a task's route reasons to the episode (`trial_row_id`), and from an event to the
decisions it counted (that row id within the event's window).

## 8. Schema changes

All additive, each in a data-safe migration numbered above the highest on `origin/main` when it is written (2194 is
taken by `pick_level`). An older server neither reads nor writes any of it.

| Change | Shape |
|---|---|
| `task_route_decision.trial_arm`, `trial_row_id` | Nullable, no default. A CHECK on `trial_arm` added NOT VALID, then validated, as 2194 does. A partial index on `(trial_row_id, created_at) WHERE trial_row_id IS NOT NULL`. No foreign key: a decision outlives a deleted row. |
| `model_tier.auto_locked` | `BOOLEAN NOT NULL DEFAULT false` (a constant default rewrites nothing). |
| `model_tier.base_tiers`, `adjustment_event_id`, `benched_at`, `evidence_since`, `trial_tier`, `trial_started_at` | Nullable, no default. |
| `model_tier_event` | New table (§7.2), indexed on `(row_id, created_at)`. |
| `model_tier_adaptive_state` | New one-row table: mode, the tier trials switch, the last evaluation, the rule version. |

`features.tierSource` and `features.tierTrial` are keys of an existing JSON column. A new table and a server-wide
periodic writer each trip the repository's censuses (the migration ledger, the database write inventory, public-id
coverage, the tenant-isolation write trap); the tasks of §14 that add them carry that work.

## 9. Worked examples

The production picture is as read on 2026-12-03: the table from its migrations and design document, the Agents and
providers through `agent_list` and `provider_list`. **The counts below are invented to show the arithmetic.** No
production run was counted for this document; §10 gives the queries that would.

### 9.1 DeepSeek V4.1 Flash (row 10: S low, M medium; three ids)

- **Today.** The model runs through the `deepseek` API key, on the engines claude, opencode and dsh. The preset fixes
  `deepseek-flash` at M there, beside one other tier M model and `deepseek-v4-pro` at L. Eleven of the 21 Agents are
  on that key (their last provider, as `agent_list` shows it), and the own-engine rule keeps their tier M tasks on it:
  the row's M cell is where its samples will be.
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

The widest row, so it shows the ceiling and the downward path. It already serves XL: it is never tried. Suppose 8 of
its 16 first runs at XL passed, against 90 of 110 for the other tier XL models: −31.8 points, upper bound at 95 %
−11.6, below −10. XL is removed and the row becomes S, M, L. If L then fails too, the next demotion is at least 3
days later, on its own evidence at L. On a Moonshot key `kimi-k3` stands at the row's lowest tier, S, and neither
step touches it: the row's XL evidence came from the Kimi engine at max effort and says nothing about the key's
default effort at S. M and L share one effort in this row, so the rule that an escalated run avoids the row that just
failed (§6.4) matters here today, before any promotion.

### 9.3 The Gemini rows

- **Gemini 3.8 Flash and Gemini 4 Hydrogen** (S, M) can be tried at L once they pass the gate at M. Hydrogen is
  unmeasured (`measured_on` is NULL); this design treats measured and unmeasured rows alike, since what moves a row is
  its record here. Suppose Hydrogen's first runs at M were 12 of 18 against 250 of 300: −16.7 points, yet the upper
  bound at 95 % is −1.2, not below −10. Nothing happens: sixteen points on eighteen samples is not proof. It does not
  pass the gate either (18 samples are fewer than 20, and its lower bound at 90 % is −32.0), so it is not tried at L.
- **Gemini 4 Neon, Gemini 4 Carbon and the three Orchestrator rows** (L, XL) can only be demoted.
- **Rarity.** These models run on Antigravity, whose quotas are per model, so some of these rows may run too rarely to
  reach the minimums. Then nothing moves, and the Admin page says why ("11 of the 20 samples the gate needs").
  Antigravity ids carry a level suffix; `modelTierRowOf` drops it when given the engine, which is why the job passes
  the run's engine.

## 10. Production numbers this design needs

None was read for this document. Each query below is read-only and runs against the production database; `failed(s)`
stands for `releaseWasFailureSql('s')` and `not_counted(s)` for the SQL form of `runNotCounted`, both next to
`taskFirstPassByModel`.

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

**Q2. How long a trial would take.** The same `counted` set, restricted to `t.completion_criterion = 'EVIDENCE_JUDGMENT'
OR (t.completion_criterion = 'EXECUTABLE' AND t.acceptance_command IS NOT NULL)`, counted per `d.level` and day. A
tier with N such first runs a day gives `min(0.10 × N, 3)` trial runs a day; 30 samples take `30 /` that many days.

**Q3. The evidence itself, once 2194 is deployed:** Q1 with `d.pick_level = d.level` added and grouped by
`d.pick_level`. Comparing Q1 and Q3 over the same days shows how many runs the asked tier would have attributed to the
wrong tier.

**Q4. The spread of ratings per rater**, to set the brake of §3.5: from `subagent_run` where `rating_score IS NOT
NULL` and `rated_at` is in the window, the mean and standard deviation of `rating_score` per rater model (the rater's
engine, provider and model are stored beside the rating) and per rated model after subtracting the rater's mean.

**Q5. What a trial run costs on a key:** `avg(s.cost_usd)` and its 90th percentile over counted first runs of the
last 30 days where `s.provider = 'deepseek'`, per `d.level`.

## 11. The numbers behind the thresholds

Every probability in this document was computed by exact enumeration of the binomial outcomes under the rules of §4.3,
with the rule checked after each sample. The script (`tier-adaptive-numbers.py`, standard-library Python) is attached
to this design's task evidence (orbit task 35879NGZJUpUroM6JJ3UR); task 2 of §14 turns its functions into the evidence
module and its tables into that module's spec fixtures. The bar is measured on 120 samples unless said; a control arm
nine times the size of a trial arm (270) gives slightly better figures (an equal row promoted 71.5 % of the time in
place of 69.7 %).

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

**E. Flapping: promoted, then demoted within the next 60 regular samples** (a reversal needs 15 new samples).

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

## 12. To confirm, and known limits

**To confirm with the owner.** The document follows the recommendation in each case.

1. **A learned change outranks a preset's shipped tier on a key's list** (§7.3). Recommended yes: it follows the
   ruling of 2026-11-19, and DeepSeek V4.1 Flash, which runs on a key whose preset fixes its tier, cannot be moved
   otherwise. The alternative is to drop the preset tiers of models that have a row, which changes today's routing at
   once (`deepseek-flash` would fall to S on the key, its row's lowest tier).
2. **A tier trial may spend a metered key when no subscription offers the model** (§6.3, §6.5). Recommended yes, within
   the caps: it is what trying a key-only model means.
3. **A row that fails at S, its only tier, is benched automatically** (§4.6). Recommended yes, on 20 samples, with a
   notification and a one-click return.
4. **Admins are who is notified** (§7.5), since the table is the server's.

**Known limits.**

1. **Several owners.** Evidence is pooled across the server's owners. If two owners' work differs a lot and each
   favours different models, a row is compared with peers on other work; the evidence shows the owner count, and
   adding owner to the strata of §4.1 is a change to one function. Likewise a trial on a key spends the key of the
   account whose task it is; a server whose owners pay for their own keys would want an account-level opt-out, which
   this version does not have.
2. **Deploy work not declared as such.** A deploy task filed with an acceptance command instead of OWNER_CONFIRMED
   cannot be told from any other task and can be drawn.
3. **Low traffic.** A tier with fewer than about five eligible first runs a day cannot finish a trial at a 10 % share
   (§4.3). Nothing breaks: the row is simply never promoted.
4. **A model changed behind its id.** The row keeps its old evidence at falling weight; a real change of quality shows
   within one to two half-lives.
5. **One row on trial per tier** means a queue: with several rows past the gate for tier L, the last waits for the
   others' episodes.
6. **The first weeks.** Evidence starts with migration 2194; until the minimums are met the job does nothing.

## 13. Rollout

Each step is a switch, and each is reversible by setting it back. The table is never left in a state the previous
step cannot read.

1. **Record.** `pick_level` lands (35873). Task 1 adds the trial columns and `tierSource`. Nothing behaves
   differently.
2. **Observe.** The evidence module and the job run in Observe mode: the history fills with what the job would have
   done to rows on regular traffic (gate, demote, bench), nothing changes and nobody is notified. Two weeks at least,
   since no rule can fire before 15 samples exist. Q1 and Q3 are run and compared with the job's events (task 11).
3. **Tier trials on.** The 10 % draw starts; changes still only observed. The first episode needs at least 10 days.
4. **On.** The owner turns changes on after reading the observed history. From here promotions, demotions and benches
   apply and notify.

Backing out: mode Off stops everything and leaves the table as it stands; each row's automatic change can be undone on
the page; all migrations are additive.

## 14. Implementation plan

Sizes are the routing tiers. Prerequisite, already running: **orbit task 35873TxYHHFqUfzSgBTVZ** (`pick_level`, the
one-tier floor). Orbit task 3586xWmddWq6lOcV7g57M is independent of this plan.

| # | Task | Depends on | Size | Why this size |
|---|---|---|---|---|
| 1 | **Record what attribution needs.** `features.tierSource` on every routed decision; the columns `trial_arm` and `trial_row_id` with their migration; `readRunHistory` and `TaskRouteSummary` carry them. No behaviour change. | 35873 | M | One additive migration with its census specs and a recording change in one module, but in the dispatch path, where a mistake breaks every task start. |
| 2 | **The evidence module.** Pure functions for §3 and §4 (pass / fail / pending, decay, strata, Wilson and Newcombe, every rule) with unit specs pinned to the tables of §11; the aggregate query with a pg spec; the Quality view moved to the same not-counted set. | 1 | L | The statistical core: an error here moves tiers silently, and the query joins sessions, tasks, verdicts and decisions across owners. |
| 3 | **Adjustment state and the Admin API.** The `model_tier` columns, `model_tier_event`, the state table; undo, lock, unlock, put back, history and mode in the admin service and controller; routing honours `benched_at`; the key-list rule of §7.3 in `keyModelRow`. | 1 | L | A migration with three censuses, and two changes to what routing reads from the table (bench, key lists), each needing pg and routing specs. |
| 4 | **Tier trials in the router.** Eligibility, the draw, the candidate and its effort, the daily cap (read with the dispatch inputs, counted within a batch), the reason lines, the policy version; the rule that an escalated run avoids the row that just failed. | 1, 3 | L | It changes the core pick of `routeTaskRun`, against the own-engine and money rules, with a daily count read at dispatch and shared within a batch. |
| 5 | **The daily job.** Leader-only evaluation in Observe and On: episodes, the rules in order, cooldowns, one change per row, events, the table refresh; pg specs over seeded histories; the tenant-isolation exemption for a server-wide writer. | 2, 3, 4 | L | It joins the three pieces above under one lock with Admin's writes, and has to be idempotent across restarts and leader changes. |
| 6 | **Notifications.** The four texts of §7.5 to every admin through `notifyOwner`, once per applied change. | 5 | S | One call per event with fixed copy and its specs; no new push kind, so no client change. |
| 7 | **Design board for Admin → Model tiers.** The row states, marks, actions, history and switches of §7.6, and the mark in the owner's own view, drawn from the real console, for the owner to approve. | this document | M | A visible change to an admin page with several new states; a board, not code. |
| 8 | **Admin → Model tiers, web.** Build the approved board on the API of task 3. | 3, 7 | M | One page: new row states, three actions and a history drawer, with their tests. |
| 9 | **The owner's Model tiers view marks a tier that performance set**, on the web, macOS, iOS and Android, from an optional wire field beside `source` (§7.6). | 3, 7 | M | Small on each client, but four of them, each with its own tests and copy check, and a wire shape older clients must keep reading. |
| 10 | **Documents and help.** `model-tier-table-design.md`, `model-routing-design.md` and `subagent-design.md` point here where they describe tiers, fits and reasons; the help center's pages on models and tiers (`docs/help/models-keys-and-accounts/`), English source and translated copy. | 4, 5, 8 | S | Text only, across known files. |
| 11 | **Observe, then go live.** Run Q1 to Q5 on production, compare them with the observed events, report to the owner, and turn on tier trials and then changes on the owner's word. | 5, 6, 8 | M | Production reads and a judgment call, with the owner's confirmation at each switch; no new code. |

Tasks 2 and 3 can run side by side after 1; 7 can start now; 9 can follow the go-live. Tasks 1 to 5 ship behind mode
Off.
