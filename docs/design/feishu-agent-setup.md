# Agent-First Feishu Setup & Configuration: Design Proposal

> **Status:** Approved by the owner on 2026-12-09 (all six recommendations in §11: D1 A, D2 B, D3 A, D4 B, D5 A, D6 A), after technical review by Gemini 4 Carbon on 2026-12-08. Implementation of v1 in progress.
> **Visual reference:** Mirrors Orbit's `Add a machine` pattern (`src/web/src/components/RunnerRegisterGuide.tsx`, `src/web/public/runner-setup.md`) and extends `docs/settings-from-conversation-design.md` (`SETTINGS_CHANGE`) and `docs/design/owner-request-change.md` (`CHANGE`) to Integrations.

## 0. Summary

Configuring Feishu today (`Settings → Integrations → Feishu`) forces a person to bounce back and forth across six manual steps between the Feishu/Lark Developer Console and Orbit: creating a custom app, adding 6 exact permission scopes, entering credentials in Orbit *first* so Orbit opens a WebSocket long connection, waiting for the green connection indicator, returning to the Feishu Console to flip Events & Callbacks to Long Connection and subscribe to specific events/callbacks, publishing a version, and finally generating a one-time owner code in Orbit and DMing it to the bot. Once connected, Feishu is also completely invisible to agents: every `/integrations/feishu` route is `@PatForbidden('ACCOUNT')` or `OWNER_INTERACTIVE`, so an agent cannot diagnose why an owner's name failed to load, why a group stopped replying (`BOT_REMOVED`), or propose routine preference tweaks.

**Recommendation.** Bring Orbit's proven **`Add a machine` Agent-First pattern** to Integrations, starting with Feishu, in two clean phases:

1. **v1 — Day-1 Agent-First Setup (zero new MCP tools, zero new `OwnerRequest` kind, zero secret exposure to agents):**
   - Put **`Set up with an agent`** at the top of the Feishu page: a copyable prompt for any local agent pointing to `https://<origin>/feishu-setup.md`, plus a one-click **`Set up with Orbit agent`** CTA *when* the account has a ready Orbit Cloud managed runner with Cloud Browser enabled. Collapse the manual form and 5-step guide below `— or —`, followed by a **live 4-step progress tracker** and **`Having trouble?`** link.
   - Add a **secret-free device-code setup handoff (`feishu_setup_session`)** modeled on `runner` device enrollment (`POST /runner/device/start` → `/enroll?code=…`) and `pat-device-login` (`POST /access-tokens/device/start` → `/cli-login?code=…`): an agent stages only `{ platform, appId }` via `POST /api/integrations/feishu/setup-sessions` (zero Orbit credentials, zero outbound Feishu network I/O, zero `App Secret` ever touching chat, browser snapshots, `run_event`, or LLM vendor logs).
   - The agent receives an approval URL (`https://<origin>/settings/integrations/feishu?setup=XXXXX-XXXXX`) + a scoped read-only `pollToken`. Inside Orbit sessions, the agent hands the link over via existing `request_owner_action(kind: "MANUAL_STEP")`; local agents print or open it directly.
   - The signed-in owner opens the approval card (`OWNER_INTERACTIVE`, no acting session), verifies the `userCode`, `requesterIp`, `platform`, `appId`, and signed-in account, pastes **`App Secret`** once into the masked field, and clicks **Approve & connect**. Orbit validates and saves via `FeishuAppService.connect` and immediately wakes `FeishuLinkService.reconcile()`.
   - The agent's read-only poll sees `connectedReplicas >= 1` within ~1–2s and finishes Feishu Console Step 4 (Long Connection + events/callbacks) and Publish automatically — eliminating manual tab ping-pong. The owner then clicks **`Generate owner code`** inside Step 4 of the live stepper (never auto-fired on render, never shown to the agent) and DMs the code to the bot; the agent verifies `{ ownerBound: true, ownerNameReadable: true }`.
   - In the same v1 slice, harden `FeishuLinkService` so `bot_name` is retried when `NULL` (since pre-publish apps often fail `bot/v3/info`), and harden `RunnerOwnerRequestsController` to refuse non-owner Feishu sessions and `ORBIT_GUEST` sessions across `/runner/settings*`.
2. **v2 — Day-2 Self-Healing & Conversational Config:**
   - Add inline **`Fix with an agent`** buttons on degraded Feishu banners (missing `contact:user.base:readonly` scope, `secretUnreadable`, `connectedReplicas === 0`, `BOT_REMOVED` groups), matching `MachineSettingsPage` (`src/web/src/lib/agentFix.ts`).
   - Add read + proposal tools **`feishu_get`**, **`feishu_propose`**, and **`feishu_test`** (avoiding the existing `integration_*` Project Integration Line tool prefix) using Orbit's server-held `OwnerRequest` card model, keeping access-widening and permanent `removeApp` strictly owner-UI-only (`orbit-settings:` deep-links) and refusing all non-owner/guest sessions (including spawned descendants).

**Six decisions, ruled by the owner on 2026-12-09 (§11): all six as recommended.**

1. **D1 (Day-1 entry point):** Show one-click **Set up with Orbit agent** *only* when an Orbit Cloud managed runner with Cloud Browser enabled + ready workspace/engine exists, otherwise **Copy prompt** alone (recommended).
2. **D2 (App Secret entry):** **Secret-free staging only** — agent stages `{ platform, appId }`, owner always pastes `App Secret` once on the Orbit `OWNER_INTERACTIVE` approval card (recommended; eliminates secret leakage into `run_event`, transcripts, share links, and LLM vendor logs).
3. **D3 (Day-2 access-widening policy):** Strict parity with Tier 3 in `settings_propose` — refuse widening `SETTING_OWNER_ONLY` with `orbit-settings:` deep-link cards (recommended).
4. **D4 (Day-2 MCP tool namespace):** Dedicated **`feishu_get` / `feishu_propose` / `feishu_test`** (recommended; `integration_*` is already taken by Project Integration Line tools).
5. **D5 (Replacing an existing app via `?setup=`):** Require an explicit confirmation check (or typed app ID) when `?setup=` would replace a different `appId`, because replacement `ON DELETE CASCADE`-deletes every group route, allowed-sender list, and thread history (recommended).
6. **D6 (No new `OwnerRequest` kind or Day-1 MCP tools in v1):** Reuse plain `curl` / optional `orbit feishu setup` + existing `MANUAL_STEP` owner requests in v1 instead of adding `OwnerRequest(FEISHU_SETUP)` and permanent setup MCP tools (recommended).

