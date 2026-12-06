# Drive: chunk bytes straight between runners and S3

Status: proposal, 2026-12-04, revised the same day after a review by Fable 5.2 (§10), and again with the apiserver half
(step 3), which follows the RGW spike of step 2 where it corrected §3.1 and §4.1. Revised on 2026-12-05 with step 4b:
a new chunk is PUT straight to its own name and the confirm copies nothing (§3.1, §4, §9 decisions 8 and 9), as the
RGW spike of that step found it safe. Builds the "presigned chunk transfer" that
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

### 3.1 Writing: grant, PUT to the chunk's own name, confirm

```
writer ──POST /runner/drive/stagings/:id/chunk-grants  {chunks: [{idx, sha256, size}, …]}──▶ apiserver
        ◀── {chunks: [{idx, status: HELD | DOOR | DIRECT, and for DIRECT grant, url, headers, expiresAt}, …]}
writer ──PUT url → files/<xx>/<sha256> (≤ 8 MiB, with `headers`; creates the object or is refused)──▶ RGW
writer ──POST /runner/drive/stagings/:id/chunk-confirms {chunks: [{idx, sha256, size, grant}, …]}──▶ apiserver
        ◀── {chunks: [{idx, status: KEPT | RESEND}, …]}
writer ──POST /runner/drive/commit (unchanged)──▶ apiserver

only when RGW answered the PUT 412, because an object is at the name already:
writer ──POST …/chunk-grants {chunks: [{idx, sha256, size, refused: <the grant RGW refused>}]}──▶ apiserver
        ◀── HELD, or DIRECT with a url for incoming/<grantId>: PUT there, then confirm with that grant
```

**Where the PUT goes.** Since step 4b (the owner's choice of 2026-12-04, §9 decision 8) a chunk the account does
not hold is PUT straight to its content's name, `files/<xx>/<sha256>`, and the confirm copies nothing. Until then
every grant had a key of its own, `incoming/<grantId>`, which the confirm copied to the name inside RGW; that copy
cost the direct path a third of its throughput (step 4's walk). The key of its own remains for one case, a chunk
whose name is already taken.

**What must stay true.** Objects under `files/` are named by their sha256 and shared by every account with the same
bytes. Reading a chunk is allowed to any account whose versions or stagings name it (`namesChunk`,
`drive.service.ts:618-623`: "content addressing is not authorisation"). So a staging chunk row must only ever be
written for an account that showed it had the bytes. A confirm that only checked that `files/<sha>` exists would
let account B take a grant for a sha256 of A's, send nothing, confirm, and read A's bytes; and its KEPT or RESEND
would tell anyone whether a given chunk exists in the deployment. Two signed headers close this on the direct path
(the spike of step 4b held RGW 20.2.5 to each, 73 checks):

- **`If-None-Match: *`.** The PUT can only create the object. When one is at the name, whoever wrote it, RGW
  answers `412 PreconditionFailed` and leaves it as it is: bytes, checksum and metadata. Of several such PUTs to one
  name at once exactly one is answered 200, the one that finishes first.
- **`x-amz-meta-orbit-grant: <grantId>`.** The object the PUT creates carries the grant, and a HEAD returns it. The
  header is signed, so it cannot be left out, changed or doubled (`403`). RGW hashed the body against the signed
  checksum before it kept anything (§4.1). So an object at a chunk's name that carries grant G was written through
  G's URL with bytes that hash to the name, and by nothing else.

The confirm keeps a chunk for a grant only when the object carries **that grant**. B's grant never appears on an
object unless B sent the bytes.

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
4. **DIRECT**: otherwise, a PUT URL for `files/<xx>/<sha256>`, valid for 5 minutes. `grantId`, answered as `grant`,
   is a random 128-bit id followed by an HMAC over it and (kind, owner, staging, idx, sha256, size), so it cannot be
   forged or reused for another chunk; `kind` says whether the grant is to the chunk's name or to a key of its own,
   so one cannot be passed off as the other. The HMAC key is derived from `JWT_SECRET`, so every apiserver of a
   deployment checks the grants of the others. The confirm sends the chunk's `sha256` and `size` again beside the
   `grant`; the HMAC is what holds them to the grant.
   The server writes one **`drive_direct_grant` row** per such grant (its random id, the owner, sha256, size and
   when the URL closes) before it answers. A PUT that is never confirmed leaves an object at a content's name that
   no `file_blob` row names; this row is the only thing that finds it again (§4.3).
5. **Asked again** (`refused` names a grant of step 4 for this same chunk, checked by its HMAC): HELD if the
   account holds the bytes by now, DOOR if direct is off, otherwise DIRECT with a PUT URL for `incoming/<grantId>`,
   a key of the new grant's own, which signs neither the condition nor metadata. No row is written for it.

**The grant never looks at what the deployment keeps.** Step 4 answers the chunk's own name whether or not an
object is there, and whether or not another account holds the content: the answer for a sha256 somebody keeps is
the answer for one nobody keeps, so a grant tells an account nothing of another's files. (The first plan for step
4b gave `incoming/` straight away when a `file_blob` row had the bytes. The path in the URL would then have said,
to anyone naming a sha256, whether the deployment keeps it: the leak that led to `incoming/` in the first place.
Dropped on 2026-12-04, §9 decision 9.) Step 5 does not look either: it takes the writer's word that its PUT was
refused, and gives a key from which nothing can be claimed without the bytes.

Quota: one `quota.assertRoom` for the sum of the batch's DIRECT and DOOR bytes, not one call per chunk against
the same cached figure, **plus what the account's open grants may still write**: the sizes of its
`drive_direct_grant` rows whose URL has not closed (§4.3). The grant also updates the staging's `touchedAt`, as
`putChunk` does (`drive-chunks.service.ts:144`), so a long batch doesn't look idle to the sleep hold (technical
design §8.1). **The grant stamps nothing on `file_blob`**: a caller who names a sha256 without sending its bytes
must not be able to hold released bytes from deletion (§4.3).

