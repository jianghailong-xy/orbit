# Cloud runner microVM: the end-to-end check in a lab

The whole VM runner, run together for the first time, off production: a lab k3s with a KVM node, a lab apiserver, and
a scratch RBD namespace on the cluster's Ceph. It follows the runbook
([`deploy/managed-runner/blk-csi/README.md`](../deploy/managed-runner/blk-csi/README.md)) as written and reports where
it is wrong. Orbit task 35ISYbxp86XEGjJ43OGL3, project "Cloud runner microVMs: build the VM runner and pilot it".

Every step passed, three of them only after the defect they found was fixed and landed (see Defects). Every
result cites the Orbit background job that ran it (`bgj_…`). The lab is driven by
[`scripts/managed-runner/lab/vm-runner-lab.py`](../scripts/managed-runner/lab/vm-runner-lab.py): `nodes`, `install`,
`server`, `walk <step>`, `remove` and `check`.

## The lab

| Part | What it was |
| --- | --- |
| Host | One machine with KVM, which also runs production: nothing of the lab ran in the host's own k3s, and the cluster's Ceph was touched only inside the scratch namespace. |
| k3s | Two QEMU/KVM guests on a private link (10.77.9.0/24): `orbit-vmlab-k3s` (k3s server, the runc and Ceph-CSI node) and `orbit-vmlab-vm` (k3s agent with nested KVM, labelled and tainted `orbit.dev/vm-runner`). k3s v1.37.2. |
| Ceph | The cluster's pool `kubernetes`, RADOS namespace `orbit-vm-lab`, two keys limited to it (`client.orbit-vm-lab-csi`, `client.orbit-vm-lab-blk`, caps `profile rbd pool=kubernetes namespace=orbit-vm-lab`). Approved by the owner. librbd 20.2.5. |
| Server | The apiserver built from this branch, PostgreSQL 16, NATS and the link gateway, on the host's loopback and the lab link; a fake model that runs the commands it is sent. |
| Images | `orbit-blk-csi` from commit 7668790049 (staged daemon start), later upgraded to the defect fixes (c2ccc263f0, then e856133ba4); the VM Pod image and guest from the project's branch; Ceph-CSI v3.18.2. |

## Install, by the runbook

| Runbook step | Result | Job |
| --- | --- | --- |
| Images built and imported, Ceph-CSI scratch claim | pass | bgj_33ecf465a91b, bgj_47cfc17258bb, bgj_317c7f439d9f, bgj_a355eb1e17da, bgj_2eb9a96120cd, bgj_ebcbcc95d852, bgj_91d5fb1cf540 |
| 1.2 config, 1.3 node setup (install and check) | pass | bgj_b75712d6968d |
| 1.4 label and taint the node | pass | bgj_5ba8eb59e614 |
| 1.5 manifests (dry run, then applied, KVM count 3) | pass on the second run, see findings 1 and 3 | bgj_5ba8eb59e614, bgj_499863ddaac6 |
| 1.6 plugin and manager checks | pass on the second run, see finding 4 | bgj_5ba8eb59e614, bgj_499863ddaac6 |
| 1.7 `verify.sh` | pass | bgj_499863ddaac6, bgj_5c8db2530026 |
| Server with the VM profile, admission webhook refuses a wrong Pod | pass | bgj_91127c7c3679, bgj_5c8db2530026 |
| 2 upgrade the plugin and the apiserver, to the fixes of defects 1 and 2, then of defect 3 | pass: the DaemonSet rolls out on the new digest each time, and the Pod the old plugin could not take down leaves the node at once; the second time `rbac.yaml` too (runbook finding 9) | bgj_2c28dd1f5663, bgj_0c8b6382b553, bgj_d888c6b50ad1 |

## The walk

