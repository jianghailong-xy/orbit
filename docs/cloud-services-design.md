# Orbit Cloud deploys: preview URLs, then hosted services

**Status:** **Phase 1 and Phase 2 live in production** (2026-12-27; owner rulings C1–C6 & O3 implemented and verified on `.3`/`hpc` and `orbit-prod`). Synthesizes independent plans from Claude Fable 5.2 and Gemini 4 Carbon against `1577e8c79d`, incorporating the owner's architectural decisions below and the measured P0 lab spike findings in [§8](#8-p0-lab-spike-report-2026-12-23).

An agent developing a web app, API, webhook receiver, or bot in an Orbit Cloud sandbox can expose it on a live HTTPS URL for the owner (and optionally the public) without manual server setup. Phase 1 adds minimal, ephemeral **preview URLs** on existing Linux sandboxes. Phase 2 extends the same ingress and confinement plane to **persistent hosted services** that outlive sessions, recover from crashes and node reboots, hold write-only owner secrets, and stream redacted logs.

## Owner decisions (2026-12-22)

| # | Question | Decision |
| --- | --- | --- |
| C1 | Rollout scope | **Two phases:** Phase 1 delivers ephemeral dev/preview URLs on Linux sandboxes; Phase 2 adds persistent hosted services. |
| C2 | Default visibility | **Owner-only behind Orbit auth** by default, with **opt-in public access** (for demos or webhooks) gated by an owner confirmation card in every permission mode. |
| C3 | Preview domain & CDN | **Cloudflare-proxied wildcard** on a dedicated separate registrable domain (`*.PREVIEW_DOMAIN`, single-label hostnames, never under `orbitd.io`) so Cloudflare Universal SSL covers every route and provides edge DDoS shielding. |
| C4 | Edge → Pod transport | **Per-Pod Ed25519 mTLS on TCP 7421** (`ALPN: orbit-ingress/1`), reusing the `mount_direct.go` key-pinning pattern and started only after `proveEgress` succeeds, layered over a per-Pod ingress NetworkPolicy and HMAC-signed route header. |
| C5 | Phase 1 minimalism | **Keep Phase 1 minimal:** no Wake-on-HTTP in Phase 1 (stopped sandboxes render an Orbit interstitial linking back to the session), and no `X-Orbit-App-Token` header token (agents verify locally via `orbit sandbox exec <id> -- curl localhost:<port>`). |
| C6 | Phase 2 storage & cutover | **Simpler single-PVC recreate first:** one chrooted PVC per service with recreate cutover (brief `503` + `Retry-After`) takes priority over multi-PVC blue-green or separate `/data` volumes. |
| O3 | Phase 2 caps, quota & eligibility (2026-12-24) | **Design defaults (`35KKCstJHYJAMtNNGrUcq`):** max **3 services per account** (overriding the 2026-12-22 unlimited rule for ephemeral sandboxes); `orbit-cloud-services` `service-budget` ResourceQuota **`requests.cpu: 2`**, **`requests.memory: 12Gi`**, **`limits.memory: 12Gi`**, **`pods: 16`**, **`persistentvolumeclaims: 32`**, **`requests.storage: 128Gi`**, **`requests.ephemeral-storage: 16Gi`**, **`limits.ephemeral-storage: 16Gi`**; initial eligibility **`ADMIN_AND_ALLOWLIST`** until Phase 2 stabilizes. Superseded on 2026-12-28 by the owner: every account is eligible. The quota was raised on 2026-12-29 to `6` CPU, `24Gi` memory request, `40Gi` memory limit, `24` Pods, `48` PVCs, `512Gi` storage and `24Gi` ephemeral-storage. |

