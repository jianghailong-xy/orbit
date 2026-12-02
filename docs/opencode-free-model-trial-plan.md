# OpenCode free models as a first-run trial — findings and plan

Status: proposal, 2026-12-02. Nothing here is built. The decisions at the end are the owner's.
Boards: `docs/mocks/free-model-trial/` (01 the one-tap card, 02 the OpenCode approval process). Draft approval
request: `docs/opencode-free-model-approval-request.md`.

## The question

A new user who has no engine signed in and no model key cannot run anything today:

- a project with no history starts on Claude Code's own sign-in (`DEFAULT_AGENT_PROVIDER`,
  `src/apiserver/src/workspaces/workspace-provider.ts:58`), which is refused when Claude is signed out;
- a Cloud runner never reaches READY: only a signed-in Claude, Codex, Kimi, Antigravity or Cursor, or one of
  the owner's own keys, counts as model supply (`MANAGED_SUPPLY_RUNTIMES`,
  `src/apiserver/src/managed-runners/managed-runner-supply.ts:24`). OpenCode is in the Cloud image
  (1.19.6) but is deliberately not counted, so the owner sees `MODEL_UNAVAILABLE`.

OpenCode ships free models that need no key. Should they fill this gap?

## What was tested (2026-12-02, OpenCode 1.19.6, this host)

Every probe ran in a fresh `HOME`/`XDG_*` with no provider key in the environment, `--pure`, so only what
OpenCode offers keyless was reachable.

**Catalogue.** `opencode --pure models --verbose` lists 12 models at cost 0, all `opencode/*`, all with tool
calling.

**Agentic probe.** Each model got one task through `opencode run --auto -m <model>`: read `calc.py`, fix
`add()` (it subtracted), write `ok.txt` containing `DONE`. Six ran in parallel, so the times are under load
and only comparable to each other. Failures were retried once.

| Model | Works | Time | Context | Data policy (OpenCode Zen docs) |
|---|---|---|---|---|
| `deepseek-v4.1-flash-free` | yes | 82 s | 200k | zero retention, no training |
| `hy4-flash-free` | yes | 172 s | 1M | zero retention, no training |
| `mimo-v2.6-flash-free` | yes | 199 s | 200k | not stated |
| `big-pickle` | yes | 78 s | 200k | may be used to improve the model |
| `iceman-free` | yes (timed out at 300 s once, 53 s on retry) | 53 s | 262k | retained, used to improve the model |
| `flint-40b-free` | yes (one malformed tool call, recovered) | 128 s | 262k | may be used to improve the model; retained 30 days |
| `nemotron-3.5-lightning-free` | yes | 57 s | 262k | trial only, logged; "do not submit personal or confidential data"; NVIDIA trial terms |
| `nemotron-3.5-super-vl-free` | yes | 56 s | 1M | same as above |
| `glm-5.3-flash-free` | no — "Model is unavailable", then "Unexpected server error" | — | 200k | not on the docs' free list |
| `longcat-2.5-free` | no — "Unexpected server error", twice | — | 1M | not on the docs' free list |
| `beam-free` | no — "Model beam-free has been deprecated." | — | 1M | — |
| `inkling-2-small-free` | no — "Model inkling-2-small-free has been deprecated." | — | 1M | — |

The docs also list Tidepool Alpha Free, Seaglass Alpha Free and Jev 1.13 Free, which this CLI version does
not offer. Each free model is "free for a limited time", with no end dates.

**OpenCode's own default.** With no `--model`, a keyless OpenCode picks `opencode/big-pickle` (its log:
`providerID=opencode modelID=big-pickle`). That is what an Orbit session on OpenCode with a blank model
runs today (`DEFAULT_MODEL_BY_PROVIDER[OPENCODE] = ''`, `src/shared/src/models.ts:15`) — the one whose
prompts may train the model.

## What the terms say

OpenCode's Terms of Service (version of 2026-11-25), as read on 2026-12-02:

