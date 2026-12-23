# What a node needs to run VM runners

The Kubernetes objects and the node setup behind the VM shape of a managed runner
([contract](../../../docs/cloud-runner-microvm-contract.md)), and the [runbook](#runbook) for them.

**All of it is off by default.** Nothing here is applied by an install, a release or `/upgrade`. Once applied it still
starts no VM: that takes the profile's `runner.vm.enabled` with `capacity.compute.kvmSlots`, and then a switch per
runner. With either off, every runner is the runc Pod it was.

| File | What it is |
| --- | --- |
| [config.example.env](config.example.env) | Every value the manifests and the node check need. Copy it outside the repository. |
| [render.sh](render.sh) | Fills the manifests from that copy and prints them. Talks to no cluster. |
| [namespace.yaml](namespace.yaml) | `orbit-blk-system`, Pod Security `privileged`: the plugin, its records and the image pin only. |
| [csidriver.yaml](csidriver.yaml) | `blk.orbit.dev`: inline volumes only, no attach. |
| [rbac.yaml](rbac.yaml) | The plugin's ServiceAccount writes ConfigMaps in `orbit-blk-system` alone. The manager may `get` them there and nothing more. In the runner namespace it may also `list` events, where the kubelet says why a volume does not mount. |
| [admission-policy.yaml](admission-policy.yaml) | Ties each daemon record to the node of the plugin that writes it. |
| [daemonset.yaml](daemonset.yaml) | The storage plugin ([src/blk-csi](../../../src/blk-csi/README.md)) on every VM runner node. |
| [network-policy.yaml](network-policy.yaml) | The plugin's Pods reach the API server, the monitors and the OSDs, nothing else. |
| [kvm-device-plugin.yaml](kvm-device-plugin.yaml) | `/dev/kvm` slots for VM runners and sandboxes, and the sandboxes' quota of them. |
| [image-pin.yaml](image-pin.yaml) | Keeps the VM image on the node while every runner sleeps. |
| [node/node-setup.sh](node/node-setup.sh) | The node itself: packages, Ceph client libraries, passt's profiles, and a check of all of it. |
| [Dockerfile](Dockerfile) | The plugin's image: the plugin on Ceph's own v20.2.5 image. |
| [test/test-manifests.py](test/test-manifests.py) | Applies all of it to a throwaway k3s in a VM and uses it. |

## Why it is built so

- **The Ceph client is pinned to 20.2.5.** The cluster's newer keys (type `aes256k`) are refused by Debian 13's own
  librbd 18.2.7: `error connecting: Invalid argument`. `node-setup.sh` therefore puts librbd and librados **20.2.5** in
  `/usr/local/lib/orbit-blk/ceph-20.2.5`, each package checked by its sha256, and a systemd drop-in for `orbit-blk-*`
  units makes only the storage daemons load them. The packages are Ceph's for Debian 12, as Ceph has none for 13. The
  plugin's image carries the same version for `rbd` and `ceph`.
- **passt's AppArmor profile gets one rule more on Linux 6.12: `userns,`.** passt puts itself into a user namespace. Linux
  6.1 on `.3` does not mediate that. Debian 13's 6.12 does, and without the rule passt is denied and no VM runner gets a
  network. [node-profiles.sh](../windows-sandbox-image/node/node-profiles.sh) adds it where the kernel asks for it and
  changes nothing else: the seccomp profile and the rest of the AppArmor profile are the ones the Windows sandboxes use.
- **Admission, because RBAC cannot tell nodes apart.** Every node's plugin is one ServiceAccount, and a record that says
  `STOPPED` lets a second writer onto a volume. The policy takes the node from the plugin's own token.
- **One device plugin for all of `/dev/kvm`.** A slot is only a count, and the plugin cannot see who asks. VM runners are
  limited by the manager (`capacity.compute.kvmSlots`), sandboxes by the ResourceQuota `sandbox-kvm`. The node offers the
  sum, so neither can take the other's.
- **`runner.hostAliases` works for VM runners, through the config disk.** The kubelet writes the aliases to the Pod's
  `/etc/hosts`, which a guest never sees. The launcher copies those lines to the config disk, and guest init adds them to
  the guest's `/etc/hosts`. Refusing the field instead would have kept VM runners off an
  [internal route](../../../docs/self-hosting.md#an-internal-route-for-managed-runners-on-kubernetes).

## Runbook

Every command names its cluster. Set these once; `config.env` is your copy of `config.example.env`.

```bash
K="kubectl --kubeconfig $ADMIN_KUBECONFIG --context $CONTEXT"
C=/root/orbit-vm/config.env        # outside the repository, the same file on the admin host and the node
NODE=<the VM runner node>
cd deploy/managed-runner/blk-csi
. "$C"
```

Needed: Kubernetes 1.32 or later, and a cluster whose network plugin enforces NetworkPolicy. The node is Debian 13 on
amd64 with KVM, already joined to the cluster, and its CPU has one thread per core
([why](../../../docs/cloud-runner-microvm-smt.md)). Nothing here changes the container runtime or k3s, or restarts it.

**The runc Cloud runners must already be set up**, as
[Deploy a test environment](../../../docs/managed-runner-kubernetes-operations.md#deploy-a-test-environment) does: the
runner namespace and the sandbox namespace, the manager's ServiceAccount, its Role (step 3 there) and its kubeconfig, and
the admission guard. This runbook adds the VM shape to that and makes none of it. Check before step 1, all from `$C`:

```bash
$K get ns "$MANAGED_RUNNER_NAMESPACE" "$SANDBOX_NAMESPACE"                              # both exist
$K -n "$MANAGER_SERVICE_ACCOUNT_NAMESPACE" get serviceaccount "$MANAGER_SERVICE_ACCOUNT"
$K auth can-i get configmaps -n "$MANAGED_RUNNER_NAMESPACE" \
  --as "system:serviceaccount:$MANAGER_SERVICE_ACCOUNT_NAMESPACE:$MANAGER_SERVICE_ACCOUNT"  # yes: the manager's Role
$K get validatingwebhookconfigurations,mutatingwebhookconfigurations | grep -i orbit       # the admission guard
```

A missing namespace fails step 5's apply (the KVM quota goes into the sandbox namespace, the manager's events Role into
the runner namespace), and a missing Role fails step 6's check of the manager's own namespace.

### 1. Install

1. **Images.** Build the plugin from a clean checkout and the VM image from
   [vm-image](../vm-image/README.md). Publish either only with the owner's OK. Put the digests, and the digest of the
   device plugin the sandboxes already use, in `$C`.

   ```bash
   docker build -f Dockerfile -t "$REGISTRY/orbit-blk-csi:$(git rev-parse --short HEAD)" ../../..
   ```

2. **The Ceph client**, on a Ceph admin host. It is a new identity, for this pool and nothing else, and never the CSI
   provisioner's or the admin's:

   ```bash
   ceph auth get-or-create client.orbit-blk mon 'profile rbd' osd 'profile rbd pool=<RBD_POOL> namespace=""' >/dev/null
   ceph auth get client.orbit-blk | grep caps     # without grep it prints the key too
   ```

   Keep `namespace=""`: without it the key also opens every named namespace of the pool. Whoever steals this key can read
   and write every image in the pool.

   **Runners in a RADOS namespace** (their PVs' `radosNamespace` is set): name that namespace in the caps instead, and set
   `RADOS_NAMESPACE` to it in `$C`. `render.sh` passes it to the plugin (`--rados-namespace`) and `node-setup.sh check`
   opens its test image there:

   ```bash
   ceph auth get-or-create client.orbit-blk mon 'profile rbd' osd 'profile rbd pool=<RBD_POOL> namespace=<RADOS_NAMESPACE>' >/dev/null
   ```

   The key then opens that namespace of the pool and nothing else. An existing key's caps are changed with
   `ceph auth caps client.orbit-blk mon 'profile rbd' osd '…'`, which replaces all of them.

3. **The node**, as root on it, from the same checkout:

   ```bash
   node/node-setup.sh install
   install -m 0600 /dev/null /etc/orbit-blk/ceph-key
   cat > /etc/orbit-blk/ceph-key       # paste the key alone (ceph auth print-key client.orbit-blk), then Ctrl-D
   node/node-setup.sh check "$C"
   ```

   The check must print nine `ok` lines. It covers the CPU's threads, KVM, both passt profiles and the **librbd 20.2.5**
   the daemons load, and it ends by opening a connection to Ceph with this key exactly as a storage daemon does. `Invalid
   argument` there means the old librbd was loaded, `Operation not permitted` means the wrong key or caps.

4. **The node in the cluster.** The taint keeps every other Pod off it. Both commands are safe to run again:

   ```bash
   $K label node "$NODE" orbit.dev/vm-runner=true --overwrite
   $K taint node "$NODE" orbit.dev/vm-runner=true:NoSchedule --overwrite
   ```

   A VM runner needs neither the Drive plugin nor Ceph-CSI's node plugin, so they may stay off this node. **The Android
   and Windows sandboxes' Pods do not tolerate the taint yet**, so they cannot run here until that is added. Their KVM quota
   counts from now on all the same, wherever they run: do not set `SANDBOX_KVM_SLOTS` lower than what they use today.

   The sandboxes' own DaemonSet `kube-system/orbit-kvm-device-plugin` must not select this node.

5. **The manifests.** Look at the rendered objects, let the server judge them, then apply. The sandbox namespace must
   exist, as the KVM quota goes there.

   ```bash
   ./render.sh "$C" namespace.yaml | $K apply -f -                                       # needs the precondition's namespaces
   ./render.sh "$C" | $K apply --dry-run=server -f -
   ./render.sh "$C" | $K diff -f -
   ./render.sh "$C" | $K apply -f -
   $K -n orbit-blk-system rollout status daemonset/orbit-blk-csi
   $K -n orbit-blk-system rollout status daemonset/orbit-vm-image-pin --timeout=15m    # the first pull
   $K -n kube-system rollout status daemonset/orbit-vm-kvm-device-plugin                # else the count below is empty
   $K get csinode "$NODE" -o jsonpath='{.spec.drivers[*].name}'                         # blk.orbit.dev
   $K get node "$NODE" -o jsonpath='{.status.allocatable.devices\.kubevirt\.io/kvm}'    # both kinds of slots together
   ```

6. **Who may write what:**

   ```bash
   PLUGIN=system:serviceaccount:orbit-blk-system:orbit-blk-csi
   MANAGER=system:serviceaccount:$MANAGER_SERVICE_ACCOUNT_NAMESPACE:$MANAGER_SERVICE_ACCOUNT
   for ns in $($K get ns -o jsonpath='{.items[*].metadata.name}'); do for who in $PLUGIN $MANAGER; do
     for verb in get list create update patch delete; do
       [ "$($K auth can-i $verb configmaps -n $ns --as $who)" = yes ] && echo "$ns ${who##*:} $verb"
     done; done; done
   ```

   Of the plugin it may print only `orbit-blk-system` with `get list create update delete`. Of the manager only `get`,
   there and in its own namespace. The `get` in `orbit-blk-system` is `rbac.yaml`'s. The one in its own namespace (fencing
   receipts) is not made here: it is the manager's Role of the runc setup, step 3 of
   [Deploy a test environment](../../../docs/managed-runner-kubernetes-operations.md#deploy-a-test-environment). If it is
   missing, the [precondition](#runbook) was not met: make that Role, do not widen `rbac.yaml`.

   `$K auth can-i list events -n "$MANAGED_RUNNER_NAMESPACE" --as $MANAGER` must print `yes`. Without it VM runners start
   and recover all the same, but `lastError` does not say why a volume does not mount.

   `KUBE_APISERVER_ADDRESS` and `KUBE_APISERVER_PORT` come from the `kubernetes` Service's EndpointSlice, with the
   command in `config.example.env`. `kubectl get endpoints` gives the same but reads the deprecated v1 Endpoints API.

7. **The runners' NetworkPolicy covers VM Pods as it is**: it selects every Pod of the namespace, and a guest's traffic
   leaves as its Pod's. What changes is the blocked list. Add the new node's public addresses to it, render and apply
   it again ([network](../network/README.md#render)), and prove enforcement **on this node**, since each node enforces for
   its own Pods. List the monitors, the OSDs' hosts and the API server beside what `.3` is checked with.

   `verify.sh` runs its canary from the **sandbox base image** (`orbit-sandbox-base`,
   [sandbox-base](../sandbox-base/Dockerfile)), by digest, on this node. The node must already have it or be able to pull
   it: check with `ssh "$NODE" crictl images --digests | grep orbit-sandbox-base`, and import it there as the other nodes
   got it if it is missing. Otherwise the canary never starts and the check fails on a timeout, not on the policy.

   ```bash
   KUBECTL="$K" ../network/verify.sh --namespace "$MANAGED_RUNNER_NAMESPACE" --node "$NODE" \
     --image "$REGISTRY/orbit-sandbox-base@sha256:<digest>" \
     --refused "${CEPH_MONITORS//,/:3300,}:3300,$KUBE_APISERVER_ADDRESS:$KUBE_APISERVER_PORT"
   ```

8. **The profile.** Add the VM section to the manager's profile and restart the apiserver, which reads it at its start:

   ```json
   {
     "runner": { "vm": {
       "enabled": true, "image": "<VM_IMAGE>",
       "nodeSelector": { "orbit.dev/vm-runner": "true" },
       "tolerations": [{ "key": "orbit.dev/vm-runner", "operator": "Equal", "value": "true", "effect": "NoSchedule" }],
       "kvmResourceName": "devices.kubevirt.io/kvm", "kvmGid": 105
     } },
     "capacity": { "compute": { "kvmSlots": 30 } }
   }
   ```

   `kvmGid` is the group of the node's `/dev/kvm` (`stat -c %g /dev/kvm`), and `kvmSlots` is `VM_RUNNER_KVM_SLOTS`.
   Every runner is still runc. Move [one](#4-move-one-runner-to-the-vm-shape-and-back) and look at it before any other.

   **A profile that fails validation stops every runner, runc ones too.** The apiserver then starts without a managed
   environment and logs `managed runners are enabled but unavailable: <problem>` once per problem, for example
   `capacity.storage.usable less capacity.storage.headroom is below one data volume …`,
   `capacity.compute.memory is below one runner Pod's memory request`, or
   `capacity.compute.kvmSlots is required when runner.vm is enabled`. Its admission webhook answers 503 from then on, and
   with `failurePolicy: Fail` the API server refuses **every** Pod create in `$MANAGED_RUNNER_NAMESPACE`. After each
   restart, look before anything else:

   ```bash
   docker logs orbit-apiserver 2>&1 | grep 'enabled but unavailable'        # nothing; or the apiserver's own log
   $K -n "$MANAGED_RUNNER_NAMESPACE" get events --field-selector reason=FailedCreate | grep -i webhook   # nothing new
   ```

   An owner's status says `MANAGED_RUNNER_UNAVAILABLE` meanwhile. Fix the named value, or put the previous profile back,
   and restart again.

### 2. Upgrade

**The VM image** (launcher, guest root, Cloud Hypervisor, passt, kernel). The pin goes first, because it also pulls:

```bash
# 1. VM_IMAGE=<new digest> in $C, then:
./render.sh "$C" image-pin.yaml | $K apply -f -
$K -n orbit-blk-system rollout status daemonset/orbit-vm-image-pin --timeout=15m
# 2. runner.vm.image=<new digest> in the profile, then restart the apiserver.
```

A runner takes the new image when it next starts. Between the two steps nothing holds the old image, so do them together.
To go back, do the same with the old digest.

**The plugin.** Replacing its Pod stops no storage daemon, as those are the node's units. While it is replaced, runners
that start or stop on that node wait and are retried by the kubelet.

A new plugin can come with changed manifests beside its DaemonSet: a Role in `rbac.yaml`, the record's fields in
`admission-policy.yaml`. Apply the whole render from the same commit, as [step 1.5](#1-install) does, so none is left
behind. Look at what changes first:

```bash
# BLK_CSI_IMAGE=<new digest> in $C, then:
git diff <old commit> -- .                     # which manifests changed besides daemonset.yaml
./render.sh "$C" | $K diff -f -
./render.sh "$C" | $K apply --dry-run=server -f -
./render.sh "$C" | $K apply -f -
$K -n orbit-blk-system rollout status daemonset/orbit-blk-csi
$K -n orbit-blk-system logs daemonset/orbit-blk-csi -c plugin --tail=50
```

The render puts `admission-policy.yaml` before the DaemonSet. If the record's fields changed (`src/blk-csi/record.go`),
that order matters: while the two disagree every write is refused and no VM runner starts. Then run
[step 1.6](#1-install)'s checks again: a Role the upgrade added shows there (since `e1d1170572`, the manager's
`list events` in the runner namespace).

**The Ceph client.** Change the version in `node-setup.sh`, `node/ceph-client.conf` and the `Dockerfile` together, run
`test/test-manifests.py`, then `node-setup.sh install` and `check` on the node. A running daemon keeps the library it
loaded until its runner next starts.

**The node's packages or kernel** (`apt upgrade`, a reboot): put its VM runners to sleep first, and `$K cordon "$NODE"`.
Afterwards run `node/node-setup.sh check "$C"`, then `$K uncordon "$NODE"`. A changed `qemu-storage-daemon` also reaches a
runner only at its next start.

### 3. Take a new guest kernel

The guest kernel is Orbit's to patch: no Debian update reaches it.

1. Build and prove it by [Taking a new 6.12.y kernel](../vm-image/README.md#taking-a-new-612y-kernel): new pins, the
   re-resolved config, all five tests.

   ```bash
   ../vm-image/kernel/build-kernel.sh --resolve /mnt/tmp/orbit-vm-image/kernel
   ../vm-image/rootfs/build-rootfs.sh
   ../vm-image/image/build-vm-image.sh
   ```

2. Publish the image with the owner's OK and roll it out as [an upgrade of the VM image](#2-upgrade).
3. A runner that sleeps gets the kernel when it wakes. One that never sleeps keeps the old one, so list what still runs:

   ```bash
   $K -n "$MANAGED_RUNNER_NAMESPACE" get pods -o json | jq -r --arg new "$VM_IMAGE" \
     '.items[] | . as $p | .spec.containers[] | select(.name == "vmm" and .image != $new) | $p.metadata.name + " " + .image'
   ```

   For a fix that cannot wait, restart those: their owners press Update Now, or
   `$K -n "$MANAGED_RUNNER_NAMESPACE" delete pod mr-<runner uuid>`, which gives the guest its normal stop (up to 240 s,
   running turns are interrupted) and the manager starts the next generation.

### 4. Move one runner to the VM shape and back

An administrator's own sign-in is needed: the route refuses personal access tokens. `$TOKEN` is that sign-in's bearer
token. The runner must be ready or asleep.

```bash
curl -fsS -X PUT "$ORBIT/api/admin/users/<user id>/cloud-runner-vm-shape" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -d '{"enabled": true}'     # {"vmShape":true}
```

**A new account whose first start is a VM start.** An account gets a runc runner at its first sign-in, and that one can
only be switched once it is ready. To start it as a VM from the first, give it its runner before it signs in:

1. Create the account as an administrator (Admin → Users, or `POST /api/admin/users`). That makes no runner.
2. Send the call above for it, with `{"enabled": true}`, before its first sign-in. An account without a runner gets one
   now, made VM-shaped, and the manager starts it at once on the VM node. The answer is `{"vmShape":true}`, and the
   Activity row `managed_runner.vm_shape` has `before: null`.
3. Then the owner signs in, and finds the runner there.

It needs room as any start does: with no KVM slot or memory free, the runner waits for capacity as a VM. An account the
eligibility rule refuses is answered `403`, and a disabled one too. If the owner signed in first after all, the call
switches the runc runner like any other, and is refused with `409` until that runner is ready.

- A `409` names its reason: VM runners are off in the profile, the runner is starting or stopping, or there is no room
  (memory or a KVM slot).
- An asleep runner changes at its next wake. A running one is recreated once its sessions are done, never in the middle of
  one.
- The volume, the runner's identity and its files stay. The volume is not copied.

Watch it arrive:

```bash
R=<runner uuid>
$K -n "$MANAGED_RUNNER_NAMESPACE" get pod "mr-$R" -o wide          # on $NODE, containers net and vmm
$K -n "$MANAGED_RUNNER_NAMESPACE" logs "mr-$R" -c vmm --tail=50    # the guest's console
$K -n orbit-blk-system get configmaps -l "blk.orbit.dev/runner=$R"
ssh "$NODE" systemctl status "orbit-blk-$R.service" --no-pager
```

Then open a session on it, and check that the files from before are there.

**Back to runc** is the same call with `{"enabled": false}`, in the same way at the next start and on the same volume. The
runc Pod starts once the storage daemon's record says `STOPPED`. To move every runner back, send it for each; setting
`runner.vm.enabled` to `false` first would only stop new switches.

**When it does not start**, `lastError.detail` in the [operator's query](../../../docs/managed-runner-kubernetes-operations.md#find-an-accounts-runner)
ends with the launcher's reason. The common ones:

| `lastError.detail` ends with | What happened | What to do |
| --- | --- | --- |
| `volume-backend: …` | The storage daemon's socket never came | The plugin's log, then `node-setup.sh check` |
| `volume-lost: …` | The storage daemon died under the VM. Synced files are safe | `journalctl -u orbit-blk-$R.service` on the node |
| `network-lost: …` | passt died. **This always ends the generation**: a new passt cannot serve a running VM. The guest was stopped cleanly and the manager starts it again | Nothing for one. For many, `journalctl -k \| grep apparmor` and `node-setup.sh check` |
| `network-backend: …` | passt never started, most likely denied by a profile | The same |
| `guest-panic: …` | The guest's kernel panicked | Keep the message. Go back to the previous VM image if it follows an upgrade |
| `cpu-mismatch`, `memory-mismatch` | The guest saw other CPUs or memory than it was given | A wrong guest kernel: go back to the previous VM image |

A Pod that stays `Pending` has no node with the label, or no free KVM slot. One in `CreateContainerError` misses a passt
profile. One in `ContainerCreating` is pulling the image or waiting for the plugin. The plugin's answer is in `lastError`,
for the owner and in the admin view, shortened and without addresses or keys; `$K describe pod` has it in full:

| `lastError.code` | What happened | What to do |
| --- | --- | --- |
| `VOLUME_NOT_MOUNTED` | The volume does not mount yet, for the reason in `detail`. The kubelet tries again by itself | Repair what `detail` names: the monitors, the key, the plugin. The Pod then starts by itself |
| `POD_RESTARTING_VOLUME_FAILED` | The storage daemon failed to start and its record is sealed `STOPPED`. That generation can never start, so the manager deletes its Pod and starts the next one, with an attempt spent and the usual backoff | Nothing for one |
| `POD_VOLUME_FAILED` | The same, `maxAttempts` times in a row. The runner is `FAILED`, and is tried again later while work waits for it | Repair what `detail` names, then retry the runner |
| `VOLUME_NOT_MOUNTED` with `cannot read Ceph watchers` in `detail` | The daemon failed to start and Ceph could not be read to prove its stop, so the record is `NOT_STOPPED`. The plugin judges it again every 30 seconds and on each kubelet retry | Bring Ceph back. Within about 30 seconds the plugin seals the record by itself, and the manager deletes the Pod and starts the next generation. No step on the record or the Pod |
| `STARTUP_TIMEOUT` with a mount failure in `detail` | The volume still did not mount at the startup deadline, and no record was sealed. The Pod stays | Repair what `detail` names. The Pod then starts, and the runner is taken up again by itself. If the plugin seals the record instead, as after Ceph comes back, the runner's slow retries delete the Pod and start the next generation while work waits |

`generation N's record is sealed; a new generation is needed` in the Pod's events is the plugin's answer to every further
try of a sealed generation. It is not the cause: `lastError.detail` keeps the failure that came before it.

### 5. Clear a record stuck at NOT_STOPPED

The runner waits with `STORAGE_DAEMON_NOT_STOPPED` or `FENCING`, and its next generation does not start, because
something may still write to its volume. **Never edit or delete the record to get past this, and never write `STOPPED`
yourself: two writers destroy the file system.** Find what holds the volume and end that. The plugin then judges again
within about 30 seconds and finishes the record by itself.

One failed start does not by itself lead here. QSD starts without an RBD device or export, and the plugin records its
unit identity before requesting the open. If an unreachable monitor or wrong key makes QSD reject that request and QSD
then shows no `vol0` block node, stopping the unit leaves no client and no writer. The plugin seals `STOPPED` with proof
`BEFORE_RBD_OPEN`, using the unit, recorded PID, process scan and empty cgroup; the gate accepts it with no receipt, and
the manager deletes the Pod and starts the next generation by itself, after that one's own holder checks. A replaced plugin recovers the same way before the open
intent. After the intent, `rbdOpen:true` requires the usual fresh no-watcher observation (`NODE_AND_CEPH`), including
when the client nonce was never recorded. A missing unit/PID identity, an uncertain observation, a live process or a
lingering watcher stays held as below.

A failed start during a Ceph outage does not need you either. The rollback cannot read the watchers, so the record stays
`NOT_STOPPED` with `cannot read Ceph watchers` while the Pod waits. The plugin judges it again on every sweep and kubelet
retry, even though the Pod still exists. Once Ceph answers and lists no watcher, it seals `STOPPED` with
`NODE_AND_CEPH`, and the manager retires that generation and starts the next one as above.

```bash
R=<runner uuid>; G=<generation>        # both in the operator's query; detail names the holders
$K -n orbit-blk-system get configmap "blk-$R-$G" -o jsonpath='{.data.daemon\.json}' | jq '{node: .start.node, image: .start.image, daemon: .start.daemon, stop}'
$K -n orbit-blk-system logs -l app.kubernetes.io/name=orbit-blk-csi -c plugin --tail=200 | grep "$R"
```

| `stop.holders` says | Meaning | What to do |
| --- | --- | --- |
| `ceph watcher <address> …`, the address of `start.daemon.watcher` | The daemon is gone and Ceph has not dropped it yet | Wait: the plugin blocklists it, and it goes within about a minute |
| `ceph watcher <address> …`, any other address | Another client has the image open: a backup, a restore, an operator's `rbd map` | On a Ceph admin host `rbd status <pool>/<image>`. End that client where it runs, properly |
| `process … serves …` with no `pid … is alive` | Another program on the node names this image: an operator's `rbd` command, say | `ps -fp <pid>` on the node, and end it properly |
| `pid … is alive`, `unit … is active` | The daemon does not stop | On the node `systemctl status orbit-blk-$R.service` and `ps -o pid,stat,wchan -p <pid>`. The plugin has already sent SIGKILL. State `D` means it hangs in the kernel, and only a power-off ends that: see below |
| `cannot inspect …`, `cannot list …`, or an error of `rbd` or `ceph` | The plugin could not look, so it does not say | Repair that: `node-setup.sh check "$C"` on the node, the monitors, the plugin's Pod |
| `incomplete daemon identity` alone | The plugin was replaced or failed before it saved the unit invocation, PID and start time. Nothing binds a stop proof to that daemon, even if nothing runs now | Repair the plugin first, then power off: see below. If the record has `rbdOpen` and a daemon identity instead, it follows the staged proofs above and is not this case |
| No record, or `stop` stays `null` | The plugin does not run on that node, or the node is down | Bring the plugin back. If the node is down for good: see below |

**When the node cannot answer**, or a case above cannot be cleared, an operator's receipt releases the wait. It takes the
place of the record, which stays as it is:

1. Power the node off through its BMC or hypervisor, and have the power state observed independently. This ends **every** VM
   runner on it, and each needs a receipt of its own. Keep it out until its stale Pods are gone.
2. Write the receipt from [fencing-receipt.example.json](../fencing-receipt.example.json) with the method
   `NODE_POWER_OFF`. `nodeName`, `nodeUid` and `rbdImage` are the record's `start.node` and `start.image`
   ([all fields](../README.md#fencing-receipt)).

   ```bash
   $K -n "$MANAGED_RUNNER_NAMESPACE" create configmap "mr-fence-$R" --from-file=receipt.json=receipt.json
   ```

3. If the Pod object is still there, take the manager's finalizer off it, as
   [Failover](../../../docs/managed-runner-kubernetes-operations.md#failover) describes.
4. `lastError.detail` says why a receipt is not accepted, field by field. An accepted one starts the next generation.
5. Once the runner runs again, delete the receipt. The old record is of a node that no longer writes it, and no other node's
   plugin may. Only now, with a later generation recorded, is it only history, and an administrator may delete it:
   `$K -n orbit-blk-system delete configmap "blk-$R-$G"`.

`STORAGE_FENCE`, a persistent blocklist of the daemon's client instead of a power-off, is accepted only with a usable
record: its `start.daemon.watcher` address and nonce must be in `blocklistedClients`. For a missing, malformed or
identity-free record, or an uncertain open whose watcher was never recorded, only `NODE_POWER_OFF` counts. `NODE_REBOOT`
does not apply to VM storage and is always refused here: a node that only rebooted still has to be powered off and kept out.

### 6. A generation refused for another generation's credential

The runner ends in `FAILED` after its attempts, and each attempt's `lastError.detail` and launcher log say:

```
config-disk: the credential was issued for generation 8, this Pod is generation 9
```

The launcher exits 70. The Pod mounted an earlier generation's bootstrap Secret. A kubelet reads an immutable Secret once
and serves that copy for as long as any Pod on its node refers to the name, so this happened when every generation's
Secret was `mr-boot-<runner uuid>` and an old Pod lingered on the node. A VM generation's Secret is now
`mr-boot-<runner uuid>-<generation>`, and the admission guard refuses a VM Pod that names another, so it should not
appear again. If it does:

```bash
R=<runner uuid>; NS=$MANAGED_RUNNER_NAMESPACE
$K -n "$NS" get pod "mr-$R" -o jsonpath='{.metadata.annotations.orbit\.dev/generation} {.spec.volumes[?(@.name=="bootstrap")].secret.secretName}{"\n"}'
$K -n "$NS" get secrets -o custom-columns='NAME:.metadata.name,GENERATION:.metadata.annotations.orbit\.dev/generation' | grep "$R"
```

- The Pod's Secret name ends in another number than its generation, or in none: an apiserver from before this naming made
  it. Deploy the current one.
- The name and the Secret's generation are right: the kubelet serves an old copy. Restart the node's k3s agent
  (`systemctl restart k3s-agent` on the node; its containers keep running), then retry the runner. Find out why the old
  Pod did not leave: `journalctl -u k3s-agent | grep -i unpublish`.

### 7. Remove everything

Runners first, the manifests last. Taking the plugin away while a daemon runs leaves nobody to stop it.

1. Move every VM runner [back to runc](#4-move-one-runner-to-the-vm-shape-and-back). Check that none is left:

   ```sql
   select runner_id, management_state from managed_runner where vm_shape and deleted_at is null;   -- no row
   ```

   ```bash
   $K -n "$MANAGED_RUNNER_NAMESPACE" get pods -o json | jq -r '.items[] | select(any(.spec.volumes[]?; .csi.driver == "blk.orbit.dev")) | .metadata.name'      # nothing
   $K -n orbit-blk-system get configmaps -l blk.orbit.dev/runner -o json | jq -r '.items[] | select(.immutable != true) | .metadata.name'                       # nothing
   ssh "$NODE" "systemctl list-units --all --plain --no-legend 'orbit-blk-*.service'"                                                                          # nothing
   ```

   A record that is left is [stuck](#5-clear-a-record-stuck-at-not_stopped). Clear it before going on.
2. Set `runner.vm.enabled` to `false` and `capacity.compute.kvmSlots` to `0` in the profile, and restart the apiserver.
3. The manifests. This deletes the records too, which are all final by now, and the sandboxes' KVM quota:

   ```bash
   ./render.sh "$C" | $K delete -f -
   $K label node "$NODE" orbit.dev/vm-runner-
   $K taint node "$NODE" orbit.dev/vm-runner-
   ```

4. The node, as root on it. It refuses while a storage daemon is there. It deletes the Ceph key with the rest. The Debian
   packages stay, and `node-profiles.sh` takes passt's profiles off, so do not run this on a node that has Windows
   sandboxes:

   ```bash
   node/node-setup.sh remove
   ```

5. The key, on a Ceph admin host: `ceph auth rm client.orbit-blk`. The runners' NetworkPolicy stays.

## Test

```bash
docker build -f Dockerfile -t orbit-blk-csi:test ../../..
test/test-manifests.py orbit-blk-csi:test
```

It boots a throwaway Debian 13 VM with k3s and a small Ceph in memory. There it runs the server-side dry run, reads both
identities' ConfigMap verbs in every namespace, sends forged records with another node's token, runs `node-setup.sh` with
a key of the new type, and has the plugin start and stop a real storage daemon, with `NOT_STOPPED` caused by a second
client. It ends with the removal above. It boots no VM runner: that is
[vm-image/test/test-launcher.py](../vm-image/test/test-launcher.py).