**The PUT.** The signed headers are `host`, `content-length` (the exact size), `x-amz-checksum-sha256` (the
sha256 in base64), `x-amz-sdk-checksum-algorithm: SHA256`, `x-amz-acl: bucket-owner-full-control` (the signing user
is not the bucket's owner, §4.1) and, to a chunk's name, `if-none-match: *` and `x-amz-meta-orbit-grant`, with
`UNSIGNED-PAYLOAD` as the payload line (§4.1). The grant's `headers` are all but
`host` and `content-length`, which the writer sends as given; `content-length` is the body's. RGW refuses a body of
another length (`403 SignatureDoesNotMatch`) or hash (`400 BadDigest`), and a refused PUT stores nothing.
`BadDigest` means a bad body, and `412` a name that is taken, not RGW down, so the writer's breaker (§3.4) counts
neither.

**When RGW answers 412.** An object is at the name: another writer's, another PUT of this writer's own, bytes the
chunk door stored, or bytes a row has kept for days. RGW says so only once it has the whole body and has found it
to match the checksum: the same PUT with other bytes answers `400 BadDigest` whether or not the key exists, and
`Expect: 100-continue` gets no early answer (§4.1; the probe holds the store to this). So a writer without the
bytes learns nothing from the bucket either. The writer asks about the chunk once more (step 5) and is HELD, or
sends it again to `incoming/<grantId>` and confirms that grant. **A chunk another account already keeps is so
uploaded twice** by an account that does not hold it yet: once refused, once to the key of its own. That is the
price of answering every account alike; a file whose chunks nobody else keeps, the common case and the one the
throughput bar measures, is uploaded once and copied never. Chunks of one file that repeat are sent once by
`drive_put` (it sends distinct contents only); a writer that has one content in two PUTs at the same moment pays the
second upload for the one that loses.

**The confirm** (one request, at most 8 chunks; the writer confirms as its PUTs finish, not once per 64). First
every chunk's grant is checked: its HMAC against (kind, owner, staging, idx, sha256, size). One that does not match
refuses the request, `400 DRIVE_CHUNK_GRANT_INVALID`. Then for each chunk:

1. If the staging already has this chunk row (same idx, sha256 and size), answer KEPT: this is a repeated confirm.
2. If direct is off or its probe has not passed on this apiserver (§4.1), answer RESEND.
3. Check quota again (`assertRoom`); a chunk that no longer fits refuses the request, `507 DRIVE_STORAGE_FULL`, as
   the door does.
4. **A grant to the chunk's name.** HEAD `files/<xx>/<sha256>` with `x-amz-checksum-mode: ENABLED`. Keep the chunk
   only when the object is there with the grant's size, an `x-amz-checksum-sha256` equal to the name, and
   `x-amz-meta-orbit-grant` equal to **this grant**. Anything else answers RESEND: nothing there (the PUT was
   refused, or never sent), another writer's object, the door's object, which carries no grant and no checksum.
   **Nothing is deleted**: what is at a content's name may be what a row names. A missing checksum is never read as
   "the store does not return one": it is what a store that checked nothing answers (§4.1).
   Then the steps of `store()` in its order, in the one function they share (`FilesService.keep`, here through
   `storeAtName`): stamp `file_blob.last_referenced_at` if the row exists; the bytes, which are there already, so
   this is a second HEAD that must show what the first showed (see the races below); then upsert the `file_blob`
   (`storage: 's3'`, clearing `releasedAt`, `bytesDeletedAt` and `offHostPruneAt`). No CopyObject, no DELETE.
5. **A grant to a key of its own.** HEAD `incoming/<grantId>` the same way. Absent answers RESEND. A size other
   than the grant's, or a checksum that is missing or is not the name, answers RESEND and deletes that object.
   Then `keep` again: stamp; if `files/<xx>/<sha>` already holds the bytes, keep it; otherwise CopyObject
   `incoming/<grantId>` → `files/<xx>/<sha>` with `x-amz-copy-source-if-match: <the ETag the HEAD returned>`, a
   copy inside RGW; then the upsert. After step 6, delete `incoming/<grantId>`; a failed delete is left to the
   lifecycle rule (§4.3).
6. The staging chunk row and `touchedAt`, then flag usage and call `quota.noteAdded`. This is the tail `putChunk`
   runs after `store()`, in one function that both paths call (`DriveChunksService.holdChunk`). Then, for a grant
   to the chunk's name, its `drive_direct_grant` row is deleted: the staging row and the `file_blob` row point at
   the bytes and count them from here on.

Confirm is idempotent: a repeated confirm finds the staging chunk row of step 1 and answers KEPT, and two confirms
of one grant at once both answer KEPT.

**The races, one by one.** B is an account without the bytes, A one that has them; G_A and G_B are their grants.

| What happens | What B's confirm finds | Answer |
| --- | --- | --- |
| B takes G_B for a chunk A keeps, sends nothing, confirms | A's object: it carries G_A, or no grant if the door wrote it | RESEND |
| **B takes G_B before A writes; A PUTs; B confirms, before or after A's confirm** | the object A's PUT created, of B's sha256 and size, with RGW's checksum: it carries G_A | RESEND |
| B confirms before anything is at the name | nothing | RESEND |
| B says its PUT was refused and gets `incoming/<G_B′>`, sends nothing, confirms | nothing at that key | RESEND |
| B sends its PUT with a copy source, a metadata directive or another `x-amz-*` header it did not sign, to turn it into a copy of A's object or rewrite A's object's grant | RGW refuses the request, `403` (spike checks 3 and 15; the probe tries one, §4.1) | nothing to confirm |
| B sends other bytes of the right length to the name | RGW: `400 BadDigest`, whether or not the key exists | nothing to confirm |
| A and another writer who has the bytes PUT at once | one `200`, one `412`; the object carries the winner's grant | the winner KEPT; the other asks again |
| A PUTs, then the chunk door stores the same bytes (its PUT is not conditional), then A confirms | the door's object: same bytes, no grant | RESEND; A sends the chunk through the door, which finds it kept |
| A's grant, PUT and confirm, while the retention sweep deletes the bytes of an old row for the same sha256 | A's PUT created the name, so the old bytes were deleted before it. `keep` stamps the row, which waits for the sweep's transaction (§4.3), and looks again | KEPT when A's object is there at the second HEAD; RESEND when it is not (the sweep's delete ran again), and A's next grant creates the name again |

In each row B ends with no staging chunk row, so B's commit of the chunk is refused (`DRIVE_CHUNK_NOT_HELD`) and
B's reads of it answer 404. The spec (`drive-direct.pg.spec.ts` (4), (5), (10)) and the walk on RGW run them.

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
  commit. Progress (`driveProgress`) counts the bytes PUT to RGW the same way it counts the door's bytes, and
  takes back those of a PUT that was refused.
- **A 412** (§3.1): the sender that got it asks about that one chunk again, naming the refused grant, and takes
  HELD or sends the chunk to the URL of the second grant, which is the one it then confirms. Anything else sends
  the chunk through the door. A 412 is the bucket working, so the breaker does not count it.
- **A chunk is its bytes as stored.** RGW stores and serves headers outside `x-amz-*` that a writer adds to its PUT
  (§4.2), `Content-Encoding` among them, and Go's HTTP client would unpack a body served as gzip that it had asked
  for. The direct clients ask for no encoding (`DisableCompression`), and every chunk read is checked against its
  sha256 as before.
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
  steps 4 and 5). That makes the confirm a second check on every chunk, independent of the probe.
- Signing `x-amz-content-sha256: <hex>` as the payload hash is enforced too (`400 XAmzContentSHA256Mismatch`), but
  keeps no checksum for a HEAD to show, so it is not used. The server-hash fallback this section first described
  (confirm GETs the object, hashes it, copies with `if-match`) is not needed; the `if-match` is kept on the copy.

**The write to a chunk's own name, as the spike of step 4b found it on RGW 20.2.5** (73 checks in three passes, in
the test bucket; the report is kept with the task):

