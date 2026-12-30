# Phase 3.6 Plan: More Capacity, Shorter Deploys, and Custom Domains

**Status:** Proposed plan (2026-12-28). Built nothing; for owner review before filing implementation tasks.  
**Context:** [docs/cloud-services-design.md](cloud-services-design.md) §9.5 step 6 ("More capacity, shorter deploys, custom domains"), §9.11 (disks up to 32 GiB and 2× creation room), and §9.12 (public until turned off).

---

## Summary of Recommendations & Costs

| Area | Recommendation | Cost |
| --- | --- | --- |
| **1. Capacity** | Raise `orbit-cloud-services` `service-budget` (including both `requests.storage` and `sandbox-data-xfs.storageclass.storage.k8s.io/requests.storage`) to **6 CPU / 24 GiB mem req (40 GiB limit) / 24 Pods / 48 PVCs / 512 GiB storage / 24 GiB ephemeral**. | **$0 external spend**; uses ~19% of cluster CPU (`6/32`) and ~17% of cluster memory req (`24Gi/140.4Gi`), with thin-provisioned Ceph storage. |
| **2. Shorter deploys** | **Do not** fill the new release while the old Pod runs. Instead, **replace the fixed 5 s sweep poll between deploy phases with immediate event-driven re-kick** in `ServiceSweepHost` (saving an estimated ~12–18 s of polling wait). | **$0 infrastructure**; ~1–2 days engineering in `service-sweep.ts` / `service-lifecycle.ts`. |
| **3. Custom domains** | Use **Cloudflare for SaaS (Custom Hostnames)** on `orbitd.app` with Cloudflare's `_cf-custom-hostname.<hostname>` TXT ownership check + CNAME + Delegated DCV, and **skip `PUBLIC_WARNING` on verified custom domains**. | **$0/month** for the first 100 custom hostnames, then **$0.10/hostname/month** (prices read 2026-12-28); ~1 week engineering. |

---

## 1. Capacity (`orbit-cloud-services` Quota & Headroom)

### 1.1 Measured Cluster & Namespace State (2026-12-28)

Measured directly on the k3s cluster (`kubectl get nodes`, `kubectl top nodes`, `kubectl get resourcequota -A`):

| Node | Allocatable CPU | Allocatable Memory | Ephemeral Storage | Max Pods | Current CPU Usage | Current Memory Usage |
| --- | --- | --- | --- | --- | --- | --- |
| `hpc` (control-plane + worker) | `24` | `81,706,396 Ki` (~`77.9 GiB`) | `~869 GiB` | `110` | `9,691m` (`40%`) | `41,048 Mi` (`51%`) |
| `workstation` (`.3`, worker) | `8` | `65,554,120 Ki` (~`62.5 GiB`) | `~889 GiB` | `110` | `1,230m` (`15%`) | `15,779 Mi` (`24%`) |
| **Cluster total** | **`32`** | **~`140.4 GiB`** | **~`1,758 GiB`** | **`220`** | **`10.92` (`34%`)** | **~`55.5 GiB` (`40%`)** |

- **Cluster headroom:** ~`21.1` CPU and ~`84.9 GiB` memory are currently unutilized; Ceph pool `kubernetes` has `13 TiB` `MAX AVAIL` (`size 2 / min_size 1`, thin-provisioned).
- **`orbit-cloud-sandboxes` (`sandbox-budget`):** `120/120` PVCs (at cap), `2/8` Pods, `500m/16` CPU req, `2Gi/64Gi` mem req, `4Gi/128Gi` mem limit, `2Gi/40Gi` ephemeral, `4008Gi/10Ti` storage.
- **`orbit-cloud-services` (`service-budget`, O3 defaults):** `0/32` PVCs, `0/16` Pods, `0/2` CPU req, `0/12Gi` mem req, `0/12Gi` mem limit, `0/16Gi` ephemeral, `0/128Gi` `requests.storage`, `0/128Gi` `sandbox-data-xfs.storageclass.storage.k8s.io/requests.storage`.

