# Drive: chunk bytes straight between runners and S3

Status: proposal, 2026-12-04. Builds the "presigned chunk transfer" that
[drive-technical-design.md](drive-technical-design.md) §5.5 and §12 decision 6 left out of v1.

## 1. Why

Every Drive chunk a Cloud runner writes or reads today takes this path:

```
runner Pod on .3 ──HTTPS──▶ https://orbitd.io (Cloudflare proxy, public internet)
                 ──▶ apiserver on 10.66.0.4: hashes it into tmp/, checks the sha256
                 ──S3 PUT──▶ Ceph RGW
```

- The runners' `serverUrl` is `https://orbitd.io`, behind Cloudflare
  (`docs/managed-runner-k3s-xfs-deployment.md`, profile table and Q5). The mount daemon uses the same server
  (`src/drive-mount/main.go:161`). So every byte leaves the internal network, goes through Cloudflare, comes
  back to the apiserver, and then crosses to RGW: two hops for each byte, one of them over the public internet.
- The apiserver writes every chunk to its `tmp/` directory, hashes it, then sends it on
  (`DriveChunksService.putChunk`, `src/apiserver/src/drive/drive-chunks.service.ts`; `FilesService.store`).
  Every Drive byte in the deployment passes through one Node process and one disk.
- `drive_put` sends one chunk at a time and does not ask first which chunks the account already holds
  (`src/runner-go/drive_tools.go:288-304`). The mount daemon does run several uploads at once (`uploadSlots`,
  `src/drive-mount/drivefs/wfile.go`).

Measured: RGW took 6.5 MB/s PUT and 11.8 MB/s GET for 1 GiB, from inside the production apiserver container,
on 2026-11-20 ([walk task comment](orbit-task:350KSOCmssIelClhQC6ah)). A Drive chat's `drive_put` of ten videos
of about 850 MB each ran at 3.9 MB/s on 2026-12-03. Ceph has grown since the 11-20 baseline (the Files pool quota
went from 2 TiB to 10 TiB), so that baseline needs measuring again (§7, step 0).

Drive is meant to carry heavy traffic. If the apiserver stays in the byte path, Drive throughput can never go
past what one apiserver and one Cloudflare round trip allow, however much Ceph grows.

## 2. Goal and limits

**Goal.** When the store is S3, chunk bytes go between the writer or reader and RGW directly, over the
internal network. The apiserver keeps every decision: who may write or read which chunk, the quota, staging,
commits, change groups and undo, Drive chat rules. It stops carrying the bytes.

**What stays as it is:**
- The store's layout: `files/<sha[0:2]>/<sha256>`, one object per chunk of at most 8 MiB, one `file_blob` row each.
- Commits, stagings, versions, the name layer, the retention sweep's rules, Drive chat rules. The commit route does
  not change: it still names chunks that already have staging chunk rows.
- Today's door routes (`PUT …/stagings/:id/chunks/:idx`, `GET …/chunks/:sha256`). They stay for older runners,
  for the local-disk store (self-hosted), and for small chunks (§3.3).

**Not in this round:**
- **Browser uploads and downloads.** RGW is not reachable from the internet, and should not be made reachable just
  for this. The web keeps the door path. §8 says what doing it later would take.
- Multipart uploads, and chunks larger than 8 MiB.
- Any change to Ceph itself (§6.3 says why that still matters).

## 3. Design

### 3.1 Writing: grant, PUT, confirm

```
writer ──POST /runner/drive/stagings/:id/chunk-grants  [{idx, sha256, size}, …]──▶ apiserver
        ◀── per chunk: HELD | DIRECT {url, headers, expiresAt} | DOOR
writer ──PUT url (8 MiB, the signed headers)──▶ RGW          (DIRECT only)
writer ──POST /runner/drive/stagings/:id/chunk-confirms [{idx, sha256, size}, …]──▶ apiserver
        ◀── per chunk: KEPT | RESEND (the object is missing or the wrong size)
writer ──POST /runner/drive/commit (unchanged)──▶ apiserver
```

**The grant** (one request, at most 64 chunks). For each chunk, in this order:

1. Same checks as `putChunk` today: index, sha256 shape, a size from 1 byte to 8 MiB, the staging is this
   owner's and not committed, the runner's generation fence, Drive chat holds, and `quota.assertRoom(owner, size,
   sha256)`.