| # | Step | Result | Job |
| --- | --- | --- | --- |
| 1 | First wake on an empty volume | pass: READY as a VM in 40 s, the guest formatted the empty volume (`ORBIT_FORMAT=1`), the record and its one Ceph watcher are right, and neither the host nor the node maps the volume | bgj_26356bf1e36b, record re-check bgj_a5d04ccd6e0d |
| 2 | A session | pass: a commit made in a session's worktree on `/dev/vda` (XFS), guest kernel 6.12, uid 10001 | bgj_102ca04ef758 |
| 3 | A Drive read and write | pass: a file uploaded through the API is read in the guest, one written in the guest is listed by the API, on the `fuse.orbit-drive` mount | bgj_67bdf8748479 |
| 4 | Sleep | pass: SLEEPING, the Pod gone, the record STOPPED and immutable, no daemon, no watcher, the KVM slot released | bgj_98fdde634d41, bgj_816a67e278c1, bgj_bdccc11743d5 |
| 5 | Wake | pass: READY in 6 s, `ORBIT_FORMAT=0`, the same claim, the commit, the file and the Drive file all there | bgj_bdccc11743d5 |
| 6 | A stop during writes | pass: the Pod deleted while the guest wrote and fsynced; the record STOPPED (NODE_AND_CEPH) 106 s later, the next generation READY 15 s after that, the interrupted call recorded, 324 lines read back with no torn line and every fsynced line present | bgj_51295cb2f8d8 |
| 7 | A daemon kill | pass: after `SIGKILL`, the record reads NOT_STOPPED while Ceph still lists the dead watch, then STOPPED (NODE_AND_CEPH) 2 s later; the next daemon starts 16 s after that verdict, never beside it, and the data is intact | bgj_357a1fd3155d |
| 8 | A volume that grew | pass: a resize to 4 cores grew the claim, the PV and the RBD image from 4 to 8 GiB; the guest's XFS is 8.5 GB with 4 CPUs and the data intact | bgj_ad45c2dcac7f |
| 9 | A wake while the old daemon still runs | pass after defects 1 and 2 landed: for 90 s the runner stays DRAINING with the old daemon active and its one watcher, and no new Pod runs; with the plugin back the record seals STOPPED (NODE_AND_CEPH), the next daemon starts 1.7 s after that verdict, the runner is READY 12 s later and the waiting message is answered. The first run found defects 1 and 2 | bgj_0c8b6382b553 (first run bgj_7103e490fda5, diagnosis bgj_67d467ac4e29) |
| 10 | A move to runc | pass: READY as runc on the k3s node in 46 s, the same claim (`/dev/nbd0`, XFS), the data intact, no daemon record | bgj_1e45e95597cf |
| 11 | And back to the VM | pass: READY as a VM in 37 s, the same claim, the data intact, and the file the runc runner wrote is there | bgj_1e45e95597cf |
| 12 | A failed daemon start with a wrong key | pass after defect 3 landed: the plugin's own Ceph check refuses the start before any record or daemon; the runner waits with `VOLUME_NOT_MOUNTED: cannot read Ceph watchers: rbd: exit status 13` as its last error; no receipt, no power-off; once the key is back the same generation starts in 13 s and answers. The first runs found that no reason was shown | bgj_57d38ebff8c9 (earlier bgj_8fc70c081cca, bgj_58ae1da2bcda) |
| 13 | A failed daemon start with the monitors out of reach | pass after defect 3 landed: the record seals STOPPED (NODE_AND_CEPH) with no receipt and no power-off; with the monitors still out of reach the manager retires that generation by itself (`POD_RESTARTING_VOLUME_FAILED`) and starts the next; once mended it is READY and answers. The first run found defect 3 | bgj_d888c6b50ad1 (first run bgj_0d6e0c7b4b34, way out bgj_e93a61cc5a45) |

Several steps were run more than once while the lab script was made to check them right; the jobs above are the
runs the results come from, and the earlier ones are named in their rows where they add something.

### Step 9: what the first run found

The plugin DaemonSet was moved off the VM node, then the runner was put to sleep, so nothing stopped generation 8's
daemon. A message then asked for a wake. For 90 s the runner stayed DRAINING with `STORAGE_DAEMON_NOT_STOPPED`, the
daemon active with its one watcher, and no new Pod running. With the plugin back, its sweep retired generation 8 and
sealed the record STOPPED (NODE_AND_CEPH), and generation 9's daemon started after that verdict.

Then generations 9 to 15 each stopped in STARTING with exit code 70:
`config-disk: the credential was issued for generation 8, this Pod is generation N`, and the runner went FAILED. The
Secret `mr-boot-<runner>` held the right generation each time. Two defects meet here:

1. Generation 8's Pod never left the node: once generation 9's publish had pruned generation 8's record, every
   `NodeUnpublishVolume` for its target answers `no daemon record for the target`, every two minutes, for good.
