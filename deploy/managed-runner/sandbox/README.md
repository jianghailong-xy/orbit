# Orbit Cloud sandboxes: cluster objects

The Kubernetes objects of `orbit-cloud-sandboxes`, the namespace Orbit Cloud sandboxes run in
([docs/sandbox-design.md](../../../docs/sandbox-design.md) §4.1, §4.2, §4.4, §5). The cluster operator applies them;
the apiserver never creates any of them. They change nothing in the runners' namespace.

| File | Object | What it is |
| --- | --- | --- |
| `namespace.json` | Namespace `orbit-cloud-sandboxes` | Separate from the runners' `orbit-cloud` |
| `runtimeclass.json` | RuntimeClass `gvisor`, handler `runsc` | Every sandbox Pod runs under it. The node needs gVisor's containerd shim (the T1 spike report gives the install) |
| `manager-rbac.json` | ServiceAccount, Role, RoleBinding, ClusterRole, ClusterRoleBinding `orbit-sandbox-manager` | The sandbox manager's own identity (below) |
| `network-policy.template.json` | NetworkPolicy `sandbox-egress` | No ingress; egress to public IPv4 only (§4.4) |
| `resource-quota.template.json` | ResourceQuota `sandbox-budget` | The sandboxes' totals, and the only place they exist (§5). The operator sets them |
| `storageclass.template.json` | StorageClass `sandbox-data-xfs` | The runners' `runner-data-xfs` with `reclaimPolicy: Delete` and no reflink (§4.2) |

The admission webhook's two sandbox configurations are beside the runners' in [../admission](../admission):
`sandbox-pod-admission-webhook.template.json` and `sandbox-exec-admission-webhook.template.json` (below).

A mount's direct path, off by default, has a kit of its own: [../mount-direct](../mount-direct/README.md). It adds the
manager's NetworkPolicy rights in this namespace, the webhook configuration that bounds them, and the runner side's
egress to the run Pods' TCP 7420.

## The manager's identity