---

## 1. Constraints from the code today

| Fact | Where | Consequence |
|---|---|---|
| `FeishuController` applies `@UseGuards(JwtAuthGuard)` and `@PatForbidden('ACCOUNT')` at the **class** level; `JwtAuthGuard` has no `@Public()` bypass | `src/apiserver/src/feishu/feishu.controller.ts:20-23`, `src/apiserver/src/auth/jwt-auth.guard.ts:52-73` | Unauthenticated `POST .../setup-sessions` and `.../poll` **must** live in a separate `FeishuSetupSessionsController` with `@UseGuards(JwtAuthGuard)` only on `:userCode*` handlers, matching `pat-device-login.controller.ts:17-55`. |
| All apiserver controllers mount under `/api`, and `gateway/nginx.conf` routes non-`/api/` paths to `orbit-web` (`index.html`) | `src/apiserver/src/main.ts:79`, `gateway/nginx.conf:283-368` | External CLI / `curl` URLs in `/feishu-setup.md` must use `POST https://<origin>/api/integrations/feishu/setup-sessions` (and `/poll`). |
| Existing device flows use `POST /runner/device/start` (`/enroll?code=…`) and `POST /access-tokens/device/start` (`/cli-login?code=…`) with `generateUserCode()` (`XXXXX-XXXXX`, 10 chars, 30-char alphabet, ~49 bits, stored with hyphen) | `src/apiserver/src/runner-api/runner-api.controller.ts:1925`, `src/apiserver/src/auth/pat-device-login.controller.ts:18-25`, `src/apiserver/src/common/crypto.util.ts:29-43` | Reuse `generateUserCode()` verbatim (stored with hyphen; normalize user input on lookup) and match `EnrollPage.tsx:106-127` anti-phishing UX (`requesterIp`, `userCode`, signed-in account + `Switch`). |
| `FeishuAppService.connect` checks `allowed()`, encrypts the secret, validates via `checkCredentials`, calls private `save()` under `pg_advisory_xact_lock(4000489, hash(ownerId))`, and translates `P2002 → 409 FEISHU_APP_TAKEN` | `src/apiserver/src/feishu/feishu-app.service.ts:39,155-218` | Setup-session approval must invoke `FeishuAppService.connect()` (never bypass it to `save()`), preserving the admin kill-switch check and unique-App-ID conflict handling. |
| Replacing an existing `FeishuApp` with a different `appId` deletes the old `feishu_app` row, which **`ON DELETE CASCADE`-deletes** all `feishu_chat_route`, `feishu_thread`, `feishu_message`, and `feishu_outbox` rows | `src/apiserver/src/feishu/feishu-app.service.ts:199`, `src/apiserver/prisma/schema.prisma:10672-10821` | Approval UI must clearly state that replacing a different app permanently deletes connected group settings, allowed-sender lists, and Feishu thread mappings (Decision D5). |
| `FeishuLinkService` rejects App IDs not matching `/^cli_[0-9a-fA-F]{16}$/`, polls the DB every 15s (`reconcileMs: 15_000`), and calls `readBotName()` (`GET open-apis/bot/v3/info`) **only once** on initial connect | `src/apiserver/src/feishu/feishu-link.service.ts:20,83,118,200-206,255,316-325`, `src/apiserver/src/feishu/feishu-timing.ts:18` | **Pitfall:** invalid App IDs save and silently fail to connect ([Feishu link service rejects App IDs not matching cli_ + 16 hex digits](orbit-wiki:34tnhdSHZUrSBlZDTcagW)). Validate `SDK_APP_ID` at staging time; call `feishuLinkService.reconcile()` right after approval commit; retry `readBotName()` while `bot_name IS NULL` because newly created pre-publish apps often fail `bot/v3/info` until Step 5 (Publish). |
| `feishuClient` passes `SILENT` logger so `@larksuiteoapi/node-sdk` never logs `config.data` (`app_secret`); `disableTokenCache: true` suppresses fetching any `tenant_access_token` | `src/apiserver/src/feishu/feishu-open-platform.ts:29-129` | **Pitfall:** default SDK logger leaks `app_secret` ([Feishu SDK logs the auth body containing the secret](orbit-wiki:34tjQwc4LpJiZcMvpVeex)). Never call authenticated Feishu endpoints like `bot/v3/info` with `disableTokenCache: true` unless passing `lark.withTenantToken(token)`. |
| Every MCP `tool_use.input` and `tool_result` (including Playwright DOM snapshots) is persisted in `run_event`, spooled to disk, sent to the LLM vendor, rendered in transcripts, and exposed to Session Guests / Shared Links | `docs/design/owner-request-secrets.md:18-26,303-319` | Agents must **never** receive, inspect, or submit `App Secret`. Secret-free staging (Decision D2 = B) guarantees `App Secret` enters Orbit exclusively through the owner's masked `OWNER_INTERACTIVE` form. |
| `POST /integrations/feishu/connect-codes` deletes **every** existing connect code of that `ownerId` and sets a 10-minute TTL | `src/apiserver/src/feishu/feishu-owner.service.ts:120-126` | Never auto-fire `POST /connect-codes` on render (multi-tab clobbering + burning TTL before Publish completes). Render an explicit **`Generate owner code`** button inside Step 4. |
| `runner-setup.md` is static markdown in `src/web/public/`, rewritten by `$PUBLIC_ORIGIN` in `Dockerfile` and served via `nginx.conf`; native copy-parity tests read `welcomeCopy.ts` raw source text | `src/web/nginx.conf:168-173`, `src/web/Dockerfile:106-110`, `src/web/src/lib/welcomeCopy.ts:22`, `WelcomeCopyParityTests.swift:91`, `WelcomeCopyParityTest.kt:63` | `public/feishu-setup.md` reuses the exact same nginx + Dockerfile pipeline. Extracting shared UI components from `RunnerRegisterGuide.tsx` must leave `welcomeCopy.ts` template literals untouched. |
| Every new route is held to **four** CI censuses: `pat-owner-channel-routes.ts`, `terminal-refused-routes.ts`, `tenant-isolation-cases.ts` / `tenant-isolation-runner-cases.ts`, and `common/db-write-inventory.ts` | `src/apiserver/src/auth/pat-route-coverage.spec.ts`, `terminal-route-coverage.spec.ts:94-110`, `tenant-isolation-census.spec.ts:50-64`, [orbit-wiki:34ieExSsDXYJVar9lJxoX](orbit-wiki:34ieExSsDXYJVar9lJxoX), [orbit-wiki:34cIWCyz6uRRQyPkks2jj](orbit-wiki:34cIWCyz6uRRQyPkks2jj) | Every route in §4.1 must be registered across all four lists; acting-session checks must use prefix-scanning `actingSession(req.headers) !== null` (`wiki.controller.ts:414-419`). |
| `RunnerOwnerRequestsController.callingSession` does not check for non-owner Feishu sessions, `ORBIT_GUEST` turns, active `session_guest` rows, deleted group routes, or spawned child sessions | `src/apiserver/src/runner-api/runner-owner-requests.controller.ts:85-102`, `src/apiserver/src/sessions/session-message.ts:454-468`, `src/apiserver/src/feishu/feishu-outbox.ts:148-149`, `schema.prisma:2138-2149,3377` | Build one shared `assertOwnerDirectSession(ownerId, sessionId)` guard checking full ancestry + `external_sender_source IS NOT NULL` + live `session_guest` + group-session deterministic UUID (§4.3) and apply it to both `/runner/settings*` (in v1) and Day-2 `/runner/feishu/*` (in v2). |
| `integration_*` MCP tools already exist for the Project Integration Line (`integration_retry`, `integration_observe`, `integration_abandon`, `integration_request_promotion`, `integration_skip_merge_check`, `project_integration_get`) | `src/runner-go/operation_catalog.go:1244-2342` | Do **not** name Day-2 connector tools `integration_*`. Use `feishu_get` / `feishu_propose` / `feishu_test` (matching `wiki_*`, `drive_*`, `sandbox_*`). |
| Orbit Cloud Browser is only on managed runners with `ORBIT_MANAGED_RUNNER_BROWSER_ENABLED=true`, and `attention-fix` requires a workspace + signed-in engine | `src/runner-go/browser_tools.go:66-76`, `src/apiserver/src/runners/runner-attention-fix.service.ts:60-71` | Gate one-click **`Set up with Orbit agent`** on having a ready Orbit Cloud managed runner with Cloud Browser enabled; otherwise show **`Copy prompt`** alone. |
| Centralized "Open items / Waiting on you" menu was removed across all four clients | [Remove 'Waiting on you' menu, keep requests in their sessions](orbit-wiki:34vVRc6VuxjTl7oqjNODX) | Owner requests render only inside their originating session; never reference "Open items" in copy or docs. |

