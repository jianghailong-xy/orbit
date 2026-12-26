# Drive CSI plugin (`drive.orbit.dev`)

The node plugin that gives each managed runner Pod its Drive (docs/drive-technical-design.md
§6.1). The runner container receives one plain directory, `/run/orbit-drive`, with HostToContainer propagation; the
drive's FUSE mount sits below it at `drive/`, made by the plugin, never in the container. The runner makes
`/home/orbit/Drive` a link to it (`src/runner-go/drive_link.go`). Source: `src/drive-mount` (the `csi` command and
packages `csi` and `parent`).

| File | What it is |
|---|---|
| [namespace.yaml](namespace.yaml) | `orbit-drive-system`, Pod Security `privileged`: the plugin and the mount credentials only. |
| [csidriver.yaml](csidriver.yaml) | `drive.orbit.dev`: no attach, inline (ephemeral) volumes only, the Pod's name, namespace and UID passed to the plugin. |
| [rbac.yaml](rbac.yaml) | The plugin may `get` Secrets in `orbit-drive-system`, nothing else. The manager may `get`, `create`, `update`, `delete` Secrets there. |
| [daemonset.yaml](daemonset.yaml) | The plugin (privileged, `hostPID`), with the stock `node-driver-registrar` and `livenessprobe` sidecars. `updateStrategy: OnDelete`. |
| [network-policy.template.yaml](network-policy.template.yaml) | NetworkPolicy `drive-csi-egress`: egress to cluster DNS, the Kubernetes API server and public IPv4 only ([Network](#network)). |
| [admission-policy.yaml](admission-policy.yaml) | Cluster-wide ValidatingAdmissionPolicy `orbit-drive-driver`: no Pod outside the managed-runner namespace may name the driver. |
| [Dockerfile](Dockerfile) | One static binary on `scratch`, with the CA bundle. |

## What it does

- **Publish.** It refuses unless the Pod is in the managed-runner namespace and the volume's attributes are exactly
  `{ runnerId }`. It reads Secret `mrf-<runnerId>`, the mount credential the manager wrote for the Pod's
  generation. The door must admit the Pod: `503 MANAGED_RUNNER_INSTANCE_PENDING` (the manager has not recorded the
  Pod's UID yet) answers `UNAVAILABLE`, which the kubelet retries; a refusal answers `PERMISSION_DENIED`. The plugin then
  starts that runner's privileged parent, which runs the daemon, the watchdog and the remounts. Once the mount
  answers, it binds the plain `/var/lib/orbit-drive/<runnerId>` (never `drive/`) onto the kubelet's target and writes
  `/var/lib/orbit-drive-state/<runnerId>.json`. One Pod of a runner at a time: another one waits (`UNAVAILABLE`) until
  the first is unpublished.
- **Each runner's daemon runs as a uid of its own** (from 300000, `--daemon-uid-base` in daemonset.yaml, clear of the 200000 the older drivers' plugins start from), with no capabilities,
  `no_new_privs` and a seccomp filter. Its spool is `0700` under that uid, so no daemon can read another runner's.
- **Unpublish.** It unmounts the target, stops the daemon after its open commits (at most 60 s), unmounts the drive
  and removes the state file.
- **Who may name the driver (B13), three layers.** The admission policy here; Orbit's webhook inside the managed
  namespace, which allows only the one volume naming the Pod's own runner, mounted only by `runner` at
  `/run/orbit-drive` with HostToContainer; and the plugin's own namespace check. The door's Pod-UID check comes after
  all three.

## Install

Order: the namespace, the CSIDriver, RBAC, the admission policy, then the DaemonSet. Replace every `__…__` first:
the managed namespace is the profile's `kubernetes.namespace`; the manager's ServiceAccount is the one
`admission.managerUsername` names; the server is the profile's `runner.serverUrl`; the image is pinned by digest.
Then add `"files": { "namespace": "orbit-drive-system" }` to the manager's profile. Without that section, runner
Pods get no drive and nothing here is used.

The plugin's image is imported locally as the runner image is (the same local-import caveat as
docs/managed-runner-k3s-xfs-deployment.md): build it from the repository root with
`docker build -f deploy/managed-runner/drive-csi/Dockerfile -t <registry>/orbit-drive-csi:<source sha> .` and use
its digest.

The node needs `/dev/fuse`. If its init did not mount fusectl at `/sys/fs/fuse/connections`, the plugin mounts it
in its own mount namespace: the watchdog aborts a frozen daemon through it.

## Network

The plugin's Pod is not on the host network, and every runner's daemon runs inside it: one network namespace speaks
to the Orbit server for all of the node's drives. `network-policy.template.yaml` limits what it reaches, as the
runners' policy does for runner Pods ([../network/README.md](../network/README.md)):

- cluster DNS, and public IPv4 minus the same blocked list: how the daemons reach the server;
- the Kubernetes API server, by its one address and port: the plugin reads each runner's mount credential from it
  (rbac.yaml). The rule names the endpoint behind the `kubernetes` Service, since the policy is judged after the
  Service's DNAT. On k3s that is the server node's address and port 6443.

Everything else private is refused. The plugin container is privileged and `hostPID`, so this is no boundary for
the plugin itself. It is one for the daemons, which hold no capability and parse what agents write.

Render and apply (the blocked list is the runners', one CIDR per line of `except`):

```sh
read -r address port <<<"$(kubectl get endpoints kubernetes -o jsonpath='{.subsets[0].addresses[0].ip} {.subsets[0].ports[0].port}')"
sed -e "s/__KUBE_APISERVER_ADDRESS__/$address/" -e "s/__KUBE_APISERVER_PORT__/$port/" network-policy.template.yaml \
  | awk -v blocked="203.0.113.7/32 203.0.113.8/32" '
      /__RUNNER_BLOCKED_CIDRS__/ { n = split(blocked, cidr, " "); for (i = 1; i <= n; i++) { line = $0; sub("__RUNNER_BLOCKED_CIDRS__", cidr[i], line); print line }; next }
      { print }' > network-policy.yaml
kubectl apply -f network-policy.yaml
```

**Before the API server moves to another address**, allow the new address beside the old one: the plugin stops
reading credentials the moment the endpoint changes to an address the policy refuses. The template renders only the
current endpoint, so add the new one to the live policy's API server rule as a second `ipBlock` (same port), which
keeps the named exceptions the template does not have. Take the old address out after the move.

**With an internal route** (the profile's `runner.hostAliases`,
[docs/self-hosting.md](../../../docs/self-hosting.md#an-internal-route-for-managed-runners-on-kubernetes)), the
daemons take it too: uncomment `hostAliases` in daemonset.yaml with the profile's address and name, and give this
policy the same one hole the runners' policy gets
([../network/README.md](../network/README.md#the-deployments-internal-address)): that address as a `/32`, TCP 443,
as its own rule. Apply the policy first, then the DaemonSet, then roll the plugin Pod as in
[Restart and upgrade](#restart-and-upgrade-review-a8-row-55): a change of `hostAliases` is a template change like an
image, and nothing restarts until you delete the Pod. To switch it off, apply the DaemonSet without the block, delete
the Pod again, then take the rule out.

A private destination the owner has agreed to is a named exception, added as for the runners
([../network/README.md](../network/README.md#a-named-exception)): `kubectl create --dry-run=client -o json -f
network-policy.yaml` gives the JSON that recipe edits.

Verify it as the runners' is verified, with `../network/verify.sh --namespace orbit-drive-system …`; the namespace's
Pod Security level admits the canary. Then check the plugin still reads its Secrets: start a runner that has the
Drive, read `/run/orbit-drive/status.json` in it, and look for a `secrets` error in the plugin's log. A mistake in
the API server rule fails every new Drive mount on the node, while mounted drives keep working. To remove the
policy: `kubectl -n orbit-drive-system delete networkpolicy drive-csi-egress`.

## Restart and upgrade (review A8, row 55)

The daemons run in the plugin container. When it stops, each daemon commits its open writes and exits; the mounts
stay, so callers meet `ENOTCONN` rather than an empty folder. The kubelet does not publish a running Pod's volume
again, so on start the plugin **adopts** every state file whose target is still mounted. It re-reads the Secret and
mounts over the dead `drive/`, and the parent-directory layout carries the new mount into the running Pod. A daemon
that died without stopping (killed with its container) leaves its spool behind. The parent moves those chunks into
the runner's `unsent/` before the next daemon starts, and `errors.log` names each one. A Pod whose generation was
superseded meanwhile is not mounted again.

The drive is down for the plugin's restart. Measured on k3s v1.36.5 (one node, in Docker, 2026-11-22): 0.8–1.3 s
for a deleted plugin Pod, and 6.8 s for a plugin killed with `SIGKILL` and restarted by the kubelet.

**Upgrade** with `updateStrategy: OnDelete`, one node at a time, when the node's runners are asleep or in a stated
maintenance window:

1. Apply the DaemonSet with the new image digest (or the new `hostAliases`, [Network](#network)). Nothing restarts.
2. On one node: `kubectl -n orbit-drive-system delete pod <orbit-drive-csi pod of that node>`. The DaemonSet starts the
   new image there, and it adopts that node's drives.
3. Check its log (`adopted N drives`) and one runner's `/run/orbit-drive/status.json`, then go on to the next node.

Never delete the DaemonSet while runner Pods use the drive. That stops every node's plugin at once, and nothing
adopts the drives until it is back.

## Moving from an older driver (the rename to Drive)

Before the drive was renamed Drive, this plugin was `documents.orbit.dev`, installed from
`deploy/managed-runner/documents-csi` of the release you deployed it from: namespace `orbit-documents-system`,
DaemonSet `orbit-documents-csi`, policy `orbit-documents-driver`, node directories `/var/lib/orbit-documents`, `-spool`
and `-state`, and runner Pods that receive the drive at `/run/orbit-documents`. A cluster that has not finished the
rename before that one may still run `files.orbit.dev` too (`orbit-files-system`, `orbit-files-csi`,
`orbit-files-driver`, `/var/lib/orbit-files…`, Pods at `/run/orbit-files`); treat it exactly like
`documents.orbit.dev` below.

A Pod's CSI driver cannot change while it runs, so the drivers run side by side until every Pod of an old one has
gone. Every name of the new driver differs from the old ones' (namespace, DaemonSet, policy, CSIDriver, kubelet socket
`/var/lib/kubelet/plugins/drive.orbit.dev`, node directories, daemon uids from 300000 rather than 200000), so neither
touches the other's objects, files or processes. The old plugin keeps working against this release's server: its
daemons call `/api/runner/documents/*`, which the server still answers as an alias of `/api/runner/drive/*`, with the
same mount credentials.

1. **Install the new driver next to the old one.** Apply everything here as in [Install](#install), with the same
   replacements. Leave every object of the old driver in place, and do not re-apply its DaemonSet or change its image:
   its pinned digest is the old binary, which serves only `documents.orbit.dev`. Each node then runs both plugins;
   check that `kubectl get csinode <node> -o jsonpath='{.spec.drivers[*].name}'` lists `documents.orbit.dev` and
   `drive.orbit.dev` on every node that runs runner Pods, and that the new plugin logs no errors.
2. **Start new Pods on the new name.** Change these together, in one restart of the apiserver: upgrade Orbit to a
   release with the Drive names (the apiserver, and the profile's `runner.image` to that release's runner image), and
   set the profile's `files.namespace` to `orbit-drive-system`. From then on the manager writes each new generation's
   mount credential in `orbit-drive-system` and creates every runner Pod with a `drive.orbit.dev` volume mounted at
   `/run/orbit-drive`. The apiserver and the namespace must move together: a `drive.orbit.dev` Pod whose credential
   is in `orbit-documents-system` is never published (the new plugin reads only its own namespace), and an older
   apiserver writing into `orbit-drive-system` creates `documents.orbit.dev` Pods whose plugin cannot find their
   credential. The runner image may go first on its own: a runner of this release uses whichever of `/run/orbit-drive`,
   `/run/orbit-documents` and `/run/orbit-files` its Pod has, while an older runner in a new Pod would not find the
   drive. During the transition the admission webhook still admits a Pod with an old volume (`documents.orbit.dev`
   at `/run/orbit-documents`, `files.orbit.dev` at `/run/orbit-files`, each only at its own path and as strictly the
   template as a new Pod), so an old Pod's updates, such as the manager taking its finalizer off, are not refused. To
   roll back, undo the three changes together; the old driver is still installed.
3. **Let old Pods drain.** A Pod keeps its driver until it ends; its runner's next generation (a restart, an image
   upgrade, a sleep and wake) starts on the new driver. The old plugin still reads the old Pods' credentials in
   `orbit-documents-system` when it restarts, so leave that namespace alone until the end. To see which Pods are left:

   ```
   kubectl -n <managed namespace> get pods -o json \
     | jq -r '.items[] | select(any(.spec.volumes[]?; .csi.driver? == "documents.orbit.dev" or .csi.driver? == "files.orbit.dev")) | .metadata.name'
   ```

   Wait until it prints nothing. Then, on each node, look for bytes an old daemon could not commit
   (`ls /var/lib/orbit-documents/*/unsent/ /var/lib/orbit-files/*/unsent/`) and put any into the drive.
4. **Remove the old driver.** In this order: `kubectl delete daemonset -n orbit-documents-system orbit-documents-csi`;
   the policy (`kubectl delete validatingadmissionpolicybinding,validatingadmissionpolicy orbit-documents-driver`);
   `kubectl delete csidriver documents.orbit.dev`; `kubectl delete namespace orbit-documents-system`, which removes its
   RBAC and the old mount credentials. Then, on each node, remove `/var/lib/orbit-documents`,
   `/var/lib/orbit-documents-spool`, `/var/lib/orbit-documents-state` and
   `/var/lib/kubelet/plugins/documents.orbit.dev`. Do the same with the `orbit-files` names if `files.orbit.dev` is
   still installed.

Once no deployment has an old Pod left, a later release can stop admitting `documents.orbit.dev` and
`files.orbit.dev`, stop looking for `/run/orbit-documents` and `/run/orbit-files`, and drop the server's
`/api/runner/documents` alias.