- A presigned PUT can sign `if-none-match: *` and `x-amz-meta-orbit-grant`. To a key that exists it answers
  `412 PreconditionFailed` and the object keeps its ETag, Last-Modified, length, checksum, metadata and bytes. A
  HEAD returns the metadata (with or without checksum mode), and so does a presigned GET. Leaving either header out,
  or changing or doubling the metadata, breaks the signature (`403`).
- Two PUTs to one key at once, and eight: one `200`, the rest `412`. The one that **finishes** first wins, whichever
  started first, and HEAD shows its grant.
- **RGW hashes the body before it looks at the condition.** A body that does not match the signed checksum answers
  `400 BadDigest` whether or not the key exists; `412` comes only after the whole matching body, also under
  `Expect: 100-continue`. So only a writer that has a chunk's bytes can learn from the bucket that its name is
  taken. This order is the store's own. VersityGW 1.10, which the specs run against, answers `412` first, without
  reading the body.
- An `x-amz-*` header outside the signature is refused, `403 AccessDenied`: a copy source (onto a new key, or onto
  the object itself with a metadata directive), more metadata, an ACL, customer-key encryption, a storage class,
  tags, a second checksum. Headers outside `x-amz-*` are not protected (§4.2).
- The chunk door's own PUT is not conditional. Over an object a direct PUT wrote it leaves the same bytes with no
  grant and no checksum, and that grant's confirm answers RESEND (§3.1).