2. **HELD**: the account already holds these bytes, by the same rule as `heldChunks`
   (`drive.service.ts:838`): a live `file_blob` named by one of this owner's version or staging chunks, with the
   same size. The server writes the staging chunk row now. Nothing is sent.
3. **DOOR**: the store is local, or the size is under the direct threshold (§3.3). The writer uses today's
   `PUT …/chunks/:idx`.
4. **DIRECT**: otherwise. The server stamps `file_blob.last_referenced_at` if the row exists (exactly as
   `store()` stamps first, so the sweep cannot delete those bytes while the writer is sending them; §4.3), then
   signs a PUT URL for `files/<xx>/<sha256>` that expires in 15 minutes.

The grant does **not** answer HELD for bytes that exist in the store but that this account does not hold. That
would let anyone who knows a sha256 claim another account's chunk without having the bytes. An account always
proves it has the bytes, either by sending them through the door or by a PUT that RGW checks against the hash
(§4.1).

**The PUT.** The signed headers are `host`, `content-length` (the exact size) and the integrity header from §4.1.
So RGW refuses a body of any other length or hash. A PUT RGW refuses leaves any object already under that key
unchanged.

**The confirm** (one request, at most 64 chunks). For each chunk: stamp `last_referenced_at`, HEAD the object,
check its `Content-Length` against the declared size. Then upsert the `file_blob` (`storage: 's3'`, clearing
`releasedAt`, `bytesDeletedAt` and `offHostPruneAt` as `store()` does). Then upsert the staging chunk row, flag
usage and call `quota.noteAdded`. That is the same tail `putChunk` runs after `store()`, moved into a shared
function so both paths keep the same order. A missing object or a different size answers RESEND, and the writer
asks for a new grant. Confirm is idempotent, like `putChunk`.

Why a confirm, and not "the commit checks the objects": commit has to stay fast and transactional, and a 5 GiB
file is 640 chunks. Confirming in batches of 64 keeps HEAD requests out of the commit transaction and keeps the
staging chunk row as the one thing commit relies on, as it is today.

### 3.2 Reading: a redirect