- "You will only use the Services for your own internal use", not "on behalf of or for the benefit of any
  third party";
- reselling, sublicensing "or otherwise making the Services available to any third party" is barred
  "except as expressly approved by OpenCode in writing" — this sentence is new in that version;
- no multiple accounts "to circumvent usage limits"; request-rate limits "may change at any time"; no
  "unreasonable load on the Services' infrastructure".

Read against Orbit:

- **A user's own runner** runs the user's own OpenCode install for the user. That is the user's own use.
- **Orbit Cloud** runs OpenCode on Orbit's machines, from Orbit's egress, for every Cloud user. That reads
  as Orbit making the Service available to third parties, which needs OpenCode's written approval. It would
  also concentrate every trial user on a few IPs, under limits OpenCode can change at will.

This is a reading, not legal advice; the Cloud question is for OpenCode to answer.

## Recommendation

Yes as an explicit trial on the user's own runner; not on Cloud until OpenCode approves it in writing; never
silently.

1. **Trial list = zero-retention models that work:** DeepSeek V4.1 Flash Free (default) and Hy4 flash Free.
   MiMo joins once its policy is confirmed. Models that train on or log prompts (Big Pickle, Iceman, Flint,
   both Nemotrons) stay selectable in the picker, labelled with their policy, but are never chosen for the
   user — their code would otherwise feed someone's training set without their saying so.
2. **Pin the model.** A trial session names `opencode/deepseek-v4.1-flash-free` explicitly. A blank model
   lets OpenCode choose Big Pickle.
3. **Ask once, in the conversation.** When the machine has OpenCode and nothing else, the first send shows a
   card: "Try it now with a free model — DeepSeek V4.1 Flash, through OpenCode. Your messages and code go to
   OpenCode and DeepSeek; they keep nothing and train on nothing." Buttons: **Use the free model** and
   **Connect your own**. One tap, then the message runs.
4. **Say it on the session.** The session's model pill reads "DeepSeek V4.1 Flash · Free trial", so weaker
   results are attributed correctly.
5. **Don't let the trial become the default.** Once the owner has a signed-in engine or a key, the next new
   session starts there, not on the trial. Today the default is the last person-opened session's provider,
   so a trial session must be skipped by that read, or a connected credential must outrank it.
6. **Fail over cleanly.** "has been deprecated", "Model is unavailable" and "Unexpected server error" end a
   turn today with OpenCode's raw text. In a trial they should end with one line ("The free model is
   unavailable right now") and offer the next model on the trial list.
7. **Picker hygiene (needed anyway).** The runner's catalogue (`fetchOpenCodeModelCatalog`,
   `src/runner-go/opencode_models.go`) passes OpenCode's list through as is, so pickers already offer
   `beam-free` and `inkling-2-small-free`, which fail at once. Free models should carry a "Free" tag and
   their data policy, and the dead ones should drop out. The trial list and the policy labels belong on
   the server, so a free model coming or going needs no runner or client release.

**Cloud, until OpenCode answers:** keep `MODEL_UNAVAILABLE`, but make that empty state name the two ways out
(sign in an engine, or connect a key) instead of a dead end. If a Cloud trial matters before OpenCode
answers, the alternative is a trial on a key Orbit pays for, with a per-account cap — a cost decision.

## Order of work (after the decisions below)

1. Boards under `docs/mocks/free-model-trial/`: the first-send card, the trial pill, the failover line, the
   picker's Free tag and policy label, the Cloud empty state; web first, iPhone hand-drawn.
2. Server: trial list and policy labels; the "nothing to run on" check that decides when the card shows;
   trial sessions excluded from the project default; session create pinning the trial model.
3. Runner: drop catalogue entries OpenCode reports deprecated; map the three failure texts to one code.
4. Web, then iOS/macOS, then Android.
5. Re-run the probe in this document before release; the free list changes between OpenCode versions.

## Decisions for the owner

