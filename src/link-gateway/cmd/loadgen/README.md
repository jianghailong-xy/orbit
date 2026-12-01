# loadgen: the runner link's cell-scale load test

`loadgen` plays a cell's fleet of runners against a link gateway in `MODE_LINK` (task C2,
[docs/runner-link-design.md](../../../../docs/runner-link-design.md) §9: 15,000 runner connections, about 500
heartbeats and 2,000 durable events a second). Each simulated runner behaves as a runner in link mode does:

- it trades its runner token for a link token (`POST /api/runner/link-token`), dials the link, says `Hello` with a
  runner's capabilities, engines and write contract and, as a runner names them (`Hello.sessions`), every session it
  supervises with the last seq it assigned there and the turn it runs. It reads `Welcome`: a session stored further than
  an `EventAck` said (an answer lost with its connection) is not sent again, and a lease `Welcome` says this process no
  longer holds is an error;
- it beats every `Welcome` interval (30 s), naming its open sessions, with the parts of a runner's heartbeat
  (engines, model catalog, commands, skills, repos and the rest, about 7 KB of JSON): whole on a connection's first
  beat and when the gateway asks for them, by digest otherwise. Each runner's beats start at a random point of the
  interval, as a fleet's do, and, as a runner's, the next beat waits for the last one's `HeartbeatAck`. With
  `-volatile` (task O1) the parts that move in production move at the runner's own rates (`volatile.go`): the plan
  usage every 5 minutes on a machine running a session and every 10 otherwise, the directory probes after each answer
  that names the workspaces' directories (a full reconcile's), a running session's worktree snapshot on
  `-volatile-edits` of its beats, and the engines' update check every 30 minutes. A part that moved goes whole on the
  next beat. Without it, every beat after a connection's first carries the same digests;
- it replaces its connection make before break 5 minutes before the token expires. With `-spread-renewals` (the
  default) a runner's first renewal comes at a random point of its token's life, so renewals arrive at the steady rate
  of a fleet that has run for a while (about 4.5 a second for 15,000 runners), not all at once an hour in. Before
  opening the next connection it waits, for up to 5 s, until nothing of the current one is out;
- each of its active sessions streams durable events (§5.8): a step of `thinking`, `assistant`, `tool_use` and
  `tool_result`, with payloads shaped as the ingest reads them (a tool call and its result share an id). Events arrive
  at random (exponential gaps) at `-event-rate` shared evenly by the active sessions. A batch is sent 1–3 s after its
  first event, or at once on a `tool_result` (a boundary event), and kept until an `EventAck` covers it. As a
  runner's, a session has one batch out at a time: an `EventAck` names no batch, and the gateway answers a batch it
  refuses on sight ahead of one it is still storing. A failed batch is sent again from `durable_seq + 1`; a lost
  connection's batch is sent again on the next one; nothing of a session is sent on a new connection while its batch is
  out on the old one, so a session's events are stored in seq order. What a connection's batches have out stays within
  its credit, as a runner's does: `Welcome`'s, then each `Credit` frame's, which the gateway lowers while its ingest
  queue is deep. A session the credit holds back waits for an acknowledgement or a `Credit` frame, and its next batch
  carries what fits;
