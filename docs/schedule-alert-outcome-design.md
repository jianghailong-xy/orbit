# A run can report bad news: the ALERT outcome

Status: proposal, rev 2 (2026-12-04). Owner's question: a scheduled run reported "Changed" with a green tick while
its summary said a pipeline step fails every day. "This should not count as a success."

Rev 2 takes the code review of rev 1 (Opus 5.5, SubAgent run 358lWzTi7VGU4FJcrjPG9): the landing path, old clients'
real behaviour, reusing the SCHEDULE_FAILED item, condition firings, and a narrower "clear again" push.

Extends docs/scheduled-tasks-design.md §7 (ending a run) and §9.2–9.3 (clients), and
docs/condition-triggers-design.md §5.2 (a firing is told once). Board: docs/mocks/schedule-alert-outcome/.

## 1. The problem

A run reports one of three outcomes today (`schedule_run_report`, scheduled-tasks-design §7.1):

| Outcome | Meaning given to the agent | Drawn as | Server effects |
| --- | --- | --- | --- |
| `NO_CHANGE` | nothing new; nobody is told | green tick, **Passed** | `consecutiveFailures = 0`; open SCHEDULE_FAILED item withdrawn "A later run succeeded." (`schedule-runs.service.ts:1015,1380`) |
| `CHANGED` | something new, under a key; told once per key | green tick, **New** / grey **Known** (`schedule.ts:1518-1523`) | same, plus the finding (`:1019-1056`) |
| `FAILED` | **the check could not be done**; told (`schedule_tools.go:251`) | red alert, **Failed**; red report card | `consecutiveFailures + 1`; SCHEDULE_FAILED item in Waiting on you |

The outcome answers "did the check work?", and only that. A check that worked and found the watched thing broken
has nowhere to say so, and both choices are wrong:

- **CHANGED** (what happened here): green tick and green report card, the failure counter resets, an open failure
  item is withdrawn as "A later run succeeded.", and a broken thing that stays broken under the same key is told once
  and then never again.
- **FAILED**: it says Orbit could not check, which is false; it counts toward "failed 3 runs in a row", and the push
  says "reported a failure". The tool defines FAILED as "the check could not be done", and `schedule_create`'s advice
  is to report FAILED when the run cannot find its target (`schedule_tools.go:79`), so an agent reasonably avoids it.

The owner's case: a nightly data-pipeline watch. The check read every table it was asked to; one daily job is
blocked by a row-count gate and fails every day. That is the most important thing the run found, and the page drew
it as the best result a run can have.

## 2. Proposal in one paragraph

Add a fourth outcome, **`ALERT`**: the check worked, and what it found needs the person. An ALERT run is drawn red
with an alert mark and the word **Alert**, never with a tick. It puts the schedule in **Waiting on you** (the
existing SCHEDULE_FAILED item, with alert copy) until a run reports NO_CHANGE or CHANGED. It does not count as a
failure of the schedule (the check worked), and it does not count as a success either: it never withdraws an alert,
and the schedule row carries an **Alert** tag until a run clears it.

## 3. The outcome

`schedule_run_report({ outcome: 'NO_CHANGE' | 'CHANGED' | 'ALERT' | 'FAILED', key?, summary, links?, note? })`

- **ALERT requires a key**, as CHANGED does (`dto.ts:43`, the check at `schedule-runs.service.ts:1858-1866`). The key
  names the problem (`job-1502041@gate`), not the day: the same problem seen again is the same key.
- The tool description gains one sentence (`schedule_tools.go:250`): "ALERT: the check worked, and what it found is
  wrong and needs the person (a job failing, a value over its limit, a release that broke something), under a key
  that names the problem. FAILED is only for a check that could not be done." The `key` parameter reads "Required
  with CHANGED and ALERT" (`:256`).
- `schedule_create`'s advice (`:79`) gains: "say when to report ALERT" beside "report CHANGED only when something
  changed".
- The next run's block says "Last run: ALERT on …" (`schedule-runs.service.ts:1713,1732`, `schedule-run-block.ts`).
- Agents choose; the server never reads a summary to decide. A run that reports CHANGED for bad news is the agent's
  mistake, and the prompt is where it is fixed.

## 4. Server effects

| | NO_CHANGE | CHANGED | **ALERT** | FAILED |
| --- | --- | --- | --- | --- |
| `consecutiveFailures` | 0 | 0 | **0** (the check worked) | +1 |
| `consecutiveAlerts` (new) | 0 | 0 | **+1** | unchanged |
| open SCHEDULE_FAILED item | withdrawn | withdrawn | **withdrawn, a new alert item filed** | withdrawn, a new failure item filed |
| finding (`ScheduleFinding`) | — | upsert by key | **upsert by key** | — |
| push | — (one exception, §4.3) | new key | **§4.3** | yes |
| run session | completed | left open | **left open** | left open |
| LAND access | lands | lands | **lands, then settles (§4.2)** | does not land |

### 4.1 Counters and the item

