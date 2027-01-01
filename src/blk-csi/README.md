# blk.orbit.dev

Linux CSI node plugin for the [VM runner contract](../../docs/cloud-runner-microvm-contract.md#2-the-inline-csi-volume-blkorbitdev).
It is a separate binary. Building it leaves the runner profile, runc Pod and deployment unchanged.

```sh
cd src/blk-csi
go test -race ./...
go vet ./...
CGO_ENABLED=0 go build -trimpath -o /tmp/orbit-blk-csi .
```

The only host bind is a **directory containing one Unix socket**. The driver has no staging,
attachment, block mapping, filesystem or expansion RPC. QSD opens RBD with librbd and exports
vhost-user-blk. The VM Pod must have no PVC source. It mounts the inline volume named `blk`
read-only at `/run/orbit-blk` in `vmm`. Neither guest init nor the launcher needs the key,
monitor addresses, a Ceph config file or a Ceph network route. The deployment must apply the
existing runner egress exclusions to the Pod, including passt. The storage driver cannot enforce
guest network policy.

`NodeUnpublishVolume` is idempotent: when a successful daemon-record list has no entry for
the volume, it returns success. A later successful publish prunes only records of generations
already judged stopped, so the missing record cannot refer to a live daemon. List failures
remain unavailable; an existing record with a different target remains permission denied.

## Deployment interface

The manifests and the runbook are in
[deploy/managed-runner/blk-csi](../../deploy/managed-runner/blk-csi/README.md).
The DaemonSet belongs in `orbit-blk-system`. Use the Drive CSI registrar pattern and the
[CSIDriver settings in §2](../../docs/cloud-runner-microvm-contract.md#2-the-inline-csi-volume-blkorbitdev).
Give the **plugin container only** the following access.

* Set `NODE_NAME` from `spec.nodeName` and use the projected ServiceAccount CA and rotating token.
  Grant `get` on Pods and PVCs in the managed namespace, `get` on PVs and Nodes, and
  `get,list,create,update,delete` on ConfigMaps in `orbit-blk-system` only. On multiple nodes,
  admission must bind each writer to its node. The manager only reads records.
* Use host PID visibility and the privileges needed to inspect all host processes, change
  socket ownership and publish a mount. Mount the kubelet directory at `/var/lib/kubelet`
  with bidirectional propagation, the registration socket directory at `/csi`, and a
  root-only host directory at `/var/lib/orbit-blk`. Use the default kubelet Pod path
  `/var/lib/kubelet/pods/<uid>/volumes/kubernetes.io~csi/blk/mount`.
* Include `systemctl`, `systemd-run`, `rbd` and `ceph` in the plugin image. Set
  `SYSTEMD_IGNORE_CHROOT=1`, as systemctl takes a container that sees the host's PIDs for a
  chroot. Put a file at `/usr/bin/qemu-storage-daemon`, as systemd-run looks for the program in
  the container before the host's systemd starts the host's. Expose the host
  system bus, `/run/systemd/private` and `/run/systemd/system` to these clients. Host systemd
  runs `/usr/bin/qemu-storage-daemon` with its RBD module. Use a librados version that
  supports the cluster's CephX key type. Verify a connection with the same libraries QSD
  loads, even when a newer CLI works. Require cgroup v2 with systemd IP
  filtering enabled and a kernel supporting open_tree, mount_setattr and move_mount. Mount the host's
  `/sys/fs/cgroup` read-only at `/host/sys/fs/cgroup` for the empty-cgroup stop observation.
  Treat the plugin and its control socket as node-root access.
* Install the dedicated raw base64 key at `/etc/orbit-blk/ceph-key` on the host, root 0600 in a
  root-only directory. Mount that directory read-only at the same path in the plugin.
  The host path matters because PID 1 loads the credential. A Secret mounted only inside
  the container is insufficient. No Secret read via the Kubernetes API is needed.
* Allow the plugin to reach the Kubernetes API and the Ceph deployment. Pass literal IP
  addresses for every monitor and OSD. The QSD unit denies all IPs except those addresses.
  The filter limits addresses, so other ports on an allowed host remain reachable.

Example arguments with documentation addresses and a scratch namespace:

```sh
orbit-blk-csi --endpoint=unix:///csi/csi.sock --managed-namespace=orbit-cloud \
  --rbd-driver=rbd.csi.ceph.com --cluster-id=lab --pool=kubernetes --rados-namespace=proof \
  --client=orbit-blk-proof --monitors=192.0.2.10,192.0.2.11 --osds=192.0.2.20
```

The four attributes, the live Pod and both sides of the PVC/PV binding must agree.
Pool fills use the pool UUID as `runner`, Pod `mr-pool-init-<uuid>` and claim
`mr-pool-<uuid>` with the existing `orbit.dev/volume-pool` label. Regular claims use
`mr-data-<uuid>` and the runner annotation. The PV supplies `volumeHandle` and
`volumeAttributes.{clusterID,pool,radosNamespace,imageName}`. An absent namespace means the
default namespace. Match the Ceph CSI cluster configuration and ensure namespaced PVs
identify their namespace. Avoid changing namespace settings on an existing cluster entry.

## Key scope and residual risk

Give this client only the monitor and OSD capabilities below. The storage administrator
creates the key, keeps it out of logs and transfers it privately to the node. Use a new
identity and inspect its caps before deployment. Never use the CSI provisioner or admin key.

```text
mon   profile rbd
osd   profile rbd pool=kubernetes namespace=proof
```

For the current layout use the explicit empty namespace
`osd 'profile rbd pool=kubernetes namespace=""'` and omit `--rados-namespace`.
Omitting the OSD namespace clause entirely would widen access to named namespaces.
See the [Ceph OSD capability matcher](https://github.com/ceph/ceph/blob/v20.2.0/src/osd/OSDCap.cc).
The RBD profile also grants some metadata reads outside the data scope.

**Risk 7 remains for co-located images.** A stolen key can read and modify every image in
the selected pool and namespace, including every tenant there. PV checks restrict the
plugin's choices. They cannot restrict someone using the key directly. Separate tenant
namespaces and identities would narrow that exposure. The [monitor profile](https://docs.ceph.com/en/latest/rbd/rbd-exclusive-locks/)
also permits adding clients to the OSD blocklist, a cluster-wide disruption risk.
The driver targets only a recorded dead client's address including its nonce.

## Stop proof and recovery

The generation reservation is an API create. Its UID also identifies the systemd service
during the gap before the daemon identity update. The ConfigMap records the kubelet volume ID
in `blk.orbit.dev/volume-id` and the runner in the `blk.orbit.dev/runner` label. After a
restart the plugin re-reads the record under host file locks on the image and unit name.

Startup is staged. QSD first runs with a QMP control socket in a separate root-only directory and no
block device or export. The plugin records the unit invocation, PID and start time with `rbdOpen:false`,
then records `rbdOpen:true` before sending `blockdev-add`. Only a successful add is followed by
`block-export-add`; after that, exactly one Ceph watcher and the unchanged unit identity are recorded
before the Pod gets the socket. If QSD rejects the add and `query-named-block-nodes` proves `vol0` absent,
the plugin restores `rbdOpen:false`. A transport failure, an existing node, or any later failure leaves
it true. Thus a plugin replacement before the identity write is still ambiguous, while later states have
a durable recovery decision.

A final judgement repeats the daemon identity in `stop.daemon` for comparison with `start.daemon`.
With `rbdOpen:false`, `STOPPED` uses proof `BEFORE_RBD_OPEN`: the unit is inactive, the recorded PID and
start time are gone, no process serves the image, and the unit cgroup is empty. No Ceph observation or
blocklist is needed: no export existed, so no client could have I/O in flight. With `rbdOpen:true`, proof
`NODE_AND_CEPH` additionally requires a fresh Ceph observation of no watcher, even when the client nonce
was never recorded. A start with no unit/PID identity remains `NOT_STOPPED` at
`incomplete daemon identity` and needs operator reconciliation under the
[replacement gate](../../docs/managed-runner-design.md#direct-attached-volumes-proof-that-the-old-storage-daemon-is-gone).
Legacy records with a full watcher and no `rbdOpen` or proof fields retain their original meaning.

After a clean node observation, a lingering recorded watch gets a 60-second blocklist
entry. If the watch already expired, the driver checks the image lock and breaks only
a single automatic lock at the recorded address after blocklisting that exact client.
Without a recorded watcher the plugin blocklists nothing and waits for Ceph's own timeout.
The next observation must see no holder. A blocklist entry alone never authorizes
replacement. Failed probes and other clients keep the record at NOT_STOPPED. A STOPPED
ConfigMap is immutable. A publish for a generation whose record is sealed answers `FailedPrecondition`,
"generation N's record is sealed; a new generation is needed", and touches neither the record nor the image:
the manager starts the next generation. The next published generation prunes earlier records.
The 30-second sweep also stops orphan units after a Pod disappears, moves or is replaced.
A deletion timestamp alone preserves the guest's shutdown grace period. A record already judged
NOT_STOPPED, by a failed publish's rollback or an unpublish, is judged again on every sweep and on
the kubelet's next publish for it, even while its Pod still exists. That Pod never got the socket.
The same proofs apply: once one holds, the record is sealed and the retried publish answers
`FailedPrecondition`; until then it stays NOT_STOPPED with its holders brought up to date. A record
never judged waits for its Pod to go, since its daemon may be serving that Pod.

## Growth, flushing and discard

The manager waits for the PV to grow between generations. Each publish opens the full
image without a size override. The guest sees the new capacity on boot and runs
`xfs_growfs /home/orbit` after mounting. There is no online resize in this driver.
The systemd configuration credential follows [the tested flush policy](../../docs/cloud-runner-microvm-flush.md).
Guest init still needs `virtio_blk.ignore_wce=1` and `init_on_alloc=1`.

**Finding 9** remains a QSD limitation. Keep `discard=unmap`. The spike's QSD 7.2
vhost-user-blk export cannot advertise a separate 4 MiB discard granularity. Changing
the logical sector size changes the guest disk ABI and cannot supply that hint.
Partial-object discards can leave zeroed objects, increasing object count and overstating
`rbd du`. See [the discard measurements](../../docs/cloud-runner-microvm-spike.md#discard-reaching-rbd).
Recheck when the exporter supports an independent discard alignment.

## Verification

`TestStopProof28` runs the [28 spike expectations](../../scripts/microvm-spike/stop-proof/probe.sh)
against the CSI handlers with a local Kubernetes HTTP fixture. `TestFailedStartRelease`,
`TestReplacementDuringStart` and the record/gate cases cover failed opens and plugin replacement.
By default systemd, host processes and Ceph are simulated. `TestQMPFileBacked` runs the installed QSD
against a temporary file, proving a rejected open has no node, a later open succeeds, and an existing
node is never mistaken for that failure. The separate `TestCSIEndpoint` uses the Unix gRPC socket.
The systemd syntax test starts no service. None of these is live Ceph isolation evidence.

For the owner-approved test only, see [the scratch run](../../scripts/microvm-spike/stop-proof/csi.sh).
The test binary uses the same handlers, host process checks, QSD, blocklist, lock and bind code.
It redirects the bind target to a private scratch directory and retains fixture Pod, PVC,
PV and ConfigMap objects. On HPC, Cloud Hypervisor runs as uid and gid 10001 with no
capabilities and connects to that exact socket. The VM boots without a virtual NIC or
network route. This checks storage in isolation. Deployment still needs a separate check of
kubelet, RBAC and guest egress in the real runner Pod.

On HPC, use the kernel and small guest root built by the [flush rig](../../docs/cloud-runner-microvm-flush.md#how-to-run-it-again)
and its pinned Cloud Hypervisor v54.1 release binary. The build directory contains
`kernel/vmlinux`, `rootfs/rootfs.erofs`, its checksum and `ch-v54.1/cloud-hypervisor-static`.
The local Ceph v20.2.5 container supplies the CLI with just the scratch key. HPC's
installed librados 18 returned EINVAL for that key. The harness bind-mounts a private
copy of the container's v20 client libraries read-only into the transient QSD unit.
The host packages stay unchanged.
Verify the spike's monitor and OSD addresses and the guest refusal probe's endpoint list
are still current before interpreting results. With the owner's approval for this run,
run these from the repository root. Use the suffix printed by setup. Always tear down
after the run, including on failure, then cite a separate check job.

```sh
scripts/microvm-spike/stop-proof/csi.sh setup
scripts/microvm-spike/stop-proof/csi.sh run "$PRINTED_SUFFIX" "$BUILD_DIR"
scripts/microvm-spike/stop-proof/csi.sh teardown "$PRINTED_SUFFIX"
scripts/microvm-spike/stop-proof/csi.sh check "$PRINTED_SUFFIX"
```

The wrapper creates a new namespace and restricted identity, grows the scratch image
from 1 to 10 GiB before generation 2 and checks host mappings and guest access while it
runs. The guest formats that disk at its new size. Growing an existing XFS filesystem
belongs to guest init. A second librbd client on HPC exercises the watcher-only refusal.
The final check asks the node and Ceph independently. A missing answer fails the check.