**Objects the signing user writes, as step 5 found on production RGW 20.2.5 (2026-12-05).** Production signs the
URLs with a user of its own, `orbit-drive-direct` (§9, decision 5), and the bucket belongs to `orbit-apiserver`,
whose key makes every other request of the store: the confirm's HEAD, the door's reads, the retention sweep. RGW
makes the user whose key wrote an object its owner, and refused the bucket's owner HEAD, GET and `?acl` on an
object `orbit-drive-direct` had written; only DELETE, the bucket's own permission, worked. RGW has no S3 Object
Ownership (`?ownershipControls` answers with a bucket listing), so the bucket cannot take such objects over. The
first probe on production failed for it (`S3 HEAD incoming/probe-… answered 403`) before any grant was given.
Steps 2 to 4 had not seen it: every spike and walk signed with the bucket owner's key.

- **The fix:** every direct PUT signs `x-amz-acl: bucket-owner-full-control`, and the grant's `headers` carry it,
  so the writer has to send it. With it the owner's HEAD in checksum mode and GET answer `200`; without it, `403`.
  Signed, it cannot be left out or changed (`403 SignatureDoesNotMatch`), and an ACL the URL did not sign is
  still refused (`403 AccessDenied`, below). The signing user's bucket policy (`PutObject` and `GetObject` on
  `incoming/*` and `files/*`) needs no `PutObjectAcl` for it. The walk of task 359SS5z1BhKx2r6tezGCZ held RGW to
  this in the test bucket with two throwaway users, an owner and a signer, and the probe below with them.
- **The probe reads as the owner** (step 2 below): what a URL wrote has to answer the store's own HEAD in checksum
  mode and GET, so a store that refuses the owner turns direct off rather than every confirm into RESEND.
