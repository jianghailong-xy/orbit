# Pre-warmed blank data volumes (Tier 5A)

A new account's managed runner used to wait for its data volume to be made: the claim created, the RBD image
provisioned, the PV bound, the manager's next pass, then on the first attach `mkfs.xfs`, the map and the mount, then
`init-volume`. The Phase 1-4 measurement on the .3 deployment (cold-start-after-phases-1-4.md, 12 signups) put
signup → online at a median of 19.4 s: 8.5 s from signup to the volume's attach, of which 4.4-7.3 s was the manager
waiting for its next poll after the PV was ready, and 3.5 s of format, map and mount after it.

Two changes remove most of that:

- **The PVC-Bound re-kick** (always on). A provisioning that waits for its claim to bind or its PV to be readable is
  asked every 250 ms, for up to a minute, whether that wait is over (`volumeReady`: one claim read and one PV read).
  The moment it is, the worker drives that mapping before anything else, between two mappings of a pass in flight or
  in a pass started at once (managed-runner-worker.ts, "clearance probes").
- **Little left between the bind and the Pod** (always on, 2026-12-14). On production a pool-path signup still took
  4.36 s from its claim bound to its Pod create: the bootstrap credential and the drive's mount Secret were made only
  after the bind, each step re-read the claim, its PV and both Secrets, and every Kubernetes request opened a new TLS
  connection. Now the claim and both credentials are read side by side, the credentials are made while the claim binds,
  the step that records the PV enters STARTING and hands what it read to the next one, the instance's own reads (the
  Pod, the volume's attachments, the image agreement and channel) go side by side, and the client keeps its
  connections. What is left after the bind is a claim and PV read, the Pod and attachment reads, the guard's dry run
  and the create. The guard is still proved before every create, on the fixed name, under the lease, as before.
- **The pool** (opt-in, this page). Volumes made ahead of any signup — provisioned, formatted and initialized, holding
  no user data — from which a new runner's claim takes one instead of waiting for all three.

## What the pool does

The profile's `volumePool.size` (0 to 10) is how many volumes it keeps READY. Each one is a `managed_volume_pool` row
(migration 2303), made by the worker's passes, one at a time per environment:

1. A PREPARING row and its own claim, `mr-pool-<row id>`: the runners' storage class, at the volume of the profile's
   default size (its cores × `storage.diskGiBPerCore`, at least `storage.capacity`), owned by nobody,
   labelled `orbit.dev/volume-pool`.
2. The PV it is provisioned. It must be the claim's, of the class, a CSI volume, **Retained**, and no runner's recorded
   volume; anything else gives the fill up.
3. A dry-run delete of the claim, which the pool's admission guard must refuse (below). Admitted, the guard is not
   installed: the fill is given up before the volume is touched.
4. The init Pod `mr-pool-init-<row id>`: the runner image's `init-volume` alone, exactly as the runner Pod's init
   container runs it (root with CHOWN, FOWNER and DAC_OVERRIDE, `/home/orbit` and its `.orbit-tmp` at `/tmp`), no
   token, Secret, drive, environment or runner label. Its first mount formats the volume.
5. Once it has Succeeded: the Pod deleted, the volume detached, the claim deleted. The PV is then Released — bound to
   nothing that exists, and, being Retained, kept with its filesystem. The row is READY.

A new runner's provisioning takes a READY volume of the profile's current class and capacity in one transaction with its
CREATE_PVC: the row CLAIMED by its mapping, and the mapping's `volumeInitializedAt` set (its first Pod omits
`init-volume`). The PV's `claimRef` is then moved from the pool's deleted claim to the runner's fixed-name claim
`mr-data-<runner uuid>` with no UID — reserved for that one claim — and the claim is created naming the PV in
`spec.volumeName`. The PV controller binds the two at once; the re-kick sees it within 250 ms. When the mapping records
the PV, the row is BOUND in the same transaction.

The refill waits for the runner it served. While a runner that took a pool volume less than 60 s ago
(`VOLUME_POOL_REFILL_HOLD_MS`) is still starting (REQUESTED, WAITING_CAPACITY, PROVISIONING or STARTING, wanted running),
no fill starts and no fill under way makes its init Pod: a fill's format shares the node with the new runner's own map
and mount, which one production signup measured at 5.90 s against 1.80 s uncontended (12-14). The refill starts on the
first pass after that runner is READY, FAILED, deleted or gone, or after the 60 s, whichever is first. The hold is read
from the database on each pass (the row's `claimed_at` and `mapping_id`, the mapping's state), so a restarted or
another apiserver process keeps it, and every claim is still followed by a refill.

Nothing waits on the pool. None READY, the pool off, a PV that is gone or cannot be reserved: the claim is provisioned on
demand, as before, and its first Pod initializes it. A volume that could not be reserved is FAILED and never offered
again.

## What keeps tenants apart

