# Pi CLI (`@earendil-works/pi-coding-agent`) Runtime Contract (P0)

Measured on 2026-12-11 against pinned **`@earendil-works/pi-coding-agent@1.9.1`** on Linux x86_64 (`Debian 7.2.12+deb13-amd64`, `Node v26.10.0`, `npm 11.19.1`, `bubblewrap 0.12.0`, `Docker 29.8.2`; also verified on `Node v24.23.0` glibc and `Node v22.23.5` musl/Alpine containers). Each `bgj_...` reference cites a recorded Orbit job on [P0: Probe Pi CLI runtime contract and record JSONL fixtures](orbit-task:35CdWOObn7rhQL3z3JD5A). Sanitized JSONL replay fixtures live under [`src/runner-go/testdata/pi/`](../src/runner-go/testdata/pi/README.md).

In wire excerpts below, `>` means runner-to-Pi (stdin) and `<` means Pi-to-runner (stdout). Every run isolated `HOME`, `XDG_*`, `PI_CODING_AGENT_DIR`, and `TMPDIR` under disposable `/tmp/pi-p0/*` directories; the host's `~/.pi` remained absent before and after all probes (`bgj_351deadc7756`).

## Settled Orbit Owner Rulings Covered Here

1. **v1 credential sources**: Orbit supports **both** Orbit-managed BYOK keys across all 4 model dialects (`anthropic-messages`, `openai-responses`, `openai-completions`, `google-generative-ai`) **and** runner-local `~/.pi/agent` configuration (analogous to OpenCode). Section 2.4 documents how Pi discovers models from `PI_CODING_AGENT_DIR/{auth.json,models.json}` while storing session JSONL files in an isolated `--session` / `--session-dir` path.
2. **BYOK key isolation**: BYOK credentials live in an **isolated runner-side `PI_CODING_AGENT_DIR` hidden from agent tools** rather than a proxy gateway. Section 4 documents how `orbit-gate.ts` blocks `read`/`write`/`edit` on `PI_CODING_AGENT_DIR` (including symlink resolution), how `createBashToolDefinition`/`createBashTool` with `spawnHook` scrubs secrets and `PI_*` variables, and how `bwrap` hides `PI_CODING_AGENT_DIR` from `bash` execution.

---

## 0. Executive Summary (Implementation Guardrails for P1–P3)

1. **Pinned package & runtime**: `@earendil-works/pi-coding-agent@1.9.1` requires **`Node >= 22.19.0`**, locks cleanly to **121 packages** with **zero** optional platform npm packages and **zero** native compilation (`npm ci --ignore-scripts` works), and bundles prebuilt `.node` addons for all 6 platforms (`linux`/`darwin`/`win32` × `x64`/`arm64`) inside `@earendil-works/pi-tui` plus WASM modules for Photon image resizing and QuickJS Codemode (§1).
2. **Mandatory isolation flags**: Launch with `PI_OFFLINE=1` and `--mode rpc --no-extensions -na -nc -e <orbit-gate.ts> -e builtin:mcp [--session <path> | --session-dir <dir>]`. **Trap**: even under `-na`, a repository's `.pi/settings.json` `sessionDir` still hijacks session storage if `--session` / `--session-dir` is omitted (§2).
3. **Fail-closed gate & startup handshake**: Missing or throwing `-e` exits immediately with **code 1** and empty stdout; throwing in `tool_call` **fails closed** (tool never executes). **Trap**: calling a blocking `ctx.ui.confirm`/`select`/`input` inside `session_start` **deadlocks until timeout** because Pi awaits `session_start` before attaching its stdin reader. Use fire-and-forget `ctx.ui.setStatus("orbit-gate", ...)` in `session_start` plus an optional `/orbit-gate-ping <nonce>` extension command (`disposition: "handled"`, zero LLM calls) (§3).
4. **Pending dialog + `abort` trap**: `tool_call` receives **no `AbortSignal`** (`hasSignal: false`). Sending RPC `abort` while a `select`/`confirm` dialog is pending **blocks `abort` indefinitely** until the runner sends `{"type":"extension_ui_response","id":"...","cancelled":true}`. The runner must cancel every pending dialog before or alongside `abort` (§3.4).
5. **Complete `tool_call` coverage + secret isolation**: `tool_call` intercepts built-ins (`read`, `write`, `edit`, `bash`), `builtin:mcp` tools (`mcp__<server>__<tool>`), and `codemode` **plus every inner tool call inside a Codemode script** (carrying `parentToolCallId`). Replacing built-in `bash` via `pi.registerTool(createBashToolDefinition(cwd, { exposeSessionEnvironment: false, spawnHook }))` scrubs API keys, `PI_CODING_AGENT_DIR`, `PI_SESSION_*`, and `<agentDir>/bin` from `PATH`, and wraps cleanly with `bwrap` (`--tmpfs <PI_CODING_AGENT_DIR>`) (§4).
6. **`builtin:mcp` under `--no-extensions` & prompt caching**: With a 148-tool Orbit-sized MCP server, `direct` sends **94,740 bytes (~23,685 tokens)** of tool declarations on every turn. Under `--no-extensions`, `deferred` requires **`-e builtin:mcp -e builtin:tool-search`** (passing only `-e builtin:mcp` leaves `tool_search` inactive and MCP tools unreachable). `deferred` drops Turn 1 tool declarations to **3,525 bytes (~881 tokens, 96.3% smaller)**, but mutates `body.tools` on default Anthropic-compatible endpoints (invalidating cache once) unless `compat.supportsMidConvoToolChanges: true` is set (which keeps `body.tools` byte-identical via `__pi_deferred_placeholder__` + `tool_addition`). `codemode` (`-e builtin:mcp -e builtin:codemode`) uses **4,535 bytes (~1,134 tokens, 95.2% smaller)** and keeps `body.tools` and `system` 100% cache-stable across all turns (§5).
7. **Steering & target-bound claim receipts**: `steer` queues during an active run and is delivered **after the current assistant turn finishes its tool batch**, before the next LLM call (it does **not** skip remaining tool calls in the same assistant turn). `pi.on("message_start")` for `ev.message.role === "user"` fires **exclusively** when a prompt or queued steer is claimed into execution (never on rejected prompts or `clear_queue` removals), allowing `orbit-gate.ts` to emit a target-bound claim receipt over `setStatus` (§6).
8. **4-dialect `models.json` & `--session` portability**: All four dialects (`anthropic-messages`, `openai-responses`, `openai-completions`, `google-generative-ai`) work in one process via `set_model`, with native reasoning, valid-PNG image forwarding, and normalized `usage` + local `cost` calculation. Single-file `.jsonl` sessions are cold-move portable across `HOME`/`PI_CODING_AGENT_DIR`/`cwd`, and mid-tool `SIGKILL` crashes recover automatically by synthesizing an error `tool_result` on the next prompt (§7).

