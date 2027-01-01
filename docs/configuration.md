# Configuration reference

This page covers every value [.env.example](../.env.example) and the Compose files in this repository read:
[docker-compose.yml](../docker-compose.yml), the optional [macOS signing file](../deploy/macos-runner-signing.yml),
and the [remote channel-host file](../deploy/managed-runner/remote-host/compose.yml). Start with
[self-hosting](self-hosting.md) or the [first-run checklist](first-run.md). Examples contain placeholders, not
working credentials.

Compose reads `.env` for `${VARIABLE}` substitutions; an exported shell variable takes precedence.
An entry in `.env` does not automatically become a container environment variable. In particular,
Compose fixes `DATABASE_URL`, `PORT`, and `CORS_ORIGINS` in the API container. Changing those values
requires editing the service definition or supplying a Compose override.

Each table gives a variable's **type**, whether it is required or what it defaults to, what it does, whether it
holds a secret, and how a change is applied. Types are:

| Type | Meaning |
| --- | --- |
| `secret` | A credential or key. Never commit it, paste it into an issue, or include it in a public log. |
| `string` | Free text, such as a name, a list of identifiers, or a host name. |
| `path` | A filesystem path. |
| `URL` | An absolute URL, origin, or endpoint. |
| `integer` | A whole number, in the unit the row names (seconds, MiB, bytes, a count). |
| `duration` | A lifespan such as `1h`, `24h` or `7d`. |
| `boolean` | `true` turns a feature on; empty or any other value leaves it off, unless the row says otherwise. |
| `enum` | One of the values the row lists. Any other value is refused or logged. |
| `flag` | Set to any value, including empty, to turn a feature on; unset to leave it off. |

In the tables, **recreate** means `docker compose up -d <service>` after editing `.env` or the service
definition. `docker compose restart` alone does not apply changed environment variables. **Rebuild**
means `docker compose up -d --build <service>`. Run commands from the deployment checkout with its
existing `.env` and data mounts. Do not paste `docker compose config`, `.env`, or container environment
output into a public report: expanded values can contain secrets.

## Control plane and web