- `consecutiveAlerts` is a column on `Schedule`, beside `consecutiveFailures` (`schema.prisma:11119`); deriving it
  from runs would cost the list query. Its writes: +1 by ALERT; 0 by NO_CHANGE and CHANGED, including when a LAND
  run's landing settles; left alone by FAILED (LANDING_FAILED included), MISSED, HELD, SKIPPED and CANCELLED, since
  a run that did not check says nothing about whether the problem is gone. A late report (§7.1) adjusts both
  counters as it does `consecutiveFailures` today (`schedule-runs.service.ts:993`).
- **The item is the existing SCHEDULE_FAILED kind**, one per schedule, the newest run's, filed the way failures are
  today (withdraw the old, file a new one keyed per run, `schedule-runs.service.ts:1375-1405`). Its copy says alert:
  title "Nightly pipeline check: alert" or "…: alert, 4 runs in a row"; line, the run's summary (one line, 120
  characters); it opens the run's session. Reusing the kind means no `owner_request_kind_chk` migration and nothing
  new for shipped clients, which already draw SCHEDULE_FAILED (Android's `ScheduleModels.kt:711` treats only the four
  schedule kinds as schedule items; a new kind would fall into the generic list with a **Confirm** button,
  `OwnerRequests.kt:162-164,458`).
- So the item always says the newest fact: an ALERT after a FAILED replaces "could not check" with the alert; a
  FAILED after an ALERT replaces the alert with "could not check", and the row shows Failed (§5). The withdraw notes
  are "A later run found it too.", "A later run could not check.", "A later run found it fixed."

### 4.2 Landing

`waitsForLanding` is true for every outcome but FAILED (`schedule-runs.service.ts:996`), so an ALERT LAND run waits
to land. The pending-landing query (`:767`) and the `settleLanding` guard (`:843`) take only CHANGED and NO_CHANGE
today, and must take ALERT, or the run stays WAITING for ever with no item and no push. As for the other outcomes,
an ALERT LAND run's counters, item and push are decided when its landing settles; `settleLanding` today settles
"SUCCEEDED" and resets `consecutiveFailures` (`:855-857`), and for ALERT it does the ALERT column of the table
instead. A LANDING_FAILED turns the run FAILED, with FAILED's effects.

### 4.3 Who hears

- **ALERT:** a push when no alert item of the schedule was open (the first ALERT, or the first after a clear run),
  whatever its key; and when its key is new for the schedule. A broken thing that stays broken is in Waiting on you
  and on the row every day without a push every day (D4). `ScheduleFinding` keys are shared with CHANGED, so "new
  key" alone would stay silent on a key first reported as CHANGED; the open-item rule covers it.
- **A run that clears an open alert item** (NO_CHANGE or CHANGED, the item not dismissed) is told once, "Nightly
  pipeline check is clear again" (D3). It is folded into the run's own push when the run has one (a CHANGED under a
  new key: one push, both lines; a condition firing: the firing's one push), so a run never sends two. This is the one
  exception to "NO_CHANGE: nobody is told", and the tool description says so.
- **Condition runs:** a firing is still told once (condition-triggers §5.2). `firingAlert` maps every state but
  CHANGED to NO_CHANGE today (`schedule-runs.service.ts:1757`), so its push would read "the run found nothing to
  report" (`schedule-attention.ts:287-289`); `firingCopy` gains an ALERT body with the alert's summary, and the
  firing also files the alert item.
- Push payloads need no mapping: the outer kind stays `schedule` and `scheduleKind` is a free string that Android
  routes generically (`push.service.ts:1290-1291`, `PushMessage.kt:37,68`).

### 4.4 Other places that branch on the state

The "already reported" refusal (`schedule-runs.service.ts:982`), the outcome validation (`:1858-1866`),
`db-write-inventory.ts:1931,1936`, the attention table's comment (`schedule-attention.ts:4-22`), the run state enum
and its check, `schedule_get` (returns ALERT; agents always see the true state).

## 5. Clients

