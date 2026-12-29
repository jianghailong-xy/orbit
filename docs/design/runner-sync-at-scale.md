# Runner sync at scale

How a runner and the control plane stay in sync when the runner holds tens of thousands of open sessions, most of
them idle.

Status: proposal, 2026-11-29. Nothing here is built. Code references are to `main` at `56947d6ec6`; each names the
file and function that was read. What could not be confirmed in the code is listed in §11.

## 1. The question, and the answer in short

The owner asked: today the heartbeat sends every supervised session and a restart reclaims every open session,
though most sessions are silent. Should the heartbeat and the startup reclaim cover only what is active, and should
the runner keep a change queue so only changes are synced?

Yes to both, with two corrections.

1. **"Active" is the wrong line. The line is "needs a supervisor".** A session with no turn can still have work tied
   to the runner process (background jobs, SubAgents, approvals, a pending merge). §3 lists every such reason found in
   the code. A session with none of them is *dormant*: the runner does not need to know it exists until work arrives.
2. **A change queue alone is not enough.** One lost delta leaves the two sides different for good. The heartbeat
   carries the changes *and* a digest of the whole set, and a mismatch is repaired by a paged full resync.

The design has four parts, in the order they pay off:

- **A. Claims do not wait on heartbeats** (§5.1). A refused or lost beat must not stop work.
- **B. Supervise by need** (§5.2 to §5.4). The startup reclaim reads only the sessions that need a supervisor. A
  dormant session is picked up by the claim that brings it work, or by an *attach* request for the few things that
  are not claims. A supervisor that has gone cold retires.
- **C. The supervised set is server-held state, synced by delta and digest** (§5.5). The beat no longer grows with
  the set, and the 10,000 limit bounds one delta, not the set.
- **D. Garbage collection asks the server, never the pool** (§5.6), so an unknown dormant session loses nothing.

At 65,535 open sessions with 1% needing a supervisor, a restart reads about 655 rows instead of 65,535 twice, and a
steady beat carries about 100 bytes of session state instead of 1.6 MB (§8).

## 2. Current behaviour

### 2.1 Startup reclaim

`runLoop` in `src/runner-go/runloop.go` calls `reclaimWaitedOnSessions` before the claim loop opens. It and
`reclaimMissingSessions` are both `reclaimSessions`, which:

- reads the **whole** snapshot with `Transport.reclaim` (`src/runner-go/transport.go`): pages of `reclaimPageSize`
  (200) from `GET /runner/sessions/reclaim?limit=&after=`, joined into one list, halving the page when the link says
  the answer is too large;
- sorts rows by session id and skips the ones the pool already holds active (`sessionPool.reclaimStates`);
- with `leaveIdle`, takes over only RUNNING and PENDING rows (`reclaimWaitedOn`) and hands the rest back untaken;
- takes rows over in chunks of `Transport.takeoverBatchSize` (`takeoverBatchMax` is 500) with an expected-owner
  compare-and-set per row; a 409 or 403 refreshes the snapshot, and a row that conflicts `takeoverConflictLimit` (5)
  times is set aside.

`runLoop` then builds a `reclaimStarter` (`src/runner-go/reclaim_starter.go`), which takes the idle rows over in the
background (`takeOverIdle`, batched by `batchIdleTakeover`) and starts every session's supervisor on
`reclaimStartWorkers` (4) goroutines. Every open session gets a cold supervisor: `startSession` runs
`ensureSourcePinned`, `sessionPool.setupSupervisorCheckout`, `settleSessionCheckout` and `sessionPool.register`, then
a goroutine that waits in `waitActiveSendingHeld` (`src/runner-go/link_events_idle.go`).

The measured 11 min 1 s is those three stages: the snapshot read (3 min 57 s), the takeovers (38 s) and 65,535 cold
starts (about 6.5 min).

On the server, `RunnerApiController.reclaim` (`src/apiserver/src/runner-api/runner-api.controller.ts`) reads every
held CONVERSATION session assigned to the runner, and then does per-row work inside its loop: `sessionEngine`,
`dispatchKeyRow` with `withKeyGatewayToken`, a raw `max("seq")` read of `run_event`, `recordActualPermissionMode`
when `claimRecordsMode` says so, and `this.orchestration.issue` for a row that may orchestrate. The route's own
comment says a reclaim "never mutates lifecycle/lease ownership", yet the mode record is written per row per pass.
`reclaimExecConfig` (`src/apiserver/src/runner-api/reclaim-runtime.ts`) strips tools, prompts and env from a cold row
for a runner that declares `reclaim-cold-config-on-claim/v1`.

### 2.2 The later reclaims

`runLoop` runs `reclaimMissingSessions`, a full snapshot read each time, on the claim-loop goroutine in four more
places:

- the **late-claim check** (`lateClaimCheckAt`, `lateClaimWindow` one minute): a claim that commits after its request
  was given up on is RUNNING with no supervisor;
- the **deferred retry** (`reclaimRetryAt`, `reclaimRetryInterval` 45 s) for sessions set aside over a conflict;
- after a claim that failed at the transport ("ambiguous claim reconciliation");
- after a claim's own lease takeover failed.

All four wait for `startupStarts.finished()` and for `!claims.kept()`. Because they run inside the loop that claims,
a full read blocks claims for as long as it takes. That is the measured 178 s.

### 2.3 What these give

