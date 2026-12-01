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
| `resource-quota.template.json` | ResourceQuota `sandbox-budget` | The profile's `sandbox.budget`, as Kubernetes' own lock (§5) |
| `storageclass.template.json` | StorageClass `sandbox-data-xfs` | The runners' `runner-data-xfs` with `reclaimPolicy: Delete` and no reflink (§4.2) |

The admission webhook's two sandbox configurations are beside the runners' in [../admission](../admission):
`sandbox-pod-admission-webhook.template.json` and `sandbox-exec-admission-webhook.template.json` (below).

## The manager's identity

The Role allows, in `orbit-cloud-sandboxes` only: Pods get, list, watch, create, delete; PVCs get, list, create,
delete; `pods/exec` **get and create** (a WebSocket exec needs both: the T1 spike measured 403 with either alone on
k3s v1.36.5, and `kubectl` hides it by falling back to SPDY). The ClusterRole adds only reads: the `gvisor`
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
- **ResourceQuota.** `__BUDGET_CPU__`, `__BUDGET_MEMORY__`, `__BUDGET_EPHEMERAL_STORAGE__`, `__BUDGET_STORAGE__` and
  `__BUDGET_PODS__` are the profile's `sandbox.budget` values. `__BUDGET_PVCS__` is the most volumes the namespace may
  hold: the storage budget in GiB (a sandbox's disk is at least 1 GiB), or a smaller bound the operator chooses. Every
  sandbox Pod states requests and limits on every container, the canary included, so the quota counts them all. A
  sandbox's Pods request exactly the reservation it holds, with memory and ephemeral limits equal to it and a CPU
  limit of twice it, on purpose (Burstable, never Guaranteed: `managed-sandbox-pods.ts`). So the quota bounds CPU
  requests and has no `limits.cpu`: with one equal to the budget, a full budget of requests would be refused.
- **StorageClass.** The `${…}` tokens are the runner class's (`deploy/managed-runner/storage`): same Ceph-CSI build,
  pool, secrets, XFS, `rbd-nbd` and mount options. It has no `reflink` parameter (the patched Ceph-CSI then keeps
  upstream's `reflink=0`), and `reclaimPolicy: Delete`, so a purge that deletes the claim deletes the RBD image.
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