All four clients follow one shared function each, as the run states do today (`scheduleRunCircle`,
`scheduleRunLine`, `scheduleLastRunLine`, `scheduleReportedText`, `LAST_RUN_TONES`, the needs-you count, and the
contract's `runStates`), pinned by the contract so a Swift or Kotlin `?? .mute` fallback cannot hide a missing entry.

- **Run circle and tag:** `ALERT` → circle `failed`, mark `alert`, tag tone `fail`, text **Alert**. A known key is
  still **Alert**, never a grey Known: a problem that is still there is not old news.
- **Schedule row:** while `consecutiveAlerts > 0` the row carries a red **Alert** tag ("Alert · 4 in a row"), on the
  day of its next run, where a failing schedule's Failed tag sits. A run under way hides it as it hides Failed. When
  both counters are set (an alert, then runs that could not check) the row shows Failed, the newer fact; this holds
  because FAILED leaves `consecutiveAlerts` alone. The row-circle and needs-you functions take `consecutiveAlerts`
  beside `consecutiveFailures` (`schedule.ts:1537,1578,1604`; `ScheduleDisplay.kt:300,328,339,349`).
- **Last-run line:** "Last run yesterday 10:00 · Alert · Job 1502041 still blocked by the row-count gate", dot and
  word in red.
- **Run session's report card:** green for NO_CHANGE and CHANGED, red for FAILED, as today. ALERT joins the red
  branch (left rule and icon red) but keeps the reported title and the summary: "Reported: Alert ·
  job-1502041@gate · you were notified", then the summary and links. A FAILED card shows only its failure line.
- **Drawer count** (Scheduled's "needs you"): adds schedules with `consecutiveAlerts > 0` and no run under way,
  counting a schedule once when both counters are set.
- **Inspector:** *Last result* uses the same line; the history row is red with the Alert tag.

Copy (English, shared `schedule.ts` and the contract): `runStates.ALERT = 'Alert'`, `tags.alert = 'Alert'`,
`tags.alertInARow = 'Alert · {count} in a row'`, the item titles and withdraw notes of §4.1, the clear push of §4.3.

## 6. Shipped clients

State is a string on every client (`ScheduleModels.swift:171`, `ScheduleModels.kt:113`), so ALERT decodes. What an
older client then does with it:

- the run circle falls to its default case: a **grey tick** with the raw tag "ALERT" (`ScheduleDisplay.kt:295`,
  `ScheduleDisplay.swift:433`), and the last-run line is mute (`:614`): exactly the owner's complaint;
- `runEnded` leaves ALERT out (`ScheduleDisplay.swift:1212`, `ScheduleDisplay.kt:952`), so the run's session shows
  no report card at all (`ScheduleCards.kt:370`, `ConsoleModel.swift:6173,6206`).

So **the read mapping is part of P1, not optional**: the server sends ALERT only to a client that draws it, and an
older one receives an ALERT run as `FAILED` with `failureReason: 'REPORTED_FAILED'` and the alert's summary as its
clause, which it already draws red with the agent's words. Nothing is written as FAILED: the mapping is on read.

- `ClientVersionInterceptor` only records the version in the background (`client-version.interceptor.ts:48-80`); the
  schedule controllers read `@Headers('x-orbit-client')` themselves, as `sessions.controller.ts:558,579,673` do
  (helper: `sessions/turn-sender-client.ts`). A request with no header (the web, scripts) gets ALERT.
- Reads that map: the schedule list (its `lastRun`), a schedule's runs, a run session's run context, and the
  schedule detail. The owner-requests list needs none, since the item is SCHEDULE_FAILED (§4.1).
- No realtime frame carries a run state: `schedule_cards.changed` is a hint and clients refetch
  (`realtime.service.ts:240-241`).
- The floor is the first release of each client that draws ALERT; a server spec asserts that an old header gets
  FAILED and a new one ALERT, and each client keeps a decoding test of an ALERT fixture.

## 7. What this does not do

- No severity levels (warning / critical). One more outcome is the smallest thing that stops bad news from reading as
  success.
- No server judgement of summaries.
- No auto-pause on long alert streaks; the schedule keeps watching, which is the point of it.
- Existing CHANGED runs are not rewritten. The owner's pipeline schedule needs its prompt updated to report ALERT;
  the agent can do that through `schedule_update` once this ships.

## 8. Decisions for the owner

| # | Question | Recommended | Alternative |
| --- | --- | --- | --- |
| D1 | A fourth outcome, or a flag on CHANGED (`attention: true`)? | **A: outcome `ALERT`**. Every branch on the state gets it in one switch, and the agent picks one word | B: a flag. Old clients keep drawing a green CHANGED, and every reader must check two fields. (C, store FAILED + reason ALERT: old clients red for free, but every server branch on FAILED needs an exception) |
| D2 | Tone of Alert vs Failed | **A: both red; the word says which** ("Alert" vs "Failed") | B: Alert red, Failed amber — changes a shipped meaning |
| D3 | Tell the person when an alert clears? | **A: once, only when an alert item was open and not dismissed, folded into the run's own push** | B: no push; the item just closes |
| D4 | Push on every ALERT run of the same problem? | **A: no**; the open item and the row carry it | B: push every ALERT run (noisy for a job that stays broken) |

## 9. Phases (by cost)

| Phase | Scope |
| --- | --- |
| P1 server | migration (`ALERT` in the run state enum and its check, `consecutiveAlerts`); report, late report and landing paths (§4.1–4.2); item and push copy (§4.3); condition firing copy; the read mapping for old clients (§6); `schedule_get`; pg specs for every row of the §4 table |
| P2 runner + agent copy | `schedule_run_report` enum, outcome and key descriptions, `schedule_create` advice, the run block's last-run line |
| P3 web | shared functions and copy, report card, row tag, last-run line, drawer count, inspector |
| P4 Apple | OrbitKit display and copy with contract pins, report card, row tag, item copy, `X-Orbit-Client` floor |
| P5 Android | same as P4 |

Mocks first (docs/mocks/schedule-alert-outcome), iOS as the reference.
