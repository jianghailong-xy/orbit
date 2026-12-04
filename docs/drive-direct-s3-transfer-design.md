# Drive: chunk bytes straight between runners and S3

Status: proposal, 2026-12-04, revised the same day after a review by Fable 5.2 (§10), and again with the apiserver half
(step 3), which follows the RGW spike of step 2 where it corrected §3.1 and §4.1. Builds the "presigned chunk
transfer" that [drive-technical-design.md](drive-technical-design.md) §5.5 and §12 decision 6 left out of v1.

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
  (`src/runner-go/drive_tools.go:288-304`), although `drive_sync` does ask (`chunks/held`,
  `drive_sync_batch.go:96`). The mount daemon runs up to 8 uploads at once (`uploadSlots`,
  `src/drive-mount/drivefs/fs.go:212`).

Measured: RGW took 6.5 MB/s PUT and 11.8 MB/s GET for one 1 GiB object, from inside the production apiserver
container, on 2026-11-20 ([walk task comment](orbit-task:350KSOCmssIelClhQC6ah)). A Drive chat's serial
`drive_put` of ten videos of about 850 MB each ran at 3.9 MB/s on 2026-12-03.

Those two numbers limit what this design can give one serial writer. If RGW takes 6.5 MB/s and the whole path
takes 3.9 MB/s, the Cloudflare and apiserver leg costs about as much as 9.8 MB/s on its own (1/3.9 − 1/6.5).
Removing it lifts **one stream** at most about 1.7 times. The large gains come from **several chunks in flight**,
and from RGW itself if it scales with them. Ceph has grown since the baseline (the Files pool quota went from
2 TiB to 10 TiB), so step 0 (§7) measures all of this again before any code is written. Two changes need no RGW
reach at all and ship either way (§7, step 1).

Drive is meant to carry heavy traffic. If the apiserver stays in the byte path, Drive throughput can never go
past what one apiserver and one Cloudflare round trip allow, however much Ceph grows.

## 2. Goal and limits

**Goal.** When the store is S3, chunk bytes go between the writer or reader and RGW directly, over the
internal network. The apiserver keeps every decision: who may write or read which chunk, the quota, staging,
commits, change groups and undo. It stops carrying the bytes.

**What stays as it is:**
- The store's layout: `files/<sha[0:2]>/<sha256>`, one object per chunk of at most 8 MiB, one `file_blob` row each.
- Commits, stagings, versions, the name layer, the retention sweep's rules, Drive chat rules. The commit route does
  not change: it still names chunks that already have staging chunk rows.
- Today's door routes (`PUT …/stagings/:id/chunks/:idx`, `GET …/chunks/:sha256`). They stay for older runners,
  for the local-disk store (self-hosted), for small chunks (§3.3), and as the fallback whenever direct fails.

**Not in this round:**
- **Browser uploads and downloads.** RGW is not reachable from the internet, and should not be made reachable just
  for this. The web keeps the door path. §8 says what doing it later would take.
- Multipart uploads, and chunks larger than 8 MiB.
- Any change to Ceph itself (§6.3 says why that still matters).

## 3. Design

### 3.1 Writing: grant, PUT to a key of its own, confirm

```
writer ──POST /runner/drive/stagings/:id/chunk-grants  {chunks: [{idx, sha256, size}, …]}──▶ apiserver
        ◀── {chunks: [{idx, status: HELD | DOOR | DIRECT, and for DIRECT grant, url, headers, expiresAt}, …]}
writer ──PUT url → incoming/<grantId> (≤ 8 MiB, with `headers`)──▶ RGW     (DIRECT only)
writer ──POST /runner/drive/stagings/:id/chunk-confirms {chunks: [{idx, sha256, size, grant}, …]}──▶ apiserver
        ◀── {chunks: [{idx, status: KEPT | RESEND}, …]}
writer ──POST /runner/drive/commit (unchanged)──▶ apiserver
```

**Why every grant gets a key of its own.** Objects under `files/` are named by their sha256 and shared by every
account with the same bytes. Reading a chunk is allowed to any account whose versions or stagings name it
(`namesChunk`, `drive.service.ts:618-623`: "content addressing is not authorisation"). So a staging chunk row must
only ever be written for an account that showed it had the bytes. If the writer PUT straight to `files/<sha>` and
the confirm only checked that the object exists, account B could take a grant for a sha256 of A's, send nothing,
confirm, and read A's bytes. The KEPT or RESEND answer would also tell anyone whether a given chunk exists in the
deployment. A key per grant, `incoming/<grantId>`, exists only if this grant's holder sent bytes RGW accepted.