- **A volume is given once.** The database keeps every row's volume (`claim_uid`, `pv_name`, `pv_uid`,
  `volume_handle`) and the mapping it went to once recorded, and its state going forward only: PREPARING → READY →
  CLAIMED → BOUND, any but BOUND → FAILED (trigger `managed_volume_pool_forward_only`, CHECK
  `managed_volume_pool_state_chk`). Nothing leaves BOUND or FAILED; the volume columns are unique, as `pv_uid` and
  `volume_handle` are on `managed_runner`. Two mappings after one READY volume meet on its row: the second's
  conditional UPDATE matches nothing.
- **It holds nobody's data until then.** The init Pod writes only the empty home `init-volume` makes. A PV some mapping
  records is never taken into the pool, whatever its claim says.
- **The guard decides what the manager may do with the new rights.** The pool needs two rights the manager did not have:
  delete claims (its own pool claims) and patch PVs (the one reservation). The second configuration of the admission
  webhook, `deploy/managed-runner/admission/volume-pool-admission-webhook.template.json`, sends the manager's claim
  deletes in the runners' namespace and its PV updates anywhere to the apiserver (`failurePolicy: Fail`), which admits
  a claim delete only for a pool claim whose volume is initialized (or whose fill FAILED), never `mr-data-*`; and a PV
  update only for a CLAIMED row's PV, only of its `claimRef`, only from that row's own pool claim to exactly
  `mr-data-<that row's runner>` in the runners' namespace with no UID. `matchConditions` limit it to the manager's
  username, so the PV controller's own bindings, everywhere in the cluster, never wait on Orbit.
- **The fixed-name rules are unchanged.** The runner Pod on a pooled volume goes through the same Pod guard as any:
  `mr-<runner uuid>`, the reserved generation, the recorded claim UID. A Pod on a pool claim is admitted only as that
  row's init Pod, only from the manager, only while the row is PREPARING and uninitialized.
- **The drive is untouched.** The init Pod mounts no drive, and the runner's `mrf-<runner uuid>` mount Secret and CSI
  volume are made for its own Pod as before.

## Turn it on

1. **The storage class must retain.** `reclaimPolicy: Retain` (the .3 deployment's `runner-data-xfs` does). A fill
   whose PV would be deleted with its claim gives up.
2. **Rights.** Add to the manager's Role: PersistentVolumeClaims `delete`. Add to its ClusterRole: PersistentVolumes
   `patch`. The purge of a closed account needs the same two
   (docs/managed-runner-design.md, "Deleting the volume of a closed account"), pool or no pool.
3. **The guard.** Apply `volume-pool-admission-webhook.template.json` with the namespace, the manager's username, the
   Orbit host and its CA bundle filled in, beside the Pod guard (`matchConditions` needs Kubernetes 1.28 or later; 1.30
   for it to be GA). Check: a dry-run delete of any `mr-data-*` claim by the manager is refused `DATA_VOLUME`.
4. **The profile.** `"volumePool": { "size": 2 }`, and restart the apiserver. The log line that says managed runners
   are enabled names how many blank volumes it keeps. The first fill takes about a minute.

Sizing: about two to three signups a day were measured, so 1-2 is plenty; each READY volume is one thin RBD image of
the runners' capacity and nothing else — the init Pod runs a few seconds per fill (`runner.resources.init`), and no
compute is reserved while volumes wait. The capacity budget (`capacity.storage`) does not count pool volumes: leave room
for `size ×` one default-size volume in its headroom if the pool's provisioned bytes matter there. Only a runner of
the profile's default size takes a pool volume; one with a size of its own has its volume provisioned on demand at
that size.

## Turn it off, change it, clean up

- **Off:** `size` 0 with the section kept. Fills under way finish; no new one starts and nothing is claimed. Remove the
  section only once no row is PREPARING or CLAIMED (`SELECT state, count(*) FROM managed_volume_pool GROUP BY 1`).
- **A new storage class or volume size** (`storage.capacity`, `storage.diskGiBPerCore`, or the runner's default CPU
  limit): READY volumes of the old shape are never claimed. Delete them: for each such row,
  delete its PV (`pv_name`) and its RBD image, then the row.
- **FAILED rows** keep their reason in `last_error`. Their claim and init Pod were deleted; a PV they were provisioned
  stays, Released and Retained, for an operator to delete with its RBD image. After three failures within an hour no new
  fill starts until the hour is over (logged once an hour); fix the cause (the reason says it) and the pool resumes.
- **BOUND rows** are history: the volume is that runner's like any other (backup, restore, volume switch). Do not delete
  them while their PV exists: the unique columns are what keep that PV from ever being pooled again.
- With Ceph-CSI's `extra-create-metadata`, a pooled volume's RBD image metadata names the pool claim it was made for,
  not the runner's claim.

## Not built: standby Pods (Tier 5B)

Unclaimed runner Pods kept running for the next signup would save the remaining attach, mount and start (about 5-7 s
more) but reserve a runner's compute around the clock, cannot be adopted under the fixed-name and identity-annotation
rules the guard enforces, and would need the drive's per-runner mount bound late. The cold-start project deferred it;
the memo is in the Phase 5 task's evidence.
