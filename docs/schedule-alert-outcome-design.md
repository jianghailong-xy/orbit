# A run can report bad news: the ALERT outcome

Status: proposal, rev 1 (2026-12-04). Owner's question: a scheduled run reported "Changed" with a green tick while
its summary said a pipeline step fails every day. "This should not count as a success."

Extends docs/scheduled-tasks-design.md §7 (ending a run) and §9.2 (clients), and
docs/condition-triggers-design.md §5.2 (a firing is told once).

## 1. The problem

A run reports one of three outcomes today (`schedule_run_report`, scheduled-tasks-design §7.1):

| Outcome | Meaning given to the agent | Drawn as | Server effects |
| --- | --- | --- | --- |
| `NO_CHANGE` | nothing new; nobody is told | green tick, **Passed** | `consecutiveFailures = 0`; open SCHEDULE_FAILED item withdrawn "A later run succeeded." |
| `CHANGED` | something new, under a key; told once per key | green tick, **New** / grey **Known** | same as NO_CHANGE, plus the finding |
| `FAILED` | **the check could not be done**; told | red alert, **Failed** | `consecutiveFailures + 1`; SCHEDULE_FAILED item in Waiting on you |

The outcome answers "did the check work?", and only that. A check that worked and found the watched thing broken
has nowhere to say so. Its two choices are both wrong:

- **CHANGED** (what happened here): green tick, a "success" for the schedule, the failure counter resets, an open
  failure item is withdrawn as "A later run succeeded.", and a broken thing that stays broken under the same key is
  told once and then never again.
- **FAILED**: it says Orbit could not check, which is false. It counts toward "failed 3 runs in a row", the push says
  "reported a failure", and the agent's own prompt rules (`schedule_create`: "reports FAILED if it cannot [find the
  target]") forbid it.

The owner's case: a nightly data-pipeline watch. The check read every table it was asked to; one daily job is
blocked by a row-count gate and fails every day. That is the most important thing the run found, and the page drew
it as the best result a run can have.

## 2. Proposal in one paragraph

Add a fourth outcome, **`ALERT`**: the check worked, and what it found needs the person. An ALERT run is drawn red
with an alert mark and the word **Alert**, never with a tick. It files one **Waiting on you** item per schedule that
stays open while later runs keep alerting, and closes itself when a run reports NO_CHANGE or CHANGED. It does not
count as a failure of the schedule (the check worked), and it does not count as a success either: it never withdraws
an alert, and the schedule row carries an **Alert** tag until a run clears it.

## 3. The outcome

`schedule_run_report({ outcome: 'NO_CHANGE' | 'CHANGED' | 'ALERT' | 'FAILED', key?, summary, links?, note? })`

- **ALERT requires a key**, as CHANGED does. The key names the problem (`job-1502041@gate`), not the day: the same
  problem seen again is the same key.
- The tool description gains one sentence (runner-go `schedule_tools.go`, the shared copy that pins it):
  "ALERT: the check worked, and what it found is wrong and needs the person (a job failing, a value over its limit,
  a release that broke something), under a key that names the problem. FAILED is only for a check that could not be
  done."
- `schedule_create`'s prompt advice gains: "say when to report ALERT" next to "report CHANGED only when something
  changed".
- Agents choose; the server never reads a summary to decide. A run that reports CHANGED for bad news is the
  agent's mistake, and the prompt is where it is fixed.

## 4. Server effects

| | NO_CHANGE | CHANGED | **ALERT** | FAILED |
| --- | --- | --- | --- | --- |
| `consecutiveFailures` | 0 | 0 | **0** (the check worked) | +1 |
| `consecutiveAlerts` (new) | 0 | 0 | **+1** | unchanged |
| open SCHEDULE_FAILED item | withdrawn | withdrawn | **withdrawn** "A later run could check again." | stays (newest) |
| open SCHEDULE_ALERT item (new) | **resolved** "A later run found it fixed." | **resolved** | **kept**, updated to this run | stays |
| finding (`ScheduleFinding`) | — | upsert by key | **upsert by key** | — |
| push | — | new key | **new key, or first ALERT after a clear run** | yes |
| run session | completed | open | **open** | open |
| LAND access | lands | lands | **lands** | does not land |

- `consecutiveAlerts` is a new column on `Schedule`, like `consecutiveFailures`. A FAILED run leaves it as it is:
  a run that could not check says nothing about whether the problem is gone.