**The grant** (one request, at most 64 chunks):

1. The route's own checks, as `putChunk` has today: the staging is this owner's, opened by this runner and not
   committed (`staging()`, `runner-drive.controller.ts:529-535`). Then per chunk: index, sha256 shape, and a size
   from 1 byte to 8 MiB.
2. **HELD**: the account already holds these bytes, by the same rule as `heldChunks` (`drive.service.ts:838`): a
   live `file_blob` named by one of this owner's version or staging chunks, with the same size. The server writes
   the staging chunk row now. Nothing is sent. HELD looks only at this account's rows, so it says nothing about
   other accounts.
3. **DOOR**: direct is off or tripped (§4.1), the store is local, or the size is under the direct threshold
   (§3.3). The writer uses today's `PUT …/chunks/:idx`.
4. **DIRECT**: otherwise. The server signs a PUT URL for `incoming/<grantId>`, valid for 5 minutes. `grantId`, answered as `grant`, is
   a random 128-bit id followed by an HMAC over it and (owner, staging, idx, sha256, size), so it cannot be forged or
   reused for another chunk. The HMAC key is derived from `JWT_SECRET`, so every apiserver of a deployment checks the
   grants of the others, and nothing is stored per grant. The confirm sends the chunk's `sha256` and `size` again
   beside the `grant`; the HMAC is what holds them to the grant.

Quota: one `quota.assertRoom` for the sum of the batch's DIRECT and DOOR bytes, not one call per chunk against
the same cached figure. The grant also updates the staging's `touchedAt`, as `putChunk` does
(`drive-chunks.service.ts:144`), so a long batch doesn't look idle to the sleep hold (technical design §8.1).
**The grant stamps nothing on `file_blob`**: a caller who names a sha256 without sending its bytes must not be
able to hold released bytes from deletion (§4.3).

**The PUT.** The signed headers are `host`, `content-length` (the exact size), `x-amz-checksum-sha256` (the
sha256 in base64) and `x-amz-sdk-checksum-algorithm: SHA256`, with `UNSIGNED-PAYLOAD` as the payload line (§4.1).
The grant's `headers` are the two `x-amz-*` ones, which the writer sends as given; `content-length` is the body's.
RGW refuses a body of another length (`403 SignatureDoesNotMatch`) or hash (`400 BadDigest`), and a refused PUT
stores nothing. `BadDigest` means a bad body, not RGW down, so the writer's breaker (§3.4) does not count it.

**The confirm** (one request, at most 8 chunks; the writer confirms as its PUTs finish, not once per 64). First
every chunk's grant is checked: its HMAC against (owner, staging, idx, sha256, size). One that does not match
refuses the request, `400 DRIVE_CHUNK_GRANT_INVALID`. Then for each chunk:

1. If the staging already has this chunk row (same idx, sha256 and size), answer KEPT: this is a repeated confirm.
2. If direct is off or its probe has not passed on this apiserver (§4.1), answer RESEND.
3. Check quota again (`assertRoom`); a chunk that no longer fits refuses the request, `507 DRIVE_STORAGE_FULL`, as
   the door does.
4. HEAD `incoming/<grantId>` with `x-amz-checksum-mode: ENABLED`. Absent answers RESEND. A size other than the
   grant's, or an `x-amz-checksum-sha256` that is missing or is not the name, answers RESEND and deletes the
   object. A missing checksum is never read as "the store does not return one": it is what a store that checked
   nothing answers (§4.1).
5. Only now, with bytes the bucket vouches for, the same steps as `store()` and in its order, in one function both
   use (`FilesService.keep`): stamp `file_blob.last_referenced_at` if the row exists; if `files/<xx>/<sha>` already
   holds the bytes, keep it; otherwise CopyObject `incoming/<grantId>` → `files/<xx>/<sha>` with
   `x-amz-copy-source-if-match: <the ETag the HEAD returned>`, a copy inside RGW that moves no bytes through the
   apiserver; then upsert the `file_blob` (`storage: 's3'`, clearing `releasedAt`, `bytesDeletedAt` and
   `offHostPruneAt`).
6. The staging chunk row and `touchedAt`, then flag usage and call `quota.noteAdded`. This is the tail `putChunk`
   runs after `store()`, in one function that both paths call (`DriveChunksService.holdChunk`).
7. Delete `incoming/<grantId>`. A failed delete is left to the lifecycle rule (§4.3).