| Variable | Type | Required / default | Purpose | Secret? | Apply change |
| --- | --- | --- | --- | --- | --- |
| `DATABASE_URL` | `URL` | Required for a standalone API; example `postgresql://orbit:orbit@localhost:5432/orbit?schema=public` | Prisma database connection. Compose fixes it to the `postgres` service, not the host's `localhost`. | Yes: connection password | Recreate API; coordinate database credentials first |
| `JWT_SECRET` | `secret` | Required; no default | Signs user authentication and, by default, derives the orchestration signing key. Generate with `openssl rand -base64 32`. | Yes | Recreate API; existing signed tokens may become invalid |
| `RUNNER_ORCHESTRATION_JWT_SECRET` | `secret` | Optional; derived from `JWT_SECRET` when empty | Independent signing key for the 15-minute runner/session orchestration proofs. | Yes | Recreate API; outstanding proofs may become invalid |
| `ACCESS_TOKEN_TTL` | `duration` | Optional; `7d` | User access-token lifetime, using a duration such as `1h`, `24h`, or `7d`. Refresh tokens last 30 days. | No | Recreate API; applies to newly issued access tokens |
| `PROVIDER_SECRET_KEY` | `secret` | Required by Compose; no default | AES-256-GCM master key for stored provider credentials, account-pool logins and the Google sign-in client secret. Generate independently with `openssl rand -base64 32`. | Yes | Recreate API only after planning key migration; replacing it makes existing encrypted credentials unreadable |
| `PORT` | `integer` | Standalone default / example `3000`; Compose fixes `3000` | API listener port. A Compose change also needs matching gateway upstreams and health checks. | No | Recreate API and affected gateway |
| `CORS_ORIGINS` | `string` | Compose fixes `http://localhost:2086` | Allowed cross-origin browser origins, comma-separated. The included gateway serves web and API from one origin. | No | Recreate API after changing its service definition |
| `PUBLIC_ORIGIN` | `URL` | Optional; `http://localhost:2086` | External origin in runner installation commands, the runner's built-in server default, control-plane shared-pool routing, the runner link's same-origin address, and the Google sign-in redirect URI. Use the external HTTPS origin for a network deployment. | No | Rebuild web and recreate API; update deployed runners as appropriate, and the redirect URI registered with Google |
| `GA_MEASUREMENT_ID` | `string` | Optional; empty turns usage analytics off | Google Analytics 4 measurement ID (`G-XXXXXXX`) for the web app's usage analytics (`src/web/src/lib/analytics.ts`): route views as route patterns, named core actions (`session_create`, `message_send`, `task_start`, …), other writes as `api_write`, failures as `api_error` and `error_shown`. Set, the web image also lets Google's tag and collection hosts into the pages' Content-Security-Policy; empty loads nothing from Google. | No | Rebuild web |
| `ORBIT_HOMEPAGE` | `boolean` | Optional; `false` | `true` shows Orbit's public homepage to signed-out visitors at `/`, and the Pricing and Privacy links that go with it on the public pages, and lets search engines and AI crawlers read those pages (`/robots.txt`). Anything else sends visitors to sign in and disallows all crawling. The page is Orbit's own, written for orbitd.io. | No | Recreate web |
| `TRUSTED_PROXIES` | `string` | Optional; empty | Addresses and CIDR ranges of the proxies in front of the gateway, separated by commas or spaces: a CDN's published ranges (Cloudflare's are at <https://www.cloudflare.com/ips/>), a load balancer, a TLS proxy on the host. For a Cloudflare-proxied preview gateway, `scripts/update-cloudflare-ranges.sh` prints this value from the same range file it renders for nginx. The API then reads a visitor's own address from `X-Forwarded-For`, past those proxies only: the **From** row of the register approval page, an access token's last-used address, per-visitor limits. The [Claude region check](#claude-region-check) reads Cloudflare's country headers only from those proxies. Empty, a visitor is the address that connected to the gateway, which behind a proxy is the proxy's. An entry that is not an address or a range stops the API at start. | No | Recreate API |
| `VIEWER_STREAMS_MAX` | `integer` | Optional; `2000` | How many live viewer streams (public links' and guests' pages) one apiserver keeps open at once. One past it is refused `429`, and that page follows the session by polling. A visitor has at most 4 on one link and a link at most 200, whatever this says ([self-hosting](self-hosting.md#live-viewers-of-shared-sessions)). A value that is not a whole number of at least 1 stops the API at start. | No | Recreate API |
| `MODEL_CATALOG_URL` | `URL` | Optional; `https://models.dev/api.json` | Source for twice-daily vendor model-list refreshes. Failed fetches retain the shipped lists. | No; avoid embedding credentials in URLs | Recreate API |
| `ORBIT_WATCHES_MODE` → container `ORBIT_WATCHES` | `enum`: `on`, `canary`, `drain`, `off` | Optional; `on` | Watch rollout: `drain` takes no new watches, `off` also stops evaluation/delivery on this API. | No | Recreate API; no migration or runner release |
| `ORBIT_WATCHES_CANARY_OWNERS` | `string` | Optional; empty | Comma-separated account IDs enabled in Watch canary mode. | No; account identifiers are private diagnostic data | Recreate API |
| `ORBIT_WIKI_MODE` → container `ORBIT_WIKI` | `enum`: `on`, `canary`, `off` | Optional; `on` | Wiki rollout. Disabled accounts receive `WIKI_DISABLED` and no Wiki tools/context. | No | Recreate API; no migration or runner release |
| `ORBIT_WIKI_CANARY_OWNERS` | `string` | Optional; empty | Comma-separated account IDs enabled in Wiki canary mode. | No; account identifiers are private diagnostic data | Recreate API |
| `ORBIT_LANDING_HOLD_REPOS` | `string` | Optional; empty turns Hold main off | Comma-separated repository addresses in which one landing may hold its target branch while it is checked ([design](design/parallel-landing-queue.md)). The SSH and HTTPS addresses of one GitHub repository count as the same. There is no value for all repositories; an entry that is not a repository address is ignored and logged. Taking a repository off the list ends its holds. | No; repository names may be private | Recreate API |
| `ORBIT_RUN_STOPPED_WAKE_MODE` → container `ORBIT_RUN_STOPPED_WAKE` | `enum`: `on`, `off` | Optional; `on` | `off` stops the "Run stopped" wake (`TASK_RUN_STOPPED`), which tells a project's lead session when a task's run parks with nothing to wake it. | No | Recreate API; no migration or runner release |
| `ORBIT_RUN_EVENT_PING_SWEEP_MODE` → container `ORBIT_RUN_EVENT_PING_SWEEP` | `enum`: `on`, `off` | Optional; `on` | `off` stops the background sweep that deletes `run_event`'s stored progress pings ([self-hosting](self-hosting.md#stored-progress-pings-after-an-upgrade)). Unset, empty or `on` is on; any other value is off, and the apiserver logs a warning naming the value. | No | Recreate API; no runner release. The additive migration that creates the sweep's state table runs on start either way |
| `DEEPSEEK_API_KEY` | `secret` | Optional; empty turns session naming and recaps off | Asynchronous session title/tag enrichment. When empty, nothing names a session: it keeps the title cut from its first prompt, and neither its provider's key nor the engine running it is asked for one. Session recaps use only this key: when it is empty, recap is off, and a session's own provider key is never spent on one. | Yes | Recreate API |
| `DEEPSEEK_BASE_URL` | `URL` | Optional; `https://api.deepseek.com` | Endpoint for title/tag enrichment. | No; avoid credential-bearing URLs | Recreate API |
| `DEEPSEEK_MODEL` | `string` | Optional; `deepseek-chat` | Model used for title/tag enrichment. | No | Recreate API |
| `APNS_KEY` | `secret` (base64) | Optional; empty disables APNs unless environment keys are configured | Base64-encoded contents of the Apple `AuthKey_XXXX.p8` key. Default for both APNs environments; needs the key/team identifiers. | Yes | Recreate API |
| `APNS_KEY_ID` | `string` | Required with `APNS_KEY`; otherwise empty | Default Apple push authentication key identifier. | No; redact in public diagnostics | Recreate API |
| `APNS_SANDBOX_KEY` | `secret` (base64) | Optional; falls back to `APNS_KEY` when both sandbox settings are empty | Base64 `.p8` key authorized for sandbox APNs. Set together with `APNS_SANDBOX_KEY_ID`. | Yes | Recreate API |
| `APNS_SANDBOX_KEY_ID` | `string` | Required with `APNS_SANDBOX_KEY`; otherwise empty | Sandbox signing key identifier. A partial override disables this environment rather than mixing credentials. | No; redact in public diagnostics | Recreate API |
| `APNS_PRODUCTION_KEY` | `secret` (base64) | Optional; falls back to `APNS_KEY` when both production settings are empty | Base64 `.p8` key authorized for production APNs. Set together with `APNS_PRODUCTION_KEY_ID`. | Yes | Recreate API |
| `APNS_PRODUCTION_KEY_ID` | `string` | Required with `APNS_PRODUCTION_KEY`; otherwise empty | Production signing key identifier. A partial override disables this environment rather than mixing credentials. | No; redact in public diagnostics | Recreate API |
| `APNS_TEAM_ID` | `string` | Required when APNs is enabled; otherwise empty | Apple developer team identifier. | No; redact in public diagnostics | Recreate API |
| `APNS_BUNDLE_ID` | `string` | Optional; `io.orbitd.app` | APNs topic matching the iOS application's bundle ID. | No | Recreate API |
| `APPLE_SIGN_IN_CLIENT_IDS` | `string` | Optional; empty turns native Sign in with Apple off | Comma-separated bundle IDs an Apple identity token may be issued to, such as `io.orbitd.app`. Set, the iOS and macOS apps offer Sign in with Apple. | No | Recreate API |
| `APPLE_SIGN_IN_WEB_CLIENT_ID` | `string` | Optional; empty turns web Sign in with Apple off | Apple Services ID for the web Sign in with Apple flow, such as `io.orbitd.web`. Register `${PUBLIC_ORIGIN}/api/auth/apple/callback` as its Return URL in Apple Developer and group it under the primary App ID so Apple IDs match across web and iPhone. | No | Recreate API |
| `APPLE_SIGN_IN_SIGNUP` | `string` | Optional; empty | `open` lets an Apple ID with no Orbit account open one at its first sign-in. Anything else signs in only existing accounts. | No | Recreate API |
| `APPLE_SIGN_IN_TEAM_ID` | `string` | Optional; empty | Apple developer team identifier for the Sign in with Apple key. | No; redact in public diagnostics | Recreate API |
| `APPLE_SIGN_IN_KEY_ID` | `string` | Optional; empty | Identifier of the Sign in with Apple key. | No; redact in public diagnostics | Recreate API |
| `APPLE_SIGN_IN_KEY` | `secret` (base64) | Optional; empty | Base64 of the Sign in with Apple `AuthKey_XXXX.p8`. With the team and key IDs, the server revokes an account's Apple sign-in when the account is deleted, as Apple requires. | Yes | Recreate API |
| `FCM_PROJECT_ID` | `string` | Optional; empty disables Android push | Target Firebase project with Cloud Messaging HTTP v1 enabled, independent of the APNs values. | No; redact in public diagnostics | Recreate API |
| `FCM_CLIENT_EMAIL` | `string` | Required when FCM is enabled; otherwise empty | Service-account `client_email` authorized for that project. | No; redact in public diagnostics | Recreate API |
| `FCM_PRIVATE_KEY` | `secret` (base64) | Required when FCM is enabled; otherwise empty | Base64 of the service account's PEM `private_key`, not of the whole JSON file. | Yes | Recreate API |
| `WEB_PUSH_PUBLIC_KEY` | `string` (base64url) | Optional; empty disables browser notifications | VAPID public key (uncompressed P-256) browsers subscribe with. Keep it: a new key pair makes every browser subscribe again. Needs HTTPS and outbound internet to the browsers' push services. | No | Recreate API |
| `WEB_PUSH_PRIVATE_KEY` | `secret` (base64url) | Required when `WEB_PUSH_PUBLIC_KEY` is set | The matching 32-byte VAPID private key that signs every push. | Yes | Recreate API |
| `WEB_PUSH_SUBJECT` | `string` (URL or `mailto:`) | Optional; `https://orbitd.io` | How the push services can reach the sender, sent in each push's VAPID claim. | No | Recreate API |
| `FCM_ANDROID_PACKAGE` | `string` | Optional; `io.orbitd.android` | Exact Android application ID permitted to receive push. Use `io.orbitd.android.debug` for the debug client. | No | Recreate API |
| `ORBIT_SOURCE_SHA` | `string` (40 lowercase hex) | Optional in a Git checkout; required without Git metadata | Source commit stamped into downloadable runner binaries and their advertised capability revision at web-image build time. | No | Rebuild web for each source revision |
| `ORBIT_RUNNER_SOURCE` | `string` (path in the build context) | Optional; `.` | The tree the web image builds the downloadable runner from. The upgrade skill sets it to `.runner-release`, the newest `v*` release tag's tree it unpacks there, so `/dl` serves the released runner and not the deployed tree's ([Runner binaries come from the release tag](release-process.md#runner-binaries-come-from-the-release-tag)). | No | Rebuild web |
| `ORBIT_RUNNER_SOURCE_SHA` | `string` (40 lowercase hex) | Optional; empty uses `ORBIT_SOURCE_SHA` | The commit of the tree `ORBIT_RUNNER_SOURCE` names, stamped into the downloadable runner binaries in place of `ORBIT_SOURCE_SHA`. Set by the upgrade skill with `ORBIT_RUNNER_SOURCE`; leave both unset in `.env`. | No | Rebuild web |
| `RUNNER_RELEASE_DL_URL` | `URL` | Optional; `http://web/dl/` | Where the API reads the runner release manifests it states to a linked runner in Welcome and HeartbeatAck, as `GET /api/runner/release` answers them. Read at most once a minute, for at most two seconds; while unreadable, runners ask the route over HTTPS. | No | Recreate API |
| `ORBIT_CLAUDE_OPENAI_GATEWAY` | `boolean` (`true` only) | Optional; off | Claude Code on an OpenAI API key, through the API server's own gateway at `/api/gw/anthropic` ([design](claude-engine-openai-gateway-design.md)). `true` turns it on: an OpenAI key's engines become Codex (still the default), Claude Code and OpenCode, an OpenAI-compatible (Chat Completions) key's become Kimi (still the default), Claude Code and OpenCode ([design §10](claude-engine-openai-gateway-design.md#10-openai-compatible-keys-through-chat-completions)), and a Claude Code session on one is handed `PUBLIC_ORIGIN` + `/api/gw/anthropic` and a session token, never the key. Absent, empty, `false` or any other value is off: no key's engines or dispatch environment change, and the gateway refuses every token. Turning it off stops the running sessions' requests at once. | No | Recreate API |
| `ORBIT_CLAUDE_CODEX_LOGIN_GATEWAY` | `boolean` (`true` only) | Optional; off | Claude Code on the account owner's own Codex login pool (their own ChatGPT accounts), through the same `/api/gw/anthropic` gateway ([design §9](claude-engine-openai-gateway-design.md#9-claude-code-on-the-owners-own-codex-login-pool-p2b)). Separate from `ORBIT_CLAUDE_OPENAI_GATEWAY`, and either works without the other. `true` turns it on: a Codex pool its owner made and did not share runs Codex (still the default) and Claude Code; a Claude Code session on one runs on an account its owner signed in, is handed `PUBLIC_ORIGIN` + `/api/gw/anthropic` and the pool's session token, never an account's token, and its requests go to ChatGPT's Codex backend as Claude Code's own, with no Codex prompt or user agent. A shared pool, or somebody else's, is never offered Claude Code. Absent, empty, `false` or any other value is off: no pool's engines or dispatch environment change, and the gateway refuses such tokens. Using a ChatGPT account outside the official Codex CLI may lead OpenAI to restrict the account. | No | Recreate API |
| `ORBIT_SESSION_RELEASE_V1` | `on` only | Optional; off | Tells runners that this deployment serves the runner protocol in which a failed turn and a session's release are two reports (`session-release/v1`, [plan step 6.2](session-three-state-plan.md#9-phase-6-runner-protocol)). `on` puts `sessionReleaseV1: true` in every heartbeat answer, and a runner from a release that knows it declares the protocol only while its latest answer says so. Absent, empty or any other value is off: runners report failed turns and run ends as before. The server serves either protocol whatever the switch says. **Turn it on only once every apiserver replica runs a release that serves the protocol.** An older replica would release a held failed turn as a stop and lose the failure and its retry. **Turn it off before going back to a release older than that one.** See [Upgrading](self-hosting.md#the-runner-protocol-switch). | No | Recreate API |
| `ORBIT_GATEWAY_UPSTREAM_HOSTS` | `string` | Optional; empty | The hosts, besides `api.openai.com`, that the `/api/gw/anthropic` gateway may send an OpenAI or OpenAI-compatible key's requests to ([design §5.3](claude-engine-openai-gateway-design.md)): host names, comma- or space-separated, such as `responses.example.org`. The gateway calls a key's endpoint only over https, only on one of these hosts, and only when every address the host resolves to is public: private, loopback, link-local and other non-public addresses are refused before anything connects, and a redirect is never followed. A key whose endpoint is anywhere else is not offered Claude Code. Read at each request. | No | Recreate API |
| `ORBIT_MODELS_ENABLED` | `boolean` (`true` only) | Optional; off | Orbit's own models, on a DeepSeek key the server holds, through its gateway at `/api/gw/models` ([design](orbit-models-design.md)). Absent, empty, `false` or any other value is off: the path, `/api/orbit-models/credit` and `/api/admin/orbit-models/usage` answer as routes that do not exist, and nothing else changes. With it on, a person with no model of their own is offered them, and can accept a free credit of $0.50 (¥3.50) once, which lasts 30 days; every request is held before sending, settled once into `orbit_model_usage`, and refused with `402 billing_error` when the account has no credit left. With `ORBIT_BILLING_ENABLED` on too, an owner can let the account's balance pay after the credit, up to a monthly limit ([design §6.2](orbit-models-design.md#62-balance)). | No | Recreate API |
| `ORBIT_MODELS_DEEPSEEK_API_KEY` | `secret` | Needed for `ORBIT_MODELS_ENABLED`; empty | The DeepSeek key Orbit models run on. It is sent to `https://api.deepseek.com` and nowhere else: a session gets a token of its own in its place. Use a key apart from `DEEPSEEK_API_KEY`, so that the two costs can be told apart. While it is empty the gateway refuses every request. | Yes | Recreate API |
| `ORBIT_MODELS_FREE_DAILY_LIMIT_USD` | `number` (US dollars) | Optional; `50` | The most that all free use of Orbit models on this server may cost at DeepSeek in a UTC day, requests still running included ([design §6.1](orbit-models-design.md#61-free-credit)). Past it, free requests are refused with `402 billing_error` and the code `ORBIT_MODELS_FREE_DAILY_LIMIT` until the next UTC day. `0` stops all free use. A value that is not a plain amount, such as `$20`, counts as unset. | No | Recreate API |

Use the host names `ORBIT_WATCHES_MODE` and `ORBIT_WIKI_MODE`, not `ORBIT_WATCHES` or `ORBIT_WIKI`:
agent sessions already carry the latter variables, and shell precedence could accidentally change a
deployment's rollout. See [Watch rollout](watch-rollout.md) for mode transitions.

Supply `ORBIT_SOURCE_SHA` for a single build rather than saving it in `.env`, where it becomes stale:

```bash
ORBIT_SOURCE_SHA="$(git rev-parse HEAD)" docker compose up -d --build web
```

Keep `JWT_SECRET` and `PROVIDER_SECRET_KEY` in a protected backup alongside the database recovery plan.
They have different jobs; generate them independently. Consult the [security policy](../SECURITY.md)
before changing credential storage or the runner/server trust boundary.

### Apple push credentials

TestFlight and App Store tokens use production APNs; development builds use sandbox APNs. Apple keys
may be restricted to one environment. Use an unrestricted default `APNS_KEY` / `APNS_KEY_ID` pair, or
configure separate sandbox and production pairs above, all under `APNS_TEAM_ID`. The stored device
environment selects both the host and the signing credentials; never relabel tokens to accommodate a key.

An environment with incomplete credentials is skipped and warned once per API process. If Apple returns
`403 BadEnvironmentKeyInToken`, that environment is disabled until the API restarts, with one warning
naming the environment and host. Other environments and push channels continue; device registrations
are preserved. Requests already in flight may also fail. The server cannot discover a key's environment
restriction before Apple's first rejection. Correct the credentials and recreate the API to resume sends.

### Google sign-in

Google sign-in has no environment variables. Its settings (the switch, the Google OAuth client ID and secret,
and who may sign in with Google) are stored in the database. An administrator enters them under
**Admin → Sign-in** in the web UI, and a change applies from the next request, with no rebuild or restart.
Nothing in `.env` turns it on: until an administrator does, no login page offers Google.

Two deployment values matter to it:

- `PUBLIC_ORIGIN` decides the redirect URI, `${PUBLIC_ORIGIN}/api/auth/google/callback`. **Admin → Sign-in**
  shows it, and it must be registered on the Google client exactly as shown. After changing `PUBLIC_ORIGIN`,
  register the new redirect URI with Google too.
- `PROVIDER_SECRET_KEY` encrypts the saved client secret. After replacing the key, enter the client secret
  again under **Admin → Sign-in**.

See [Google sign-in](self-hosting.md#google-sign-in) for the Google Cloud console steps and who can sign in.

### Sign in with Apple

The iOS and macOS apps offer Sign in with Apple when `APPLE_SIGN_IN_CLIENT_IDS` names their bundle ID
(`io.orbitd.app`), and the web login page offers Sign in with Apple when `APPLE_SIGN_IN_WEB_CLIENT_ID`
names an Apple Services ID grouped under that App ID (with `${PUBLIC_ORIGIN}/api/auth/apple/callback`
registered as its Return URL). Nothing turns it on by default. An Apple ID signs in to the account it is
linked to. At its first sign-in it links to the account with its email when Apple vouches for that address
(an `icloud.com`, `me.com`, `mac.com` or Hide My Email address); otherwise, with `APPLE_SIGN_IN_SIGNUP=open`,
it opens a new account.

App Store builds need the Sign in with Apple key as well (`APPLE_SIGN_IN_TEAM_ID`, `APPLE_SIGN_IN_KEY_ID`,
`APPLE_SIGN_IN_KEY`): when a person deletes their account, the server uses it to revoke the app's access at Apple.
Create the key under **Certificates, Identifiers & Profiles → Keys** with Sign in with Apple enabled for the
`io.orbitd.app` App ID. `PROVIDER_SECRET_KEY` encrypts the token kept for that.

### Drive storage

Attachment bytes live outside PostgreSQL: one copy per content, named by its sha256 ([design](drive-design.md)).
`local` keeps them under `./data/files`, which Compose mounts at `/var/lib/orbit/files`; `s3` keeps them in an
S3-compatible bucket addressed path-style under `files/`. Uploads are written to the files directory's `tmp/` first
with either backend. An invalid backend, an incomplete S3 configuration, or an endpoint that is not `http://` or
`https://` stops the API at start with the reason. Each `ORBIT_DRIVE_*` variable here was `ORBIT_DOCUMENTS_*`
while the drive was called Documents, and `ORBIT_FILES_*` before that: the older names are still read, in that order, by
the API, the Compose file, the backup sidecar and the mount daemon (`ORBIT_DRIVE_MOUNT_TOKEN`), whenever the newer one is
unset or empty, so an `.env` written before keeps working. A deployment that sets an older name needs no change at
upgrade, and can rename the line at its own pace.

| Variable | Type | Required / default | Purpose | Secret? | Apply change |
| --- | --- | --- | --- | --- | --- |
| `ORBIT_DRIVE_BACKEND` | `enum`: `local`, `s3` | Optional; `local` | Where new attachment bytes are stored. `local` is `./data/files` in Compose. | No | Recreate API; existing bytes stay where they were written and remain readable through their store |
| `ORBIT_DRIVE_DIR` | `path` | Optional; `/var/lib/orbit/files` | The local store's directory and the upload staging directory (`tmp/` inside it). In Compose it is the mount of `./data/files`. | Holds user data | Recreate API |
| `ORBIT_DRIVE_S3_ENDPOINT` | `URL` | Required with `ORBIT_DRIVE_BACKEND=s3`; otherwise empty | The bucket's endpoint, such as `https://s3.eu-west-1.amazonaws.com`. | No; avoid credential-bearing URLs | Recreate API |
| `ORBIT_DRIVE_S3_BUCKET` | `string` | Required with `s3`; otherwise empty | Bucket name. Objects are addressed path-style under `files/`. | No | Recreate API |
| `ORBIT_DRIVE_S3_REGION` | `string` | Optional with `s3`; `us-east-1` | Signing region. | No | Recreate API |
| `ORBIT_DRIVE_S3_ACCESS_KEY_ID` | `secret` | Required with `s3`; otherwise empty | Access key ID for the bucket. | Yes | Recreate API |
| `ORBIT_DRIVE_S3_SECRET_ACCESS_KEY` | `secret` | Required with `s3`; otherwise empty | Secret access key for the bucket. | Yes | Recreate API |
| `ORBIT_DRIVE_S3_MIRROR` | `0` or `1` | Optional; `0` | Set to `1` to copy the bucket's `files/` prefix to `<ORBIT_BACKUP_SYNC_TARGET>-bucket` and schedule S3 mirror pruning. The sidecar uses the same S3 endpoint, bucket, region and key pair listed above. | No | Recreate `pgbackup` and `apiserver` |
| `ORBIT_DRIVE_S3_DIRECT_ENDPOINT` | `URL` | Optional, with `s3` only; empty means off | Turns on direct chunk transfer: the bucket's endpoint as runners and mount daemons reach it, which need not be the address the API uses. Runners that support it then PUT and GET Drive chunks of 1 MiB and more straight to and from the bucket through presigned URLs valid for five minutes, and the API stops carrying those bytes. Give it exactly as callers will send it: the signature covers its host and port. Any S3 store may set it, self-hosted ones included; see the notes below this table. Set with `ORBIT_DRIVE_BACKEND=local`, it stops the API at start. | No; avoid credential-bearing URLs | Recreate API |
| `ORBIT_DRIVE_S3_DIRECT_ACCESS_KEY_ID` | `secret` | Optional; the store's key pair when empty | Access key ID that signs the direct-transfer URLs. It appears in every URL, so use a user of its own, allowed only the bucket's `incoming/` and `files/` prefixes, which can be rotated without touching the store's key. Set together with its secret, or not at all. | Yes | Recreate API |
| `ORBIT_DRIVE_S3_DIRECT_SECRET_ACCESS_KEY` | `secret` | Optional; the store's key pair when empty | Secret access key of the signing user. | Yes | Recreate API |
| `ORBIT_DRIVE_ACCOUNT_QUOTA_BYTES` | `integer` (bytes) | Optional; empty means no limit | The most one account's Drive may keep — current files, older versions, Trash and uploads in progress, each content counted once — unless an administrator set the account's own quota on Admin → Users. Past it a Drive upload or mount write is refused with `507` and the code `DRIVE_STORAGE_FULL`. Attachments are never limited. A self-hosted deployment needs none. | No | Recreate API |
| `ORBIT_DRIVE_STORE_QUOTA_BYTES` | `integer` (bytes) | Optional with `s3` | The S3 store's configured capacity across all accounts. Drive → Storage warns at 80% based on S3 blob bytes recorded by Orbit, cached for three minutes. The storage backend enforces its own limit. | No | Recreate API |
| `ORBIT_DOCUMENTS_BACKEND` | as `ORBIT_DRIVE_BACKEND` | Deprecated; read only while `ORBIT_DRIVE_BACKEND` is unset or empty | The name while the drive was called Documents. Use `ORBIT_DRIVE_BACKEND`. | As `ORBIT_DRIVE_BACKEND` | As `ORBIT_DRIVE_BACKEND` |
| `ORBIT_DOCUMENTS_S3_ENDPOINT` | as `ORBIT_DRIVE_S3_ENDPOINT` | Deprecated; read only while `ORBIT_DRIVE_S3_ENDPOINT` is unset or empty | The name while the drive was called Documents. Use `ORBIT_DRIVE_S3_ENDPOINT`. | As `ORBIT_DRIVE_S3_ENDPOINT` | As `ORBIT_DRIVE_S3_ENDPOINT` |
| `ORBIT_DOCUMENTS_S3_BUCKET` | as `ORBIT_DRIVE_S3_BUCKET` | Deprecated; read only while `ORBIT_DRIVE_S3_BUCKET` is unset or empty | The name while the drive was called Documents. Use `ORBIT_DRIVE_S3_BUCKET`. | As `ORBIT_DRIVE_S3_BUCKET` | As `ORBIT_DRIVE_S3_BUCKET` |
| `ORBIT_DOCUMENTS_S3_REGION` | as `ORBIT_DRIVE_S3_REGION` | Deprecated; read only while `ORBIT_DRIVE_S3_REGION` is unset or empty | The name while the drive was called Documents. Use `ORBIT_DRIVE_S3_REGION`. | As `ORBIT_DRIVE_S3_REGION` | As `ORBIT_DRIVE_S3_REGION` |
| `ORBIT_DOCUMENTS_S3_ACCESS_KEY_ID` | as `ORBIT_DRIVE_S3_ACCESS_KEY_ID` | Deprecated; read only while `ORBIT_DRIVE_S3_ACCESS_KEY_ID` is unset or empty | The name while the drive was called Documents. Use `ORBIT_DRIVE_S3_ACCESS_KEY_ID`. | Yes | As `ORBIT_DRIVE_S3_ACCESS_KEY_ID` |
| `ORBIT_DOCUMENTS_S3_SECRET_ACCESS_KEY` | as `ORBIT_DRIVE_S3_SECRET_ACCESS_KEY` | Deprecated; read only while `ORBIT_DRIVE_S3_SECRET_ACCESS_KEY` is unset or empty | The name while the drive was called Documents. Use `ORBIT_DRIVE_S3_SECRET_ACCESS_KEY`. | Yes | As `ORBIT_DRIVE_S3_SECRET_ACCESS_KEY` |
| `ORBIT_DOCUMENTS_S3_MIRROR` | as `ORBIT_DRIVE_S3_MIRROR` | Deprecated; read only while `ORBIT_DRIVE_S3_MIRROR` is unset or empty | The name while the drive was called Documents. Use `ORBIT_DRIVE_S3_MIRROR`. | As `ORBIT_DRIVE_S3_MIRROR` | As `ORBIT_DRIVE_S3_MIRROR` |
| `ORBIT_DOCUMENTS_STORE_QUOTA_BYTES` | as `ORBIT_DRIVE_STORE_QUOTA_BYTES` | Deprecated; read only while `ORBIT_DRIVE_STORE_QUOTA_BYTES` is unset or empty | The name while the drive was called Documents. Use `ORBIT_DRIVE_STORE_QUOTA_BYTES`. | As `ORBIT_DRIVE_STORE_QUOTA_BYTES` | As `ORBIT_DRIVE_STORE_QUOTA_BYTES` |
| `ORBIT_FILES_BACKEND` | as `ORBIT_DRIVE_BACKEND` | Deprecated; read only while `ORBIT_DRIVE_BACKEND` and `ORBIT_DOCUMENTS_BACKEND` are unset or empty | The oldest name. Use `ORBIT_DRIVE_BACKEND`. | As `ORBIT_DRIVE_BACKEND` | As `ORBIT_DRIVE_BACKEND` |
| `ORBIT_FILES_S3_ENDPOINT` | as `ORBIT_DRIVE_S3_ENDPOINT` | Deprecated; read only while `ORBIT_DRIVE_S3_ENDPOINT` and `ORBIT_DOCUMENTS_S3_ENDPOINT` are unset or empty | The oldest name. Use `ORBIT_DRIVE_S3_ENDPOINT`. | As `ORBIT_DRIVE_S3_ENDPOINT` | As `ORBIT_DRIVE_S3_ENDPOINT` |
| `ORBIT_FILES_S3_BUCKET` | as `ORBIT_DRIVE_S3_BUCKET` | Deprecated; read only while `ORBIT_DRIVE_S3_BUCKET` and `ORBIT_DOCUMENTS_S3_BUCKET` are unset or empty | The oldest name. Use `ORBIT_DRIVE_S3_BUCKET`. | As `ORBIT_DRIVE_S3_BUCKET` | As `ORBIT_DRIVE_S3_BUCKET` |
| `ORBIT_FILES_S3_REGION` | as `ORBIT_DRIVE_S3_REGION` | Deprecated; read only while `ORBIT_DRIVE_S3_REGION` and `ORBIT_DOCUMENTS_S3_REGION` are unset or empty | The oldest name. Use `ORBIT_DRIVE_S3_REGION`. | As `ORBIT_DRIVE_S3_REGION` | As `ORBIT_DRIVE_S3_REGION` |
| `ORBIT_FILES_S3_ACCESS_KEY_ID` | as `ORBIT_DRIVE_S3_ACCESS_KEY_ID` | Deprecated; read only while `ORBIT_DRIVE_S3_ACCESS_KEY_ID` and `ORBIT_DOCUMENTS_S3_ACCESS_KEY_ID` are unset or empty | The oldest name. Use `ORBIT_DRIVE_S3_ACCESS_KEY_ID`. | Yes | As `ORBIT_DRIVE_S3_ACCESS_KEY_ID` |
| `ORBIT_FILES_S3_SECRET_ACCESS_KEY` | as `ORBIT_DRIVE_S3_SECRET_ACCESS_KEY` | Deprecated; read only while `ORBIT_DRIVE_S3_SECRET_ACCESS_KEY` and `ORBIT_DOCUMENTS_S3_SECRET_ACCESS_KEY` are unset or empty | The oldest name. Use `ORBIT_DRIVE_S3_SECRET_ACCESS_KEY`. | Yes | As `ORBIT_DRIVE_S3_SECRET_ACCESS_KEY` |
| `ORBIT_FILES_S3_MIRROR` | as `ORBIT_DRIVE_S3_MIRROR` | Deprecated; read only while `ORBIT_DRIVE_S3_MIRROR` and `ORBIT_DOCUMENTS_S3_MIRROR` are unset or empty | The oldest name. Use `ORBIT_DRIVE_S3_MIRROR`. | As `ORBIT_DRIVE_S3_MIRROR` | As `ORBIT_DRIVE_S3_MIRROR` |
| `ORBIT_FILES_STORE_QUOTA_BYTES` | as `ORBIT_DRIVE_STORE_QUOTA_BYTES` | Deprecated; read only while `ORBIT_DRIVE_STORE_QUOTA_BYTES` and `ORBIT_DOCUMENTS_STORE_QUOTA_BYTES` are unset or empty | The oldest name. Use `ORBIT_DRIVE_STORE_QUOTA_BYTES`. | As `ORBIT_DRIVE_STORE_QUOTA_BYTES` | As `ORBIT_DRIVE_STORE_QUOTA_BYTES` |

With `local`, `./data/files` is the only copy of those bytes: it is not in PostgreSQL or in any local backup. The
off-host mirror copies it to `<target>-files` beside the archive; with `s3`, the bucket's versioning or replication
is what protects them. See [File retention and quota](self-hosting.md#file-retention-and-quota) for expiry and
[Attachment files](postgres-backup-restore.md#attachment-files) for the restore order.

**Direct chunk transfer** (`ORBIT_DRIVE_S3_DIRECT_ENDPOINT`; design in
[drive-direct-s3-transfer-design.md](drive-direct-s3-transfer-design.md)). Unset, nothing changes: every Drive chunk
goes through the API. Set, on any S3 store, Orbit Cloud's or a self-hosted one:

- Runners and mount daemons must reach the endpoint on the network. It can be plain HTTP on an internal network; chunk
  bytes and the signed URLs then cross that network in clear. Browsers do not use it.
- With direct writes the bucket, not the API, checks that a chunk's bytes hash to its name, and that a PUT signed
  `If-None-Match: *` only ever creates its key. So the API probes the endpoint at start and every hour, under
  `incoming/`: a body with one byte changed, a checksum other than the signed one and a missing checksum must each be
  refused; an accepted body must come back on `HEAD` with the SHA-256 the bucket computed and the metadata the URL
  signed; a second PUT to that key must be refused and leave the object as it is, and a changed body must be answered
  exactly as it was before the key existed; a copy source the URL did not sign must copy nothing. While the last probe
  has not passed, chunks go through the API as if the setting were unset. The result is a log line
  (`direct chunk transfer is on` / `is off … the integrity probe failed: <why>`) and the metric
  `orbit_drive_direct_probe_passed`. A store that fails any of these never gets direct transfer. Ceph RGW 20.2 passes.
  VersityGW 1.10 does not: it says that a key exists before it has checked the body, which would tell a caller that
  has no bytes what the bucket keeps.
- Writers PUT each chunk straight to its name under `files/`, and nothing is copied. A chunk whose name is already
  taken goes to a key of its own under `incoming/`, which the API copies under `files/` inside the bucket when the
  bytes are not kept yet, and deletes. Add a lifecycle rule to the bucket that expires `incoming/` objects after
  1 day, for PUTs that are never confirmed, and **none on `files/`**: an unconfirmed PUT there is found by the API's
  hourly sweep and deleted with the bytes nothing holds, after the grace period of
  [file retention](self-hosting.md#file-retention-and-quota).
- What an account's direct PUTs may still write counts against its Drive quota from the grant until the chunk is
  confirmed or its URL closes.
- The signing user needs `PutObject` and `GetObject` on `incoming/*` and on `files/*`. The store's own key pair still
  does every `HEAD`, copy and delete.

### Wiki worker and System model

The `wiki-worker` service runs the apiserver image with another command and calls the wiki's System model: the
deployment's own endpoint speaking the Anthropic Messages API, such as vLLM. These variables are passed to
`wiki-worker` only. The API container never receives the model's address or key; it reads the model's name and
state from the status row the worker writes.

| Variable | Type | Required / default | Purpose | Secret? | Apply change |
| --- | --- | --- | --- | --- | --- |
| `ORBIT_WIKI_MODEL_BASE_URL` | `URL` | Optional; empty means no System model | The endpoint. Calls go to `{base}/v1/messages` and the worker probes `{base}/health` every 10 seconds. Use an address the `wiki-worker` container can reach. | No, but it is never shown to clients; avoid credential-bearing URLs | Recreate `wiki-worker` |
| `ORBIT_WIKI_MODEL_API_KEY` | `secret` | Required with the base URL | Sent as `Authorization: Bearer`. | Yes | Recreate `wiki-worker` |
| `ORBIT_WIKI_MODEL` | `string` | Required with the base URL | The model name sent with every call; the only part of the configuration clients see. | No | Recreate `wiki-worker` |
| `ORBIT_WIKI_MODEL_CONCURRENCY` | `integer` | Optional; `4` | The most model requests in flight at once, across every wiki space. | No | Recreate `wiki-worker` |
| `ORBIT_WIKI_MODEL_THINKING` | `enum`: `disabled`, `enabled`, empty | Optional; empty | `disabled` or `enabled` is sent as `"thinking": {"type": "<value>"}` in the body of every call. Empty sends no `thinking` field, so the endpoint decides; vLLM does not think unless asked. Set `disabled` for an endpoint that thinks by default, such as DeepSeek's V4 models. Any other value is logged as a problem, and no `thinking` field is sent. | No | Recreate `wiki-worker` |

The server runs every account's wiki work in `wiki-worker`; there is no runner path to fall back to, and no
executor switch (`ORBIT_WIKI_EXECUTOR` and `ORBIT_WIKI_EXECUTOR_CANARY_OWNERS` are read by nothing since P11, so an
old `.env` line is harmless). To pause the wiki's model work, stop the worker (`docker compose stop wiki-worker`):
its jobs and model requests wait in the queue, nothing is lost, and the wiki shows the worker as not running until
`docker compose up -d wiki-worker`. To turn the wiki off altogether, use `ORBIT_WIKI_MODE=off` above.

All three of the base URL, key, and model must be set; otherwise the System model reads as unconfigured and the
worker calls nothing. The wiki settings and health line show the model's name and one of these states: up,
unreachable, key refused, unconfigured, or wiki worker not running (no heartbeat for 60 seconds). A refused key
(HTTP 401) stays refused until the worker restarts, so correct the key in `.env` and run
`docker compose up -d wiki-worker`.

The worker runs in Compose's default bridge network, where `127.0.0.1` is the container itself and
`host.docker.internal` is not defined. For a model on the Docker host or a GPU machine, use its LAN or tunnel
address, or give `wiki-worker` an `extra_hosts: ["host.docker.internal:host-gateway"]` entry in a Compose override.
The names deliberately avoid `ANTHROPIC_*`: agent sessions carry those variables, and a deploy run from inside one
would otherwise pick up the session's values.

Until the wiki's jobs move to the server, the worker only probes the model and reports its state; wiki jobs still
run on runners.

### Drive

The drive every account keeps files in and its agents read and write: see
[Drive](self-hosting.md#drive).

| Variable | Type | Required / default | Purpose | Secret? | Apply change |
| --- | --- | --- | --- | --- | --- |
| `ORBIT_DRIVE_ENABLED` | `boolean` (`true` only) | Optional; off. A fresh install writes `false`; an upgrade never writes it. `ORBIT_DOCUMENTS_ENABLED` and then `ORBIT_FILES_ENABLED`, its older names, are read while this is unset or empty | The switch. `true` turns Drive on; absent, empty or `false` is off, and so is any other value, with a warning in the API's log. Off, every drive route answers `404 DOCUMENTS_DISABLED`, `GET /api/auth/capabilities` says `documents.enabled: false` so the clients show no Drive, and sessions have no drive tools. Nothing is deleted. | No | Recreate API |
| `ORBIT_DOCUMENTS_ENABLED` | as `ORBIT_DRIVE_ENABLED` | Deprecated; read only while `ORBIT_DRIVE_ENABLED` is unset or empty | The name while the drive was called Documents. Use `ORBIT_DRIVE_ENABLED`. | No | Recreate API |
| `ORBIT_FILES_ENABLED` | as `ORBIT_DRIVE_ENABLED` | Deprecated; read only while `ORBIT_DRIVE_ENABLED` and `ORBIT_DOCUMENTS_ENABLED` are unset or empty | The oldest name. Use `ORBIT_DRIVE_ENABLED`. | No | Recreate API |

### Billing

Plans that an administrator starts: see [Billing](self-hosting.md#billing).

| Variable | Type | Required / default | Purpose | Secret? | Apply change |
| --- | --- | --- | --- | --- | --- |
| `ORBIT_BILLING_ENABLED` | `boolean` (`true` only) | Optional; off. Neither the install nor an upgrade writes it | The billing switch ([account-balance-design.md §9](account-balance-design.md#9-order-of-work), step 1). `true` turns it on; absent, empty or `false` is off, and so is any other value, with a warning in the API's log. On, only an administrator starts or ends a plan or sets seats or a spend cap, and a team without a started plan has no core-hours, running sandboxes, hosted services, Cloud Machines or default Drive space. Off, the routes that start and end a plan and set a cap answer `404 BILLING_DISABLED`. No money moves either way. | No | Recreate API |
| `ORBIT_BILLING_LIMITS` | `record` or `enforce` | Optional; `record`. Read only while billing is on | What the limits of a plan, or of Free, do when a sandbox or hosted service starts, a sandbox asks for more time, and while they run ([account-balance-design.md §5](account-balance-design.md#5-limits), [Billing](self-hosting.md#billing)). `record` holds, refuses, warns and stops nothing for a limit, and writes to `billing_limit_record` what it would have. `enforce` holds or refuses what does not fit, warns owners, and stops running sandboxes and hosted services at zero; it also puts the Cloud Machines of a team without a started plan to sleep. Any other value is `record`, with a warning in the API's log. Nothing new starts for a team without a started plan under either. | No | Recreate API |

### Workspace machine routing

| Variable | Type | Required / default | Purpose | Secret? | Apply change |
| --- | --- | --- | --- | --- | --- |
| `ORBIT_MULTI_MACHINE_READS` | `boolean` (`true` or `1`) | Optional. Defaults to `false`. | Use workspace machine rows for routing reads. Enable after the [Release N+1 FK cutover](workspace-machines-plan.md#release-n1-rollout). | No | Recreate API |
| `ORBIT_MULTI_MACHINE_ATTACH` | `boolean` (`true` or `1`) | Optional. Defaults to `false`. | Let a workspace attach a second machine and reorder machines. Enable only after `ORBIT_MULTI_MACHINE_READS` is on ([Gate G3](workspace-machines-plan.md#release-gates)). | No | Recreate API |

### Managed runners

Every account's own runner, a container on this host's Docker, given at sign-in: see
[Managed runners](self-hosting.md#managed-runners) for what it is, who gets one and how far a container isolates
it. A fresh install (`scripts/install-server.sh`) writes all three variables; an upgrade never writes any of them,
so a deployment installed before them keeps managed runners off.

| Variable | Type | Required / default | Purpose | Secret? | Apply change |
| --- | --- | --- | --- | --- | --- |
| `ORBIT_MANAGED_RUNNERS_ENABLED` | `boolean` (`true` only) | Optional; off. A fresh install writes `true` | The switch. `true` turns managed runners on; absent, empty or `false` is off, and so is any other value, with a warning in the API's log. Off, no account is given a runner and none is started or woken; nothing is stopped or deleted. | No | Recreate API |
| `ORBIT_MANAGED_RUNNER_BROWSER_ENABLED` | `boolean` (`true` only) | Optional; off. Neither the install nor an upgrade writes it | The Orbit Cloud browser's switch ([runner-browser-design.md §2](runner-browser-design.md#2-the-switch)): `true` lets an account watch and take over its managed runner's Chrome; absent, empty or `false` is off, and so is any other value, with a warning in the API's log. Read only while `ORBIT_MANAGED_RUNNERS_ENABLED` is also on. | No | Recreate API |
| `ORBIT_MANAGED_RUNNER_SANDBOX_ENABLED` | `boolean` (`true` only) | Optional; off. Neither the install nor an upgrade writes it | The Orbit Cloud sandboxes' switch ([sandbox-design.md §3](sandbox-design.md#3-the-switch)): `true` offers agents gVisor sandboxes on the managed runners' Kubernetes cluster; absent, empty or `false` is off, and so is any other value, with a warning in the API's log. Read only while `ORBIT_MANAGED_RUNNERS_ENABLED` is also on and the profile's backend is Kubernetes; under the Docker backend it logs one warning and stays off. | No | Recreate API |
| `ORBIT_MANAGED_RUNNER_PREVIEW_ENABLED` | `boolean` (`true` only) | Optional; off. Neither the install nor an upgrade writes it | The Orbit Cloud sandbox preview URLs switch ([cloud-services-design.md §5](cloud-services-design.md#5-agent-interface-mcp-tools-and-cli)): `true` exposes ports of running Linux sandboxes on `*.PREVIEW_DOMAIN`; absent, empty or `false` is off, and so is any other value, with a warning in the API's log. Read only while `ORBIT_MANAGED_RUNNER_SANDBOX_ENABLED` is also on. | No | Recreate API |
| `ORBIT_MANAGED_RUNNER_SERVICES_ENABLED` | `boolean` (`true` only) | Optional; off. Neither the install nor an upgrade writes it | The Orbit Cloud persistent hosted services switch ([cloud-services-design.md §5](cloud-services-design.md#5-agent-interface-mcp-tools-and-cli)): `true` enables hosted services in `orbit-cloud-services` for every account; absent, empty or `false` is off, and so is any other value, with a warning in the API's log. Read only while `ORBIT_MANAGED_RUNNER_SANDBOX_ENABLED` is also on. | No | Recreate API |
| `ORBIT_SERVICE_BACKUP_S3_ENDPOINT` | `string` (URL) | Optional; empty. Backups are on only when all five `ORBIT_SERVICE_BACKUP_S3_*` values are set | The S3 endpoint App backups go to ([cloud-services-design.md §9.8](cloud-services-design.md#98-off-cluster-backups-step-3)), for Cloudflare R2 `https://<account id>.r2.cloudflarestorage.com`. It must be a public address: the backup Pods upload to it themselves. With only some of the five set, the API starts, backups stay off, and its log names the missing ones. | No | Recreate API |
| `ORBIT_SERVICE_BACKUP_S3_BUCKET` | `string` | As above | A private bucket used for nothing else, with a lock that refuses to delete or overwrite an object for 15 days. The API does not check the lock. | No | Recreate API |
| `ORBIT_SERVICE_BACKUP_S3_REGION` | `string` | As above | The bucket's region; `auto` for Cloudflare R2. | No | Recreate API |
| `ORBIT_SERVICE_BACKUP_S3_ACCESS_KEY_ID` | `string` | As above | The access key that reads and writes the objects of that bucket alone. It must not be able to change the bucket's settings. | No | Recreate API |
| `ORBIT_SERVICE_BACKUP_S3_SECRET_ACCESS_KEY` | `secret` | As above | Its secret. The API signs one request at a time with it and never gives it to a Pod. **It does not decrypt the copies**: that takes Orbit's database and `PROVIDER_SECRET_KEY`, so keep a copy of both off this host before turning backups on. | Yes | Recreate API |
| `ORBIT_OPENCODE_FREE_TRIAL_CLOUD` | `boolean` (`true` only) | Optional; off. Neither the install nor an upgrade writes it | The Orbit Cloud switch of the OpenCode free-model trial, which offers a person with no model of their own one of OpenCode's free models. **Keep it off until OpenCode (Anomaly Innovations) has approved Orbit Cloud's use of its free models in writing**: their terms require that approval first. Absent, empty, `false` or any other value is off, and a managed runner is as it was before the trial: one with only OpenCode installed and nothing signed in and no model key reports `MODEL_UNAVAILABLE` and is not READY, and `GET /api/free-model-trial` answers `MANAGED_RUNNER` for it, so no Cloud user is offered the free model. `true`: such a runner becomes READY with OpenCode recorded as its initial provider, for free-trial sessions only (any other session there still needs a sign-in or a model key, and is refused `MODEL_UNAVAILABLE` as before), and an owner with no real model may be offered the trial on it. A signed-in engine or a model key of the owner's still comes first. Self-hosted runners are not affected either way. | No | Recreate API |
| `ORBIT_MANAGED_RUNNERS_DIR` | `path` | Optional; unset mounts nothing. A fresh install writes `./data/managed-runners` | The managed runners' directory: the API's profile (`profile.json`), the Docker channel's configuration (`channel.json`), token, socket and state. Mounted read-only into the API and read-write into `docker-channel`. | Holds the channel's token | Recreate API and `docker-channel` |
| `COMPOSE_PROFILES` | `string` (comma-separated list) | Optional; unset. A fresh install writes `managed-runners-docker` | Compose's own variable. `managed-runners-docker` runs `docker-channel`, the restricted Docker channel and the only service given the Docker socket. `managed-runner-firewall` adds the runners' host firewall; an install made with `--no-managed-runner-firewall` leaves it out. Compose takes the last value it reads, so keep one line listing every profile. | No | `docker compose up -d docker-channel` |
| `ORBIT_MANAGED_RUNNER_FIREWALL_XTABLES_LOCK` | `path` | Optional; `/dev/null` when unset | The host's `/run/xtables.lock` on a host whose iptables uses the legacy backend, which must share the lock with Docker's own iptables calls. The install writes it only where that backend is in use; the nft backend takes no lock and gets `/dev/null`. The mount refuses to create the path (`create_host_path: false`), because a directory made there would break the host's iptables. | No | Recreate `managed-runner-firewall` |
| `ORBIT_CHANNEL_HOST_DIR` | `path` | Required only by the [remote channel-host file](../deploy/managed-runner/remote-host/compose.yml); written into its `compose.env` by `remote-host.sh`, never set by hand | A [channel host's](self-hosting.md#managed-runners-on-another-host) data directory, holding the channel's `channel.json` and token and the firewall's configuration. | Holds the channel's token | Recreate that host's `docker-channel` and `managed-runner-firewall` |

`profile.json` chooses the Docker backend (`"backend": "docker"`) and sets each runner's CPU, memory, process and
volume limits, its image (by local image ID) and the address it reaches the deployment at. `channel.json` names
the same image and the network `orbit-cloud-runners`, and caps what a runner may be given. After editing either,
run `docker compose up -d --force-recreate docker-channel apiserver`.

### Runner link

Each runner keeps one WebSocket to a link gateway, which is part of this stack. A fresh install and
`/upgrade` generate every value below and append the lines to `.env`; a hand-written `.env` needs one
`/upgrade` run. See [Runner link](self-hosting.md#runner-link) for what the link is, how a runner reaches it, and
the steps to give it [a host name of its own](self-hosting.md#a-link-gateway-of-its-own).

| Variable | Type | Required / default | Purpose | Secret? | Apply change |
| --- | --- | --- | --- | --- | --- |
| `RUNNER_LINK_SIGNING_KEY` | `secret` (base64 PEM) | Required by Compose; no default | Ed25519 private key that signs a runner's one-hour connection tokens. Compose refuses to render without it, naming what to run. | Yes | Recreate `apiserver`; outstanding tokens stay valid for up to an hour unless the old public key is kept |
| `RUNNER_LINK_PUBLIC_KEY` | `secret` (base64 PEM) | Required with the `runner-link` profile; otherwise empty | The public half of the signing key, as `openssl pkey -in runner-link.pem -pubout \| base64 -w0`. Two values, comma-separated, while the signing key is being replaced. | No; it is a public key | Recreate `link-gateway` |
| `RUNNER_LINK_URL` | `string` (`same-origin`, `ws://…`, or `wss://…`) | Optional; empty. A fresh install writes `same-origin` | The address runners are told to connect to. `same-origin` makes each runner connect through the web gateway at the address it reached this server at, decided by `PUBLIC_ORIGIN`. | No | Recreate `apiserver` |
| `RUNNER_LINK_GATEWAY_TOKEN` | `secret` (at least 32 characters) | Optional; empty means link calls are not served | The secret the gateway presents to the apiserver's link-call listener, and to read revoked credentials. | Yes | Recreate `apiserver` and `link-gateway` |
| `RUNNER_LINK_GATEWAY_DIR` | `path` | Optional; `/dev/null` (no volume) on a same-origin link; a directory such as `/srv/orbit/link-gateway` for a link of its own | The gateway's state: `tls/fullchain.pem` and `tls/privkey.pem` for certificates from files, and `acme/` for certificates it obtains itself. Create it before starting. | Contains the TLS private key | Recreate `link-gateway` |
| `RUNNER_LINK_ENV_FILE` | `path` | Optional; `/dev/null`. A same-origin link writes `./deploy/runner-link/behind-web-gateway.env` | An env file merged into `link-gateway`'s environment; on a same-origin link it holds the internal addresses and ports. | No | Recreate `link-gateway` |
| `RUNNER_LINK_BIND` | `string` (address) | Optional; empty publishes on every interface. A same-origin link writes `127.0.0.1` | The host address the gateway's public port binds to. | No | Recreate `link-gateway` |
| `RUNNER_LINK_PORT` | `integer` | Optional; `8443`. A same-origin link writes `0`, a free port nobody uses | The host port for the gateway's own listener. ACME's TLS-ALPN-01 challenge needs `443`. | No | Recreate `link-gateway` |
| `RUNNER_LINK_METRICS_PORT` | `integer` | Optional; `9464`. A same-origin link writes `0` | The loopback-only port serving the gateway's `/metrics`. Keep it closed to the internet. | No | Recreate `link-gateway` |
| `RUNNER_LINK_ACME_DOMAINS` | `string` | Optional; empty | The link's host name for ACME certificates (TLS-ALPN-01), so the gateway obtains and renews them itself. | No | Recreate `link-gateway` |
| `RUNNER_LINK_ACME_EMAIL` | `string` | Optional; empty | Contact address for ACME registration. | No; it is published to the CA | Recreate `link-gateway` |
| `RUNNER_LINK_NATS_URL` | `URL` | Optional; `nats://nats:4222` | Where the apiserver publishes runner hints. | No | Recreate `apiserver` |
| `RUNNER_LINK_INTERNAL_PORT` | `integer` | Optional; Compose `3001` | The port of the apiserver's listener that serves the runner routes to the gateway alone. Never publish it. | No | Recreate `apiserver` and `link-gateway` |
| `RUNNER_LINK_INTERNAL_HOST` | `string` (address) | Optional; Compose `0.0.0.0`, outside Compose `127.0.0.1` | The address that listener binds. Inside the container, `0.0.0.0` means this project's network. | No | Recreate `apiserver` |
| `RUNNER_LINK_NATS_APISERVER_SEED` | `secret` (`SU…`) | Required with the `runner-link` profile; otherwise empty | The apiserver's NATS nkey seed. Given to the apiserver alone. | Yes | Recreate `apiserver` and `nats` |
| `RUNNER_LINK_NATS_APISERVER_KEY` | `string` (`U…`) | Required with the `runner-link` profile; otherwise empty | Its public key, given to `nats` alone. | No | Recreate `nats` |
| `RUNNER_LINK_NATS_GATEWAY_SEED` | `secret` (`SU…`) | Required with the `runner-link` profile; otherwise empty | The link gateway's NATS nkey seed. Given to the gateway alone. | Yes | Recreate `link-gateway` and `nats` |
| `RUNNER_LINK_NATS_GATEWAY_KEY` | `string` (`U…`) | Required with the `runner-link` profile; otherwise empty | Its public key, given to `nats` alone. | No | Recreate `nats` |

Make a NATS pair with `docker compose --profile runner-link run --rm --no-deps link-gateway nkey`, which prints
`seed=SU…` and `public=U…` once and keeps no copy. A seed is a credential: keep the four values with this
deployment's other secrets.

### Claude region check

Before a Claude Code turn that talks to Anthropic (the machine's own Claude sign-in, an Anthropic API key or a Claude
pool), the runner asks the API which country its Claude connection comes out in: one request to
`GET /api/runner/region-check`, sent through the proxy Claude Code uses for `api.anthropic.com`. The API answers from
Cloudflare's headers and Anthropic's [Supported Regions Policy](https://www.anthropic.com/legal/supported-regions), as
copied into Orbit. Where Anthropic doesn't offer Claude, that machine starts no Anthropic-bound Claude turn and no Claude
sign-in. Claude Code turns on other providers' keys are not checked. There is no variable to set; the check depends on
how the deployment is reached:

- **It needs Cloudflare and `TRUSTED_PROXIES`.** The API reads the country from Cloudflare's `CF-IPCountry` header,
  and Ukraine's region from `cf-region-code`, only when the address that connected to the gateway (`X-Real-IP`) is in
  `TRUSTED_PROXIES`. So the deployment has to be behind Cloudflare, with Cloudflare's ranges
  (<https://www.cloudflare.com/ips/>) in `TRUSTED_PROXIES`. From any other address those headers are whatever the client
  wrote, and the API ignores them. `cf-region-code` comes from the zone's **Add visitor location headers** Managed
  Transform; without it, a connection from Ukraine reads as unknown. Orbit bundles no GeoIP database.
- **A deployment without them never blocks.** Without Cloudflare, or with `TRUSTED_PROXIES` not listing it, every check
  answers unknown, and unknown counts as allowed. A check that fails counts the same way. An unknown result keeps a
  machine's last decided result for up to 24 hours, and a deployment that never decides one never blocks.
- **What the check does not see:**
  - Only Claude's own connection. A proxy that comes out in a supported region passes, wherever the machine is.
  - Unknown counts as allowed. A self-hosted deployment without Cloudflare can't tell the region and never blocks.
    Production (orbitd.io) is behind Cloudflare.
  - A runner too old to run the check is not blocked until it updates itself.
  - Managed runners on [an internal route](self-hosting.md#an-internal-route-for-managed-runners-on-kubernetes) reach
    the API without Cloudflare, so their checks read unknown.
  - Who controls the account. Anthropic's terms also restrict companies controlled from unsupported regions; that is
    not a property of a network connection.
  - Anthropic's list is copied into Orbit by hand, with its date and source, and changes with an Orbit release.

For each machine, the API keeps the country and region the last check decided, never an address.

## PostgreSQL and backups

These values are fixed inside Compose unless the table names a host substitution. Changing a
`POSTGRES_*` value does not update users/passwords in an existing data directory; coordinate SQL
credential changes and the API connection rather than deleting or reinitializing the database.

| Variable | Type | Required / default | Purpose | Secret? | Apply change |
| --- | --- | --- | --- | --- | --- |
| `POSTGRES_USER` | `string` | Compose fixes `orbit` | Bootstrap database superuser on first initialization. | No | Initialization setting; existing cluster needs an explicit SQL change |
| `POSTGRES_PASSWORD` | `secret` | Compose fixes `orbit` | Bootstrap password; database port is not published by the included stack. | Yes | Rotate in SQL and update API connection; recreate affected services |
| `POSTGRES_DB` | `string` | Compose fixes `orbit` | Initial application database. | No | Initialization setting; coordinate an existing database change |
| `PGHOST` | `path` | Backup service fixes `/var/run/postgresql` | Backup connection over the shared Unix socket. | No | Recreate backup service after editing Compose |
| `PGUSER` | `string` | Backup service fixes `orbit` | Database role running the backup; matches the bootstrap superuser. | No | Recreate backup service; coordinate database role changes |
| `PGDATABASE` | `string` | Backup service fixes `postgres` | Maintenance database for backup commands. | No | Recreate backup service after editing Compose |
| `ORBIT_BASE_BACKUP_INTERVAL` | `integer` (seconds) | Optional; `86400` | Time between base backups. With `ORBIT_BASE_BACKUP_KEEP` it says how far back a retained backup reaches: a deleted file's bytes go no sooner than max(7 days, interval × (keep + 1)) after its tombstone. | No | Recreate `pgbackup` and `apiserver` |
| `ORBIT_BASE_BACKUP_KEEP` | `integer` (count) | Optional; `2` | Number of base backups retained; retention bounds available recovery history. With the interval, it also sets that grace period. | No | Recreate `pgbackup` and `apiserver` |
| `ORBIT_BACKUP_MIN_FREE_MB` | `integer` (MiB) | Optional; `2048` | Minimum free space to leave; a backup that cannot meet it is skipped with an error. | No | Recreate `pgbackup` |
| `ORBIT_BACKUP_SYNC_TARGET` | `string` | Optional; empty means local only | SSH rsync destination dedicated to the archive. The mirror deletes unrelated destination files. `./data/files` is copied beside it, to `<target>-files`, so the SSH user must be able to create that directory too. | No; redact private host/path | Recreate `pgbackup` |
| `ORBIT_BACKUP_SYNC_SSH_PORT` | `integer` | Optional; `22` | SSH port for the off-host mirror. | No | Recreate `pgbackup` |
| `ORBIT_BACKUP_SSH_DIR` | `path` | Optional; `/root/.ssh` | Host directory mounted read-only at `/ssh`, containing `id_rsa` and `known_hosts` for the mirror. | Contents include a private key | Recreate `pgbackup`; keep host-key checking enabled |
| `ORBIT_BACKUP_S3_TARGET` | `string` (`<bucket>/<prefix>`) | Optional; empty means the archive goes to `ORBIT_BACKUP_SYNC_TARGET` | S3 bucket and prefix the archive is copied to instead, used only by the archive. The copy deletes unrelated objects under the prefix. `ORBIT_BACKUP_SYNC_TARGET` then takes only the files copy. | No | Recreate `pgbackup` |
| `ORBIT_BACKUP_S3_ENDPOINT` | `URL` | Optional; `ORBIT_DRIVE_S3_ENDPOINT` | Endpoint of the archive's bucket. | No | Recreate `pgbackup` |
| `ORBIT_BACKUP_S3_REGION` | `string` | Optional; `ORBIT_DRIVE_S3_REGION` | Region of the archive's bucket. | No | Recreate `pgbackup` |
| `ORBIT_BACKUP_S3_ACCESS_KEY_ID` | `string` | Optional; `ORBIT_DRIVE_S3_ACCESS_KEY_ID` | Access key for the archive's bucket. Give it a key of its own, one the apiserver does not hold. | Yes | Recreate `pgbackup` |
| `ORBIT_BACKUP_S3_SECRET_ACCESS_KEY` | `string` | Optional; `ORBIT_DRIVE_S3_SECRET_ACCESS_KEY` | Secret key for the archive's bucket. | Yes | Recreate `pgbackup` |

The data and local archive live at `./data/postgres` and `./data/pg-archive`. Local backups share the
database disk; configure an off-host copy and test restoration using the
[backup and restore runbook](postgres-backup-restore.md).

## Ports and endpoints

The included stack publishes one port to the host. Everything else is reachable only inside Compose's project
network.

| Port | Service | Reachable from | Purpose |
| --- | --- | --- | --- |
| `2086/tcp` | `gateway` (nginx) | Every host interface, unless the host firewall narrows it | The only public entrance: the web UI, `/api`, `/runner-link` WebSocket upgrades, `/dl` runner downloads, and `/healthz`. |
| `80/tcp` | `web` | The Compose project network | The built web bundle and its `/healthz`. |
| `3000/tcp` | `apiserver` | The Compose project network | The HTTP API, under `/api`. |
| `3001/tcp` | `apiserver` | The Compose project network, while the runner link is configured | The runner-link call listener. It answers the gateway alone and requires `RUNNER_LINK_GATEWAY_TOKEN`; never publish it. |
| `9091/tcp` | `apiserver` | The Compose project network | The internal metrics listener Prometheus scrapes: `GET /metrics` and nothing else, without a token. Never publish it ([Monitoring](self-hosting.md#monitoring)). |
| `5432/tcp` | `postgres` | The Compose project network | PostgreSQL. Not published to the host. |
| `4222/tcp` | `nats` | The Compose project network, under the `runner-link` profile | Runner hints. |
| `8443/tcp` | `link-gateway` | The host, bound by `RUNNER_LINK_BIND`, published as `RUNNER_LINK_PORT` | The link gateway's own WebSocket listener on a link with a host name of its own. A same-origin link sets `RUNNER_LINK_PORT=0` and binds loopback, so nothing useful is published. |
| `9464/tcp` | `link-gateway` | Host loopback only | `/metrics`. Keep it closed to the internet. |
| `9090/tcp` | `prometheus` | The Compose project network, under the `monitoring` profile | Prometheus's API and UI. Not published to the host. |
| `8081/tcp` | `gateway` (nginx) | The Compose project network | nginx's `stub_status` alone, for the `monitoring` profile's nginx-exporter. Not published to the host ([Monitoring](self-hosting.md#the-edge)). |
| `8222/tcp` | `nats` | The Compose project network, under the `runner-link` profile | NATS's monitoring endpoint, read by its health check and by nats-exporter. Not published to the host. |
| `8404/tcp` | `db-proxy` | The Compose project network, with `deploy/db-proxy.yml` | HAProxy's Prometheus exporter, `/metrics` alone. Not published to the host. |
| `9113/tcp` | `nginx-exporter` | The Compose project network, under the `monitoring` profile | The web gateway's counters, for Prometheus. |
| `7777/tcp` | `nats-exporter` | The Compose project network, under the `monitoring` profile | NATS's statistics, for Prometheus. |
| `9100/tcp` | `node-exporter` | The Compose project network, under the `monitoring` profile | The host's metrics, for Prometheus. |
| `9187/tcp` | `postgres-exporter` | The Compose project network, under the `monitoring` profile | PostgreSQL's statistics, for Prometheus. |
| `7300/tcp` | `docker-channel` on a channel host | Only the private addresses named by `--allow-peer` | The remote channel host's control API, over a private link. |
| none | managed runner containers | The `orbit-cloud-runners` network | Runners reach the deployment through the gateway's published port; they publish nothing themselves. |

On the runner machine, Orbit publishes no port: the runner makes outbound HTTPS and WebSocket connections only.

## Data and storage paths

Paths are relative to the deployment checkout unless the row says otherwise. Back them up together, and keep the
two secrets (`JWT_SECRET`, `PROVIDER_SECRET_KEY`) in the same protected backup.

| Path | What it holds | Backup |
| --- | --- | --- |
| `./data/postgres` | The PostgreSQL data directory. | `pgbackup` base backups plus archived WAL. |
| `./data/pg-archive` | `base/` base backups and `wal/` archived WAL segments. | Mirrored to `ORBIT_BACKUP_S3_TARGET`, or else to `ORBIT_BACKUP_SYNC_TARGET`, when set. |
| `./data/files` | Attachment bytes of the local store, and `tmp/` for uploads in flight. Mounted at `/var/lib/orbit/files`. | Copied to `<target>-files` beside the off-host mirror; with `ORBIT_DRIVE_BACKEND=s3`, the bucket holds them instead. |
| `./data/files/tmp` | Upload staging. Each apiserver start removes files there untouched for a day. | No. |
| `./data/monitoring/targets` | Your own Prometheus scrape targets, `ceph/*.yml`, `node/*.yml`, `postgres-standby/*.yml`, `kube-state-metrics/*.yml` and `kubelet/*.yml`, mounted read-only into `prometheus` ([Extra targets](self-hosting.md#extra-targets)). No upgrade or release writes the files. | No built-in backup. |
| `./data/monitoring/targets` | Your own Prometheus scrape targets, `ceph/*.yml`, `node/*.yml`, `postgres-standby/*.yml`, `kube-state-metrics/*.yml` and `kubelet/*.yml`, mounted read-only into `prometheus` ([Extra targets](self-hosting.md#extra-targets)). No upgrade or release writes the files. | No built-in backup. |
| `./data/managed-runners` | `profile.json`, `channel.json`, the channel's token and socket, and runner state. | No built-in backup; losing the token re-issues it, and losing the profile loses the runner limits. |
| `RUNNER_LINK_GATEWAY_DIR` | `tls/` certificates and `acme/` state for the link gateway. | The certificates are renewable; keep them if they come from files. |
| `ORBIT_BACKUP_SSH_DIR` | The mirror's `id_rsa` and `known_hosts`, mounted read-only at `/ssh`. | Keep with the deployment's secrets. |
| `pg-socket` (Docker volume) | The PostgreSQL Unix socket shared by `postgres` and `pgbackup`. | No; it is recreated with the containers. |
| `prometheus-data` (Docker volume) | Prometheus's time series, under the `monitoring` profile. | No; it is history, bounded by its retention. |
| `pg-monitor-secret` (Docker volume) | The password of `orbit_monitor`, the role postgres-exporter signs in with, generated by `pg-monitor-role`. | No; removing the volume generates a new password on the next `up`. |
| `$ORBIT_HOME` (runner machine, default `~/.orbit`) | `config.json` (server URL and runner credential), `user.json` (a CLI login), and `worktrees/` (session checkouts). | No; a runner re-registers, and checkouts are disposable. |

## Retention

What the stack keeps, and for how long. Durations are fixed unless a variable is named.

| Data | Retained | Set by |
| --- | --- | --- |
| Base backups and their WAL | `ORBIT_BASE_BACKUP_KEEP` backups, one every `ORBIT_BASE_BACKUP_INTERVAL` seconds; a deleted file's bytes are freed no sooner than max(7 days, interval × (keep + 1)) after its tombstone. | `ORBIT_BASE_BACKUP_KEEP`, `ORBIT_BASE_BACKUP_INTERVAL` |
| Attachment bytes | Per [File retention and quota](self-hosting.md#file-retention-and-quota): files do not expire; they go with their session, or when deleted in Settings. | Fixed |
| A session in Trash | 30 days, after which an hourly purge deletes it and its events, turns, tool calls, usage, approvals and diff. A file that is pinned or still cited by evidence keeps the session in Trash past the 30 days. Emptying Trash by hand deletes at once. | Fixed (`TRASH_RETENTION_DAYS`) |
| A wiki space's Trash | 365 days; a restore brings entries back. | Fixed |
| User access tokens | `ACCESS_TOKEN_TTL` (default 7 days); a refresh token lasts 30 days. | `ACCESS_TOKEN_TTL` |
| Runner-link connection tokens | One hour; revocations are deleted once every token minted with them has expired. | Fixed |
| Container logs | `100 MB` per container, at most five rotated files (older ones compressed), for every service in the stack. A gateway's access log therefore holds a few days of traffic. | `x-logging` in [docker-compose.yml](../docker-compose.yml) |
| Prometheus's time series | `ORBIT_PROMETHEUS_RETENTION` (default 15 days), and never more than `ORBIT_PROMETHEUS_RETENTION_SIZE` (default 4 GB) on disk, oldest data first. | `ORBIT_PROMETHEUS_RETENTION`, `ORBIT_PROMETHEUS_RETENTION_SIZE` |
| Loki's log lines | `ORBIT_LOKI_RETENTION` (default 7 days); Loki's compactor deletes older chunks, and a line older than that is refused when it arrives. | `ORBIT_LOKI_RETENTION` |
| Managed runner data volumes | Until the runner's container and volume are removed; a volume over its limit stops the runner rather than deleting data. | Operator |

Session and wiki records otherwise live until their owner deletes them; there is no time-based deletion of run
events or transcripts.

## Monitoring

The `monitoring` profile's settings ([Monitoring](self-hosting.md#monitoring)). With the profile off, only the
apiserver's metrics listener, the web gateway's `stub_status` port, NATS's monitoring port and `db-proxy`'s exporter
are served, all inside the project network and read by nothing. The gateway, NATS and database proxy metrics
([the edge](self-hosting.md#the-edge)) take no setting of their own: their ports are fixed in `gateway/nginx.conf`,
`src/link-gateway/nats.conf` and `deploy/db-proxy/haproxy.cfg`. Each exporter has a 64 MB memory limit.

| Variable | Type | Required / default | Purpose | Secret? | Apply change |
| --- | --- | --- | --- | --- | --- |
| `METRICS_INTERNAL_PORT` | `integer` | Compose fixes `9091` | The apiserver's internal metrics listener, which serves `GET /metrics` alone without a token. `deploy/monitoring/prometheus.yml` scrapes this port. Unset outside Compose: no listener. | No | Fixed in Compose |
| `METRICS_INTERNAL_HOST` | `string` (address) | Compose fixes `0.0.0.0`; `127.0.0.1` outside Compose | Where that listener binds. Every interface of the container, so Prometheus reaches it over the project network; it is published nowhere. | No | Fixed in Compose |
| `ORBIT_MONITORING` | `string` | Written as `on` by the installer and, once, by the upgrade script | The record that the `monitoring` profile was switched on here. While the name is in `.env`, an upgrade never adds `monitoring` to `COMPOSE_PROFILES` again, so removing the profile ([Turn it off](self-hosting.md#monitoring)) sticks. Nothing in Compose reads it. | No | Read by the upgrade script |
| `ORBIT_PROMETHEUS_RETENTION` | `string` (duration) | Optional; `15d` | How long Prometheus keeps its time series (`--storage.tsdb.retention.time`). | No | Recreate `prometheus` |
| `ORBIT_PROMETHEUS_RETENTION_SIZE` | `string` (size) | Optional; `4GB` | The most disk Prometheus's time series may take; past it the oldest blocks go first (`--storage.tsdb.retention.size`). | No | Recreate `prometheus` |
| `ORBIT_LOKI_RETENTION` | `string` (duration) | Optional; `168h` | How long Loki keeps log lines ([Logs](self-hosting.md#logs)). Hours, such as `72h` or `336h`. | No | Recreate `loki` |
| `COMPOSE_PROJECT_NAME` | `string` | Set by Compose: the project's name, by default the directory's | Alloy ships the logs of the containers whose Compose project label is this name, and no other's ([Logs](self-hosting.md#logs)). Set it only to rename the whole project. | No | Recreate `alloy` |
| `ORBIT_LOG_FORMAT` | `json` or `text` | Optional; Compose sets `json`; unset outside Compose (text) | How the apiserver writes its log: `json` is one JSON object a line, with the web gateway's request id on the lines written for a request; `text` is Nest's own lines. The message text is the same either way. | No | Recreate API |

## Optional Compose files

| Variable | Type | Required / default | Purpose | Secret? | Apply change |
| --- | --- | --- | --- | --- | --- |
| `COMPOSE_FILE` | `string` (colon-separated list) | Optional; `docker-compose.yml` | Extra Compose files merged into every Compose command in the checkout. The included one signs this deployment's published macOS runner binaries with a Developer ID, so a Mac keeps its privacy (TCC) answers across runner updates ([release process](release-process.md#macos-runner-signature)). | No | Every `docker compose` command reads it |
| `ORBIT_MACOS_SIGNING_P12` | `path` | Required with the signing file; no default | The Developer ID `.p12`. Read as a BuildKit secret, which reaches only the signing step, never an image layer. Keep it outside the checkout. | Yes | Rebuild `web` |
| `ORBIT_MACOS_SIGNING_PASSWORD_FILE` | `path` | Required with the signing file; no default | A file holding the `.p12`'s password. Read the same way. | Yes | Rebuild `web` |

Enable signing by setting all three in `.env`:

```dotenv
COMPOSE_FILE=docker-compose.yml:deploy/macos-runner-signing.yml
ORBIT_MACOS_SIGNING_P12=/root/orbit-signing/developer-id.p12
ORBIT_MACOS_SIGNING_PASSWORD_FILE=/root/orbit-signing/developer-id.password
```

Both files stay on the host, readable only by the deploying account, outside the checkout.

Two more files pin the PostgreSQL image and put a TCP proxy in front of the database, for a host that runs its
database as a standby first or moves it later ([PostgreSQL standby and database proxy](postgres-standby.md)):
`deploy/postgres-pinned.yml` pins `postgres` and `pgbackup` to PostgreSQL 16.14 by digest, and
`deploy/db-proxy.yml` adds `db-proxy` and points the apiserver and wiki-worker at it. Each pulls its image by a fixed
digest, so the registry cannot change what runs: from `ORBIT_REGISTRY` ([Images and the two-stage
release](#images-and-the-two-stage-release)), or from Docker Hub where it is unset, as on a single host.
`deploy/postgres-pinned.yml` is the only pin of the PostgreSQL image: a two-stage release has none of its own, and its
deploy stage refuses a target that does not list the file.

| Variable | Type | Required / default | Purpose | Secret? | Apply change |
| --- | --- | --- | --- | --- | --- |
| `ORBIT_DB_PROXY_TARGET` | `string` (host:port) | Optional with `deploy/db-proxy.yml`; `postgres:5432` | The database `db-proxy` forwards to. A name is resolved through Docker's DNS and followed when its container is recreated. To move it without recreating the proxy, use the proxy's runtime API ([switching the target](postgres-standby.md#switching-the-target)). | No | `docker compose up -d --no-deps db-proxy`: every database connection ends once and reconnects; the apiserver is not restarted |

10.66.0.4, which runs what the two-stage release deploys, lists both and pulls from its registry:

```dotenv
COMPOSE_FILE=docker-compose.yml:deploy/postgres-pinned.yml:deploy/db-proxy.yml
ORBIT_REGISTRY=10.66.0.3:30500
```

## Images and the two-stage release

Unset, as on every single-host deployment, these leave each image as Compose has always run it: the apiserver, web
and link gateway images built on the host from its checkout, and postgres, nginx and nats pulled from Docker Hub by
tag. The [two-stage release](../.claude/skills/upgrade/SKILL.md#two-stage-release) builds on one host and deploys
on another, which builds nothing; its deploy stage writes them into a block at the end of that host's `.env`, which
it replaces whole on every deploy. Do not set them on a single host: `ORBIT_REGISTRY` renames every image there.
`postgres` and `pgbackup` are not among them: the target lists `deploy/postgres-pinned.yml` ([above](#optional-compose-files)),
which pins both from `ORBIT_REGISTRY`.

| Variable | Type | Required / default | Purpose | Secret? | Apply change |
| --- | --- | --- | --- | --- | --- |
| `ORBIT_REGISTRY` | `string` (`host:port`) | Optional; unset (`docker.io` for `deploy/postgres-pinned.yml` and `deploy/db-proxy.yml`) | The registry every image is pulled from, placed in front of each reference, and the one the two files above pull their digests from. On the build host, set in the environment of the upgrade script, it turns the upgrade into a two-stage release. Production's is the WireGuard-only `10.66.0.3:30500`. | No | Written by the deploy stage; 10.66.0.4's own lines name the same one |
| `ORBIT_IMAGE_TAG` | `string` (40-character commit) | Optional; `local` for the apiserver, and web keeps the name Compose gives it | The commit the apiserver and web images were built from, which is their tag. A rollback deploys an earlier one. | No | Written by the deploy stage |
| `ORBIT_LINK_GATEWAY_TAG` | `string` (40-character commit) | Optional; `local` | The link gateway image's tag: the last commit under `src/link-gateway`, its whole build context, so a release that does not change it recreates nothing. | No | Written by the deploy stage |
| `ORBIT_NGINX_IMAGE` | `string` (image reference) | Optional; `nginx:alpine` | The web gateway's image, by digest, as [deploy/two-stage/base-images.env](../deploy/two-stage/base-images.env) pins it: `library/nginx@sha256:<digest>`. | No | Written by the deploy stage |
| `ORBIT_NATS_IMAGE` | `string` (image reference) | Optional; `nats:2.15-alpine` | The runner link's NATS image, by digest, as the same file pins it. | No | Written by the deploy stage |
| `ORBIT_PROMETHEUS_IMAGE` | `string` (image reference) | Optional; `prom/prometheus:v3.16.0@sha256:<digest>` | The `monitoring` profile's Prometheus image, by digest, as the same file pins it. | No | Written by the deploy stage |
| `ORBIT_NODE_EXPORTER_IMAGE` | `string` (image reference) | Optional; `prom/node-exporter:v1.13.1@sha256:<digest>` | The `monitoring` profile's node-exporter image. | No | Written by the deploy stage |
| `ORBIT_POSTGRES_EXPORTER_IMAGE` | `string` (image reference) | Optional; `prometheuscommunity/postgres-exporter:v0.21.1@sha256:<digest>` | The `monitoring` profile's postgres-exporter image. | No | Written by the deploy stage |
| `ORBIT_GRAFANA_IMAGE` | `string` (image reference) | Optional; `grafana/grafana:12.2.0@sha256:<digest>` | The `monitoring` profile's Grafana image. | No | Written by the deploy stage |
| `ORBIT_LOKI_IMAGE` | `string` (image reference) | Optional; `grafana/loki:3.7.10@sha256:<digest>` | The `monitoring` profile's Loki image. | No | Written by the deploy stage |
| `ORBIT_ALLOY_IMAGE` | `string` (image reference) | Optional; `grafana/alloy:v1.22.0@sha256:<digest>` | The `monitoring` profile's Grafana Alloy image. | No | Written by the deploy stage |
| `ORBIT_NGINX_EXPORTER_IMAGE` | `string` (image reference) | Optional; `nginx/nginx-prometheus-exporter:1.5.3@sha256:<digest>` | The `monitoring` profile's nginx-exporter image, which reads the web gateway's `stub_status`. | No | Written by the deploy stage |
| `ORBIT_NATS_EXPORTER_IMAGE` | `string` (image reference) | Optional; `natsio/prometheus-nats-exporter:0.20.3@sha256:<digest>` | The `monitoring` profile's nats-exporter image, which reads the runner link's NATS. | No | Written by the deploy stage |
| `GRAFANA_ADMIN_PASSWORD` | `string` (secret) | Required by the `grafana` service; generated by a fresh install and the upgrade script | Grafana's `admin` password. Grafana refuses to start without it. Applied the first time Grafana starts; see [Grafana](self-hosting.md#grafana). | Yes | Recreate `grafana` |
| `GRAFANA_PORT` | `integer` | Optional; `3030` | The port Grafana is published on, on `127.0.0.1` only. | No | Recreate `grafana` |
| `GRAFANA_ROOT_URL` | `string` (URL) | Optional; `http://localhost:<GRAFANA_PORT>/` | The address Grafana builds its links from, for a hostname of its own. | No | Recreate `grafana` |
| `ORBIT_ALERT_CONTACT` | `string` | Optional; `orbit-ntfy` | Which contact point takes the alerts: `orbit-ntfy`, `orbit-email` or `orbit-webhook`. See [Alerts](self-hosting.md#alerts). | No | Recreate `grafana` |
| `ORBIT_NTFY_SERVER` | `string` (URL) | Optional; `https://ntfy.sh` | The ntfy server the phone alerts are published to. | No | Recreate `grafana` |
| `ORBIT_NTFY_TOPIC` | `string` (secret) | Optional; none, and then no alert is delivered | The ntfy topic. On a public server it is the only secret. | Yes | Recreate `grafana` |
| `ORBIT_ALERT_EMAIL` | `string` | Optional; a placeholder | Addresses for `orbit-email`, separated by `;`. Needs `GF_SMTP_*`. | No | Recreate `grafana` |
| `ORBIT_ALERT_WEBHOOK_URL` | `string` (URL) | Optional; Prometheus on this host | Where `orbit-webhook` POSTs. | No | Recreate `grafana` |
| `GF_SMTP_ENABLED` | `boolean` | Optional; `false` | Turns on Grafana's SMTP client, which `orbit-email` sends through ([Alerts](self-hosting.md#alerts)). | No | Recreate `grafana` |
| `GF_SMTP_HOST` | `string` (`host:port`) | Optional; `localhost:25` | The SMTP server Grafana sends alert email through. | No | Recreate `grafana` |
| `GF_SMTP_USER` | `string` | Optional; empty | The SMTP login. | No | Recreate `grafana` |
| `GF_SMTP_PASSWORD` | `string` | Optional; empty | The SMTP password. | Yes | Recreate `grafana` |
| `GF_SMTP_FROM_ADDRESS` | `string` (email) | Optional; `grafana@localhost.localdomain` | The sender address of an alert email. | No | Recreate `grafana` |
| `ORBIT_ALERT_HEARTBEAT_URL` | `string` (URL) | Optional; Prometheus on this host | The external heartbeat URL the always-firing Watchdog is POSTed to every minute. | No | Recreate `grafana` |
| `ORBIT_NOTIFY_TOKEN` | `string` (secret) | Optional; none, and then alerts do not go to the Orbit app | A personal access token holding only the `notify` scope. Every alert but the Watchdog is then also sent to `POST /api/notify` over the project network and pushed to that account's Orbit apps, with this server's `APNS_*` / `FCM_*` keys; without them the call is accepted and nothing is pushed. See [Alerts in the Orbit app](self-hosting.md#alerts-in-the-orbit-app). | Yes | Recreate `grafana` |

## Runner machine only

Do not put runtime credentials in the server's `.env`. Run registration and authentication as the OS
account that will run the service. By default registration stores the server URL and long-lived
credential in `~/.orbit/config.json`; that file is private and must not be posted for diagnosis.

| Variable | Type | Required / default | Purpose | Secret? | Apply change |
| --- | --- | --- | --- | --- | --- |
| `ORBIT_RUNNER_TOKEN` | `secret` | Issued by registration; no public default | Long-lived machine credential; also available to authorized CLI/session contexts. Never invent or share it. | Yes | Re-register when revoked; registration restarts the installed service |
| `ANTHROPIC_API_KEY` | `secret` | Optional; unset uses local login | Usage-billed Claude Code authentication on the runner. | Yes | Update the service's private environment and restart it |
| `CLAUDE_CODE_OAUTH_TOKEN` | `secret` | Optional; unset uses local login | Non-interactive subscription authentication from the runtime's token setup flow. | Yes | Update the service's private environment and restart it |
| `ORBIT_HOME` | `path` | Optional; `~/.orbit` | Runner configuration and run scratch directory, and the CLI's saved login (`user.json`). A shell and service must use the same home. Session checkouts are made in its `worktrees` directory, cloned from the workspace's checkout where both are on one filesystem that can clone files: [Session checkouts on the runner's disk](self-hosting.md#session-checkouts-on-the-runners-disk). | Directory contains credentials | Update the service configuration and restart it |
| `ORBIT_NO_SELFUPDATE` | `flag` | Optional; unset | Disables runner self-updates. | No | Restart runner with the setting |
| `ORBIT_NO_ENGINE_UPDATE` | `flag` | Optional; unset | Disables periodic coding-runtime updates. | No | Restart runner with the setting |
| `ORBIT_AGENT_CONTRACT_TELEMETRY` | `off` | Optional; unset (on) | `off` stops the counts-only telemetry each session turn that touches Orbit files before its end: operations, receipt outcomes and error codes, never values, text, ids or credentials ([agent-contract eval](agent-contract-eval.md#telemetry)). | No | Restart runner with the setting |

An export in an interactive shell does not update an already-running systemd/launchd service. Use
`orbit doctor` to inspect the selected runtime and service PATH; see
[runner troubleshooting](runner-troubleshooting.md) and [CLI automation](runner-cli.md).

## CLI acting as a person

The `orbit` CLI can act as a user with a personal access token, on any machine and with or without a runner.
`orbit login` (approved in the browser, or `--with-token` from stdin) saves the token and its server in
`$ORBIT_HOME/user.json` (mode `0600`), apart from the runner's `config.json`; the runner service never reads it.
These variables take its place where a saved login is impractical, such as CI. See
[personal access tokens](runner-cli.md#personal-access-tokens).

| Variable | Type | Required / default | Purpose | Secret? | Apply change |
| --- | --- | --- | --- | --- | --- |
| `ORBIT_USER_TOKEN` | `secret` | Optional; unset uses the saved login | A personal access token (Settings → Access tokens) the CLI acts as, in place of `user.json`. Ignored inside an Orbit session and in any process the runner starts for one (both ignore `user.json` too), and never passed to agent processes. | Yes | Next CLI command |
| `ORBIT_SERVER_URL` | `URL` | Optional; the runner's server, else the server the binary was built for | The server `ORBIT_USER_TOKEN` belongs to, and the default for `orbit login --server`. A saved login always uses its own server. | No; redact private origin | Next CLI command |