### 1.2 Measured Per-App Resource Usage & Disk Rules (§9.11)

From `service-lifecycle.ts`, `managed-service-pods.ts`, `sandbox-sizes.ts`, `service-admin-setting.ts`, and §9.11:

- **CPU & memory ratios:** `4 GiB` memory per core, `cpuRequestFactor = 0.5`, `cpuLimitFactor = 2`, `memoryRequestFactor = 0.5` (`limits.memory` = `1.0 × reservedMemoryMiB`), `1 GiB` ephemeral storage per Pod (`SANDBOX_EPHEMERAL_MIB = 1024`).
- **Disk sizing (§9.11):** `diskGiB` is `4` to the admin limit (**32 GiB** by default; `16 GiB` per core when omitted, capped at `32 GiB`). **An App is created only when the quota has room for twice its disk** (`2 × diskGiB`), and `service_grow_disk` requires room for the growth plus one copy at the new size.
- **Storage quota keys:** `deploy/managed-runner/services/resource-quota.template.json` enforces **both** `requests.storage` and `sandbox-data-xfs.storageclass.storage.k8s.io/requests.storage`. Both cap the same Ceph XFS storage; raising `requests.storage` alone changes nothing.

| Workload | `requests.cpu` | `limits.cpu` | `requests.memory` | `limits.memory` | `ephemeral-storage` | Steady-State Storage | Creation Room Required (2×) | Pods | PVCs |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **0.25-core App** (default `4 GiB` disk) | `125m` | `500m` | `512Mi` | `1Gi` | `1Gi` | `4Gi` | `8Gi` | `1` | `1` |
| **0.50-core App** (`web` + Postgres, `8 GiB` disk) | `250m` | `1` | `1Gi` | `2Gi` | `1Gi` | `8Gi` | `16Gi` | `1` | `1` |
| **0.50-core App** (max `32 GiB` disk, §9.11) | `250m` | `1` | `1Gi` | `2Gi` | `1Gi` | `32Gi` | `64Gi` | `1` | `1` |
| **Backup / restore-test Pod** (`BACKUP_RESOURCES`) | `250m` | `1` | `1Gi` | `1Gi` | `1Gi` | `+diskGiB` (clone) | — | `1` | `1` |

**Why today's quota fits 6 Apps of `web` + Postgres:**  
`limits.memory` is `12Gi`. Six `0.50`-core Apps consume `6 × 2Gi = 12Gi` (`100%` of `limits.memory`), while leaving `requests.cpu` at `1.5/2`, `requests.memory` at `6Gi/12Gi`, `pods` at `6/16`, `PVCs` at `6/32`, and `storage` at `48Gi/128Gi` (at `8 GiB` disk).