2. The bootstrap Secret is immutable under a fixed name. The kubelet stops watching an immutable object once read and
   kept serving generation 8's copy to every later Pod. Restarting the VM node's k3s agent, with nothing else changed,
   brought generation 16 up READY in 9 s (bgj_67d467ac4e29). That is the lab's way out, not a fix.

Both landed on the project's line (3cd1715015 and 566ce77b83, 7c1d328e36 and c2ccc263f0). With them the step passes,
and each generation's bootstrap Secret is named `mr-boot-<runner>-<generation>`.

### Steps 12 and 13: what the first runs found

The coordinator asked for both on the real cluster (comment on task 35ISYbxp86XEGjJ43OGL3): a failed daemon start, a
record sealed with no receipt and no power-off, and a new generation on the next wake.

- **Wrong key.** A key of the right form that Ceph does not know was put in `/etc/orbit-blk/ceph-key`. The plugin runs
  `rbd status` with that key before it writes a record, and it fails (`cannot read Ceph watchers: rbd: exit status 13`),
  so no record and no daemon are made. That is the safe outcome, and there is nothing to seal. The Pod waits in
  ContainerCreating and the runner stays STARTING with no error shown (`last_error` null), the manager moving its
  startup deadline on. Once the key was restored the kubelet's next retry started the same generation, which answered
  the waiting message.
- **Monitors out of reach.** On the VM node, an iptables chain dropped the node's own traffic to the monitors (ports
  3300 and 6789). That catches the storage daemon, a host process, but not the plugin's Ceph CLI, which runs in its
  Pod's network. The plugin wrote the record, started the daemon, recorded the open intent, and `blockdev-add` timed
  out. Its rollback stopped the daemon and the record sealed STOPPED with the node-and-Ceph proof, as the open had been
  attempted; no receipt was written and the node was not powered off. But the kubelet kept retrying the publish for
  the same Pod, every retry failing with `HTTP 409` on the record's create, and the manager kept the runner STARTING on
  that Pod with no error shown. It never retired the sealed generation, so no new generation started, also after the
  monitors were reachable again. Deleting the Pod by hand brought generation 23 up READY in 31 s and
  answered the message that had waited (bgj_e93a61cc5a45).

The fix landed on the project's line (c4b883052e, 4e50f92445, 9a40e90104, e1d1170572, e856133ba4). The manager now
retires a sealed generation by itself, the plugin answers a further try of it with
`generation N's record is sealed; a new generation is needed`, and the runner's last error carries the kubelet's mount
failure, which the manager reads from the runner namespace's events.

## Removal

| Step | Result | Job |
| --- | --- | --- |
| 6.1 every VM runner back to runc | pass: the pilot back to runc on the same claim with its data, no VM runner left. The runbook's listing of VM Pods, open records and storage units printed none of them, but the command exited -9 and the kernel logged no kill, so its exit code proves nothing; the VM node was removed whole afterwards | bgj_bf0877f75c6e |
| 6.2 VM runners off in the profile | pass: a switch to the VM shape is refused with 409 | bgj_bf0877f75c6e |
| 6.3 the manifests, the label and the taint | pass | bgj_bf0877f75c6e |
| 6.4 `node-setup.sh remove` | pass: none of its files left, the key included | bgj_bf0877f75c6e |
| 6.5 the storage daemon's key | pass: `client.orbit-vm-lab-blk` removed | bgj_bf0877f75c6e |
| The lab's own: its claims and RBD images, Ceph-CSI's objects and key, the namespace, the nodes, the server, its images, its directory | pass on the second run. The first stopped at `rbd rm` on an image that still had a watcher, a client on the lab's runc node; the second, with the nodes stopped, waited until Ceph dropped that watch | bgj_bf0877f75c6e, bgj_cdb9068dfc0d |
| The removal check | pass: no unit, process, port, container, image or directory of the lab on the host; no RBD namespace `orbit-vm-lab`, no RADOS object in it and no Ceph client of the lab | bgj_cdb9068dfc0d |

Left on purpose: the public base images the lab ran (`postgres:16-alpine`, `nats:2.15-alpine`, the Ceph CLI image):
they are public, and other work on the host may use them. The cluster's OSD blocklist lists four entries of
192.168.1.11 that do not expire; the lab's clients were seen as 192.168.1.12, and the plugin's own entries expire after
60 s, so those are not the lab's.

## Defects

