# PI CLI (`@earendil-works/pi-coding-agent` 1.9.1) RPC JSONL replay fixtures

Recorded on 2026-12-11 against real `@earendil-works/pi-coding-agent@1.9.1` (`pi --mode rpc`) with isolated `HOME`, `XDG_*`, `PI_CODING_AGENT_DIR`, and loopback HTTP/MCP servers on Linux x86_64 (`Node v26.10.0`). See [`docs/pi-runtime-contract.md`](../../../../docs/pi-runtime-contract.md) for the complete measured contract and source job citations.

## Layout

Each scenario directory contains:

| File | Contents |
| --- | --- |
| `stdin.jsonl` | Sanitized lines written to `pi --mode rpc` stdin (`\n`-delimited). |
| `stdout.jsonl` | Sanitized JSONL records emitted by `pi --mode rpc` stdout (every line validated as strict JSON). |
| `meta.json` | Pinned PI version, source Orbit job ID (`bgj_...`), line counts, and scenario summary. |

Machine-specific paths (`/work/repo`, `/work/orbit-pi-agent`, `/work/sessions/...`, `/opt/orbit/pi-1.9.1`), ephemeral loopback ports (`http://127.0.0.1:18080`), PIDs (`42000`), session UUIDs, and synthetic canary keys (`REDACTED_KEY` / `REDACTED_CANARY`) have been normalized while preserving exact protocol structure, ordering, event fields, and error text.

## Scenarios

| Directory | Source Job | `stdin` | `stdout` | What It Covers |
| --- | --- | ---: | ---: | --- |
| `gate-handshake-and-tool-approval` | `bgj_7ae423a50252` | 4 | 39 | Verified-load `setStatus` startup handshake, `/orbit-gate-ping` extension command (`disposition: "handled"` + `notify`), and sequential `tool_call` `select` dialogs (`allow_once` + `deny`) across two tool calls in one turn. |
| `tool-call-and-codemode` | `bgj_6f2146b806c3` | 1 | 101 | Built-in `read`/`write`/`edit`/`bash`, symlink-blocked `PI_CODING_AGENT_DIR` reads, `bwrap`-isolated env-scrubbed `bash`, direct `builtin:mcp` calls (allowed + blocked), and `codemode` tool dispatch. |
| `rpc-basic-and-controls` | `bgj_d231ca3536d8` | 8 | 30 | `get_state`, `set_model` (invalid + valid), `get_available_thinking_levels`, `set_thinking_level`, malformed JSON `parse` error, and basic prompt streaming (`thinking_*`, `text_*`, usage/cost, `agent_settled`). |
| `rpc-steer-during-tools` | `bgj_d231ca3536d8` | 3 | 44 | Bare `prompt` rejection while streaming, mid-tool `steer`, `queue_update` transitions, tool-batch completion before steer delivery, and target-bound `orbit-claim-receipt` status frame from `message_start`. |
| `rpc-abort-streaming-and-tool` | `bgj_d231ca3536d8` | 4 | 38 | `abort` during stalled SSE stream (`stopReason: "aborted"`, `agent_settled.aborted: true`) and `abort` during running `bash` (`Command aborted`, child process tree terminated). |
| `rpc-compact-and-stats` | `bgj_d231ca3536d8` | 2 | 4 | `compact` failing when session is below `keepRecentTokens` (`Nothing to compact (session too small)`), followed by `get_session_stats`. |
| `rpc-compact-success` | `bgj_afd6ff1baeaf` | 2 | 4 | Succeeding manual `compact` (`compaction_start`, `compaction_end` with `summary`, `firstKeptEntryId`, `tokensBefore`, `estimatedTokensAfter`, `usage`) and post-compaction `get_session_stats` (`contextUsage.tokens: null`). |
| `rpc-4-dialects` | `bgj_0c202f400068` | 8 | 74 | Switching via `set_model` across `anthropic-messages`, `openai-responses`, `openai-completions`, and `google-generative-ai` dialects with reasoning blocks and normalized usage/cost accounting. |
| `rpc-resume-and-crash-recovery` | `bgj_0c202f400068` | 3 | 16 | Reopening a cold-moved session file after mid-tool `SIGKILL` via `--session <path>`, `get_state`/`get_messages`, and automatic synthetic error `tool_result` recovery on the next turn. |
