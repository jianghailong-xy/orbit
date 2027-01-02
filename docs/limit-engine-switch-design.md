# Continue on another engine when a limit is reached

Status: proposal (2027-01-02), not built. Board: `docs/mocks/limit-engine-switch/`.

## Today

The limit card offers Auto-retry and **Switch account or model**. That menu lists only credentials of the session's own
engine, where the engine keeps its conversation. Gemini on Antigravity cannot continue on Claude Code or Codex:

- `resume`, `config` and `retry-message` answer `ENGINE_IMMUTABLE` (`docs/provider-engine-contract.md` §3.5).
- The database trigger `session_engine_immutable` (migration 0414) refuses the write as well.

The reason is real: a native conversation belongs to the CLI that made it. What changed since is that Orbit can start a
new native conversation from its own record: `seedFromRecord` and `runner-go/session_handoff.go`, shipped for moves
between workspaces and machines. Codex, Kimi, OpenCode, Antigravity, DeepSeek Harness, Grok, Cursor and PI all take it.
Claude is rebuilt natively instead (`transcript_rebuild.go`).

## Design: the same session changes engine

The session keeps its id, conversation, worktree, branch, uncommitted files, queue, watches and share links. Only the
engine, the credential, the model and the native conversation under it are new.

### 1. The menu

The card's button stays as it is. Its menu gets two groups:

1. **Keeps the conversation**: today's choices.
2. **Continues from Orbit's record**: models of the other engines that are installed and signed in on this runner and
   allowed for this session. An account known to be out of quota is shown disabled, with its reset time.

A choice in group 2 asks once, in a small panel:

> **Continue on Claude Fable 5.2?**
> Claude Code starts a new conversation from Orbit's record of this one. Long history is summarized.
> Your files, branch and uncommitted changes stay as they are.
> This session's history will be sent to Anthropic.
> [Cancel] [Continue]

If the permission mode or effort has no equal there, the panel names what it becomes. Continuing sends the message that
failed again, or "Continue where you left off." when the turn had already done work. Auto-retry is disarmed in the same
write. The conversation gets one line: "Continued on Claude Fable 5.2 · Gemini Carbon reached its limit".

The exhausted model writes no handoff note, because it cannot answer. The record comes from Orbit's stored events.

### 2. Server

- `retry-message` and `resume` accept another `engine` only with an explicit `switchEngine: true`. Without it
  `ENGINE_IMMUTABLE` stands, so older clients cannot switch by accident.
- Under the session's row lock: the session is stopped, with no turn in flight, no live approval, and no merge or commit
  pending. The target passes the engine/credential table, sign-in, region and quota checks a new session passes.
- One write sets engine, provider, model, effort and mode; clears `runtimeSessionId`, `retryAt`, the account pins and
  `engine_usage_totals`; and sets `seedFromRecord` to `{ engine, reason }`.
- The trigger is relaxed, not dropped: the engine may change only in an UPDATE that also leaves `runtime_session_id`
  NULL and `seed_from_record` set. A native id can still never reach another CLI.
- Target Claude: a claim with no `runtimeSessionId` mints an id and forces `resume = false`, which skips the rebuild. For
  a seeded claim it must keep `resume = true`, and clear the flag once the conversation has opened, because Claude sends
  no `session_handoff` event.

### 3. Runner (needs a release)

- `SessionHandoffSeed` gains the previous engine. Its note must say "the same workspace, now on another engine"; today's
  note would say the code was left in another workspace.
- A new capability, `session-engine-switch/v1`. Group 2 is hidden on a runner without it.
- The summary of a long history is written by Claude Sonnet on the machine's own sign-in. When that is the account out
  of quota, the existing mechanical digest is used.

### 4. What does not come along

- The model's hidden reasoning, full tool outputs, and images sent earlier. Files on disk can be read again.
- "Always allow" answers given to the old engine.
- Shells and subagents the old engine ran inside its own process. Orbit `delegate` runs are sessions of their own and
  report to the same session id.

### 5. Going back

No automatic return when the limit resets. Choosing the first model again is another switch, from the full record.

## Decisions (recommendation first)

- **D1 Same session or a new one.**
  - **A: the same session.** Nothing has to be moved, and the seeding is built. Costs: one invariant is relaxed.
  - B: a new session in the same worktree (`docs/session-handoff-design.md`). That proposal is for a full context. Its
    swap is not built for ordinary sessions, and its note needs a model that can still answer.
- **D2 Who decides.**
  - **A: the person, each time.** It changes the model, the bill and who receives the history.
  - B: also an opt-in "When a limit is reached, continue on …" per workspace. Worth adding later for unattended runs.
- **D3 Where it is offered.**
  - **A: on the limit and provider-unavailable cards first.**
  - B: in the composer's model menu at any time. Same mechanism, a wider promise.

## Scope and phases

1. Server and runner for ordinary sessions, with Claude, Codex and Antigravity as the tested pairs.
2. The menu, panel and line on web, iOS/macOS and Android; the other engines.
3. Coordinators and task runs. A task pinned to an engine keeps its pin conflict check.

Not offered: Drive and wiki chats, and landing sessions, whose engine is the platform's choice.

## To prove before building the clients

- Each ordered pair of Claude, Codex and Antigravity: limit mid-task, switch, and the new model names the goal, the
  files changed and the next step without asking. Uncommitted edits are untouched.
- A Claude transcript rebuilt from another engine's tool calls is accepted by `--resume`. Not verified yet.
- A running `bg_run` job survives the switch and its wake arrives. Not verified yet.
- Every reader of `session.engine` that looks back at old turns (usage, ratings, wiki) is right for a session with two
  engines.