| # | Defect | Task |
| --- | --- | --- |
| 1 | `NodeUnpublishVolume` never succeeds for a target whose record was pruned, so the old Pod stays on the node for good | [35IfbtCSmI8DLcYEGhfAR](orbit-task:35IfbtCSmI8DLcYEGhfAR), landed; step 9 run again |
| 2 | A new generation reads the previous generation's bootstrap credential from the kubelet's cache of the immutable, fixed-name Secret | [35IfbtFC1HZySaw16RxZt](orbit-task:35IfbtFC1HZySaw16RxZt), landed; step 9 run again |
| 3 | After a failed daemon start the manager waits on the same Pod forever, the plugin answers its retries with HTTP 409, and a mount failure's reason is never shown | [35IhVpJCUswbMbjxBIrc1](orbit-task:35IhVpJCUswbMbjxBIrc1), landed; steps 12 and 13 run again |

## Where the runbook is wrong

Filed together as [35IjCK2hlr77Xs8KOHTDU](orbit-task:35IjCK2hlr77Xs8KOHTDU).

1. **Step 1.2, the keys.** The caps are written for a whole pool (`namespace=""` is hardcoded). A deployment in a RADOS
   namespace needs `profile rbd pool=<pool> namespace=<namespace>` and the namespace in the plugin's config; the
   runbook does not say so.
2. **Step 1.4 is not idempotent.** Running it again fails on the taint that is already there.
3. **Step 1.5 does not wait for the KVM device plugin.** The KVM count read right after the apply is empty; it is 3 a
   little later. It also reads the deprecated Endpoints API, which prints a warning.
4. **Step 1.6, the manager's check.** Its read of its own namespace needs the manager's Role, which the runbook makes
   only in the runc setup it assumes.
5. **Step 1.7.** `verify.sh` needs the sandbox base image on the node; the runbook does not list it.
6. **The runbook assumes the runc setup exists** (the runner namespaces, the manager's service account, Role and
   kubeconfig). On a cluster without it, step 1.5 fails on a missing namespace.
7. **Step 4, a new account's first start as a VM.** The shape switch is allowed only for a runner that is READY or
   SLEEPING, or waiting for capacity with nothing held. An account that signs in is provisioned at once as runc, so
   there is no documented way to make its first start a VM start. The lab held the first start by filling the pool
   with another runner.
8. **An invalid managed profile.** A server whose profile fails validation (storage below one volume, compute below one
   Pod) logs "managed runners are enabled but unavailable", and its admission webhook then refuses every Pod in the
   runner namespace with 503. The runbook should say so where it sets the profile.
9. **Section 2's plugin upgrade applies `daemonset.yaml` alone.** The fix of defect 3 added a Role to `rbac.yaml` (the
   manager lists events in the runner namespace), and step 1.6 now checks it. Upgrading to that commit by section 2
   leaves the Role out: runners still start and recover, but their last error does not say why a volume does not
   mount. Section 2 should apply every manifest that changed, or the whole render, as step 1.5 does. The lab applied
   `rbac.yaml` beside the DaemonSet.

## Other things seen

- While a publish holds a volume's lock, the plugin's sweep logs `reconciling blk-<runner>-<generation>: ... volume busy`
  every 30 s for that runner's other records. It is harmless, but reads like a fault in the plugin's log.
- The runner link (NATS and the link gateway) is required for a managed runner to start; a server without it answers
  `MANAGED_RUNNER_UNAVAILABLE`.
- Deleting a managed runner is not supported yet (`POST /managed-runner/delete` answers 409).
- After a grow, the claim's status stays at the old size with `FileSystemResizePending` while the runner is a VM: the
  VM Pod never mounts the claim. It is cosmetic; the manager reads the PV, which grew, and the first runc Pod to mount
  the claim finishes the resize.
- The runner's egress policy needs a hole for the server's internal route in a lab whose server is on the host.
- runc runners have no Drive in this profile (`profile.files` is unset).
- The fake model re-runs a command after a runner restart although the resume message asks it not to, and a message
  sent mid-turn is folded into the running turn. Both are the fake model's doing; the steps were written so that
  neither changes a result.

## What this does not show

- The model was a fake that runs what it is sent, not a real model.
- The VM node is a nested-KVM guest on one host, not the dedicated node; timings are the lab's.
- The first wake needed the capacity-wait way in (runbook finding 7).