- VersityGW 1.10, which the specs run against, has users and bucket policies but keeps no object owner apart from
  the bucket's: its owner reads a signer's object with the ACL or without. The spec with two users
  (`drive-direct-owner.pg.spec.ts`) runs there and against RGW; the refusal itself is held by the walk on RGW and
  by a bucket in the probe's unit spec (`drive-direct-probe.spec.ts`) that keeps RGW's rule.

**Proved at runtime, not once.** All of the above is RGW's own behaviour, found by test, and a spike on one RGW
version doesn't cover a later upgrade, or a self-hosted MinIO or R2 that ignores a header. So the apiserver probes
the direct endpoint itself, at start and every hour, through presigned URLs as a writer has them, signed as a grant
to a chunk's name is (to a key of the probe's own under `incoming/`):

1. It PUTs a known body with one byte changed and expects a refusal. It then PUTs that body under a checksum other
   than the signed one, and with no signed headers at all, and expects both refused, and nothing kept.
2. It PUTs the right body and expects it accepted; expects HEAD, with the bucket owner's key and in checksum
   mode, to return the checksum of that body **and the metadata the PUT signed**; reads it back with the owner's
   key (GET) and through a presigned GET. The URL's user is not the owner, so a store that refuses the owner what
   another user wrote fails here (above).
3. With the key there, through a second URL signed with another grant: the changed body must be answered exactly
   as in step 1, by status and error code (a store that says `412` here would tell a writer without the bytes that
   a content is kept); the right body must be refused; and a HEAD must show the object as it was, the first
   grant's.
4. A PUT that carries a copy source its URL did not sign must copy nothing.
5. It deletes what it wrote.

While this apiserver's latest probe has not passed, every grant answers DOOR, every confirm of a chunk not kept yet
answers RESEND, and reads stream. The probe's result is a log line and the metric
`orbit_drive_direct_probe_passed` (with `…_timestamp_seconds` and `…_failures_total`). Ceph RGW 20.2 passes.
**VersityGW 1.10 does not**, for the order in step 3, so a deployment on it keeps the door; no second mode sends
everything through `incoming/` for such a store.

After this change, the only server-side hash of stored bytes is the weekly `files verify`.

### 4.2 What a URL lets its holder do

- A PUT URL to a chunk's name: **create** `files/<xx>/<sha256>` with exactly the signed length and hash, carrying
  the grant, for 5 minutes. It replaces nothing, so it cannot touch bytes another account reads. A PUT URL to
  `incoming/<grantId>`: write that key, with the signed length and hash. Either way nothing becomes part of the
  drive until a confirm, which checks the grant's HMAC and what the bucket says of the object.
- A GET URL: read one chunk this account may already read, for 5 minutes.
- **What a writer with the bytes learns.** RGW's `412` tells a writer that sent a chunk's right bytes that an object
  is at that name already: that someone in the deployment, itself included, stored or is storing the same 1 to
  8 MiB. It does not say who. The `incoming/` path of step 3 did not tell even that. A writer without the bytes
  learns nothing, from a grant (§3.1) or from the bucket (§4.1).
- **What a reader sees of the writer.** A presigned GET returns `x-amz-meta-orbit-grant`, so an account reading a
  chunk sees the grant of whoever first wrote it: random bits and an HMAC, which name nobody. It opens nothing: a
  confirm also needs the runner credential of the grant's account and the staging the grant was made for.
- **Headers the signature does not cover.** RGW stores `Content-Encoding`, `Content-Type`, `Cache-Control` and
  `Content-Disposition` when a writer adds them to its PUT, and serves them to later readers of the chunk; the
  confirm's CopyObject carried them from `incoming/` to the name as well, so this was true of step 3 too. The bytes
  and their checksum are unchanged. Readers take a chunk as bytes and check its sha256 (§3.4); nothing renders a
  chunk in a browser from the bucket.
- URLs are never written to logs, tool output or errors (§3.4). A test checks that a direct transfer's tool
  result and its error strings contain no `X-Amz-Signature`.