---

## 2. Lifecycle & End-to-End Flow (v1: Day-1 Setup)

```
Owner UI                     Agent (Orbit or Local)              Orbit Server                   Feishu / Lark
────────                     ──────────────────────              ────────────                   ─────────────
1. Click "Set up with
   Orbit agent" (if Cloud
   Browser ready) OR copy ──► 2. Fetch /feishu-setup.md
   prompt to local agent         Create app, add Bot,         ─────────────────────────────────► Dev Console
                                 grant 6 scopes                 (if Orbit Cloud Browser needs
                                 Read App ID ONLY (never         login: BROWSER_SIGN_IN pause)
                                 reveal/read App Secret!)
                              3. Stage handoff (no PAT, no secret):
                                 POST /api/integrations/feishu/
                                      setup-sessions          ──► Validate SDK_APP_ID
                                 {platform, appId}                Check per-IP pending cap (DB)
                                                                  Store PENDING row (10m TTL)
                              ◄────────────────────────────────── {userCode, approveUrl,
                                                                   pollToken, pollInterval: 3}
                              (Orbit session hands link via
                               existing MANUAL_STEP card;
                               local agent prints/opens URL)
4. Open approveUrl (or
   enter userCode on Feishu
   page); verify userCode,
   requesterIp, account,
   App ID; paste App Secret;
   click Approve & connect ────────────────────────────────────► OWNER_INTERACTIVE (no session)
                                                                  FeishuAppService.connect():
                                                                    allowed() + checkCredentials ─► tenant_access_token
                                                                    save() under advisory lock
                                                                    P2002 → 409 FEISHU_APP_TAKEN
                                                                  Mark setup session APPROVED
                                                                  feishuLinkService.reconcile() ──► Long Connection WS
                              5. Poll POST /api/integrations/
                                 feishu/setup-sessions/poll   ──► {status: APPROVED,
                              ◄──────────────────────────────────  connectedReplicas: 1, botName}
                              6. Finish Dev Console:          ───────────────────────────────────► Switch to Long Conn,
                                 events + card.action.trigger                                       subscribe, Publish
7. In Step 4, Owner clicks
   "Generate owner code"  ─────────────────────────────────────► POST /integrations/feishu/connect-codes
   (never auto-fired, never ◄─────────────────────────────────── (code shown ONLY to Owner UI)
    exposed to Agent)
8. Owner DMs code to bot ────────────────────────────────────────────────────────────────────────► DM bot ──► Orbit binds
                                                                                                              ownerOpenId
                              9. Poll returns {ownerBound: true,
                                 ownerNameReadable: true} ──► Done! (or flags missing scope)
```

### Two agent modes, one `/feishu-setup.md` runbook, zero local CLI dependency