- **No session is started twice.** `reclaimStarter.settle` makes a claim meet the supervisor the reclaim made (it
  runs a queued start or an untaken takeover on the claim's own goroutine, or waits for the worker). The four later
  reclaims do not run while startup starts are unfinished or a claim's answer is still owed. `sessionPool.register`
  refuses a second supervisor for one id.
- **Two processes cannot both own a session.** `RunnerApiController.takeoverLeases` and its batch form lock the row,
  refuse when `inbox_lease_owner` is not the expected owner, and retire the old lease generation. Every process takes
  rows over in ascending id order.
- **Conflicts are set aside and retried**, not looped on (`takeoverConflictLimit`, then the deferred retry).
- **A takeover cleans up after the dead process.** `takeoverLeases` clears `running_bg_shells`, `running_bg_jobs`,
  `running_subagents` and `engine_turn_active`, expires IN_FLIGHT turn leases, reaps approval cards
  (`reapApprovalsOfReplacedSupervisor`), and ends orphaned SubAgent and workflow runs with a wake
  (`interruptOrphanedSubagentRuns`, `interruptOrphanedWorkflowRuns`).
- **Cold checkouts are protected.** `worktreeSweeper.armed` holds every sweep until a reclaim has answered with
  nothing set aside and every start has ended. `RunnerApiController.worktreesRemovable` separately keeps the checkout
  of every session that is not completed, archived or deleted and is assigned to the runner.

### 2.4 The heartbeat's supervised set

`sendHeartbeatCycle` (`src/runner-go/heartbeat_telemetry.go`) puts every session that has a supervisor in
`SupervisedSessionIDs`. Over the link, `linkHeartbeatOf` (`src/runner-go/link_heartbeat.go`) sends it as the typed
field `Heartbeat.session_ids` on every beat. It is not a Fact, so it is never sent by digest. The gateway's
`heartbeatRequestBody` (`src/link-gateway/heartbeat.go`) turns it back into `supervisedSessionIds`.

The server uses the set for four things:

1. **The lease fence.** `readLinkBeat` (`src/apiserver/src/runner-api/link-heartbeat.ts`) counts the supervised
   sessions that are still assigned, held, a conversation and leased to this process (`leasesHeld`), with
   `s."id" = ANY(...)`. `linkBeatVerdict` reconciles in full (`LEASE`) when the count is short.
   `RunnerApiController.reconcileHeartbeat` then answers `leaseLostSessionIds`. Its comment gives the reason: a cold
   supervisor never polls its inbox, so no endpoint can tell an overlapping old process to let go of it. The runner
   detaches each one with `sessionPool.detachExpectedForTakeover`.
2. **Watcher counts.** `linkHintsOf` passes the set to `RealtimeService.linkWatchersOf`.
3. **The delivery digest.** `HEARTBEAT_FACTS` classes `supervisedSessionIds` as `DELIVERY`, so `linkBeatDigests`
   folds it into the delivery digest. Any change in the set makes the next beat reconcile in full (`INPUTS`).
4. **The landing refusal.** Every named id is checked against LANDING rows (`landingNamed` in `readLinkBeat`).

The gateway also keeps the set per connection (`linkState.noteHeartbeat`) to choose which connection is asked for a
turn prefix (`linkState.supervises` in `src/link-gateway/live.go`). The runner sends every supervised id again in each
`Hello` (`linkMode.resumeStates` in `src/runner-go/link_mode.go`).

Both heartbeat paths (`linkHeartbeat` and `reconcileHeartbeat`) refuse more than 10,000 ids with 400 before anything
is read or written.

Cancellations are not derived from the set: `RealtimeService.drainCancellations` lists every session of the runner
with a recent `cancelRequestedAt`. The runner acts only on the ones it supervises (`supervisors[id]` in the heartbeat
goroutine of `runLoop`). The reaper (`ReaperService.sweep`) decides "runner offline" from presence, not from the set.

### 2.5 Claims and hints

Over the link, `Transport.claimSession` asks only when the claim gate is due (`linkGates.takeClaim`, waiting
`linkHintWait`, 25 s). The gate is made due by a `ClaimHint` frame (`linkGates.hint`), by the `HintState` of a
`HeartbeatAck` or `Welcome` (`linkGates.state`), by a new connection (`markAll`), or by a claim whose answer is still
owed (`markClaim` in `claimSession`). The apiserver publishes a `ClaimHint` on NATS each time a session is queued
(`QueueService.notifySessionQueued`, `src/apiserver/src/realtime/runner-hints.ts`).

So claims do not ride on the heartbeat alone. But the gate is one boolean, `linkGates.take` clears it, and a claim
that hands back a session does not mark it again. After a burst of N queued sessions the runner claims one and then
waits for the next hint. With beats accepted, that is the next `HintState`, at most one beat away. With every beat
refused there is no `HintState`, and the gateway sends no reconcile (`forwardHeartbeat` counts it `refused`), so the
rest wait for an unrelated hint. This reading matches the measurement (1 of 50 turns claimed in 5 minutes); it was not
reproduced for this document (§11).

## 3. Why a supervisor must exist without a turn

"Idle" is not "inert". These are the reasons found, and what the server already knows about each.

| Reason a process on the runner is needed | Where in the code | What the server knows |
| --- | --- | --- |
| A turn is queued or in flight | `reclaimWaitedOn`, `reclaimInitiallyActive` | The turn state (`sessionTurnStateSql`): QUEUED or IN_FLIGHT |
| Runner-hosted background jobs (`bg_run`) outlive the engine | `runInteractiveSession` starts the job service for the life of the supervisor | `session.running_bg_jobs`, `running_bg_shells`; `runner_presence.background_job_session_ids` |
| Jobs handed across a self-update have no host until a supervisor takes them | `sessionPool.takeHostlessJobs`, `hasAdoptedJobs`, `adoptRecordedJobs`; `runLoop` starts such a supervisor at once | Nothing until the job's `running` report. The runner knows (`sessionPool.hostless`) |
| SubAgents and workflows the session hosts | the session's job service (`src/runner-go/subagent.go`) | `session.running_subagents`; RUNNING SubAgent and workflow runs (what `interruptOrphaned*Runs` read) |
| An approval card whose reader is in the process | `linkGates.takeApproval`; `runnerLinkHintsSql` | Pending and decided `approval` rows; `reapApprovalsOfReplacedSupervisor` |
| The Claude transcript watcher clears background shells between turns | `watchClaudeTranscript` in `runInteractiveSession` | `session.running_bg_shells` is what it clears |
| Events an earlier process could not send sit in the session's spool | `linkEvents.sendHeld`, `waitActiveSendingHeld` | Nothing. The runner knows (`linkEvents.held`) |
| An end or cancel has to be honoured and finalized | `snapshot.cancel()` in the heartbeat goroutine; the cancelled cold supervisor falls through to `runInteractiveSession` | `session.cancel_requested_at` |
| A Merge or Commit on an open session | `RealtimeService.drainMergeRequests` hands an open session's merge only to the process that holds its inbox lease | `merge_status`, `commit_status` = `pending` |
| An import not finished | `ReclaimSession.importOnly` in `RunnerApiController.reclaim` | `session.import_source_cwd` |
| The previous process's stale claims must be cleared | the writes of `takeoverLeases` (§2.3) | The same columns as above being non-empty |

What does **not** need a supervisor:

- **Scheduled wakeups.** The control plane holds them (`SessionScheduledWakeup` in `schema.prisma`: "a wakeup a
  session asked the control plane to hold") and files each as a turn.
- **Auto-retry.** `session.retry_at` is claimed by a server sweep that writes a turn.
- **A new message to an idle session.** `statusAfterTurnEnqueued` (`src/apiserver/src/common/session-scheduling.ts`)
  moves AWAITING_INPUT and INTERRUPTED to PENDING: "queueing work onto an idle interactive session requires a fresh
  runner slot". So an idle session always receives work as a **claim**.
- **A merge or commit of an ended session.** `drainMergeRequests` hands a released session's merge to whichever
  process beats, and `heartbeatMerge` and `heartbeatCommit` need no supervisor.
- **Keeping the checkout.** `worktreesRemovable` keeps it (§2.3).

Starting point 1 of the review holds. In `runLoop`, a claim for a session the pool does not hold goes through
`reclaimStarter.settle` (a no-op for an unknown id), `prepareLocalSupervisorTakeover`, `takeoverClaimedSession`
against the owner the claim names, and `startSession(job, reclaimInitiallyActive(status))`, which builds the checkout
and the supervisor. The claim carries the whole config; that is what `reclaim-cold-config-on-claim/v1` already
relies on.

## 4. Terms

- **Needed**: an open session of the runner with at least one reason from §3. Written `P(session)` below: one SQL
  predicate over the columns in the table's last column.
- **Dormant**: open, assigned to the runner, and not needed.
- **Supervised**: the runner process holds a supervisor for it.
- **Attach**: the runner creates a supervisor for a session the server names, by the existing reclaim path.

## 5. Proposed design

### 5.1 Part A: claims do not wait on heartbeats

Three rules, all in the runner.

1. **Ask until empty.** A claim that handed back a session marks the claim gate again, so the next lap asks at once.
   Only an empty answer leaves the gate clear. A burst then drains without any hint.
2. **Ask unhinted when the backstop is gone.** If no `HeartbeatAck` carrying a `HintState` has arrived for two beat
   intervals, `takeClaim` timing out counts as due. This costs one claim call per `linkHintWait` and only while beats
   fail. The wake (`Transport.waitForWake`) needs no change: its work rides the beat that is failing.
3. **A refused beat is said.** The runner logs it with `newPersistentFailure` (`src/runner-go/persistent_failure.go`),
   and the gateway puts the refusal's status and code in the ack so the line can name it. Today the runner sees only
   `errLinkBeatUnreconciled`.

On the server, a body that is too large in one part must not refuse the whole beat. Under part C an oversized delta is
answered with `resync`, not 400.

### 5.2 Part B: the startup reclaim reads only needed sessions

`GET /runner/sessions/reclaim` gains two filters, both paged as today:

- `scope=needed`: rows where `P(session)` holds.
- `ids=<id,...>` (at most 200): exactly these rows, if they are open and assigned to the runner.

The answer echoes `scope: "needed"` so the runner can tell a server that filtered from one that ignored the parameter.

At startup the runner:

1. reads `scope=needed`, and takes over and starts those rows exactly as today (priority phase for RUNNING and
   PENDING, the rest in the background through `reclaimStarter`);
2. reads `ids=` for the sessions only it knows need a host: those with adopted jobs (`sessionPool.hostless`) and
   those whose spool holds events (`linkEvents.held`);
3. reads nothing else. Dormant sessions get no row, no takeover and no supervisor. Their `inbox_lease_owner` stays
   whatever it was.

Leaving a dormant session's lease with a dead process is safe because every path that brings it work rotates the
lease first: the claim's takeover, or an attach (§5.3). The clean-up a takeover performs (§2.3) has nothing to do for
a dormant session: by definition its running sets are empty and it has no approval or run to reap. If `P` is ever
wrong about that, the next takeover still does the clean-up; it is only later.

`P` is one SQL fragment kept in one module beside `runnerLinkHintsSql`, with a census spec in the style of
`HEARTBEAT_DELIVERIES`: each column `takeoverLeases` clears or reads must appear in `P`, so a new kind of
process-bound state cannot be added without deciding whether it makes a session needed.

### 5.3 Part B: attach, for what is not a claim

Three things can make a dormant session needed without a claim: a Merge or Commit on it while it is open, an end or
cancel, and a set-aside or late-claimed row. All reach the runner the same way.

A full heartbeat reconcile answers one more list to a runner that declares `session-attach/v1`:

```
attachSessionIds: string[]   // at most 200; needed sessions this process does not supervise
```

It is the rows where `P(session)` holds and the session is not in the process's supervised set (§5.5; until part C
ships, not in the beat's `supervisedSessionIds`). RUNNING rows are always listed when not supervised.

The delivery is `MARKED`: the writers that create these needs already move the runner's change count
(`sessions.service.ts#mergeToMain`, `#queueCheckoutAction`, `#publishEndIntent` are listed under `mergeRequests`,
`commitRequests` and `cancelSessionIds` in `HEARTBEAT_DELIVERIES`), which also sends the `CommandsHint` that makes
the runner beat at once. A non-empty list leaves the reconcile pending, so the next beat is full too.

The runner handles a list on the claim-loop goroutine, where today's four reconciliations run and under the same two
gates (`startupStarts.finished()`, `!claims.kept()`): it reads `reclaim?ids=` for the ids it does not hold and runs
them through `reclaimSessions`' existing rules. Nothing about takeover, conflict handling or start order changes.
The starts themselves run in the background, as the startup reclaim's do (`startAttached`): made on the claim loop, a
list of 200 held every claim for 17 minutes on 2026-12-29. No reconciliation runs until they have ended.
The session then appears in the supervised set, the merge drains on the next beat as it does today, and a cancel
reaches the supervisor as it does today.

This replaces three of the four full-snapshot reclaims of §2.2:

- the **late-claim check** becomes "read RUNNING rows only", which the server can answer from the turn-state index;
- the **deferred retry** re-reads only the ids set aside;
- the **reconciliations after a failed claim or takeover** read RUNNING rows only.

The level-triggered attach list is the backstop for all of them: a RUNNING session with no supervisor is listed on
every full reconcile until it has one.

### 5.4 Part B: a cold supervisor retires

Without retirement a long-lived runner drifts back to supervising every session it ever ran, since a supervisor
whose engine was evicted stays registered cold (the comment on `startSession`).

A supervisor retires when it has been cold for `supervisorRetireAfter` (proposed: 30 minutes), `P` is false for it
as far as the runner can tell (no job, SubAgent, workflow, approval reader or held event), and no claim is in flight.
Retirement is the existing no-finalize detach (`sessionPool.detachExpectedForTakeover`), without the server asking.
The session leaves the supervised set. Its lease stays with this process, which changes nothing: its next message is
a claim, and a merge still drains to the lease owner.

### 5.5 Part C: the supervised set as server-held state

**What travels.** The beat stops listing the set. It carries one small member, `supervised`:

```
supervised: {
  version: number,        // the runner's counter for its set, increasing
  count:   number,        // how many sessions the set holds now
  digest:  string,        // of the whole set, see below
  changed: [{ id, in: boolean }]   // every id touched since the last acknowledged version, with where it stands NOW
}
```

`changed` is not a list of operations. It states the current membership of each touched id, so applying it twice, or
applying it on top of an earlier delivery of part of it, gives the same set. The runner keeps an id in its touched
list until an answer acknowledges a version at or after the one that carried it. A lost beat therefore costs nothing:
the next one says the same thing and more.

**The digest.** `count`, plus the XOR over the set of the first 16 bytes of SHA-256 of each lower-case session UUID.
Both sides maintain it incrementally (XOR an id in, XOR it out), so no beat pays for the whole set. PostgreSQL can
recompute it with `bit_xor` over two 64-bit halves of `sha256`, which `readLinkBeat` already calls.

**What the server keeps.** Two UNLOGGED tables, like `runner_presence`:

- `runner_supervised_set (runner_id, process_id, version, count, digest, synced_at)`, one row per runner process;
- `runner_supervised_session (runner_id, process_id, session_id)`.

They are keyed by process because an old and a new process of one runner overlap during a restart. Rows of a process
not heard from for 15 minutes are swept (the gateway's `factKeepAfterClose` is the same length).

**The beat.** The beat statement applies `changed`, sets the header, and compares its own digest and count with the
beat's. The answer carries:

```
supervised: { version: number }            // applied and equal
supervised: { resync: true }               // no record for this process, or not equal after applying
```

**Resync.** The runner sends the whole set by RPC, not in a beat: `POST /runner/supervised-sessions/sync` with
`{ syncId, page, ids (at most 5,000), last }`. Pages are staged under `syncId`; the last page swaps them in and
stores the header in one transaction. An unfinished sync is discarded by the sweep or by the next `syncId`. The
runner resyncs at the start of each process, when told to, and once a day as a bound on anything undetected.

**The lease fence** becomes a join: the rows of this process's set whose session is missing, not assigned to the
runner, not held, or not leased to the process. Its cost follows the set, which part B keeps near the number of
needed sessions. The answer's `leaseLostSessionIds` is unchanged.

**No full reconcile for a change in the set.** `supervised` is classed `PRESENCE` in `HEARTBEAT_FACTS` (written by
the beat's own statement, no digest in the delivery digest), not `DELIVERY`. Today every supervisor that starts or
ends forces a full reconcile.

**Is it one more Fact?** Partly, and that is how it should ship over the link. A Fact is a named heartbeat member
sent whole when it changed and by digest otherwise; `factCache.resolve` and `heartbeatRequestBody` copy any Fact
kind into the body the route reads. So `supervised` needs **no gateway change**: it is a Fact of about 100 bytes
that changes only when the set does. The set itself must not be a Fact: a Fact is always whole, the gateway rebuilds
the whole body for the apiserver on every beat, and one process's cache is capped at `maxFactBytes` (4 MiB).

**What `session_ids` becomes.** The gateway and the watcher counts need only the sessions that can stream: those
with a turn or a resident engine. A runner in delta mode fills `Heartbeat.session_ids` (and `Hello.sessions`) with
those alone, bounded by its concurrency. The new server reads `supervised` for the fence and `supervisedSessionIds`
for `linkWatchersOf` and the landing check.

**Ends of dormant sessions.** With the set held by the server, a full reconcile can tell that an end names a session
nobody supervises. Under part B that session is attached and finalized by its supervisor, as today. A later
simplification, not proposed here, would let the server settle such an end itself (§10, question 5).

### 5.6 Part D: garbage collection

With dormant sessions unknown to the pool, every sweep that treats "not in the pool" as "gone" must ask the server.

- `gcWorktrees` already asks `worktreesRemovable` about every non-live checkout, and `gcSubagentRuns` does the same.
  They are safe as they are. Starting point 3 of the review holds for them.
- **`gcUploads` does not ask.** It removes the uploads directory of any session not in `sessionPool.ids()`. It must
  ask `worktreesRemovable` first, in batches of 1,000 as `gcSubagentRuns` does.
- **`gcWorktrees` sends every name in one request**, and `worktreesRemovable` reads only the first 1,000 ids. Names
  past that are never judged removable, so nothing is lost, but nothing past the first 1,000 is ever reclaimed. It
  must batch.
- `sessionPool.endUnclaimedHostlessJobs` ends adopted jobs of sessions with no supervisor. §5.2 step 2 attaches those
  sessions first, and `worktreeSweeper.armed` already waits for those starts.
- `pruneOrchestrationCredentials` removes the credential file of a session the reclaim did not name. That is correct
  for a dormant session: `startSession` stages the credential again (`stageOrchestrationCredential`) at its claim.
- `worktreeSweeper.armed` keeps its meaning: armed once the needed-scope reclaim has answered with nothing set aside
  and its starts have ended.

So, to starting point 3: a dormant session does not need to be known to the runner at startup, once `gcUploads` asks.

## 6. Compatibility

Capabilities the runner declares in `X-Orbit-Runner-Capabilities` (read per request, as `RECLAIM_COLD_CONFIG_ON_CLAIM_V1`
is in `RunnerApiController.reclaim`):

- `session-attach/v1`: the runner reads `scope=needed` and `ids=`, handles `attachSessionIds`, and supervises by need.
- `supervised-delta/v1`: the runner can send `supervised` and resync.

Words the server says, in the pattern of `sessionReleaseV1` and `capacityClaims` (`quietHeartbeatAnswer`):

- the reclaim answer's `scope: "needed"`;
- the heartbeat answer's `supervisedDeltaV1: true`, behind a switch like `ORBIT_SESSION_RELEASE_V1`
  (`sessionReleaseOffered`), turned on once every apiserver replica runs the new code.

| Case | Behaviour |
| --- | --- |
| Old runner, new server | Sends no `scope`, gets the whole snapshot. Sends the full id list; the server fences it with `ANY` as today, up to the bound task 355rxgi6 sets. Gets no `attachSessionIds`. Nothing changes for it. |
| New runner, old server | The reclaim answer has no `scope` echo: the runner treats the answer as the whole snapshot and supervises everything, as today. It must, because an old server sends no attach list. No `supervisedDeltaV1` word: it sends the full list. Part A works against any server. |
| Rolling apiserver upgrade | Reclaim: one read is paged against whichever replica answers; if any page lacks the echo, the runner restarts the read as a whole snapshot. Heartbeat: the runner sends the delta alone only when the *previous* answer carried the word; an answer without it puts the full list back in the next beat and forces a resync when the word returns. The switch stays off until the rollout is complete, so this path is the exception, not the plan. |
| Several apiservers behind one gateway | All state is in PostgreSQL, so any replica answers any beat. A beat the gateway retries on another backend (it marks beats `idempotent`) applies the same membership twice. The header is written with a version compare in one statement, so a late duplicate cannot move the set back. |
| Old gateway, new runner and server | `supervised` travels as a Fact, which an old gateway forwards as any other. `session_ids` keeps its field and its meaning for the gateway. No gateway release is required. |
| HTTPS runner (no link) | The same body members on `POST /runner/heartbeat`; the same route code. |

## 7. Failure modes

| Failure | Detected by | Recovery |
| --- | --- | --- |
| A beat carrying a delta is lost | No acknowledgement of its version | The next beat states every touched id again. |
| The answer is lost after the server applied | The runner still holds the ids as touched | It states them again; membership is idempotent, the digest matches, the version is acknowledged. |
| Runner crashes mid-sync or mid-delta | The new process has a new process id and no header row | It is told `resync`. The dead process's rows are swept. Its staged pages are discarded. |
| Server restart, failover, or the UNLOGGED tables emptied | No header row for the process | `resync: true`; until it completes the fence has nothing to check, as a new presence row reconciles `NO_RECORD` today. |
| The two sets differ for any other reason | Digest or count differs after applying | `resync: true`. |
| Digest collision (sets differ, digests equal) | Not detected directly. Accidental odds are about 2^-128 per comparison. XOR is not collision-resistant against a chosen set, but only the authenticated runner chooses its own set | Both directions heal on evidence: a `leaseLostSessionIds` entry the runner has no supervisor for is stated `in: false`; an `attachSessionIds` entry it already supervises is stated `in: true`. The daily resync bounds the rest. |
| A session ends while its `in: true` is in flight | The fence finds it not held | It is answered in `leaseLostSessionIds`; the runner detaches as today and states `in: false`. |
| A supervisor finishes while the server still lists it | The fence finds it not held or released | The runner has nothing to detach; its `in: false` is already queued. |
| A session is deleted | The fence's join finds no session row | As above. |
| An attach list names a session another process just took | The takeover is refused 409 | `reclaimSessions`' conflict rule: retry up to `takeoverConflictLimit`, then set aside; the list names it again while it is needed. |
| An attach is lost (beat answer dropped) | The list is level-triggered | The next full reconcile lists it again; the reconcile stays pending while the list is non-empty. |
| `P` misses a reason | The census spec (§5.2) at build time; at run time, a stale running set that no takeover cleared | The session's next claim or attach takes it over and clears it. Add the column to `P`. |
| Beats refused for any reason | `newPersistentFailure` line; no `HintState` for two intervals | Part A: claims continue. |

## 8. Expected costs

Measured figures are from the 2026-11-29 run. Estimates scale the measured per-row costs and are marked "est.".
"1% needed" is 655 sessions of 65,535 and 17 of 1,692.

| | 65,535 open, today (measured) | 65,535 open, 1% needed (est.) | 1,692 open, today | 1,692 open, 1% needed (est.) |
| --- | --- | --- | --- | --- |
| Rows read at startup | 65,535, twice | 655 once, then RUNNING rows only | 1,692, twice (8.4 MB each, measured) | 17 |
| Snapshot read | 3 min 57 s (about 3.6 ms a row) | about 2.5 s (4 pages) | about 6 s (est. at 3.6 ms a row) | under 0.2 s |
| Lease takeovers | 38 s | under 1 s (2 batches) | about 1 s (est.) | one batch |
| Supervisor starts | about 6.5 min (about 6 ms each) | about 4 s | about 10 s (est.) | under 1 s |
| Claim loop blocked after startup | 178 s measured (late check) | one RUNNING-only read | about 6 s (est.) | negligible |
| Runner memory in supervisors | about 850 MB (13 KB each) | about 9 MB | about 22 MB (est.) | under 1 MB |
| Mode upserts per start | 131,072 | 1,310 before task 355rxgkv, 0 after | about 3,400 (est.) | 34, then 0 |
| `max(seq)` reads per start | 131,071 | 1,310, or 8 page reads after 355rxgkv | about 3,400 (est.) | 34 |
| Session ids in one beat | 65,535 (1.6 MB, 153 chunks, refused) | 0; `supervised` is about 100 B, sent whole only when the set changes | 1,692 (about 41 KB est. at 24 B an id) | 0 |
| Full resync | not applicable | 655 ids, one page, about 16 KB | not applicable | 17 ids |
| Lease fence per beat | `ANY` over 65,535 ids | join over 655 rows | `ANY` over 1,692 | join over 17 rows |
| Full reconciles caused by set changes | every change | none | every change | none |

New recurring cost: the attach list's query on each full reconcile (at least every `LINK_RECONCILE_EVERY_MS`, five
minutes). It filters the runner's open sessions by `P`. Without an index that is a scan of 65,535 rows every five
minutes per runner; a partial index on the columns of `P` makes it proportional to the needed set. Measure before
adding the index (§9, step 3).

Not covered by this design: `ReaperService.sweep` reads every held session of every runner on each sweep. It is
unrelated to runner sync and unchanged here.

## 9. Migration plan

Each step ships alone and leaves the system correct. The scale VM is `/mnt/tmp/orbit-scale-vm` on orbit-ws01 with
65,535 seeded sessions: `vm.sh` runs a command in it; inside, `/root/runner-start.sh`, `/root/runner-stop.sh`,
`/root/turns.sh send <TAG> <N>` and `report <TAG>`, `/root/pg.sh < /root/pgstat.sql`. One task uses it at a time.

1. **Claims without beats (part A, runner only).** Mark the gate after a successful claim; ask unhinted when no
   `HintState` came for two intervals; log a refused beat.
   *Verify:* a runner test with a control plane that refuses every beat claims a burst of 50. On the VM, with beats
   refused, `turns.sh send T 50` is fully claimed; the report shows claim latency.
2. **Reclaim filters (server).** `scope=needed`, `ids=`, the echo, `P` and its census spec. Build on the `status`
   filter of task 355rxgk3 (§10.1). No runner uses it yet.
   *Verify:* specs for each row of §3's table. On the VM, `reclaim?scope=needed` returns only the seeded needed rows
   and `pg_stat_statements` shows work for those rows only.
3. **Attach list (server).** `attachSessionIds` for a runner declaring `session-attach/v1`; its `HEARTBEAT_DELIVERIES`
   entry and writers.
   *Verify:* pg specs: a Merge, a Commit and an end on a dormant session each list it on the next beat and stop once
   supervised. On the VM, time the query on a full reconcile at 65,535 rows; decide on the partial index.
4. **GC asks the server (runner).** `gcUploads` asks `worktreesRemovable`; `gcWorktrees` batches by 1,000.
   *Verify:* a runner test: an uploads directory of an open session unknown to the pool survives a sweep. Safe to
   ship before step 5 and required by it.
5. **Supervise by need (runner).** Declare `session-attach/v1`; startup reads `scope=needed` and `ids=`; handle attach
   lists; late check and reconciliations read RUNNING only; fall back to the whole snapshot when the echo is absent.
   *Verify:* the existing no-double-start and ordering tests pass, plus new ones for attach racing a claim (both
   orders). On the VM: `startup reclaim finished` time, runner RSS, heartbeats accepted with no bound raised, 50 turns
   to dormant sessions all answered, a Merge and an end on a dormant session both complete, a dormant session's
   checkout and uploads still on disk after two sweeps. Repeat against a server built without step 2 to show the
   fallback.
6. **Supervised set by delta (server, then runner).** Tables, beat statement, sync route, `supervisedDeltaV1` behind
   its switch; then the runner's `supervised-delta/v1`. *Not built for now: §10.2 question 2.*
   *Verify:* server tests at 20,000 and 100,000 set members. Runner tests: lost beat, lost answer, `resync`,
   crash mid-sync. On the VM with every session forced supervised (step 5 disabled by flag): beat bytes on the link,
   beats accepted at 65,535, then truncate the two tables and watch one resync restore the fence; kill one of two
   apiserver replicas mid-beat.
7. **Retire cold supervisors (runner).**
   *Verify:* a runner test with a fake clock. On the VM, after 100 turns and `supervisorRetireAfter`, the supervised
   count returns to the needed count and a further turn to a retired session is claimed and answered.

Steps 1 to 5 remove the startup cost and bring the set under any bound. Step 6 removes the per-beat cost and the
full-reconcile churn; whether it is worth building once step 5 has shipped is question 2 of §10.

## 10. Work in flight

### 10.1 What each task should build

- **[355rxgi6eR7DGYrtF27yR](orbit-task:355rxgi6eR7DGYrtF27yR), heartbeat 10,000 limit** (running; its progress
  note says: bound raised to 100,000, claims go on while beats are refused). Keep both as the stop-gap. Its claim fix
  is step 1 here: check it marks the gate after a successful claim, not only when beats fail, since the burst stall
  of §2.5 exists with healthy beats too (it is just one beat long). It should **not** build a digest or delta form;
  that is step 6, with server state it does not have. After step 6 the bound applies to one delta and one sync page.
- **[355rxgk3ZS6cz979EACyc](orbit-task:355rxgk3ZS6cz979EACyc), claims before the full snapshot** (paused for this
  document; branch `orbit/task-runner-restart-let-claims-start-bef-0a2253`). Keep: the `status` filter, the priority
  phase asking RUNNING and PENDING only, and the RUNNING-only late check and reconciliations
  (`reclaimClaimedSessions`); these are §5.3's reads. Change: its background read of the rest
  (`reclaimStarter.expectRest`/`adoptRest`) becomes the **fallback** for a server without `scope=needed`, not the
  main path. It can land as it is; step 5 then stops calling it against a new server. `status` cannot express
  "occupied", so step 2 adds `scope=needed` beside it rather than widening it.
- **[355rxgkvzcL1Wl9QfnIix](orbit-task:355rxgkvzcL1Wl9QfnIix), reclaim per-row writes and reads** (running). Still
  needed: old runners read the whole snapshot, and the needed rows and `ids=` reads go through the same loop. Its
  mode-record fix matters most, because it makes "a reclaim writes nothing" true. Ask it to keep the batched reads
  page-shaped so `ids=` (at most 200) reuses them. Under this design a dormant row is never read by a reclaim, so it
  never gets a mode record from one.
- **[355rxgliG5wyHL8nr5Rwe](orbit-task:355rxgliG5wyHL8nr5Rwe), log persistent reclaim and takeover failures** (done,
  on main as `newPersistentFailure`). The attach read, the sync route and refused beats use the same helper. Its
  item 2, showing a stuck runner to the owner, is still open and is the natural place for §5.1 rule 3.

### 10.2 Open questions for the owner

1. **Is the list in §3 the whole definition of "needed"?** It is what the code shows today. Anything missing from
   `P` is cleared late, not lost, but the owner may know reasons that are not in a session column (§11, item 4).
2. **Build step 6 at all?** After step 5 a runner with 65,535 open sessions supervises hundreds, well under the
   bound. The delta protocol then buys smaller beats and no full reconcile per set change, for two tables, a route
   and a switch. Recommendation: build it, but after step 7 has shown what the steady set size really is.
   *Decided after step 7 (2026-11-30): not now.* On the scale VM (65,391 open sessions, steps 2 to 5 and 7,
   `supervisorRetireAfter` 3 minutes), 100 answered turns to different sessions left 32 supervised while their engines
   were warm (32 is `maxConcurrent`) and 0 once they went cold, with the server's needed count 0 both times. The steady
   set is the needed sessions plus at most `maxConcurrent` warm ones. It no longer grows with open sessions, and that
   growth was the reason for part C. What step 6 would still buy, measured for a runner with 65,535 open sessions and
   80 supervised (a local PostgreSQL 16 with jit off, as production runs it, and the route in process; task
   [355uUSVaiK8t1CdWfzxxe](orbit-task:355uUSVaiK8t1CdWfzxxe)):
   - **Beat size: next to nothing.** Step 5's beats carried 2,776 B of typed fields on the link, all accepted. The
     body is 3.4 KB of JSON with 80 ids and 2.6 MB with 65,535. `session_ids` would keep the streaming sessions, so a
     beat would lose only the needed sessions that do not stream: none on the VM.
   - **The beat and its fence: nothing.** A quiet beat takes 13 ms (255 ms with all 65,535 supervised). A runner of
     1,692 sessions in the same table takes as long, so with a set this small the cost follows the table, not the set.
   - **Full reconciles per set change: the one real saving, and a small one.** A supervisor that starts or retires
     makes the next beat reconcile in full (`INPUTS`): 103 ms against 13 ms, 25 ms of it the attach query (361 ms
     with PostgreSQL's default jit on). Beats come every 30 s, so a set that changes on every beat adds at most 108
     full reconciles an hour to the period's 12: about 10 s of apiserver time an hour.
   For that, step 6 would add two UNLOGGED tables and their sweep, a delta and a digest compare in the beat
   statement, a paged sync route, the digest kept on both sides, a capability, a server word behind a switch, the
   fallbacks of §6 and the failures of §7. *What would make it worth building:* a runner whose steady set reaches the
   thousands, from its needed sessions alone (jobs, SubAgents, approvals, merges) or from a `maxConcurrent` that high.
   The runner logs the count whenever it changes (`supervisors: N supervised: …`). Measure again then: with 65,535
   supervised, a quiet beat cost 255 ms, a full reconcile 545 ms, and the body was 2.6 MB. `INPUTS` reconciles alone
   are not a reason: a full reconcile costs the same whatever forced it. If they ever weigh, make the full reconcile
   cheaper, since the period's reconciles and every HTTPS beat pay that cost too.
3. **`supervisorRetireAfter`.** 30 minutes is a guess. Shorter saves memory; longer avoids rebuilding a supervisor
   for a session spoken to every half hour. A rebuild costs about 6 ms plus a checkout that is usually still on disk.
4. **Should a dormant session's lease stay with a dead process?** It is safe by §5.2, but anything that shows or
   reasons about `inbox_lease_owner` will see stale owners on most rows. The alternative, a set-based "take over all
   my dormant rows" route, needs a new fence, because the per-row expected-owner check is what stops a delayed request
   from an old process stealing a session back.
5. **Should the server settle the end of a session nobody supervises?** Today an end the runner does not act on is
   settled by the reaper after `CANCEL_GRACE_MS` (two minutes) as "end not honored". §5.3 attaches the session so the
   end is honoured promptly. With part C the server could settle it at once and skip the attach.
6. **Partial index for the attach query**, or accept a scan of the runner's open sessions every five minutes?
   *Decided in step 3 (2026-11-29, scale VM, 65,535 rows): no index.* The attach query is one sequential scan of
   41 to 56 ms (38 ms mean through Prisma on full reconciles; 34 ms plus 41 ms of planning with today's 65,403
   supervised ids excluded). A partial index on P's session columns is not used, because P ORs them with EXISTS over
   other tables; using indexes would need P rewritten as a UNION of per-reason branches. See `readAttachSessionIds`.
   *Checked at fleet scale (2026-11-30): no table scan, one correlated lookup fixed.* Throwaway PostgreSQL 16 on NVMe
   (`/var/tmp`), migrated to main, `jit=off`, seeded by `scripts/runner-link/loadgen-seed.sh seed` and `arm` with the
   defaults (10,000 owners, 15,000 runners, 40,000 open sessions, 5,000 of them running), plus one runner of 2,002 open
   sessions (about 700 needing a supervisor, 2 queued-only), one of 2,002 parked sessions, and a `runner_presence` row
   for each of the 15,000 runners (42,000 + 2,000 session rows when measured). Both queries were taken as the server
   issues them (`readAttachSessionIds`; the page query of `RunnerApiController.reclaim`, limit 200), EXPLAIN (ANALYZE,
   BUFFERS), second run, all buffers cached. Every plan starts from `session_open_list_runner_idx (owner_id,
   assigned_runner_id)`, never a scan of `session`: the table's size does not enter. The shape of the cost follows the
   runner's own rows:

   | runner (open sessions) | query | before: time, buffers | after: time, buffers |
   |---|---|---|---|
   | typical, 3, some needed | attach / scope=needed | 0.10 ms, 59 / 0.10 ms, 59 | 0.11 ms, 58 / 0.13 ms, 58 |
   | typical, 2, parked | attach / scope=needed | 2.7 ms, 232 / 2.4 ms, 225 | 0.11 ms, 15 / 0.11 ms, 16 |
   | 2,002, about 700 needed | attach / scope=needed | 5.9 ms, 344 / 5.3 ms, 345 | 2.2 ms, 4,164 / 1.9 ms, 3,589 |
   | 2,002, parked | attach / scope=needed | 7.1 ms, 344 / 7.0 ms, 345 | 2.3 ms, 6,135 / 2.2 ms, 6,136 |

   (Planning 0.2 to 0.3 ms throughout; the first run of a plan, 4 ms with 1,300 catalog buffers, is not counted.)
   The "before" column showed one defect. The last clause of P, the runner's presence list
   `(assigned_runner_id, id) IN (SELECT runner_id, unnest(background_job_session_ids) FROM runner_presence)`, is an
   uncorrelated list over every runner; the planner estimates 150,000 rows for it, more than a hash may hold in the
   4 MB `work_mem`, and plans a Materialize over a sequential scan of the whole `runner_presence` (215 buffers,
   about 1.5 to 2.5 ms at 15,000 rows) that every query pays whenever a session gets as far as that clause, which every
   parked session does. That cost followed the fleet, not the runner: 15,000 runners each doing it every 300 s is
   50 queries a second at 2 ms, a tenth of a core. It is now `EXISTS (SELECT 1 FROM runner_presence p WHERE
   p.runner_id = s.assigned_runner_id AND s.id = ANY(p.background_job_session_ids))`: one lookup on the primary key per
   session examined (`runner_presence_pkey`), the same rows by the same meaning. The cost is then the runner's own
   sessions (about 1 µs of time and 3 buffers each): 0.11 ms for a parked runner of two, 2.3 ms for one of 2,002,
   whatever the fleet. No migration: the primary key is the index. `session-tree-sql.ts` has the same uncorrelated
   list in its own query and was not part of this question. The seed script was also repaired for the dropped
   `session.status` column.
7. **Can a runner with 65,000 open sessions drain its claim queue?** On 2026-11-30, the scale VM had
   65,359 held sessions and 666 queued sessions on one runner. PostgreSQL 16.16, `jit=off` and
   `work_mem=4MB`. The original beta.114 link run reproduced `503 DATABASE_UNAVAILABLE` with Prisma
   `P2028` on `GET /runner/sessions/claim`. The table shows `EXPLAIN (ANALYZE, BUFFERS)` execution
   time and shared buffer hits at the UPDATE, with the writes rolled back. The typical runner had
   three held sessions in the same database, one of them queued.

   | runner (held / queued sessions) | before | after | candidate access after |
   |---|---:|---:|---|
   | typical (3 / 1) | 44.5 ms, 28,184 hits | 5.7 ms, 273 hits | `session_runner_held_idx` |
   | scale (65,359 / 666) | 16,230 ms, 18,646,956 hits | 8.7 ms, 3,373 hits | `session_runner_turn_state_idx` |

   The old sort's SubPlan 1 counted in-flight sessions in each candidate's tree. It sequentially
   scanned 65,541 rows per candidate, including for null tree IDs. It ran 666 times at 24.2 ms each.
   The same node cost 23.7 ms per loop in the original 15.88 s auto_explain sample. Wrapping
   `turn_state` in a `CASE` hid the indexed predicate and its statistics. PostgreSQL estimated 327
   rows for the runner's held-and-queued filter alone and one after the claim's other gates, against
   666 actual. The cost of 3.8 billion came largely from the batch and tree capacity subplans, which
   each planned a full session scan per examined row. Neither ran for this fixture. The plain
   `turn_state` predicate still estimated seven queued rows owing to stale statistics, so the fix
   must work with that underestimate.

   The claim uses `finished_at IS NULL` beside direct state comparisons, exposing the existing
   runner, batch and root indexes. It takes the distinct non-null tree IDs from the runner's queued
   rows and materializes one indexed active-turn count per tree across runners. The sort reads the
   joined count, with zero for standalones, then creation time. No tree-count probes ran on the scale
   fixture because its queued sessions were standalone. Background slots are checked by the IDs in
   the runner's presence, and candidate locking is still `FOR UPDATE OF s NOWAIT`. The queue
   PostgreSQL spec seeds 40,000 parked sessions and checks the access path, the absence of session
   sequential scans, and one tree probe for two queued siblings. The large all-open read in
   `pg_stat_statements` came from the reaper sweep.

   With the patched server and the beta.114 runner at 32 slots, the original backlog answered 533
   turns in 237.7 s. All 544 claim RPCs returned 200 with p50 163 ms and p90 421 ms. Two retried
   `P2028` responses came from the inbox route. This replay used a multi-turn fake engine because
   the original fixture answered only one message per process. The cloned sessions had a prompt
   and no opening turn, so lazy opening-turn seeding otherwise left each second message unanswered
   with its slot held.

   A fresh batch sent one message each to 320 sessions with an answered opening turn. At startup
   the VM held 65,327 sessions, 418 queued including the older backlog, with the runner still at
   32 slots. All 320 fresh turns answered within 66.6 s of restart. From message creation to
   delivery the p50 was 57.7 s and the p90 was 67.8 s, including queue wait before startup.
   The 334 claim RPCs all returned 200. Their p50 was 53 ms, p90 286 ms and maximum 3,963 ms.
   The apiserver logged zero `P2028` or `DATABASE_UNAVAILABLE` events during that replay.

   The full rerun, end to end on the release that carries the fix (main `850ea9922a`, one beta.114 runner at
   32 slots, 65,295 held sessions, 13 minutes): the startup reclaim read by need in 743 ms and finished 410
   sessions in 3.76 s. 200 turns queued before the runner started — 347 pending together with the 147 the
   broken run left behind — were all answered 26 s after the reclaim; their claim p50 was 14.2 s, the engine
   starts and startup inside it. The failed run's whole batch of 500 stands ANSWERED (claim p50 7,566 s, the
   wait it spent stuck), and the queue emptied. A further 500 turns to different sessions answered in 38 s;
   their claim p50 was 20.0 s and maximum 40.0 s, which is queue wait behind 32 slots, not claim cost — the
   statement itself ran 858 times at 2.4 ms mean and 9.7 ms maximum. No `P2028` or `DATABASE_UNAVAILABLE`
   appeared in the apiserver's log over the 13 minutes. The runner held 119 MB after the reclaim, 149 MB idle
   and 203 MB after the burst (19 threads, 980 open files, 32 warm engines), and the VM used 3.0 GB of its 6.
   Heartbeats were 577 bytes each while 347 sessions needed supervision and 3.4 KB once 905 were supervised
   (32 warm and the rest cold for less than `supervisorRetireAfter`), none refused. The heaviest statement over
   the run totalled 2.9 s; one at 97 ms over 65,295 rows per call, 26 calls, is the runner-sized read question
   6 describes, not a per-claim one. Queue and needed count were both 0 at the end.
8. **One-day resync interval** as the bound on undetected drift: acceptable, or should it be tied to something
   observable instead? *Falls with question 2 (2026-11-30): without step 6 there is no resync.*

## 11. Not verified in the code

1. **Why the stalled claims.** §2.5 explains "1 of 50 turns in 5 minutes" from the claim gate's code. It was not
   reproduced, and whether NATS hints were flowing on the scale VM was not checked. If they were not, the stall has a
   second cause and rule 2 of §5.1 carries more of the fix than rule 1.
2. **Why the runner read ONLINE while every beat was refused.** `linkHeartbeat` throws before `readLinkBeat`, so a
   refused beat writes no presence, and `runnerPresentAt` caps a Welcome at `RUNNER_HEARD_CAP_MS` (five minutes) past
   the last beat. By that reading the runner should have gone offline within minutes. The code path that kept it
   ONLINE was not found.
3. **The gateway log line** `facts=[agentDirProbes:<digest> …]` named in the brief was not found in
   `src/link-gateway/framelog.go`. The Fact mechanism itself was read (`facts.go`, `heartbeat.go`).
4. **Completeness of §3.** It comes from reading `runInteractiveSession`'s setup, `takeoverLeases`, the heartbeat
   goroutine and the columns of `Session`. `runInteractiveSession` was not read end to end, and remote SubAgent runs
   (`remoteSubagents.onHeartbeat`) were taken to be runner-level, not session-level, from that call alone.
5. **Shell and reload turns on an idle session** were assumed to arrive as a claim, from `statusAfterTurnEnqueued`.
   The writers of those turn kinds were not read.
6. **The finalization a cancelled cold supervisor performs** was taken from the comment in `runLoop` ("still needs
   the normal worktree/server finalization"), not from `runInteractiveSession`.
7. **The size of `Hello.sessions`** at 65,535 supervised sessions was not measured; `linkMode.resumeStates` shows it
   names every one.
8. **Task 355rxgi6's and 355rxgk3's code** was not read; §10.1 relies on their descriptions, progress notes and the
   comment on 355rxgk3.
9. **Byte figures per id** (24 B) are 1.6 MB divided by 65,535, not read from a frame. The per-row times in §8 are
   the measured totals divided by 65,535.
10. This worktree was 22 commits behind `main`; the files cited were read at the worktree's commit and their diff to
    `main` was read for `runloop.go`, `transport.go`, `session.go`, `types.go`, `reclaim-runtime.ts`,
    `runner-api.controller.ts` and `dto.ts`. `link-heartbeat.ts`, `reclaim_starter.go` and `src/link-gateway` do not
    differ.