**What breaks at 6 Apps (clones, deploys, backups):**
- **Deploys:** A deploy stops the old run Pod first (freeing its CPU/memory/Pod slot), clones the PVC (**`+1` PVC, `+diskGiB` storage**), runs an `unpack` or `copy` Pod (`rowResources`), starts the new run Pod, and retires the old PVC. Peak extra quota is **`+1` PVC and `+diskGiB` storage** (`+2` PVCs briefly if a prior failed deploy's retired PVC is still detaching).
- **Backups & weekly restore tests (§9.8):** Backups clone the PVC **while the App keeps running** (up to 2 concurrent backup jobs cluster-wide). Each running backup adds **`+250m` CPU req, `+1Gi` memory req & limit, `+1Gi` ephemeral, `+1` Pod, `+1` PVC, `+diskGiB` storage**. At 6 × 0.5-core Apps (`12Gi/12Gi` `limits.memory`), **zero backup Pods can start**, causing `LATE` backup alerts.

### 1.3 Storage Sizing Under the 2× Creation Rule & Proposed Quota

Evaluating `256 GiB` vs `512 GiB` under §9.11's **2× free-room creation rule**:
- **At `256 GiB`:**
  - **8 GiB Apps:** `256 GiB` holds **31 Apps** at creation (`30 × 8 = 240 GiB` used leaves `16 GiB` free for the 31st; the 32nd is refused because only `8 GiB < 16 GiB` remains). At 16 Apps (`128 GiB`), `128 GiB` remains free.
  - **32 GiB Apps:** `256 GiB` holds **at most 7 Apps** (`6 × 32 = 192 GiB` used leaves `64 GiB` free for the 7th; the 8th is refused because only `32 GiB < 64 GiB` remains). While a 7th `32 GiB` App deploys or backs up (`224 + 32 = 256 GiB`), zero storage headroom remains for any other App.
- **At `512 GiB` (recommended):**
  - **8 GiB Apps:** holds **16 Apps** (`128 GiB` used, `384 GiB` free) with full room for concurrent deploys, backups, and disk growths.
  - **32 GiB Apps:** holds **15 Apps** at creation (`14 × 32 = 448 GiB` used leaves `64 GiB` free for the 15th; `480 GiB` used leaves `32 GiB` for a clone) — matching the **16-App** compute target even if nearly every App chooses the `32 GiB` maximum disk.

| Quota Key (`service-budget`) | Current (O3) | Proposed | Notes |
| --- | --- | --- | --- |
| `requests.cpu` | `2` | **`6`** | `4.0` (16 × 250m) + `0.5` (2 backups) + `1.5` headroom |
| `requests.memory` | `12Gi` | **`24Gi`** | `16Gi` (16 × 1Gi) + `2Gi` (2 backups) + `6Gi` headroom |
| `limits.memory` | `12Gi` | **`40Gi`** | `32Gi` (16 × 2Gi) + `2Gi` (2 backups) + `6Gi` headroom |
| `requests.ephemeral-storage` | `16Gi` | **`24Gi`** | `16Gi` (16 × 1Gi) + `2Gi` (2 backups) + `6Gi` headroom |
| `limits.ephemeral-storage` | `16Gi` | **`24Gi`** | Matches `requests.ephemeral-storage` |
| `requests.storage` | `128Gi` | **`512Gi`** | Holds 15 × `32 GiB` Apps (2× rule) or 16 mixed Apps + clones/backups |
| `sandbox-data-xfs.storageclass.storage.k8s.io/requests.storage` | `128Gi` | **`512Gi`** | **Must match `requests.storage`**; raising `requests.storage` alone has no effect |
| `pods` | `16` | **`24`** | `16` run Pods + `2` backup Pods + `6` headroom |
| `persistentvolumeclaims` | `32` | **`48`** | `16` App PVCs + `2` backup clones + `4–8` deploy clones/retired + headroom |

- **Recommendation:** Update `deploy/managed-runner/services/resource-quota.template.json` and `README.md` with the proposed values above (including both storage keys at `512Gi`) and apply to `orbit-cloud-services`.
- **Cost:** `$0` external spend; reserves at most `6/32` cluster CPU (`19%`) and `24Gi/140.4Gi` cluster memory requests (`17%`, `40Gi` limit = `28%`), with thin Ceph storage on `13 TiB` `MAX AVAIL`.

---

## 2. Shorter Deploys

### 2.1 Measured Deploy Downtime & Where It Goes

**Measured totals in the lab** (`docs/cloud-services-design.md` §9.7, §9.9, §9.11, via `service-deploy.it.ts`):
- **Single-component 100 MB App deploy (§9.7):** **50–77 s** total downtime; **`cloneVolume` measured at 5 s** (one sweep; `5–40 s` under the 10-failure chain stress test).
- **Manual rollback (§9.7):** **52 s** total downtime.
- **`redis` deploy with 2 kept folders (§9.11):** **71 s** total downtime.
- **`web` + `db` deploy on busy lab VM (§9.9):** **98 s** (`db`) to **117 s** (`web`).
- **Failed deploy with automatic rollback (§9.7, §9.9, §9.11):** **375–435 s** (of which **300 s** is `START_TIMEOUT_MS = 5 * 60_000`).

**What could not be measured from existing lab records:** `service-deploy.it.ts` records `downMs`, `cloneAskedMs`, and `cloneBoundMs`, but does not log `filesystemReadyAt`, `unpack` Pod deletion/detach, or `run` Pod ready timestamps separately (and no disposable PostgreSQL or running lab VM is present on this host to run a new drill). Consequently, the per-phase split below (other than total `downMs` and `cloneVolume`) and the sweep-polling saving are **estimates** derived from `service-lifecycle.ts` and `service-sweep.ts`.

**Estimated phase breakdown** (for a `50–77 s` single-component deploy across `ServiceSweepHost`'s `POLL_MS = 5_000` loop, which advances one state transition per sweep):

| Phase | Source (`service-lifecycle.ts`) | Status | Duration |
| --- | --- | --- | --- |
| 1. Stop & detach | `removePod(run)` + `SIGINT`/`SIGTERM` + gVisor teardown + `rbd-nbd` `VolumeAttachment` detach | Estimated | ~5–15 s |
| 2. Clone PVC | `cloneVolume()` (`spec.dataSource` → `Bound`) | **Measured (§9.7)** | **5 s** (1 sweep; up to 40 s under load) |
| 3. Fill release | `populate()` (`unpack` Pod `initContainer` + `unpack-release`, or `copy` Pod `fromSandbox` stream) | Estimated | ~15–25 s |
| 4. Detach, start & health | `removePod(unpack/copy)` + `VolumeAttachment` detach + `ensurePod(run)` + `proveEgress` + `ctl configure-service` + health | Estimated | ~15–20 s |
| 5. Sweep polling overhead | 5–7 phase boundaries × `0–5 s` (`2.5 s` avg; less when a phase finishes near a tick) | Estimated | **~12–18 s** |

### 2.2 Is Filling the New Release While the Old One Runs Worth It?

**No.** Under the single-PVC architecture (C6):
1. **RWO volume conflict:** Ceph RBD PVCs are `ReadWriteOnce`. A separate `unpack` or `copy` Pod cannot safely mount the live PVC while the `run` Pod is attached (and is blocked across nodes).
2. **Clone-and-fill data loss:** Cloning the PVC while the old `run` Pod (especially Postgres) is still running and filling the clone leaves any writes made during the 15–25 s fill window out of the clone. Recovering them requires stopping the App and copying `data/` again (measured at **16 s for 1.3 GB** in §9.3, growing linearly with data size).
3. **In-Pod unpack risk:** Unpacking inside the live `run` Pod mixes image-pull/unpack privileges and disk IO with the running App and still fails if `releases/` cannot hold two releases side by side.
4. **Modest ceiling:** Even if step 3 (`populate`) were fully overlapped, steps 1, 2, 4, and 5 still remain.

- **Recommendation:** **Do not** fill while running. Instead, **add event-driven fast re-kick to `ServiceSweepHost`** (matching `SandboxWorker` when `deploy()`, `start()`, or Pod/PVC transitions occur) to eliminate the estimated **~12–18 s** of `POLL_MS = 5_000` idle waits, bringing a `50–77 s` deploy down to an estimated **~35–60 s** with zero data-consistency risk.
- **Cost:** `$0` infrastructure; ~1–2 days engineering in `service-sweep.ts` and `service-lifecycle.ts`.

---

## 3. Custom Domains

### 3.1 How `*.orbitd.app` Reaches Production Today & Fallback Origin Compatibility

- **Current production path (`docs/cloud-services-design.md` §2.3):** `*.PREVIEW_DOMAIN` (`*.orbitd.app`) uses a **Cloudflare orange-cloud proxied wildcard** routing to the `orbit-prod` nginx gateway (`10.66.0.4`), which calls `apiserver` `/api/preview/authorize` and proxies to `orbit-preview-edge` (`10.66.0.3:<NodePort>`). (Unlike `git.orbitd.io`, which uses `cloudflared` in `deploy/gitlab/cloudflared.yaml`, `*.orbitd.app` terminates at Cloudflare proxy → `orbit-prod`.)
- **Cloudflare for SaaS Fallback Origin:** Cloudflare for SaaS requires a **proxied (orange-cloud) DNS record** (`A`, `AAAA`, or `CNAME`, including a `cfargotunnel.com` tunnel) on the `orbitd.app` zone (e.g., `apps.orbitd.app` proxied to `orbit-prod`) as the Fallback Origin ([Cloudflare for SaaS: Getting Started](https://developers.cloudflare.com/cloudflare-for-saas/start/getting-started/)). Because `orbitd.app` already proxies to `orbit-prod` behind Cloudflare, this matches the documented requirement. **Untested:** custom hostnames and a fallback origin have never been configured or tested on the `orbitd.app` zone.

### 3.2 Ownership Verification (Chosen Method)

- **Chosen check:** **Cloudflare's TXT pre-validation record (`_cf-custom-hostname.<hostname>`)**, with Orbit creating the custom hostname via the Cloudflare API and reading `ownership_verification` / `status` from `GET /zones/:zone_id/custom_hostnames/:id`, paired with:
  1. **Routing CNAME:** Owner points `<hostname>` (e.g., `app.example.com`) via `CNAME` to Orbit's SaaS fallback/target hostname (`apps.orbitd.app`).
  2. **Delegated DCV (`_acme-challenge.<hostname>` CNAME):** Optional/recommended so Cloudflare auto-renews edge TLS certificates without manual TXT rotation.
- **Why Cloudflare's TXT check over a separate Orbit TXT record:** Using `_cf-custom-hostname.<hostname>` requires the user to add **one** ownership TXT record instead of two (an Orbit TXT plus Cloudflare's TXT), lets Cloudflare perform the authoritative DNS check before issuing a certificate, and avoids duplicating DNS-polling logic in `apiserver`.
- **Apex domains:** Standard DNS forbids `CNAME` at zone apex (`example.com`). Support subdomains (`app.example.com`) by default; apex domains work only if the owner's DNS provider supports CNAME flattening (e.g., Cloudflare DNS).

### 3.3 HTTPS Behind Cloudflare: Rules & Pricing (Read 2026-12-28)

Using **Cloudflare for SaaS (Custom Hostnames)** on `orbitd.app`:
- **Pricing (read 2026-12-28):**
  - **First 100 custom hostnames: Free** (included on Free, Pro, and Business zone plans).
  - **Additional custom hostnames (>100): $0.10 per custom hostname / month**, up to **50,000** hostnames on self-serve plans (Enterprise required above 50,000).
- **Rules & Limitations (Free / Pro / Business):**
  - Edge TLS certificates are issued and renewed automatically via TXT, Delegated DCV, or HTTP DCV.
  - All custom hostnames route to the `orbitd.app` fallback origin (`orbit-prod` nginx gateway → `/api/preview/authorize` → `orbit-preview-edge`).
  - **Enterprise-only:** wildcard custom hostnames (`*.customer.com`), native apex proxying without DNS-provider flattening, custom uploaded certificates/CSRs, and mTLS on the SaaS zone.
- **Gateway change required:** `gateway/preview-listener/http/preview.conf.example` currently sets `server_name *.__PREVIEW_DOMAIN__;`. It must accept custom hostnames (e.g., `default_server` on the preview listener) and pass `Host` to `/api/preview/authorize`, which already normalizes `Host` (`normalizePreviewHost`) and returns `404` for unknown hosts.
- **Sources:**
  - Cloudflare for SaaS plans & pricing: https://developers.cloudflare.com/cloudflare-for-saas/plans/
  - Cloudflare for SaaS custom hostnames & DCV (TXT, Delegated DCV, HTTP): https://developers.cloudflare.com/cloudflare-for-saas/security/certificate-management/issue-and-validate/validate-certificates/
  - Cloudflare for SaaS setup & fallback origin: https://developers.cloudflare.com/cloudflare-for-saas/start/getting-started/

### 3.4 Warning Page on a Verified Domain (§9.12)

> **Superseded 2026-12-29:** the owner removed the warning page everywhere, so custom domains need no `PUBLIC_WARNING` exception.

- **Yes, the warning page goes away on a verified custom domain** (as §9.12 item 5 already anticipates).
- `PUBLIC_WARNING` in `src/apiserver/src/preview/preview.service.ts` (*"User-hosted content on Orbit Cloud — not affiliated with Orbit"*) protects `orbitd.app`'s shared domain reputation. On a verified custom domain, the App's owner answers for that domain's reputation, so `authorize()` should skip `PUBLIC_WARNING`, letting visitors, OAuth callbacks, and search engines reach the App directly.
- Keep `PUBLIC_WARNING` on `*.orbitd.app` (and if custom domain verification is pending or revoked).

- **Recommendation:** Implement **Cloudflare for SaaS Custom Hostnames** on `orbitd.app` (`_cf-custom-hostname` TXT + CNAME + Delegated DCV), update the nginx preview listener `server_name`, and skip `PUBLIC_WARNING` on verified custom domains.
- **Cost:** **$0/month** for up to 100 custom hostnames (`$0.10/hostname/month` thereafter); ~1 week engineering.

---

## 4. Decisions Needed from the Owner

1. **Capacity:** Approve raising `orbit-cloud-services` `service-budget` (both `requests.storage` and `sandbox-data-xfs.storageclass.storage.k8s.io/requests.storage`) to `6` CPU / `24Gi` memory req (`40Gi` limit) / `24` Pods / `48` PVCs / `512Gi` storage / `24Gi` ephemeral.
2. **Shorter deploys:** Approve dropping live-fill in favor of event-driven sweep re-kick in `ServiceSweepHost`.
3. **Custom domains:**
   - Approve **Cloudflare for SaaS** on `orbitd.app` (100 free hostnames, `$0.10/hostname/month` after) with a proxied fallback origin record and `_cf-custom-hostname` TXT ownership verification.
   - Confirm skipping `PUBLIC_WARNING` on verified custom domains (while keeping it on `*.orbitd.app`).
   - Confirm subdomain-only support (`app.domain.com`) with CNAME-flattening guidance for apex domains.
4. *(From §9.12)* Confirm the related public-App rate-limit and 30-day `Continue` cookie decisions before opening public-until-turned-off Apps broadly.

---

## 5. Tasks to File (After Owner Approval)

1. **Raise `orbit-cloud-services` `service-budget` quota** — Update `deploy/managed-runner/services/resource-quota.template.json` and `README.md` (including both `requests.storage` and `sandbox-data-xfs.storageclass.storage.k8s.io/requests.storage` at `512Gi`), apply to the cluster, and verify `service-backups` + `service-deploy` run with 6+ Apps active.
2. **Event-driven re-kick for `ServiceSweepHost`** — Add immediate wakeup/re-kick on `deploy()`, `start()`, and Pod/PVC transitions in `src/apiserver/src/managed-runners/service-sweep.ts`, and measure per-phase deploy downtime before/after in the lab.
3. **Custom domains via Cloudflare for SaaS** — Add custom domain model + Cloudflare Custom Hostnames API client (`_cf-custom-hostname` TXT + Delegated DCV), configure the proxied fallback origin on `orbitd.app`, update `gateway/preview-listener/http/preview.conf.example` `server_name`, skip `PUBLIC_WARNING` in `preview.service.ts` for verified custom domains, and expose `service_domain_*` / UI controls.
