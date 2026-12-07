# Grok Build runtime contract for the unified Linux CLI

Measured on 2026-12-07. The Linux measurements below apply to unified build **2.0.13**, revision **c886b8920efa**. Each `bgj_` reference in the unauthenticated and loopback sections identifies an Orbit job on the [P0 probe task](orbit-task:35AN8Y6iyPHNWSfV53EjZ); live-credential measurements in [Live authentication and provider verification](#live-authentication-and-provider-verification) cite Orbit jobs on the [P4 live verification task](orbit-task:35ANAbDbS1W53vwbm5Xu7). Wire excerpts preserve individual lines from those jobs. `>` means client to Grok and `<` means Grok to client. The P0 probe used a disposable Linux sandbox, a scratch cwd, synthetic API keys and a loopback Responses API server; P4 verified live OAuth sign-in, live xAI API key execution and authenticated logout against real endpoints.

## Installation and command surface

The sandbox downloaded the script, then ran `bash install-grok.sh`. The script chose the stable unified feed. Job `bgj_d19408c551f4` captured installation, version, digest and the complete output of `grok --help`, `grok agent --help`, `grok agent stdio --help`, `grok login --help` and `grok models --help`.

```
$ curl -fsSL https://x.ai/cli/unified/install.sh -o install-grok.sh
$ bash install-grok.sh
Installing Grok 2.0.13...
Grok 2.0.13 installed. Restart your terminal, then run 'grok', 'agent', or 'gork' to get started.
$ readlink -f /root/.local/bin/grok
/root/.grok/downloads/agent-host-2.0.13-linux-x86_64
$ sha256sum /root/.local/bin/grok
1f7bb5405f8f23ccaa306f0333b5f2320edbd36177f6954befb5236f6d59879d  /root/.local/bin/grok
$ /root/.local/bin/grok --version
grok 2.0.13 (c886b8920efa, public 1.0.104) [unified]
```

The shell installer constructs `https://x.ai/cli/unified/agent-host-2.0.13-<platform>`, checks its companion `.sha256`, and links the executable under `~/.local/bin`. macOS platform names are `macos-aarch64` and `macos-x86_64`. On Windows the entry point is `irm https://x.ai/cli/unified/install.ps1 | iex`. The PowerShell script selects a platform, installs a signed `agent-host-<version>-<platform>.exe` and installs the Windows payload including MinGit. These are installer-source observations. Only Linux was executed. Jobs `bgj_6b59db365105`, `bgj_a3d8752b2bbf`, `bgj_5abd3ebe01ad`.

Registry lookup `curl -fsSL https://registry.npmjs.org/@xai-official%2fgrok/latest` returned version `1.0.104`, Node `>=20`, bin `bin/grok`, postinstall `node bin/postinstall.js` and six version-matched optional native packages for Linux, Darwin and win32 on x64 and arm64. The wire captures use the shell installer. Job `bgj_6b59db365105`.

## Authentication and discovery

On a clean home, `grok models` exited 0 with “You are not authenticated.”, default model `default` and a single `default` entry. With `XAI_API_KEY=invalid-probe`, it printed “You are using XAI_API_KEY.” and listed `grok-4.6` (default) and `grok-4.5`. With only `GROK_CODE_XAI_API_KEY=invalid-probe`, it printed the same auth label but listed only `default` in that run. A successful model list is insufficient to verify the key. Job `bgj_38421b2d78b3`.

`grok login --help` describes `--device-auth` (alias `--device-code`) and `--oauth` for browser loopback. In the device run, stdout/stderr together showed “Open this URL in a browser to sign in:”, an HTTPS URL on `cursor.com/api/auth/login`, then “Waiting for the sign-in to finish...”. The harness timed out after 8 seconds (124). The sandbox had a `~/.grok/auth.json` containing an empty object after the interrupted challenge. Before sign-in, `grok whoami` returned “Not logged in” and `grok logout` returned “No cached session to log out of.”, both exit 0. Jobs `bgj_38421b2d78b3`, `bgj_bed5409dbf30`. No account token, successful account-backed turn or authenticated logout was measured.

## ACP initialization, model selection and persistence

Launch `grok agent stdio`. Send one JSON-RPC object per line. The unauthenticated handshake succeeded, advertised load and resume, and identified its sole auth method as `grok.com`, displayed as “Cursor”. New, load and resume each required auth. Exact no-key exchange from `bgj_84ed03aa6baa`:

```
> {"jsonrpc":"2.0","method":"initialize","params":{"protocolVersion":1,"clientCapabilities":{}},"id":1}
< {"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1,"agentCapabilities":{"loadSession":true,"promptCapabilities":{"image":true,"audio":false,"embeddedContext":true},"mcpCapabilities":{"http":true,"sse":true},"sessionCapabilities":{"list":{},"resume":{},"close":{}},"auth":{},"_meta":{"x.ai/fs_notify":true,"x.ai/capabilities":{"toolOverrides":{"x_keyword_search":false,"x_semantic_search":false,"x_user_search":false,"x_thread_fetch":false}},"x.ai/session/turns/list":true,"x.ai/hooks":{"blockingEvents":["pre_tool_use","stop","subagent_stop"],"decisions":["deny","block"],"stopSignals":["continue","stopReason","additionalContext"]}}},"authMethods":[{"id":"grok.com","name":"Cursor","description":"Sign in with Cursor"}],"_meta":{"currentWorkingDirectory":"/tmp/grok-work","agentVersion":"2.0.13","agentId":"32359600-f02b-56a3-8ebc-66443f5b364b","agentInstanceId":"a31c3f90-7c6e-408d-86dc-f56e35f34a72","hostname":"sandbox-8efa91d2-1ca7-4e7b-bce0-3c1d8d458f6f-run","metadata":null,"cancelRewind":true,"defaultAuthMethodId":null,"availableCommands":[{"name":"compact","description":"Compress conversation history to save context window","input":null},{"name":"always-approve","description":"Toggle always-approve mode (skip all permission prompts)","input":{"hint":"on|off"}},{"name":"context","description":"Show context window usage and session stats","input":null},{"name":"session-info","description":"Show session details (model, turns, context usage)","input":null},{"name":"feedback","description":"Send feedback about the current session","input":{"hint":"feedback text"}}],"sessionRecap":true,"voiceMode":true,"grokShell":false,"x.ai/mcp/sdk":false,"x.ai/pluginDirs":false,"mcpServers":[],"mcpApps":false,"feedbackTraceOffer":false,"commandMoves":true,"modelState":{"currentModelId":"default","availableModels":[{"modelId":"default","name":"Auto","_meta":{"agentType":"grok-build-plan"}}],"_meta":{"acceptsUnlistedModelIds":true}}}}}
> {"jsonrpc":"2.0","method":"session/new","params":{"cwd":"/tmp/grok-work","mcpServers":[],"_meta":{"probe":"p0"}},"id":2}
< {"jsonrpc":"2.0","id":2,"error":{"code":-32000,"message":"Authentication required","data":"no auth method id provided"}}
> {"jsonrpc":"2.0","method":"session/load","params":{"cwd":"/tmp/grok-work","mcpServers":[],"_meta":{"probe":"p0"},"sessionId":"00000000-0000-4000-8000-000000000000"},"id":3}
< {"jsonrpc":"2.0","id":3,"error":{"code":-32000,"message":"Authentication required","data":"no auth method id provided"}}
> {"jsonrpc":"2.0","method":"session/resume","params":{"cwd":"/tmp/grok-work","mcpServers":[],"_meta":{"probe":"p0"},"sessionId":"00000000-0000-4000-8000-000000000000"},"id":4}
< {"jsonrpc":"2.0","id":4,"error":{"code":-32000,"message":"Authentication required","data":"no auth method id provided"}}
```

Either synthetic key alone on the default route still produced the same three auth errors (`bgj_466cfe364fcc`). With `XAI_API_KEY=p0-invalid grok agent --model grok-4.6 --xai-api-base-url http://127.0.0.1:18734/v1 stdio`, new succeeded even with the endpoint closed. The three explicit authenticate calls below failed. A working loopback endpoint later served both key env variants and received requests for `/v1/models` and `/v1/responses` (jobs `bgj_9696d02e639f`, `bgj_40c591293f56`). Those measurements establish local model routing. They do not establish that a live xAI key was accepted by the provider.

Exact requests and replies for creation, config and missing session in `bgj_080490acbc1d`:

```
> {"jsonrpc":"2.0","method":"authenticate","params":{"methodId":"api-key"},"id":101}
< {"jsonrpc":"2.0","id":101,"error":{"code":-32602,"message":"Invalid params","data":"unsupported auth method: api-key"}}
> {"jsonrpc":"2.0","method":"authenticate","params":{"methodId":"xai"},"id":102}
< {"jsonrpc":"2.0","id":102,"error":{"code":-32602,"message":"Invalid params","data":"unsupported auth method: xai"}}
> {"jsonrpc":"2.0","method":"authenticate","params":{"methodId":"xai_api_key"},"id":103}
< {"jsonrpc":"2.0","id":103,"error":{"code":-32602,"message":"Invalid params","data":"unsupported auth method: xai_api_key"}}
> {"jsonrpc":"2.0","method":"session/new","params":{"cwd":"/tmp/grok-work","mcpServers":[],"_meta":{"probe":"p0"}},"id":2}
< {"jsonrpc":"2.0","id":2,"result":{"sessionId":"e918015d-b4d7-4625-8585-20b894c80ab3","modes":{"currentModeId":"default","availableModes":[{"id":"default","name":"Agent"},{"id":"plan","name":"Plan"},{"id":"ask","name":"Ask"}]},"models":{"currentModelId":"grok-4.6","availableModels":[{"modelId":"grok-4.6","name":"Grok 4.6","description":"SpaceXSI's latest frontier model","_meta":{"agentType":"grok-build-plan","totalContextTokens":500000,"supportsReasoningEffort":true,"reasoningEfforts":[{"id":"xhigh","value":"xhigh","label":"Extra High Effort","description":"Highest effort and reasoning level","default":false},{"id":"high","value":"high","label":"High Effort","description":"Higher implementation quality with extensive reasoning","default":true},{"id":"medium","value":"medium","label":"Medium Effort","description":"Balanced effort with standard implementation and testing","default":false},{"id":"low","value":"low","label":"Low Effort","description":"Quick, fast implementations","default":false}],"reasoningEffort":"high"}},{"modelId":"grok-4.5","name":"Grok 4.5","_meta":{"agentType":"grok-build-plan","totalContextTokens":500000,"supportsReasoningEffort":true,"reasoningEfforts":[{"id":"high","value":"high","label":"High Effort","description":"Highest implementation quality with extensive reasoning","default":true},{"id":"medium","value":"medium","label":"Medium Effort","description":"Balanced effort with standard implementation and testing","default":false},{"id":"low","value":"low","label":"Low Effort","description":"Quick, fast implementations","default":false}],"reasoningEffort":"high"}}],"_meta":{"acceptsUnlistedModelIds":true}},"configOptions":[{"id":"model","name":"Model","category":"model","type":"select","currentValue":"grok-4.6","options":[{"value":"grok-4.6","name":"Grok 4.6"},{"value":"grok-4.5","name":"Grok 4.5"}]},{"id":"reasoning_effort","name":"Reasoning Effort","category":"thought_level","type":"select","currentValue":"high","options":[{"value":"xhigh","name":"Extra High Effort","description":"Highest effort and reasoning level"},{"value":"high","name":"High Effort","description":"Higher implementation quality with extensive reasoning"},{"value":"medium","name":"Medium Effort","description":"Balanced effort with standard implementation and testing"},{"value":"low","name":"Low Effort","description":"Quick, fast implementations"}]}],"_meta":{"currentWorkingDirectory":"/tmp/grok-work","isGitRepo":false,"gitRoot":null,"showNonGitWarning":false,"feedbackEnabled":true,"x.ai/sessionConfig":{"options":[{"id":"grok-4.6","category":"model","label":"Grok 4.6","selected":true},{"id":"grok-4.5","category":"model","label":"Grok 4.5","selected":false}]},"x.ai/sessionDetail":{"sessionId":"e918015d-b4d7-4625-8585-20b894c80ab3","kind":"build","cwd":"/tmp/grok-work","currentModelId":"grok-4.6"},"codebaseIndexed":[],"x.ai/memoryNotesWritable":false}}}
< {"jsonrpc":"2.0","id":3,"error":{"code":-32603,"message":"Path not found.","data":{"detail":"No such file or directory (os error 2)","code":"FS_NOT_FOUND"}}}
< {"jsonrpc":"2.0","id":4,"error":{"code":-32603,"message":"Path not found.","data":{"detail":"No such file or directory (os error 2)","code":"FS_NOT_FOUND"}}}
> {"jsonrpc":"2.0","method":"session/set_config_option","params":{"sessionId":"e918015d-b4d7-4625-8585-20b894c80ab3","configId":"model","value":"missing-probe-model"},"id":20}
< {"jsonrpc":"2.0","id":20,"error":{"code":-32602,"message":"Invalid params","data":"Cannot use this model: missing-probe-model. Available models: grok-4.6, grok-4.5"}}
```

The successful new call included an absolute cwd, empty MCP list and an extra `_meta.probe` field. The successful loopback run also supplied an MCP descriptor `{"name":"probe","command":"/bin/true","args":[],"env":[]}` (`bgj_9216794727f5`). This exercises descriptor acceptance only. Model and effort options are session-specific. Read the returned `configOptions` before sending `session/set_config_option`. In the one-model loopback catalog, setting `reasoning_effort` returned “unknown config option: reasoning_effort”.

In the same live process, loading the known ID replayed both user messages with `params._meta.isReplay=true` before returning session settings. Resuming that ID returned settings directly with no intervening replay. A missing ID on the explicit model route produced `FS_NOT_FOUND` for both methods. Full exchanges with replies 3, 4, 30 and 31 are in `bgj_080490acbc1d`.

## Turns, steering, usage and compaction

Two back-to-back `session/prompt` requests produced distinct prompt IDs. The second appeared at queue position 0 while the first remained active. After `session/cancel` (a notification with no request ID), the first returned `cancelled` and the second became the running prompt. The pre-cancel queue notification distinguishes queuing from interrupting the current turn. Exact excerpts from `bgj_080490acbc1d`:

```
> {"jsonrpc":"2.0","method":"session/prompt","params":{"sessionId":"e918015d-b4d7-4625-8585-20b894c80ab3","prompt":[{"type":"text","text":"Reply OK"}]},"id":21}
> {"jsonrpc":"2.0","method":"session/prompt","params":{"sessionId":"e918015d-b4d7-4625-8585-20b894c80ab3","prompt":[{"type":"text","text":"Reply OK"}]},"id":22}
< {"jsonrpc":"2.0","method":"_x.ai/queue/changed","params":{"sessionId":"e918015d-b4d7-4625-8585-20b894c80ab3","entries":[{"id":"79104e75-2ae4-4db2-9081-7bf565e968c1","version":0,"kind":"prompt","text":"Reply OK","position":0}],"runningPromptId":"0902edd8-d8d2-4598-8a87-4ee7d10f383a","runningKind":"prompt"}}
> {"jsonrpc":"2.0","method":"session/cancel","params":{"sessionId":"e918015d-b4d7-4625-8585-20b894c80ab3"}}
< {"jsonrpc":"2.0","id":21,"result":{"stopReason":"cancelled","_meta":{"sessionId":"e918015d-b4d7-4625-8585-20b894c80ab3","requestId":"0902edd8-d8d2-4598-8a87-4ee7d10f383a","promptId":"0902edd8-d8d2-4598-8a87-4ee7d10f383a","totalTokens":0,"modelId":"grok-4.6","inputTokens":0,"outputTokens":0,"cachedReadTokens":0,"reasoningTokens":0,"usage":{"inputTokens":0,"outputTokens":0,"totalTokens":0,"cachedReadTokens":0,"cacheCreationTokens":0,"reasoningTokens":0,"modelCalls":0,"apiDurationMs":0,"numTurns":0},"cancellationCategory":"MidTurnAbort"}}}
< {"jsonrpc":"2.0","method":"_x.ai/queue/changed","params":{"sessionId":"e918015d-b4d7-4625-8585-20b894c80ab3","entries":[],"runningPromptId":"79104e75-2ae4-4db2-9081-7bf565e968c1","runningText":"Reply OK","runningKind":"prompt"}}
```

On a synthetic 12-input, 3-output token model response, the CLI emitted thought and text chunks and returned `end_turn` with token counters. A subsequent text prompt containing `/compact` produced two **private** `_x.ai/session_notification` events. The observed context window was 256000 and compaction preserved the count at 15. This was command-triggered compaction in a short session. Job `bgj_9216794727f5`:

```
< {"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"6ae2093a-9c70-4048-b53b-5cf7d410f239","update":{"sessionUpdate":"agent_thought_chunk","content":{"type":"text","text":"probe thought"}},"_meta":{"promptId":"11ecee4f-ab69-46d2-b0c4-bd857e252b74","turnStartMs":1796627917730}}}
< {"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"6ae2093a-9c70-4048-b53b-5cf7d410f239","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"OK"}},"_meta":{"promptId":"11ecee4f-ab69-46d2-b0c4-bd857e252b74","turnStartMs":1796627917730}}}
< {"jsonrpc":"2.0","id":10,"result":{"stopReason":"end_turn","_meta":{"sessionId":"6ae2093a-9c70-4048-b53b-5cf7d410f239","requestId":"11ecee4f-ab69-46d2-b0c4-bd857e252b74","promptId":"11ecee4f-ab69-46d2-b0c4-bd857e252b74","totalTokens":15,"modelId":"grok-4.6","inputTokens":12,"outputTokens":3,"cachedReadTokens":0,"reasoningTokens":0,"usage":{"inputTokens":12,"outputTokens":3,"totalTokens":15,"cachedReadTokens":0,"cacheCreationTokens":0,"reasoningTokens":0,"modelCalls":1,"apiDurationMs":29,"modelUsage":{"grok-4.6":{"inputTokens":12,"outputTokens":3,"totalTokens":15,"cachedReadTokens":0,"cacheCreationTokens":0,"reasoningTokens":0,"modelCalls":1,"apiDurationMs":29}},"numTurns":1}}}}
> {"jsonrpc":"2.0","method":"session/prompt","params":{"sessionId":"6ae2093a-9c70-4048-b53b-5cf7d410f239","prompt":[{"type":"text","text":"/compact"}]},"id":11}
< {"jsonrpc":"2.0","method":"_x.ai/session_notification","params":{"sessionId":"6ae2093a-9c70-4048-b53b-5cf7d410f239","update":{"sessionUpdate":"auto_compact_started","tokens_used":15,"context_window":256000,"percentage":0,"reason":"Compacting to fit the context window","no_estimate":true}}}
< {"jsonrpc":"2.0","method":"_x.ai/session_notification","params":{"sessionId":"6ae2093a-9c70-4048-b53b-5cf7d410f239","update":{"sessionUpdate":"auto_compact_completed","tokens_before":15,"tokens_after":15,"summary_preview":null}}}
< {"jsonrpc":"2.0","id":11,"result":{"stopReason":"end_turn","_meta":{"sessionId":"6ae2093a-9c70-4048-b53b-5cf7d410f239","requestId":"e8aab076-88e8-4901-9b6a-05fb7a07758d","promptId":"e8aab076-88e8-4901-9b6a-05fb7a07758d","totalTokens":0,"modelId":"grok-4.6"}}}
```

A synthetic TodoWrite produced the following plan notification after its tool call completed (`bgj_5afd21c34b4e`):

```
< {"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"0c11aff3-2253-466f-9d9e-1e6af323e20e","update":{"sessionUpdate":"plan","entries":[{"content":"Verify probe","priority":"medium","status":"in_progress"}]},"_meta":{"promptId":"df9fe159-c7db-498b-b95b-9ea560ab6448","turnStartMs":1796628033212}}}
```

## Permission behavior

ACP session mode IDs were `default`, `plan` and `ask`. Selecting `default` emitted `current_mode_update`. Passing the CLI permission names to `session/set_mode` produced these errors (`bgj_080490acbc1d`):

```
< {"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"e918015d-b4d7-4625-8585-20b894c80ab3","update":{"sessionUpdate":"current_mode_update","currentModeId":"default"}}}
< {"jsonrpc":"2.0","id":11,"error":{"code":-32602,"message":"Invalid params","data":"unknown mode id: acceptEdits"}}
< {"jsonrpc":"2.0","id":12,"error":{"code":-32602,"message":"Invalid params","data":"unknown mode id: auto"}}
< {"jsonrpc":"2.0","id":13,"error":{"code":-32602,"message":"Invalid params","data":"unknown mode id: dontAsk"}}
< {"jsonrpc":"2.0","id":14,"error":{"code":-32602,"message":"Invalid params","data":"unknown mode id: bypassPermissions"}}
```

Each row below requested one Write to `/tmp/grok-work/probe.txt`. The ACP client answered each permission request with `{"outcome":{"outcome":"cancelled"}}` in the result. Exact option placement matters. Jobs `bgj_ae1ab8f83b4d`, `bgj_a3d8752b2bbf`, `bgj_9696d02e639f`.

| Launch options | Permission requests | Turn result |
| --- | ---: | --- |
| `--permission-mode default agent … stdio` | 1 | cancelled |
| `--permission-mode acceptEdits agent … stdio` | 0 | end_turn |
| `--permission-mode auto agent … stdio` | 0 | end_turn |
| `--permission-mode dontAsk agent … stdio` | 1 | cancelled |
| `--permission-mode bypassPermissions agent … stdio` | 0 | end_turn |
| `--always-approve agent … stdio` | 1 | cancelled |
| `agent --always-approve … stdio` | 0 | end_turn |

The edit generated `tool_call` followed by diff-bearing `tool_call_update`. The default-mode cancellation marked the tool failed with `toolNotRun:"cancelled"` and the turn with `PermissionCancelled`. Job `bgj_ae1ab8f83b4d` contains the full default-mode request; this is its `params.options` field:

```
[{"optionId":"allow-edits-session","name":"Yes, allow edits in grok-work/ and memory for this session","kind":"allow_always"},{"optionId":"allow-once","name":"Yes","kind":"allow_once"},{"optionId":"reject-once","name":"No, and tell Grok what to do differently","kind":"reject_once"}]
```

Root options `--no-plan` and `--no-auto-update` both accepted `agent stdio </dev/null` and exited 0. This establishes parsing and startup only. Help explicitly describes `--no-plan`; the short root help omitted `--no-auto-update`. Jobs `bgj_bed5409dbf30`, `bgj_d19408c551f4`.

## Config overlays

The test file `/tmp/effort.toml` contained `[models]` and `default_reasoning_effort="medium"`. The inline environment value was `GROK_CONFIG='{"models":{"default_reasoning_effort":"low"}}'`. With only `GROK_CONFIG_PATH=/tmp/effort.toml`, `session/new` selected medium. The inline value selected low. Inspect reported the inline source when both were set. A top-level `default_model` input instead yielded an ignored overlay. Jobs `bgj_3a9f71904baf`, `bgj_5afd21c34b4e`.

## Error classification

Use the JSON-RPC code together with structured data and the request phase. A missing login on session creation was -32000. An unavailable model selection was -32602. Missing persisted sessions and upstream HTTP failures can both use -32603, with different data. A controlled HTTP 429 produced retry notifications before the prompt error -32003. Exact terminal replies for synthetic HTTP 401, 429 and 404 from `bgj_23f226712c00`:

```
< {"jsonrpc":"2.0","id":10,"error":{"code":-32603,"message":"Internal error","data":{"message":"Unauthorized (401) from http://127.0.0.1:19401/v1/responses: P0 controlled upstream failure\n\n  Model:     grok-4.6\n  Auth:      ApiKey\n  Version:   2.0.13\n  Available: grok-4.6","http_status":401}}}
< {"jsonrpc":"2.0","id":10,"error":{"code":-32003,"message":"Rate limited","data":"API error (status 429 Too Many Requests): P0 controlled upstream failure"}}
< {"jsonrpc":"2.0","id":10,"error":{"code":-32603,"message":"Internal error","data":{"message":"API error (status 404 Not Found): P0 controlled upstream failure\n\nNo API is stated for \"grok-4.6\", so its requests go to the Responses API. If this endpoint serves only Chat Completions, set api_backend = \"chat_completions\" under [model.\"grok-4.6\"] in config.toml, then start Grok again.","http_status":404}}}
```

## Account, config selection and edit approval transcripts

Plain `grok login` also printed the cursor.com sign-in URL and waited. After a six-second timeout, logout exited 0 and the auth file still existed (job `bgj_a350f98560c9`).

With the two-model catalog, changing the model to grok-4.5 and effort to low succeeded. Each response contained the revised options. Selecting plan returned an empty result. The last two lines below show the full server-initiated edit permission exchange from the default-mode test. Job `bgj_61ae7acc1c5d` extracted these lines from the original captures.

```
> {"jsonrpc":"2.0","method":"session/set_config_option","params":{"sessionId":"b4ac6821-7842-4d29-bb40-12270b24d917","configId":"model","value":"grok-4.5"},"id":20}
< {"jsonrpc":"2.0","id":20,"result":{"configOptions":[{"id":"model","name":"Model","category":"model","type":"select","currentValue":"grok-4.5","options":[{"value":"grok-4.6","name":"Grok 4.6"},{"value":"grok-4.5","name":"Grok 4.5"}]},{"id":"reasoning_effort","name":"Reasoning Effort","category":"thought_level","type":"select","currentValue":"high","options":[{"value":"high","name":"High Effort","description":"Highest implementation quality with extensive reasoning"},{"value":"medium","name":"Medium Effort","description":"Balanced effort with standard implementation and testing"},{"value":"low","name":"Low Effort","description":"Quick, fast implementations"}]}]}}
> {"jsonrpc":"2.0","method":"session/set_config_option","params":{"sessionId":"b4ac6821-7842-4d29-bb40-12270b24d917","configId":"reasoning_effort","value":"low"},"id":21}
< {"jsonrpc":"2.0","id":21,"result":{"configOptions":[{"id":"model","name":"Model","category":"model","type":"select","currentValue":"grok-4.5","options":[{"value":"grok-4.6","name":"Grok 4.6"},{"value":"grok-4.5","name":"Grok 4.5"}]},{"id":"reasoning_effort","name":"Reasoning Effort","category":"thought_level","type":"select","currentValue":"low","options":[{"value":"high","name":"High Effort","description":"Highest implementation quality with extensive reasoning"},{"value":"medium","name":"Medium Effort","description":"Balanced effort with standard implementation and testing"},{"value":"low","name":"Low Effort","description":"Quick, fast implementations"}]}]}}
> {"jsonrpc":"2.0","method":"session/set_mode","params":{"sessionId":"b4ac6821-7842-4d29-bb40-12270b24d917","modeId":"plan"},"id":23}
< {"jsonrpc":"2.0","id":23,"result":{}}
< {"jsonrpc":"2.0","id":0,"method":"session/request_permission","params":{"sessionId":"cb42d48f-f85e-45bb-b623-0b71ed102d03","toolCall":{"toolCallId":"call_p0","kind":"edit","title":"Write `/tmp/grok-work/probe.txt`","rawInput":{"variant":"Write","file_path":"/tmp/grok-work/probe.txt","content":"ok"},"_meta":{"x.ai/tool":{"version":1,"name":"write","kind":"write","namespace":"grok_build","label":"Write","read_only":false,"input":{"path":"/tmp/grok-work/probe.txt"}},"x.ai/requestingSessionId":"cb42d48f-f85e-45bb-b623-0b71ed102d03"}},"options":[{"optionId":"allow-edits-session","name":"Yes, allow edits in grok-work/ and memory for this session","kind":"allow_always"},{"optionId":"allow-once","name":"Yes","kind":"allow_once"},{"optionId":"reject-once","name":"No, and tell Grok what to do differently","kind":"reject_once"}],"_meta":{"approvalId":"7e60e6e6-3f56-4246-9b56-72665c6e0f00:host:1"}}}
> {"jsonrpc": "2.0", "id": 0, "result": {"outcome": {"outcome": "cancelled"}}}
```

## Automatic compaction

The loopback server reported 253000 input and 3 output tokens on an ordinary turn. A second ordinary prompt triggered automatic compaction at a reported 99% of a 256000-token window. This measures one trigger point. The minimum trigger threshold remains unknown. Job `bgj_e32c9bfb9347` captured both prompt results and the following notifications.

```
< {"jsonrpc":"2.0","method":"_x.ai/session_notification","params":{"sessionId":"5bb8c19f-5857-47b0-9776-6de310a02971","update":{"sessionUpdate":"auto_compact_started","tokens_used":253019,"context_window":256000,"percentage":99,"reason":"Context window 99% full"}}}
< {"jsonrpc":"2.0","method":"_x.ai/session_notification","params":{"sessionId":"5bb8c19f-5857-47b0-9776-6de310a02971","update":{"sessionUpdate":"auto_compact_completed","tokens_before":253019,"tokens_after":253003,"summary_preview":null}}}
```

## Live authentication and provider verification

Verified on the same Linux unified binary (`grok 2.0.13`, sha256 `1f7bb5405f8f23ccaa306f0333b5f2320edbd36177f6954befb5236f6d59879d`, job `bgj_288fec6dd7d6`) on [P4](orbit-task:35ANAbDbS1W53vwbm5Xu7):

### OAuth sign-in, persisted credentials and logout

1. **Completed `grok login --device-auth`** (job `bgj_57602d54331a`): after completing the browser sign-in flow on `cursor.com/api/auth/login`, the CLI printed `✓ Signed in` and exited 0.
2. **Persisted `~/.grok/auth.json` and authenticated CLI inspection** (job `bgj_490a03f39708`):
   - `~/.grok/auth.json` was written with mode `0600` under top-level key `"cursor::session"` containing fields `key` (JWT), `auth_mode` (`"oidc"`), `create_time`, `user_id`, `email`, `coding_data_retention_opt_out`, `refresh_token` (JWT), `expires_at` and `oidc_issuer`.
   - `grok whoami` exited 0 and printed `✓ Logged in as <email>`.
   - `grok models` exited 0, printed `You are logged in with cursor.com.` and `Default model: grok-4.7`, and listed 56 models (`default`, `grok-4.7`, `grok-4.6`, `grok-4.5`, plus third-party models).
3. **Live OAuth ACP turn** (job `bgj_322f2d8b465f`):
   - `initialize` returned `authMethods: [{"id":"cached_token","name":"cached_token","description":"Cached token from ~/.grok/auth.json"},{"id":"grok.com","name":"Cursor","description":"Sign in with Cursor"}]`, `_meta.defaultAuthMethodId: "cached_token"`, and 56 models (`currentModelId: "grok-4.7"`).
   - `session/new` succeeded without calling `authenticate`, returning modes `default`/`plan`/`ask`, `grok-4.7` and `grok-4.6` with `totalContextTokens: 256000` and `reasoningEfforts: ["low","medium","high","xhigh"]`, and `configOptions` `model`, `reasoning_effort` and `fast`.
   - `session/prompt` completed live (`stopReason: "end_turn"`) with `agent_thought_chunk`, `agent_message_chunk`, `_x.ai/session_notification` (`turn_completed`), `_x.ai/session/prompt_complete` and real token usage (`inputTokens: 16279`, `outputTokens: 50`, `cachedReadTokens: 2560`, `reasoningTokens: 44`).
4. **Authenticated `grok logout`** (job `bgj_a9ababfdf364`):
   - `grok logout` printed `Logged out` and exited 0.
   - `~/.grok/auth.json` remained on disk with mode `0600` (2 bytes), rewritten to `{}` rather than unlinked.
   - Subsequent `grok whoami` exited 0 with `Not logged in`, and `orbit doctor` reported `⚠ not signed in`.

### Live `XAI_API_KEY` execution and `GROK_HOME` auth precedence

1. **Live `XAI_API_KEY` CLI and ACP turn** (job `bgj_d77beb65c4a4`, clean `HOME`/`GROK_HOME`, `https://api.x.ai/v1`):
   - `grok whoami` still returned `Not logged in` (exit 0) because it checks OAuth session files only.
   - `grok models` printed `You are using XAI_API_KEY.` and `Default model: grok-4.6`, listing 12 live xAI models (`grok-4.20-*`, `grok-4.3`, `grok-4.5`, `grok-4.6`, `grok-4.7`, `grok-imagine-*`).
   - ACP `initialize` returned `authMethods: [{"id":"xai.api_key",...},{"id":"grok.com",...}]` and `_meta.defaultAuthMethodId: "xai.api_key"`.
   - `session/new` succeeded without `authenticate`, emitted `_x.ai/models/update`, reported 500k context for `grok-4.5`/`grok-4.6`/`grok-4.7` (1M for `grok-4.3`/`grok-4.20-*`) and `configOptions` `model` and `reasoning_effort`.
   - `session/prompt` completed live against `https://api.x.ai/v1` (`stopReason: "end_turn"`, `inputTokens: 21220`, `outputTokens: 53`, `cachedReadTokens: 2560`, `apiDurationMs: 2029`).
2. **Auth precedence and `GROK_HOME` isolation** (jobs `bgj_6fc10c757dd7`, `bgj_51ce095d7112`):
   - When an active OAuth `$GROK_HOME/auth.json` (default `~/.grok/auth.json`) exists alongside `XAI_API_KEY` and `--xai-api-base-url`, `grok` prefers `cached_token` over `XAI_API_KEY` — even when `XAI_API_KEY` is invalid, ACP `initialize` selects `defaultAuthMethodId: "cached_token"` and serves the turn through the OAuth account.
   - Setting `GROK_HOME` to a clean directory without `auth.json` cleanly enforces `XAI_API_KEY` auth without modifying `HOME`: an invalid key returns `defaultAuthMethodId: null` and `session/new` fails with `-32000 Authentication required` (`no auth method id provided`), while a valid key selects `defaultAuthMethodId: "xai.api_key"` and succeeds live.
3. **Full-stack Orbit live E2E** (job `bgj_da741b73637c`): verified new Grok Build session creation and live prompt turn, `Write` tool permission approval in `default` mode, `session/resume` across a runner process restart, mid-turn `session/cancel` plus follow-up recovery turn, `/compact` normalized compaction events (`system/status` + `system/compact_boundary` + assistant settlement), invalid-key structured error reporting with zero secret leakage under `GROK_HOME` isolation, and a live `XAI_API_KEY`-backed Orbit provider turn.

## Open verification

Persisted OAuth credentials (`~/.grok/auth.json`), authenticated `grok whoami`/`grok logout`, and live service-backed turns (both OAuth account and `XAI_API_KEY`) are now verified on Linux (`grok 2.0.13`, [P4](orbit-task:35ANAbDbS1W53vwbm5Xu7)). Real quota exhaustion, non-Linux operating systems (macOS/Windows) and execution of the npm wrapper distribution remain outside the executed measurements.