- **A separate RGW user signs the URLs**, with access to the bucket's `incoming/` and `files/` only. The URL
  carries its access key id, which agent code in the Pod can see. A user of its own can be rotated without
  touching the apiserver's main store key. Since step 4b it needs `PutObject` on `files/*` as well as on
  `incoming/*`. Every URL it signs for `files/` is create-only, but the user's own permission is not: its secret,
  which never leaves the apiserver's environment and sits there beside the store's own, could overwrite a chunk
  as the store's key can. What it writes, RGW makes its own; every PUT it signs therefore grants the bucket's
  owner full control (§4.1), or the store's key could not read it.
- RGW refuses anonymous requests and has no public bucket policy. The spike checks that an unsigned GET of a known
  key answers 403.
- **TLS.** The direct endpoint is plain HTTP inside the network (§9, decision 4), so chunk bytes and signed URLs
  cross it in clear, where today they go over TLS to Cloudflare.
- **Sandboxes** block private address ranges (`sandboxBlockedCidrs`), so RGW's internal address stays unreachable
  from a sandbox even with a URL. Runner Pods had no NetworkPolicy when this was written; since 2026-12-04 theirs
  refuses private addresses and names RGW's as its one exception
  ([deployment record](managed-runner-k3s-xfs-deployment.md#runner-egress-2026-12-04)). What is new is not
  that they can reach RGW, but that Drive depends on it, and that agent code there sends bytes to RGW with no
  apiserver between to throttle it.

### 4.3 Retention and quota

- **The sweep cannot delete bytes a confirm is keeping.** The sweep deletes bytes only when the blob has been
  released for the grace period **and** `last_referenced_at` is older than the grace period
  (`file-retention-sweep.ts`, step 4), under the `file_blob` row's lock. The grace period is days: seven, or the
  backup retention when that is longer. Confirm stamps before it looks at the bytes for the last time, as `store()`
  stamps before it puts, and only after a HEAD showed bytes RGW vouches for: a confirm without bytes stamps nothing,
  as a grant stamps nothing.
- **Quota** is checked at grant (the batch's sum and the account's open grants) and again at confirm, and counted
  at confirm, as `putChunk` counts after `store()` today.

**Unconfirmed PUTs under `incoming/`** are bounded as before: a bucket lifecycle rule deletes `incoming/` objects
after 1 day, and nothing else ever names them.

**Unconfirmed PUTs at a chunk's name** are the new case. A writer can take a grant, PUT, and never confirm. The
object is then at `files/<xx>/<sha256>` with no `file_blob` row: nothing counts it, the sweep does not know it, and
a lifecycle rule on `files/` is out of the question, since it would expire kept bytes. Only the grant's
`drive_direct_grant` row points at it.

*One deleter.* The obvious cleanup, "delete the object when its grant expired unconfirmed and no `file_blob` row
names the sha256", is unsafe. The chunk door's `store()` puts the bytes **before** the row that names them exists
(stamp, bytes, row), and its PUT is not conditional. A sweep that found no row and deleted the object could do so
between another writer's PUT and that writer's row, and leave a row naming bytes that are gone. `store()`'s order
protects bytes against the one deleter the system has, because that deleter only ever deletes the bytes **of a
row**, under the row's lock, and leaves a row stamped within the grace period alone. A second deleter that works
without a row has no lock to take and no stamp to respect. So there is none. Instead:

1. **Settle** (`FileRetentionSweep`, step 2b, hourly). A `drive_direct_grant` row whose URL closed more than an
   hour ago is a grant nobody confirmed, since a confirm deletes the row. For its sha256,
   `FilesService.adoptAtName`: if a `file_blob` row has the bytes, nothing is done; otherwise HEAD the name, and if
   an object is there whose checksum, as RGW computed it, is the name, give it a `file_blob` row through `keep`
   (stamp, a second HEAD, row), with the object's size. Then the grant's row is deleted. A bucket that cannot be
   asked leaves the grant for the next sweep. This step deletes no bytes.
2. **Release and delete, as for any bytes.** The adopted row is named by no attachment, version or staging, so the
   sweep's step 3 marks it released in the same run, and step 4 deletes the bytes after the grace period, under
   the row's lock. A writer who stores that content meanwhile stamps the row and holds it, like any other.

So unconfirmed bytes at a name live for **the grace period, seven days or more**, where those under `incoming/`
live one day.

*The races of the cleanup:*

| Beside the settling | What happens |
| --- | --- |
| The grant's PUT is still on its way | The URL closes five minutes after the grant, a PUT must start before that, and the settling waits an hour more. A PUT that takes longer leaves an object nothing points at (below). |
| The grant's confirm arrives late, after the settling | The object still carries the grant, so the confirm keeps it: `keep` finds the adopted row, stamps it and clears `released_at`. After the bytes went, the confirm finds nothing and answers RESEND. |
| The chunk door stores the same content at the same moment | Both go through `keep`. Whichever writes the row first, the other's upsert finds it; the door's PUT over the adopted object is the same bytes. |
| Another grant's confirm for the same content | The same: two `keep`s on one row. |
| A new grant for the content while the adopted bytes wait for the grace period | Its PUT is refused, 412, and the chunk goes to `incoming/` (§3.1); that confirm's `keep` stamps the adopted row and keeps the object that is there, no copy. |
| The sweep's delete of a released row's bytes, an adopted row's or any other, and a new writer of that content | The delete holds the row's lock, and every keeper stamps the row first. A `keep` whose stamp comes first stops the delete. One whose stamp comes second waits for it, finds the row saying the bytes are gone, and puts them back (the door), copies them back (`incoming/`) or, for a grant to the name, looks again: an object its own PUT created after the delete is kept, and nothing there answers RESEND. While the object is there a PUT to the name is refused, 412; once it is deleted the next PUT creates it. |
| A row exists for the sha256, with its bytes | Settling does nothing to it, not even a stamp: the object is what the row names. Bytes a row names are deleted only by step 4, by that row's own dates. |
| An object without RGW's checksum is at the name | Not adopted: it is not known to be those bytes. It is what a door PUT leaves when its process dies before the row is written, as before this change. |

*What can be left with nothing pointing at it:* an object whose PUT ended more than an hour after its URL closed.
The signature limits when a PUT may start, and nothing in this design limits how long one that has started may
take. So a writer that trickles a chunk for over an hour can leave at most 8 MiB at a name for each connection it
holds that long. Nothing reads such an object and nothing deletes it. The next writer of that content finds the
name taken and goes through `incoming/`, whose confirm copies over it and writes its row.

*The bound on what an account can leave.* At a grant, the sizes of the account's open grants (rows whose URL has
not closed) count with what its Drive keeps and what the request asks: **the sum may not pass the quota**, or the
grant is refused, `507 DRIVE_STORAGE_FULL`. A grant counts from the moment it is given until its confirm, from
which the chunk counts as kept, or until its URL closes. A chunk asked about again after a 412 counts beside its
first grant for those five minutes: to let the first go sooner the server would have to ask the bucket what is at
the name, and the room the account then had would tell it what the deployment keeps. So an account can have at most
its free room in open grants at any moment, and every five minutes at most that much again; what it leaves at
names lives for the grace period and is then deleted. This is a limit on the rate, not on the total: an account
that keeps doing it leaves its free room every five minutes, for as long as it can upload that fast. It gives an
account no way to occupy the store that it does not have already, since files stored and then deleted for good
leave their bytes for the grace period too, as fast as the account can upload, and stop counting when they are
deleted. The sum is read without a lock, as every Drive quota check is (`assertRoom`): requests racing at the
limit can pass it by what they carry.

*A closed account.* The row has no foreign key to the account, because it must outlive it for as long as bytes may
be at the name. The purge of a closed account clears the row's `owner_id` (`account-purge.ts`, `PERSON_COLUMNS`);
an account is closed for a week before it is purged, and a grant is settled within about two hours.

## 5. What the apiserver does per chunk, before and after

| | Today (door) | Direct |
| --- | --- | --- |
| Bytes through Cloudflare | 8 MiB | none |
| Bytes through the apiserver | 8 MiB in, and 8 MiB out to RGW if the bytes are new | none |
| Apiserver disk | 8 MiB in `tmp/` | none |
| Apiserver requests | 1 PUT | about 1 (a grant and a confirm, combined across chunks) |
| Apiserver → RGW requests | PUT if new; HEAD first if a row exists (`files.service.ts:378`) | two HEADs of the chunk's name; for a chunk whose name was taken: HEAD, CopyObject if the bytes are not kept, DELETE |
| Apiserver → PostgreSQL | the `file_blob` and staging rows | the same, and one `drive_direct_grant` row inserted at the grant and deleted at the confirm |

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
   **4b.** Step 4 measured the direct path under the bar: every new chunk was written twice, by the writer's PUT
   to `incoming/` and by the confirm's CopyObject. The owner chose to write a new chunk once, at its own name
   (§9.8). A spike on RGW first (§4.1), then the grant, confirm, probe and cleanup of §3.1 and §4.3, the runner and
   the mount daemon following a 412, and step 4's walk again. The walk also found `drive_put` hashing a whole file
   on one core before its first PUT (2.7 s of a 13.2 s put of 1 GiB from the Pod, where a core hashes 0.42 GB/s);
   it now hashes a run of chunks ahead of the ones being sent, as §3.4 describes, and asks `chunks/held` a run at a
   time.
5. **Production**: the signing RGW user (which now needs `PutObject` on `files/*` as well, §4.2), the lifecycle
   rule on `incoming/`, `ORBIT_DRIVE_S3_DIRECT_ENDPOINT`, and the runner Pods' and nodes' reach to RGW written into
   the deployment doc. Then run the measurements again.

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
5. **Decided:** a separate RGW user signs the URLs. Its objects are its own on RGW, which refused the bucket's
   owner on them (step 5, 2026-12-05), so every PUT it signs carries `x-amz-acl: bucket-owner-full-control`
   (§4.1).
6. **Decided:** direct transfer is offered to self-hosted S3 stores too. Any deployment turns it on by setting
   `ORBIT_DRIVE_S3_DIRECT_ENDPOINT`, and the integrity probe guards it. There is no Orbit-Cloud-only switch.
7. **Open, before step 5:** browsers stay on the door path this round (recommended), or RGW gets a public name now.
8. **Decided, 2026-12-04, after step 4's walk:** a chunk nobody holds is written straight to its own name,
   `files/<xx>/<sha256>`, with no `incoming/` object and no CopyObject at confirm (§3.1). The bar stays at
   81.4 MB/s. The two other options, lowering the bar and leaving direct transfer off, were not chosen.
9. **Decided by the project's coordinator, 2026-12-04, while step 4b was built** (the owner's choice in 8 left
   these open):
   - *No lookup.* The grant does not look at what other accounts or the bucket keep. A chunk the account does not
     hold always gets the URL to its own name, and learns that the name is taken only from RGW's 412, which takes
     the right bytes to get (§3.1, §4.2). Content another account already keeps is therefore sent twice by the
     second account: once to the name, refused, and once to `incoming/`.
   - *One deleter.* An unconfirmed object at a name is not deleted by a job of its own. It gets a `file_blob` row
     nothing holds, and the retention sweep deletes it after the grace period (§4.3). Unconfirmed bytes at a name
     therefore live seven days or more, not one.
   - *The bound.* An account's open grants count in its quota check at the grant (§4.3).