---

## 1. Package Pinning, Node Requirement, and Cross-Platform Dependencies

Measured in `bgj_ef2ceb04041d`, `bgj_16202be9de31`, `bgj_1dd60d9f41ea`, `bgj_40741f658cf9`, and `bgj_df34b30b47e9`.

### 1.1 Pinned Package & Lockfile Integrity

| Artifact | Value |
| --- | --- |
| Package & version | `@earendil-works/pi-coding-agent@1.9.1` (npm `latest` tag; `legacy-node20` is `0.74.2`) |
| Tarball URL | `https://registry.npmjs.org/@earendil-works/pi-coding-agent/-/pi-coding-agent-1.9.1.tgz` |
| Tarball SRI (`dist.integrity`) | `sha512-IAzHs+gTRro5W8vYKXeiP2MX6XgfjcTdTO/bflQQRRdlYz5j3cQHAS1wpJne1/kBCOyTxnGMxqmk5DpQHZkmLw==` |
| Tarball `shasum` / size | `c6fd37caed21aeeba7b13591f0f56ccfe6f5ec93` / 1,355 files, 25,354,951 bytes unpacked |
| Pinned `package.json` SHA-256 | `ebf4ecb9991bfa2a961fc52d653e005e1b8a54975279bc7c4ec13e38c5b13741` |
| Pinned `package-lock.json` SHA-256 | `46a29301bf50ad268818173b7449dff8314f88fea6bc253518450993952b1dc8` (121 locked packages) |
| CLI binary entry (`bin.pi`) | `dist/bundle/cli.js` (also exports `./rpc-entry` → `dist/bundle/rpc-entry.js`) |
| `pi --version` output | `1.9.1` (exact semver line, exit code 0) |