`GET /runner/drive/chunks/:sha256` and `GET /runner/drive/stagings/:id/chunks/:idx` keep their checks (the
chunk is one this owner's versions or stagings name, `namesChunk`; bytes deleted answer 410). A caller that
sends `X-Orbit-Direct: 1` gets `307` to a presigned GET for the object, valid for 5 minutes, when the blob's
storage is `s3`. Otherwise the server streams the bytes as today.

- Go's HTTP client follows a 307 and keeps `Range`. It drops `Authorization` because the host changes, which is
  what is wanted: the runner's token never reaches RGW.
- An old caller doesn't send the header, so nothing changes for it.
- The mount daemon (`door.Client.readBlob`), `drive_get` and `drive_sync`'s reads all opt in.

### 3.3 Small chunks stay on the door

A direct write costs three round trips (grant, PUT, confirm) where the door costs one. Design §5.5 sets a budget
for small files: create-write-close of 4 KiB in 60 ms p50 and 250 ms p95, and `tar x` of 2,000 files in 2 minutes.
So chunks under **1 MiB** go through the door. This is a constant in the code, not a setting, and step 3 of the
rollout measures it. Grants and confirms are batched, so a large file pays about 2 extra requests per 64 chunks.

### 3.4 The writers

- **`drive_put` and `drive_sync`** (`src/runner-go/drive_tools.go`, `drive_sync.go`): hash a run of chunks,
  grant them in one request, PUT the DIRECT ones with up to 4 in flight, send DOOR ones through the door, confirm,
  commit. Progress (`driveProgress`) counts the bytes PUT to RGW the same way it counts the door's bytes.
  `drive_put` therefore also stops sending chunks the account already holds: the grant answers HELD.
- **The mount daemon** (`src/drive-mount/drivefs/wfile.go`, `door/door.go`): `putLocked` asks for a grant for its
  chunk, and the daemon batches grants from chunks waiting for upload slots. The spool, the upload slots and the
  bounded memory stay as they are; a slot is held until the confirm. On a DOOR answer, or after two failed direct
  attempts for a chunk, the chunk goes through the door. A dead RGW must slow Drive down, not stop it.
- **Capability.** The grant route is new. A runner or daemon that gets 404 from it (an older apiserver) keeps
  using the door. An older runner never calls it. So the apiserver and runners can be deployed in either order.

### 3.5 Where RGW is reached from

The presigned URL names an endpoint the **writer** can reach, which may not be the apiserver's own:
`ORBIT_DRIVE_S3_DIRECT_ENDPOINT` (for example `http://<rgw on the internal network>:<port>`). With it unset, there
is no direct transfer: every grant answers DOOR, and reads stream. So a deployment turns direct transfer on with
one setting, and self-hosted S3 users opt in the same way.

The signature covers `host`, so the server signs for the direct endpoint's host. RGW must accept that host name;
the spike (§7, step 1) checks this.

## 4. Integrity and safety

### 4.1 The hash check is the whole question

Objects are named by their sha256 and shared by every account that has the same bytes. If a writer could store
other bytes under a name, every file in every account that uses that chunk would be corrupted. Today the
apiserver hashes every chunk itself. With direct PUT, **RGW must refuse a body whose sha256 is not the name**.
Two ways S3 offers this:

- **(a) A signed `x-amz-content-sha256: <hex>`.** For a header-signed request S3 checks the body against it; that
  is how `S3FileStore.put` sends today (`s3-file-store.ts`). For a presigned URL, AWS uses `UNSIGNED-PAYLOAD` by
  default. Whether RGW checks the body when the URL signs `x-amz-content-sha256` as a header, with that value as the
  canonical request's payload hash, has to be **measured on our RGW version, not assumed**.
- **(b) `x-amz-checksum-sha256: <base64>`** (S3's flexible checksums), signed as a header. RGW supports it only in
  newer releases; the spike checks ours.

**The gate.** Direct writes ship only if the spike shows, on production's RGW version, that a presigned PUT with
the wrong bytes (same length, one byte changed) is refused, that an existing object under that key is left
unchanged, and that the right bytes are accepted. The spike also tries an unsigned header and a missing header,
and both must be refused.

**If neither (a) nor (b) holds** on our RGW, the fallback is to PUT to a per-grant key
`incoming/<grantId>`. At confirm, the apiserver GETs and hashes the object, then copies it to `files/<xx>/<sha>`
server-side with S3 CopyObject and deletes `incoming/…`. A bucket lifecycle rule expires leftover `incoming/`
objects after 1 day. That still keeps the apiserver off the write path and off Cloudflare, but it reads every
chunk once (internally). It is worse, and the spike decides whether it is needed.

### 4.2 What a URL lets its holder do

- A PUT URL: write one key, with exactly the signed length and hash, for 15 minutes. Holding it gives nothing
  beyond what the writer could already do through the door, because the bytes have to hash to the name.
- A GET URL: read one chunk this account may already read, for 5 minutes.
- URLs are never written to logs, tool output or errors. The runner and daemon log the route and status only, as
  they do for the door today. A test checks that a direct transfer's tool result contains no `X-Amz-Signature`.
- RGW keys stay only on the apiserver. RGW must refuse anonymous requests and have no public bucket policy. The
  spike checks that an unsigned GET of a known key answers 403.
- **Sandboxes.** Sandboxes block private address ranges (`sandboxBlockedCidrs`), so RGW's internal address is
  unreachable from a sandbox even with a URL. Runner Pods have no NetworkPolicy today (Q2 in the deployment
  doc), so they reach RGW. That reach is new and has to be stated in the deployment doc when it ships.

### 4.3 Retention and quota

- **The sweep cannot delete bytes under a live grant.** The sweep deletes bytes only when the blob has been
  released for the grace period **and** `last_referenced_at` is older than the grace period
  (`file-retention-sweep.ts:293-298`). The grace period is days, and both grant and confirm stamp
  `last_referenced_at`. This is the same protection `store()` uses.
- **A PUT never confirmed** leaves an object with no `file_blob` row. `files orphans` already reports such
  objects (drive-technical-design.md §10.3). Its scrub stays report-only; deleting orphans older than a day under
  `files/` is a later decision, and the grant itself is not recorded in a table.
- **Quota** is checked at grant, against the declared size, and counted at confirm, as `putChunk` does today with
  `Content-Length`. A writer that gets grants and never confirms has used no quota.

## 5. What the apiserver does per chunk, before and after

| | Today (door) | Direct |
| --- | --- | --- |
| Bytes through Cloudflare | 8 MiB | none |
| Bytes through the apiserver | 8 MiB in, 8 MiB out to RGW | none |
| Apiserver disk | 8 MiB in `tmp/` | none |
| Apiserver requests | 1 PUT | 1/64 of a grant, 1/64 of a confirm |
| Apiserver → RGW requests | HEAD + PUT | HEAD (at confirm) |

## 6. Cost and risks

### 6.1 Cost
- Apiserver: a SigV4 query-string signer beside `sigV4Authorization` (the canonical request is the same; the
  signature goes into the query), the grant and confirm routes, the shared tail of `putChunk`, the 307 on the two
  read routes, the new setting, specs. Each route is added for both `/runner/drive` and `/runner/documents`
  (`drive-routes.ts`).
- Runner: grant, PUT and confirm in `drive_put`/`drive_sync`, 4 in flight, read opt-in.
- Mount daemon: grant, PUT and confirm in `putLocked`, read opt-in, door fallback.
- Specs against a real S3-compatible server (`files.pg.spec.ts` already has one), and the spike against real RGW.

### 6.2 Risks
- **RGW load moves to RGW.** That is the point, but RGW then gets 4 PUTs in flight per writer from many runners.
  A slow RGW now shows up directly as slow writes, with no apiserver in between to queue them.
- **Clock skew.** Presigned URLs carry the apiserver's clock. RGW refuses a URL signed more than 15 minutes in the
  future. Hosts already run NTP; the spike notes the skew.
- **Two paths to keep correct.** Door and direct share one function for the tail (§3.1), and the specs run each
  commit test on both.

### 6.3 What this does not fix
If RGW itself only manages about 6.5 MB/s, direct transfer removes the apiserver and Cloudflare hops, but writes
still cannot pass that. Step 0 measures where the time goes before any code is written. If Ceph is the limit,
Ceph's disks are the fix: SSD OSDs, more OSDs, and keeping RGW's pool off the OSDs every runner's RBD volume uses.

## 7. Rollout

0. **Measure first** (no code). From a runner Pod on `.3`: (i) `drive_put` of 1 GiB as today; (ii) a 1 GiB
   PUT straight to RGW with the S3 test bucket's keys (`orbit-files-walk`), from the Pod and from the apiserver host;
   (iii) a 1 GiB PUT to the apiserver through `orbitd.io` that the apiserver discards. That shows how much of today's
   3.9 MB/s is Cloudflare, the apiserver, and RGW. If (ii) from the Pod is not clearly faster than (i), stop here
   and look at Ceph instead.
1. **Spike** against the production RGW version, in the test bucket: §4.1's integrity checks, a presigned GET with
   Range, the direct endpoint's host name, anonymous refusal, clock skew. Report on the task; decide between (a),
   (b) and the fallback.
2. **Apiserver**: grant, confirm, redirect, the setting (unset: nothing changes).
3. **Runner** `drive_put`/`drive_sync`, then **mount daemon**. Measure §5.5's small-file budget with the 1 MiB
   threshold, and 1 GiB and 5 GiB throughput, against step 0.
4. **Production**: set `ORBIT_DRIVE_S3_DIRECT_ENDPOINT`, write the runner Pods' reach to RGW into the deployment
   doc, and run the measurements again.

Acceptance for step 3: a 5 GiB `drive_put` and a 5 GiB `cp` into the mount on a Cloud runner, sha256 equal after
reading back. Throughput at least the step-0 direct RGW number less 20 %. The small-file budget still met. An
intentionally wrong body refused by RGW. A `drive_put` with RGW blocked still finishing through the door.

## 8. Later: the browser

Owners' browsers upload from the internet. Direct transfer for them would need RGW on a public HTTPS name
(through Cloudflare, whose 100 MB request cap is far above 8 MiB chunks), a CORS rule allowing Orbit's origin
for PUT and GET, and the same grant and confirm routes on `/drive/uploads`. That exposes the store publicly,
which is its own owner decision. It doesn't need to block the runner work, because agents running in Cloud
runners are where Drive's heavy traffic comes from.

## 9. Decisions for the owner

1. Run step 0 before any code (recommended), or go straight to the spike.
2. Runner Pods may reach RGW's internal address (needed; sandboxes stay blocked).
3. Browsers stay on the door path this round (recommended), or RGW gets a public name now.