The Role allows, in `orbit-cloud-sandboxes` only: Pods get, list, watch, create, delete; PVCs get, list, create,
patch, delete (`patch` raises a stopped sandbox's claim when a wake with more CPU grows its disk, design S26); `pods/exec` **get and create** (a WebSocket exec needs both: the T1 spike measured 403 with either alone on
k3s v1.36.5, and `kubectl` hides it by falling back to SPDY); events **list** only, so a Pod that never starts fails
quoting Kubernetes' latest event about it (docs/sandbox-design.md §16.12). The ClusterRole adds only reads: the `gvisor`
RuntimeClass and the `sandbox-data-xfs` StorageClass by name (the readiness check of §3), PersistentVolumes and
VolumeAttachments (a wake waits for the volume's previous attachment to go, §4.2).

The runners' manager keeps its own Role, which has no exec. The profile's `sandbox.context.username` is
`system:serviceaccount:orbit-cloud-sandboxes:orbit-sandbox-manager`; its kubeconfig is made as the runner manager's
is ([docs/managed-runner-k3s-xfs-deployment.md](../../../docs/managed-runner-k3s-xfs-deployment.md)), and must never be
the runner manager's.

## Placeholders

- **NetworkPolicy.** Replace the one entry `__SANDBOX_BLOCKED_CIDRS__` in `except` with the profile's
  `sandboxBlockedCidrs`: the node's public addresses, every other host of the cluster and of Ceph by its public
  address, and the deployment's own public addresses when it shares the host. Keep every other entry:

  ```sh
  jq --argjson blocked "$(jq '.sandbox.sandboxBlockedCidrs' profile.json)" \
    '.spec.egress[0].to[0].ipBlock.except |= (map(select(. != "__SANDBOX_BLOCKED_CIDRS__")) + $blocked)' \
    network-policy.template.json > network-policy.json
  ```

  The fixed entries are every private, shared, link-local, loopback and reserved IPv4 range. Cluster DNS is in them
  (sandbox Pods use `dnsPolicy: None` with the profile's public resolvers). The policy names no IPv6 block, so IPv6
  egress is refused. Enforcement needs k3s's network policy controller (kube-router) on. Never remove an entry or add
  an exception without the owner: this policy and the gVisor RuntimeClass are the two locks between a sandbox and
  the Ceph data (§11).
- **ResourceQuota.** The sandboxes' totals live here and nowhere else: Orbit holds no copy of them, no profile field
  templates them, and the apiserver neither writes nor reads this object (the manager's Role has no `resourcequotas`
  rule). The operator chooses every `__QUOTA_*__` value and sets it directly, here or later with `kubectl edit
  resourcequota sandbox-budget -n orbit-cloud-sandboxes`; a change applies to the next Pod or volume made, with no
  apiserver restart:
  - `__QUOTA_CPU__`, `__QUOTA_MEMORY__` (`requests.memory`), `__QUOTA_MEMORY_LIMIT__` (`limits.memory`), `__QUOTA_EPHEMERAL_STORAGE__`,
    and `__QUOTA_STORAGE__` (the volumes of all kept sandboxes, running and stopped): what all
    sandboxes together may hold. On .3 the owner set memory to `32Gi` (2026-12-04; `24Gi` from 2026-12-02) and ephemeral
    storage to `40Gi` (2026-12-13, for Windows sandboxes, which take 16 GiB each); the other values are the .3 operator's (Q8).

  Do not bound the number of Pods (`pods`; .3 had 8 until the owner removed it on 2026-12-30): small sandboxes reach it
  with CPU and memory still free, and ephemeral storage bounds their number already.

  Bound the volumes by `requests.storage` alone (owner, 2026-12-30). A count of them (`persistentvolumeclaims`) fills
  first and deletes stopped sandboxes while storage is still free. The storage class's own key
  (`sandbox-data-xfs.storageclass.storage.k8s.io/requests.storage`) says the same as `requests.storage`, and must not be
  set: a full quota's refusal then names both, the manager does not know the second, and no stopped sandbox is deleted
  to make room, so every new sandbox waits.

  Every sandbox Pod states requests and limits on every container, the canary included, so the quota counts them all.
  A sandbox's Pods request `cpuRequestFactor` (0.5) times its CPU, `memoryRequestFactor` (0.5) times its memory, and
  its full ephemeral storage, with a memory limit equal to its full memory, an ephemeral limit equal to its request, and
  a CPU limit of `cpuLimitFactor` (2) times its CPU, on purpose (Burstable, never Guaranteed: `managed-sandbox-pods.ts`).
  Set `__QUOTA_MEMORY_LIMIT__` above `__QUOTA_MEMORY__` in proportion to `1 / memoryRequestFactor` (e.g. `128Gi` for
  `64Gi` requests at `0.5`) so `limits.memory` does not bind before `requests.memory`. The quota bounds CPU requests and
  has no `limits.cpu`: with one equal to the CPU requests, a full quota of requests would be refused. Leave room for
  the readiness canary (0.1 CPU, 128 MiB, 64 MiB ephemeral, one Pod), or a full quota fails it too.

  When the quota refuses a sandbox's volume or Pod (403, `exceeded quota`), Orbit answers `SANDBOX_NO_CAPACITY`: "no
  room for this sandbox right now; nothing was stopped to make room", with no figure. A create ends `FAILED` with no
  volume left; a wake leaves the sandbox `STOPPED` (stop reason `NO_CAPACITY`) with its volume kept. Neither is a
  stall or `LOST`. What Orbit still holds itself is per account and per sandbox, which one namespace's quota cannot
  say: 1000 kept per account (no per-account running cap: submissions queue when the quota is full), and each sandbox's size. The size is its CPU, with memory following at
  4 GiB per core (the profile's `sandbox.sizes.memoryGiBPerCore`), and the largest sandbox is "Largest sandbox (CPU
  cores)" in Admin → Sandboxes, 16 by default; the profile holds no CPU or memory ceiling. So at 4 GiB per core a
  quota's CPU requests and memory are best set in that ratio, or the smaller of the two is what binds. A create at 1000 kept is not refused: it recycles the account's oldest stopped sandbox. The quota's
  `requests.storage` is therefore what bounds the stopped sandboxes of all accounts.

  **A full storage budget deletes the oldest stopped sandboxes** (the owner's decision of 2026-12-15; design §16.13).
  When the quota refuses a new sandbox's volume on `requests.storage` (or `persistentvolumeclaims`, if set), the manager reads
  that refusal's own figures (requested, used, limited; it still never reads this object) and deletes the
  deployment's oldest stopped sandboxes, by last stop and of any account, until the volume fits: each becomes
  `PURGED` with purge reason `RECYCLED` ("recycled to make room for a new sandbox" in its history), and its claim is
  deleted, with its RBD image. The new sandbox waits in the queue meanwhile and gets its volume on the next pass. A
  running, waking, stopping or queued sandbox is never deleted, nor one that still names a Pod; a request that would
  not fit even with every stopped sandbox gone deletes nothing and waits as before. Each deletion is a warning in the
  apiserver's log: `sandbox <id> of account <id> (<n> GiB, last stopped <time>) was deleted to make room for sandbox
  <id>`. So a stopped sandbox is kept up to 30 days, and less when the budget is full: to keep stopped sandboxes
  their 30 days, size `__QUOTA_STORAGE__` for them. A refusal naming any other resource (CPU,
  memory, ephemeral storage) deletes nothing.

  **A wake with more CPU grows the volume** (design S26): the manager raises the claim's `requests.storage` to the
  new CPU × `diskGiBPerCore` before the run Pod starts, and the quota counts the larger request then. Refused on
  `requests.storage`, the wake waits in the queue with its volume at the size it had, and is asked for again on each
  pass; no stopped sandbox is deleted to make room for a growth. Size `__QUOTA_STORAGE__` for the largest sandboxes'
  disks, not only the ones they were made with.
- **StorageClass.** The `${…}` tokens are the runner class's (`deploy/managed-runner/storage`): same Ceph-CSI build,
  pool, secrets, XFS, `rbd-nbd` and mount options. It has no `reflink` parameter (the patched Ceph-CSI then keeps
  upstream's `reflink=0`), and `reclaimPolicy: Delete`, so a purge that deletes the claim deletes the RBD image. It
  sets `allowVolumeExpansion: true` (the runner class does not): a wake with more CPU raises the claim, the Ceph-CSI
  `csi-resizer` sidecar of the provisioner grows the RBD image, and the kubelet runs `xfs_growfs` when the run Pod
  mounts the volume. The provisioner needs the `csi-resizer` sidecar and the controller-expand secret; on an existing
  cluster the field can be changed in place (`kubectl patch storageclass sandbox-data-xfs -p
  '{"allowVolumeExpansion":true}'`), as can the Role (`kubectl apply -f manager-rbac.json`).
- **Webhooks.** `__ORBIT_HOST__` and the CA bundle as for the runners' webhook (drop `caBundle` for a publicly trusted
  certificate); `__SANDBOX_MANAGER_USERNAME__` is the profile's `sandbox.context.username`. Both use the same token
  configuration of the API server as the runners' webhook.

## Admission

Both configurations post to the runners' webhook, `/api/managed-runner/admission`, with `failurePolicy: Fail`.

- **Sandbox Pods** (`orbit-cloud-sandbox-pods`, selected by the namespace): a Pod CREATE in `orbit-cloud-sandboxes` is
  admitted only from the sandbox manager's identity, only under a name a `ManagedSandbox` row of this deployment
  expects (`sandbox-<id>-unpack` while the row is `UNPACKING`, `sandbox-<id>-run` while it is `STARTING` or
  `WAKING`, holding its compute reservation) or the canary's `sandbox-canary-<uuid>`, and only as exactly the Pod
  `src/apiserver/src/managed-runners/managed-sandbox-pods.ts` builds from that row and the profile. An UPDATE may not
  change the spec, labels or annotations; ephemeral containers and resizes are refused. With the sandbox switch off,
  no sandbox Pod is created.
- **`pods/exec`** (`orbit-cloud-sandbox-exec`, every namespace, CONNECT on `pods/exec`, `pods/attach` and
  `pods/portforward`): its `matchConditions` send Orbit only the sandbox manager's own requests. The manager may exec
  only into a sandbox's run Pod; anything else is refused, a runner Pod included. An operator's `kubectl exec` never
  matches, so it keeps working while Orbit is down.

A Pod the API server alters before validation in a way the shape does not expect is refused, closed: a LimitRange
in the namespace, or a RuntimeClass with `overhead` or `scheduling`, would need the shape (and its spec) changed first.