- **Browser-capable agent** (Orbit session with `browser_open` + `BROWSER_SIGN_IN`, or a local agent with Chrome MCP / Playwright already signed into Feishu/Lark): drives the Feishu Developer Console directly, explicitly instructed **not** to click "Reveal" or copy `App Secret` into any tool output. It copies only `App ID`, runs `curl` against `POST /api/integrations/feishu/setup-sessions`, hands the `approveUrl` to the human (so the human copies `App Secret` directly from the Feishu console tab into Orbit's masked approval field), polls until `connectedReplicas >= 1`, then immediately returns to the console to enable Long Connection, subscribe events/callbacks, and Publish.
- **CLI-only agent (no browser):** asks Feishu vs Lark, gives the user direct Developer Console links and the verified batch-import permissions JSON, asks the user for `App ID` *only* (explicitly warning them never to paste `App Secret` into chat), stages via `curl`, hands over `approveUrl`, polls until `connectedReplicas >= 1` so the user knows the exact second Long Connection can be saved, and verifies `ownerBound` + `ownerNameReadable` at the end.

Because both staging and polling are plain JSON over HTTPS with **no secret**, `/feishu-setup.md` uses **`curl`** directly (with `orbit feishu setup` optional if already installed). Users who only use Orbit Cloud never have to install a local `orbit` binary just to set up Feishu.

---

## 3. Setup-Session Handoff (`feishu_setup_session`)

### 3.1 Data model

One new table, `feishu_setup_session`:

| Column | Type | Notes |
|---|---|---|
| `id` | `uuid` PK | `uuid(7)` |
| `user_code` | `text` unique | 10-char `XXXXX-XXXXX` from `generateUserCode()` (`crypto.util.ts:29-43`), stored with hyphen |
| `poll_token_hash` | `text` unique | Hex SHA-256 of 32-byte random `pollToken`; never stored in plaintext |
| `platform` | `text` | CHECK `IN ('FEISHU', 'LARK')` |
| `app_id` | `text` | Validated against `SDK_APP_ID` (`^cli_[0-9a-fA-F]{16}$`) |
| `requester_ip` | `text` nullable | Caller IP from `visitorAddress(req)` — enforces per-IP pending cap in Postgres across all replicas and displays anti-phishing origin on the approval card |
| `status` | `text` | CHECK `IN ('PENDING', 'APPROVED', 'DENIED', 'EXPIRED')` |
| `decided_by_id` | `uuid` nullable | FK → `users(id)` ON DELETE CASCADE; set on `APPROVED` / `DENIED` |
| `decided_at` | `timestamptz(3)` nullable | When the owner decided |
| `approval_expires_at` | `timestamptz(3)` | `created_at + 10 min` — deadline to approve or deny |
| `poll_expires_at` | `timestamptz(3)` | `created_at + 30 min` — hard cap on how long the read-only poll handle works after approval |
| `created_at` | `timestamptz(3)` | Default `now()` |

Notice what is **intentionally absent** from `feishu_setup_session`:
- **No `app_secret_enc` column** (Decision D2 = B: secrets never enter staging).
- **No `owner_request_id` or `source` column** (Decision D6: Orbit sessions reuse `request_owner_action(kind: "MANUAL_STEP")`, eliminating dual-state-machine desync and cross-client native `OwnerRequest` card rollout in v1).

### 3.2 State machine, expiry & cleanup

```
PENDING ──(owner submits App Secret & clicks Approve, before approval_expires_at)──► APPROVED
   │
   ├──(owner clicks Deny)──────────────────────────────────────────────────────────► DENIED
   └──(now > approval_expires_at, checked on every read/poll/approve)──────────────► EXPIRED
```

- **Expiry enforced on every read/poll/approve** (never relying solely on a background sweep, matching `pat-device-login.service.ts:180`).
- **Row cleanup:** A periodic sweep gated on `ControlPlaneLeader.leads()` (matching `feishu-outbox.ts:80-83` so multi-replica apiservers never contend on deletes) deletes rows where `poll_expires_at < now() - interval '1 hour'` or `status IN ('PENDING', 'DENIED', 'EXPIRED') AND approval_expires_at < now() - interval '1 hour'`.
- **No replay:** `APPROVED` and `DENIED` transitions use conditional `UPDATE ... WHERE id = $1 AND status = 'PENDING' AND approval_expires_at > now()`. If `FeishuAppService.connect()` rejects credentials (`400`) or hits `409 FEISHU_APP_TAKEN`, the `feishu_setup_session` stays `PENDING` so the owner can fix a mistyped `App Secret` without restarting the whole flow!
- **Scoped read-only `poll` after `APPROVED`:** Reads *only* the `FeishuApp` row belonging to `(ownerId = decided_by_id, appId = session.app_id)` while `now() < poll_expires_at`. If the owner later replaces or deletes that app, `poll` immediately returns `{ status: 'REPLACED' }` and discloses nothing about any new app.
- **Strict `poll` response allowlist:**
  ```json
  {
    "status": "APPROVED",
    "platform": "LARK",
    "appId": "cli_aa770b47fdb8df02",
    "botName": "Orbitd",
    "connectedReplicas": 1,
    "lastEventAt": "2026-12-08T12:04:10.000Z",
    "ownerBound": true,
    "ownerNameReadable": true,
    "lastError": null,
    "pollExpiresAt": "2026-12-08T12:30:00.000Z"
  }
  ```
  Never returned: `appSecret`, `ownerOpenId`, `ownerName` (only boolean `ownerNameReadable`), connect codes, access mode, groups, workspaces, or any other account data.

### 3.3 `FeishuLinkService` improvements needed by this flow

1. **Immediate wake on save:** After `approve` (and `PUT /integrations/feishu`) commits, invoke `feishuLinkService.reconcile()` on the handling replica so `connectedReplicas >= 1` appears in ~1–2 seconds instead of waiting up to 15 seconds (`reconcileMs`).
2. **Retry `botName` while `NULL`:** Because a brand-new Feishu app often cannot answer `GET open-apis/bot/v3/info` until Step 5 (Publish), `FeishuLinkService` must retry `readBotName()` during `reconcile()` (rate-limited, e.g. at most once per minute per app, and once on owner binding) whenever `feishu_app.bot_name IS NULL`, instead of trying only once on initial WebSocket connect (`feishu-link.service.ts:118,255`).

---

## 4. Endpoints, Auth, PAT & Tenant Isolation

### 4.1 v1 Routes (`FeishuSetupSessionsController` + `FeishuController`)

Unauthenticated setup routes live in a **dedicated `FeishuSetupSessionsController`** (`@Controller('integrations/feishu/setup-sessions')`) with **no** class-level `JwtAuthGuard`:

| Route (under `/api` global prefix) | Auth / Guard | PAT / Session / Rate-limit rule | Purpose |
|---|---|---|---|
| `POST /integrations/feishu/setup-sessions` | Public (unauthenticated) | Zero outbound Feishu I/O; DB-backed pending cap per `requester_ip` (e.g. max 5 active `PENDING` rows / IP) + IP rate limit (10 / 10 min); `403 FEISHU_NOT_ALLOWED` if admin switch is off | Stage `{ platform, appId }`. Validates `SDK_APP_ID`, creates `PENDING` row, returns `{ userCode, approveUrl, pollToken, pollIntervalSeconds: 3, approvalExpiresAt, pollExpiresAt }`. |
| `POST /integrations/feishu/setup-sessions/poll` | Public (body `{ pollToken }`) | Hashed lookup on `poll_token_hash`; rate-limited per hash | Returns `{ status }` while `PENDING`/`DENIED`/`EXPIRED`/`REPLACED`, or safe connection/binding booleans while `APPROVED` and `now < poll_expires_at`. |
| `GET /integrations/feishu/setup-sessions/:userCode` | `@UseGuards(JwtAuthGuard)` | `@PatForbidden('OWNER_INTERACTIVE')` + `actingSession(req.headers) !== null` refusal (`FEISHU_SETUP_OWNER_CHANNEL_ONLY`) + per-user lookup throttle (20 / 5 min) | Normalizes `:userCode` to `XXXXX-XXXXX`; returns `{ userCode, platform, appId, requesterIp, sameNetworkAsBrowser, status, approvalExpiresAt, existingApp: null \| { platform, appId, botName, isSameApp, connectedGroupCount } }`. Never reveals whether another account holds `appId`. |
| `POST /integrations/feishu/setup-sessions/:userCode/approve` | `@UseGuards(JwtAuthGuard)` | `@PatForbidden('OWNER_INTERACTIVE')` + `actingSession(req.headers) !== null` refusal (`FEISHU_SETUP_OWNER_CHANNEL_ONLY`) + per-user throttle | Body `{ appSecret, confirmReplace?: boolean }`. Calls `FeishuAppService.connect(userId, { platform, appId, appSecret })` (checks `allowed()`, validates creds against Feishu, saves under advisory lock, maps `P2002 → 409 FEISHU_APP_TAKEN`). Requires `confirmReplace: true` when replacing a *different* existing `appId` (Decision D5). Marks session `APPROVED` and triggers `feishuLinkService.reconcile()`. |
| `POST /integrations/feishu/setup-sessions/:userCode/deny` | `@UseGuards(JwtAuthGuard)` | `@PatForbidden('OWNER_INTERACTIVE')` + `actingSession(req.headers) !== null` refusal (`FEISHU_SETUP_OWNER_CHANNEL_ONLY`) | Marks `PENDING` session `DENIED` (idempotent if already denied by the same user). |
| `POST /integrations/feishu/agent-setup` *(on `FeishuController`)* | `@UseGuards(JwtAuthGuard)` | `@PatForbidden('OWNER_INTERACTIVE')` + `actingSession(req.headers) !== null` refusal | One-click **`Set up with Orbit agent`**: verifies an Orbit Cloud managed runner with Cloud Browser enabled + ready workspace/engine, opens a setup session pre-seeded with the `/feishu-setup.md` prompt, returns `{ sessionId }`. Refused `409` if no eligible Cloud Browser runner is ready. |

### 4.2 Mandatory CI route-census registrations

Every new route above must be registered in all four codebase censuses:
1. `src/apiserver/src/auth/pat-owner-channel-routes.ts` (`OWNER_INTERACTIVE_ROUTES`) + `pat-owner-channel.pg.spec.ts`: all four authenticated routes (`GET/POST .../setup-sessions/:userCode*` and `POST /integrations/feishu/agent-setup`).
2. `src/apiserver/src/auth/terminal-refused-routes.ts` (`terminal-route-coverage.spec.ts`): all four authenticated routes.
3. `src/apiserver/src/auth/tenant-isolation-cases.ts` (authenticated `:userCode` and `agent-setup` routes) + `PUBLIC_ROUTES` in `tenant-isolation-runner-cases.ts` (`POST /integrations/feishu/setup-sessions` and `.../poll`), verified by `tenant-isolation-census.spec.ts` ([New routes registered in three tenant-isolation files](orbit-wiki:34ieExSsDXYJVar9lJxoX)).
4. `src/apiserver/src/common/db-write-inventory.ts` (note [在 service 里加行会挪动 db-write inventory 的行号引用](orbit-wiki:34cIWCyz6uRRQyPkks2jj) when modifying `feishu-app.service.ts`).

### 4.3 Non-owner & Guest session boundary (`assertOwnerDirectSession`, lands in v1!)

A session started by an outside Feishu user or shared with an invited `ORBIT_GUEST` runs under the owner's `ownerId` and runner. Even today, `GET /runner/settings` and `POST /runner/settings-proposals` in `runner-owner-requests.controller.ts:44-66` lack this guard.

Add one shared helper `assertOwnerDirectSession(ownerId, sessionId)` and enforce it on `/runner/settings`, `/runner/settings-proposals` (in v1), and all Day-2 `/runner/feishu/*` routes (in v2):

1. Compute the **ancestry set `S`** of `sessionId`: `{ sessionId }`, `session.rootSessionId`, recursive `parent_session_id` chain, and any distinct `sender_session_id` that delivered a turn into `sessionId` (preventing bypass via spawned child sessions, subagents, or cross-session messages).
2. Refuse with `403 OWNER_SESSION_REQUIRED` if **any** session `s ∈ S` matches any of:
   - `EXISTS (SELECT 1 FROM conversation_turn WHERE session_id = s AND external_sender_source IS NOT NULL)` — catches **both** non-owner `'FEISHU'` turns (Orbit never sets `external_sender_source` on owner Feishu DMs: `feishu-direct.service.ts:366-423`) and `'ORBIT_GUEST'` turns, with zero SQL `NULL` pitfall;
   - `EXISTS (SELECT 1 FROM session_guest WHERE session_id = s AND removed_at IS NULL)` — refuses active guest sessions even before the guest sends a turn;
   - `EXISTS (SELECT 1 FROM feishu_thread WHERE session_id = s AND open_access_open_id IS NOT NULL)` — catches non-owner open-access DM/group threads;
   - `feishu_thread` has a row for `s` whose `chat_id` matches a `feishu_chat_route` **or** where `s === feishuDerivedUuid('feishu-group-session', thread.appId, thread.rootMessageId)` (`feishu-outbox.ts:148-149`) — catches group topics even after the group route is deleted, and even if the owner started the topic (since `feishu_outbox` posts replies back into the group where teammates can read them).

---

## 5. Runbook (`/feishu-setup.md`), CLI & Day-2 MCP

### 5.1 Static runbook: `src/web/public/feishu-setup.md`

Served at `GET /feishu-setup.md` (`Content-Type: text/markdown; charset=utf-8`) via `src/web/nginx.conf` + `src/web/Dockerfile` `PUBLIC_ORIGIN` rewrite (identical to `/runner-setup.md`).

Structure:
1. **Hard rules up front:**
   - Human-only steps: signing into Feishu/Lark console (if needed), approving the app and pasting `App Secret` in Orbit, and DMing the one-time owner code to the bot.
   - **Never** ask the person for an Orbit password or PAT.
   - **Never** ask the person to paste `App Secret` into chat, and **never** click Reveal / copy / snapshot `App Secret` in a browser tool.
2. **Step 1 — Pick Feishu (`open.feishu.cn`) vs Lark (`open.larksuite.com`).**
3. **Step 2 — Create custom app, add Bot feature, and grant the 6 `FEISHU_APP_SCOPES`:**
   - Includes a verified batch-import permissions JSON block *(smoke-tested in both `open.feishu.cn` and `open.larksuite.com` before shipping)* and explicitly warns against granting `im:message.group_msg`.
4. **Step 3 — Stage `App ID` & hand approval to the person (plain `curl`, no local `orbit` binary required):**
   ```sh
   curl -fsSL -X POST https://orbitd.io/api/integrations/feishu/setup-sessions \
     -H 'Content-Type: application/json' \
     -d '{"platform":"LARK","appId":"cli_..."}'
   ```
   - Tell the person to open `approveUrl` (or enter `userCode` on Settings › Integrations › Feishu), verify the code and `App ID`, paste `App Secret` directly from the Feishu console into Orbit's masked field, and click **Approve & connect** (10-minute expiry).
   - Inside an Orbit session, deliver the link via `request_owner_action(kind: "MANUAL_STEP")`.
5. **Step 4 — Poll until `connectedReplicas >= 1`, then enable Long Connection & Publish:**
   ```sh
   curl -fsSL -X POST https://orbitd.io/api/integrations/feishu/setup-sessions/poll \
     -H 'Content-Type: application/json' \
     -d '{"pollToken":"..."}'
   ```
   - Once `status == "APPROVED"` and `connectedReplicas >= 1`, switch Events & Callbacks to Long Connection, subscribe to `FEISHU_APP_EVENTS` and `FEISHU_APP_CALLBACKS` (`card.action.trigger`), set availability, and Publish a version.
6. **Step 5 — Wait for owner binding & verify scopes:**
   - Tell the person to click **Generate owner code** in Step 4 on Orbit's Feishu page and DM that code to the bot.
   - Poll until `ownerBound == true`. If `ownerNameReadable == false`, immediately flag that `contact:user.base:readonly` is missing or not in the published version.
7. **`#troubleshooting`:** App ID format (`cli_` + 16 hex chars), Long Connection greyed out (`connectedReplicas == 0` / `lastError`), `ownerNameReadable == false`, `BOT_REMOVED`, `secretUnreadable`, single-consumer rule (another server connected to the same app).

### 5.2 Optional CLI helper (v1b) & Day-2 MCP tools (v2)

- **Optional CLI (nice-to-have in v1b, never required by `/feishu-setup.md`):** `orbit feishu setup [--server <url>] --platform <FEISHU|LARK> --app-id <cli_…>` wraps the `setup-sessions` + `poll` calls, opens `approveUrl` locally, and streams status transitions.
- **v2 Day-2 MCP tools (gated by `assertOwnerDirectSession`, §4.3):**
  - `feishu_get` — returns app status, health, `lastError`, switches, diagnostic flags (`missingOwnerNameScope`, `secretUnreadable`, `removedGroups`), and connected/open group summaries (route ID, name, workspace, permission mode, enabled, `disabledReason`, quotas; never `appSecret`).
  - `feishu_test` — triggers `FeishuOwnerService.sendTest` (rate-limited: 1 / 30s per account).
  - `feishu_propose(changes, why)` — server-held `OwnerRequest` card (`FEISHU_CHANGE`), checking staleness (`409` if `appId` or target group `id` changed/deleted since filing, matching `settings-apply.ts:24-31`):
    - **Proposable on card:** `enabled`, `alertsInFeishu`, `showOrbit`, `defaultWorkspaceId`, `messageDetail` (`FULL → TITLES_ONLY`), `disconnectOwner`, group `enabled: false`, group narrowing (`permissionMode` → `plan`/`default`, lowering `maxConcurrentSessions`/`sessionsPerDay`), `accessMode: AVAILABILITY_SCOPE → OWNER_ONLY`.
    - **Refused `SETTING_OWNER_ONLY` with `orbit-settings:feishu.*` deep-link card (Decision D3 = A):** `approvalsInFeishu: false → true`, `messageDetail: TITLES_ONLY → FULL`, `accessMode: OWNER_ONLY → AVAILABILITY_SCOPE`, enabling a group, raising group quotas, editing `allowedOpenIds` (better done in UI where member names resolve live), setting group `permissionMode` outside `plan`/`default`, and destructive `removeApp` / `removeGroup` (cascading deletion stays owner-UI-only so it can never be bundled with harmless toggles).
  - **Note on `orbit-settings:` anchors:** Add `feishu.access`, `feishu.approvalsInFeishu`, `feishu.messageDetail`, `feishu.groups`, and `feishu.remove` entries to `SETTING_ROWS` (`@orbit/shared`) and matching `data-setting-anchor` attributes on `FeishuIntegrationPage.tsx`.

---

## 6. UI & Copy (Web first, then Native)

Copy is English everywhere (`AGENTS.md §5`).

### 6.1 Day-1 empty state (`app === null && allowed`)

1. **Hero card (`✦ Set up with an agent`):**
   - Mirrors `RunnerRegisterGuide.tsx`'s blue-tinted hero card (`Ask the agent on that machine`).
   - **Conditional primary CTA:** Render **`Set up with Orbit agent`** *only* when `integration.agentSetupReady === true` (server reports an Orbit Cloud managed runner with Cloud Browser enabled and a ready workspace + signed-in engine). Clicking it calls `POST /integrations/feishu/agent-setup` and opens the new session. On self-hosted Orbit or when Cloud Browser is unavailable, omit the button so the user is never dropped into a browserless chat.
   - **Always-shown copyable prompt box:**
     ```text
     Connect a Feishu or Lark bot to my Orbit at https://orbitd.io. Follow https://orbitd.io/feishu-setup.md and tell me when it needs my approval.
     ```
     with **`Copy prompt`**.
2. **`— or —`** divider.
3. **Collapsed manual card (`Set it up yourself`):** Expands the existing `CredentialsForm` + `SetupSteps`.
4. **Live 4-step progress card** (polls `GET /integrations/feishu` while on the page):
   1. **Create & configure app** *(Agent)*
   2. **Approve in Orbit** *(You)* — includes *"No browser on that machine? Enter its setup code"* inline input
   3. **Connected & events active** *(Agent)* — green when `connectedReplicas >= 1`
   4. **Account linked & verified** *(You)* — once step 3 is green and `ownerOpenId === null`, renders an explicit **`Generate owner code`** button (never auto-fired on mount, avoiding multi-tab clobbering and premature 10-min TTL burn). Advances to green once `ownerOpenId !== null`, showing an amber warning if `ownerName === null`.
5. **`Having trouble?`** link → copies the `/feishu-setup.md#troubleshooting` prompt.

### 6.2 Approval view (`/settings/integrations/feishu?setup=XXXXX-XXXXX`)

- Fetches `GET /integrations/feishu/setup-sessions/:userCode`, then immediately strips `?setup=` from the address bar via `navigate('/settings/integrations/feishu', { replace: true })` (while keeping the loaded code in React state) so reloads don't burn lookup throttle or flash expired-code errors, and keeps `rel="noreferrer"` on all external Feishu console links.
- Displays anti-phishing context matching `EnrollPage.tsx:106-127`:
  - **Verification code:** `XXXXX-XXXXX`
  - **Requested from:** `<requesterIp>` *(with "same network as this browser" badge when matching)*
  - **Orbit account:** `<user.email>` with **`Switch account`** link
  - **Platform:** `Feishu` / `Lark`
  - **App ID:** `cli_…`
- **Required masked `App Secret` input** right inside the card (*"Paste the App Secret from the Feishu/Lark console. Orbit checks it with Feishu, keeps it encrypted, and never shows it to the agent or again here."*).
- **Replace-app guard (Decision D5):** If the account already has a *different* `FeishuApp`, displays a red warning naming the existing app (`existingApp.botName`, `existingApp.appId`, `existingApp.connectedGroupCount` connected groups) explaining that **replacing deletes all connected group settings, allowed-sender lists, and Feishu thread mappings**, and requires checking *"I understand this replaces my current Feishu app and deletes its group settings"* (`confirmReplace: true`).
- Buttons: **`Decline`** and **`Approve & connect`**.

### 6.3 Day-2 connected state (`app !== null`)

- Keeps the existing clean cards (`Your app`, `Your Feishu account`, `Who can use the bot`, `Groups`).
- Adds inline **`Fix with an agent`** actions on degraded states (in v2):
  - `ownerOpenId !== null && ownerName === null` (*"Feishu user whose name Orbit could not read"*) → explains missing `contact:user.base:readonly` scope
  - `secretUnreadable` → **Replace credentials**
  - `enabled && connectedReplicas === 0 && lastError` → **Fix with an agent**
  - Group with `disabledReason === 'BOT_REMOVED'` → **Diagnose**

---

## 7. Security & Threat Model

| Threat | Mitigation |
|---|---|
| **App Secret leaking into chat, browser snapshots, `run_event`, share links, or LLM vendor logs** | **Decision D2 = B:** Agent never sees or submits `App Secret`. Owner pastes it once into Orbit's masked `OWNER_INTERACTIVE` approval card. Orbit validates via `SILENT`-logged `feishuClient` ([orbit-wiki:34tjQwc4LpJiZcMvpVeex](orbit-wiki:34tjQwc4LpJiZcMvpVeex)) and stores only AES-256-GCM ciphertext on `feishu_app`. |
| **Phishing an owner into approving an attacker's Feishu app** | Approval requires signed-in `OWNER_INTERACTIVE` session (no acting session, no PAT), displays `userCode`, `requesterIp` + same-network check, signed-in account email + `Switch`, `platform`, and `appId`, requires owner to supply the matching `App Secret` (which an attacker cannot make Orbit pre-fill!), warns and requires `confirmReplace` if replacing an existing app, and expires in 10 min. |
| **Prompt-injected agent hijacking Feishu owner identity** | Connect codes are generated only on explicit human click (`POST /integrations/feishu/connect-codes`) and never returned to `poll` or any agent route. |
| **Unauthenticated endpoint abuse / Feishu API amplification** | `POST /api/integrations/feishu/setup-sessions` performs **zero outbound Feishu HTTP calls**, validates `SDK_APP_ID` regex locally, and enforces both an IP rate limit and a Postgres-backed active `PENDING` cap per `requester_ip` (works across multi-replica apiservers). |
| **Cross-account App ID probing** | `POST /setup-sessions` and `GET /:userCode` never reveal whether another account holds `appId`. `409 FEISHU_APP_TAKEN` is surfaced only inside authenticated `approve`. |
| **Online brute-forcing `userCode` or `pollToken`** | `userCode` is 10 chars from 30-char alphabet (~49 bits, `generateUserCode()`) + per-user lookup throttle (20 / 5 min) + 10-min TTL. `pollToken` is 256-bit random stored as SHA-256. |
| **Non-owner Feishu user, `ORBIT_GUEST`, or spawned child session calling owner config tools** | `assertOwnerDirectSession` (§4.3) walks full session ancestry (`rootSessionId`, `parentSessionId`, `senderSessionId`), refuses any `external_sender_source IS NOT NULL`, live `session_guest`, `open_access_open_id`, or group-session deterministic UUID (`feishuDerivedUuid`) with `403 OWNER_SESSION_REQUIRED`. |
| **Agent approving its own setup card or minting a session** | All authenticated setup routes (`GET/POST .../setup-sessions/:userCode*` and `POST /integrations/feishu/agent-setup`) are `@PatForbidden('OWNER_INTERACTIVE')`, registered in `OWNER_INTERACTIVE_ROUTES` + `terminal-refused-routes.ts`, and refuse any `actingSession(req.headers) !== null`. |

---

## 8. Generalizing to a Shared Orbit Pattern (without over-abstracting v1)

- **Runbook convention:** Multi-step integrations ship `src/web/public/<integration>-setup.md` with `#troubleshooting`, rewritten by `$PUBLIC_ORIGIN` in `Dockerfile` / `nginx.conf`.
- **Shared UI primitives (extract in v1):** `<AgentSetupCard>` and `<SetupStepper>` shared between `RunnerRegisterGuide.tsx` (`Add a machine`) and `FeishuIntegrationPage.tsx` — preserving `welcomeCopy.ts` template literals untouched so macOS/Android copy-parity tests keep passing.
- **Concrete backend in v1:** Build `feishu_setup_session` directly with typed columns rather than a polymorphic JSON blob table; extract shared device-code helpers only when a second integration adopts the pattern.

---

## 9. Tests & Verification Plan

- **Apiserver unit:** `SDK_APP_ID` validation, `userCode` normalization, `feishu_setup_session` state transitions, `assertOwnerDirectSession` ancestry & group-UUID classifier.
- **Apiserver pg specs** (real PostgreSQL + fake Feishu open platform, honoring [orbit-wiki:34tnhdSHZUrSBlZDTcagW](orbit-wiki:34tnhdSHZUrSBlZDTcagW)):
  - Full external setup flow: `POST /api/integrations/feishu/setup-sessions` → `GET /:userCode` → `POST /:userCode/approve` with `appSecret` → immediate `reconcile()` → `poll` reports `connectedReplicas >= 1` → fake platform publish + DM connect code → `poll` reports `ownerBound: true, ownerNameReadable: true` and `botName` backfilled when initially `null`.
  - Refusals: `FEISHU_NOT_ALLOWED`, invalid `SDK_APP_ID`, per-IP pending cap in Postgres, rejected Feishu credentials leave session `PENDING` for retry, expired `userCode` (10m), expired `pollToken` (30m), replay after `APPROVED`/`DENIED`, `409 FEISHU_APP_TAKEN` on approve (zero leak on `POST`/`GET`), replace-app requires `confirmReplace: true`, app replaced later makes old `pollToken` return `REPLACED`.
  - Censuses & isolation: `pat-owner-channel.pg.spec.ts` covers all 4 `OWNER_INTERACTIVE` routes; `terminal-route-coverage.spec.ts`; `tenant-isolation-census.spec.ts`; prefix-scanning `actingSession` refusal on all 4 owner routes; `assertOwnerDirectSession` rejects non-owner Feishu DMs, Feishu groups (including after route deletion), `ORBIT_GUEST` sessions, active guest sessions with zero turns, and child sessions spawned from any of them, while allowing owner Feishu DMs on `/runner/settings*`.
- **Web:** `FeishuIntegrationPage.test.tsx` covering Day-1 hero card (with and without `agentSetupReady`), copy prompt origin substitution, collapsed manual form, live stepper, explicit `Generate owner code` click (no auto-fire on mount), `?setup=` URL stripping + approval card + replace-app checkbox guard; verify `WelcomeCopyParity` strings remain intact.

---

## 10. Landing Order

1. **v1a — Backend & Hardening:**
   - Prisma migration (`feishu_setup_session`), `FeishuSetupSessionsController` + service, immediate `FeishuLinkService.reconcile()` wake + `botName` retry when `NULL`, `POST /integrations/feishu/agent-setup`, all four CI route censuses, and `assertOwnerDirectSession` hardening on `/runner/settings*`.
   - `src/web/public/feishu-setup.md` (with verified batch-import permissions JSON) + `nginx.conf` + `Dockerfile`.
2. **v1b — Web UI:**
   - Shared `<AgentSetupCard>` / `<SetupStepper>`, Day-1 Feishu page, `?setup=` approval card with masked `App Secret` input + replace guard, explicit Step 4 `Generate owner code` button, and conditional `Set up with Orbit agent` button.
3. **v1c — Optional CLI sugar:**
   - `orbit feishu setup` convenience wrapper (non-blocking for v1a/v1b since `/feishu-setup.md` works via `curl`).
4. **v2 — Day-2 Self-Healing & Conversational Config:**
   - `feishu_get` / `feishu_propose` / `feishu_test` MCP + CLI tools, `orbit-settings:feishu.*` anchors, inline `Fix with an agent` banners on degraded Day-2 states, and native client parity (OrbitKit / Android).

---

## 11. Decisions (ruled by the owner, 2026-12-09 — all as recommended)

| # | Decision | Options | Recommendation |
|---|---|---|---|
| **D1** | Day-1 entry point on Feishu page | **A:** Show one-click `Set up with Orbit agent` *only* when an Orbit Cloud managed runner with Cloud Browser enabled + ready workspace/engine is available; otherwise show `Copy prompt` alone. **B:** `Copy prompt` only on all deployments. | **A** — gives Orbit Cloud Browser users one-click setup without ever dropping self-hosted users into a browserless chat. |
| **D2** | How `App Secret` enters Orbit | **B (Secret-free staging):** Agent stages `{ platform, appId }` only; owner pastes `App Secret` once on Orbit's masked `OWNER_INTERACTIVE` approval card. **A (Dual mode):** Also allow agents to submit `appSecret` via staging. | **B** — strictly honors Orbit's secret-isolation guarantees (zero `App Secret` in `run_event`, browser snapshots, share links, or LLM vendor logs) and keeps unauthenticated staging zero-network-I/O. |
| **D3** | Day-2 access-widening & destructive actions (`Everyone`, group `permissionMode`/quotas, `approvalsInFeishu: false → true`, `removeApp`) | **A:** Strict parity with `settings_propose` Tier 3 — refuse `SETTING_OWNER_ONLY` with `orbit-settings:feishu.*` deep-link cards. **B:** Allow widening on an elevated warning card in chat. | **A** — uniform security rule across Orbit settings; blocks prompt-injection click-through and accidental cascade deletion. |
| **D4** | Day-2 MCP tool namespace | **B:** Dedicated `feishu_get` / `feishu_propose` / `feishu_test`. **C:** Shared `connector_get` / `connector_propose` / `connector_test`. *(Original `integration_*` is dropped — collides with Project Integration Line tools.)* | **B** — matches `wiki_*`, `drive_*`, `sandbox_*` with strongly typed schemas per connector. |
| **D5** | Replacing an existing app via `?setup=` | **A:** Require explicit confirmation checkbox (`confirmReplace: true`) naming the existing app and connected group count that will be cascade-deleted. **B:** Refuse replacing a different app via `?setup=` altogether (require manual "Replace credentials" in Settings). | **A** — keeps agent-assisted migration possible while making cascade data loss impossible to miss. |
| **D6** | v1 simplicity (no new `OwnerRequest` kind or Day-1 MCP tools) | **A:** Drop `OwnerRequest(FEISHU_SETUP)` and permanent Day-1 setup MCP tools; Orbit sessions use `curl` + existing `MANUAL_STEP` owner request. **B:** Add `FEISHU_SETUP` `OwnerRequest` kind across Web, OrbitKit, and Android in v1. | **A** — eliminates dual-state-machine desync, native client rollout coupling, and permanent MCP tool bloat for a once-per-account setup. |