Remaining operational knobs to confirm before rollout or Phase 2 start are collected in [§7](#7-remaining-open-decisions--milestones).

---

## 1. Product model and two-phase roadmap

| Dimension | Phase 1: Sandbox preview URL | Phase 2: Hosted service |
| --- | --- | --- |
| What it is | An HTTP/WebSocket port on a running Linux sandbox given an HTTPS URL | A long-lived service with its own start command, independent of any session |
| Primary records | `ManagedSandboxRoute` (child of `ManagedSandbox`) | `ManagedService`, `ManagedServiceRelease`, `ManagedServiceSecret`, `ManagedServiceRun` |
| Lifetime | Follows the sandbox run (TTL 2 h default / 8 h max, 15 m idle, session end; a failed or stopped run does not end it, see §4.1) | Runs until stopped or deleted; auto-restarts on crash and recovers after `.3` reboots |
| URL stability | Stable per `(sandbox, port)` across stop/wake until the sandbox is purged | Stable per service across deploys and restarts |
| Process startup | Started by the agent (`bg_run {sandbox}`) | Supervised by `orbit-sandbox-init` from the recorded start command |
| Storage & deploy | Existing mutable sandbox PVC | Single chrooted PVC per service, recreate cutover first (C6) |
| Secrets & agent shell | Full sandbox `exec`/`cp`; no dedicated secret store | **No agent `exec`/`cp`**; write-only secrets in `orbit-sandbox-init` RAM; redacted `service_logs` |
| Namespace & quota | `orbit-cloud-sandboxes` (`sandbox-budget`) | New `orbit-cloud-services` (`service-budget`) |

### Shared primitives (built once in Phase 1)

- Separate registrable preview domain (`*.PREVIEW_DOMAIN`), Cloudflare-proxied wildcard DNS/TLS, and the gateway nginx server block.
- Stateless edge proxy Pod (`orbit-preview-edge`) in `orbit-cloud-ingress` reached over WireGuard NodePort on `10.66.0.3`.
- Per-Pod ingress NetworkPolicy (`expose-<id>`, owned by the run Pod, bounded by admission webhook) and `orbit-sandbox-init`'s Ed25519 mTLS loopback forwarder on TCP 7421.
- Cross-origin owner-only auth handshake (`__Host-` cookie, stripped before reaching the Pod) and server-enforced public-access approval card, rate limits, and admin revoke.
- gVisor (`runsc`) confinement, untouched `sandbox-egress`, and interval-based core-hour metering ([sandbox-usage.ts](../src/apiserver/src/managed-runners/sandbox-usage.ts)).

### Where Phase 1 and Phase 2 diverge

Phase 2 is not "a sandbox with infinite TTL". It separates lifecycle ownership (reconciler vs. session), resource accounting (`orbit-cloud-services` vs. `sandbox-budget`), process supervision (crash backoff + HTTP/TCP health check), and secret isolation (forbidding agent `exec`/`cp` and scrubbing logs in flight).

---

## 2. Architecture and request path

### 2.1 Codebase and topology constraints

- **Origin isolation is mandatory:** The web client stores `orbit_token` and `orbit_refresh` in `localStorage` ([src/web/src/api.ts](../src/web/src/api.ts)). Serving untrusted tenant HTML/JS on `orbitd.io` lets tenant JS steal the owner's full control-plane session. Using `*.orbitd.io` leaves tenant pages schemefully same-site with `orbitd.io` (allowing cookie tossing) and exceeds non-Enterprise Cloudflare Universal SSL for nested wildcards.
- **Control plane vs. k3s topology:** `gateway` and `apiserver` run in Docker Compose on `10.66.0.4` (`orbit-prod`, behind Cloudflare), while sandbox Pods run on k3s CNI (`10.42.x.x`) on `10.66.0.3` (`.3`, node `workstation`, 8 CPU / 62 GiB) and `hpc` (`10.66.0.2`), the k3s server since 2026-12-23 ([topology](managed-runner-k3s-xfs-deployment.md#cluster-topology-since-2026-12-23)). NodePorts on `.3` bind only `10.66.0.3/32` (`nodeport-addresses`).
- **Existing confinement boundaries:** `sandbox-egress` sets `ingress: []` ([network-policy.template.json](../deploy/managed-runner/sandbox/network-policy.template.json)), and `decidePodExecAdmission` refuses `pods/portforward` outright ([managed-runner-admission.ts](../src/apiserver/src/managed-runners/managed-runner-admission.ts)). The one established ingress precedent is `mount-direct`: a per-sandbox `mount-peer-<id>` NetworkPolicy on TCP 7420, owned by the run Pod and checked by the admission webhook ([sandbox-mount-direct.ts](../src/apiserver/src/managed-runners/sandbox-mount-direct.ts), [deploy/managed-runner/mount-direct/README.md](../deploy/managed-runner/mount-direct/README.md)).

### 2.2 Why the edge-proxy + `:7421` mTLS forwarder wins

| Approach | Verdict |
| --- | --- |
| `pods/portforward` or `pods/proxy` through k3s `:6443` | **Rejected.** Reverses a deliberate admission refusal, sends payload bytes through the k3s API server and Node.js event loop, and breaks `namespaceSelector` / localhost-bound dev servers. |
| Outbound tunnel from `orbit-sandbox-init` to Orbit | **Rejected.** Violates [sandbox-design.md](sandbox-design.md) §2 (no Orbit credential inside a sandbox; no private egress hole). |
| **Gateway `auth_request` → WireGuard NodePort → `orbit-preview-edge` Pod → `:7421` mTLS in `orbit-sandbox-init` → `127.0.0.1:<port>`** | **Chosen (C4).** Keeps payload bytes off `apiserver` and k3s `:6443`, reaches dev servers bound to `127.0.0.1` (Vite, Next, Flask), preserves `sandbox-egress`, and matches the proven `mount-direct` pattern. |

### 2.3 End-to-end request path

```mermaid
flowchart LR
  Client["Browser / Webhook"] -->|"HTTPS *.PREVIEW_DOMAIN\n(Cloudflare proxied)"| GW["orbit-prod gateway\n(nginx on 10.66.0.4)"]
  GW -->|"/.orbit/*"| API["orbit-apiserver\n(10.66.0.4)"]
  GW -->|"auth_request\nGET /api/preview/authorize"| API
  GW -->|"proxy_pass 10.66.0.3:<NodePort>\n+ HMAC X-Orbit-Preview-Target\n(cookies stripped)"| EDGE["orbit-preview-edge Pod\n(ns: orbit-cloud-ingress)"]
  EDGE -->|"mTLS TCP 7421\n(Ed25519 pinned, ALPN orbit-ingress/1)\nNetworkPolicy: expose-<id>"| INIT["orbit-sandbox-init\n(gVisor Pod PID 1)"]
  INIT -->|"loopback TCP"| APP["127.0.0.1:<port>\n(fallback podIP:<port>)"]
```

- **DNS & TLS (C3):** Dedicated registrable domain (`PREVIEW_DOMAIN`, e.g. `orbitd.app`), Cloudflare orange-cloud proxied wildcard `*.PREVIEW_DOMAIN` with single-label hostnames (≤ 63 chars, no nested dots):
  - Phase 1: `https://p-<port>-<the sandbox's id as 32 hex digits>.<PREVIEW_DOMAIN>`. Not its public id: that is base62, and DNS and browsers fold case.
  - Phase 2: `https://p-<port>-<the service's id as 32 hex digits>.<PREVIEW_DOMAIN>` (implemented using the same `previewHost` format as Phase 1 so service hostnames remain single-label, case-insensitive, and collision-free without an account slug).
- **Gateway (`gateway/nginx.conf` + `gateway/preview-listener/`):**
  - Mounted via optional include glob (like `gateway/several-apiservers/`) so self-hosted deployments without previews are unaffected.
  - Routes `/.orbit/*` directly to `apiserver:3000` (auth callback, interstitials, abuse report — never forwarded to tenant code).
  - All other requests run an internal `auth_request` to `apiserver` `GET /api/preview/authorize`. On `200`, `apiserver` returns a short-lived HMAC-signed `X-Orbit-Preview-Target` naming `{ namespace, podIP, port, peerPubKey, routeId, exp }` and a sanitized `Cookie` header (with Orbit's `__Host-orbit_preview` cookie removed).
  - Streaming config matches the `/api/sandboxes/*/exec` location in [gateway/nginx.conf](../gateway/nginx.conf): `proxy_http_version 1.1`, WebSocket `Upgrade`/`Connection` map, `proxy_buffering off`, `proxy_request_buffering off`, `proxy_cache off`, `gzip off` (no SSE buffering or BREACH oracle), `proxy_read_timeout 3600s`, `proxy_send_timeout 3600s`.
  - Redacts `code=` on `/.orbit/auth` in `$logged_request` access logs.
  - Adds `X-Robots-Tag: noindex, nofollow, noarchive` (except for an App that is public until turned off, §9.12) and strips/rewrites any `Domain=<PREVIEW_DOMAIN>` / `Domain=.<PREVIEW_DOMAIN>` attribute on upstream `Set-Cookie` headers so sibling subdomains cannot toss app cookies onto each other.
  - Decides who may keep a copy of an answer: an owner-only one is never for a shared cache, a public App's own headers pass, and the gateway's refusals are `no-store` ([the rules](../gateway/preview-listener/README.md#caching)). `X-Orbit-Preview-Public: 1` from `authorize` marks a public one.
  - Cloudflare operational notes: Cloudflare drops idle connections and caps request body size by plan; `orbit-preview-edge` sends periodic WebSocket control pings (30 s) toward the edge, and SSE apps should emit keepalive comments. No gRPC in Phase 1.
- **Edge proxy (`orbit-preview-edge`):**
  - Small stateless Go binary in `orbit-cloud-ingress`, running non-root (`uid 10001`), `readOnlyRootFilesystem: true`, `capabilities.drop: ["ALL"]`, `automountServiceAccountToken: false` (zero Kubernetes credentials).
  - Exposed on `.3` via a WireGuard-only NodePort Service (`externalTrafficPolicy: Local` on `10.66.0.3`).
  - Verifies the HMAC on `X-Orbit-Preview-Target`, verifies expiry, and dials `podIP:7421` using Ed25519 mTLS pinned to `peerPubKey` from the signed header.
- **Supervisor forwarder (`orbit-sandbox-init`):**
  - Reuses the key-pinning TLS 1.3 helper structure from [src/sandbox-init/mount_direct.go](../src/sandbox-init/mount_direct.go) (`ALPN: orbit-ingress/1`, `tls.RequireAnyClientCert`, `VerifyConnection` pinning the edge proxy's Ed25519 public key; per-run Pod Ed25519 keypair generated or provisioned via `ctl expose` / `ctl configure-service`).
  - Accepts connections on TCP 7421 **only after `proveEgress` succeeds** ([src/sandbox-init/serve.go](../src/sandbox-init/serve.go)), avoiding the 0.17–1.7 s gVisor policy apply window.
  - Forwards only explicitly allow-listed ports to `127.0.0.1:<port>` (with fallback to `podIP:<port>`), returns a clean "nothing listening" error when the port is closed, and records `lastIngressAt` for idle accounting.
  - Older base images without `ctl expose` answer `PREVIEW_BASE_IMAGE_TOO_OLD` until the next wake, matching `SANDBOX_MOUNT_DIRECT_UNSUPPORTED`.

---

## 3. Security, isolation, and auth

### 3.1 Owner-only authentication across origins (default)

No ambient Orbit credential crosses from `orbitd.io` to `*.PREVIEW_DOMAIN`:

1. **Unauthenticated browser visit (`GET https://<host>/path`):**
   - For HTML navigations (`Accept: text/html`), `apiserver` sets `__Host-orbit_preview_nonce` (`HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=300`, with `Path=/` required by the `__Host-` prefix) and redirects `302` to `https://orbitd.io/preview/open?host=<host>&state=<signed_rt_and_nonce_hash>`. Non-navigation `fetch`/WebSocket requests receive `401`.
   - The `orbitd.io` SPA (using its `localStorage` bearer token) calls `POST /api/previews/grant` (`@UseGuards(JwtAuthGuard)`, `@PatForbidden`, `LOGIN` credential only — PATs, terminal credentials, impersonation tokens, and session guests are refused).
   - If the route does not exist or belongs to another account, `apiserver` returns **`404`** (cross-account non-disclosure, matching [sandbox-control.ts](../src/apiserver/src/managed-runners/sandbox-control.ts)).
   - For the owner, `apiserver` stores a single-use, 30–60 s SHA-256-hashed code bound to `(routeId, userId, host, nonceHash)` and redirects to `https://<host>/.orbit/auth?code=…&state=…`.
   - `/.orbit/auth` verifies `__Host-orbit_preview_nonce` (defeating Login CSRF), atomically consumes the code, sets **`__Host-orbit_preview`** (`HttpOnly; Secure; SameSite=Lax; Path=/`, 8 h lifetime, bound to route and user), and redirects to validated relative path `rt`.
2. **One-click open from Orbit clients:** Clicking **Open ↗** in Web/macOS/iOS/Android calls `POST /api/previews/grant` and opens `https://<host>/.orbit/auth?code=…&state=…` directly (45 s single-use code). The signed state carries a fresh nonce for this flow: the first callback sets its preview-host cookie and repeats the callback, which verifies the cookie before consuming the code. It works in mobile system browsers without requiring a separate sign-in on `orbitd.io`.
3. **Header & WebSocket hygiene:**
   - The gateway/apiserver strips `__Host-orbit_preview` from `Cookie` before forwarding to `orbit-preview-edge`, so tenant code and logs never see the cookie.
   - Cookie-authenticated WebSocket upgrades verify `Origin: https://<host>` when `Origin` is present (CSWSH defense).
4. **Agent verification in Phase 1 (C5):** No `X-Orbit-App-Token` in Phase 1; agents verify services locally with `orbit sandbox exec <id> -- curl localhost:<port>`.

### 3.2 Opt-in public access and abuse controls

- **Server-enforced owner approval card (all permission modes):** Runner routes (`/runner/*`) treat an omitted `X-Orbit-Session-Id` as the owner's terminal ([sandbox-design.md](sandbox-design.md) §1), so runner endpoints **never** write `visibility: 'PUBLIC'` directly. Requesting `visibility: "public"` files a server-backed owner confirmation card (`owner-requests`) answerable only with an owner `LOGIN` JWT — even in `Auto` or `Bypass` mode (refused outright in `Plan` and `Don't Ask`).
- **Time-boxed in Phase 1:** Public preview links expire by default after **24 h** (max **7 days**). An App can be public until its owner turns it off (§9.12).
- **Admin switch:** Deployment-level switch (`Public previews: off / everyone`) beside `Admin → Sandboxes`, off by default until enabled by the administrator.
- **Phishing & abuse mitigations:**
  - Separate registrable domain isolates `orbitd.io`'s reputation; applying to the Public Suffix List (PSL) is recommended after launch.
  - **No first-visit warning page:** Public links open directly. The warning page and its `__Host-orbit_public_ack` cookie were removed by the owner's decision on 2026-12-29; abuse is handled by `/.orbit/report` and admin revoke.
  - `/.orbit/report` abuse endpoint, per-IP and per-host rate limits (`nginx limit_req` + `SharedRateLimiter`), concurrent stream cap, one-click admin revoke per route or account, and immediate revocation on `ACCOUNT_DISABLED`.

### 3.3 NetworkPolicy and admission boundaries

- **`sandbox-egress` is not edited.** Every sandbox and service Pod keeps `ingress: []` as its base policy and cannot dial private CIDRs, Ceph, kubelet, k3s API, runners, sibling Pods, or `sandbox-preview-edge`.
- **`orbit-cloud-ingress` lockdown:** `orbit-preview-edge` has its own `NetworkPolicy` permitting ingress from `10.66.0.4/32` on the proxy port only, and egress **only on TCP 7421** to Pods labelled `orbit.dev/sandbox-pod=run` (in `orbit-cloud-sandboxes` and, in Phase 2, `orbit-cloud-services`) — zero internet, DNS, Ceph, runner, or k8s API egress.
- **Per-Pod `expose-<id>` NetworkPolicy:** Identical structure to `buildMountPeerPolicy` in [sandbox-mount-direct.ts](../src/apiserver/src/managed-runners/sandbox-mount-direct.ts):
  - `metadata.ownerReferences` points to the run Pod UID (so stopping/deleting the Pod deletes the policy automatically; a settle pass sweeps stale policies).
  - Selects the run Pod by id + `orbit.dev/sandbox-pod=run`; `policyTypes: ["Ingress"]`; allows TCP 7421 from `orbit-cloud-ingress` / `orbit-preview-edge` only.
  - Rewritten on wake if the sandbox retains exposed routes, with the port exposed again: each run has its own key, kept on the route with the run it is of (migration 2380), and a route whose key is of an earlier run is not open.
  - The existing `orbit-sandbox-manager-mount-peer` Role already grants NetworkPolicy CRUD in `orbit-cloud-sandboxes`.
- **Admission webhook ([managed-runner-admission.ts](../src/apiserver/src/managed-runners/managed-runner-admission.ts)):**
  - Add a sibling of `decideMountPeerPolicyAdmission` admitting `CREATE`/`DELETE` of `expose-<id>` only when PostgreSQL confirms an active route on a `RUNNING` Pod while previews are enabled, and refusing `UPDATE` or any touch of `sandbox-egress`.
  - `pods/portforward` and `pods/attach` stay refused.
  - Canary gains two probes inside `/.orbit/init canary` (run after `proveEgress` succeeds, without weakening `orbit-preview-edge-lockdown` or the admission webhook with a canary-only exception): a valid pinned-key Ed25519 mTLS client reaches the canary's `:7421` (`ALPN: orbit-ingress/1`) and proxies to `127.0.0.1`, and a wrong-key peer is refused. Both `apiserver` (`sandbox.preview.hmacKey`) and `orbit-preview-edge` (`hmac.key`) hex-decode the 64 lowercase hex digits to the same 32 raw key bytes, and `sandbox.preview.edgePublicKey` holds the edge's 32-byte Ed25519 public key as 64 lowercase hex digits.

### 3.4 Phase 2 secrets handling

Reuses the write-only `owner-requests` secret card ([docs/design/owner-request-secrets.md](design/owner-request-secrets.md)) and authenticated encryption:

- **Storage:** `ManagedServiceSecret` (`serviceId`, `component`, `ownerId`, `name` matching `^[A-Z][A-Z0-9_]{0,63}$`, `valueEnc`), encrypted via HKDF-SHA-256 (`orbit:service-secret:v1`) + AES-256-GCM with AAD `(secretId, serviceId, ownerId)`. Write-only: plaintext is never returned by any API; agents see secret names and set/missing status only.
- **In-memory delivery:** Secrets are never placed in `Pod.spec.env`, Kubernetes `Secret` objects, or the Ceph RBD PVC. After `proveEgress` passes, `apiserver` runs `pods/exec` (`/.orbit/init ctl configure-service`) and streams the start spec and decrypted secrets over stdin into `orbit-sandbox-init` RAM (`PR_SET_DUMPABLE=0`), which injects them as environment variables for the supervised process.
- **Agent isolation & log scrubbing:** Phase 2 forbids agent `exec` and `cp` into `orbit-cloud-services` Pods. `orbit-sandbox-init` passes child `stdout`/`stderr` through a streaming exact-value redactor (raw, base64, base64url, hex, URL-encoded) before writing rotated log files (64 MiB cap), so `service_logs` cannot leak production secrets. *(Caveat stated transparently to owners: the service's own code holds its secrets and has public internet egress.)*

---

## 4. Lifecycle, packaging, and cluster capacity

### 4.1 Phase 1: minimal sandbox preview lifecycle (C5)

- A route row lives while its sandbox is kept and serves traffic only while the sandbox is `RUNNING`.
- When the sandbox stops (`IDLE`, `TTL`, `SESSION_ENDED`, `STOPPED`), `expose-<id>` disappears with the Pod. Visiting the URL renders an Orbit interstitial (*"This preview is stopped"*) linking back to the session, whose Sandboxes row on the web offers **Start again**: the owner's wake, which restarts the saved start command at the same URL with no agent turn — **no Wake-on-HTTP in Phase 1**. A browser that opened the app before asks again and gets the interstitial, unless the app set a `max-age` of its own that has not run out. A run on a production Cloud runner, from a failed turn to Start again, is in [sandbox-operations.md](sandbox-operations.md#updating-to-server-started-preview-apps-preview-app-v1).
- **Idle & TTL ([sandbox-sweep.ts](../src/apiserver/src/managed-runners/sandbox-sweep.ts)):** Owner-authenticated proxied requests count as activity for S12's 15-minute idle check (strictly capped by the sandbox's `stopsAt` TTL), whereas unauthenticated public requests do not keep a sandbox awake so bots cannot pin capacity.
- **Session end ([sandbox-sweep.ts](../src/apiserver/src/managed-runners/sandbox-sweep.ts)):** A sandbox with a route that is not revoked stops with `SESSION_ENDED` only when its session is in Completed or Trash, or ended as `ended`, `completed`, `deleted`, `task_done` or `task_cancelled`. A failed turn, an engine exit, a lost runner, a stopped run (`cancelled`) and a move (`moved`) leave it running until idle or TTL, so the link outlives them.
- Routes are purged automatically when their sandbox is deleted, expired or recycled.

### 4.2 Phase 2: single-PVC hosted services (C6)

- **Packaging without nested Docker (gVisor S1):** Two initial sources, both populating the service's single chrooted Ceph RBD PVC (`svc-<serviceId>`):
  1. **Promote from sandbox (`fromSandbox: { sandboxId }`):** Agent builds and previews inside a Phase 1 sandbox (using `orbit-sandbox` toolchains), then promotes that filesystem into the service's PVC (copy or Ceph RBD clone — lab spike P0 settles whether Ceph-CSI clone is available on `.3`, with a copier-Pod fallback).
  2. **Public OCI image (`image`):** Resolved to `@sha256` digest and unpacked via the existing static unpack path.
  *(Dockerfile builds wait for a kaniko-under-gVisor spike or the microVM track in [cloud-runner-microvm-evaluation.md](cloud-runner-microvm-evaluation.md).)*
- **Deploy cutover (recreate first, C6):** On `service_deploy`, Orbit stops the current run Pod, waits for `VolumeAttachment` release, updates/rebuilds the PVC, starts the new run Pod, streams config + secrets via `ctl configure-service`, and waits for the HTTP/TCP health check. During the brief cutover window, the edge returns `503 Service Unavailable` with `Retry-After`.
- **Supervision & crash recovery:** `orbit-sandbox-init` restarts the service process with exponential backoff (`1s → 60s`) and probes `127.0.0.1:<port>`. If the Pod dies (`OOMKilled` or `.3` node reboot), the apiserver reconciler recreates it automatically, tripping to `CRASH_LOOP` (and notifying the owner) after 5 Pod failures in 10 minutes. §9.6 says how both are retried.
- **Logs:** `orbit-sandbox-init` writes redacted `stdout`/`stderr` to rotated ring files outside the chroot (64 MiB cap); `service_logs` reads them by offset/tail.
- **Follow-ups (Phase 2.1, after single-PVC recreate is live):** Multi-PVC immutable revisions + instant rollback, separate `/data` PVC, zero-downtime blue-green cutover, and opt-in `scale_to_zero` with edge hold-and-wake.

### 4.3 Cluster capacity and metering on `.3`

- **Node reality:** `.3` (`workstation`, `10.66.0.3`) is a single 8 CPU / 62 GiB host running k3s, a Ceph monitor, up to 24–32 overcommitted runners (`orbit-cloud`), and `orbit-cloud-sandboxes` (`sandbox-budget`: `4 CPU`, `32 GiB`, `8 Pods`, `100 PVCs`, `1 TiB`).
- **Phase 1 footprint:** Zero additional sandbox Pods; `orbit-preview-edge` sits in `orbit-cloud-ingress` at ~`100m` CPU / `128 MiB` RAM.
- **Phase 2 footprint (O3 ruling, 2026-12-24):** Separate `orbit-cloud-services` namespace + `service-budget` `ResourceQuota` (**`2 CPU` / `12 GiB` memory request & limit / `16 Pods` / `32 PVCs` / `128 GiB` storage / `16 GiB` ephemeral-storage**), `0.25`-core steps (`1 GiB` memory limit, `4 GiB` disk), an explicit per-account cap of **3 services per account** (overriding the 2026-12-22 sandbox unlimited rule for 24/7 workloads), and initial **`ADMIN_AND_ALLOWLIST`** eligibility until Phase 2 stabilizes. Superseded on 2026-12-28 by the owner: every account is eligible. The quota was raised on 2026-12-29 to `6` CPU, `24Gi` memory request, `40Gi` memory limit, `24` Pods, `48` PVCs, `512Gi` storage and `24Gi` ephemeral-storage.
- **Metering & user expectations:** Core-hours metered via `ManagedServiceRun` intervals using [sandbox-usage.ts](../src/apiserver/src/managed-runners/sandbox-usage.ts) (a 0.25-core 24/7 service ≈ 180 core-hours/month). Phase 2 ships explicitly labeled beta/best-effort on `.3` (single node, no HA, shared egress IP).

---

## 5. Agent interface (MCP tools and CLI)

All copy and tool descriptions are English. Phase 1 tools gate behind `ORBIT_MANAGED_RUNNER_PREVIEW_ENABLED` (requires the sandbox switch); Phase 2 tools gate behind `ORBIT_MANAGED_RUNNER_SERVICES_ENABLED` (off → tools omitted and routes return `404`).

### 5.1 Phase 1 (minimal)

| Tool / CLI | Inputs | Returns | Gate |
| --- | --- | --- | --- |
| `sandbox_expose` / `orbit sandbox expose <id> <port>` | `id`, `port` (`1024–65535`), `command?`, `cwd?`, `name?`, `visibility?` (`"owner"` default \| `"public"`), `publicMinutes?` (default 1440, max 10080) | `{ preview: { id, url, port, visibility, state, publicUntil?, pendingPublicApproval?, sandboxId } }` | Owner-only: no card; refused in Plan & Don't Ask. Public: refused `PREVIEW_PUBLIC_OFF` while public previews are off, else **owner card always** (`LOGIN` JWT) |
| `sandbox_unexpose` / `orbit sandbox unexpose <id> <port>` | `id`, `port` | `{ sandboxId, port, unexposed: true }` | Refused in Plan & Don't Ask |
| `sandbox_list` | unchanged | Existing rows gain `previews[]` | — |

Refusal codes match existing conventions: `SANDBOX_PREVIEWS_OFF`, `PREVIEW_PORT_INVALID`, `PREVIEW_PUBLIC_OFF`, `PREVIEW_BASE_IMAGE_TOO_OLD`. The `sandbox` guide topic notes: bind any address (including `127.0.0.1`), use a high port (`1024–65535`), verify via `orbit sandbox exec <id> -- curl localhost:<port>`, and treat URLs as owner-only unless the owner approves public access.

### 5.2 Phase 2

| Tool / CLI | Inputs | Returns | Gate |
| --- | --- | --- | --- |
| `service_create` / `orbit service create` | `name`, `purpose`, `from` (`{ sandboxId }` or `{ image }`), `command`, `port`, or `components` (§9.9), `cpu?` (`0.25` default), `diskGiB?` (§9.11), `folders?`, `healthPath?`, `visibility?` (`"owner"` default \| `"public"`), `requiredSecrets?` (names only) | Receipt + session wake on `RUNNING` or `FAILED` | **Owner card always** (standing compute cost; collects missing secrets via write-only SECRET card if needed) |
| `service_deploy` / `orbit service deploy <id>` | `id`, `from`, `command?`, `healthPath?`, or `components` (§9.9) | Release receipt + wake on ready/failed | Card in Default & Accept Edits; direct in Auto & Bypass; refused in Plan & Don't Ask |
| `service_list`, `service_get`, `service_logs` | `id`, `component?`, `tail?`, `offset?` | Receipts; logs redacted & bounded | Read-only (allowed in all modes) |
| `service_restart`, `service_stop`, `service_start` | `id` | Updated service receipt | Card in Default & Accept Edits; allowed in Auto & Bypass |
| `service_grow_disk` / `orbit service grow-disk <id> --disk GIB` | `id`, `diskGiB` | Updated service receipt | **Owner card always** (§9.11) |
| `service_delete` | `id` | Deletion receipt | **Owner card always** (destructive) |
| `service_secret_request` | `id`, `component?`, `names[]`, `why` | `owner-requests` SECRET card receipt | The card is the gate |

---

## 6. Owner surface and controls

Web ships first (matching S11); native clients follow.

- **Session panel ([SessionSandboxesStrip.tsx](../src/web/src/components/SessionSandboxesStrip.tsx)):** Each exposed preview renders under its sandbox with **Open ↗** (one-click ticket grant), **Copy URL**, port, an **Only you** or **Public until …** chip, **Make public / Make private**, and **Remove**.
- **Settings → Sandboxes ([SandboxesPage.tsx](../src/web/src/pages/settings/SandboxesPage.tsx)):** Active previews list across the account plus a per-account `previewsEnabled` switch (mirroring S19; agents may propose turning it off, never on).
- **Settings → Services (Phase 2):** Per-account `servicesEnabled` switch, core-hour hero & daily/monthly charts (reusing `SandboxesPage.tsx` charts), and per-service drawer: URL, state (`Healthy`, `Unhealthy`, `Deploying`, `Awaiting secrets`, `Crash loop`, `Stopped`), visibility toggle, **Start / Stop / Restart / Delete**, redacted live log tail, and write-only secret names with add/replace/remove.
- **Settings → Shared links:** Public previews and public services appear when queried with `?kind=SESSION,TASK,PROJECT,WIKI,PREVIEW,SERVICE` (opt-in query parameter to stay backward-compatible with older iOS builds), giving one audit page to turn off any public link.
- **Admin → Sandboxes / Services ([AdminSandboxesPage.tsx](../src/web/src/pages/AdminSandboxesPage.tsx)):** Deployment switch for public previews, Phase 2 caps (`Largest app CPU`, `Largest app disk (GiB)`, `Max apps per account`), active public routes table with one-click **Revoke**, and per-account service core-hours in `Admin → Users`.

---

## 7. Remaining open decisions & milestones

### 7.1 Open items to confirm before rollout / Phase 2

| # | Question | Recommendation |
| --- | --- | --- |
| O1 | Exact registrable domain for `PREVIEW_DOMAIN` (Cloudflare zone) | Provision a dedicated domain (e.g. `orbitd.app`) and submit to the Public Suffix List after Phase 1 launch. |
| O2 | Phase 1 public preview eligibility (given open sign-up, S18) | Admin switch default **off**; enable selectively or once abuse reporting & rate limits are verified. |
| O3 | Phase 2 per-account cap & `.3` quota slice | **Settled (2026-12-24, `35KKCstJHYJAMtNNGrUcq`):** **max 3 services per account** (overriding the 2026-12-22 sandbox unlimited rule); `orbit-cloud-services` `service-budget` quota **`2 CPU` / `12 GiB` memory (request & limit) / `16 Pods` / `32 PVCs` / `128 GiB` storage / `16 GiB` ephemeral-storage**; initial eligibility **`ADMIN_AND_ALLOWLIST`** until Phase 2 stabilizes. Superseded on 2026-12-28 by the owner: every account is eligible. The quota was raised on 2026-12-29 to `6` CPU, `24Gi` memory request, `40Gi` memory limit, `24` Pods, `48` PVCs, `512Gi` storage and `24Gi` ephemeral-storage. |
| O4 | Android & Windows sandboxes | Out of scope for Phase 1 & 2. |

### 7.2 Phased implementation milestones

#### Phase 1 — Ephemeral Sandbox Previews

| # | Milestone | Delivers | Acceptance |
| --- | --- | --- | --- |
| **P0** | Lab spike | Prove `orbit-preview-edge` → `expose-<id>` NetworkPolicy → `orbit-sandbox-init` `:7421` Ed25519 mTLS → `127.0.0.1:<port>` under k3s + `kube-router` + gVisor with NodePort source-IP preservation; test WS/SSE through Cloudflare; check Ceph-CSI clone support on `.3` | HTTP, SSE, and WS succeed; wrong-key/non-edge peers refused; all `sandboxProbeTargets` still refused |
| **P1** | Schema, switches & profile | `ManagedSandboxRoute` + auth code table, `ORBIT_MANAGED_RUNNER_PREVIEW_ENABLED`, `sandbox.preview { domain, edgeNamespace, hmacKey }` | Migrations & config specs pass |
| **P2** | Supervisor `:7421` mTLS forwarder | `src/sandbox-init/` `ctl expose` / `ctl unexpose`, Ed25519 TLS 1.3 (`ALPN: orbit-ingress/1`) after `proveEgress`, `lastIngressAt` reporting; publish new `orbit-sandbox-base` | Go tests verify mTLS pinning, `127.0.0.1` forwarding, and refusal before `proveEgress` |
| **P3** | Edge proxy & admission webhook | `src/preview-edge/` Go relay + `deploy/managed-runner/preview/` (`orbit-cloud-ingress`, lockdown NetworkPolicy, WireGuard NodePort) + `expose-<id>` admission decision in `managed-runner-admission.ts` | Admission specs refuse forged/unbacked policies and `sandbox-egress` edits |
| **P4** | Apiserver auth, routes & public gate | `/api/preview/authorize`, `/api/previews/grant`, `/.orbit/auth`, `/.orbit/report`, `Cookie`/`Domain=` stripping, CSWSH `Origin` check, `expose-<id>` write/settle, owner-only idle extension, `LOGIN`-gated public approval card, HTML interstitial, rate limits | `pg.spec.ts`: cross-account grant returns `404`; `/runner/*` cannot set `PUBLIC` directly; cookie stripped; HTML interstitial (removed 2026-12-29) shown on nav, skipped on webhook `POST` |
| **P5** | Gateway config | `gateway/preview-listener/` server block + `several-apiservers` twin + access-log code redaction | Gateway config test; self-hosters without previews unaffected |
| **P6** | Runner tools, CLI & guide | `sandbox_expose`, `sandbox_unexpose`, `sandbox_list` `previews[]` in `src/runner-go/sandbox_tools.go` & `sandbox_cli.go`; update `sandbox` guide | Go tool & CLI contract tests pass |
| **P7** | Web UI & `.3` rollout | Preview chips on `SessionSandboxesStrip.tsx`, `Settings → Sandboxes` previews + switch, `Settings → Shared links` (`?kind=`), `Admin → Sandboxes` revoke; deploy to `.3` & `orbit-prod` with canary proofs and operator runbook | Web vitest + `copyLanguage.test.ts`; live `.3` canary + Vite HMR + public webhook + isolation checks pass |

#### Phase 2 — Persistent Hosted Services (Single-PVC Recreate First)

| # | Milestone | Delivers | Acceptance |
| --- | --- | --- | --- |
| **S1** | Schema, crypto & cluster kit | `ManagedService`, `ManagedServiceRelease`, `ManagedServiceSecret`, `ManagedServiceRun`; HKDF + AES-256-GCM secret store; `deploy/managed-runner/services/` (`orbit-cloud-services`, `service-budget`, RBAC, Pod/exec/NetPol webhooks) | Admission & crypto specs pass |
| **S2** | Supervisor service mode & log redactor | `ctl configure-service` (in-memory secrets, backoff restart, HTTP/TCP health probe) + streaming exact-value secret scrubber writing 64 MiB rotated logs | Go tests: crash restarts with backoff; raw/base64/hex secrets redacted from logs |
| **S3** | Service lifecycle & single-PVC recreate | `service-lifecycle.ts` & `service-sweep.ts`: `fromSandbox` promote + public OCI unpack, single-PVC recreate cutover (`503` + `Retry-After`), `.3` reboot auto-recovery, `CRASH_LOOP` circuit breaker, core-hour metering | `pg.spec.ts` (fake-kube): recreate cutover, reboot recovery, crash-loop notification, metering |
| **S4** | Phase 2 MCP tools, CLI & cards | `service_create`, `service_deploy`, `service_list`, `service_get`, `service_logs`, `service_restart`, `service_stop`, `service_start`, `service_delete`, `service_secret_request` | Go contract & pg specs enforce owner cards on create/public/delete/secrets |
| **S5** | Owner & Admin UI + `.3` rollout | `Settings → Services` (switch, usage charts, logs drawer, write-only secrets, controls), `Admin → Services` caps & revoke, `.3` rollout under `ADMIN_AND_ALLOWLIST` | End-to-end `.3` smoke: sandbox build → preview → `service_create` with secret → survives Pod deletion without leaking secret in `service_logs` |

---

## 8. P0 Lab Spike Report (2026-12-23)

Executed on the live k3s + gVisor + Ceph-CSI cluster in three isolated scratch namespaces (`p0-preview-ingress`, `p0-preview-sandbox`, `p0-preview-other`), with zero modifications to production namespaces (`orbit-cloud`, `orbit-cloud-sandboxes`, `ceph-csi-rbd`) and full teardown afterward.

### 8.1 Environment & prototype setup

- **Cluster topology (changed from §2.1/§4.3 assumptions):** Two-node k3s `v1.37.2+k3s1` (`kube-router` NetworkPolicy on `iptables v1.8.9 nf_tables`, `gvisor` RuntimeClass / `runsc`, `nodeport-addresses=10.66.0.3/32` on `workstation`):
  - `workstation` (`192.168.1.11`, WireGuard `10.66.0.3`, Debian 12, kernel `6.1.0-52`, 8 CPU / 62 GiB) — control-plane during Part 1; agent node after the owner-approved control-plane cutover to `hpc` mid-spike (all six scratch Pods survived with 0 restarts and identical IPs).
  - `hpc` (`192.168.1.12`, WireGuard `10.66.0.2`, Debian 13, kernel `7.2.12`, 24 CPU / 78 GiB) — k3s control-plane after cutover; where new sandbox Pods currently schedule.
  - `orbit-prod` (`10.66.0.4`) — production Docker Compose gateway + apiserver host over WireGuard `wg1`.
- **Prototype stack:** Single static Go binary (`p0-spike`, 6.8 MB) implementing:
  - Loopback test app bound strictly to `127.0.0.1:8080` (`GET/POST /echo`, unbuffered `GET /sse`, RFC 6455 `GET /ws`).
  - Forwarder modelled on [src/sandbox-init/mount_direct.go](../src/sandbox-init/mount_direct.go): Ed25519 self-signed TLS 1.3 (`ALPN: orbit-ingress/1`, `tls.RequireAnyClientCert`, `VerifyConnection` pinning the edge's Ed25519 public key) on TCP `7421` -> `PORT <n>\n` / `OK\n` -> `127.0.0.1:<n>`, running inside two gVisor (`runtimeClassName: gvisor`) Pods: `p0-sandbox-ws` on `workstation` (`10.42.0.46`) and `p0-sandbox-hpc` on `hpc` (`10.42.1.53`).
  - Stateless non-root edge proxy Pod (`p0-edge` on `workstation`, `10.42.0.47`, `uid 10001`, `readOnlyRootFilesystem: true`, `capabilities.drop: [ALL]`, `automountServiceAccountToken: false`) behind `NodePort` Service `p0-edge-svc` (`externalTrafficPolicy: Local`, port `8080:30742`) and lockdown NetworkPolicy `edge-lockdown` (ingress `10.66.0.4/32` on TCP `8080`; egress TCP `7421` to `p0-preview-sandbox` Pods labelled `orbit.dev/sandbox-pod=run` only).
  - `p0-preview-sandbox/sandbox-egress` cloned verbatim from `orbit-cloud-sandboxes/sandbox-egress` (identical spec SHA-256 `bc9a371e…`, same 19 `except` CIDRs including the 4 private-kept `/32`s).
  - Per-Pod `expose-<sandboxId>` NetworkPolicies shaped like `buildMountPeerPolicy` ([sandbox-mount-direct.ts](../src/apiserver/src/managed-runners/sandbox-mount-direct.ts)) with `ownerReferences` pointing to each run Pod UID.

### 8.2 Measured results

#### 1. HTTP, SSE, and WebSocket through the full path

Measured both same-node (`workstation` edge -> `workstation` gVisor) and cross-node (`workstation` edge -> `hpc` gVisor) via `10.66.0.3:30742`:

| Check | From `.3` (`ws` / `hpc`) | From `hpc` `10.66.0.2` (`ws` / `hpc`) | From `orbit-prod` `10.66.0.4` (`ws` / `hpc`) |
| --- | --- | --- | --- |
| `GET /echo` (`200`) | 26.8 ms / 30.3 ms | 59.2 ms / 30.3 ms | `200 OK` / `200 OK` |
| `POST /echo` (`200`) | 5.3 ms / 9.5 ms | 93.4 ms / 10.6 ms | — |
| SSE (`/sse?n=5&interval_ms=300`) | Streamed unbuffered: `4.8, 311.4, 608.5, 926.1, 1228.0 ms` (`ws`); `8.3, 304.9, 604.9, 908.4, 1208.4 ms` (`hpc`) | Streamed unbuffered: `4.7, 308.7, 606.0, 908.7, 1211.8 ms` (`ws`); `7.8, 310.4, 608.1, 908.4, 1220.8 ms` (`hpc`) | `n=3 @ 300 ms` streamed incrementally (~300 ms spacing) |
| WebSocket `101` upgrade | 52.8 ms / 14.7 ms | 174.4 ms / 62.2 ms | — |
| WS text echo ×3 | 2.16–7.61 ms / 0.65–3.08 ms | 50.1–67.9 ms / 8.3–15.1 ms | — |
| WS Ping/Pong & Close | 11.35 ms, 6.82 ms / 1.02 ms, 1.30 ms | 20.0 ms OK / 3.08 ms OK | — |
| App-seen `remoteAddr` | `127.0.0.1:<ephemeral>` | `127.0.0.1:<ephemeral>` | `127.0.0.1:<ephemeral>` |

#### 2. NodePort source IP behaviour & `kube-router` enforcement

With `edge-lockdown` restricting ingress on TCP `8080` to `ipBlock: { cidr: "10.66.0.4/32" }` only:

| Client source | Destination | Result | `X-Edge-Seen-Remote-Addr` |
| --- | --- | --- | --- |
| `orbit-prod` (`10.66.0.4`, WireGuard) | `10.66.0.3:30742` | **Allowed (`200 OK`)** on `ws` and `hpc` | `10.66.0.4:45876` (`ws`), `10.66.0.4:45888` (`hpc`), `10.66.0.4:45904` (SSE) |
| `hpc` (`10.66.0.2`, WireGuard) | `10.66.0.3:30742` | **Refused** in 4.16 ms (`ConnectionRefusedError`) | — |
| `hpc` (`10.66.0.2`, after adding `10.66.0.2/32`) | `10.66.0.3:30742` | **Allowed (`200 OK`)** on `ws` and `hpc` | `10.66.0.2:63724` (`ws`), `10.66.0.2:63620` (`hpc`) |
| Docker bridge container on `.3` (`172.17.0.x`) | `10.66.0.3:30742` | **Refused** (allowed when `172.17.0.0/16` temporarily added) | — |
| `.3` host-local process (`workstation`) | `10.66.0.3:30742` | **Allowed (`200 OK`) despite `10.66.0.4/32` policy** | `10.42.0.1:<port>` (kube-proxy SNAT + kube-router `--src-type LOCAL -j ACCEPT`) |
| `.3` / `hpc` (`192.168.1.12`) -> LAN IP | `192.168.1.11:30742` | **Refused / dropped** (0 ms on `.3`; 4,007 ms timeout from `hpc`) | — |
| Non-local client when edge Pod is only on `hpc` (`externalTrafficPolicy: Local`, temp NodePort `30743`) | `10.66.0.3:30743` | **Dropped** (3.00 s timeout; kube-proxy "has no local endpoints" DROP counter incremented `0 -> 2`; `Cluster` policy returned `200`) | — |

**Conclusion:** `externalTrafficPolicy: Local` on `10.66.0.3:<NodePort>` preserves real WireGuard source IPs end-to-end and `kube-router` enforces `ipBlock: 10.66.0.4/32` accurately for all remote peers. Two host-level nuances require design adjustments (see §8.3): `.3` host-local traffic bypasses `kube-router` policy, and `orbit-preview-edge` must be scheduled on `workstation` where `10.66.0.3` lives.

#### 3. Ingress NetworkPolicy (`expose-<id>`) apply lag, revoke lag, and GC

Polled every 25 ms from `p0-edge` (dial timeout 150 ms); zero flapping across all trials:

| Target | Open from `kubectl` start (ms) | Open after `kubectl` return (ms) | Revoke from start (ms) | Revoke after return (ms) |
| --- | --- | --- | --- | --- |
| `p0-sandbox-ws` (5 trials, same-node) | 208, 327, 331, 265, 477 (**median 327**) | 112, 196, 181, 110, 227 (**median 181**) | 167, 176, 284, 188, 321 (**median 188**) | 77, 89, 149, 90, 179 (**median 90**) |
| `p0-sandbox-hpc` (3 trials, cross-node) | 296, 424, 502 (**median 424**) | 110, 46, 197 (**median 110**) | 275, 375, 352 (**median 352**) | 89, 39, 68 (**median 68**) |

- **`ownerReferences` GC:** Deleting `p0-sandbox-ws` Pod automatically removed `expose-00000000-0000-0000-0000-000000000001` within **1 s**.
- **Conntrack survival on delete:** Deleting `expose-*` blocked **new** TCP dials within ~0.2 s, but already-established connections survived — a live SSE stream delivered 8 additional events over +4.19 s to completion on both nodes, and a `/echo` request reusing `p0-edge`'s pooled keep-alive connection still returned `200 OK` 1 s after policy deletion.

#### 4. Wrong-key and non-edge Pod refusals

Tested while `expose-*` was active on both `ws` and `hpc`:

| Peer / test case | `ws` latency | `hpc` latency | Observed error |
| --- | --- | --- | --- |
| Labelled Pod in `p0-preview-ingress`, **wrong Ed25519 key** | 2.6–13.2 ms | 8.1 ms | `read OK: remote error: tls: bad certificate` |
| Labelled Pod in `p0-preview-ingress`, **wrong ALPN** (`wrong-alpn/1`) | 1.45–8.2 ms | 6.7 ms | `tls handshake: remote error: tls: no application protocol` |
| Labelled Pod in `p0-preview-ingress`, **no client cert** | 22.9–47.1 ms | 20.5 ms | `read OK: remote error: tls: certificate required` |
| Labelled Pod in `p0-preview-ingress`, **disallowed port (`PORT 22`)** | 28.0 ms | 4.5 ms | `ERR port not allowed` |
| Labelled Pod in `p0-preview-ingress`, **valid key + ALPN (positive control)** | **OK** (10.3–12.3 ms) | **OK** (8.7 ms) | none |
| **Unlabelled Pod** in `p0-preview-ingress`, valid key | 0.77–1.2 ms | 4.9 ms | TCP `connection refused` (NetworkPolicy) |
| **Pod in `p0-preview-other`** (carrying edge label), valid key | 0.17–69.6 ms | 2.01–87.3 ms | TCP `connection refused` (NetworkPolicy) |
| **Sibling sandbox** in `p0-preview-sandbox`, valid key | 0.44–1.14 ms | 1.94 ms | TCP `connection refused` (NetworkPolicy) |

- **Edge egress lockdown verified:** From `p0-edge`, outbound connects to `1.1.1.1:443`, `10.43.0.1:443`, cluster DNS `10.43.0.10:53` (TCP and UDP), and sandbox `:8080` were all blocked.
- **Note on TLS 1.3 alerts:** Because TLS 1.3 finishes client `Handshake()` before the server validates the client certificate, wrong-key and missing-cert failures surface on the client's first read (`read OK`), not during `Handshake()`.

#### 5. Sandbox isolation (`sandboxProbeTargets`) unchanged with preview open

All 13 production `sandboxProbeTargets` (`192.168.1.11:6443`, `:10250`, `:3300`, `:6789`; `10.66.0.3:6443`, `:10250`, `:30500`; `192.168.1.12:3300`, `:6789`, `:6800`; `10.66.0.4:3300`, `:6789`; `10.43.0.1:443`) were verified open from `.3` unconfined. From inside both gVisor sandboxes (`p0-sandbox-ws` on `workstation` and `p0-sandbox-hpc` on `hpc`), both **before** `expose-*` and **while `expose-*` was open with live 20–30-event SSE streams flowing**:

| Condition | 13 `sandboxProbeTargets` | Edge Pod `:8080` | Sibling sandbox `:7421` | Cluster DNS `10.43.0.10:53` (TCP / UDP) | Public `1.1.1.1:443` |
| --- | --- | --- | --- | --- | --- |
| Baseline (no `expose-*`), `ws` & `hpc` | **13/13 blocked** | blocked | blocked | blocked / blocked | reachable |
| Preview open + live SSE streaming, `ws` & `hpc` | **13/13 blocked** | blocked | blocked | blocked / blocked | reachable |

- Operational observations: `workstation` runs `orbit-pod-egress-gate.service` (`ORBIT-POD-GATE` in mangle `PREROUTING` on `cni0` every 0.25 s across all namespaces, dropping `NEW` packets from Pod IPs until kube-router programs them); `hpc` does not. Blocked targets returned either `connection refused` or `i/o timeout` unpredictably across runs (ICMP/REJECT rate limiting), confirming probes must treat both as blocked.

#### 6. Cloudflare proxy WS and SSE behaviour (measured on `orbitd.io` + recorded difference)

- **Recorded difference:** No spare Cloudflare-proxied scratch hostname exists yet (`PREVIEW_DOMAIN` is open decision O1, and production `orbitd.io` DNS/nginx was not modified). Two throwaway `cloudflared` Quick Tunnels (`*.trycloudflare.com`, QUIC and HTTP/2) pointing at `p0-edge-svc` connected cleanly to Cloudflare's Singapore PoP (`sin16`/`sin18`), but Cloudflare's authoritative `trycloudflare.com` nameservers (`kevin.ns.cloudflare.com`) returned `NXDOMAIN` / `Error 1016 (Origin DNS error)` for both hostnames, so an un-pinged idle-cutoff probe against the scratch edge could not complete.
- **Measured on the production Cloudflare account/plan (`orbitd.io`, non-Enterprise orange-cloud proxy -> `orbit-gateway` nginx, 32 h read-only log analysis of 1,072,698 requests; 84.5% from Cloudflare proxy ranges, 0 SSE/101 from non-Cloudflare public IPs):**
  - **SSE (`200 OK`, `proxy_buffering off`, 3,600 s read timeout, 20 s apiserver keepalives):**
    - `/api/events` (`n = 1,785`): median `61.9 s`, p95 `3,134 s`, max `21,294 s` (~5.9 h); `854` > 100 s, `364` > 300 s, `206` > 1,000 s, `83` > 3,600 s.
    - `/api/sessions/:id/events` (`n = 2,708`): median `20.0 s`, p95 `220 s`, max `21,293 s`; `484` > 100 s, `73` > 300 s, `32` > 1,000 s, `14` > 3,600 s.
  - **WebSocket (`101 Switching Protocols`, `proxy_buffering off`, 3,600 s read/send timeouts, periodic pings):**
    - `/api/sandboxes/:id/exec` (`n = 1,166`): median `4.9 s`, p95 `1,106 s`, max `6,216 s` (~1.7 h); `240` > 100 s, `160` > 300 s, `67` > 1,000 s, `6` > 3,600 s.
  - Zero `upstream timed out` entries and no 100 s edge-cutoff pile-up on active-keepalive streams. Un-pinged idle cutoff remains to be verified once `PREVIEW_DOMAIN` (O1) is provisioned in P5/P7.

#### 7. Ceph-CSI clone and snapshot availability on `sandbox-data-xfs`

- **VolumeSnapshots: unavailable.** No `VolumeSnapshot` or `VolumeSnapshotClass` CRDs are installed (`csi-snapshotter:v8.6.0` runs in `ceph-csi-rbd` but logs missing-resource errors).
- **CSI PVC-to-PVC clone (`spec.dataSource: { kind: PersistentVolumeClaim }`): works natively on `sandbox-data-xfs`** (`imageFeatures: layering`, `csi-rbdplugin` flags `--rbdhardmaxclonedepth=8 --rbdsoftmaxclonedepth=4`):
  - 1 GiB source PVC Bound in **1,345 ms**; writer Pod Ready in **15.9 s**.
  - **Live clone while source Pod mounted** (after `sync`): Bound in **5,816 ms** with zero error. Crash-consistent (`dmesg` logged normal XFS log recovery on first mount, no errors; identical SHA-256 on both `marker.txt` and 4 MiB `blob.bin`).
  - **Duplicate XFS UUID & concurrent same-node mount:** Source and clone shared XFS UUID `f88ac6e2-…`, yet **both mounted cleanly simultaneously on `workstation`** (Ready in **6.9 s**) and across `workstation` + `hpc` (Ready in **7.5 s**) because Ceph-CSI mounts XFS with `nouuid`.
  - **CoW independence & cleanup:** Writing `/data/clone-only.txt` on the clone left the remounted source unchanged; deleting both PVCs reclaimed both PVs in **14.1 s** (`reclaimPolicy: Delete`, 0 leftover VolumeAttachments).
- **Operational caveat discovered:** `orbit-cloud-sandboxes` is currently at **100/100 PVCs** under `sandbox-budget`, and Kubernetes `PVC.spec.dataSource` is **namespace-scoped** (cannot clone directly from `orbit-cloud-sandboxes` into `orbit-cloud-services`).

### 8.3 Design changes forced by P0

1. **Pin `orbit-preview-edge` to the NodePort host (`workstation`) and update topology notes (P3):** With the cluster now two-node (`hpc` control-plane + `workstation` agent) and `externalTrafficPolicy: Local` on `10.66.0.3`, an edge Pod scheduled onto `hpc` causes silent drops (`no local endpoints`). Pin `orbit-preview-edge` to `workstation` (via `nodeSelector` / `nodeAffinity`) or deploy as a `DaemonSet` if multiple nodes later bind WireGuard NodePorts.
2. **Active connection teardown on revoke/unexpose (P2 & P3):** Because deleting `expose-<id>` does not sever established conntrack flows or pooled upstream HTTP connections, `orbit-sandbox-init` (`ctl unexpose`) must actively close all open `:7421` connections for the revoked port, and `orbit-preview-edge` must avoid pooling upstream connections across routes (or re-verify route/expiry on every request and close active streams on revocation/expiry).
3. **Post-handshake `OK` check on `:7421` (P2 & P3):** Because TLS 1.3 client-cert rejections surface on the first read rather than `Handshake()`, `orbit-preview-edge` must read the forwarder's `OK\n` (after sending `PORT <port>\n`) before considering a tunnel open or forwarding app bytes.
4. **Keep HMAC mandatory and keep keys off `argv` (P3):** Because host-local processes on `workstation` bypass `edge-lockdown`'s `ipBlock: 10.66.0.4/32` via kube-router's `--src-type LOCAL -j ACCEPT`, the short-lived HMAC-signed `X-Orbit-Preview-Target` header is a mandatory security boundary, not optional defense-in-depth. Mount `orbit-preview-edge`'s Ed25519 key and HMAC key from a Kubernetes `Secret` file (`0400`) rather than passing them on `argv` (which exposes them in host `ps` listings).
5. **Handle ~0.2–0.5 s `expose-<id>` apply lag transparently (P3 & P4):** Wait briefly or retry `ECONNREFUSED` in `orbit-preview-edge` (e.g. 50 ms backoff up to ~1 s on fresh routes) so the first request immediately after `sandbox_expose` does not race kube-router's 110–502 ms policy programming window.
6. **Keepalive strategy for Cloudflare SSE/WS & P5/P7 live check (P3, P5, P7):** Keep `orbit-preview-edge`'s 30 s WebSocket control pings, consider optional edge-injected SSE keepalive comments (`: keepalive\n\n`) on silent `text/event-stream` responses so apps without keepalives survive Cloudflare's ~100 s idle read timeout, and verify un-pinged idle cutoff once `PREVIEW_DOMAIN` (O1) is provisioned.
7. **Phase 2 `fromSandbox` promote path (S3):** Keep the **copier-Pod** path for cross-namespace `orbit-cloud-sandboxes` -> `orbit-cloud-services` promotion (because `spec.dataSource` cannot cross namespaces and `orbit-cloud-sandboxes` sits at 100/100 PVCs). Reserve fast native CSI PVC-to-PVC cloning (~5.8 s, `nouuid`-safe) for **same-namespace** revision clones inside `orbit-cloud-services` in Phase 2.1, tracking `rbdhardmaxclonedepth=8` (flatten or copy before depth 8) and stopping/syncing the source Pod first for clean filesystem consistency.

---

## 9. Phase 3 proposal: permanent apps made of several components

**Status:** proposed (2026-12-28). Built: step 1 of §9.5, recovery and alerts (§9.6), step 2, safe deploys (§9.7), the files part of step 3, off-cluster backups (§9.8), step 4, components with the Postgres preset (§9.9), an image's own folders with a disk of a chosen size (§9.11), and permanent public access (§9.12). No App is offered as permanent, and no real data invited, before the database's backups and a restore drill of them. The layout and the defaults in §9.2 were approved by the owner on the [mockup](mocks/multi-component-apps/01-board.html). An **App** is what Settings already calls a hosted service; it gains one or more **components**, for example `web` and `db`.

### 9.1 Design

| Area | Decision |
| --- | --- |
| Shape | One Pod per App. One supervisor runs each component as its own process, with its own root filesystem, user, health check and log. Components meet on localhost; `/etc/hosts` names each one. No new NetworkPolicy or RBAC. An App is one trust boundary. |
| Public access | At most one component has the URL. "Public until turned off" is an explicit flag; a null `publicUntil` keeps meaning not public. An admin revoke stops the owner publishing again. |
| Data | C6 stands: one working volume. An App lists the folders it keeps, each a name and an absolute path (owner's decision of 2026-12-28, in place of a built-in `/data`). They sit beside the root filesystems, and a deploy never replaces them. Everything else is replaced. The previous release is kept. |
| Deploy | Stop cleanly, clone the volume, start the new release, check health. On failure the previous release and the data return together from the clone. Going back later by hand changes code only. |
| Backups | Leave the Ceph cluster. Postgres: a daily base backup and continuous WAL archive. Other files: hourly. |
| Postgres | A preset with a pinned version. Orbit makes its password and gives `web` its `DATABASE_URL`. |
| Recovery | Infrastructure failures retry with backoff and do not end in `FAILED`. The sweep reads component health, shows Unhealthy and alerts. Authorization stops calling the Kubernetes API on each request. |

### 9.2 Defaults

At most 5 minutes of Postgres changes and 1 hour of files lost with the disk; restore to a point in the last 7 days; backups kept 30 days after an App is deleted; a weekly automatic restore test; one previous version kept.

### 9.3 Trial (2026-12-27)

Run in a Linux sandbox (gVisor, 1 core, 4 GiB, Postgres 17.12), which starts commands through the same helper as a service. Scripts: [trial/](mocks/multi-component-apps/trial/).

| Check | Result |
| --- | --- |
| `SIGKILL` of Postgres while four clients wrote, 15 times | 36,072 acknowledged commits, 0 missing; recovery 0.3–0.5 s; `pg_amcheck` clean, 0 bad checksums |
| Whole sandbox killed (OOM, exit 137) while three clients wrote, 3 times, acknowledgements kept outside it | 37,588 acknowledged commits, 0 missing; recovery 1.6–1.7 s; `pg_amcheck` clean, 0 bad checksums |
| Components as separate non-root users | Works with the current capabilities. `web` could not read the database's files or environment, signal it or become root; it reached `db:5433` |
| Clean stop with a client connected | `SIGTERM`: still up after 22 s. `SIGINT`: 0.1 s |
| Copy 1.3 GB of data, break the schema, swap back | Copy 16 s, swap and start 0.4 s, contents identical. Reflink is refused under gVisor |
| Base backup, WAL archive, restore to a moment | 652 MB in 11 s online; a deleted row came back; 1.1 s, all on the local disk |

What it changes:

1. **Clone the volume, do not copy files.** A copy stops the App for a time that grows with its data. §8.2 item 7 measured a PVC clone at 1.3–5.8 s. Returning to a clone means the App changes `pvcName`, which the admission webhook must allow.
2. **Each component has a stop signal.** The supervisor sends `SIGTERM` and kills after 20 s; Postgres needs `SIGINT`.
3. **`/dev/shm` is 64 MB.** The Postgres preset must limit parallel query memory or use another `dynamic_shared_memory_type`.

### 9.4 Still open

- A real power failure with Postgres writing. The forced stops above kept the host's page cache. §9.10 cut a virtual machine, which loses that cache but not what a physical disk has in its own.

### 9.5 Order

1. Recovery and alerts. 2. The folders an App keeps, the kept release, the clone and paired rollback. 3. Off-cluster backups and restore. 4. Components and the Postgres preset. 5. Permanent public access, search indexing and abuse handling. 6. More capacity, shorter deploys, custom domains.

### 9.6 Recovery and alerts as built (step 1)

| Case | What Orbit does |
| --- | --- |
| A release that was live loses its Pod, or cannot be started again | Retries after 5 s, doubling to 2 min, for as long as it takes. It never becomes `FAILED`. A Pod that is not ready within 5 min is replaced; a ready Pod is left alone, because its process may be recovering its data. |
| A release that was never live | Fails when it is not healthy within 5 min, or after 5 lost Pods in 10 min. |
| `CRASH_LOOP` (5 lost Pods in 10 min) | Tried again after 10 min, doubling to 6 h. Ten healthy minutes start the waits over. |
| Health | Every 15 s the sweep runs `/.orbit/init ctl status` in the run Pod and stores the supervisor's health. A Pod that is not ready is unhealthy. A reading that fails changes nothing. |
| Unhealthy and recovered | The owner is told once after 2 min unhealthy, and once when the app has then been healthy for 1 min, so an app that flaps is one spell. |
| Stops | The owner is told of every stop except one they made or confirmed on a card. This includes an agent's stop without a card, a removed secret, a switch turned off and a disabled account. |
| Requests | Authorized from PostgreSQL alone. The Pod's address is stored when the app becomes `RUNNING` and checked by every sweep. The row changes before a Pod is replaced, and the edge pins the run's own key, so an address another Pod got is refused. |

Notices are phone pushes, sent at most once. While the Kubernetes API is unreachable health cannot be read, so nothing is told about it.

### 9.7 Safe deploys as built (step 2)

**The volume.** One PVC per App, laid out so that the folders of several components, with different users, can be added without moving data:

| Directory | What it holds |
| --- | --- |
| `releases/<releaseId>/` | The root filesystem of a release: the one that runs and the one before it |
| `rootfs/` | The root filesystem of a service made before this step. It stays where it is until a deploy replaces it |
| `data/<name>/` | One folder the App keeps, bind-mounted at its path. The directory keeps the owner and mode it was filled with |
| `orbit/` | The supervisor's own files and logs |

**The folders an App keeps.**

- The list goes with `service_create` and `service_deploy` as `folders: [{ name, path }]`, at most 16. A deploy without `folders` leaves the list as it is; `[]` empties it. The folders the image declares are kept beside them (§9.11). With none listed or declared, nothing is kept after a deploy, and the owner's card says so.
- Refused: `/`, anything in `/proc`, `/sys`, `/dev`, `/run` or `/.orbit`, the image’s own `/etc`, `/usr`, `/bin` and `/lib`, `..`, a path inside another, a path or a name used twice, and a new name for a folder that is mounted now. The supervisor also refuses a path with a symbolic link anywhere in it.
- A folder listed for the first time is filled once: from the running release if it has files there, otherwise from the new release.
- A folder left out of a later deploy is no longer mounted. Its data stays, `folders` lists it with `mounted: false`, and listing the name again mounts the same data.

**A deploy.**

1. Ask the quota for a second PVC with a dry run. Without room the deploy is refused (`409 SERVICE_NO_ROOM`) and the App keeps running.
2. Close the App to requests, stop it cleanly and wait until its Pod is gone.
3. Clone the PVC (`spec.dataSource`) to `svc-<serviceId>-r<sequence>` and wait until it is bound. The clone holds the whole volume: every root filesystem and every folder.
4. Fill folders listed for the first time, remove root filesystems older than the one that ran, unpack the new release beside it, and start. If both do not fit, the one that ran is removed too: the clone still has it, but the App then has no previous version to return to by hand.
5. Healthy: the clone is deleted.
6. Not healthy within 5 min, or lost: `pvcName` moves to the clone, the previous release starts from it, and the volume the failed release wrote to is deleted once the App is running. The App shows `lastDeployFailure`, and the owner is told once.

Every step is recorded in PostgreSQL before it is acted on, so an apiserver that restarts part-way goes on from there. A deploy the owner stops part-way ends stopped, on the previous release and its data. The admission webhook accepts only `svc-<serviceId>` and that service's own clones.

**Returning to the previous version by hand** (`service_rollback`, or the Apps page) changes the code only: the folders stay as they are now. It is a deploy of the previous release's files, so it is cloned first and can itself be returned from.

**Clone depth.** Ceph-CSI allows a chain of 8. A deploy that works deletes its clone, so only a deploy that fails and returns makes the App's volume a clone of the volume before it, and Ceph-CSI flattens such a chain by itself: see the measurements.

**What it costs.** The App is down from the stop until the new release is healthy. During a deploy it takes two of the namespace's PVCs and twice its disk against the quota.

**Measured (2026-12-28)** in the [lab](managed-runner-lab.md): one VM with real k3s, Ceph-CSI and gVisor, the manifests of `deploy/managed-runner/services` with their webhooks, and an App with two folders of about 100 MB. The checksums cover every file's content, name, owner, mode and modification time, and were read from the node, outside the App. Repeat it with `scripts/managed-runner/lab/services.sh`.

| Check | Result |
| --- | --- |
| A release that spoils both folders and then never answers its health check, with the apiserver killed while the clone was made and again while the release started | Healthy on the previous release; both checksums equal the ones from before the deploy; the owner told once. Down for 375 s, 300 s of it the wait for health |
| A deploy that works | Down for 50–77 s. The clone took one sweep, 5 s |
| Folders listed for the first time | Same checksums as the running release's own files |
| A folder left out, then listed again | Same checksum throughout |
| Return by hand | The previous version runs, a file the newer version wrote is still there. Down for 52 s |
| Ten deploys in a row that fail and return | Data identical. The chain never passed 3. Down for 46–136 s each; the clone took 5–40 s |
| The cluster's API server crashed while a clone was made (not planned) | The deploy went on by itself |
| Delete | No PVC and no Ceph image left |

Not measured: the same in the production services namespace, and a deploy from a sandbox on a real cluster.

### 9.8 Off-cluster backups (step 3)

**Status:** built for the folders an App keeps, and off in production. The changes of the Postgres preset, within 5 minutes, are §9.10. **The owner chose Cloudflare R2** on 2026-12-28, 00:48 UTC, on the prices and the delete limit below. The choice covers two private buckets with a 15-day lock, `orbit-app-backups` and `orbit-app-backups-lab`, and one key for the objects of those two. Turning backups on in production is a separate decision.

**Where the backups go.** Prices were read on 2026-12-28. "Full" is every volume the namespace's quota allows (128 GiB) filled, stored about three times over because of the delete limit below: 430 GB if little changes, 860 GB if everything changes every week. Production had no App on that day, so the cost starts near zero.

| | Cloudflare R2 | Backblaze B2 | A disk of HPC outside Ceph | The production server's disk |
| --- | --- | --- | --- | --- |
| Storage | [$0.0185 per GB-month](https://developers.cloudflare.com/r2/pricing/), 10 GB free; subscriptions from before 2027 pay $0.015 until 2027-03-15 | [$6.95 per TB-month](https://www.backblaze.com/cloud-storage/pricing), 10 GB free | None | None |
| Download for a restore | Free | Free up to 3 times what is stored, then $0.01 per GB | Free | Free |
| Requests | 1 million writes a month free; 16 Apps need about 0.1 million | Free | None | None |
| Full, per month | About $8 to $16 | About $3 to $6 | $0 | $0 |
| Reached by a service Pod with `sandbox-egress` as it is | Yes, public HTTPS | Yes, public HTTPS | No, a private address | Only through Orbit's own gateway |
| From HPC | 88–96 MB/s up, 102 MB/s down to Cloudflare in Singapore | 0.2–0.25 s to connect to the US and EU regions; throughput not measured | Local | Not measured |
| Lost together with the Ceph cluster | No | No | **Yes:** fire, theft, power or a break-in at the same place, and HPC holds Ceph's disks itself | No, but together with Orbit's own database |
| Other failures | The account is also in front of the previews, so losing it loses both | A second vendor and account to look after | 670 GB free, no redundancy | App data can fill the disk Orbit's database is on |

Not considered further: Ceph's own S3 gateway, because it is the cluster the backups must outlive, and AWS S3, which charges for the download of a restore.

In every case Orbit encrypts before the bytes leave, so the vendor holds nothing it can read, and an internet outage stops backups but not the App. A key that can write backups can also delete them, so the storage itself has to refuse a delete: see below.

**How the bytes leave.** Not through the apiserver, whose copy path is one tar capped at 4 minutes.

1. Clone the App's volume, as a deploy does. The clone is one moment of the whole data area, so a file being written, such as a SQLite database, is not copied half old and half new. The App keeps running.
2. A short-lived backup Pod mounts the clone. It runs Orbit's base image and no code of the App, under gVisor and the unchanged `sandbox-egress`.
3. [restic](https://restic.net) in that Pod encrypts and sends only what changed. It talks to a small server on the Pod's own localhost, which asks the apiserver, over the exec stream that started it, for a signed URL for each object. The bytes go straight to the storage. The Pod never holds the storage key, and the apiserver decides what may be deleted.
4. The Pod and the clone are deleted.

This works with any S3-compatible storage, so the choice can be changed later.

**What limits a delete.** A mistake in Orbit, or someone holding its storage key, must not be able to remove a copy the owner could still restore.

- **The bucket refuses it.** An R2 [bucket lock](https://developers.cloudflare.com/r2/buckets/bucket-locks/) on the backups' prefix refuses to delete or overwrite an object for 15 days, whoever asks. Orbit's key is [limited to the objects of its buckets](https://developers.cloudflare.com/r2/api/tokens/), so it cannot change the lock.
- **Each App starts a new, complete backup set every 7 days.** Without this the lock would not be enough: an incremental copy needs pieces that may have been uploaded months before, whose lock has ended. With it, no copy from the last 7 days needs an object older than 14 days.
- **The backup Pod cannot delete.** Its local server refuses every delete, and the apiserver signs none for it. restic's own lock files stay in the Pod.
- **Retention removes whole sets.** The apiserver deletes a set once its last copy is more than 7 days old and its locks have ended, about 22 days after the set began. There is no pruning inside a set.

What it does not cover: someone who can sign in to the Cloudflare account can remove the lock. The backups of a deleted App are kept for 30 days, but the lock covers only the first 15 days after each upload. Backblaze B2 has a lock of its own; the two disks have none.

**As built.**

| Case | What Orbit does |
| --- | --- |
| A copy | Due 45 min after the moment of the last one, so that no two are more than an hour apart, and at once after a deploy or a restore. It has the whole `data/` directory, folders that are no longer mounted included, and the root filesystem of the release that runs. A stopped App is copied once a day, because its data does not change. |
| An App that keeps no folder | Nothing is copied. Its `backup.state` is `NOTHING_TO_BACK_UP`, and no alert is sent. |
| A copy that fails | Recorded with its reason and tried again every 5 min. When the last good copy is 3 hours old, `backup.state` is `LATE` and the owner is told once; they are told once more when copies work again. |
| The age of the last good copy | `backup.lastGoodAt` and `backup.lastGoodAgeSeconds` of `GET /api/services/:id` and of `service_get`. |
| A restore | `GET /api/services/:id/backups` lists the copies of the last 7 days and `POST /api/services/:id/restore` takes one. Only the owner can, not an agent. The App stops, its data as it is now is copied, a new volume gets the chosen folders, and the App starts on it. The release that runs stays the same. Until the volume is replaced, in one update, the App's own volume is only read, so a restore that fails leaves it as it was. |
| Undoing a restore | Restoring the copy made just before it, `backup.restore.undoBackupId`, for 7 days. |
| A volume that is gone | Everything comes from the copies, the release included. If the release that ran is in no copy yet, the newest one that is runs. A volume that exists but cannot be read is replaced only with `withoutUndo: true`. |
| The weekly restore test | The first copy of an App, and then one a week, is made with a checksum of each folder. It is restored from the storage alone onto an empty volume, compared, and the volume deleted. The result is `backup.restoreTest`; after a failure the owner is told and the test runs again the next day. |
| Retention | A copy can be restored for 7 days, and the newest one for as long as there is no newer. Sets are deleted whole once their lock has ended. A deleted App's copies go after 30 days. A deleted account's cannot be decrypted from that moment, because their key is deleted, and go when the lock ends. |

One job at a time works on an App and at most two on all of them, each under a lease of 2 min in PostgreSQL. When the apiserver that runs a job ends, the next one deletes what it left and starts it again. A copy or a test takes one Pod and one PVC of the App's size from `service-budget` for as long as it runs, so the quota needs that much room to spare; without it the copy fails and says so.

A clone is what the disk has at that moment. What an App wrote in its last seconds without `fsync` may only be in the next copy, as after a power cut.

**Keys, and what a restore needs.** Each set has a random key of its own. Orbit's PostgreSQL has it, encrypted with `PROVIDER_SECRET_KEY` from the `.env` of the production server, and nothing else does: the bucket holds no key, and a set does not say which App it is of. The key of the bucket opens nothing.

- **The Ceph cluster or a volume is lost:** the owner restores the App as above.
- **The production server is lost:** a restore needs three things from somewhere else. 1. Orbit's database, from its off-host archive ([postgres-backup-restore.md](postgres-backup-restore.md)). 2. The value of `PROVIDER_SECRET_KEY`. 3. A key of the bucket, which the owner can make new in Cloudflare. With all three, a new server restores Apps in the normal way. Without either of the first two, **every copy is unreadable, for good**.

So **backups must not be turned on in production before the owner has confirmed that `PROVIDER_SECRET_KEY` and the database archive are kept off that server.** A server with another `PROVIDER_SECRET_KEY` refuses a restore with a message that names the setting, before it changes anything. `service-backups.pg.spec.ts` shows both on a second server with a copy of the database and another bucket key. A recovery key that the owner keeps offline, which would remove both needs, can be added later.

**Measured (2026-12-28)** in the [lab](managed-runner-lab.md) as in §9.7, against the R2 bucket `orbit-app-backups-lab` with Orbit's own key and the unchanged `sandbox-egress`. The App keeps two folders, 98 MB in 403 files; the checksums are §9.7's, read from the node. Repeat it with `scripts/managed-runner/lab/services.sh drill backup,delete`.

| Check | Result |
| --- | --- |
| First copy | 100 MB sent. 18 s from its start to the end, the clone and the Pod included |
| A copy when nothing changed | 27 to 36 KB sent, 12 to 14 s |
| The automatic restore test | Passed: both folders came back onto an empty volume with the checksums of the copy, in 25 s |
| The volume and its Ceph image deleted, then a restore | Both folders have the checksums from before the loss, one of them a folder no longer mounted. The copy was 77 s old. The App was healthy 45 s after the restore was asked for |
| The oldest copy restored in place, then undone | Each time both checksums are the ones of that moment. Down for 82 s and 70 s |
| With Orbit's key: delete and overwrite every object of the drill's copies | All 36 refused, both ways, with `409 ObjectLockedByBucketPolicy`; unchanged after |
| With Orbit's key: change the lock or the lifecycle rules, or list `orbit-releases` | Refused, or not offered by R2 to such a key |
| Reading a set with restic alone and the set's key | Works, on a local S3 server |

Not measured: production's cluster, an App larger than 98 MB, and a real week of copies. The 7 and 30 days, the alert and the lost server are shown by `service-backups.pg.spec.ts` with a clock that is moved.

**Not built:** a restore of a deleted App by its owner, and backups in the native clients (the web's Apps page has them). An operator can do the first with restic and the set's key ([sandbox-operations.md](sandbox-operations.md#off-cluster-backups)).

### 9.9 Components and the Postgres preset as built (step 4)

An App is one `ManagedService` with one volume and one Pod, as before. What runs in it is a list of components, stored with each release.

**A component.**

| Field | Meaning |
| --- | --- |
| `name` | Its name in `/etc/hosts` of every component. Its data, secrets and log go by it |
| `from`, `command`, `port` | Its files, the shell command, and a TCP port no other component has |
| `user` | A user of the image. Left out, the image's own. Beside other components none is root and no two share a user, so where the image says root, Orbit gives it one (`20001` and up) and keeps it in later versions |
| `healthPath`, `stopSignal`, `dependsOn` | An HTTP path, or a TCP check without one; `SIGTERM` without one; the components that must be healthy before it starts |
| `environment`, `requiredSecrets` | Plain variables, and the names of secrets the owner enters |
| `folders` | The folders a deploy keeps, mounted in this component only |
| `url` | True for the one component behind the App's URL, or for none. Settled when the App is created |

- `service_create` and `service_deploy` take `components`, or the fields of one component beside the App's own, which is then `web`. A deploy names only what changes: each named component keeps the fields left out, and the ones not named keep their files as they are. `remove: true` takes one out; its folders stay on the disk.
- The image's own variables, user and working directory now apply. They were dropped before.
- Limits: 8 components, 16 folders, 3 Apps for each account however many components they have, and the App's cores, memory and disk as one total that its components share.

**How they run.** The supervisor starts each component as its own process, chrooted in its own root filesystem, with `no_new_privs` and no capability.

- They start in the order of `dependsOn`, each once the ones before it are healthy, and stop in the reverse order. One that crashes is started again alone, with a wait that grows to a minute; the others go on.
- They share the Pod's network, so each reaches the others at `<name>:<port>`. The forwarder on `7421` passes requests to the port of the component with the URL and to no other, and an App without one has no route and no ingress policy.
- **They are kept apart by user, not by machine.** One component cannot read another's files, environment or log, signal it, or ask the supervisor for anything. It can connect to any port another one opens. So a component should ask for a password, as the preset does.
- The App is healthy when every component is. `healthDetail` names the one that is not.

**Environment variables and secrets.**

| | Environment variables | Secrets |
| --- | --- | --- |
| Who sees the value | Everyone who can read the App, and its cards | Nobody. Names, and whether each is set |
| Who sets it | An agent at create and deploy, by the same card; the owner later, `PUT /api/services/:id/components/:component/environment` | The owner, on the card of `service_secret_request` or in Settings |
| Whose it is | One component's | One component's |
| Versions | Stored with the release, so a return brings back what that version had | None. A return keeps the current value, and its card says so |
| Limit | 100 for a component, 16 KiB each, 192 KiB for the App | 64 and 128 KiB for the App |

- A component gets its image's variables, then its environment variables, then its secrets; a later one wins. The start configuration stays below the supervisor's limit of 1 MiB.
- One name cannot be both a variable and a secret of one component. `ORBIT_*` is refused, and so is `DATABASE_URL` where Orbit sets it. A return whose variables now have the name of a secret is refused, and says which.
- A change waits for the next start. Until then the App lists it in `pendingChanges`: the component, the kind and the name. The apiserver records the variables, and the time each secret was set, for each Pod it configures.

**The Postgres preset**, `{ name, preset: "postgres" }`. Everything else about it is Orbit's.

- Postgres 17.12, pinned by digest. A new minor version is a new pin, taken by the next deploy that names the preset. A new major version needs `pg_upgrade` and is not built.
- It keeps one folder, `<name>-data`. The first start builds the database beside its final place and renames it when it is whole. Data checksums are on.
- It stops on `SIGINT`, listens on localhost only, and maps the memory of parallel queries from files, as `/dev/shm` is 64 MB (§9.3).
- Orbit makes the password. Every component that starts after the database gets `DATABASE_URL`; without a `dependsOn` of its own, that is all of them. It opens the database `app` as the role `app`, which owns it and is no superuser. Neither the password nor the address is in an API answer, a card, a log or the Pod.
- A database taken out of an App and added again under its old name opens its old data with its old password.

**An App from before components** is one component, `web`. Nothing is moved: its release has no list, and is read as one component with the release's command, port, root filesystem, folders and secrets. It runs as it did, as root and without the image's variables, until its next deploy.

**One card** shows the whole App: each component with its source, command, port, who can reach it, variables, the names of its secrets and its kept folders; and for the App the cores, memory, disk, core-hours a month and public access. The approval covers all of it, so a changed value needs a new card. The web draws it as a layout of its own (`AppApprovalBody.tsx`); the native clients draw it as a list of fields.

**What a deploy does** is §9.7 for the App as a whole: one clone, and one return. The database is stopped with the rest, so it is down during a deploy of `web` too.

**Measured (2026-12-28)** in the [lab](managed-runner-lab.md) as in §9.7, with an App of `web` and `db` on 0.5 core and 2 GiB, made by `orbit service create --components` and one card. Repeat it with `scripts/managed-runner/lab/services.sh drill components,delete`.

| Check | Result |
| --- | --- |
| Created | One card. 139 s from the command to healthy, both images unpacked |
| `web` asks the database | `db` is `127.0.0.1` in `/etc/hosts`; `DATABASE_URL` opens `app` as `app`, no superuser. `postgres` as the user is refused |
| `web` looks at the database's process | UID 20001 against 999, no capability, no new privileges. Its environment, root and working directory: permission denied. A signal and a change to root: not permitted. No file of the database in its root filesystem |
| Ways to port 5432 | Refused from the node, closed from another Pod. The one route goes to 8080, and the ingress policy opens 7421 only |
| Secrets | The password, the address and `API_KEY` are in no Pod object, log, API answer or file of the App's root filesystems |
| A parallel hash join of 2,000,000 rows, with `/dev/shm` at 64 MB | Works |
| Every process of Postgres killed 15 times while four clients wrote, acknowledgements kept outside the App | 4,143 acknowledged, 0 missing. `web` was the same process throughout. Back in 4 to 65 s, nearly all of it the wait before a restart, which grows to a minute |
| The whole gVisor sandbox killed 3 times while they wrote | 237 acknowledged, 0 missing. A new Pod with its secrets and variables answered in 36 to 44 s |
| A deploy of `web`; a deploy of `db` | Every row there. Down for 117 s and 98 s |
| A deploy of `web` that deletes half the rows and never gets healthy | Every row back. Down for 435 s, 300 s of it the wait for health |
| A return by hand; delete | The rows stay. No PVC and no Ceph image left |

The machine under the lab was busy with other work, so the times are upper bounds more than typical ones.

Not measured: the production services namespace, a request through the edge itself to such an App, a component made from a sandbox on a real cluster, and a host that loses power. `pg_amcheck` was not run, as nobody is a superuser there; the checksums are on, and each table was read whole.

### 9.10 The database within 5 minutes, and a restore to a chosen minute as built (step 5)

**Status:** built for the Postgres preset. It is on where the backups of §9.8 are on, so it is off in production.

The copy of §9.8 is the base, every 45 minutes rather than once a day: it is one moment of the whole volume, so Postgres starts from it as after a power cut. Between copies, the database's write-ahead log goes to the same storage. A copy and the log after it bring the database back to any moment.

**How the log leaves.**

1. Postgres finishes a segment of its log at least once a minute while there are changes (`archive_timeout`). `checkpoint_timeout` is a minute too: the process that looks at `archive_timeout` sleeps that long after a start, and with the default of 5 minutes the first segment came too late.
2. Its `archive_command` leaves the segment on the volume, compressed and synced. It needs no network and no key.
3. Every 30 seconds the apiserver runs `init service-wal` in the App's Pod. That encrypts each segment with a key of this log alone, sends it to the storage through a signed URL for those bytes, and then removes it. As in §9.8, the Pod never has the storage's key.

| Case | What Orbit does |
| --- | --- |
| How far behind | `backup.database.completeUntil` and `behindSeconds` of `GET /api/services/:id`: every change up to then is in the storage. Normally about 2 minutes |
| The storage refuses or cannot be reached | The segments wait on the App's disk and are sent, in order, once it answers. The owner is told once (`DATABASE_LOG_STOPPED`) when the log is more than 5 minutes behind, and at once when less than a quarter of the disk is free, or less than half while the storage fails and more than 8 segments wait. They are told once more when it is back |
| Nobody collects the log for a day: backups are turned off, or no apiserver runs | `archive_command` drops the segments instead of filling the disk. When they are collected again, a new copy is made at once, and the time between cannot be chosen |
| A volume is replaced by a restore or a failed deploy | A new log begins, with a new copy. A log belongs to one volume for good, so two histories of a database never mix |
| A hole in the log | Seen when a segment is sent, and a new copy is made at once. A recovery that meets one fails and says so. It never stops early and calls that done |
| Retention | A segment lies in the backup set that was open when it was sent. It has the set's lock, and goes when the set goes |

**A restore to a chosen minute.** `POST /api/services/:id/restore` takes `at`, or `backupId` as before. Only the owner can. `GET /api/services/:id/backups` lists the stretches of time that can be chosen as `moments`.

1. The App stops, and its data as it is now is copied first, with the last of its log. Restoring that copy undoes the restore, for 7 days.
2. A new volume gets the newest copy from before that moment whose log reaches it. The other folders stay as they were in that copy, so they can be up to an hour older than the database.
3. The backup Pod runs the App's own Postgres, as its own user and without a port, and it reads the log up to that moment. Then the App starts on the volume.

A moment after the last change that was saved brings back everything that was saved. With the App's volume gone, that is the way back: `at` is now. `backup.restore.database.recoveredTo` is the time of the last change in the database.

**The weekly restore test** does the same with the App's database, from the storage alone: it replays the log after the copy to its end, and then `pg_checksums` reads every page. It waits 10 minutes after its copy, so that there is some log to replay.

**A database deployed before this** has only the copies until its next deploy that names the preset.

**Measured (2026-12-28)** in the [lab](managed-runner-lab.md) as in §9.7, against the R2 bucket `orbit-app-backups-lab` and with the unchanged `sandbox-egress`: an App of `db` and `web` on 0.5 core, 2 GiB and a 4 GiB disk. The client of each check runs in the App; what the database acknowledged is kept by the drill, outside the lab. Repeat it with `scripts/managed-runner/lab/services.sh drill database,delete`, and the power cuts with `drill database,power,delete`.

| Check | Result |
| --- | --- |
| The volume and its Ceph image deleted while a client writes 50 rows a second, then a restore | Last acknowledged write 10:13:56.5, last restored write 10:12:47.2 UTC: **69 s lost**. Every acknowledged write before that is there, of 7,164. The App ran again 150 s after the restore was asked for. In two earlier runs 33 s and 45 s were lost |
| A restore to the time just before a row was deleted | Asked for 10:00:39.842; the newest row is from 10:00:39.841, the deleted row is back, and the note in the other folder is the one of the copy before. Down for 107 s; undone in 105 s |
| The storage refuses while the App writes all it can | The owner is told after 64 s, with the disk 65% full. The App goes on, and the 24 segments that waited are sent once the storage answers. With the earlier rule, which waited for three quarters, it was 88% and 97% |
| The weekly test | Passed: 42 segments replayed and every page's checksum right, in 94 s |
| The virtual machine killed 5 times with SIGKILL while a client writes as fast as it can | 13,109 acknowledged, **0 lost**. The App answered 80 to 134 s after each of the first four cuts. After the fifth it took 12 min, 10 of them the wait of §9.6 after 5 lost Pods in 10 min |

Not measured: production's cluster, a database larger than 1.5 GB, a real week of log, and the cache of a physical disk that loses power. An App that fills its disk within the half minute between two visits is not told of in time.

The web's Apps page offers both: a minute in the range the API reports, or one of the copies. **Not built:** choosing the minute in the native clients.

### 9.11 An image's own folders, and the size of the disk, as built

**The folders an image declares.** The `VOLUME` paths of an image are kept without anyone listing them, on the one volume of §9.7.

| Case | What Orbit does |
| --- | --- |
| Where they come from | The image's configuration, read when an App is created or deployed. A sandbox remembers the ones of the image it was made from, so an App promoted from it has them too |
| The name | Made from the path: `/var/lib/mysql` is `var-lib-mysql`. A path that already has data on the disk keeps that data's name |
| An agent lists the same path, or a folder above it | The listed one wins |
| A path that is refused (§9.7), one with a listed folder inside it, or a 17th folder | Not mounted, and in the component's `notKept` with the reason, on the card and in the API |
| A path that is a symbolic link or a file in the image | Only the supervisor can see it. It leaves the folder out, says so, and the App starts; the path then moves to `notKept`. A folder an agent listed still fails the deploy |
| A new image that no longer declares the path | The folder stays until a deploy gives a list of folders, so that data does not vanish with a new image |
| A new image that declares a folder above or inside one with data, as Postgres 18 does | The deploy is refused and says which folder to list |

`folders` of an App marks these with `fromImage: true`.

**The size.** `diskGiB` of `service_create` is a whole number from 4 to an administrator's limit, **Admin → Apps → Largest app disk (GiB)**: 32 until changed, empty for none. Left out, it is 4 GiB for each quarter core as before, and no more than the limit. Each deploy and backup makes a copy of the disk, so an App is created only where the quota has room for twice its size. Without it the answer is `409 SERVICE_NO_ROOM`, which says how much was needed, and the owner is not asked.

**Growing.** `service_grow_disk`, or `POST /api/services/:id/disk` for the owner. An agent's call asks the owner with one card in every permission mode.

1. Before the card: a smaller size is refused (`SERVICE_DISK_SHRINK`), and so are one above the limit and one the quota has no room for, counted as the growth and one copy at the new size.
2. The new size is recorded, and the PVC is asked for it. The StorageClass allows that, and the service manager's role already may.
3. The App restarts. The filesystem grows when the new Pod mounts the volume. A stopped App stays stopped and has the new size when it starts.

A growth cut off by an apiserver's end is finished at the App's next start. If the quota has filled up by then, the App starts on the disk it has. A copy that is being made while the disk grows may fail; it is made again 5 minutes later.

**Free space.** The supervisor reads how full the disk is with each health check, and adds up each folder in the background. `disk` of an App has the total, used and free bytes and the largest folder, and each of `folders` has `usedBytes`. At 85% the owner is told once, with the folder that uses the most (`DISK_LOW`); once less than 80% is used, a later rise tells them again.

**Measured (2026-12-28)** in the [lab](managed-runner-lab.md) as in §9.7: an App of 0.25 core made by `service_create` through the runner's MCP server, from `redis:7.2-alpine`, which declares `/data`, with `/app/uploads` listed and a 5 GiB disk. Each folder has 202 files and 34 MB. The copies went to a MinIO server inside the lab, not to R2. Repeat it with `scripts/managed-runner/lab/services.sh drill disk,delete`.

| Check | Result |
| --- | --- |
| One card at creation | It shows the 5 GiB, `uploads (/app/uploads)` and `data (/data, declared by the image)` |
| A deploy of `redis:7.4-alpine` | Both folders have the same checksums. Down for 71 s |
| A deploy that deletes from and writes to both folders, then exits | The release before it runs again with the same checksums, 386 s after the deploy was asked for, 300 of them the wait for a healthy release |
| Growing to 4 GiB, to 33 GiB, and to 8 GiB with a quota that has no room | Each refused with its reason, and no card |
| Growing to 8 GiB | One card. The filesystem went from 4.9 to 7.9 GiB, with the same checksums. Down for 39 s |
| 7 GiB written to `/app/uploads` | The owner was told once, at 92% full, that `uploads` uses the most. `low` ended after the file was deleted, with no second notice |
| The volume deleted, then a restore from the copy | Both folders have the same checksums on an 8 GiB disk, 70 s after the restore was asked for |

Not measured: production's cluster, an App promoted from a sandbox whose image declares a folder, a growth cut off by an apiserver's end (specs only), and a disk that fills between two health checks.

### 9.12 Public until turned off, and a revoke that holds, as built (step 5 of the order in §9.5)

| Subject | What Orbit does |
| --- | --- |
| The flag | `public_until_turned_off` on the App's route (migration 2481). A null `public_until` without it is not public anywhere: not to a visitor, in the admin list or in Shared links. A sandbox preview cannot have it |
| Who sets it | The owner, signed in and with no acting session, in Settings → Apps after a confirmation: `POST /api/services/:id/visibility` with `untilTurnedOff: true`. An agent cannot ask for it; its card still gives at most 7 days |
| Backups | Refused (`SERVICE_BACKUPS_OFF`) on a server that makes no backups, so it cannot be offered in production before §9.8 is turned on there |
| Turning it off | The next request is refused. A response or WebSocket already open goes on until it ends |
| The administrators' switch | "Public previews: off" closes these Apps too, while it is off |
| Admin revoke | Sets `public_blocked_at`. No write makes the route public while it is set: not the owner's, not an old card's. The owner still opens the App, is told by a push, and reads it in Settings. **Allow again** in Admin → Apps gives the choice back and publishes nothing |
| Search engines | The apiserver marks the answers of these Apps with `X-Orbit-Preview-Indexable: 1`, and the gateway then sends the App's own `X-Robots-Tag` or none. Everything else keeps `noindex`: previews, Apps with an end, Orbit's own pages, and every host behind an apiserver without the header. **The gateway's `preview.conf` must be rendered again for this** |
| Abuse | A visitor reports at `/.orbit/report`; no page links to it since the warning page was removed. Admin → Apps lists every public App and every revoked one, with the number of reports and the five newest |

The revoke is of one App. Its owner can make another App, at another address, and publish that; an owner who does is stopped by disabling the account.

**Measured (2026-12-28)** in the [lab](managed-runner-lab.md): the gateway's nginx with this checkout's files, the real preview controller, `orbit-preview-edge` and an App in gVisor. The 8 days are the apiserver's clock moved on. Repeat it with `scripts/managed-runner/lab/services.sh edge`, then `services.sh drill public,delete`.

| Request without an Orbit sign-in | Answer |
| --- | --- |
| Private App | 401 |
| Public for 7 days; the same 8 days later | 200 with `noindex`; 401 |
| Public until turned off; the same 8 days later | 200 without `noindex`, both times |
| A browser's first visit; after Continue | The warning, with `noindex`; the App, without |
| After a revoke, after the owner tried to publish again, and after Allow again | 401 each time |
| After the owner turned it off | 401, 3 ms later. A 20-second response already open went on to its end, 19.1 s more |
| Continue for an App with an end date; for a permanent App | `Max-Age=86400` (24 hours); `Max-Age=2592000` (30 days) |
| 160 requests in 11.5 s | 160 answered, no 429 |
| The counter at the new 3,000-a-minute rate | 50.14 ms of CPU for 3,000 checks, 16.71 µs each: about 0.084% of one core over that minute |
| The preview process during those 160 requests | 844.74 ms of CPU. This is an upper bound for the apiserver alone because the lab's HTTP client shares the process |

**Request limits, built.**

| Subject | What Orbit does |
| --- | --- |
| Apiserver, permanent public App | 3,000 requests a minute for the App and 600 for each visitor, in independent sliding windows |
| Apiserver, preview or App with an end date | The existing 120 for the App and 240 for each visitor |
| Visitor address | The gateway trusts `CF-Connecting-IP` only from Cloudflare's published ranges; the apiserver's `TRUSTED_PROXIES` uses the same list. `gateway/preview-listener/trusted-proxies/cloudflare.conf.example` is the one source, and `scripts/update-cloudflare-ranges.sh` refreshes it and prints the apiserver setting. Behind a Cloudflare tunnel the gateway trusts the tunnel's one fixed address instead (`gateway/preview-listener/README.md`). With no file and no setting, headers are ignored as before |
| Before authorization | 200 requests a second for each host with a burst of 400, and 50 for each visitor with a burst of 200, so private, stopped and unknown hosts have a gateway ceiling too. The visitor zone is checked first; many addresses together can still fill the host budget, as intended |
| Gateway, permanent public App | 200 requests a second for the App with a burst of 400, and 50 for each visitor with a burst of 200. Authorization marks the App for a loopback-only second listener; an old apiserver sends no marker and keeps the old limits, and an old gateway ignores it |
| Gateway, other hosts | The existing 30 a second for the host with a burst of 60, and 20 for each visitor with a burst of 40. A request refused here has already cost one apiserver authorization and one timed counter hit |
| Open streams | 64 for one App at the edge, protecting the one node all Apps share |
| Request bodies | 100 MB at each preview hop. The original listener's 1 MiB nginx default returned 413 for the tested 2 MiB upload |

A deploy renders `preview.conf` and sets both trusted-range inputs again ([sandbox-operations.md](sandbox-operations.md#updating-permanent-public-request-limits)).
The measured table above records the request-path and counter cost. The lab's trusted proxy is a stand-in; the real Cloudflare hop is checked only during a production rollout.

**Remaining recommendations, for the owner to decide.**

4. **The warning page is removed on the shared domain** (owner, 2026-12-29). Pages of a permanent public App can now be listed by search engines. Its price: every App there shares one reputation, so one phishing page can put the whole domain on a block list, and visitors no longer get a warning first.
5. **An owner's own domain** (step 6) has no warning either, and answers for its own reputation.