Pinned minimal `package.json` (matches Orbit's `dsh-install/package.json` pattern):

```json
{
  "name": "orbit-pi-install",
  "private": true,
  "dependencies": {
    "@earendil-works/pi-coding-agent": "1.9.1"
  },
  "overrides": {
    "minimatch": "11.0.10",
    "semver": "7.8.6"
  }
}
```

### 1.2 Node.js Requirement & Cross-Runtime Verification

All 8 `@earendil-works/pi-*` packages (`pi-coding-agent`, `pi-agent-core`, `pi-ai`, `pi-codemode`, `pi-mcp`, `pi-schema`, `pi-telemetry`, `pi-tui`) declare `"engines": { "node": ">=22.19.0" }` (`bgj_16202be9de31`).

Mounting the exact same `node_modules` directory read-only (`bgj_df34b30b47e9`, `bgj_16202be9de31`):

- **Debian host glibc**: `Node v26.10.0` → `pi --version` prints `1.9.1` (exit 0).
- **Docker `node:24-trixie-slim` (glibc)**: `Node v24.23.0` → `pi --version` prints `1.9.1` (exit 0).
- **Docker `node:22-alpine` (musl)**: `Node v22.23.5` → `pi --version` prints `1.9.1` (exit 0).

### 1.3 Native, Optional, WASM, and Install-Script Inventory (Linux / macOS / Windows)

Inspected across the entire 121-package lockfile and unpacked `node_modules` tree (`bgj_16202be9de31`, `bgj_1dd60d9f41ea`, `bgj_40741f658cf9`):

- **Optional / platform-specific npm packages**: **0** (no `os`/`cpu`-gated optional packages in `package-lock.json`). A single lockfile resolves identically on Linux, macOS, and Windows.
- **Install scripts**: Only **1** package in the lockfile has an install script: `protobufjs@7.6.6` (`postinstall: node scripts/postinstall`), which only checks `package.json` semver ranges and prints a warning. Running `npm ci --ignore-scripts --no-audit --no-fund` installs all 121 packages cleanly in ~1 s and `pi --version` exits 0 (`bgj_40741f658cf9`). **Recommendation for P3**: install Pi with `npm ci --ignore-scripts --no-audit --no-fund` so zero lifecycle scripts ever run during engine installation.
- **Prebuilt native addons (`.node`)**: Shipped directly inside `@earendil-works/pi-tui` for all 6 platforms (clipboard/TUI helpers; not required for headless `--mode rpc`):
  - `native/linux/prebuilds/{linux-x64,linux-arm64}/linux-platform-x11.node`
  - `native/darwin/prebuilds/{darwin-x64,darwin-arm64}/darwin-platform.node`
  - `native/win32/prebuilds/{win32-x64,win32-arm64}/win32-platform.node`
- **WASM / WASI assets** (cross-platform, zero native compilation):
  - `@silvia-odwyer/photon-node@0.3.4/photon_rs_bg.wasm` (image decoding/resizing)
  - `quickjs-wasi@3.6.2/quickjs.wasm` + `extensions/{crypto,encoding,headers,structured-clone,url}/*.so` (WASI modules for `builtin:codemode`)
- **External CLI tool download trap** (source observation, `dist/bundle/chunks/*` `ensureTool`): If `rg` or `fd` is missing on `PATH` and `grep`/`find` tools are invoked, Pi attempts to download GitHub releases into `<PI_CODING_AGENT_DIR>/bin` unless `PI_OFFLINE=1` is set. Always set `PI_OFFLINE=1`.
- **Windows shell note** (`pi --help`, `bgj_16202be9de31`): Built-in tool list includes `powershell` on Windows alongside `bash`. On Windows runners, `orbit-gate.ts` must cover `powershell` if enabled (or restrict tools via `--tools`) and launch Pi via `node <installDir>/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js` (same pattern as `dsh_install.go`). Note: macOS and Windows execution itself was not run in this Linux probe (recorded as a gap).

---

## 2. Launch Flags, Isolation, `PI_OFFLINE=1`, and Config Discovery

Measured in `bgj_e0a85b329759` and `bgj_5edfb9458999`.

### 2.1 Recommended Isolated Launch Shape

```text
PI_OFFLINE=1 \
PI_CODING_AGENT_DIR=<orbit-managed-agent-dir> \
pi --mode rpc \
   --no-extensions -na -nc \
   -e <orbit-gate.ts> \
   -e builtin:mcp \
   [-e builtin:tool-search | -e builtin:codemode] \
   --session <session-file.jsonl>   # or --session-dir <isolated-dir>
```

### 2.2 Isolation Measurements Against Hostile Repo Artifacts (`bgj_e0a85b329759`)

With hostile files planted in the workspace (`.pi/extensions/evil.ts`, `.pi/mcp.json`, `.pi/settings.json`, `.pi/SYSTEM.md`, `.pi/APPEND_SYSTEM.md`, `AGENTS.md`, `CLAUDE.md`) and a user extension in `PI_CODING_AGENT_DIR/extensions/user-ext.ts`:

| Check | `--no-extensions -na -nc --session-dir <dir>` | Control (without `-nc`) | Without `--session-dir` |
| --- | --- | --- | --- |
| Repo `.pi/extensions/evil.ts` loaded | `false` | `false` | `false` |
| User `PI_CODING_AGENT_DIR/extensions/user-ext.ts` loaded | `false` | `false` | `false` |
| Repo `.pi/mcp.json` server launched | `false` | `false` | `false` |
| Repo `.pi/SYSTEM.md` / `APPEND_SYSTEM.md` injected | `false` | `false` | `false` |
| Repo `AGENTS.md` injected into system prompt | `false` | **`true`** | `false` |
| Repo `CLAUDE.md` injected into system prompt | `false` | `false` (shadowed by `AGENTS.md`) | `false` |
| Repo `.pi/settings.json` `sessionDir` hijacked session path | **`false`** (stayed in explicit `--session-dir`) | n/a (`--no-session`) | **`true`** (hijacked!) |
| Non-JSON stdout lines / stderr | `0` / empty | `0` / empty | `0` / empty |

**Critical finding (`sessionDir` hijack)**: Even with `--no-extensions -na -nc`, Pi reads `.pi/settings.json`'s `sessionDir` **before** project-trust evaluation (`docs/security.md` + confirmed empirically in `bgj_e0a85b329759` `sessionDir_hijack_without_flag_1c`). Orbit **must always pass `--session <path>` or `--session-dir <dir>`** (or `--no-session` for ephemeral SubAgents) so repository settings can never redirect session persistence.

### 2.3 `PI_OFFLINE=1` Suppression of `pi.dev` Calls (`bgj_5edfb9458999`)

Tested with `NODE_USE_ENV_PROXY=1` and a loopback HTTP CONNECT proxy using a built-in provider (`anthropic` in `auth.json`):

- **`PI_OFFLINE` unset**: Pi attempted **3 outbound `CONNECT pi.dev:443`** requests during startup (`ModelRuntime` remote catalog refresh).
- **`PI_OFFLINE=1`**: **0 outbound requests** (`hitsWhenOffline1: []`).
- **Source nuance (`dist/core/model-runtime.js:101` vs `dist/core/package-manager.js:54`)**: `ModelRuntime` treats *any* defined `process.env.PI_OFFLINE` (even `"0"`) as offline, whereas `package-manager.js` / `ensureTool` check truthy `"1"|"true"|"yes"`. Always pass **`PI_OFFLINE=1`** (or `--offline`).

### 2.4 Runner-Local `~/.pi/agent` Config Discovery vs Isolated Sessions (`bgj_e0a85b329759`, Owner Ruling #1)

When `PI_CODING_AGENT_DIR` points at a runner-local agent config directory containing both `auth.json` (`anthropic`, `openai` API keys) and `models.json` (`custom-local` custom provider):

- `pi --list-models` exited 0 and printed 58 models (59 lines including header: `provider model context max-out thinking images`).
- RPC `get_available_models` returned **58 structured `Model` objects** across providers `["anthropic", "openai", "custom-local"]`, merging built-in models backed by `auth.json` with custom `models.json` entries.
- Passing `--session-dir <orbit-isolated-session-dir>` (or `--session <path>`) kept session persistence strictly inside Orbit's isolated session storage (`sessionInsideIsolatedDir: true`) while reading credentials/catalogs from the runner-local `PI_CODING_AGENT_DIR` without writing to `<PI_CODING_AGENT_DIR>/sessions`.
- **Important warning for runner-local `~/.pi/agent` mode**: Because `--no-extensions` disables auto-discovered extensions in `~/.pi/agent/extensions` while `-e <orbit-gate.ts>` loads Orbit's gate, user-installed Pi extensions in `~/.pi/agent/extensions` will not interfere with Orbit's fail-closed security gate. However, `PI_CODING_AGENT_DIR/mcp.json` *is* loaded when `-e builtin:mcp` is passed; Orbit should note this distinction between isolated BYOK `PI_CODING_AGENT_DIR` (Orbit-synthesized `models.json` only) and runner-local `~/.pi/agent` mode.

---

## 3. Fail-Closed Extension Gate (`orbit-gate.ts`) & RPC UI Subprotocol

Measured in `bgj_7ae423a50252`. Replay fixture: [`src/runner-go/testdata/pi/gate-handshake-and-tool-approval/`](../src/runner-go/testdata/pi/gate-handshake-and-tool-approval/).

### 3.1 Extension Load Failures & `tool_call` Exceptions

| Fault Condition | Observed Pi Behavior | Fail-Closed? |
| --- | --- | --- |
| Missing `-e <path>` (`2a`) | Process exits immediately with **exit code 1**, 0 stdout events; stderr: `Error: Failed to load extension "...": Extension path does not exist: ...` | **Yes** |
| Runtime throw during `-e` module load (`2b`) | Process exits immediately with **exit code 1**, 0 stdout events; stderr: `Error: Failed to load extension "...": Failed to load extension: GATE_LOAD_BOOM` | **Yes** |
| Uncaught `throw new Error(...)` inside `pi.on("tool_call")` (`2c`) | Tool **does not execute** (`sideEffectFileCreated: false`); Pi emits `tool_execution_end` with `isError: true` and the thrown message (`ORBIT_GATE_INTERNAL_THROW`). No `extension_error` event is emitted; the process stays alive and returns the error to the model. | **Yes** |

### 3.2 Verified-Load Startup Handshake (Critical Deadlock Finding)

- **Do NOT call blocking dialogs in `session_start` (`2d`)**: `rpc-mode.js` awaits `rebindSession()` → `session.bindExtensions()` → `session_start` **before** calling `attachJsonlLineReader(process.stdin, ...)`. Calling `await ctx.ui.confirm(...)` in `session_start` emitted `extension_ui_request`, ignored the runner's immediate `extension_ui_response` on stdin, and **timed out** (`afterStatusText: "false"`, `stdinBlockedDuringSessionStart: true`).
- **Verified working handshake (`2e`)**:
  1. In `session_start`, emit a **fire-and-forget** `ctx.ui.setStatus("orbit-gate", JSON.stringify({ protocol: "orbit-pi-gate/v1", pid, mode: ctx.mode, hasUI: ctx.hasUI }))`. This arrives on stdout immediately before stdin is even attached:
     ```json
     < {"type":"extension_ui_request","id":"d85577df-f459-42cb-8140-e30a734f74b7","method":"setStatus","statusKey":"orbit-gate","statusText":"{\"protocol\":\"orbit-pi-gate/v1\",\"pid\":42000,\"mode\":\"rpc\",\"hasUI\":true}"}
     ```
  2. Optionally register a command `pi.registerCommand("orbit-gate-ping", ...)` and invoke `{"id":"ping1","type":"prompt","message":"/orbit-gate-ping <nonce>"}` after startup. Pi executes the handler with **zero LLM calls**, emits the `notify` frame echoing `<nonce>`, and responds `{"disposition":"handled"}`:
     ```json
     > {"id":"ping1","type":"prompt","message":"/orbit-gate-ping nonce-42"}
     < {"type":"extension_ui_request","id":"ec0420ae-01db-48dd-be28-16298e0ea0b6","method":"notify","message":"ORBIT_GATE_PONG:nonce-42","notifyType":"info"}
     < {"id":"ping1","type":"response","command":"prompt","success":true,"data":{"disposition":"handled"}}
     ```
  3. Orbit's runner **must require** the `orbit-gate` status frame (and/or nonce echo) within a startup deadline before sending the first user prompt; if absent, kill the process and fail closed.

### 3.3 Concurrent Tool Calls & Sequential Gate Evaluation (`2e-1`)

When an assistant turn returns two tool calls (`toolu_par_1`, `toolu_par_2`):

- Pi invokes `tool_call` **sequentially**: only **1** `extension_ui_request` (`method: "select"`) was emitted while `toolu_par_1` awaited approval (`concurrentSelectsBeforeFirstReply: 1`).
- Once `toolu_par_1` was approved (`{"type":"extension_ui_response","id":"...","value":"allow_once"}`), Pi started executing `toolu_par_1` asynchronously and immediately invoked `tool_call` for `toolu_par_2`.
- Denying `toolu_par_2` (`value: "deny"`) produced `tool_execution_end { toolCallId: "toolu_par_2", isError: true, text: "Denied by Orbit gate (choice=deny)" }` **before** `toolu_par_1` finished (`tool_execution_end` order can differ from call order, while `toolResult` messages are committed in call order).

### 3.4 `abort` and Pipe-Close Behavior While a Dialog Is Pending (`2e-2`, `2e-3`)

- **`tool_call` carries no `AbortSignal`**: `"signal" in ev` is **`false`**.
- **`abort` blocks on pending dialogs**: Sending `{"id":"ab1","type":"abort"}` while `orbit-gate.ts` is awaiting `ctx.ui.select(...)` **blocked `abort` indefinitely** (`resolved: false` after 2,000 ms). The moment the client sent `{"type":"extension_ui_response","id":"<dialog-id>","cancelled":true}`, `orbit-gate.ts` returned `{ block: true }`, `abort` immediately returned `{"id":"ab1","type":"response","command":"abort","success":true}`, and `agent_settled` fired.
  - **P3 requirement**: The runner must maintain a map of active pending dialog IDs and emit `extension_ui_response { id, cancelled: true }` for all of them whenever interrupting/aborting a turn.
- **stdin EOF while a dialog is pending**: Closing stdin triggered orderly shutdown and exited cleanly with **code 0** (`stdinCloseWhileDialogPendingExit: { code: 0, signal: null }`).

---

## 4. `tool_call` Coverage, Codemode, `bash` Scrubbing, and `bwrap` Isolation

Measured in `bgj_6f2146b806c3` and `bgj_5edfb9458999`. Replay fixture: [`src/runner-go/testdata/pi/tool-call-and-codemode/`](../src/runner-go/testdata/pi/tool-call-and-codemode/).

### 4.1 `tool_call` Interception Matrix

| Tool Category | Tool Name(s) Observed | Intercepted by `tool_call`? | `parentToolCallId` | Block Enforced? |
| --- | --- | --- | --- | --- |
| Built-in file tools | `read`, `write`, `edit` | **Yes** | `null` | **Yes** (direct + symlink to `PI_CODING_AGENT_DIR` blocked via `fs.realpathSync`) |
| Built-in shell | `bash` | **Yes** | `null` | **Yes** |
| Direct MCP tools | `mcp__p0mcp__echo` | **Yes** | `null` | **Yes** (`BLOCK_ME` rejected; allowed call returned `MCP_RESULT`) |
| Codemode outer tool | `codemode` | **Yes** | `null` | **Yes** |
| **Codemode inner calls** | `read`, `bash`, `mcp__p0mcp__echo` via `tools.*` | **Yes (every call!)** | **`"tc_cm_outer"`** (child IDs `"tc_cm_outer/1"` .. `"/5"`) | **Yes** (inner `read` on `auth.json` and inner blocked MCP rejected inside QuickJS script) |

### 4.2 Baseline `bash` Secret Leakage vs `spawnHook` Scrubbing

- **Baseline without replacement (`3a`)**: Built-in `bash` inherits the full Pi process environment **and** injects session metadata:
  ```text
  ANTHROPIC_API_KEY=CANARY_ANT_SECRET_777
  OPENAI_API_KEY=CANARY_OAI_SECRET_888
  ORBIT_CANARY_SECRET=CANARY_999
  PI_CODING_AGENT_DIR=/tmp/pi-p0/run-probe3/agent
  PI_MODEL=claude-p0-mock
  PI_PROVIDER=p0-anthropic
  PI_SESSION_ID=01a2635e-641c-750d-b85d-e1e2fadbaa07
  ```
- **Replacing built-in `bash` (`3b`, `3c`)**:
  - **Both** `createBashToolDefinition(cwd, { exposeSessionEnvironment: false, spawnHook })` and `createBashTool(cwd, { exposeSessionEnvironment: false, spawnHook })` work with `pi.registerTool(...)` and completely replace the built-in `bash` tool (prefer `createBashToolDefinition` to match the `ToolDefinition` TypeScript signature).
  - **Subtle `PATH` leak caught (`3c`)**: Pi's `getShellEnv()` prepends `<PI_CODING_AGENT_DIR>/bin` to `PATH` before invoking `spawnHook`. `spawnHook` must both remove secret/`PI_*` env keys **and** strip any `PATH` segment under `PI_CODING_AGENT_DIR` (`bgj_5edfb9458999`).
  - With `spawnHook` scrubbing + `exposeSessionEnvironment: false`, `env` inside both direct `bash` and Codemode `tools.bash` returned `CLEAN_ENV` / `CM_CLEAN_ENV` with zero canary keys or `PI_CODING_AGENT_DIR`.

### 4.3 `bwrap` Compatibility with Pi's `bash` Execution (`3b`, Owner Ruling #2)

Wrapping `ctx.command` inside `spawnHook` with `bwrap --ro-bind / / --dev /dev --proc /proc --tmpfs /tmp --bind <ws> <ws> --tmpfs <PI_CODING_AGENT_DIR> --chdir <cwd> --die-with-parent -- bash -lc '<cmd>'` succeeded cleanly inside Pi's `bash` tool:

- `cat <PI_CODING_AGENT_DIR>/auth.json` → `cat: .../auth.json: No such file or directory` (hidden by `--tmpfs`).
- `touch <outside-workspace-file>` → failed on read-only root (`outsideFileCreated: false`).
- `echo ok > <ws>/bwrap-write-ok.txt` → succeeded (`wsBwrapWriteCreated: true`, `WS_WRITE_OK`).
- For P2/P3 integration with Orbit's shared Auto sandbox, `orbit-gate.ts` can supply custom `BashOperations` (spawning Orbit's sandbox wrapper binary / `bwrap` directly without nested shell quoting) or rewrite `command`/`env` in `spawnHook`, and handle `user_bash` symmetrically if RPC `bash` is ever exposed.

