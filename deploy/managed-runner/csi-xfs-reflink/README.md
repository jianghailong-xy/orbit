# Ceph-CSI XFS reflink patch

The managed runner clones a session checkout from its workspace checkout with
`FICLONE` (`src/runner-go/clone_checkout.go`). That only works when the PVC's
filesystem has reflink: XFS with `reflink=1` or btrfs. The Kubernetes backend
uses XFS, but upstream Ceph-CSI always disables reflink while formatting an XFS
RBD volume:

```go
case xfsFilesystem:
    // always disable reflink
    // TODO: make enabling an option, see ceph/ceph-csi#1256
    if ns.xfsSupportsReflink() {
        args = append(args, "-m", "reflink=0")
    }
```

The hard-coded `-m reflink=0` is appended after the StorageClass `mkfsOptions`,
so a StorageClass cannot enable reflink itself: `-m reflink=1` and
`-m reflink=0` end up on one `mkfs.xfs` command and it fails with
`-m reflink option respecified`. Upstream issue
[ceph/ceph-csi#1256](https://github.com/ceph/ceph-csi/issues/1256) asks for a
StorageClass option; it is still open.

This directory holds a local patch that adds that option, so a StorageClass can
opt in without changing the behavior of any other volume.

## What the patch adds

A StorageClass parameter `reflink` for `fstype: xfs`:

| Value | `mkfs.xfs` arguments | Meaning |
| --- | --- | --- |
| empty or `disabled` | `-m reflink=0` when `mkfs.xfs` supports it | Upstream behavior, unchanged |
| `enabled` | `-m reflink=1` | Opt in; the node kernel must be able to mount reflink XFS |
| `auto` | nothing | Leave the `mkfs.xfs` default (`reflink=1` since xfsprogs 5.1) |

Anything else is refused with an error. A StorageClass whose `mkfsOptions`
already sets `reflink=` is also refused unless `reflink: auto` is set, so the
two cannot silently disagree. The patch adds `TestXfsReflinkArgs`; the default
(`empty`/`disabled`) is byte-for-byte the upstream behavior.

The patch is against Ceph-CSI **v3.18.2**, commit
`2ae061402d436cf742ada728229898ac30f2e633`.

## Build

Go 1.26.4 or later is required (`go.mod`), and a container runtime (Docker or
podman) for `make image-cephcsi`.

```sh
git clone --depth 1 --branch v3.18.2 https://github.com/ceph/ceph-csi.git
cd ceph-csi
git apply /path/to/deploy/managed-runner/csi-xfs-reflink/xfs-reflink.patch
git apply /path/to/deploy/managed-runner/csi-xfs-reflink/nbd-skip-cgroup-qos.patch

make image-cephcsi \
  CONTAINER_CMD=docker \
  CSI_IMAGE_NAME=<registry>/cephcsi \
  CSI_IMAGE_VERSION=xfs-reflink-v3.18.2

docker push <registry>/cephcsi:xfs-reflink-v3.18.2
docker inspect --format '{{index .RepoDigests 0}}' <registry>/cephcsi:xfs-reflink-v3.18.2
```

Pin the resulting `@sha256:…` digest. The patches only change the node plugin's
stage formatting and publish paths, but the same image serves both the controller and node plugin;
overriding both is harmless and keeps one digest for the release.

## Deploy

Override the Ceph-CSI image in the installed Helm release or operator image
set, pinned by digest. For example, with the chart installation used on `.3`
(chart `3.18.2`):

```sh
helm -n ceph-csi-rbd get values <release> > values.yaml
# set the nodeplugin/controller image repository, tag and digest to the built image
helm -n ceph-csi-rbd upgrade <release> <chart> -f values.yaml
```

Confirm the running nodeplugin uses it:

```sh
kubectl -n ceph-csi-rbd get pods -l app=ceph-csi-rbd-nodeplugin \
  -o jsonpath='{range .items[*]}{.metadata.name}{"\t"}{.status.containerStatuses[*].imageID}{"\n"}{end}'
```

## Deployment record: .3 (2026-11-16)

The production managed-runner environment on 10.66.0.3 runs this patch. The operator built and pinned it as follows:

- Ceph-CSI **v3.18.2** (chart **3.18.2**), patched; image `quay.io/cephcsi/cephcsi:xfs-reflink-v3.18.2`; Docker image
  ID `sha256:7a58e795…`, containerd manifest `sha256:97acea1c…`. The nodeplugin and provisioner containers both run
  the patched image.
- Helm release **revision 5**: `nodeplugin.plugin.image.tag=xfs-reflink-v3.18.2`, `imagePullPolicy: IfNotPresent`.
  A first upgrade from the git chart tree changed the chart label to `3-canary`; the operator re-packaged the same
  chart with `--version 3.18.2` and restored it. A future chart upgrade must apply this patch and set the values again.
- The image is **local to .3's containerd**, not in a registry. A node rebuild or an image GC needs it re-imported, or
  the archive pushed to a registry. Keep the image archive with the deployment records.
- The class is [runner-data-xfs](#storageclass). A scratch claim's `xfs_info` showed `reflink=1`, `rmapbt=1`,
  `crc=1`, `finobt=1`, `sparse=1`, `bigtime=1`, `inobtcount=1`, `nrext64=1`; a 64 MiB `cp --reflink=always` returned 0
  with no `statfs` growth; the mount carried `noatime,discard`.
- The first 100 GiB managed-runner PVC and the real-repository 32-checkout benchmark that proved the reflink saving are
  in [the deployment record](../../../docs/managed-runner-k3s-xfs-deployment.md).

## Deployment record: node hpc (2026-12-21)

The [second patch](#second-patch-no-cgroup-qos-lookup-for-rbd-nbd-volumes) runs on node `hpc` only. Node
`workstation` (.3) still runs the image from the record above.

- Image `quay.io/cephcsi/cephcsi:xfs-reflink-nbdqos-v3.18.2`: Docker image ID `sha256:bf11ab09…`, containerd manifest
  `sha256:ab435d4b…`, built from both patches. Its archive (sha256 `f425c2d9…`) is in `/root/csi-nbdqos-20261217/`
  on .3.
- The image was imported into hpc's containerd by hand; it is in no registry. The kubelet's image GC deleted it once
  while it was unused and the disk was over 85%. Both refs are pinned with
  `k3s ctr -n k8s.io images label <ref> io.cri-containerd.pinned=pinned` so that GC leaves them alone:
  - `quay.io/cephcsi/cephcsi:xfs-reflink-nbdqos-v3.18.2`
  - `sha256:bf11ab09bd29cf0a5970366054b1eb50a053c375755accfcb26343dcdfe1d5d2`
- Helm release `ceph-csi-rbd`, chart 3.18.2, both with `--reuse-values`:
  - **revision 8** set `nodeplugin.updateStrategy=OnDelete`; that was the only change to the manifest;
  - **revision 9** set `nodeplugin.plugin.image.tag=xfs-reflink-nbdqos-v3.18.2`; only the five cephcsi image lines
    changed.
  - Neither restarted a nodeplugin Pod. The provisioner Deployment rolled onto the patched image.
- The nodeplugin DaemonSet is now **OnDelete**: a template change restarts no Pod, and a Pod picks up the template only
  when it is deleted. hpc's plugin Pod was deleted gracefully (no `--force`) once hpc had been cordoned and no
  `rbd-nbd` volume was left on it. Its replacement runs the patched image.
- .3's plugin Pod was not touched and stays on the old image (`7a58e795…`) until it is next recreated. It then comes
  back on the patched image, which is also in .3's containerd. Treat that as the nodeplugin restart warned about
  below: first take every `rbd-nbd` volume off .3.
- Do not run a bare `helm rollback`: it puts `RollingUpdate` back and rolls every node's plugin. To roll back hpc,
  cordon hpc and wait until it has no `rbd-nbd` volume. Then `helm upgrade --reuse-values` with the old tag, keeping
  `OnDelete`, and delete only hpc's plugin Pod.

## Deployment record: 10-minute exit turned off (2026-12-31)

- Helm release `ceph-csi-rbd` **revision 10**, chart 3.18.2 with
  [the chart patch](#chart-patch-the-plugin-must-not-exit-on-a-slow-call), `--reuse-values` and
  `nodeplugin.featureGates=SlowGRPCRestart=false`. The only manifest change was that one argument.
- The DaemonSet stayed `OnDelete` and no Pod restarted. **Both plugin Pods still run without the flag**, so both nodes
  still have the 10-minute exit until each Pod is recreated with no `rbd-nbd` volume on its node.
- .3's plugin Pod was recreated during that day's recovery, before revision 10. It now runs the same image as hpc's.

## StorageClass

Only the managed runner's class opts in:

```yaml
apiVersion: storage.k8s.io/v1
kind: StorageClass
metadata:
  name: runner-data-xfs
provisioner: rbd.csi.ceph.com
parameters:
  clusterID: <fsid>
  pool: kubernetes
  imageFeatures: layering
  mounter: rbd-nbd
  csi.storage.k8s.io/fstype: xfs
  reflink: enabled
  # the usual provisioner/controller/node-stage secret parameters
mountOptions: ["noatime", "discard"]
reclaimPolicy: Retain
allowVolumeExpansion: true   # false until 2026-12-18: a resize to more cores grows a runner's volume
volumeBindingMode: Immediate
```

Do not set `mkfsOptions` for reflink; the `reflink` parameter owns that. Any
other XFS StorageClass keeps the default (`disabled`).

## Verify

On a freshly bound PVC and before it holds data:

```sh
xfs_info /home/orbit | grep -E 'reflink|rmapbt'
# reflink=1

cp --reflink=always /home/orbit/.probe /home/orbit/.probe.clone
stat -c '%b' /home/orbit/.probe /home/orbit/.probe.clone   # same blocks
```

Then a managed runner's start log must say
`checkouts: cloned: the filesystem of … can clone files`, and each session
checkout must log `checkout cloned: <n> files`.

The patch itself is checked without a cluster:

```sh
./verify.sh
```

It clones the pinned tag, applies the patch, checks `gofmt`, and runs
`go test ./internal/rbd -run '^TestXfsReflinkArgs$'`. The RBD package imports
`go-ceph`, so the test needs the Ceph client development headers
(`librados-dev`, `librbd-dev`) or the project's devel container; the script
stops with a clear message when they are missing.

## Second patch: no cgroup QoS lookup for rbd-nbd volumes

`nbd-skip-cgroup-qos.patch` applies on top of `xfs-reflink.patch`. It makes the node plugin's
`NodePublishVolume` return right after its bind mount for an `rbd-nbd` volume, instead of first
looking up cgroup QoS.

Without it, Ceph-CSI v3.18.2 runs that lookup on every publish of a volume whose PV has a
NodePublish secret. On `.3`, every `runner-data-xfs` and `sandbox-data-xfs` PV has one. The lookup:

1. opens a Ceph connection;
2. reads the volume's omap;
3. opens the RBD image four times, once for each `.rbd.csi.ceph.com/cgroup_qos_*` metadata key.

For an `rbd-nbd` volume it can only find those keys unset, because Ceph-CSI refuses cgroup QoS for
`rbd-nbd` (`cgroupQoSHandler.HasParams`). The kubelet starts the Pod sandbox only once every volume
is published, so the lookup's time is added to every runner wake.

On `.3`, on 2026-12-16/17, the nodeplugin logged 66 publishes:

- The bind mount took 3 ms to 1.3 s, usually under 25 ms.
- The QoS lookup took 0.04–26.5 s; it is slow when the HDD OSDs are loaded.
- On a production wake (task 35G19LNrXW2hudnXJ9xDT), it took 7.26 s of the 7.5 s between
  `MountDevice` and `RunPodSandbox`.

A PV's CSI source, its NodePublish secret included, cannot be changed after creation, and the
kubelet passes that secret on every publish. A StorageClass change would therefore not help the
existing volumes, so the change is made in the plugin.

`TestApplyCgroupQoSIfConfiguredSkipsNbd` checks both cases:

- an `rbd-nbd` volume returns before the credential lookup;
- a krbd volume still reaches it.

`verify.sh` applies both patches and runs both tests. Build the image as in [Build](#build),
applying `xfs-reflink.patch` and then `nbd-skip-cgroup-qos.patch`, and give it a new tag, for
example `xfs-reflink-nbdqos-v3.18.2`.

Deploying it upgrades the nodeplugin DaemonSet. That restarts the `csi-rbdplugin` container, and
with it the `rbd-nbd` processes of every mapped volume on the node. Plan that upgrade as you would
any nodeplugin restart on `.3`.

## Chart patch: the plugin must not exit on a slow call

Ceph-CSI v3.18.2 exits when any unary CSI call runs for 10 minutes (feature gate `SlowGRPCRestart`, on by default).
With `rbd-nbd` that exit disconnects every volume on the node, because their `rbd-nbd` processes run in the plugin
container. On 2026-12-31 an online ext4 grow of the GitLab volume passed 10 minutes on .3 and took all 13 volumes down.
The stuck `resize2fs` kept the container from stopping, so the volume healer could not run within the 300 s that
`rbd-nbd` keeps a device waiting (`--reattach-timeout`). A mount can reach the limit too: `NodeStageVolume` runs
`fsck` and the filesystem resize in the same call.

The chart has no value for the plugin's feature gates. `chart-feature-gates.patch` adds `nodeplugin.featureGates`:

```sh
git clone --depth 1 --branch v3.18.2 https://github.com/ceph/ceph-csi.git && cd ceph-csi
git apply /path/to/deploy/managed-runner/csi-xfs-reflink/chart-feature-gates.patch
helm package charts/ceph-csi-rbd --version 3.18.2 --app-version 3.18.2
helm -n ceph-csi-rbd upgrade ceph-csi-rbd ceph-csi-rbd-3.18.2.tgz --reuse-values \
  --set nodeplugin.featureGates=SlowGRPCRestart=false
```

- Add `--dry-run=server` first and compare with `helm get manifest`: the only change is one `--feature-gates` line.
- The DaemonSet is `OnDelete`, so the upgrade restarts nothing. **A node is protected only once its plugin Pod has been
  recreated**, which disconnects its volumes: take every `rbd-nbd` volume off the node first.
- Every later upgrade needs this patch as well. An unpatched chart ignores the value without an error.
- With the gate off, a call that is really stuck stays stuck and holds its own volume's lock until someone clears it.
- The gate removes this one trigger. A crash, an out-of-memory kill or an upgrade of the plugin still disconnects the
  node's volumes.

## Maintenance

- Re-apply the patch whenever Ceph-CSI is upgraded; check
  [issue #1256](https://github.com/ceph/ceph-csi/issues/1256) first. When a
  release supports a reflink StorageClass option, drop this patch and use the
  upstream parameter.
- The default path is unchanged, so a volume created before this patch keeps
  `reflink=0`; only new PVCs from a class with `reflink: enabled` get reflink.
- Reflink needs a kernel that can mount the feature: Linux 4.9 or later. The
  `.3` node runs 6.1, so it is fine. Do not use `reflink: enabled` for volumes
  that may move to an older node.