## 10. Review

Fable 5.2 reviewed the first draft on 2026-12-04 and answered "ship with changes". This revision takes every
finding. The ones that changed the design:

- **Blocker:** the first draft PUT straight to `files/<sha>` and confirmed by HEAD. Any account could then claim
  another's chunk by its sha256, and the confirm's answer told whether a chunk existed. Step 3 closed it by
  sending every grant's PUT to `incoming/<grantId>`. Step 4b writes to `files/<sha>` again and closes it another
  way (§3.1): the PUT can only create the name and marks the object with its grant, both signed, a confirm keeps a
  chunk only for the grant on the object, and neither a grant nor a confirm says what the deployment keeps.
- The grant stamped `last_referenced_at` for anyone naming a sha256; now only confirm stamps.
- Unconfirmed PUTs were free storage; now `incoming/` expires after a day and quota is checked again at confirm.
  Since step 4b an unconfirmed PUT at a name is given a row and deleted after the grace period, and open grants
  count at the grant (§4.3).
- The hash check was a one-time spike; now the apiserver probes it at runtime and falls back to the door.
- The fallback had a swap race between hash and copy; now the copy uses `if-match`.
- Step 0 could not separate Cloudflare from the apiserver from RGW; now it has four paths and three
  parallelism levels.
- The mount daemon: RGW failures would have taken the mount offline through `health`, and signed URLs would have
  appeared in errors; now direct traffic has its own client, its own breaker and redacted errors.
- The first draft listed Drive chat holds among `putChunk`'s checks; `putChunk` has none (`chatWrite` covers
  mkdir, rename and delete). Removed.