Confirm is idempotent: a confirm repeated after step 7 finds the staging chunk row of step 1 and answers KEPT. Two
confirms of one grant at once both answer KEPT: the one that finds the object already gone looks for the row again.

**Why a separate confirm**, and not "the commit checks the objects": the commit is one transaction, and a 5 GiB
file is 640 chunks. S3 calls inside it would hold the transaction for seconds. The staging chunk row stays the one
thing commit relies on, as today.

### 3.2 Reading: a direct URL, fetched separately

`GET /runner/drive/chunks/:sha256` and `GET /runner/drive/stagings/:id/chunks/:idx` keep their checks
(`namesChunk`, or the staging's own row; bytes deleted answer 410 `DRIVE_CHUNK_GONE`). A caller that sends
`X-Orbit-Direct: 1` gets `307` with `Cache-Control: no-store` and a presigned GET for `files/<xx>/<sha>`, valid
for 5 minutes, when the blob's storage is `s3` and direct is on. Otherwise the server streams the bytes as today.

Callers **do not follow the redirect automatically**: their client's `CheckRedirect` returns
`http.ErrUseLastResponse`. They read `Location` and send the GET on a separate HTTP client with a clean set of
headers, `Range` only. Following it automatically would send the generation, pod UID and caller headers to RGW,
and would count RGW's failures as the door's (§3.4).

- RGW answers 404 or 403 with XML, not with a door code. The callers treat any failure of the direct GET (error,
  timeout, non-2xx) as "read it through the door": they ask the same route again without `X-Orbit-Direct`. Only
  the door's own 410 means the bytes are gone.
- An old caller doesn't send the header, so nothing changes for it.
- The mount daemon (`door.Client.readBlob`), `drive_get` and `drive_sync`'s reads all opt in.

### 3.3 Small chunks stay on the door

A direct write costs three round trips (grant, PUT, confirm) where the door costs one. Design §5.5 sets a budget
for small files: create-write-close of 4 KiB in 60 ms p50 and 250 ms p95, and `tar x` of 2,000 files in 2 minutes.
So chunks under **1 MiB** go through the door. This is a constant in the code, not a setting, and step 4 of the
rollout measures it. A request can carry the confirms of finished chunks and the grants of the next ones, so a
steady stream of large chunks costs about one extra apiserver request per chunk.

### 3.4 The writers and readers

- **`drive_put` and `drive_sync`** (`src/runner-go/drive_tools.go`, `drive_sync.go`): hash a run of chunks, grant
  them, PUT the DIRECT ones with up to 4 in flight, send the DOOR ones through the door, confirm as PUTs finish,
  commit. Progress (`driveProgress`) counts the bytes PUT to RGW the same way it counts the door's bytes.
- **The mount daemon** (`src/drive-mount/drivefs/wfile.go`, `door/door.go`): it hashes a chunk only once it holds
  one of the 8 upload slots (`wfile.go:794-796`), so it asks for grants one chunk at a time, combined with the
  confirm of the chunk before. The spool, the slots and the bounded memory stay as they are; a slot is held until
  the confirm.
- **RGW's failures stay out of the door's health.** `door.send` counts every transport error and 5xx into
  `health` (`door.go:483-527`), and Offline stops the mount writing. Direct PUTs and GETs go through their own
  client, and their failures feed a **breaker**, one per process: after 5 direct failures in a minute, the process
  uses the door for 10 minutes, then tries direct again. A dead RGW slows Drive down; it never takes the mount
  offline.
- **No URL in any error.** Go's `*url.Error` prints the whole URL, signature included, and both
  `TransportError.Error()` (`door.go:256`) and the runner's error path pass it through. The direct client wraps
  its errors with the method and the object's key only.
- **Capability and mixed versions.** The grant route is new. A missing route answers 404 like a missing staging
  does, so the client tells them apart by the error's `code`: a 404 without `DRIVE_STAGING_NOT_FOUND` means "this
  apiserver has no direct transfer", and the client uses the door for the rest of its life. In a handover between
  apiserver versions, a confirm that reaches an old apiserver gets that same 404, and the writer sends the chunk
  again through the door. An older runner never calls the route. So the apiserver and runners can be deployed in
  either order.

### 3.5 Where RGW is reached from

The presigned URL names an endpoint the **writer** can reach, which may not be the apiserver's own:
`ORBIT_DRIVE_S3_DIRECT_ENDPOINT`. With it unset, there is no direct transfer: every grant answers DOOR, and reads
stream. One setting turns it on, on any deployment whose store is S3 (§9, decision 6). The signing user's key pair
(§4.2) is `ORBIT_DRIVE_S3_DIRECT_ACCESS_KEY_ID` and `ORBIT_DRIVE_S3_DIRECT_SECRET_ACCESS_KEY`; without them the
store's own key pair signs, so that a self-hosted store needs only the one setting.

Two network paths need it. The runner process runs in the runner Pod; the mount daemon runs on the k3s node
(technical design §5.5). The spike (§7, step 2) found RGW at `http://10.66.0.2:7480`, the address the apiserver
already uses, reachable from a Pod and from the node.

The signature covers `host`, so the server signs for exactly the direct endpoint's host and port. RGW accepted a
URL signed for `10.66.0.2:7480` from a Pod, the node and its own host, and refused the same URL under another
`Host` (`403`).

## 4. Integrity and safety

### 4.1 RGW becomes the hash check

With direct writes, **RGW refusing a body that doesn't hash to the name** is what keeps one account from
corrupting every file that shares a chunk. Today the apiserver hashes every chunk itself.

**The mechanism, as the spike of step 2 found it on RGW 20.2.5** (it corrected this section, which first signed the
checksum header alone):

- The presigned PUT signs `host`, `content-length`, `x-amz-checksum-sha256: <base64>` and
  `x-amz-sdk-checksum-algorithm: SHA256`, with `UNSIGNED-PAYLOAD` as the payload line. A body with one byte changed
  then answers `400 BadDigest` and nothing is stored; a header missing or changed, or another length, answers
  `403 SignatureDoesNotMatch`.
- **Signing `x-amz-checksum-sha256` alone is not enforced.** RGW answered `200` to a one-byte-changed body, stored
  it, overwrote an existing object with it, and kept no checksum. RGW checks and keeps a flexible checksum only when
  an algorithm header names it. Both headers are signed, so a writer cannot leave the algorithm header out.
- A HEAD with `x-amz-checksum-mode: ENABLED` returns the checksum RGW computed, and only for an object whose PUT RGW
  checked. So the confirm compares it with the name and answers RESEND when it is **missing** or different (§3.1,
  step 4). That makes the confirm a second check on every chunk, independent of the probe.
- Signing `x-amz-content-sha256: <hex>` as the payload hash is enforced too (`400 XAmzContentSHA256Mismatch`), but
  keeps no checksum for a HEAD to show, so it is not used. The server-hash fallback this section first described
  (confirm GETs the object, hashes it, copies with `if-match`) is not needed; the `if-match` is kept on the copy.

**Proved at runtime, not once.** The dependence on the algorithm header is RGW's own behaviour, found by test, and a
spike on one RGW version doesn't cover a later upgrade, or a self-hosted MinIO or R2 that ignores the header. So the
apiserver probes the direct endpoint itself, at start and every hour, through presigned URLs as a writer has them. It
PUTs a known body with one byte changed and expects a refusal. It then PUTs that body under a checksum other than
the signed one, and with no checksum headers, and expects both refused, and expects nothing kept. Then it PUTs the
right body, expects it accepted, expects HEAD to return the checksum of that body, reads it back through a
presigned GET, and deletes it. While this apiserver's latest probe has not passed, every grant answers DOOR, every
confirm of a chunk not kept yet answers RESEND, and reads stream. The probe's result is a log line and the metric
`orbit_drive_direct_probe_passed` (with `…_timestamp_seconds` and `…_failures_total`).

After this change, the only server-side hash of stored bytes is the weekly `files verify`.

### 4.2 What a URL lets its holder do

- A PUT URL: write `incoming/<grantId>`, with exactly the signed length and hash, for 5 minutes. Nothing becomes
  part of the drive until a confirm, which checks the grant's HMAC.
- A GET URL: read one chunk this account may already read, for 5 minutes.
- URLs are never written to logs, tool output or errors (§3.4). A test checks that a direct transfer's tool
  result and its error strings contain no `X-Amz-Signature`.
- **A separate RGW user signs the URLs**, with access to the bucket's `incoming/` and `files/` only. The URL
  carries its access key id, which agent code in the Pod can see. A user of its own can be rotated without
  touching the apiserver's main store key.
- RGW refuses anonymous requests and has no public bucket policy. The spike checks that an unsigned GET of a known
  key answers 403.
- **TLS.** The direct endpoint is plain HTTP inside the network (§9, decision 4), so chunk bytes and signed URLs
  cross it in clear, where today they go over TLS to Cloudflare.
- **Sandboxes** block private address ranges (`sandboxBlockedCidrs`), so RGW's internal address stays unreachable
  from a sandbox even with a URL. Runner Pods have no NetworkPolicy (Q2 in the deployment doc). What is new is not
  that they can reach RGW, but that Drive depends on it, and that agent code there sends bytes to RGW with no
  apiserver between to throttle it.

### 4.3 Retention and quota

- **The sweep cannot delete bytes a confirm is copying.** The sweep deletes bytes only when the blob has been
  released for the grace period **and** `last_referenced_at` is older than the grace period
  (`file-retention-sweep.ts:293-298`). The grace period is days. Confirm stamps before it looks at
  `files/<xx>/<sha>` and copies, as `store()` stamps before it puts, and only after the HEAD of `incoming/<grantId>`
  showed bytes RGW vouches for: a confirm without bytes stamps nothing, as a grant stamps nothing.
- **Unconfirmed PUTs are bounded.** A runner could take grants, PUT and never confirm. Those objects are only under
  `incoming/`, and a bucket lifecycle rule deletes `incoming/` objects after 1 day. The spike checks that RGW runs
  lifecycle rules. Until then, a runner can hold at most a day of uncounted bytes, limited by its grants (each grant
  passes `assertRoom` first).
- **Quota** is checked at grant (the batch's sum) and again at confirm, and counted at confirm, as `putChunk`
  counts after `store()` today.

## 5. What the apiserver does per chunk, before and after

| | Today (door) | Direct |
| --- | --- | --- |
| Bytes through Cloudflare | 8 MiB | none |
| Bytes through the apiserver | 8 MiB in, and 8 MiB out to RGW if the bytes are new | none |
| Apiserver disk | 8 MiB in `tmp/` | none |
| Apiserver requests | 1 PUT | about 1 (a grant and a confirm, combined across chunks) |
| Apiserver → RGW requests | PUT if new; HEAD first if a row exists (`files.service.ts:378`) | HEAD, CopyObject if new, DELETE |

## 6. Cost and risks

### 6.1 Cost
- Apiserver: a SigV4 query-string presigner beside `sigV4Authorization`. The `X-Amz-*` values move into the query
  and the payload line differs, so this needs its own tests against AWS's published presigned examples. Also: the
  grant and confirm routes, the shared tail of `putChunk`, the 307 on the two read routes, CopyObject and DELETE in
  `S3FileStore`, the runtime probe, the setting, specs. Each route is added for both `/runner/drive` and
  `/runner/documents` (`drive-routes.ts`).
- Runner: grant, PUT and confirm in `drive_put`/`drive_sync`, 4 in flight, the direct client, the breaker, read
  opt-in.
- Mount daemon: the same, inside the upload slots.
- Specs against a real S3-compatible server (`files.pg.spec.ts` already has one). One of them is the attack in
  §3.1: account B confirms a grant for A's sha256 without sending bytes, gets RESEND, and cannot read the chunk.

### 6.2 Risks
- **RGW load moves to RGW.** That is the point, but RGW then gets 4 PUTs in flight per writer from many runners.
  A slow RGW now shows up directly as slow writes, with no apiserver in between to queue them.
- **Clock skew.** Presigned URLs carry the apiserver's clock. Hosts run NTP; the spike notes the skew.
- **Two paths to keep correct.** Door and direct share one function for the tail (§3.1), and the specs run each
  commit test on both.

### 6.3 What this does not fix
If RGW itself only manages about 6.5 MB/s, direct transfer removes the apiserver and Cloudflare hops, but writes
still cannot pass that. Step 0 measures where the time goes before any code is written. If Ceph is the limit,
Ceph's disks are the fix: SSD OSDs, more OSDs, and keeping RGW's pool off the OSDs every runner's RBD volume uses.

## 7. Rollout

0. **Measure first** (no product code). Use 128 distinct 8 MiB objects, the real workload, at 1, 4 and 8 in
   flight, on four paths:
   1. a runner Pod on `.3` → RGW (test bucket `orbit-files-walk`);
   2. the apiserver host → RGW;
   3. a runner Pod → the apiserver's internal address, through today's door (chunk PUTs into a staging that is
      then abandoned);
   4. a runner Pod → `orbitd.io`, through the same door.

   (1) against (3) gives the apiserver's cost; (3) against (4) gives Cloudflare's; the in-flight columns show what
   parallelism buys on each. Results go on the task. If (1) at 4 in flight is not clearly faster than (3) at 4 in
   flight, steps 2 to 5 wait, and the work is Ceph and step 1.
1. **Ship regardless, no RGW reach needed:** `drive_put` asks `chunks/held` first and sends up to 4 chunks in
   flight; and, if step 0 shows Cloudflare costs much, runners and the mount daemon reach the apiserver at its
   internal address rather than `orbitd.io`.
2. **Spike** against the production RGW version, in the test bucket: which of §4.1's (b) and (a) RGW enforces,
   with a one-byte-changed body; a presigned GET with Range; HEAD with checksum mode; CopyObject with `if-match`;
   a lifecycle rule on `incoming/`; the direct endpoint's host name; reach from a Pod and from the node; anonymous
   refusal; clock skew.
3. **Apiserver**: grant, confirm, redirect, probe, the setting (unset: nothing changes).
4. **Runner** `drive_put`/`drive_sync`, then the **mount daemon**. Measure §5.5's small-file budget with the 1 MiB
   threshold, and 1 GiB and 5 GiB throughput, against step 0.
5. **Production**: the signing RGW user, the lifecycle rule, `ORBIT_DRIVE_S3_DIRECT_ENDPOINT`, and the runner
   Pods' and nodes' reach to RGW written into the deployment doc. Then run the measurements again.

Acceptance for step 4: a 5 GiB `drive_put` and a 5 GiB `cp` into the mount on a Cloud runner, with sha256 equal
after reading back, and throughput at least the step-0 path (1) at 4 in flight, less 20 %. Also: the small-file
budget still met; a one-byte-changed body refused; the §3.1 attack refused; a `drive_put` and a mount write with
RGW blocked still finishing through the door, with the mount never going offline.

## 8. Later: the browser

Owners' browsers upload from the internet. Direct transfer for them would need RGW on a public HTTPS name
(through Cloudflare, whose 100 MB request cap is far above 8 MiB chunks), a CORS rule allowing Orbit's origin
for PUT and GET, and the same grant and confirm routes on `/drive/uploads`. That exposes the store publicly,
which is its own owner decision. It doesn't need to block the runner work, because agents running in Cloud
runners are where Drive's heavy traffic comes from.

## 9. Decisions for the owner

The owner answered on 2026-12-04, items 4 and 6 later that day, before step 3. **Decided** means the owner chose
it then; **open** means it is still the owner's, and is asked before the step that needs it.

1. **Decided:** step 0 runs before any code, and each later step starts only after the owner has seen the step
   before it.
2. **Decided:** runner Pods and k3s nodes may reach RGW's internal address, and agent code there may send bytes to
   RGW with no apiserver between. Sandboxes stay blocked.
3. **Decided:** RGW, not the apiserver, becomes the hash check on the write path, proved by the hourly probe (§4.1).
4. **Decided:** the direct endpoint is plain HTTP on the internal network. In production it is
   `http://10.66.0.2:7480`, the address the apiserver already uses. No TLS work.
5. **Decided:** a separate RGW user signs the URLs.
6. **Decided:** direct transfer is offered to self-hosted S3 stores too. Any deployment turns it on by setting
   `ORBIT_DRIVE_S3_DIRECT_ENDPOINT`, and the integrity probe guards it. There is no Orbit-Cloud-only switch.
7. **Open, before step 5:** browsers stay on the door path this round (recommended), or RGW gets a public name now.

## 10. Review

Fable 5.2 reviewed the first draft on 2026-12-04 and answered "ship with changes". This revision takes every
finding. The ones that changed the design:

- **Blocker:** the first draft PUT straight to `files/<sha>` and confirmed by HEAD. Any account could then claim
  another's chunk by its sha256, and the confirm's answer told whether a chunk existed. Now every grant PUTs to
  `incoming/<grantId>` (§3.1).
- The grant stamped `last_referenced_at` for anyone naming a sha256; now only confirm stamps.
- Unconfirmed PUTs were free storage; now `incoming/` expires after a day and quota is checked again at confirm.
- The hash check was a one-time spike; now the apiserver probes it at runtime and falls back to the door.
- The fallback had a swap race between hash and copy; now the copy uses `if-match`.
- Step 0 could not separate Cloudflare from the apiserver from RGW; now it has four paths and three
  parallelism levels.
- The mount daemon: RGW failures would have taken the mount offline through `health`, and signed URLs would have
  appeared in errors; now direct traffic has its own client, its own breaker and redacted errors.
- The first draft listed Drive chat holds among `putChunk`'s checks; `putChunk` has none (`chatWrite` covers
  mkdir, rename and delete). Removed.
