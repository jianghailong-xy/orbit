# Managed runners on `.3`: k3s, Ceph RBD and XFS reflink

Status: deployed 2026-11-16. This is the deployment record for the production managed-runner environment on
10.66.0.3 (`workstation`). Since 2026-12-21 the cluster has a second node, `hpc`, which has been its k3s server since
2026-12-23 ([Cluster topology](#cluster-topology-since-2026-12-23)). The design contract is [managed-runner-design.md](managed-runner-design.md); the
Kubernetes runbook is [managed-runner-kubernetes-operations.md](managed-runner-kubernetes-operations.md). Where this
record differs from that runbook's test-environment baseline, this record is what the deployment actually runs.

## Who gets one

Managed runners are **open to every enabled account**, including accounts created by open sign-up. The eligibility
rule is `EVERY_ACCOUNT` wrapped in `enabledAccountsOnly` (`src/apiserver/src/managed-runners/managed-runner-eligibility.ts`):
an account an administrator disabled is refused; every other account is eligible. A mapping is created at the account's
next sign-in or explicit `POST /api/managed-runner/ensure`, not before.

At the switch (2026-11-16) production had twelve enabled accounts and **one mapping** — the account that signed in
first after the profile switch. Every other enabled account gets a mapping on its next sign-in/ensure; test accounts are
not excluded by the rule.

What that gives each account, and what the environment admits together:

| | Per runner | Environment budget |
| --- | --- | --- |
| Data volume | 128 GiB per core of its size, at least 100 GiB (256 GiB at the default 2 CPU); thin XFS PVC; 100 GiB until 2026-12-18 ([below](#cloud-runner-volumes-follow-cpu-2026-12-18)) | 9 TiB usable, 1 TiB headroom |
| Waking compute | requests 250m CPU / 1 GiB, limits 2 CPU / 4 GiB; 1 GiB `/tmp` | 4 CPU / 16 GiB / 24 GiB ephemeral, 24 Pods, 24 attachments |
| Users awake at once | 1 | `maxActiveUsers` 32 |

The environment budget was 10 TiB, 8 CPU / 32 GiB / 32 GiB ephemeral, 32 Pods and 32 attachments until 2026-12-02,
when sandboxes took their share of it ([Sandboxes](#sandboxes), Q8).

Raised on 2026-11-16 by the owner from 3 awake runners (2 CPU / 4 GiB requests = limits) to 32, by overcommitting:
each runner reserves 250m CPU / 1 GiB and may burst to its 2 CPU / 4 GiB limits. The node has 8 CPU / 62 GiB and
also runs Ceph and other services, so many busy runners at once contend for CPU and can be OOM-killed; the previous
profile is `profile.json.bak-20261116T031245Z-max3` beside the live one. A 33rd wake waits for capacity. Storage
is reserved for the life of the volume, not only while the runner is awake.

## Cluster topology (since 2026-12-23)

Two nodes, k3s v1.37.2+k3s1, one server. The server moved from `.3` to `hpc` on 2026-12-23; records below from before
that day describe `.3` as the only node and as the server.

| Node | Host | Role | Unit |
| --- | --- | --- | --- |
| `hpc` | HPC: `192.168.1.12`, WireGuard `10.66.0.2`. Its host name is also `workstation`, so `node-name: hpc` is pinned in `/etc/rancher/k3s/config.yaml` and must stay | **server** (API, SQLite datastore) and worker | `k3s.service`; `k3s-agent.service` is disabled |
| `workstation` | `.3`: `192.168.1.11`, WireGuard `10.66.0.3`, host name `gateway` | **agent**, server `https://192.168.1.12:6443` | `k3s-agent.service`; **`k3s.service` is masked on purpose** |

- **API address for clients: `https://10.66.0.2:6443`** (WireGuard). Production's managers and the admin kubeconfig on
  `.3` use it. In the cluster, `10.43.0.1:443` leads to `192.168.1.12:6443`. Nothing answers at the old addresses,
  `10.66.0.3:6443` and `192.168.1.11:6443`: the temporary forward there was removed on 2026-12-26
  ([below](#the-forward-on-3-removed-2026-12-26)).
- **`kubectl`.** On HPC, `k3s kubectl` works as root. On `.3`, plain `kubectl` as root does too: its
  `/etc/rancher/k3s/k3s.yaml` names `https://10.66.0.2:6443`. No `--server` is needed on either.
- **Never unmask or start `k3s.service` on `.3`.** It would start a second server for the same cluster, from the
  datastore as it was before the move.
- **Maintenance on HPC is now an API outage.** While `k3s.service` on `hpc` restarts, or the host is down, nothing can
  be scheduled, woken or created, and production's managers cannot reach the cluster. Pods already running keep running
  through a restart of k3s (`KillMode=process`). A reboot of HPC also stops the Pods on `hpc` and the Ceph OSDs, which
  hold every volume of both nodes. Agree on a window first. Restarting `k3s-agent` on `.3` takes only that node's
  kubelet away, not the API.
- **HPC's datastore** is on `/mnt/develop` (`/dev/sdb`), bind-mounted at `/var/lib/rancher/k3s/server/db`;
  `k3s.service` refuses to start without that mount (`k3s.service.d/10-orbit-datastore.conf`).
- **Its backup** goes to Ceph: [K3s backup and restore](k3s-backup-restore.md).
- **The API server's admission configuration** is on `hpc`: `/etc/rancher/k3s/config.yaml.d/90-orbit-admission.yaml`
  and `/etc/rancher/k3s/orbit-cloud/`.

**Host firewall.** Each host has its own `/usr/local/sbin/k3s-host-firewall.sh`, run at boot by
`k3s-host-firewall.service`. Both fill the iptables chain `K3S-HOST-INPUT`, accept loopback and established connections,
drop the listed ports for every other source and leave all other ports alone:

| Port | On `hpc`, accepted from | On `.3`, accepted from |
| --- | --- | --- |
| TCP 6443, API | `.3` (LAN; WireGuard on `wg1`), production `10.66.0.4` (on `wg1` only), itself, Pods and Services | no rule since 2026-12-26: nothing listens |
| TCP 10250, kubelet | `.3`, itself, Pods and Services | `hpc`, WireGuard `10.66.0.0/24`, itself, Pods and Services |
| UDP 8472, flannel | `.3`, itself | `hpc`, itself |
| TCP and UDP 30000–32767, NodePorts (registry `30500`) | not filtered; kube-proxy serves them on `10.66.0.2` only | WireGuard, itself, Pods and Services |
| TCP 8080, Ceph-CSI metrics | not filtered | WireGuard, itself, Pods and Services |
| TCP 8081, qBittorrent WebUI | not filtered | the LAN |

A new API client therefore needs a rule on `hpc`, not on `.3`.

## Stack

| Piece | Actual |
| --- | --- |
| Node | `workstation` (10.66.0.3), Debian 12, kernel 6.1.0-52, k3s **v1.37.2+k3s1**; a k3s agent since 2026-12-23, the only node until 2026-12-21 ([Cluster topology](#cluster-topology-since-2026-12-23)) |
| Kubelet | `singleProcessOOMKill: true` since 2026-11-22: out of memory kills one process, not the whole container (below) |
| Ceph | Tentacle **20.2.5**, one mon + one mgr, **two HDD OSDs on the same host**; pool `kubernetes`, **size 2 / min_size 1**; 27 TiB avail, 13 TiB `MAX AVAIL` |
| CSI | Ceph-CSI **v3.18.2** (Helm chart 3.18.2, release revision 5), image `quay.io/cephcsi/cephcsi:xfs-reflink-v3.18.2` — a local build of the [XFS reflink patch](../deploy/managed-runner/csi-xfs-reflink/README.md); nodeplugin and provisioner containers both use it; `pullPolicy: IfNotPresent`, Helm value `nodeplugin.plugin.image.tag=xfs-reflink-v3.18.2` |
| Mounter | **`rbd-nbd`**, not kernel RBD: the 6.1 kernel cannot map this Ceph release's default `aes256k` CephX keys. qBittorrent's volumes on the same node already use `rbd-nbd` |
| StorageClass | `runner-data-xfs`: `fstype: xfs`, `mounter: rbd-nbd`, `reflink: enabled`, `mountOptions: ["noatime","discard"]`, `reclaimPolicy: Retain`, `allowVolumeExpansion: false`, `volumeBindingMode: Immediate`, no `mkfsOptions` |
| Manager | namespace `orbit-cloud` since 2026-11-22, when the runners moved there from `orbit-managed`, which they used from 2026-11-16 ([the move](managed-runner-kubernetes-operations.md#move-the-runners-to-another-namespace)); `orbit-managed` still exists, empty; ServiceAccount `orbit-mr-manager`; JSON kubeconfig on the apiserver host at `data/managed-runners/kubeconfig-orbit-ws03.json` (`/var/lib/orbit-cloud-runners/kubeconfig-orbit-ws03.json` in the container), context `orbit-ws03-manager`, server `https://10.66.0.2:6443` (`https://10.66.0.3:6443` until 2026-12-26) |
| Admission | `ValidatingWebhookConfiguration` `orbit-cloud-runner-pods` for namespace `orbit-cloud` (and the earlier `orbit-managed-runner-pods`, which still guards `orbit-managed`), `failurePolicy: Fail`, URL `https://orbitd.io/api/managed-runner/admission`, no `caBundle` (public certificate); the k3s API server, on `hpc` since 2026-12-23, reads an admission configuration from `/etc/rancher/k3s/config.yaml.d/90-orbit-admission.yaml` and presents the webhook token from `/etc/rancher/k3s/orbit-cloud/webhook-kubeconfig.json` |
| Runner image | Since 2026-11-16, `docker.io/library/orbit-cloud-runner@sha256:48eb6d0ec62f905a4af96c4857c0d39f14bf6d5416a197b68a5c97f76f245e14`, built from `main` at `dcb75cb6e6a07bcdde0249437d58dcf2e8599c5b`; before it `sha256:3b069dbf77e1d696b98bb3ec54165c4ac974d4b908cb8985c814a8e9758c2b0d`, built from `orbit/runner-3-k3s-fastpath` at `0c03c6a590cf718ad2e531fae801ea343fdb3465` (release `0.1.261-beta.9` plus the index fast path), and `sha256:1460cd2f…6533`, both kept in containerd for rollback. Later images come from the registry with each release ("From the registry, with each release", below) |
| Profile | `data/managed-runners/profile.json` on the apiserver host (`/var/lib/orbit-cloud-runners/profile.json` in the container), mode 0600 |

## Why XFS, why this CSI patch

Every session checkout is cloned from the workspace checkout with `FICLONE`, so the volume must have reflink. The
measurements on the real Orbit repository in this environment:

- 23,515 cloned files, 890 MiB apparent, **+21.5 MB** of `statfs` usage per checkout on XFS;
- 32 checkouts: about 0.7 GB of growth, 3m44s total, the first cold checkout 2m14s and the warm ones 2–8 s each once
  the index fast path was in the image.

Ceph-CSI v3.18.2 hard-codes `-m reflink=0` after the StorageClass `mkfsOptions` (upstream issue #1256), so a stock
Ceph-CSI cannot produce a reflink XFS volume. The local patch adds an opt-in StorageClass parameter:

| `parameters.reflink` | `mkfs.xfs` |
| --- | --- |
| empty / `disabled` | `-m reflink=0` (upstream behavior) |
| `enabled` | `-m reflink=1` |
| `auto` | leaves the mkfs default |

`runner-data-xfs` sets `reflink: enabled`. `mkfsOptions` must not also set `reflink=`. The build, apply and verify
steps are in [deploy/managed-runner/csi-xfs-reflink](../deploy/managed-runner/csi-xfs-reflink/README.md). The patch is
local: re-apply it on every Ceph-CSI upgrade, or drop it when upstream supports the parameter. The image is kept locally
in containerd; it is not in a registry, so a node rebuild or an image GC would need the image re-imported.

btrfs was not used. The Ceph-CSI nodeplugin image has no `mkfs.btrfs`, Ceph-CSI does not support btrfs, and pre-formatting
volumes out of band would need static PVs or a format hook; see the session storage design.

## Runner image and the checkout index fast path

The runner image includes the checkout index fast path (`70feaa7c56`): after the `FICLONE`s, the runner writes the
cloned entries' stat data into the checkout's index, so `git update-index --refresh` hashes only the entries it cannot
prove and `git reset --hard` keeps the clones. Without it, a 23,515-file sparse checkout on this HDD-backed Ceph volume
had not finished the rehash after 300 s.

The image is imported into the k3s `k8s.io` containerd namespace **and given a digest alias**:

```sh
docker save orbit-cloud-runner:fastpath-0c03c6a5 | k3s ctr -n k8s.io images import -
k3s ctr images tag --local --skip-reference-check \
  docker.io/library/orbit-cloud-runner:fastpath-0c03c6a5 \
  'docker.io/library/orbit-cloud-runner@sha256:3b069dbf…2b0d'
```

Without the `@sha256` alias, the kubelet treats the digest reference as absent, tries Docker Hub and ends in
`ImagePullBackOff`. The profile image must be the digest, and the runner's `ORBIT_NO_SELFUPDATE` is set, so a new
image meant: build, import and alias it, update the profile, restart the apiserver, and recreate the Pod (a routine
delete is enough; the manager records the stop and starts the next generation). The image of 2026-11-16, built from
`main` at `dcb75cb6e`, went in that way: `docker.io/library/orbit-cloud-runner@sha256:48eb6d0e…5e14`, with its
archive at `/root/orbit-cloud-runner-main-dcb75cb6e.tar.gz` on the node.

### From the registry, with each release

From then on the image comes with the release tag (docs/release-process.md, "Orbit Cloud runner image"). When /release
creates a tag, the build host builds `10.66.0.3:30500/orbit-cloud-runner:<version>` from the tag's commit and pushes it
(`deploy/two-stage/publish-managed-runner.sh`); its runner reports that version. A two-stage deploy builds no runner
image: it takes the one of the newest release tag at or behind the commit it deploys, and stops before changing anything
when that image is not in the registry. The deploy on `10.66.0.4` sets the profile's `runner.image` to it by digest,
`runner.imageRevision` to the tag's commit (40 hex) and `runner.imageVersion` to the release version (what the runner
reports, and what lets the status offer Update Now), keeps the
profile it replaces beside it, and replaces the apiserver, which reads the profile as it starts. The apiserver's manager
then moves each runner whose Pod runs another image onto it once that runner is idle: the drain a sleep takes, then a
wake at once, as the next generation on the same PVC (`rollPreviousImage`). Nothing in flight is cut short; a busy runner
moves when it is next idle. No Pod is deleted by hand, and nothing is imported on the node. The deploy pulls the image
onto the node before it writes the profile (`deploy/managed-runner/prepull-runner-image.sh`, run by
`deploy/two-stage/release.sh` on the build host, which is the node), so that the first runner to start on it does not
wait for a 1.5 GB pull: 116 s on 2026-11-25.

The node pulls that image from the WireGuard registry, which serves plain HTTP. k3s reads its registries once, as it
starts, from `/etc/rancher/k3s/registries.yaml`:

```yaml
mirrors:
  "10.66.0.3:30500":
    endpoint:
      - "http://10.66.0.3:30500"
  # The registry's address before it moved to k3s (deploy/registry, 2026-12-03): references that still name it
  # (a hosted runners' image written into the profile before the move) are pulled from the new one.
  "10.66.0.1:5000":
    endpoint:
      - "http://10.66.0.3:30500"
```

then restart k3s on that node: `systemctl restart k3s-agent` on `.3`, `systemctl restart k3s` on `hpc`, which interrupts
the API. Without it, a runner woken on a release's image ends in `ImagePullBackOff`, and its
startup deadline fails it.

The profile values that matter (full JSON in the deployed file; the webhook hash is not reproduced here):

| Field | Value |
| --- | --- |
| `environmentId`, `clusterKey` | `orbit-ws03` |
| `kubernetes.namespace` | `orbit-cloud` (since 2026-11-22; `orbit-managed` before) |
| `kubernetes.context` / `apiServer` | `orbit-ws03-manager` / `https://10.66.0.2:6443` (since 2026-12-26, [below](#production-uses-hpcs-address-2026-12-26); `https://10.66.0.3:6443` before) |
| `storage.className` / `capacity` | `runner-data-xfs` / `100Gi` |
| `runner.serverUrl` / `maxConcurrent` / `tmpSizeLimit` | `https://orbitd.io` / 2 / `1Gi` |
| `runner.resources.runner` | requests 250m CPU, 1 GiB; limits 2 CPU, 4 GiB (2026-11-16; before: requests = limits) |
| `runner.resources.init` | requests 100m / 256Mi; limits 500m / 1Gi |
| `admission.managerUsername` | `system:serviceaccount:orbit-cloud:orbit-mr-manager` (since 2026-11-22; `…:orbit-managed:…` before) |
| `capacity.compute` | 8 CPU, 32 GiB, 32 GiB ephemeral, 32 Pods, 32 attachments; `maxActiveUsers` 32 (2026-11-16) |
| `capacity.storage` | 10 Ti usable, 1 Ti headroom |
| `capacity.maxActiveUsers` | 3 |
| `lifecycle` | attempts 5, backoff 10–300 s, startup 1800 s, request 60 s, lease 60 s, poll 5 s, heartbeat 120 s, idle 86400 s, capacity retry 60 s, drain 600 s |

## Manager identity and admission guard

The ServiceAccount has only what `kubernetes-backend.ts` uses: Pods get/create/delete/patch; PVCs get/create; Secrets
get/create/delete; ConfigMaps get; PersistentVolumes get and VolumeAttachments list at cluster scope. It cannot list or
update Pods, use `pods/exec`, create ConfigMaps, read Nodes, or create Pods outside its namespace (`orbit-cloud`).

The admission guard is installed in two parts: the k3s API server's admission configuration (a drop-in and a webhook
kubeconfig whose user is named `orbitd.io`) and the `ValidatingWebhookConfiguration` above. The webhook token is on
`hpc`, in `/etc/rancher/k3s/orbit-cloud/webhook-token` (0600), and only its SHA-256 is in the profile. Changing the token
requires updating both sides; the profile hash must be the SHA-256 of the **64-character token itself**, not of the
token file with a trailing newline (that mistake produced a 401 during the first attempt). The API server was restarted
to load the admission configuration; that restart also interrupted an unrelated qBittorrent copy on the same k3s node,
so coordinate a window before repeating it.

## Cutover from the Docker backend

The previous backend was Docker on the same host (`orbit-ws03`, channel at `http://10.66.0.3:7300`). The cutover:

1. Backed up the Docker profile and the owner's one `managed_runner` row under `data/managed-runners/`, and the Docker
   data volume with tar (`owner-docker-mr-volume.tar.gz`, 429,876 bytes, sha256 `3af7439a…9541`). The volume was not
   deleted.
2. Wrote the Kubernetes profile, validated it with the apiserver's own profile parser, and recreated the apiserver.
3. Deleted the Docker mapping row (the old runner and workspace rows remain), then called `POST
   /api/managed-runner/ensure` as the owner. The manager created a 100 GiB `runner-data-xfs` PVC, a bootstrap Secret
   and a Pod; the runner reached READY.
4. Turned the old Docker channel off: Compose project `orbit-channel-host`
   (`deploy/managed-runner/remote-host/compose.yml`) `down` without `-v`, and the kit's own firewall `remove` for the
   `ORBIT-MR-*` iptables chains and the `ip rule`. Port 7300 is closed; the old Docker volume, the channel's anonymous
   volume, the tar backup, the profile/token backups and the old DB rows are retained.
5. Rolled the runner to the fast-path image by updating the profile image digest, restarting the apiserver and deleting
   the Pod; the manager started generation 2 with the new digest.

## Verified on 2026-11-16

- Pod `mr-<runner uuid>` generation 2 Running/Ready, 0 restarts; imageID `sha256:3b069dbf…2b0d`; init completed.
- Runner ONLINE, version `managed-0c03c6a590cf…`; the control plane log names the fast-path commit; `volume is
  /dev/nbd2 (xfs)`; `checkouts: cloned:`; no FENCING, admission denial or ImagePullBackOff after the digest alias.
- PVC Bound, 100 GiB, `runner-data-xfs`; PV and CSI volume handle unchanged across the generation; `stat -f` reports
  xfs; `cp --reflink=always` on a 16 MiB file returns 0 and both files report 32768 blocks.
- Ceph HEALTH_OK; k3s `/readyz` ok; no change to the qBittorrent Pods/PVCs.

## Memory: one process, not the container (2026-11-22)

Until 2026-11-22 the kubelet set `memory.oom.group=1` on every container, cgroup v2's default. On 2026-11-20 a Go
build took one runner container to its 4 GiB limit. The kernel then killed the whole group, `tini` and the runner
included: dmesg logged five of these kills, each saying `Tasks in /kubepods.slice/…/cri-containerd-<id>.scope are going
to be killed due to memory.oom.group set`. The owner approved one node setting on 2026-11-20, the kubelet's
`singleProcessOOMKill: true`. It was applied on 2026-11-22 with the
[runbook's procedure](managed-runner-kubernetes-operations.md#out-of-memory-kills-one-process-the-kubelets-singleprocessoomkill):

- **Support.** k3s v1.37.2+k3s1 has no `k3s kubelet --help`. Its binary carries the field
  (`json:"singleProcessOOMKill,omitempty"`), its description ("will prevent the `memory.oom.group` flag from being set
  for container cgroups in cgroups v2 … the default value is false") and the cgroup v1 refusal. The node is cgroup v2
  with the systemd driver. k3s starts the kubelet with `--config-dir=/var/lib/rancher/k3s/agent/etc/kubelet.conf.d`
  only, and rewrites `00-k3s-defaults.conf` there at every start.
- **Files.** Both are new; `/etc/rancher/k3s` was backed up to `/root/k3s-etc-backup-20261122T103139Z.tgz` (0600) first.
  - `/etc/rancher/k3s/kubelet-orbit.yaml` (0644): `apiVersion: kubelet.config.k8s.io/v1beta1`,
    `kind: KubeletConfiguration`, `singleProcessOOMKill: true`.
  - `/etc/rancher/k3s/config.yaml.d/95-orbit-kubelet.yaml` (0600, like `90-orbit-admission.yaml`):
    `kubelet-arg+: ["config=/etc/rancher/k3s/kubelet-orbit.yaml"]`. k3s copies that file into its drop-in directory
    as `10-cli-config.conf`, so the `Running kubelet` line is unchanged.
- **Restart.** `systemctl restart k3s` ran from 10:31:53Z to 10:32:02Z, and `/readyz` and the node were back at
  10:32:02Z. The quiet checks at 10:10Z and 10:21Z found runner `mr-01a1e190` busy (`claude -p`, a `go build`, `git`),
  so the restart waited. At 10:31Z no runner Pod existed: both had stopped for the move to `orbit-cloud`. Running at
  the restart were the Ceph-CSI nodeplugin and provisioner, CoreDNS, local-path-provisioner, metrics-server and
  qBittorrent's `qbt-migrate`. None of them restarted.
- **Verified.** The kubelet's `configz` answers `singleProcessOOMKill: true`, with k3s's own defaults still in force
  (`cgroupDriver: systemd`, its `staticPodPath` and containerd socket). The first runner Pod created after the restart
  (`orbit-cloud/mr-01a1e190-…`, 10:39:59Z) has `memory.oom.group 0` with `memory.max` 4 GiB. Containers created before
  a restart keep `1` until their next generation. A test Pod in a scratch namespace (alpine, 64 MiB limit, a `sleep`
  beside `dd bs=256M count=1`) lost only `dd`: dmesg showed one `Memory cgroup out of memory: Killed process … (dd)` and
  no `memory.oom.group` line, `memory.events` counted `oom_kill 1` and `oom_group_kill 0`, the shell and `sleep` stayed in
  the cgroup, and the container stayed Running with restart count 0. The namespace was deleted afterwards.
- **Undo.** Remove `95-orbit-kubelet.yaml` and restart k3s (on `.3`, `k3s-agent` since 2026-12-23). Runner containers then go back to the group kill at their
  next generation.

- **The same file on `hpc` also holds back what runs there outside Kubernetes** (`systemReserved`): 8 CPU and 24 GiB
  from 2026-12-29, 16 CPU and 56 GiB since 2027-01-02, which leaves Pods 8 CPU and about 22 GiB. In the week before,
  half the time under 26 GiB of the host's 78 GiB was free, and at worst 0.3 GiB, while the scheduler counted about
  49 GiB as unreserved. The restart at 2027-01-02T00:49:43Z took 6 s and restarted no container. Keep the remainder
  above the requests of the Pods on the node, or the next restart can reject running Pods.

This makes the kernel kill one process. Which one it picks, and the daemon's own watchdog before the limit, are the
runner's job (`oom_score_adj` on its tool processes).

## Not verified here / risks

- **XFS was not put through the durability and power-cut drills** that the design's D4 required when leaving ext4.
  SQLite integrity, Git fsck and the runner's `syncfs` behavior after a power cut are ext4-proven; they are not yet
  XFS-proven on this volume. Run the drills before treating the XFS deployment as durability-accepted.
- The cluster has two nodes since 2026-12-21 but **one server**, `hpc`: if it fails, the API is gone until it returns.
  A runner's failover from a failed node to the other has not been tested here; the runbook's evidence for it is from
  its lab.
- Ceph is two OSDs on one host with `size 2 / min_size 1`: it survives one OSD's loss, not the host's, and a second OSD
  failure before recovery can lose data. The pool is thin; the 100 GiB PVCs reserve storage, not physical bytes.
- Both the patched CSI image and the runner image are local to the node's containerd, not in a registry. A node rebuild
  or image GC needs the images re-imported (and the runner image's digest alias re-created). Keep the image archives or
  push them to a registry before relying on a rebuild.
- The fast path's runtime log (`checkout index: filled …`) appears only when a session creates a checkout; the image
  version was verified, but the log had not yet been observed at the switch.

## Drive RGW storage

The production Drive data pool is `orbit-files.rgw.buckets.data`. Its `max_bytes` quota is
**10 TiB (10,995,116,277,760 bytes)**. Set `ORBIT_DRIVE_STORE_QUOTA_BYTES=10995116277760` when
deploying the S3 backend. The S3 bucket is `orbit-files`.
Keep `ORBIT_DRIVE_S3_ACCESS_KEY_ID` and `ORBIT_DRIVE_S3_SECRET_ACCESS_KEY` in the production
apiserver's private Compose env file.

Durability for Files bytes comes from Ceph replication. The owner is scaling out Ceph to increase
replica placement and capacity. Run without a ZFS mirror and leave `ORBIT_DRIVE_S3_MIRROR` unset.

As Ceph grows, check the cluster's usable capacity and agree on a new Files pool ceiling in bytes.
From the cluster's administration environment, set and verify the new quota.

```sh
ceph osd pool set-quota orbit-files.rgw.buckets.data max_bytes "${new_quota_bytes}"
ceph osd pool get-quota orbit-files.rgw.buckets.data
```

Set `ORBIT_DRIVE_STORE_QUOTA_BYTES` to the verified pool quota at the corresponding apiserver
configuration rollout.

### Direct chunk transfer (2026-12-06)

Runners and the Drive mount daemon PUT and GET chunk bytes straight to RGW through presigned URLs, and the apiserver
keeps only the decisions ([design](drive-direct-s3-transfer-design.md), step 5 of §7). Browsers stay on the door path
(§9, decision 7): RGW has no public name, TLS or CORS rule.

**State: on since 2026-12-06 02:10Z** (release v0.1.261-beta.166, commit 43fc95fd1e). The first try, on 2026-12-05
with 81040b5273, was turned off within minutes. Its probe failed with `S3 HEAD incoming/probe-… answered 403`: an
object PUT through a URL that `orbit-drive-direct` signed is owned by `orbit-drive-direct`, and RGW 20.2.5 refuses
HEAD and GET on it to the bucket owner `orbit-apiserver`, whose key the confirm, the door and the retention sweep use.
RGW has no S3 Object Ownership (`?ownershipControls` answers with a bucket listing). Since beta.166 every direct PUT
signs `x-amz-acl: bucket-owner-full-control`, and the probe HEADs and GETs what it wrote with the owner's key. The
runners have the direct client from their image (hosted runners move to a release's image when idle). The mount
daemons have it from the `orbit-drive-csi` image, which no deploy rolls: build it from the release's commit
(`deploy/managed-runner/drive-csi/README.md`, "Restart and upgrade"), push it to `10.66.0.3:30500`, then
`kubectl -n orbit-drive-system set image ds/orbit-drive-csi plugin=<image@digest>` and delete the plugin Pod. On
2026-12-06 the image was `10.66.0.3:30500/orbit-drive-csi@sha256:b557d5f9ee55abc732d38940afcbae0d49bdb809d207f817af267e6534efe71a`,
built from 43fc95fd1e. The new plugin was ready 10 s after the old Pod's deletion and adopted the node's 4 drives.

- **Endpoint.** `ORBIT_DRIVE_S3_DIRECT_ENDPOINT=http://10.66.0.2:7480`, plain HTTP on the internal network (§9,
  decision 4), in production's private Compose env file beside the store's own settings. The URL's signature covers
  this host and port, so callers must reach RGW by exactly this address. Comment out the three
  `ORBIT_DRIVE_S3_DIRECT_*` lines and redeploy to send every chunk through the apiserver again.
- **Signing user.** The RGW user `orbit-drive-direct` (`--max-buckets -1`: it owns no bucket and cannot create one)
  signs the URLs. Its keys are `ORBIT_DRIVE_S3_DIRECT_ACCESS_KEY_ID` and `ORBIT_DRIVE_S3_DIRECT_SECRET_ACCESS_KEY` in
  the same env file. Its access ends at `orbit-files`' bucket policy, which `orbit-apiserver`, the bucket's owner,
  set. It is the only statement there:

  ```json
  {"Sid": "DriveDirectSigner", "Effect": "Allow", "Principal": {"AWS": ["arn:aws:iam:::user/orbit-drive-direct"]},
   "Action": ["s3:PutObject", "s3:GetObject"],
   "Resource": ["arn:aws:s3:::orbit-files/incoming/*", "arn:aws:s3:::orbit-files/files/*"]}
  ```

  Checked as that user on 2026-12-05: PUT and GET under `incoming/` and a ranged GET of a `files/` chunk are
  answered; a PUT outside both prefixes, a DELETE, a listing and reading the bucket's policy or lifecycle are
  refused, `403`. HEAD, CopyObject and DELETE stay with the store's own key. To rotate the user's key:
  `radosgw-admin key create --uid orbit-drive-direct --key-type s3 --gen-access-key --gen-secret`, put the new pair
  in the env file, redeploy, then `radosgw-admin key rm --uid orbit-drive-direct --access-key <old id>`.
- **Lifecycle rule.** `orbit-files` has one rule, `expire-incoming-1d`: objects under `incoming/` expire after
  1 day (and unfinished multipart uploads there after 1 day). `incoming/` holds only grants' own keys and the
  probe's objects, which nothing names once a day has passed. Nothing expires `files/`: there the retention sweep is
  the only deleter (design §4.3). `radosgw-admin lc list` shows the bucket; RGW runs lifecycle in its nightly window.
- **Integrity probe.** The apiserver checks that RGW refuses a body that does not match its signed checksum at start
  and every hour. While it fails, every chunk goes through the apiserver. It logs `direct chunk transfer is on: the
  integrity probe of the direct S3 endpoint passed` (or `… is off …: the integrity probe failed: <why>`), and
  `/metrics` has `orbit_drive_direct_probe_passed` (1 or 0), `…_timestamp_seconds` and `…_failures_total`.
- **Reach from `.3`.** Measured on 2026-12-05 from throwaway Pods of the Cloud runner image (uid 10001, no
  capabilities) and from the node itself: `10.66.0.2:7480` and `192.168.1.12:7480` answer `200`. The runner Pods
  (`orbit-cloud`) are allowed through by `runner-egress`, and the Drive CSI plugin (`orbit-drive-system`) by
  `drive-csi-egress`. Both NetworkPolicies allow TCP 7480 to those two addresses only, and refuse every other port
  there (`10.66.0.2:22` and `:6800` are refused). The node has no NetworkPolicy. Sandboxes (`orbit-cloud-sandboxes`) are not
  allowed to reach RGW: `sandbox-egress` leaves out `10.0.0.0/8` and `192.168.0.0/16`. The `192.168.1.12:7480` exception is not needed now that the endpoint is `10.66.0.2`, and
  can be removed from both policies.
- **A new Pod's first moment.** On 2026-12-05 a Pod's first connection, made within about a second of its start,
  reached `10.66.0.2:22`, which the policy refused 15 s later: kube-router applies a policy to a Pod only after the Pod
  has started. Since 2026-12-05 23:25Z `orbit-pod-egress-gate` on `.3` holds a new Pod's first packets until
  kube-router has programmed it (`docs/evidence/pod-egress-window/`). A new Pod's first DNS lookup and first RGW
  connect therefore take about 5 s, and run normally after that.
- **Measured in production, 2026-12-06 02:19–02:54Z.** From a hosted runner session (workspace `orbit-ws02`,
  beta.166 image) into a throwaway Drive folder, deleted afterwards: a 5 GiB `orbit drive put` took 205 s
  (26.1 MB/s) and a 5 GiB `cp` into `~/Drive` 169 s (31.9 MB/s); both read back by `orbit drive get` and the cp
  also through the mount, with equal sha256. The gateway log for the window has 720 chunk-grant and 1,278
  chunk-confirm calls, 2 chunk PUTs through the door, and 1,923 chunk GETs answered `307` to RGW. Ceph stayed
  `HEALTH_OK` with 4/4 OSDs up and in and no PG scrubbing during the transfers, but other clients were writing
  15–45 MB/s at the same time. This is a third of step 4b's 101.9 MB/s put and 83.5 MB/s cp on a quiet cluster;
  the cause was not isolated.

### nbd read-ahead (2026-12-06)

ceph-csi maps runner home volumes with `rbd-nbd`, whose default queue limits (`read_ahead_kb=128`,
`max_sectors_kb=128`) capped the cold sequential read of a Drive upload's source file at ~46–62 MB/s and starved the
direct transfer: `orbit drive put` kept only 2 of its 4 chunk PUTs in flight, `cp` into `~/Drive` about 1. A throwaway
volume A/B showed 90 MB/s cold reads with both at 4096, so on 2026-12-06 07:32Z (owner approval 07:24Z) `.3` got
`/etc/udev/rules.d/99-orbit-nbd-readahead.rules`:

```udev
ACTION=="add|change", SUBSYSTEM=="block", KERNEL=="nbd*", ATTR{queue/read_ahead_kb}="4096", ATTR{queue/max_sectors_kb}="4096"
```

`udevadm control --reload` plus `udevadm trigger --action=change --subsystem-match=block --sysname-match='nbd*'`
applies it to already-mapped devices; fresh maps get it on map (verified with a throwaway PVC). No k3s, ceph-csi or
Pod restart. Re-measured 07:38–08:35Z from `orbit-ws02`'s hosted runner Pod, 5 GiB cold source, page cache dropped,
sha256 read-backs equal: `drive put` ×3 ran 59.0/55.3/56.9 MB/s (before: 39.2/18.0/24.0) with 3.4–3.5 of 4 PUTs in
flight; `cp` ×3 ran 65.2/67.8/65.6 MB/s (before: 40.7/29.5/27.1). Ceph stayed `HEALTH_OK`, no dmesg errors and no
Pod or runner disrupted. **Roll back:** delete the rules file, `udevadm control --reload`, and write `128` back to
`queue/read_ahead_kb` and `queue/max_sectors_kb` of every `/sys/block/nbd*`.

## Sandboxes

The inputs for [Orbit Cloud sandboxes](sandbox-design.md) on `.3` (its §14 T2), and what T19 applied (below).
Collecting the inputs changed nothing on `.3`.

**Who decided:** the account owner, who answered each item on an Orbit request card on 2026-12-01 (times in UTC).
"Measured" means a read-only check of `.3` the owner allowed the same day (09:25Z), run from workspace `orbit-ws03`.

### Q2: gVisor and the network policy controller (owner, 09:35Z)

- **gVisor may be installed at T19.** (Since installed: see [Applied by T19](#applied-by-t19-2026-12-02-with-the-owners-approval).)
  At collection it was not: measured, there was no `runsc`, no
  `containerd-shim-runsc-v1` and no gVisor RuntimeClass. The host has Debian 12, kernel 6.1.0-52, k3s v1.37.2+k3s1,
  containerd 2.3.7-k3s1, cgroup v2, user namespaces and seccomp. That `.3` **can run** the shim is therefore not yet
  proven; the lab spike (T1) and the install at T19 have to show it.
- **k3s's network policy controller is on** (measured: v2.11.1-k3s1, `KUBE-ROUTER` and `KUBE-NWPLCY` chains loaded,
  not disabled). There was no NetworkPolicy object in any namespace that day; the sandboxes' came with
  T19 and the runners' are in [Runner egress](#runner-egress-2026-12-04). Pods are IPv4 only.

### Q5: the public path (owner, 09:35Z)

`orbitd.io` is behind Cloudflare's proxy on a **non-Enterprise** plan, with no custom WebSocket limit, no Worker,
Tunnel, WAF or rate rule on `/api`, and no other proxy besides Orbit's own gateway.
[Cloudflare's WebSocket documentation](https://developers.cloudflare.com/network/websockets/), read 2026-12-01:
WebSockets work on all plans; a connection with no data in either direction is closed after a period, so the exec
relay must ping; Cloudflare's own restarts can drop connections. No maximum duration is stated there.

### Q8: the sandbox budget (owner, 09:25Z; ephemeral storage 09:34Z)

It comes out of the runners' budget, which shrinks by the same amount. The canary Pod counts inside it.

Since 2026-12-02 these figures are the namespace's ResourceQuota `sandbox-budget` in `orbit-cloud-sandboxes` and
nowhere else: the operator sets them there (`deploy/managed-runner/sandbox/README.md`), and the managed-runner
profile has no sandbox budget for T19 to write (docs/sandbox-design.md §5). The owner raised sandbox memory to
24 GiB on 2026-12-02 (00:28Z) and to **32 GiB on 2026-12-04**, so the quota's `requests.memory` and `limits.memory`
on .3 are `32Gi`. The second change was a `kubectl patch` of those two values alone; read back, the quota's hard
memory is 32Gi and every other dimension is as it was (`requests.cpu` 4, 8 Pods, 100 PVCs, 1 TiB of storage, 8 GiB
of ephemeral storage). The live object's `orbit.dev/totals` annotation still says 24Gi: it is text, and is the
operator's to bring in line with the template. Volume attachments have no quota line; the quota bounds PVCs instead.

Why 24 GiB, then 32: a full TypeScript build of this repository needs an 8 GiB sandbox, and a sandbox holds its whole
memory as a request, so 16 GiB held two such sandboxes across all accounts. .3 has 62 GiB, with 37–46 GiB free beside
the runners when the owner chose 24 GiB. On 2026-12-04 the owner also decided that a sandbox's memory follows its CPU
at 4 GiB per core (docs/sandbox-design.md S23), so the 4 CPU of requests are now reached before the memory: sandboxes
that fill them hold 16 GiB ([runbook](sandbox-operations.md#choosing-the-totals)).

| Dimension | Sandboxes | Runners, now → after |
| --- | --- | --- |
| Ceph bytes (all kept sandboxes) | 1 TiB | 10 TiB → 9 TiB usable |
| CPU requests | 4 | 8 → 4 |
| Memory requests | 32 GiB (owner, 2026-12-04; 24 GiB from 2026-12-02) | 32 → 16 GiB |
| Ephemeral storage | 8 GiB | 32 → 24 GiB |
| Pods | 8 | 32 → 24 |
| Volume attachments | no quota line; PVCs at most 100 (owner, 2026-12-02) | 32 → 24 |

### Network lists

- **`sandboxBlockedCidrs`** (owner, 09:34Z): three IPv4 `/32`s, beyond the private and reserved ranges the design
  already refuses. This repository is public, so the owner decided (09:36Z) to keep the addresses out of it: they are
  in the comment of 2026-12-01 on Orbit task "T2 Collect the operator and owner inputs for .3", and T19 writes them
  into the profile. One of them is `.3`'s own public egress address; if it changes, the list must follow.
  T19 (2026-12-02) checked every cluster host for a public address of its own and added a **fourth** `/32`, kept
  out of the repository the same way: 10.66.0.4, the apiserver's host, which also runs a Ceph monitor, has one. The
  Ceph OSD host (10.66.0.2 / 192.168.1.12) has none: it leaves through the same address as `.3`. The registry host
  10.66.0.1's public address was already one of the three.
- **`sandboxProbeTargets`** (owner, 09:34Z; each measured open from `.3`): `192.168.1.11:6443`,
  `192.168.1.11:10250`, `10.66.0.3:6443`, `10.66.0.3:10250`, `192.168.1.12:3300`, `192.168.1.12:6789`,
  `10.66.0.1:5000` (the registry until 2026-12-04, when it moved to k3s and `10.66.0.3:30500` replaced it, refused from
  a gVisor Pod under a copy of `sandbox-egress`), `10.43.0.1:443`. Ceph is probed at `192.168.1.12`: `10.66.0.2:3300` and `:6789`, which the design
  once named, are refused from `.3` even unconfined, so they would prove nothing.
  T19 added the Ceph daemons that appeared since, each measured open from `.3` unconfined on 2026-12-02: the monitor
  on `.3` itself (`192.168.1.11:3300`, `:6789`), the monitor on 10.66.0.4 (`10.66.0.4:3300`, `:6789`) and an OSD on
  `192.168.1.12:6800`.
  On 2026-12-26 (S5b rollout, owner approval `35LU3olPk1FWMDLM10h2s`), production's profile replaced the two dead old API
  node addresses (`192.168.1.11:6443` and `10.66.0.3:6443`) with `192.168.1.12:6443` and `10.66.0.2:6443`, both verified
  open unconfined and refused from confined gVisor Pods.
- **`sandboxResolvers`** (owner, 09:25Z): `1.1.1.1`, `8.8.8.8`. Both answered from `.3`.

### Kubelet image GC (owner, 09:34Z)

Keep the current thresholds: `imageGCHighThresholdPercent` **85**, `imageGCLowThresholdPercent` **80**. No kubelet
change. Measured: `imageMinimumGCAge` 2m, no maximum age, hard eviction below 5% free; images share `/` (937 GB, 72%
used, 255 GB free).

When GC does run, it can remove unused images. 27 `orbit-cloud-runner` digests on the node were unused, and the three
of them sampled were not in the registry (404), so GC could remove old rollback images for good.

### Applied by T19 (2026-12-02, with the owner's approval)

- **Adopted from T1b, not recreated:** gVisor `release-20261123.2` with its shim and `gvisor-bin/` sidecars, the
  `gvisor` RuntimeClass, StorageClass `sandbox-data-xfs`, namespace `orbit-cloud-sandboxes` and its NetworkPolicy
  `sandbox-egress`. Each now carries T8's label `app.kubernetes.io/name: orbit-sandbox`.
  - `sandbox-data-xfs` differs from T8's template as `runner-data-xfs` does on .3: it has the node-publish secret
    parameters and no explicit `tryOtherMounters`, which defaults to false.
- **The policy** gained the fourth public `/32`. A gVisor probe Pod under it was refused, at once, at every private
  target: both node addresses' API and kubelet, every Ceph monitor and an OSD, the registry, the API service, cluster
  DNS over TCP and UDP, and a runner Pod. It was also refused at the public `/32`s and at a temporary listener on
  .3's own public address. It still resolved through `1.1.1.1` and `8.8.8.8` and reached
  `https://one.one.one.one`. The same Pod without the policy reached every one of them.
- **Q7 on k3s v1.37.2:** a WebSocket `pods/exec` gets 403 with `get` alone and 403 with `create` alone, and 101 with
  both.
- **The manager's identity** (`manager-rbac.json`) and its long-lived token Secret `orbit-sandbox-manager-token`.
  With that token alone, it is refused every read and exec in `orbit-cloud`.
- **ResourceQuota `sandbox-budget`:** `requests.cpu` 4, `requests.memory` and `limits.memory` 24Gi (32Gi since
  2026-12-04, Q8),
  `requests.ephemeral-storage` and `limits.ephemeral-storage` 8Gi, `requests.storage` 1Ti (also for
  `sandbox-data-xfs`), `pods` 8, `persistentvolumeclaims` 100.
- **Both sandbox webhooks** (`orbit-cloud-sandbox-pods`, `orbit-cloud-sandbox-exec`), with no `caBundle`
  (`orbitd.io`'s certificate is publicly trusted).
  - While the switch is off, they refuse every sandbox Pod and every manager exec (`NO_SANDBOXES`).
  - With `orbitd.io` unreachable from k3s, the manager's exec is refused, and an operator's `kubectl exec` into a
    runner Pod still works.
- **k3s `node-name: workstation`**, after the incident below.
- **The policy across a k3s restart** (owner-approved, 15:55:42Z, with node-name pinned).
  - The sandbox webhook admits no hand-made Pod in `orbit-cloud-sandboxes`. So the confined probe ran in a scratch
    namespace, under a copy of `sandbox-egress` whose spec was checked identical. Before the restart, the copy gave
    the same full matrix as the original.
  - The probe checked once a second from 15:55:27Z to 15:59:46Z, the restart included: 209 checks, the API at
    `192.168.1.11:6443` never reached, `1.1.1.1:443` always reached.
  - An unconfined probe reached that API in 205 of its 207 checks over the same window.
  - The node stayed `workstation`. The four runners kept running (0 restarts), every volume stayed attached, and
    csi-attacher kept its lease.

### Switched on by T19 (2026-12-02, with the owner's approval)

- **Release:** production runs `f8a4a2c8fb` (apiserver started 23:16:15Z), on main after `d3762088b4`, with the
  sandbox images of `v0.1.261-beta.136`: `10.66.0.1:5000/orbit-sandbox-base@sha256:bdd2cc4d…79dbdd` and
  `10.66.0.1:5000/orbit-sandbox@sha256:5653ad48…1cc1d8`.
- **The profile's `sandbox` section:** `context` with kubeconfig `kubeconfig-orbit-ws03-sandbox.json` (mode 0600,
  `/var/lib/orbit-cloud-runners/` in the container), context `orbit-ws03-sandbox-manager`, server
  `https://10.66.0.3:6443` (`https://10.66.0.2:6443` since 2026-12-26), namespace `orbit-cloud-sandboxes`, username
  `system:serviceaccount:orbit-cloud-sandboxes:orbit-sandbox-manager`; `runtimeClass` `gvisor`; `storageClass`
  `sandbox-data-xfs`; `baseImage` and `defaultImage` as printed by `publish-sandbox-images.sh`; the four `/32`s;
  the thirteen probe targets above; resolvers `1.1.1.1` and `8.8.8.8`. No `clusterDns`: `kube-dns` is
  `10.43.0.10`, the default. No `budget`.
- **The runners' `capacity`** cut by the sandboxes' share in the same write: `cpu` 4, `memory` 16Gi,
  `ephemeralStorage` 24Gi, `pods` 24, `attachments` 24, storage `usable` 9Ti. The profile before it is
  `profile.json.bak-20261202T231533Z-before-t19-sandbox`.
- **The switch:** `ORBIT_MANAGED_RUNNER_SANDBOX_ENABLED=true` in `.env` (the one before it is
  `.env.bak-20261202T231551Z-before-t19-sandbox-switch`), read inside the container with `docker exec … env`.
- **Readiness:** the RuntimeClass and the StorageClass were ready at 23:16:24Z. The first canary failed on the
  startup race ([the runbook](sandbox-operations.md#enable)), and the next passed: `the sandbox network is ready` at
  23:17:36Z.
- **Checked from sandboxes Orbit made** (T19's evidence report has each output):
  - Every private probe target, cluster DNS, the router, the apiserver's host and the public `/32`s were refused.
    A listener on `.3`'s own public address, and one in a scratch Pod on the Pod network, were refused too. The
    scratch Pod stood in for a runner Pod, which listens on nothing. The node reached each of them.
  - The webhook refused nine shape changes of a sandbox's run Pod at its wake (`NOT_THE_SANDBOX_SHAPE`).
  - The manager's exec into `orbit-cloud` was refused (403).
  - A create the quota could not fit failed `SANDBOX_NO_CAPACITY` and left no PVC.
  - With the RuntimeClass, and then the StorageClass, deleted for a minute, a create was refused
    `SANDBOX_RUNTIME_MISSING`, then `SANDBOX_STORAGE_MISSING`. Each was put back from its saved copy and read ready
    again within a minute.
  - Stopped sandboxes woke in another session with their files, packages and Postgres data.
  - A Cloud session ran the apiserver's sandbox pg specs in a sandbox of 8 GiB, peaking under 3.3 GiB, and its
    runner was held awake only while the sandbox ran.

### Read back (2026-12-03, read-only, with the owner's approval)

On `.3`, against this section:
- gVisor `release-20261123.2`; `runsc` and the shim in `/usr/local/bin` with `gvisor-bin/` beside them; the k3s
  containerd template and `/etc/containerd/runsc.toml` as the [runbook](sandbox-operations.md#before-switching-on)
  gives them. k3s v1.37.2+k3s1; node `workstation`, pinned; network policy not disabled, four `KUBE-NWPLCY` chains.
- ResourceQuota `sandbox-budget`: every total as listed above.
- NetworkPolicy `sandbox-egress`: no ingress, one egress rule, 19 `except` entries, four of them the public `/32`s.
- RuntimeClass `gvisor`, StorageClass `sandbox-data-xfs`, the manager's Role and RoleBinding, and both sandbox
  webhooks (`failurePolicy: Fail`, at `orbitd.io`, no `caBundle`).
- Kubelet image GC 85/80, minimum age 2m, hard eviction below 5% free. 62 GiB of memory, 36 GiB available with one
  8 GiB sandbox running.

On the apiserver's host:
- The switch reads `true` in the container and in `docker compose config apiserver`.
- The profile's `sandbox` section and the runners' `capacity` are as listed above (four blocked `/32`s, the thirteen
  probe targets, both resolvers, the two image digests; no `sizes`, `deadlines`, `clusterDns` or `budget`), and the
  apiserver's own parser accepts it. `maxActiveUsers` is 32 and storage `headroom` 1Ti.
- The release had moved on from `f8a4a2c8fb`: a deploy of main was under way (`26bf753f62` to `4f31252623`). The
  apiserver's log, read during it, began at about 02:38Z and showed the sandbox runtime, storage and network ready
  within 11 seconds of sandboxes starting.

### Android sandboxes (2026-12-07, with the owner's approval)

Android sandboxes (`api36-phone` and `api36-tablet`) were rolled out on `.3` (`workstation`) and enabled on
`orbit-prod` (`10.66.0.4`) on 2026-12-07 with owner approval. No k3s restart was required, and no running managed
runner or Linux gVisor sandbox was disrupted.

- **Disk headroom on `.3`.** Pruned ~94 GiB of unused Docker build cache before pre-pulling the Android images,
  bringing `/` from 85% (kubelet's `imageGCHighThresholdPercent`) down to ~76–77% (~215 GiB free).
- **KVM device plugin.** Mirrored `ghcr.io/squat/generic-device-plugin@sha256:c57b93a0…4d0646` (amd64) to
  `10.66.0.3:30500/squat/generic-device-plugin@sha256:de2da2359e574d1ebbf7ad8eb46e2c39e7905aea9ec7e00895bd626c3dba0300`
  and deployed DaemonSet `kube-system/orbit-kvm-device-plugin` on `workstation` (`priorityClassName: system-node-critical`,
  non-privileged, `readOnlyRootFilesystem: true`, `capabilities.drop: ["ALL"]`, `--domain=devices.kubevirt.io`,
  `count: 2` on `/dev/kvm`). `/dev/kvm` on `.3` is `crw-rw---- 0:105` (`kvmGid: 105`). `kubectl get node workstation`
  reports `"devices.kubevirt.io/kvm":"2"` in `.status.allocatable`.
- **Node-read RBAC.** Applied ClusterRole and ClusterRoleBinding `orbit-sandbox-manager-android-node`, granting
  `system:serviceaccount:orbit-cloud-sandboxes:orbit-sandbox-manager` read-only `get` on `nodes/workstation` alone
  (verified `can-i get nodes/workstation = yes`, `list nodes = no`, `get secrets = no`).
- **ResourceQuota, NetworkPolicy, and admission webhooks.** Reused existing `sandbox-budget` (`4` CPU / `32Gi` memory /
  `8Gi` ephemeral / `8` Pods / `100` PVCs / `1Ti` storage — room for 2 concurrent Android devices), `sandbox-egress`,
  and both sandbox validating webhooks (`orbit-cloud-sandbox-pods` and `orbit-cloud-sandbox-exec`).
- **Pre-pulled Android images and immutable ADB Secrets** (in namespace `orbit-cloud-sandboxes`, label
  `app.kubernetes.io/name: orbit-sandbox`, `immutable: true`, single key `adbkey`; private keys transferred encrypted
  in memory and wiped after Secret creation):
  - `api36-phone`: `10.66.0.3:30500/orbit-android-api36-phone@sha256:495b0ca13c9261ef726f96237cb0204764ec6c2ad2a8348385f7a8cfe2971512`,
    Secret `orbit-api36-phone-495b0ca13c9261ef726f` (ADB public-key DER SHA-256 `e68df9df…5e39fe1`).
  - `api36-tablet`: `10.66.0.3:30500/orbit-android-api36-tablet@sha256:a5d0ca0f08a48a5f5f4da91be2e3ec5f58691afc8fca39c393394feb1938d52a`,
    Secret `orbit-api36-tablet-a5d0ca0f08a48a5f5f4d` (ADB public-key DER SHA-256 `a6faee02…4f33b42e`).
- **Release and profile enablement on `orbit-prod`.** Deployed `cdd00624efb123bd1379a6075ca3086cd4185383` (additive
  migration `2227_managed_sandbox_kind`) via two-stage release without a gap, backed up the prior profile to
  `profile.json.bak-20261207T093641Z-before-a9-android`, added `sandbox.android` (`enabled: true`, `kvmGid: 105`,
  `kvmResourceName: "devices.kubevirt.io/kvm"`, `workstation` nodeSelector, both digest-pinned profiles and Secrets,
  canary `600/180/120`), validated with `parseManagedRunnerProfile`, and recreated `apiserver`. All five readiness checks
  passed: `RuntimeClass gvisor`, `StorageClass sandbox-data-xfs`, `the sandbox network`, `api36-phone Android canary`,
  and `api36-tablet Android canary`.
- **Verified live in production (2026-12-07):**
  - Real Orbit Android instrumentation test `io.orbitd.android.auth.LoginRealStackDeviceTest#theStacksAnswersOnTheLoginPage`
    passed (`OK (1 test)`, 57.1 s, 49 fixture requests over `adb reverse`) against a live production `api36-phone`
    device (`1080x2400`, `ro.build.type=user`, `ro.adb.secure=1`), with PNG screenshots captured via both `adb` and
    `orbit sandbox screenshot`.
  - Guest security negative matrix inside a live `api36-phone` device: all 9 private/Ceph/node/k8s-API/registry/cluster-DNS
    TCP+UDP targets and `10.0.2.2:5037` refused, public HTTPS (`https://one.one.one.one`) succeeded (200), emulator
    console required authentication, gRPC rejected unauthenticated calls (`grpc-status: 16`), and `adbd` rejected bad
    signatures without granting `CNXN`.
  - Validating admission webhook negative matrix on `.3`: valid `sandbox-android-canary` Pod admitted (`--dry-run=server`),
    while 12 tampered Pod and unauthorized exec/attach attempts (non-manager, bogus run Pod, floating tag, `privileged`,
    `hostPath: /dev/kvm`, `hostNetwork`, extra sidecar, wrong ADB Secret, tampered command, `kvm: 2`, missing
    `nodeSelector`, unauthorized exec/attach) were all denied.
  - Lifecycle, concurrency, and accounting: concurrent `api36-phone` + `api36-tablet` (`2560x1600`) ran side by side,
    3rd concurrent Android create refused `409 SANDBOX_RUNNING_LIMIT`, S29 queueing under full quota recorded
    `QUEUED`/`QUEUE_ENDED` events, in-place `orbit sandbox reset` discarded guest files and installed APKs while
    preserving `stopsAt`, 1-minute TTL stop automatically transitioned to `PURGED` with zero leftover Pod/PVC, Linux-only
    actions (`wake`, `seed`, `mount`, `cp`, `exec`/`bg_run`) were cleanly refused, and `managed_sandbox_run` metered
    Android core-hours.
  - Cross-platform `orbit sandbox adb` connect, `adb install`, and `adb reverse` passed from Cloud Linux (`orbit-ws02`),
    macOS arm64 (`orbit-ws05`), and Windows Server 2025 (`windows-mount-walk`), and an active `orbit sandbox adb` +
    `adb reverse` bridge survived a live `orbit-apiserver` container recreation on `orbit-prod` with the same local
    serial and reverse mapping intact.
  - Linux gVisor non-regression check passed (egress isolation intact, Android-only `screenshot`/`reset` refused,
    clean delete to `PURGED`).

### Windows sandboxes (2026-12-13 to 2026-12-15, with the owner's approval)

The owner approved the rollout on 2026-12-13 ("Start W9 now", 09:04Z), including the ephemeral-storage patch below. v1
ships one profile, `win11-dev`, which is also the default. A Windows sandbox is a QEMU/KVM machine in a hardened runc
Pod on `workstation`, on the same KVM device plugin as Android. It has no PVC: its disk is `emptyDir` scratch counted
against the namespace's ephemeral-storage quota, and it is discarded at stop. No k3s or containerd restart was
needed, and running managed runners and Linux and Android sandboxes carried on.

- **Ephemeral-storage quota (2026-12-13).** A Windows Pod requests 16 GiB of ephemeral storage, which the old `8Gi`
  total refused. `sandbox-budget` `requests.ephemeral-storage` and `limits.ephemeral-storage` were patched from `8Gi` to
  `40Gi`, with CPU, memory, Pods and PVCs unchanged. The `orbit.dev/totals` annotation was updated, and the values
  were read back.
- **Image pre-pull (2026-12-13).** `10.66.0.3:30500/orbit-windows-win11-dev@sha256:24c57c4c26a83fa47f66c54bdd1303921b9c41d5725bee0c3eec19ea9c590d04`
  (tag `0f3abf7e1e`) was pre-pulled on `workstation` before any profile named it. The only other `win11-dev` revision
  in the registry, kept for rollback, is `sha256:f5a0cf2be7f4516c8b04c3d3ff3d37759a102ddd2137da0822cfa73f3d795037`
  (tag `6affde5c30`).
- **Registry prune.** The hourly prune keeps the three newest tags of a repository, plus what production pulled in the
  last 7 days. It cannot see what the node pulls by digest, so it does not protect the profile's pin. The documented
  route was chosen: the monthly rebuild moves the profile's pin before the third newer tag is pushed
  ([sandbox operations](sandbox-operations.md)).
- **Release.** The project landed on `main` as `b49cee5742`. `v0.2.2-beta.22` was tagged at `3562f7968d` and its runner
  and sandbox images were published (`orbit-cloud-runner:0.2.2-beta.22` = `sha256:e8cfc001…`) and pre-pulled on
  `workstation`. The additive migrations `2261`/`2262` (the `WINDOWS` sandbox kind and `windows_profile`) went live with
  `13e09b00ea` on 2026-12-14 at 19:55Z, while Windows was still off. On 2026-12-15 at 00:56Z, `ecb050c1c3` was deployed
  through the two-stage release without a gap: rollback target `13e09b00ea`, no new migrations, hosted runners' image
  `0.2.2-beta.21` → `0.2.2-beta.22`, pinned stable image kept. `/dl` serves the `v0.2.2-beta.22` runner.
- **Profile on `orbit-prod`.** The profile was backed up to `profile.json.bak-20261215T005953Z-before-w9-windows`, under
  the upgrade lock. `sandbox.windows` was added (`enabled: true`, `kvmGid: 105`,
  `kvmResourceName: "devices.kubevirt.io/kvm"`, the `workstation` nodeSelector, the digest-pinned `win11-dev`, canary
  `600/180/60`) and checked with the deployed `parseManagedRunnerProfile` (`ok`, no `error` on `sandbox.windows`). The
  apiserver was recreated with `--force-recreate`; a plain `up -d` keeps the container for a profile-only change. At
  01:00:25Z the readiness log showed `RuntimeClass gvisor` and `StorageClass sandbox-data-xfs` ready. The sandbox
  network was ready at 01:00:33Z. The `win11-dev` Windows canary and both Android canaries were waiting for room: a
  4-CPU Linux sandbox held 3 of the namespace's 4 CPUs.
- **Persistent-volume pool (2026-12-15).** Before the rollout, `sandbox-budget` `requests.storage` stood at `1023Gi`
  of `1Ti`, across 70 PVCs, all of them stopped sandboxes. With the owner's approval of an explicit list (00:10:12Z),
  the 37 sandboxes idle for 7 days or more (558 GiB) were deleted through Orbit's own delete, one at a time. Each was
  re-read first, and each went to `PURGED` with its PVC removed by the sweep. That left `565Gi` across 35 PVCs, and
  the queued 20 GiB Linux sandbox started. The quota's `requests.storage` hard limit was later found at `10Ti`, set
  outside this rollout.
- **Canaries.** They started once there was room. On 2026-12-15 the phone, `win11-dev` and tablet canaries were first
  ready at 02:01:56Z, 02:02:24Z and 02:03:14Z. After another release (`43c43565e1`, about 04:35Z) recreated the
  apiserver, all three were ready again by 04:53:25Z.
- **Live matrix (2026-12-15).** A first machine ran from 02:15Z to 02:28Z, then two agreed windows followed: 03:32Z to
  04:03Z on `9777a6795f`, and 05:55Z to 07:21Z on `43c43565e1`.
  - Passed: create with a checkout seeded; a wait in the queue with its events and session messages; the security
    matrix (50 of 50, with untampered templates admitted and tampered ones refused by the deployed webhook);
    isolation from inside the guest (34 blocked targets refused, public internet reached); wrong-kind, `win2025-dev`
    and other refusals; a screenshot; an apiserver recreation during three running commands, which went on without
    losing a line; a reset that kept `stopsAt`; the account cap; metering; no Pod, object or log directory left by
    any of the five machines checked afterwards. 79 of the agreed 129 root tests of `src/runner-go` passed, in two
    parts.
  - Failed: three of the six machines were lost, two to `DISK_FULL` and one to `AGENT_OFFLINE` during its seed.
    `TestMountWriteBehindWindowGrown` fails in the guest every time, and a full TRIM has never succeeded. Two follow-up
    tasks cover these, and the rollout is not signed off until an image with the fix has passed.
  - Not run yet: all 129 tests in one command, the purge at the end of a sandbox's TTL, the reset's removal of an
    installed program, and the Linux and Android checks beyond their canaries.
- **What the machines use.** Working, a machine stays at its 8 GiB memory limit: about 6 GiB is the guest's RAM and
  most of the rest is page cache the kernel can take back. No out-of-memory kill was recorded. The disk is the
  tighter limit: scratch grew by up to 3.5 GiB a minute, and where the guest's writes were counted the
  overlay grew about as much as they did.
- **Cost to others.** In the second window three Linux sandboxes of other sessions waited for room, for 2 min 45 s,
  about 30 min and 21 min. The last was cancelled by its own session while it waited.

### Windows sandboxes: the fixed image (2026-12-19 to 2026-12-21, with the owner's approval)

The `win11-dev` image with the `DISK_FULL` fix ([sandbox operations](sandbox-operations.md), `DISK_FULL`) replaced
`sha256:24c57c4c…` in production. No k3s or containerd restart was needed.

- **How the image reached `.3`.** The owner approved a rate-limited push in an evening window, falling back to a local
  import on the node. The push gate stayed closed on 2026-12-20 at 17:45Z because Ceph reported stalled reads and slow
  operations, so nothing was pushed. The image was imported into `workstation`'s containerd and pinned, as
  `10.66.0.3:30500/orbit-windows-win11-dev@sha256:695c1117737eba441cc7df8008169694e7ca5a8a6629b3453f95eff9afd19d83`.
  A proof Pod from that reference was ready from 17:46:30Z to 17:46:53Z, with no pull. `.3` holds the only copies
  (the Docker image and the pinned containerd image): keep both until a push to the registry has succeeded.
- **Room in the pool (2026-12-20).** With the owner's approval of an explicit list, 44 stopped sandboxes of the owner's
  own account were deleted through Orbit's own delete, from about 02:00Z, each to `PURGED`.
- **The switch (2026-12-21).** The five pre-checks passed: the upgrade lock was free, the profile was unchanged, both
  nodes and the runners were Ready, Ceph was `HEALTH_OK`, and both images were present. Then, under the upgrade lock
  from 00:29:05Z to 00:29:31Z, the profile was backed up to
  `profile.json.bak-20261221T002905Z-before-w9-digest`. Only the `win11-dev` `image` line was changed (checked by a
  `diff` that refuses any other line), the parser accepted it, and only the apiserver was recreated, on release
  `105111e006`, health 200.
- **Quota (2026-12-21).** The owner raised `sandbox-budget` to `requests.cpu` 16 and `requests.memory` 64Gi at
  01:02:45Z, annotation included. `workstation`'s 8 allocatable CPU is now the tighter limit for KVM Pods.
- **Canaries.** Linux was ready at 01:03:01Z, `win11-dev` at 01:03:45Z and the tablet at 01:04:48Z. `win11-dev`
  stayed ready across later releases by other sessions. Two of them rewrote the profile for the Cloud Runner image
  (`0.2.4-beta.14` at 05:41Z, `0.2.4-beta.15` at 08:09Z) and kept the pin. The phone canary failed with
  `PROBE_FAILED` at 01:03:23Z, 01:32:36Z and 05:38:27Z, and was ready at 05:40:21Z. Its cause is a task of its own.
- **Security (2026-12-21, sandbox `XEA4gCh8tRcST89N5jwcv`).** From 04:28:21Z, 50 of 50: the deployed webhook
  admitted the valid canary template and denied the 33 tampered or unknown Pods; the manager's two status reads
  were allowed, and the other 14 CONNECT attempts (the manager's exec, attach and port-forward, and every other
  account) were refused; the outer Pod had no TCP listener and no unconnected UDP socket. From inside the guest,
  none of the 31 TCP and 3 UDP private targets connected, and public DNS and HTTPS worked. A screenshot showed the
  Windows 11 Enterprise Evaluation desktop, with 84 days left.
- **The Go tests (2026-12-21, sandbox `6tTsh5SNifw8sqYBGmpOf5`).** The agreed root list of `src/runner-go` at
  `a0addc6900` ran as one command through `bg_run {sandbox}` from 07:37:10Z to 08:12:54Z: `ok orbit 1929.343s`, exit 0.
  125 of the 129 names ran and passed; the other four were removed from the code by `c047d3a411`.
- **Machines.** Both were stopped by this session and went to `PURGED`, with no Pod, claim, Service or policy left.
- **Not run in production.** These were not run on this image: the reset's removal of an installed program, the purge
  at the end of a TTL, Linux and Android create-command-stop beyond their canaries, and the Windows-only account cap.
  Creates from macOS and Windows runners were not tried either.
- **Cost to others.** From 04:25Z to 04:50Z the first machine held one of the account's two Windows/Android slots,
  while a stopped sandbox of another of the owner's sessions woke beside it. From 08:07Z, with `hpc` cordoned by
  someone else at 07:40:49Z, the Android canaries could not be placed until the second machine stopped at 08:13Z.

### Volume expansion (2026-12-17, with the owner's approval)

A wake with more CPU grows a sandbox's volume (docs/sandbox-design.md S26). Checked and applied from workspace
`orbit-ws03`, by `kubectl` only (SSH to the node is refused):

- **Read first (read-only):** the provisioner Deployment `ceph-csi-rbd/ceph-csi-rbd-provisioner` runs the
  `csi-resizer` sidecar (`registry.k8s.io/sig-storage/csi-resizer:v2.2.1`, `--handle-volume-inuse-error=false`,
  holding the lease `external-resizer-rbd-csi-ceph-com`); controller and node plugin both run the patched
  `quay.io/cephcsi/cephcsi:xfs-reflink-v3.18.2` (one local image, no registry digest). The StorageClass already named
  the controller-expand secret (`csi-rbd-secret` in `ceph-csi-rbd`); no node-expand secret is needed. k3s
  v1.37.2+k3s1, no feature gates (expansion and `RecoverVolumeExpansionFailure` are GA). No webhook intercepts a PVC
  UPDATE in `orbit-cloud-sandboxes`. The two blockers: `allowVolumeExpansion: false` on `sandbox-data-xfs`, and no
  `patch` on PVCs in the Role `orbit-sandbox-manager`. The quota `sandbox-budget` was 10Ti of storage with 3365Gi
  used; its `last-applied` annotation still says 1Ti, so it must not be re-applied from that annotation.
- **Applied:** `kubectl patch storageclass sandbox-data-xfs --type=merge -p '{"allowVolumeExpansion":true}'`, and
  `patch` added to the Role's `persistentvolumeclaims` rule (a JSON Patch that tests the rule first). `kubectl auth
  can-i` for the manager, 15 verb/resource pairs before and after: only `patch persistentvolumeclaims` changed.
  Backups on `orbit-ws03`: `~/sc-sandbox-data-xfs.before-expansion-20261217.yaml`,
  `~/role-orbit-sandbox-manager.before-pvc-patch-20261217.yaml`.
- **Offline resize test** in a scratch namespace (deleted after): a 1Gi claim of `sandbox-data-xfs`, 200 MiB
  written with its sha256 by a busybox Pod (`df`: `/dev/nbd11 960.0M`), the Pod deleted and its attachment gone;
  the claim patched to 3Gi with no Pod. Within 4 s the PV was 3Gi and the claim `FileSystemResizePending`
  (csi-rbdplugin `ControllerExpandVolume … resizing to 3221225472`, `node_expansion_required: true`). A new Pod on
  it: NodeStage grew the filesystem (`FileSystemResizeSuccessful … NodeExpandVolume succeeded`), `df` showed
  `/dev/nbd11 2.9G`, and `sha256sum -c` passed. The first mount of the grown volume took about 31 s, within
  WAKING's 10 minutes. The claim, its PV and RBD image, and the namespace were deleted.
- **Seen in passing:** a node-wide `sync(2)` (busybox `sync`) in the test Pod took about 17 minutes on `workstation`
  while other sandbox volumes were busy, and held the Pod in Terminating that long. The run Pods do not call it.

## Cloud Runner volumes follow CPU (2026-12-18)

The owner's decision of 2026-12-18: a Cloud Runner's data volume is **128 GiB per core** of its size (the profile's
`storage.diskGiBPerCore`, 128 when absent), at least `storage.capacity` (100 GiB here), and grows when the runner is
resized to more cores ([the README](../deploy/managed-runner/README.md#the-data-volumes-size)). With this profile's
default of 2 CPU, a new runner's volume is 256 GiB; one sized 1 core, 128 GiB. Volumes made before keep 100 GiB until
a resize grows them, and none shrinks. The 9 TiB less 1 TiB of `capacity.storage` holds about 32 default-size volumes.

The cluster needs, as the sandboxes' class did (above): `allowVolumeExpansion: true` on `runner-data-xfs`, and `patch`
on PVCs for the manager's ServiceAccount `orbit-mr-manager` in `orbit-cloud`. Without them a resize's growth is refused
by the API server, logged, and the runner starts on the volume it has.

**Applied 2026-12-18, with the owner's approval**, from .3 with `kubectl`, after backing both objects up to
`/root/backups/runner-volume-expansion-2026-12-18/` there:
- `kubectl patch storageclass runner-data-xfs --type=merge -p '{"allowVolumeExpansion":true}'`: false before, true
  after. `csi-resizer` already ran in the `ceph-csi-rbd-provisioner` Pod.
- Role `orbit-cloud/orbit-mr-manager`, rule 1 (`persistentvolumeclaims`): verbs `get, create, delete` became `get,
  create, delete, patch`, by a JSON Patch that tests the rule's resource first. `kubectl auth can-i patch
  persistentvolumeclaims --as=system:serviceaccount:orbit-cloud:orbit-mr-manager` answers yes in `orbit-cloud` and no
  in `default`.

Both objects' `kubectl.kubernetes.io/last-applied-configuration` annotations still describe them as they were, so a
`kubectl apply` of an older copy of either would undo the change: apply this repository's
`deploy/managed-runner/storage/storageclass.template.json`, which has `allowVolumeExpansion: true`.

**Checked live 2026-12-18** on a test account's runner (claim `mr-data-01a1e2e5-df3f-…`, one PV throughout), its size set
by the owner in Admin → Users:

| Size | When it took effect | Claim and PV | `df -h /home/orbit` |
| --- | --- | --- | --- |
| 1 core, set while asleep | its next wake, 13:04Z: the claim raised to 128Gi before the Pod was made, ceph-csi grew the image, the node plugin grew XFS at mount | 128Gi | `128G` |
| 2 cores, set while idle | drained and woken at once as the next generation, 14:15Z | 256Gi | `256G`, a file written at 1 core intact |
| 1 core again | the next generation, 14:23Z, with 1 CPU; no patch, the reservation's `grownAt` unchanged | 256Gi | `256G` |

The first start after the wake at 1 core exited 1. That was not the growth (the filesystem had been grown 3 s before the
container started), but a home moved aside on 12-14 that took `.orbit-tmp` with it, on a start without `init-volume`;
the manager's own fallback cleared `volumeInitializedAt`, and the next generation came up 40 s later.

## Incident 2026-12-02: a k3s restart under a new host name

At 09:38Z .3's host name was changed from `workstation` to `gateway`, because it clashed with the Ceph host's when
.3 got its Ceph monitor. k3s had no `node-name`, so the next restart, T19's at 15:22:37Z, registered a second node,
`gateway`.
- Its kubelet stopped every container of node `workstation`: the four Orbit Cloud runners (all READY, killed with
  exit 137) and the CSI node plugins.
- The manager started the runners' next generations, and the scheduler put them on `gateway`.
- `node-name: workstation`, pinned at 15:26:38Z in `/etc/rancher/k3s/config.yaml.d/90-node-name.yaml`, brought the
  node back at 15:26:46Z, before any eviction.
- Deleting node `gateway` (15:30:40Z) left those four Pods `Failed` by the taint manager without having started.
  That is no proof of a stop, so each runner waited in `FENCING` (`PREDECESSOR_STOP_UNPROVEN`).
- No session was lost. The one session on those runners was idle between turns; the reaper settled no work.

**Recovery, with the owner's approval (15:36Z):** a storage fence per runner, following [Failover](managed-runner-kubernetes-operations.md#failover).
- The only Ceph client of each runner image was an idle, unmounted `rbd-nbd` re-attach on .3. It was unmapped
  through the Ceph-CSI node plugin, and its client blocklisted by address and nonce.
- A `STORAGE_FENCE` receipt was written as ConfigMap `mr-fence-<runner uuid>`, and the stop-report finalizer was
  removed with the UID-tested patch.
- The runners were READY on `workstation` again at about 15:42Z.

**Ceph blocklist entries this left** (OSD map epoch 441). Each names one dead `rbd-nbd` instance by its random nonce,
so it matches no other client. They run to Ceph's maximum, 2106-02-07, because a receipt accepts no expiring fence:

| Entry | Runner image (pool `kubernetes`) |
| --- | --- |
| `192.168.1.11:0/4089012878` | `csi-vol-d858346b-0440-40a1-acfc-4ec3d63f44fb` |
| `192.168.1.11:0/3292658088` | `csi-vol-e03b2341-4ec0-44a3-82e7-6819a19d7c87` |
| `192.168.1.11:0/3802907078` | `csi-vol-0b6f84c1-d86e-4bf1-9fcf-1ad5fda8623c` |
| `192.168.1.11:0/3038498112` | `csi-vol-33853311-d881-4a98-a0e3-4598fce1af7c` |

`ceph osd blocklist ls` lists them. Leave them: removing one (`ceph osd blocklist rm <entry>`) gains nothing. The
four `mr-fence-*` ConfigMaps in `orbit-cloud` are the receipts; the manager has recorded them.

**Before any k3s restart on .3** (`k3s-agent` since 2026-12-23), check that `node-name` is still pinned and that
`kubectl get nodes` lists only `hpc` and `workstation`. Before one on `hpc`, check its pin too: `node-name: hpc`. Also check the conditions of [the kubelet change's step 3](managed-runner-kubernetes-operations.md#out-of-memory-kills-one-process-the-kubelets-singleprocessoomkill):
no runner mid-turn, and no volume attaching.

## Runner egress (2026-12-04)

Runner Pods and the Drive plugin's Pod reach cluster DNS and public IPv4 and, of everything private, only what is
named below. Both policies come from [deploy/managed-runner/network](../deploy/managed-runner/network/README.md)
and were applied from workspace `orbit-ws03` with the owner's agreement (times in UTC):

| Namespace | NetworkPolicy | Applied | Canary |
| --- | --- | --- | --- |
| `orbit-cloud` | `runner-egress` | 2026-12-04 01:12 | refused at 25 targets, DNS answered, public reached |
| `orbit-drive-system` | `drive-csi-egress` | 2026-12-04 01:20 | refused at 23 targets, DNS answered, public reached |

**What the owner decided (2026-12-04):**

- Nothing private is allowed by default; an exception is one address and one port, named in an annotation.
- **Ceph RGW** is the one exception, in both namespaces: `10.66.0.2:7480` and `192.168.1.12:7480`, for
  [direct S3 transfer](drive-direct-s3-transfer-design.md) (§9, decision 2). It narrows to one address once the
  direct endpoint is chosen.
- The gateway's plain-HTTP port `10.66.0.4:2086` is refused. The owner allowed it for as long as the upload
  measurements needed it; both had ended before the policy was applied, so no rule was added.
- The Drive plugin's namespace gets the policy too, with the Kubernetes API server (`192.168.1.11:6443`, the
  endpoint behind `10.43.0.1:443`) allowed: the plugin reads mount credentials from it.

**The blocked list** is three public `/32`s: the sandbox list (above) without orbit-prod's public address. The link
gateway's name resolves to that address and every runner holds a connection to it, so it must stay reachable. The
addresses are in the Orbit task "Cloud runner internal route D1", not here.

**Inventory before applying.** `conntrack` is not installed on `.3`, so a sampler read `/proc/net/nf_conntrack`
every 5 seconds from 2026-12-03 18:17 to the apply, and kept each private destination a Pod opened a connection to.
Runner Pods used cluster DNS and the link gateway's address. One runner Pod also used `10.66.0.2:7480`,
`192.168.1.12:7480`, `10.66.0.4:2086` and `192.168.1.12:17480` between 18:21 and 19:17: the upload measurements
of that night, the last one through a listener that no longer exists. The Drive plugin's Pod used DNS and the API
server. Nothing else private was used, by either namespace. The window was a night and the first hour of a working
day.

**Baseline.** Before any policy, the canary failed in both namespaces, as it must: a Pod connected to all 25
targets, and the LAN router answered its DNS query.

**Probe targets** (each connected from a Pod in the baseline): `10.66.0.4:5432`, `:2086`, `:443` and `:22`;
`10.66.0.3:6443`, `:10250` and `:30500`; `192.168.1.11:6443` and `:10250`; `10.43.0.1:443`; `10.66.0.1:22`;
`10.66.0.2:22` and `:9100`; `192.168.1.12:22`, `:3300` and `:6789`; `192.168.1.1:80`, `:443` and `:53`;
`192.168.1.254:80` and `:443`; and ports 22 and 80 of two addresses of the blocked list. In `orbit-drive-system`
the two API server targets are reached on purpose and are not among the refused 23.

**From a real runner Pod**, six minutes after the apply: a session ran a turn, `https://github.com` and
`https://orbitd.io/healthz` answered 200, thirteen of the targets above were refused, both RGW addresses connected,
and the Drive was mounted and connected. Every running runner kept its link connection through the apply.

To check again, after every upgrade or restart of k3s and after any change to a policy (the image is the
`orbit-sandbox-base` of the running release, by digest):

```sh
deploy/managed-runner/network/verify.sh --namespace orbit-cloud --image <registry>/orbit-sandbox-base@sha256:<digest> \
  --refused 10.66.0.4:5432,10.66.0.4:2086,10.66.0.2:6443,10.66.0.3:10250,10.43.0.1:443,10.66.0.1:22,10.66.0.2:22,192.168.1.12:6789,192.168.1.1:80,192.168.1.254:80
```

To remove one: `kubectl -n orbit-cloud delete networkpolicy runner-egress`, or
`kubectl -n orbit-drive-system delete networkpolicy drive-csi-egress`. It takes effect at once.

**Checked again 2026-12-05 14:56** (read-only, from `orbit-ws03`): both policies unchanged since the apply. The
canary refused 20 targets in `orbit-cloud` and 18 in `orbit-drive-system`, each open from the node, among them the
gateway's internal listener `10.66.0.4:443` (D2), which runner Pods reach only once D3 adds its own exception rule.
DNS answered and `1.1.1.1:443` was reached, and a runner-image Pod reached both RGW exceptions (and, in
`orbit-drive-system`, `192.168.1.11:6443`). Four runners were running with no restarts, the Drive was connected,
and the Drive plugin's log of the last 24 hours had no `secret`, `forbidden`, `timeout` or `refused` line.

**Not established:** nothing runs the canary on a schedule, and the inventory did not cover a whole working day.
A session that needs another private address is refused it until the owner names an exception.

### The internal route (2026-12-05)

Runner Pods and the Drive plugin now reach orbit-prod over the overlay, through the gateway's internal listener
`10.66.0.4:443`, instead of through the CDN. The owner chose this on 2026-12-04 whatever the speed difference; how
it works is in [An internal route for managed runners on Kubernetes](self-hosting.md#an-internal-route-for-managed-runners-on-kubernetes).
Times in UTC:

| When | What |
| --- | --- |
| 15:35 | Both policies gained one rule, `10.66.0.4/32` TCP 443 (annotation `orbit.dev/internal-route`). The canary then refused 19 targets in `orbit-cloud` and 17 in `orbit-drive-system`, and reached `10.66.0.4:443`. |
| 15:48 | `runner.hostAliases` set in the production profile: `orbitd.io` and `c1.link.orbitd.io` to `10.66.0.4`. |
| 15:50 | Release `2d43d85cb7` deployed (apiservers handed over without a gap). The internal listener started serving the link host and proxying it to the link gateway. |
| 15:52 | The Drive plugin's DaemonSet got the same host entries; its Pod was replaced by hand (OnDelete) and adopted the 4 mounted drives. |
| 16:05 | The owner's runner, put to sleep and woken, started in the first aliased runner Pod. |

**The link (branch B, as amended after D2).** D2 had already given the link gateway the public address alone, so
the internal listener's `443` belongs to nginx. A second server block there answers the link host and proxies it to
the link gateway over TLS ([gateway/internal-listener](../gateway/internal-listener/README.md#the-runner-link)).
The link gateway was not restarted. It sees these connections as coming from nginx's container address.

**Measured** from the owner's runner Pod, 1 GiB of random data each, the same Pod size and node:

| | Before (CDN) | After (internal) |
| --- | --- | --- |
| `orbit drive put` | 63.40 s (16.9 MB/s) | 53.15 s (20.2 MB/s) |
| `cp` into `~/Drive` then `sync` | 51.21 s (21.0 MB/s) | 26.98 s (39.8 MB/s) |

**Checked from that Pod:** both names resolve to `10.66.0.4` and answer with a verified certificate (web 200, link
426 to a plain request). `10.66.0.4:5432`, `:2086` and `:22`, `10.66.0.3:6443` and `:10250`, `10.66.0.1:22`,
`192.168.1.12:6789` and `192.168.1.1:80` are refused. The gateway's access log showed the runner's API calls,
the Drive's chunk uploads, a key-gateway turn (`POST /api/gw/codex/responses`) and a sandbox exec WebSocket (101)
arriving from `10.66.0.3`. The region check answered `unknown` to a request carrying forged `CF-IPCountry` and
`X-Forwarded-For` headers, and the runner kept its last decided region, as O2 decided.

**Not yet moved:** runner Pods started before 15:48 keep the CDN route until their next start.

### The API server's next address (2026-12-21)

The k3s server is to move from `.3` to `hpc`. At 15:56 UTC the API server rule of `drive-csi-egress` gained
`192.168.1.12/32` and `10.66.0.2/32` on TCP 6443, beside `192.168.1.11/32` (annotation `orbit.dev/api-server-move`),
applied from `orbit-ws03` with a manifest made from the live policy. `192.168.1.11/32` stays until the cleanup after
the move. No other NetworkPolicy in the cluster names an API server address. The Drive plugin's Pods kept their
containers, and both nodes' rule sets hold the three addresses. Nothing listened on 6443 at the new addresses yet,
so a connection to them was not proven. The rule still has `192.168.1.11/32` on 2026-12-26, though nothing listens
there any more.

### Production uses HPC's address (2026-12-26)

With the owner's approval, production's manager and sandbox manager have used `https://10.66.0.2:6443`, the k3s server
on `hpc` over WireGuard, since 01:33 UTC. Four values changed together, because the apiserver refuses a kubeconfig whose
`server` is not the profile's `apiServer`: `kubernetes.apiServer` and `sandbox.context.apiServer` in `profile.json`, and
the `server` of `kubeconfig-orbit-ws03.json` and `kubeconfig-orbit-ws03-sandbox.json`. The release stayed `36b768d316`:
only the apiserver was recreated (`docker compose up -d --wait --no-deps --no-build --force-recreate apiserver`), which
answered 502 for about 24 s. No Prometheus target changed: none names the API server.

There is no way back to `https://10.66.0.3:6443`: the forward that answered there is gone (next section), and it led to
the same server. If the four values ever change again, edit them in place. Do not copy the whole
`profile.json.bak-20261226T013306Z-before-hpc-api` back: every later release writes the hosted runners' image into the
live profile, and the copy would undo that. `2e8add6130`, deployed at 02:29 UTC, did so and kept the new address.

### The forward on `.3`, removed (2026-12-26)

From the move on 2026-12-23, a systemd socket proxy on `.3` (`k3s-api-forward.socket`) passed `10.66.0.3:6443` and
`192.168.1.11:6443` on to `192.168.1.12:6443`, so that clients of the old address kept working. With the owner's
approval it was stopped, disabled and deleted at 04:06 UTC, once production no longer used it. Its last two clients,
CoreDNS and metrics-server, reconnected straight to `192.168.1.12:6443` without a restart, and repeated DNS lookups from
a Pod on each node never failed. At 04:17 UTC the seven rules for port 6443 left `.3`'s firewall, live and in its script.

What was changed is kept on `.3` in `/root/k3s-forward-removal-20261226/` (root only), with the commands that put each
piece back in `RESTORE.md`. Setting the forward up again would help a client that still has the old address. It would
not help when HPC is down.

## Monitoring (2026-12-03)

Production's Prometheus on `10.66.0.4` watches this cluster ([self-hosting, Kubernetes](self-hosting.md#kubernetes))
from the release that carries the three scrape jobs, once the two targets files below exist.
The owner approved installing the two components; they were applied from workspace `orbit-ws03` with
`kubectl apply -f deploy/monitoring/k8s/`, into a new namespace, `orbit-monitoring`. Nothing else on the node changed:
no k3s file, no restart, no other namespace.

| Piece | Actual |
| --- | --- |
| kube-state-metrics | Deployment `kube-state-metrics`, v2.20.0, `registry.k8s.io/kube-state-metrics/kube-state-metrics@sha256:42cfe372…fc5b`; `--resources=nodes,persistentvolumeclaims,pods,resourcequotas`; ClusterRole `orbit-kube-state-metrics`, list and watch on those four; NodePort **30808** |
| Kubelet metrics proxy | Deployment `kubelet-metrics`, Caddy 2.11.9, `docker.io/library/caddy@sha256:003a9780…36f0`; forwards `GET /metrics` and `GET /metrics/resource` to `https://192.168.1.11:10250` with its own ServiceAccount token, checking the kubelet's certificate (issued by the k3s server CA for `workstation`); ClusterRole `orbit-kubelet-metrics`, get on `nodes/metrics`; NodePort **30910** |
| Reach | Both NodePorts answer on `10.66.0.3` (WireGuard) and on no other address of the node: `kube-proxy-arg: nodeport-addresses=10.66.0.3/32`. Plain HTTP, no password |
| Images | Pulled from upstream by digest. The same digests are also in the registry as `kube-state-metrics/kube-state-metrics:v2.20.0` and `library/caddy:2.11.9-alpine`, at `10.66.0.1:5000` and at `10.66.0.3:30500` |
| Scrape cost | The kubelet's `/metrics` is 7.2 MB (k3s serves the API server's metrics there too), 0.3 MB compressed. Prometheus reads it once a minute and keeps the 54 `kubelet_volume_stats_*` series; `/metrics/resource` is about 200 series every 15 seconds |

No token for the cluster is on `10.66.0.4`: the proxy adds its own inside the cluster, and Prometheus asks it without
one. The two files Prometheus finds the cluster through, on `10.66.0.4` under `/root/orbit`, both mode 644:

`data/monitoring/targets/kube-state-metrics/k3s.yml`

```yaml
- targets:
    - 10.66.0.3:30808
  labels:
    cluster: orbit-ws03
```

`data/monitoring/targets/kubelet/k3s.yml`

```yaml
- targets:
    - 10.66.0.3:30910
  labels:
    cluster: orbit-ws03
```

The alerts are in [self-hosting, Alerts](self-hosting.md#alerts). "Pod restarting repeatedly" watches every namespace
whose name starts with `orbit-`: the runners, the sandboxes, the Drive and documents CSI, the registry, the Postgres
standby and `orbit-monitoring` itself. The others watch the whole cluster, qBittorrent and Ceph-CSI included. A
sleeping runner's volume is not mounted, so the kubelet has no figure for it and "Volume claim over 85%" cannot see
it until the runner wakes. A sandbox volume is 10 GiB, always under the 10 GiB floor, so it alerts at 85% full.

To have the node pull these two images from the WireGuard registry instead of upstream, use `10.66.0.3:30500` in the
manifests' `image:` lines: the node's `registries.yaml` lists it.

To remove it: `kubectl delete -f deploy/monitoring/k8s/`, and delete the two targets files on `10.66.0.4`.

Checked on 2026-12-03, before any release carried the jobs:

- Both Deployments rolled out in 9 seconds with 0 restarts. Every other Pod of the cluster had the same UID, start
  time and restart counts before and after: the five runners, the Drive and documents CSI, the registry, the
  Postgres standby, Ceph-CSI, `kube-system` and qBittorrent.
- From the node, the two NodePorts answered 200 on `10.66.0.3` and nothing on `192.168.1.11`, `192.168.1.240` and
  `127.0.0.1`; from another machine of the LAN, nothing on `192.168.1.11`. The proxy answered 404 to
  `/metrics/cadvisor`, `/pods`, `/stats/summary`, `/logs/`, `/configz` and to a POST.
- A Prometheus and a Grafana started from the repository's own files on another WireGuard machine scraped the three
  jobs. All 16 panels of the `Kubernetes` dashboard had data and all 7 rules evaluated.
- A throwaway Pod that exits at once, in a throwaway namespace `orbit-alert-test`, raised "Pod restarting repeatedly"
  5 minutes after the rule first saw it, with the rules as shipped. Between restarts the kubelet reported the
  container now as `terminated`, now as waiting in `CrashLoopBackOff`; the rule reads both. The namespace was deleted
  afterwards.

## Preview domain (`PREVIEW_DOMAIN`, 2026-12-23)

Provisioned for Orbit Cloud preview URLs and hosted services (`docs/cloud-services-design.md`, O1 and C3):

- **Domain:** `orbitd.app` (dedicated registrable domain, separate from `orbitd.io`)
- **Cloudflare zone:** Active (Free plan, same account as `orbitd.io`)
- **DNS record:** Proxied `A *.orbitd.app -> 46.250.234.74` (`orbit-prod` public IP, automatic TTL, record ID `1776b1d69749054ded0b487b02b86c69`); bare `orbitd.app` has no record
- **SSL/TLS mode:** `Full (strict)`
- **Universal SSL:** Active for `orbitd.app` and `*.orbitd.app` (Let's Encrypt)
- **Origin TLS note:** `*.orbitd.app` returns HTTP 525 until `orbit-prod` serves a `*.orbitd.app` origin certificate and routes preview traffic to the preview listener (P5).

### Preview cluster kit on `.3` (2026-12-24, with the owner's approval)

Applied in P7b (`deploy/managed-runner/preview/`, [sandbox-operations.md](sandbox-operations.md#sandbox-previews)) after
owner confirmation (`01a2a624-3c53-71ff-9b0f-d1dfc8f5d40f`, 05:25Z). No k3s restart was needed; `sandbox-egress`,
`orbit-cloud`, and `orbit-prod`'s live `profile.json` were not modified. Note that k3s's control plane now runs on `hpc`
(`192.168.1.12`) while `workstation` (`192.168.1.11` / WireGuard `10.66.0.3`, `nodeport-addresses=10.66.0.3/32`) is a
k3s agent node, so `orbit-preview-edge` is pinned to `workstation`. `kubectl` on `.3` needs no `--server`: since
2026-12-26 its kubeconfig names `https://10.66.0.2:6443`.

- **Published images** (built from `bd502f904bf772402430cef252afa56eed64cfe9`, scratch-only contents verified):
  - `orbit-preview-edge`: `10.66.0.3:30500/orbit-preview-edge:p7b-bd502f904b` (`10.66.0.3:30500/orbit-preview-edge@sha256:264c8b69dcf42adf834c77e80c17d06c45c9fbd25ad3556ae59639e6dba9a096`, 7.59 MB, `/orbit-preview-edge` only).
  - `orbit-sandbox-base`: `10.66.0.3:30500/orbit-sandbox-base:p7b-bd502f904b` (`10.66.0.3:30500/orbit-sandbox-base@sha256:8e447bbb3bbf14c63a13b3388e4e15e0a778faea19f59047876983e6b293e1c2`, 8.70 MB, `/.orbit/init` only — includes `:7421` mTLS forwarder and both preview canary probes). Pre-pulled on `workstation` and verified fresh-pulling on `hpc`.
- **Cluster objects in `orbit-cloud-ingress`** (each checked with `--dry-run=server` before `apply`):
  - Namespace `orbit-cloud-ingress` (Pod Security `restricted`).
  - Secret `orbit-preview-edge-keys` (`hmac.key` 64 lowercase hex chars + `ed25519.key` PKCS#8 PEM, mounted `0400`, never committed or logged).
  - NetworkPolicy `orbit-preview-edge-lockdown`: ingress TCP `8080` from `10.66.0.4/32` only; egress TCP `7421` to `orbit-cloud-sandboxes` Pods labelled `orbit.dev/sandbox-pod=run` only.
  - Deployment `orbit-preview-edge`: 1 replica pinned to `workstation` (`orbit-preview-edge-b477b4869-4tkvp`, Ready `1/1`, 0 restarts), `uid 10001`, `readOnlyRootFilesystem: true`, `capabilities.drop: ["ALL"]`, `automountServiceAccountToken: false`, `--pod-cidr=10.42.0.0/16`, `--allowed-namespaces=orbit-cloud-sandboxes`. Startup log confirmed `version=bd502f904bf772402430cef252afa56eed64cfe9` and `edgePubKeyHex=167962db53579cf00432a231834bb7794ee0a27402959032d967362b6e22a4db`.
  - Service `orbit-preview-edge`: `NodePort` `30742` (`externalTrafficPolicy: Local` on `10.66.0.3`).
- **Existing RBAC and admission webhook confirmed present:**
  - `Role` and `RoleBinding` `orbit-cloud-sandboxes/orbit-sandbox-manager-mount-peer` (`networkpolicies` `get/list/create/delete`).
  - `ValidatingWebhookConfiguration` `orbit-cloud-sandbox-network-policy` (`failurePolicy: Fail`, `https://orbitd.io/api/managed-runner/admission`, `matchConditions` for `system:serviceaccount:orbit-cloud-sandboxes:orbit-sandbox-manager`).
- **Rendered `sandbox.preview` profile snippet for P7c** (saved mode `0600` on `.3` at `/root/orbit-preview-profile-snippet.json`; delete once merged into `orbit-prod`'s `profile.json`, `hmacKey` omitted here):
  ```json
  {
    "domain": "orbitd.app",
    "edgeNamespace": "orbit-cloud-ingress",
    "hmacKey": "<redacted; 64 lowercase hex digits in /root/orbit-preview-profile-snippet.json>",
    "edgePublicKey": "167962db53579cf00432a231834bb7794ee0a27402959032d967362b6e22a4db"
  }
  ```
- **Verified (2026-12-24):**
  - **k3s lab acceptance (30/30 PASS, 0 FAIL, scratch namespaces deleted):** with the real `bd502f904b` binaries under a verbatim copy of `sandbox-egress`, gVisor canary exited `0` (`validMtlsReached: true`, `wrongKeyRefused: true`); HTTP GET/POST (`200`), unbuffered SSE (8 events, 0–2 ms delivery lag), WebSocket (`101` + 3 echo frames), and `lastIngressAt.owner` succeeded through `orbit-preview-edge` using hex-decoded `hmac.key`; missing/bad/expired/wrong-CIDR/wrong-namespace/ASCII-of-hex headers all returned `403`; with the route open, all 13 `sandboxProbeTargets`, `10.43.0.10:53` (TCP & UDP), and edge `:8080` were refused (3/3 attempts each, each verified open from the host) while `1.1.1.1:443` succeeded; right-key + edge-label peer succeeded (`54/54`), wrong-key + edge-label peer was refused (`55/55`, `tls: bad certificate`), unlabelled Pod and cross-namespace labelled Pod with valid key were refused (`17/17` each, TCP `connection refused`); `ctl unexpose` reported `closedConnections: 1`, dropped an active SSE stream in 65 ms, and returned `503` + `Retry-After: 2` on subsequent requests.
  - **Live `.3` & `orbit-prod` checks after apply:** from `orbit-prod` (`10.66.0.4/24` on `wg1`), `curl http://10.66.0.3:30742/` reached `orbit-preview-edge` and returned `403 Forbidden` (`invalid preview target`); `192.168.1.11:30742` refused connections; bare/forged/expired/wrong-CIDR/wrong-namespace/ASCII-of-hex requests returned `403` with matching edge log reasons (`MISSING`, `SIGNATURE`, `EXPIRED`, `CIDR`, `NAMESPACE`), while a validly signed hex-decoded request returned `503` (`Retry-After: 2`); gVisor canary Pods from the published `orbit-sandbox-base@sha256:8e447bbb…` exited `Succeeded` (0) on **both** `workstation` and `hpc` with `validMtlsReached: true`, `wrongKeyRefused: true`, and all 14 targets refused; `--dry-run=server` as `orbit-sandbox-manager` was refused by `networkpolicies.sandboxes.orbit.dev` for deleting `sandbox-egress`, creating forged `expose-00000000-0000-0000-0000-000000000001`, and creating `allow-all` (note: production `orbitd.io` currently runs the pre-P4a apiserver returning `NOT_A_MOUNT_PEER_POLICY`; re-verify forged-`expose` refusal against the P4a rule during P7c after deploying the release); `orbit-cloud-sandboxes/sandbox-egress` remained byte-identical before and after (spec SHA-256 `4b744ac09a2eb9bc22bb5547127ddd2509f82458dea00c58325637711140d17a`, uid `a373730d-2c08-46b5-aa0d-2474859a7bd3`, resourceVersion `2699407`).
  - **Operational note:** `orbit-cloud-sandboxes` PVC quota currently stands at `100/100` PVCs (and `/` on `workstation` at 86% / 129 GiB free); free stopped sandbox PVCs or raise the PVC quota before P7c creates a new sandbox if none is woken.

### Production gateway rollout & Phase 1 live verification (`orbit-prod`, 2026-12-24)

Rolled out in P7c after owner approvals (`35K5swPWnw2ODFInjnsJx` for Cloudflare Tunnel ingress + rollout, `01a2a6b4-c0b8-770d-969f-e73372ff76f2` for tunnel route + DNS CNAME, `01a2a794-4b69-7725-9293-e2cf4c59278e` for `--stop-then-start` on migration `2424_public_preview_controls`):

- **Release deployed (`orbit-ws03` → `orbit-prod`):** `df4356651d0c75a72fa0e62d042d629fe62fc580` (previous/rollback target `04ba2e406a0fef96444190ef86594fd33e5ae4fd`), deployed with `--stop-then-start`; `https://orbitd.io/api/health` returned `{"status":"ok"}`.
- **Cloudflare Tunnel & DNS (`orbitd.app`):** Added `*.orbitd.app -> http://gateway:80` to the remotely managed `orbit-cloudflared-1` tunnel (`0656b284-453a-4ae4-bbf5-236fb5c028a8`) and replaced `A *.orbitd.app -> 46.250.234.74` with a proxied `CNAME *.orbitd.app -> 0656b284-453a-4ae4-bbf5-236fb5c028a8.cfargotunnel.com` (terminating TLS at Cloudflare; `gateway` listens on `:80` without `server/listen.conf`).
- **Host configuration on `orbit-prod` (`/root/orbit`, outside git):**
  - Rendered `gateway/preview-listener/http/preview.conf` from `preview.conf.example` with `PREVIEW_DOMAIN=orbitd.app` and `10.66.0.3:30742` upstream; `docker exec orbit-gateway nginx -t` passed.
  - Added `./gateway/preview-listener:/etc/nginx/preview-listener:ro` under `services.gateway.volumes` and `ORBIT_MANAGED_RUNNER_PREVIEW_ENABLED: "${ORBIT_MANAGED_RUNNER_PREVIEW_ENABLED:-false}"` under `services.apiserver.environment` in `docker-compose.override.yml` (also added the `apiserver.environment` passthrough to `docker-compose.yml`).
  - Set `ORBIT_MANAGED_RUNNER_PREVIEW_ENABLED=true` and `PREVIEW_DOMAIN=orbitd.app` in `.env` (no secrets logged or committed).
  - Backed up `data/managed-runners/profile.json` to `profile.json.bak-before-p7c-preview`, merged `sandbox.preview` (`domain: "orbitd.app"`, `edgeNamespace: "orbit-cloud-ingress"`, `edgePublicKey`, and host-generated 64-hex `hmacKey`; deleted `/root/orbit-preview-profile-snippet.json` on `.3` after merge), and updated `sandbox.baseImage` from `10.66.0.3:30500/orbit-sandbox-base@sha256:6c88f933c1188f838d0c9b4e5eecf69b4f4714125d625971413c21808bb15ec8` to `10.66.0.3:30500/orbit-sandbox-base@sha256:8e447bbb3bbf14c63a13b3388e4e15e0a778faea19f59047876983e6b293e1c2`.
  - Confirmed `ManagedRunnerPreviewGateModule` initialized and `sandbox_deployment_setting.public_previews = false` initially.
- **Live Phase 1 acceptance (sandbox `3g5xbGdQJI4L8qZcWALb1m`, deleted after verification):**
  - **Vite dev server on `127.0.0.1:5173` + WS HMR:** Owner opened `https://p-5173-78e11fced5464626b1d5678b108cf6fa.orbitd.app/`, confirmed initial render (`HMR_INITIAL_V1`, `35KJXRZVkpt8k8u0tHwdi`) and live WebSocket HMR update (`HMR_UPDATED_V2`, `35KJZlR2VTqETyHMhsZ1n`).
  - **Cookie & `localStorage` isolation:** `/echo` upstream headers showed zero `cookie` header (Orbit session & `__Host-orbit_preview` stripped); `orbitd.io` `localStorage` was unreachable from `*.orbitd.app`.
  - **Unauthenticated `curl`:** Refused with `HTTP/2 401` (`bgj_ada24ba3e772`).
  - **Stopped sandbox interstitial:** Opening the URL while the sandbox was `STOPPED` rendered the `This preview is stopped` interstitial (`35KJWDKDFcM0SNR93fvoI`).
  - **Public previews (toggled on temporarily, then off):** Auto-mode `--public` request kept `visibility: "owner"` with `pendingPublicApproval: true` and filed `PUBLIC_PREVIEW` card `01a2a8b1-fda3-7525-9b4c-9d1115856e6e`; after approval, webhook `POST /webhook` returned `HTTP/2 200` (`bgj_02ae1ba26322`), browser `GET` (`Accept: text/html`) showed `/.orbit/public-warning` (`bgj_35cd06c37619`, `X-Robots-Tag: noindex, nofollow, noarchive`), and `sandbox unexpose` revoked the route to `HTTP/2 404` in **0.59 s** (`bgj_cb28fc010583`).
  - **Long-lived SSE & idle cutoff:** Held SSE stream with 15 s heartbeats for **315 s** (>5 min, `n=1..21`, `bgj_2cdc1d375bad`); un-pinged idle SSE behind Cloudflare closed at **125.5 s** (`rc=92`, `bgj_0651cddeb24e`).
  - **P4a admission webhook re-verified on `.3`:** `kubectl create --dry-run=server` as `orbit-sandbox-manager` on `expose-78e11fce-d546-4626-b1d5-678b108cf6fa` was refused by `networkpolicies.sandboxes.orbit.dev` (`NOT_OWNED_BY_THE_RUN_POD`); `apply --dry-run=server` was refused by RBAC (`cannot patch resource "networkpolicies"`); `sandbox-egress` remained unchanged (`uid: a373730d-2c08-46b5-aa0d-2474859a7bd3`, `resourceVersion: 2699407`).
  - **Gap noted:** Second-account `404` was not re-tested live in a second browser account (no second-account credentials in this session; covered by `preview-auth.pg.spec.ts`).

### Hosted services cluster kit, production enablement, and Phase 2 live verification (2026-12-26 to 2026-12-27)

Rolled out in S5b after owner rulings `35KKCstJHYJAMtNNGrUcq` (O3: max `3` services/account, `service-budget` quota, `ADMIN_AND_ALLOWLIST`) and `35LU3olPk1FWMDLM10h2s` (Option 0: approve cluster + production rollout, raise `sandbox-budget` PVCs `100 -> 120`, update the 2 stale API probe targets to `hpc:6443`, keep `ORBIT_MANAGED_RUNNER_SERVICES_ALLOWLIST` empty for admins only):

- **Cluster kit on `.3`/`hpc` (`orbit-ws03` run `35LU77yEKXFAXCRaut9lz`, each manifest checked with `--dry-run=server`):**
  - Namespace `orbit-cloud-services` and NetworkPolicy `orbit-cloud-services/sandbox-egress` with `.spec` byte-identical to `orbit-cloud-sandboxes/sandbox-egress` (canonical `jq -S .spec | sha256sum`: `4b744ac09a2eb9bc22bb5547127ddd2509f82458dea00c58325637711140d17a`).
  - ResourceQuota `orbit-cloud-services/service-budget` (O3 values): `requests.cpu: 2`, `requests.memory: 12Gi`, `limits.memory: 12Gi`, `requests.ephemeral-storage: 16Gi`, `limits.ephemeral-storage: 16Gi`, `requests.storage: 128Gi`, `sandbox-data-xfs.storageclass.storage.k8s.io/requests.storage: 128Gi`, `pods: 16`, `persistentvolumeclaims: 32`.
  - RBAC `orbit-service-manager` (`ServiceAccount`, `Role`, `RoleBinding`, `ClusterRole`, `ClusterRoleBinding`) and long-lived token Secret `orbit-service-manager-token`; verified `can-i` (`create pods`/`networkpolicies`/`pods/exec` in `orbit-cloud-services`, `get runtimeclasses/gvisor`, `get storageclasses/sandbox-data-xfs`, `list volumeattachments` = `yes`; `get secrets` in `orbit-cloud-services`, `get pods` in `orbit-cloud` and `orbit-cloud-sandboxes` = `no`).
  - Installed mode-`0600` kubeconfig `/root/orbit/data/managed-runners/kubeconfig-orbit-ws03-services.json` on `orbit-prod` (`server: https://10.66.0.2:6443`, `context: orbit-ws03-service-manager`).
  - Applied three validating webhooks (`orbit-cloud-service-pods`, `orbit-cloud-service-exec`, `orbit-cloud-service-network-policy`, `failurePolicy: Fail`, `https://orbitd.io/api/managed-runner/admission`, no `caBundle`); verified fail-closed refusal (`NO_SERVICES`) before enabling services on production.
  - Extended `orbit-cloud-ingress`: re-applied `orbit-preview-edge-lockdown` to permit TCP `7421` egress to `orbit-cloud-services` run Pods (`orbit.dev/sandbox-pod=run`) and rolled `Deployment/orbit-preview-edge` to `--allowed-namespaces=orbit-cloud-sandboxes,orbit-cloud-services` (`orbit-preview-edge-6d9b65669d-7m99d` Ready on `workstation`, `automountServiceAccountToken: false`, 0 restarts).
  - Verified and pre-pulled `orbit-sandbox-base:0.2.4-beta.32` (`10.66.0.3:30500/orbit-sandbox-base@sha256:e4b8bc8bb6eaa693dd885a9ea6790a83e900dd6178f9b982b9e45f2167445bb4`, revision `2e6490968772e2fe7187c5072907f4131e4f9ba4`, label `org.orbit.sandbox-init.features="mount-direct,ingress-v1,service-v1"`) on `workstation`.
  - Patched `orbit-cloud-sandboxes/sandbox-budget` `persistentvolumeclaims` `100 -> 120` (backup at `/root/backups/sandbox-budget-before-s5b-20261226.json`); all other quota fields unchanged.
- **Production release and enablement (`orbit-ws03` `35LZiJ9mRDNQbZIBvXqqO` → `orbit-prod` `35LZsSVPMRtWvahWkrKx4`):**
  - Deployed `c1cbc4e172d9b05ca9afecb7dca18eff81c4942b` (including S5a `Settings → Services`, `Admin → Services`, and additive migration `2447_service_admin_settings`; rollback target `5c789dcc989d51508caea870e913fb4d7706adf0`) via two-stage handover without a gap; synced `/root/orbit` checkout on `orbit-prod` and verified `/dl` serves `v0.2.4-beta.32`.
  - Re-rendered `/root/orbit/gateway/preview-listener/http/preview.conf` from `preview.conf.example` (backup `/root/backups/preview.conf.bak-before-s5b-20261226`), adding `?authRequest=1` and `503` + `Retry-After` / `Cache-Control: no-store` for `not-ready`; `nginx -t` passed and gateway reloaded.
  - Backed up `profile.json` to `profile.json.bak-20261226T204613Z-before-s5b-services`, added `services.context` (`kubeconfig-orbit-ws03-services.json`, `https://10.66.0.2:6443`, `orbit-cloud-services`, `system:serviceaccount:orbit-cloud-services:orbit-service-manager`), updated `sandbox.baseImage` to `@sha256:e4b8bc8b…445bb4`, and replaced dead `.3:6443` entries in `sandbox.sandboxProbeTargets` with `192.168.1.12:6443` and `10.66.0.2:6443`; `parseManagedRunnerProfile` returned `ok`.
  - Backed up `.env` to `.env.bak-20261226T204613Z-before-s5b-services`, set `ORBIT_MANAGED_RUNNER_SERVICES_ENABLED=true` (keeping `ORBIT_MANAGED_RUNNER_SERVICES_ALLOWLIST` empty = admins only), and recreated `orbit-apiserver`; `https://orbitd.io/api/health` returned `{"status":"ok"}` and startup readiness logged `RuntimeClass gvisor is ready`, `StorageClass sandbox-data-xfs is ready`, and `the sandbox network is ready`.
- **Live Phase 2 smoke verification (`s5b-smoke`, service `5hgq01qoDr4nNiklWea8rA`, URL `https://p-8080-bb7032185a664a26b9bec76cc1e18520.orbitd.app`, deleted cleanly after verification):**
  - **Sandbox build → preview → `service_create` with write-only secret:** Built a Node.js HTTP server (`v1`) in sandbox `1CYD1ie1wQLmHwfckSdcdR`, exposed preview `https://p-8080-27823792a1724fb9ad4ff9616aa1a0ed.orbitd.app` (verified `HTTP/2 401` unauthenticated, `bgj_3c752016e4ba`), ran `service_create` (owner confirmation card) with `requiredSecrets: ["SMOKE_SECRET"]` and `service_secret_request` (`01a2b539-2b78-70bb-9376-7126a7ceee6a`). While `AWAITING_SECRETS`, the service URL returned `HTTP/2 503` with `retry-after: 5` (`bgj_3c752016e4ba`); after the owner entered the secret (`01:59:57Z`), release `35LhZrX3QbQiSTH1iWOvL` reached `RUNNING` at `02:01:59Z` (`bgj_416df448f4ea` observed `503 -> 401` at `02:02:02Z`).
  - **Survives creator session end and recovers unaided after `kubectl delete pod`:** Completed/ended creator session `35LZynbm0Xf7BeC1fz6Tj` (`sandbox-27823792-…-run` stopped `NotFound`, `bgj_16d3b6a59332`), while `svc-bb703218-…-run` (`uid e18f3b5f-…`) stayed `1/1 Running` (`hasSecret: true, secretLen: 35`). Deleted the Pod at `02:10:06Z` (`35Lhoeziblij3TzUiH7GK`); `ServiceSweep` recreated a new Pod (`uid 560dd768-…`, `Ready 1/1` at `02:10:49Z`, ~43 s unaided), updated `expose-bb703218-…` `ownerReferences` to `560dd768-…`, re-delivered `SMOKE_SECRET` in RAM, and `bgj_03393486cae9` recorded `401 -> 503 (retry-after: 5) at 02:10:11Z -> 401 at 02:10:52Z`.
  - **`service_deploy` recreate cutover under curl loop:** Deployed `v2` (`35LhuBuiNAf7nT3d7OB8J`) from sandbox `1CYD1ie1wQLmHwfckSdcdR` at `02:12:31Z`; `bgj_4790f7e4557a` recorded 103 consecutive `503` responses with `retry-after: 5` from `02:12:31Z` to `02:14:21Z` (~111 s) before returning to `401` at `02:14:22Z`, reusing single PVC `pvc-ceeac417-ac9f-4913-8a8d-f57e6680248a` on new Pod `34587902-…` (`{"version":"v2","pid":45,"hasSecret":true,"secretLen":35}`, `bgj_28f75a2cf766`).
  - **Write-only secret redaction & non-leakage:** Both `service_logs` and raw on-disk PVC inspection on `hpc` (`bgj_16d3b6a59332`, `orbit/service-logs/00000000000000000000.log`) showed `RAW=[REDACTED] B64=[REDACTED] HEX=[REDACTED]` across `APP_BOOT` (`v1`, recovery, `v2`) and `ON_DEMAND`; `kubectl get pod -o yaml` had `0` `SMOKE_SECRET` matches (`env` limited to `ORBIT_SANDBOX_PROBE_TARGETS`, no `envFrom`, no `Secret` volume); PVC rootfs grep matched only `/app/server.js`.
  - **Isolation, webhooks, and quota:** All 13 `sandboxProbeTargets` + `10.43.0.10:53` + edge Pod `10.42.0.65:8080` (`15/15`) were refused from inside the service Pod while `1.1.1.1:443` succeeded (`bgj_28f75a2cf766`, all 15 verified open from the unconfined host in `35Lhoeziblij3TzUiH7GK`); `exec.services.orbit.dev` refused `sh -c id` (`SERVICE_EXEC_REFUSED`) and `networkpolicies.services.orbit.dev` refused `sandbox-egress` deletion and `allow-all` creation (`NOT_AN_EXPOSE_POLICY`); `orbit-cloud-sandboxes/sandbox-egress` remained byte-identical (`uid a373730d-2c08-46b5-aa0d-2474859a7bd3`, `rv 2699407`, spec sha `4b744ac0…`); live `service-budget` showed `pods 1/16`, `persistentvolumeclaims 1/32`, `requests.cpu 125m/2`, `requests.memory 512Mi/12Gi`, `limits.memory 1Gi/12Gi`, `requests.storage 4Gi/128Gi`, `ephemeral-storage 1Gi/16Gi` (`bgj_16d3b6a59332`).
  - **Owner live UI confirmation & cleanup:** Owner confirmed `Settings → Services` usage and live owner-only browser access to `https://p-8080-bb7032185a664a26b9bec76cc1e18520.orbitd.app/` returning `v2` JSON (`01a2b547-c43f-7358-8ef0-151444e7dce7` at `03:14:34Z`). Purged smoke sandbox `1CYD1ie1wQLmHwfckSdcdR`, deleted `s5b-smoke` via owner-confirmed `service_delete` (`03:15:34Z`, `service_list: []`), and verified zero leftover Pods/PVCs/`expose-*` policies in `orbit-cloud-services` (`service-budget` `Used: 0`), `HTTP 404` on the deleted service URL, and matching `sandbox-egress` hashes in both namespaces (`bgj_32f74f72a2b3`).

### Hosted services quota raised (2026-12-29)

With the owner's approval, before hosted services opened to every account: `orbit-cloud-services/service-budget` went from the O3 values to
`requests.cpu` `6`, `requests.memory` `24Gi`, `limits.memory` `40Gi`, `requests.ephemeral-storage` and `limits.ephemeral-storage` `24Gi`, both
storage keys `512Gi`, `pods` `24` and `persistentvolumeclaims` `48` ([measurements](cloud-services-capacity-deploys-domains-plan.md)). No App ran
at the time. The object as it was is in `/root/backups/service-budget-before-raise-20261229.json` on `hpc`; to go back, patch its `.spec.hard`
in again. `sandbox-budget` is unchanged.

### The sandboxes' volume count and Pod count limits removed (2026-12-30)

The owner removed two keys from `orbit-cloud-sandboxes/sandbox-budget`: `persistentvolumeclaims` (120, full while storage stood
at 3424Gi of 10Ti) and `sandbox-data-xfs.storageclass.storage.k8s.io/requests.storage` (10Ti, the same figure as
`requests.storage`, since every claim there is of that class). The second had to go with the first: at 10Ti a refusal would have
named both storage keys, and `volumeShortfall` answers null to one it does not know, so no stopped sandbox would have been
deleted to make room. Checked with server-side dry runs of a claim: 8Gi is admitted, and 7Ti is refused naming
`requests.storage` alone. The object as it was is in
`/root/backups/sandbox-budget-before-drop-volume-count-20261230T011400Z.json` on `hpc`; to go back, patch its `.spec.hard` in again.

The owner then removed `pods` (8) too (backup `sandbox-budget-before-drop-pods-20261230T011557Z.json` beside it). In the 14 days
before, sandboxes queued for about 108 hours; for about 1.25 of them the Pods were all taken with CPU and memory no more than
75% used. Ephemeral storage, 40Gi with 1 to 2 GiB a Linux sandbox, bounds the number that run at once.

### The sandboxes' storage quota raised to 20Ti (2026-12-30)

The owner raised `requests.storage` of `sandbox-budget` from 10Ti to 20Ti (backup
`/root/backups/sandbox-budget-before-20ti-20261230T040716Z.json` on `hpc`). From 2026-12-17 on, 171 stopped sandboxes had been
deleted to make room after 3.7 to 9.6 days, not 30, some of them for the volume count removed the same day. About 1 TiB of new
volumes is asked for a day. The volumes are thin: 3520 GiB of them held about 482 GiB, and the Ceph pool `kubernetes` was 28% used
with 7.1 TiB to go.

## Rollback

The Docker profile, the owner's mapping row and the Docker volume are preserved. To roll back: delete the Kubernetes
mapping (and its Pod/PVC if it should stop), restore the Docker profile and the mapping row, restart the apiserver, and
turn the Docker channel host back on. The old Docker runner and workspace rows are still in the database. The old Docker
volume is intact; the tar is a second copy. The old runner image digest remains in containerd for a runner-image
rollback.

## Files and links

- [Kubernetes operations runbook](managed-runner-kubernetes-operations.md)
- [Design and data contract](managed-runner-design.md)
- [Session checkout storage design](session-checkout-storage-design.md)
- [Ceph-CSI XFS reflink patch](../deploy/managed-runner/csi-xfs-reflink/README.md)
- [Ceph RBD storage preparation](../deploy/managed-runner/storage/README.md)
- [Cluster monitoring manifests](../deploy/monitoring/k8s/kube-state-metrics.yaml)