- with `-live-rate` (task O3), each running session that somebody watches streams reply deltas (`text_delta`, about
  100 bytes each, design §9), at its share of the rate across the sessions watched at the time. Who watches is read
  as a runner reads it: a `Hint{watchers}`, the `HintState` of `Welcome` and of every `HeartbeatAck`, and a
  `TurnPrefixRequest` (answered with the session's live seq). Deltas are gathered for 50 ms and sent as one
  `LiveBatch`, with no acknowledgement, as runner-go's `link_events_live.go` does, and only while a connection is up.
  Each delta's text starts with when it was produced (`@@<unix ms>@@`), so the watchers of
  `scripts/runner-link/loadgen-watch.mjs` can count them and time them through the session stream, which merges the
  deltas of each 50 ms. The deltas draw on a random source of their own. At the default of 0 no `LiveBatch` is sent,
  and `summary.json` and `series.jsonl` carry no live field (`live.go`).

It counts as an error every connection that ends unasked, every refusal, every `EventAck` that fails or refuses an
event, every acknowledgement more than 30 s late, every heartbeat answered without a reconcile, and every heartbeat
answer that cancels a session or takes its lease. It measures each batch's acknowledgement latency from its first send
to the `EventAck` covering it, per batch and per event, in histograms of 1% resolution.

```bash
loadgen -fleet fleet.jsonl -api http://127.0.0.1:61086 -link-url wss://link-gateway:8443 -connect 172.19.0.6:8443 \
  -ca ca.pem -duration 1h -event-rate 2000 -out results/
```

| Flag | Default | Meaning |
| --- | --- | --- |
| `-fleet` | required | The fleet file: one runner per line, `{runner, token, process, sessions, active: [{id, seq}]}`. `scripts/runner-link/loadgen-seed.sh` writes it. |
| `-api` | required | The server's origin, for link tokens. |
| `-link-url`, `-connect` | — | Dial this link address instead of the one tokens name; open its TCP connections to this `host:port` (TLS still checks the address's name). Staging uses the gateway container's own address, so no proxy stands between. |
| `-ca` | — | Also trust this CA for the link's TLS. |
| `-runners` | all | Play only the fleet's first N runners. |
| `-ramp-rate` | 150 | First connections opened per second (the gateway admits 200 a second across all clients). |
| `-duration` | 1h | The steady window. |
| `-settle` | 30s | Once every runner is connected, how long before the steady window opens. The ramp queues every runner's first beat and connect at once (since B4a a connect also costs the welcome route's lookup), and on one apiserver that backlog takes about half a minute to drain at 3,000 runners. |
| `-event-rate` | 2000 | Durable events per second across the fleet. |
| `-flush-min`, `-flush-max`, `-max-batch` | 1s, 3s, 100 | When a batch is sent, and how many events it carries at most. |
| `-renew-before`, `-spread-renewals` | 5m, true | When a connection is replaced. |
| `-volatile`, `-volatile-edits` | false, 0.5 | Move the parts of a heartbeat that move in production, as above; `-volatile-edits` is the share of a running session's beats on which its worktree moved. |
| `-live-rate` | 0 | Live deltas a second across the fleet, on the running sessions somebody watches, as above. |
| `-process-facts` | false | Beat as runner-go does against a gateway that keeps the heartbeat's parts for the runner process (`Welcome.process_facts`): whole on the first such connection, by digest on every one after, to any node, so a reconnect makes the gateway find them on itself or another node over NATS. A `want_facts` is then the gateway asking, noted as `heartbeat_want_facts` and answered whole on the next beat, not an error. |
| `-drain-timeout` | 30s | After the window, how long runners wait for their last acknowledgements. They send no new beat meanwhile, and close each connection with the close handshake, so the gateway sees them leave. |
| `-interval` | 10s | How often `series.jsonl` gets a line. |
| `-seed` | 1 | The random seed. |
| `-shard` | — | `i/n`: play shard `i` of `n`, the runners whose place `k` in the fleet (among the first `-runners`) has `k mod n = i`. Several processes play one fleet between them, each runner in exactly one, and a runner draws on the seed with its place in the fleet, so it is the same runner in any shard. `-ramp-rate` and `-live-rate` stay the fleet's: each shard takes its `1/n` share. `-event-rate` is shared by the fleet's active sessions, so a shard's sessions stream at the rate they would in one process. `summary.json` says which shard it was and what the fleet held. |
| `-source` | the system's | The local addresses the link's connections leave from, comma-separated: each runner opens its connections from one of them, in turn by its place in the process. One address has about 28,000 ephemeral ports for the gateway's one address (`net.ipv4.ip_local_port_range`); several, on loopback any of `127.0.0.0/8`, let one host open more. Each must be an address of the host: the loadgen binds to it first and refuses one it cannot. |
| `-histograms` | off | Also write `histograms.json`: every latency histogram of the steady window and the whole run, bucket by bucket, so that the shards' runs can be added up exactly (`scripts/runner-link/gateway-limit-report.mjs`). |

It writes to `-out`:

- `series.jsonl`: one line per interval, with its phase (`ramp`, `settle`, `steady`, `drain`), the runners connected, what was
  sent and acknowledged, the latencies' percentiles and the errors by kind;
- `summary.json`: the steady window and the whole run, each with its counters, rates, latency summaries and errors,
  the notes (Drain, Credit changes, renewals whose old connection ended first) and the first details of each error.
  `heartbeatsInFlight` counts the beats unanswered, and not yet 30 s old, when their runner stopped (the drain timeout
  or a signal), so a report can tell them from lost ones. A runner sends no beat while its next connection is being
  opened, as the gateway closing the old one would cut the beat's call short.
  `heartbeatsReconciled` counts the beats whose answer was a full reconcile: it names the directories to scan, which
  an answer from `runner_presence` alone never does;
- `errors.log`: every error, one line each;
- with `-histograms`, `histograms.json`.

Without `-shard`, `-source` and `-histograms` a run behaves and writes exactly as before them: no shard or source in
`summary.json` and no `histograms.json` (`TestTodaysFlagsWriteNoShardSourcesOrHistograms`). `shard_test.go` plays a fleet
in two shards from two loopback addresses against a gateway that records where each connection came from and for whom.
`scripts/runner-link/gateway-limit.sh` runs shards against one gateway and the stub backend
([cmd/linkstub](../linkstub/README.md)), with no database.

It exits 0 only if the steady window was reached, nothing was counted as an error and every event produced was
acknowledged.

`scripts/runner-link/loadgen-run.sh` runs it against the staging stack with the stack's own measurements beside it, and
`loadgen-report.mjs` turns both into the report ([scripts/runner-link/README.md](../../../../scripts/runner-link/README.md)).