- **SCHEDULE_ALERT** is a new Waiting on you kind, one per schedule (the newest run's), opening the run's session.
  Its title: "Nightly pipeline check: alert" or, with `consecutiveAlerts > 1`, "Nightly pipeline check: alert,
  4 runs in a row". Its line is the run's summary (one line, 120 characters). A later ALERT updates it in place;
  it is never filed twice.
- **Who hears:** a push when the key is new for this schedule, or when it is the first ALERT since a run that was not
  ALERT or FAILED. A broken thing that stays broken is in Waiting on you and on the row every day without a push
  every day. The case of "tell me every day" is handled the same way it is today: a key per day.
- **When it clears:** a NO_CHANGE or CHANGED run resolves the item and pushes once, "Nightly pipeline check is clear
  again" (D3). The owner can also dismiss the item; that dismisses this alert only, and the next ALERT under a new
  key files it again.
- **Condition runs:** a firing is still told once (condition-triggers §5.2). An ALERT firing's one push is the
  firing's, with the alert's summary, and it files the SCHEDULE_ALERT item as well.
- **Late reports** (§7.1): an ALERT taken late replaces the failure as any outcome does, and files its item.

## 5. Clients

All four clients follow one shared function each, as the run states do today (`scheduleRunCircle`,
`scheduleRunLine`, `scheduleLastRunLine`, `scheduleReportedText`, the `LAST_RUN_TONES` table and the contract's
`runStates`).

- **Run circle and tag:** `ALERT` → circle `failed`, mark `alert`, tag tone `fail`, text **Alert**. A known key is
  still **Alert**, never a grey Known: a problem that is still there is not old news.
- **Schedule row:** while `consecutiveAlerts > 0` the row carries a red **Alert** tag ("Alert · 4 in a row"), on
  the day of its next run, exactly where a failing schedule's Failed tag sits. A run under way hides it as it hides
  Failed. When both counters are set (an alert, then a run that could not check), the row shows Failed: the newer
  fact.
- **Last-run line:** "Last run yesterday 10:00 · Alert · Job 1502041 still blocked by the row-count gate", dot and
  word in red.
- **Run session's report card:** the card's left rule and icon go red, and its title reads "Reported: Alert ·
  job-1502041@gate · you were notified". Today the card is always green once a report arrived.
- **Drawer count** (Scheduled's "needs you"): adds schedules with `consecutiveAlerts > 0` and no run under way.
- **Inspector:** *Last result* uses the same line; the history row is red with the Alert tag.

Copy (English, shared `schedule.ts` and the contract): `runStates.ALERT = 'Alert'`, `tags.alert = 'Alert'`,
`tags.alertInARow = 'Alert · {count} in a row'`, Waiting on you titles and the clear push above.

## 6. Shipped clients

`ALERT` reaches clients that predate it. What they do with an unknown state today:

- Swift and Kotlin read the state as a string. `runEnded` lists the ended states, so an older client thinks an
  ALERT run is still going; `runReportFailed` (true for anything but NO_CHANGE and CHANGED) draws the report card as
  a failure line with no clause.
- The web ships with the server, so it is never old.

So the server sends `ALERT` only to clients that know it. Clients already name themselves on every request
(`X-Orbit-Client: ios/<version>`, `macos/…`, `android/…`, read by `ClientVersionInterceptor`); the schedule reads
(list, runs, `schedule_get` is agent-side and always sees ALERT) take the first client version that draws ALERT as the
floor. An older client receives an ALERT run as `FAILED` with `failureReason: 'REPORTED_FAILED'` and the alert's
summary as its clause, which it already draws in red with the text the agent wrote. Nothing is written as FAILED: the
mapping is on read only, and SSE frames carrying a run go through the same mapping.

## 7. What this does not do

- No severity levels (warning / critical). One more outcome is the smallest thing that stops bad news from reading
  as success.
- No server judgement of summaries.
- No auto-pause on long alert streaks; the schedule keeps watching, which is the point of it.
- Existing CHANGED runs are not rewritten. The owner's current pipeline schedule needs its prompt updated to report
  ALERT; the agent can do that through `schedule_update` once this ships.

## 8. Decisions for the owner

| # | Question | Recommended | Alternative |
| --- | --- | --- | --- |
| D1 | A fourth outcome, or a flag on CHANGED (`attention: true`)? | **A: outcome `ALERT`**. Every place that branches on the state gets it in one switch, and the agent picks one word | B: a flag. Smaller schema change, but every client must remember to read two fields, and a CHANGED+flag still looks like CHANGED to anything that forgets |
| D2 | Tone of Alert vs Failed | **A: both red; Alert's word and its item say what happened** ("Alert" vs "Failed") | B: Alert red, Failed grey-amber (Orbit's own problem is quieter than the world's) — changes a shipped meaning |
| D3 | Push when an alert clears? | **A: yes, once** ("is clear again"): the person was told something is wrong, so they are told it is right | B: no push, the item just closes |
| D4 | Push on a repeated ALERT under the same key? | **A: no**; the open item and the row carry it | B: push every ALERT run (noisy for a daily job that stays broken) |

## 9. Phases (by cost)

| Phase | Scope |
| --- | --- |
| P1 server | migration (`ALERT` in the run state enum, `consecutiveAlerts`, SCHEDULE_ALERT item kind and owner-request kind check), report path and §4 table, push copy, read-side mapping for old clients, `schedule_get` returns it, pg specs |
| P2 runner + agent copy | `schedule_run_report` enum and description, `schedule_create` prompt advice, the run block's sentence about outcomes |
| P3 web | shared functions and copy, report card tone, row tag, drawer count, Waiting on you item |
| P4 Apple | OrbitKit display/copy + contract pins, report card, row tag, item; capability header |
| P5 Android | same as P4 |

Mocks first (docs/mocks/schedule-alert-outcome), iOS as the reference.