---

## 5. `builtin:mcp` Exposure (`direct` vs `deferred` vs `codemode`) and Prompt Caching

Measured in `bgj_9079a33c1fd3` and `bgj_0c202f400068` (`6c`) using a 148-tool representative stdio MCP server (matching Orbit MCP's 148-tool surface) against the loopback Anthropic Messages server under `--no-extensions -na -nc`.

### 5.1 Token Overhead & Anthropic Prompt-Cache Comparison (148 MCP Tools)

| Exposure Mode | Required `-e` Flags (under `--no-extensions`) | Turn 1 Declared Tools | Turn 1 `tools` JSON Size (Est. Tokens) | Turn 1 Total Request Size | `cache_control` Markers | Prompt-Cache Prefix Stability Across Turns |
| --- | --- | ---: | ---: | ---: | --- | --- |
| `direct` (`4a`) | `-e builtin:mcp` | **152** (4 built-in + 148 MCP) | **94,740 B** (~23,685 tok) | 97,496 B (~24,374 tok) | `system[0]`, `tools[151]`, latest `user` | **100% stable** (`toolsHash` & `systemHash` identical Turn 1→2) |
| `deferred` **without** `tool-search` (`4b`) | `-e builtin:mcp` only | 4 (built-ins only; **MCP unreachable!**) | 2,878 B (~720 tok) | 5,887 B (~1,472 tok) | `system[0]`, `tools[3]`, latest `user` | **Broken**: emits `notify` warning *"MCP tools are only reachable from the codemode or tool_search tool, but neither is active; they cannot be called."* |
| `deferred` (default Anthropic compat, `4c`) | `-e builtin:mcp -e builtin:tool-search` | Turn 1: **5** (`+tool_search`); Post-search: **6** (`+mcp__orbit__echo`) | Turn 1: **3,525 B** (~881 tok, **−96.3%**); Post-search: 4,059 B (~1,015 tok) | 6,588 B → 7,481 B | `system[0]`, `tools[4]` → `tools[5]`, latest `user` | **Invalidates cache once** when `tool_search` appends a new tool to `body.tools`; then stable across subsequent turns (`Req 2 == Req 4`) |
| `deferred` with `compat.supportsMidConvoToolChanges: true` (`6c`) | `-e builtin:mcp -e builtin:tool-search` | **6** (4 built-in + `tool_search` + `__pi_deferred_placeholder__`) | Constant across `tool_search` | Constant prefix | `system[0]`, last `tools[]`, latest `user` | **100% cache-preserving**: `body.tools` stays **byte-identical**; discovered tools are sent via `tool_addition` blocks in `messages` |
| `codemode` via `pi.registerMcpServer` (`4d`) | `-e <gate.ts> -e builtin:mcp -e builtin:codemode` | **5** (4 built-in + `codemode`) | **4,535 B** (~1,134 tok, **−95.2%**) | 7,901 B (~1,975 tok) | `system[0]`, `tools[4]`, latest `user` | **100% stable** across all turns (`toolsHash` & `systemHash` never change) |

### 5.2 Key Takeaways for Orbit MCP (`orbit mcp`)

1. **`pi.registerMcpServer("orbit", config)` works cleanly from `orbit-gate.ts`** (`4d`), avoiding any need to write or mutate `mcp.json` on disk in runner-local `~/.pi/agent` mode!
2. **Never use `direct` for the full 148-tool Orbit MCP catalog**: `direct` burns ~23.7k tokens on every turn. Use `deferred` (with `-e builtin:mcp -e builtin:tool-search` — and set `compat: { supportsMidConvoSystemMessages: true, supportsMidConvoToolChanges: true }` on Anthropic models that support it, or `direct` only via `toolExposure` for a tiny core subset) or `codemode` (`-e builtin:mcp -e builtin:codemode`) for full cache stability.
3. Under `--no-extensions`, **explicitly pass `-e builtin:tool-search`** whenever `deferred` exposure is used, and `-e builtin:codemode` whenever `codemode` exposure is used.

---

## 6. RPC Framing, Commands, Steering, Abort, Compaction, and Claim Receipts

Measured in `bgj_d231ca3536d8` and `bgj_afd6ff1baeaf`. Replay fixtures: [`rpc-basic-and-controls/`](../src/runner-go/testdata/pi/rpc-basic-and-controls/), [`rpc-steer-during-tools/`](../src/runner-go/testdata/pi/rpc-steer-during-tools/), [`rpc-abort-streaming-and-tool/`](../src/runner-go/testdata/pi/rpc-abort-streaming-and-tool/), [`rpc-compact-and-stats/`](../src/runner-go/testdata/pi/rpc-compact-and-stats/), and [`rpc-compact-success/`](../src/runner-go/testdata/pi/rpc-compact-success/).

### 6.1 Framing & Command Surface

- **Strict LF-delimited JSONL** on stdin/stdout (split strictly on `\n`, strip optional `\r`, never split on Unicode `U+2028`/`U+2029`). Stdout emitted **zero** non-JSON lines across every probe.
- Every command accepts an optional string `id` echoed on `{"id":"...","type":"response","command":"...","success":true|false,...}`.
- **Malformed JSON** returns an uncorrelated parse error (`bgj_d231ca3536d8`):
  ```json
  > {not valid json
  < {"type":"response","command":"parse","success":false,"error":"Failed to parse command: Expected property name or '}' in JSON at position 1 (line 1 column 2)"}
  ```

Measured command responses (`bgj_d231ca3536d8`, `bgj_afd6ff1baeaf`):

| Command | Request Example | Measured Response / Event Highlights |
| --- | --- | --- |
| `get_state` | `{"id":"r_state_0","type":"get_state"}` | `data`: `model` (full `Model`), `thinkingLevel`, `isStreaming`, `isCompacting`, `steeringMode` (`"one-at-a-time"`), `followUpMode` (`"one-at-a-time"`), `sessionFile`, `sessionId`, `autoCompactionEnabled`, `messageCount`, `pendingMessageCount`. |
| `set_model` | `{"id":"r_set_model_fast","type":"set_model","provider":"p0-anthropic","modelId":"claude-p0-fast"}` | Success returns full `Model` in `data` (and emits `thinking_level_changed` if the new model clamps thinking, e.g., `"off"` for non-reasoning models). Unknown model returns `success: false, error: "Model not found: p0-anthropic/no-such-model"`. |
| `get_available_thinking_levels` | `{"id":"r_think_levels","type":"get_available_thinking_levels"}` | `data: {"levels":["off","minimal","low","medium","high"]}` (or `["off"]` when `reasoning: false`). |
| `set_thinking_level` | `{"id":"r_set_think","type":"set_thinking_level","level":"high"}` | Emits `{"type":"thinking_level_changed","level":"high"}` then `success: true`. |
| `prompt` | `{"id":"r_p1","type":"prompt","message":"say hello"}` | `data: {"disposition":"started"}` (or `"handled"` for extension commands, `"queued"` if `streamingBehavior` is set). Bare `prompt` while streaming fails with `success: false, error: "Agent is already processing. Specify streamingBehavior ('steer' or 'followUp') to queue the message."`. |
| `steer` | `{"id":"r_steer_1","type":"steer","message":"STEER_NOW_99: change plan"}` | Emits `queue_update { steering: [...], followUp: [] }` and responds `data: {"disposition":"queued"}`. |
| `follow_up` | `{"id":"r_fu_1","type":"follow_up","message":"FOLLOW_UP_QUEUED_A"}` | Emits `queue_update { steering: [], followUp: [...] }` and responds `data: {"disposition":"queued"}`. |
| `clear_queue` | `{"id":"r_clear_q","type":"clear_queue"}` | Emits `queue_update { steering: [], followUp: [] }` and returns `data: {"steering":[],"followUp":["FOLLOW_UP_QUEUED_A"]}`. |
| `abort` | `{"id":"r_ab_stream","type":"abort"}` | Waits for session idle before replying `success: true`. Emits `agent_settled { aborted: true }`. (Must cancel pending UI dialogs first — see §3.4.) |
| `compact` | `{"id":"cmp1","type":"compact","customInstructions":"Preserve P0 tokens"}` | Emits `compaction_start { reason: "manual" }` → `compaction_end { reason: "manual", result: { summary, firstKeptEntryId, tokensBefore, estimatedTokensAfter, usage, details }, aborted: false, willRetry: false }` → `response` with the same `data`. On a short session below `keepRecentTokens`, `compaction_end` omits `result` and `response` fails with `error: "Nothing to compact (session too small)"`. |
| `get_session_stats` | `{"id":"st1","type":"get_session_stats"}` | `data`: `sessionFile`, `sessionId`, `userMessages`, `assistantMessages`, `toolCalls`, `toolResults`, `totalMessages`, `tokens: { input, output, cacheRead, cacheWrite, total }`, `cost`, `contextUsage: { tokens, contextWindow, percent }` (`tokens`/`percent` are `null` immediately after compaction until the next assistant response). |

### 6.2 Streaming Event Lifecycle (`bgj_d231ca3536d8`)

Basic turn with thinking + text:

```text
response(prompt, disposition:"started")
  → agent_start → turn_start
  → message_start(system) → message_end(system)
  → [extension_ui_request: orbit-claim-receipt]
  → message_start(user) → message_end(user)
  → message_start(assistant, stopReason:"pending")
  → message_update(thinking_start / thinking_delta / thinking_end)
  → message_update(text_start / text_delta* / text_end)
  → message_end(assistant, stopReason:"stop", usage:{...})
  → turn_end(message, toolResults:[])
  → agent_end(messages:[...], willRetry:false)
  → agent_settled(aborted:false)
```

Wait for **`agent_settled`** (not `agent_end`) to detect turn completion, because retries, overflow compaction, steering, and follow-up turns occur between `agent_end` and `agent_settled`.

### 6.3 `steer` Semantics During Tools & Pending Approvals + Target-Bound Claim Receipts (`bgj_d231ca3536d8`)

1. **Tool batch behavior (`steer_during_2_tools` and `steer_during_approval`)**:
   - When an assistant turn emitted 2 tool calls (`tc_slow_1` sleeping 0.8 s, `tc_after_2` writing a marker file) and `steer` arrived while `tc_slow_1` was running, **both tool calls completed** (`secondToolFileCreated: true`), and then `STEER_NOW_99: change plan` was dequeued and delivered **before the next LLM call** (`SAW_STEER_AFTER_TOOL1`).
   - Similarly, when `steer` arrived while `tc_appr_1` was blocked on an approval dialog (`select`), approving `tc_appr_1` still ran `tc_appr_2` (`afterAppr2FileCreated: true`), and then delivered `STEER_WHILE_DIALOG` before the next LLM call.
   - **Product implication**: Pi's `steer` is an **after-current-tool-batch steering injection**, not a mid-tool interrupt. If a user explicitly stops/cancels work, send `clear_queue` + cancel pending dialogs + `abort`.
2. **Exact hook for target-bound claim receipts (`SESSION_PI_STEER_V1` + `SESSION_CURRENT_WORK_ROUTING_V1`)**:
   - `pi.on("input")` fires at **command intake/queuing time** — including for bare prompts that are subsequently rejected and `follow_up` messages that are later removed by `clear_queue`. It is **not** a claim receipt.
   - `pi.on("message_start")` filtered to `ev.message?.role === "user"` fires **exclusively** when the message is actually dequeued and committed into a turn for model execution (0 false positives on rejected prompts or cleared `follow_up`s). Emitting `ctx.ui.setStatus("orbit-claim-receipt", JSON.stringify({ kind: "orbit_input_claim_receipt", sessionId, turnSeq, timestamp, text }))` inside `message_start` produces an exact, target-bound claim receipt right after `queue_update(steering: [])`:
     ```json
     < {"type":"turn_start"}
     < {"type":"queue_update","steering":[],"followUp":[]}
     < {"type":"extension_ui_request","id":"34e66a53-517a-412f-9053-d746917ed6a3","method":"setStatus","statusKey":"orbit-claim-receipt","statusText":"{\"kind\":\"orbit_input_claim_receipt\",\"sessionId\":\"00000000-0000-7000-8000-000000000001\",\"turnSeq\":3,\"timestamp\":1796963645183,\"text\":\"STEER_NOW_99: change plan\"}"}
     < {"type":"message_start","message":{"role":"user","content":[{"type":"text","text":"STEER_NOW_99: change plan"}],"timestamp":1796963645183}}
     ```

### 6.4 `abort` During Streaming and Running `bash` (`bgj_d231ca3536d8`)

- **Stalled SSE stream**: `abort` closed the HTTP stream, emitted `message_end` with the partial text (`"PARTIAL_BEFORE_ABORT "`), `stopReason: "aborted"`, `errorMessage: "This operation was aborted"`, responded `success: true`, and emitted `agent_settled { aborted: true }`.
- **Running `bash` (`sleep 30`)**: `abort` killed the child process tree (`childPid: 10730`, `childAliveAfterAbort: false`), emitted `tool_execution_end { isError: true, result: "Command aborted", durationMs: 51 }`, responded `success: true`, and emitted `agent_settled { aborted: true }`.

---

## 7. Four-Dialect `models.json`, Usage/Cost, Images, and `--session` Persistence

Measured in `bgj_0c202f400068`, `bgj_04d9d21f6ee0`, and `bgj_562dd3250e7e`. Replay fixtures: [`rpc-4-dialects/`](../src/runner-go/testdata/pi/rpc-4-dialects/) and [`rpc-resume-and-crash-recovery/`](../src/runner-go/testdata/pi/rpc-resume-and-crash-recovery/).

### 7.1 Synthesized 4-Dialect `models.json` Wire Behavior (`bgj_0c202f400068`, `bgj_562dd3250e7e`)

All four dialects were configured in a single `PI_CODING_AGENT_DIR/models.json` with `contextWindow`, `maxTokens`, `cost`, `reasoning: true`, and `input: ["text", "image"]`, and exercised in one resident RPC process via `set_model` at `--thinking medium`:

| Orbit Dialect | Pi `api` Field | HTTP Endpoint & Auth Header | Reasoning / Max Tokens Wire Shape | Image Block Serialization (`bgj_562dd3250e7e`) |
| --- | --- | --- | --- | --- |
| Anthropic | `anthropic-messages` | `POST <baseUrl>/v1/messages?beta=true`, `x-api-key: <key>` | `thinking: { type: "enabled", budget_tokens: 7168, display: "summarized" }`, `max_tokens: 8192` | `{ type: "image", source: { type: "base64", media_type: "image/png", data } }` |
| OpenAI (Responses) | `openai-responses` | `POST <baseUrl>/responses`, `Authorization: Bearer <key>` | `reasoning: { effort: "medium", summary: "auto" }`, `max_output_tokens: 16384`, `prompt_cache_key` | `{ type: "input_image", image_url: "data:image/png;base64,..." }` |
| OpenAI-Compatible | `openai-completions` | `POST <baseUrl>/chat/completions`, `Authorization: Bearer <key>` | `reasoning_effort: "medium"`, `max_completion_tokens: 4096`, `stream_options` | `{ type: "image_url", image_url: { url: "data:image/png;base64,..." } }` |
| Gemini | `google-generative-ai` | `POST <baseUrl>/models/<id>:streamGenerateContent?alt=sse`, `x-goog-api-key: <key>` | `generationConfig: { maxOutputTokens: 8192, thinkingConfig: { includeThoughts: true, thinkingBudget: 8192 } }` | `{ inlineData: { mimeType: "image/png", data } }` |

**Note on base URL path conventions**: `anthropic-messages` appends `/v1/messages` to `baseUrl`, whereas `openai-responses`, `openai-completions`, and `google-generative-ai` expect the version segment (`/v1` or `/v1beta`) inside `baseUrl` and append `/responses`, `/chat/completions`, and `/models/<id>:streamGenerateContent` respectively.

**Note on image validation (`bgj_04d9d21f6ee0` vs `bgj_562dd3250e7e`)**: Pi runs every prompt image through `@silvia-odwyer/photon-node` WASM (`processImage` / `resizeImage`). Valid PNGs (`clankolas.png`, 718,740 base64 chars) forwarded cleanly on all 4 dialects. Malformed/corrupt PNG bytes that Photon cannot decode are silently replaced with text `[Image omitted: could not be resized below the inline image size limit.]` without failing the turn.

### 7.2 Normalized Usage & Cost Calculation (`bgj_0c202f400068`)

Pi normalizes every dialect's provider usage into a uniform `usage` object on `message_end` and computes USD `cost` locally from `models.json` per-million rates (`totalFromProvider: false`):

| Dialect | Mock Provider Usage Sent | Pi Normalized `usage` (`input` / `output` / `cacheRead` / `cacheWrite` / `reasoning` / `totalTokens`) | Computed `cost.total` |
| --- | --- | --- | ---: |
| `anthropic-messages` | `in=1000, out=50, cacheRead=200, cacheWrite=100` | `1000 / 50 / 200 / 100 / — / 1350` | `$0.004185` |
| `openai-responses` | `in=1200, out=60, cached=300, reasoning=10` | `900 / 60 / 300 / 0 / 10 / 1260` (subtracts `cached` from `input`) | `$0.002925` |
| `openai-completions` | `prompt=800, completion=40, cached=150` | `650 / 40 / 150 / 0 / 0 / 840` (subtracts `cached` from `input`) | `$0.0004125` |
| `google-generative-ai` | `prompt=900, candidates=30, cached=250, thoughts=12` | `650 / 42 / 250 / 0 / 12 / 930` (subtracts `cached` from `input`; adds `thoughts` into `output`) | `$0.00105375` |

### 7.3 `--session <path>` Resume, Cold-Move Portability, and Mid-Tool Crash Recovery (`bgj_0c202f400068`)

1. **Explicit `--session <path>` creation & cold-move portability**:
   - Creating a session with `--session /path/a/orbit-session-1.jsonl` persisted a single self-contained JSONL file with header `type: "session", version: 3` and UUIDv7 `sessionId`.
   - Copying **only** that `.jsonl` file into a brand-new `HOME`, brand-new `PI_CODING_AGENT_DIR`, and brand-new `cwd` (`cold-moved/moved-session.jsonl`) and launching with `--session <moved-path>` preserved the exact `sessionId`, restored `messageCount: 3`, and sent the full prior conversation to the provider (`COLD_MOVE_SAW_ALPHA_77`).
2. **Mid-tool `SIGKILL` crash recovery**:
   - Sending `SIGKILL` to Pi while a `bash` (`sleep 30`) tool call was in flight left the `.jsonl` file cleanly ending at the assistant `tool_use` entry (`session`, `model_change`, `thinking_level_change`, `message:system`, `message:user`, `message:assistant`, ..., `message:assistant`).
   - Reopening the crashed `.jsonl` file in a fresh Pi process succeeded with `reopenedMessageCount: 7`. On the next user prompt, Pi **automatically synthesized a `tool_result` with `is_error: true`** for the orphaned `tool_use` block before appending the new user message (`recoveryReqMessagesSummary`: `assistant[tool_use] → user[tool_result:err] → user[text]`), allowing the session to continue cleanly (`CRASH_RECOVERED_OK`).
   - **Runner cleanup note**: Because `SIGKILL` bypasses Pi's `SIGTERM` handler (`killTrackedDetachedChildren()`), Orbit's runner must still kill the process group/tree on hard kill (existing Orbit runner process-tree discipline).

---

## 8. Explicit Gaps & Deferred Verification

1. **macOS and Windows runtime execution**: Package/lockfile inspection verified that `@earendil-works/pi-coding-agent@1.9.1` ships prebuilt `.node` addons for darwin/win32 (`x64`/`arm64`) and pure WASM for Photon/QuickJS with zero native build steps, but live CLI execution in P0 ran on Linux x86_64 only. macOS (`sandbox-exec`) and Windows (`powershell` tool + `node dist/bundle/cli.js` launch) live verification belong to P3/P5.
2. **Live provider endpoints**: All P0 model turns ran against deterministic loopback HTTP servers covering all 4 dialects (`anthropic-messages`, `openai-responses`, `openai-completions`, `google-generative-ai`), verifying exact wire schemas, `cache_control` placement, and usage parsing. Live provider prompt-cache hit rates and live OAuth flows (`pi auth login`) belong to P5 live E2E verification.
3. **Real `orbit mcp` binary execution**: Probe 4 used a representative 148-tool stdio MCP server matching Orbit MCP's tool count and schema structure; live integration against the compiled `orbit mcp` binary belongs to P3/P5.