1. **Trial list:** zero-retention only (recommended), or any working free model?
2. **Cloud:** ask OpenCode for written approval (recommended, and keep Cloud as it is meanwhile); fund a
   trial key; or no trial on Cloud at all?
3. **Ask or just run:** a one-tap card on first send (recommended), or start on the free model with only a
   label?
4. **Default afterwards:** a connected credential always outranks a trial (recommended), or trial sessions
   count like any other?

## Built: trial session create and consent (2026-12-03)

**Consent is a column, `user.free_model_trial_consented_at`** (migration 2144), not a key in `user.preferences`.
It records an acceptance, not a setting: preferences are shallow-merged from `PATCH /users/me/preferences` and from
settings cards, and nothing that writes them may erase or forge it. The column is set once, by the trial create that
carries `freeTrialConsent: true`, with a conditional UPDATE (`… WHERE free_model_trial_consented_at IS NULL`) in the
transaction that inserts the session, so the first acceptance's time is kept and a refused create records nothing.
Nothing clears it. An access token cannot send `freeTrialConsent` (it is the owner's own decision, as a permission mode
is).

**Session create** (`POST /api/sessions` and every door that hands `SessionsService.create` its request, a session that
makes its workspace included) takes:

- `freeTrial: true`: the session runs on engine `opencode`, provider `opencode` (built-in) and `session.free_trial`
  true (migration 2144). `engine` and `provider`, when named, have to be `opencode`;
- `model`: one of `OPENCODE_FREE_MODELS`; omitted is `opencode/deepseek-v4.1-flash-free`, so the model is never blank;
- `freeTrialConsent: true`: the card's press.

It refuses with nothing written (`FreeTrialCreateRefusal` in `@orbit/shared`):

| Code | Status | When |
| --- | --- | --- |
| `FREE_MODEL_NOT_OFFERED` | 400 | `model` is not on the free list |
| `FREE_TRIAL_NOT_ELIGIBLE` | 409 | `freeModelTrialEligibility` says no; `reason` carries why |
| `FREE_TRIAL_CONSENT_REQUIRED` | 409 | the account has not accepted the trial and the request does not accept it |

**A workspace credential is a real model.** An engine credential typed into the target workspace's environment
(whatever `bringsOwnEnvCredential` reads for any login engine: `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`,
`KIMI_MODEL_NAME` with `KIMI_MODEL_API_KEY`, `GEMINI_API_KEY`, `CURSOR_API_KEY` and the rest of its list) makes the
answer `WORKSPACE_CREDENTIAL`. It is checked after the owner's own reasons and before the runner's. `GET
/api/free-model-trial` takes an optional `workspaceId`; given one, the answer is about that workspace, and `runnerId`
may be left out. It also answers `consented`, so the web can skip the card for an account that has accepted already.

`session.free_trial` is on the create answer and on `GET /api/sessions/:id`, which read the whole row. The session list
does not carry it yet.

## Built: the failure line (2026-12-03)

**Runner** (`src/runner-go/opencode_free_models.go`): when a turn on a free model (`opencode/*-free` or
`opencode/big-pickle`) ends on an `error` event saying "has been deprecated", "Model is unavailable" or "Unexpected
server error", the turn's `error` event carries `code: FREE_MODEL_UNAVAILABLE` and `model` beside OpenCode's
`message`. Any other model's identical error is left as it was. The turn still fails with OpenCode's words as its
result. The three recorded lines are `src/runner-go/testdata/opencode/free-model-failures.jsonl`; on the day they were
recorded `longcat-2.5-free` answered "has been deprecated" too.

**Web:** that event is drawn as "The free model is unavailable right now.", OpenCode's words in its tooltip, with
**Try <next label>** on the latest one: the last message goes out again on the next model in `OPENCODE_FREE_MODELS`
(the default for a model the list no longer holds; no offer after the last), through the resume or config door, so the
session keeps its free-trial marker.
