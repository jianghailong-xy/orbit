# Ceph volumes on k3s: grow one, and recover a node whose volumes all disconnected

For every volume on the k3s nodes `hpc` and `workstation` (`.3`) that Ceph-CSI maps with `rbd-nbd`: GitLab, the image
registry, the PostgreSQL standby, qBittorrent, the Cloud runners, sandboxes and hosted services.

On 2026-12-31 the GitLab volume (ext4, class `ceph-rbd`) was grown from 100 GiB to 1 TiB while GitLab ran. The grow
passed 10 minutes, the Ceph-CSI plugin on `.3` exited, and all 13 volumes on that node disconnected. The recovery
commands below are the ones that worked that day, without a reboot. What was not run is marked **Not verified**.

- [Why one slow call takes a whole node down](#why-one-slow-call-takes-a-whole-node-down)
- [Grow a volume](#grow-a-volume)
- [Work on a filesystem outside the plugin](#work-on-a-filesystem-outside-the-plugin)
- [Recover a node whose volumes all disconnected](#recover-a-node-whose-volumes-all-disconnected)

## Why one slow call takes a whole node down

- Every `rbd-nbd` process of a node runs inside the `csi-rbdplugin` container of that node's `ceph-csi-rbd-nodeplugin`
  Pod. When that container ends, for any reason, every volume on the node loses its device.
- Ceph-CSI v3.18.2 ends that container itself when **any** unary CSI call runs for 10 minutes (feature gate
  `SlowGRPCRestart`, on by default).
- Two calls do filesystem work and can take that long:
  - `NodeExpandVolume` runs `resize2fs` on a mounted volume;
  - `NodeStageVolume`, the mount when a Pod starts, runs `fsck` and then the resize, both in the one call.

So while the gate is on, both must finish in under 10 minutes. Whether it is off on a node is read from the
**running** Pod, not from the DaemonSet: the DaemonSet is `OnDelete`, so a Pod keeps its old arguments until it is
recreated.

```bash
kubectl -n ceph-csi-rbd get pod -l app=ceph-csi-rbd -o json | python3 -c '
import json,sys
for p in json.load(sys.stdin)["items"]:
  for c in p["spec"]["containers"]:
    if c["name"]=="csi-rbdplugin" and "nodeplugin" in p["metadata"]["name"]:
      print(p["spec"]["nodeName"], "gate off" if "SlowGRPCRestart=false" in " ".join(c["args"]) else "10-MINUTE EXIT IS ON")'
```

On 2026-12-31, after the recovery, it was still on on both nodes. With the gate off, a slow call no longer ends the
plugin, but a crash, an out-of-memory kill or an upgrade of it still disconnects the node. How the gate is turned off:
[Ceph-CSI chart patch](../deploy/managed-runner/csi-xfs-reflink/README.md#chart-patch-the-plugin-must-not-exit-on-a-slow-call).

## Grow a volume

A claim can grow but never shrink. Decide first which way to grow it:

- **ext4 (class `ceph-rbd`), more than about 100 GiB added: offline**, with the steps below. The online grow on this HDD
  pool added about 40–90 GiB a minute, roughly 870 GiB in the 10 minutes it had. Plan with the slow end: at
  40 GiB a minute, 400 GiB already takes the whole 10 minutes. The 100 GiB line leaves room for a loaded pool.
- **ext4, less than that:** raising the claim online is possible, but watch it to the end as described next.
- **XFS (`runner-data-xfs`, `sandbox-data-xfs`):** a runner's or sandbox's volume grows through Orbit, at its next
  mount. The rate above is ext4's; a large XFS grow has not been measured.

**A kubelet timeout during a grow is a warning with a deadline, not harmless.** The kubelet gives up on its call after
about 2 minutes and reports it, while `resize2fs` goes on inside the plugin and the 10 minutes keep running:

| Event on the Pod or condition on the claim | Meaning |
| --- | --- |
| `VolumeResizeFailed` / `NodeResizeError`, `DeadlineExceeded` | The grow has run for 2 minutes. The plugin exits 10 minutes after the start. |
| `VolumeResizeFailed`, `Aborted … an operation … already exists` | The first call is still running. Same deadline. |
| `VolumeResizeFailed`, `Unavailable` | The plugin has gone. Go to [the recovery](#recover-a-node-whose-volumes-all-disconnected). |

If the filesystem will not reach its size in time (`df` in the Pod shows it growing), nobody has yet stopped such a grow
safely. Use the minutes left to take [snapshots](#2-snapshots-first) and tell the owner that the node's volumes are
about to disconnect.

### Grow a large ext4 volume offline

The service is down from step 1 to step 5. In the recovery, steps 3 to 5 ran on an image that had already been grown;
steps 1 and 2 in this order, on a stopped service, are **Not verified** for class `ceph-rbd`. The example is GitLab;
for the others change the names (`orbit-registry` / `deploy/registry` / `registry-data`, `orbit-pg-standby` /
`statefulset/pg-standby` / `pg-standby-data`).

Run it on HPC as root, where `kubectl`, `rbd`, `k3s ctr` and the Ceph admin keyring are all present.

1. **Stop the service and wait until nothing has the volume.**

   ```bash
   NS=orbit-gitlab; W=deploy/gitlab; PVC=gitlab-data; SIZE=1Ti
   PV=$(kubectl -n $NS get pvc $PVC -o jsonpath='{.spec.volumeName}')
   IMG=$(kubectl get pv $PV -o jsonpath='{.spec.csi.volumeAttributes.pool}/{.spec.csi.volumeAttributes.imageName}')
   kubectl -n $NS scale $W --replicas=0
   kubectl get volumeattachment --no-headers | grep -c "$PV"      # repeat until 0
   rbd status $IMG                                                # "Watchers: none"
   rbd snap create --no-progress $IMG@pre-grow-$(date +%Y%m%d)
   ```

2. **Raise the claim.** With no Pod, only the RBD image grows; the claim then waits with `FileSystemResizePending`.
   Change the manifest to the same size in the repository.

   ```bash
   kubectl -n $NS patch pvc $PVC --type merge -p '{"spec":{"resources":{"requests":{"storage":"'$SIZE'"}}}}'
   rbd info $IMG | grep size                                      # repeat until it shows the new size
   ```

3. **Map the image outside the plugin** as in [the next section](#work-on-a-filesystem-outside-the-plugin), which sets
   `$DEV`.
4. **Check, grow and check again**, still outside the plugin. `resize2fs` refuses a filesystem that was not just checked.

   ```bash
   e2fsck -fy $DEV && resize2fs $DEV && e2fsck -fn $DEV
   dumpe2fs -h $DEV 2>/dev/null | grep -E 'Filesystem state|Block count'
   ```

   `e2fsck -fy` exits 1 when it repaired something, which stops the line: read what it changed, then run the other two.
   The state must read `clean`, and block count × 4096 must be the new size.
5. **Unmap, then start the service.** The mount finds the filesystem already at its size, so its CSI calls are short.

   ```bash
   sync; k3s ctr -n k8s.io task exec --exec-id unmap1 orbit-fs-repair rbd-nbd unmap $DEV
   rbd status $IMG                                                # must say "Watchers: none" before you go on
   kubectl -n $NS scale $W --replicas=1
   kubectl -n $NS get pvc $PVC -o jsonpath='{.status.capacity.storage}{"\n"}'     # the new size
   ```

   `rbd-nbd unmap` may print `cannot read keyfile` several times and still have worked; the watchers decide.
   Remove the repair container as the next section says.

## Work on a filesystem outside the plugin

Use a container of the Ceph-CSI image that is not the plugin, so that a long `fsck` or resize has no deadline and its
`rbd-nbd` process does not depend on the plugin. This ran on HPC, also for volumes whose Pods run on `.3`: the
volume is on Ceph, not on a node. HPC has no `rbd-nbd` command of its own, and a kernel `rbd map` fails there.

**Two writers destroy the filesystem.** Map an image only when its workload is at 0 replicas, no VolumeAttachment names
its PV and `rbd status` shows no watcher; start the workload again only after the unmap, when there is again no watcher.

```bash
C="k3s ctr -n k8s.io"
$C run -d --privileged --net-host --with-ns pid:/proc/1/ns/pid \
  --mount type=bind,src=/dev,dst=/dev,options=rbind:rw \
  --mount type=bind,src=/etc/ceph,dst=/etc/ceph,options=rbind:ro \
  --mount type=bind,src=/sys,dst=/sys,options=rbind:rw \
  quay.io/cephcsi/cephcsi:xfs-reflink-nbdqos-v3.18.2 orbit-fs-repair sleep 86400

rbd status $IMG                                                   # "Watchers: none"
$C task exec --exec-id map1 orbit-fs-repair \
  rbd-nbd map $IMG --try-netlink --io-timeout 0 --reattach-timeout 300 | tee /tmp/orbit-fs-repair.dev
DEV=$(grep -o '/dev/nbd[0-9]*' /tmp/orbit-fs-repair.dev | tail -1)
echo "$DEV $(blockdev --getsize64 $DEV)"                          # check the size: is this the right volume?
grep "^$DEV " /proc/mounts                                        # must print nothing
```

- `--exec-id` must be new for each `task exec`.
- `sleep` is how long the container, and with it the mapping, lives (the recovery used 7200). Work must end well before.
- `e2fsck`, `resize2fs` and `dumpe2fs` are HPC's own (e2fsprogs 1.47.2), run on the host against `$DEV`.
- A session's shell stops a command after a few minutes. Run a long check or resize as a background job.

When every image is unmapped and none shows a watcher, remove the container:

```bash
$C task kill -s SIGKILL orbit-fs-repair; sleep 1
$C task delete orbit-fs-repair; $C container delete orbit-fs-repair
```

## Recover a node whose volumes all disconnected

The data is still in Ceph; writes of the last seconds before the disconnect may be lost. Recreating the workloads
interrupts everything that runs in them, so get the owner's approval first. Rebooting the node was not needed; `.3`
also runs a Ceph monitor, so ask separately before that.

Run this on HPC as root. The examples are for `.3`, node name `workstation`.

### 1. Recognise it

```bash
NODE=workstation
P=$(kubectl -n ceph-csi-rbd get pod -o wide --no-headers | awk -v n=$NODE '/nodeplugin/&&$7==n{print $1}'); echo $P
kubectl -n ceph-csi-rbd exec $P -c csi-rbdplugin -- true
kubectl -n ceph-csi-rbd exec $P -c liveness-prometheus -- sh -c '
  for d in /sys/block/nbd*; do [ -e $d/pid ] && { p=$(cat $d/pid)
    echo "$(basename $d) pid=$p alive=$([ -d /proc/$p ] && echo y || echo n)"; }; done
  for p in /proc/[0-9]*; do c=$(cat $p/comm 2>/dev/null)
    case $c in resize2fs|*fsck*) echo "$c ${p#/proc/} $(grep State $p/status)";; esac; done; true'
```

| | Healthy | Disconnected |
| --- | --- | --- |
| `exec` into `csi-rbdplugin` | works | `cannot exec in a stopped state` |
| `rbd-nbd` processes | every device `alive=y` | every device `alive=n` |
| `rbd status` of the node's images | one watcher each | no watcher |
| Reads in the Pods | work | `I/O error` |

**Do not trust `kubectl get pod`:** the plugin Pod still read `3/3 Running` with 0 restarts, and most workloads `1/1
Running`. The plugin does not come back by itself while a process is stuck on a dead device: that day a `resize2fs` in
state `D` kept the container from stopping, so the new one never started and its healer missed the 300 seconds that
`rbd-nbd` keeps a device waiting.

### 2. Snapshots first

List the node's volumes while the VolumeAttachments still name them, then snapshot every image before anything repairs
or remounts it.

```bash
D=/root/rbd-recovery; mkdir -p $D; cd $D
kubectl get pv -o json > pv.json; kubectl get volumeattachment -o json > va.json
python3 - $NODE > vols.txt <<'E'
import json,sys
va={v["spec"]["source"]["persistentVolumeName"] for v in json.load(open("va.json"))["items"]
    if v["spec"]["nodeName"]==sys.argv[1] and v["spec"]["attacher"]=="rbd.csi.ceph.com"}
for p in json.load(open("pv.json"))["items"]:
  if p["metadata"]["name"] in va:
    a=p["spec"]["csi"]["volumeAttributes"]; c=p["spec"]["claimRef"]
    print(c["namespace"],c["name"],a["pool"],a["imageName"],p["spec"]["csi"].get("fsType"),p["metadata"]["name"])
E
S=pre-recovery-$(date +%Y%m%d)
while read ns n pool img fs pv; do (
  rbd snap create --no-progress $pool/$img@$S </dev/null
  echo "$n $fs watchers=$(rbd status $pool/$img </dev/null | grep -c watcher=) snap=$(rbd snap ls $pool/$img </dev/null | grep -c $S)"
) & done < vols.txt; wait
```

Every line must end in `snap=1`. `</dev/null` matters: `rbd` on HPC is a wrapper that would otherwise read the list.

### 3. Release the dead device, so the stuck process exits

Find the device of the stuck process (its command line names it), and unmap that device only. Use the
`liveness-prometheus` container: it is still running, has the same image and is privileged.

```bash
X(){ kubectl -n ceph-csi-rbd exec $P -c liveness-prometheus -- sh -c "$1"; }
X 'tr "\0" " " </proc/<pid>/cmdline'             # resize2fs /dev/nbd4
X 'rbd-nbd unmap /dev/nbd4; echo rc=$?'          # rc=0
X 'grep State /proc/<pid>/status || echo gone'   # gone, within 4 seconds
```

A process in state `D` ignores `kill`; failing its I/O by removing the device is what ended it. If it stays, a reboot of
the node is what is left: stop and ask the owner.

### 4. Recreate the plugin Pod

The container did not restart by itself even after that. The new Pod takes the DaemonSet's image, which is in no
registry, so check first that the node has it:

```bash
kubectl -n ceph-csi-rbd get ds ceph-csi-rbd-nodeplugin -o jsonpath='{.spec.template.spec.containers[*].image}{"\n"}'
kubectl get --raw /api/v1/nodes/$NODE | grep -o 'quay.io/cephcsi/cephcsi:[^"]*' | sort -u
kubectl -n ceph-csi-rbd delete pod $P --wait=false
kubectl -n ceph-csi-rbd get pod -o wide          # a new nodeplugin Pod 3/3 Running on the node, after about 1 minute
P=<the new Pod's name>
```

It is safe here only because every volume of the node is already disconnected. **Never delete a plugin Pod of a node
whose volumes work.**

Its healer attached 12 of the 13 images again within 15 seconds. The 13th was the one unmapped in step 3
(`netlink connect failed`), which is expected. **A watcher does not mean the volume works again:** the mounts are from
before. XFS had shut down and ext4 had aborted its journal and gone read-only, so every workload has to be recreated.

### 5. Recreate the workloads, in this order

1. **The image registry**, because every other Pod may have to pull from it. Scale it down, wait for the detach, scale
   it up:

   ```bash
   PV=$(awk '$2=="registry-data"{print $6}' $D/vols.txt)
   kubectl -n orbit-registry scale deploy registry --replicas=0
   kubectl -n orbit-registry get pod                              # delete a registry-prune Pod that hangs on the volume
   kubectl get volumeattachment --no-headers | grep -c "$PV"      # repeat until 0
   kubectl -n orbit-registry scale deploy registry --replicas=1   # about 90 seconds to 1/1: fsck runs in the mount
   curl -sS -m 6 -o /dev/null -w '%{http_code}\n' http://10.66.0.3:30500/v2/      # 200
   ```

   It has to run on `workstation`; the manifest's `nodeSelector` keeps it there. That day it had none, the Pod came
   up on `hpc`, and every pull timed out.
2. **The PostgreSQL standby**, then **the Cloud runners**. Delete the Pods normally, never with `--force`. The manager
   records each runner's stop and starts its next Pod by itself; leave
   [its finalizer](managed-runner-kubernetes-operations.md#the-stop-report-finalizer) alone.

   ```bash
   kubectl -n orbit-pg-standby delete pod pg-standby-0 --wait=false
   kubectl -n orbit-cloud get pod -o wide                         # the mr-… Pods on this node
   kubectl -n orbit-cloud delete pod mr-<runner uuid> --wait=false
   ```

3. **Hosted services and sandboxes.** Delete a service's Pod the same way; it came back on the other node. The two
   sandboxes were already ending and stay stopped; their disks are kept.
4. **Volumes that need a filesystem check or are large go last**, outside the plugin: step 7. That day these were
   qBittorrent and GitLab. Only scale them to 0 here.

### 6. Unmount dead mounts

Runner Pods that stay `Completed` or `Terminating` for more than a minute or two are held by a dead XFS mount: the
kubelet cannot unpublish it, and the plugin logs `lstat /var/lib/kubelet/… input/output error` again and again. Four of
five runners needed this. First the mounts of Pods that are deleted and whose container has ended:

```bash
UIDS=$(kubectl -n orbit-cloud get pod -o json | python3 -c 'import json,sys
for p in json.load(sys.stdin)["items"]:
  st=p["status"].get("containerStatuses",[{}])[0].get("state",{})
  if p["metadata"].get("deletionTimestamp") and "terminated" in st: print(p["metadata"]["uid"])')
kubectl -n ceph-csi-rbd exec $P -c csi-rbdplugin -- sh -c '
dead(){ timeout 5 ls "$1" >/dev/null 2>&1 && return 1; return 0; }
for u in '"$(echo $UIDS)"'; do
  grep "^/dev/nbd" /proc/mounts | cut -d" " -f2 | grep "/pods/$u/" | sort -r | while read m; do
    dead "$m" && { umount "$m" || umount -l "$m"; } && echo "released $m"; done; done'
```

Do the same with `-n orbit-cloud-sandboxes` for sandboxes that are ending. Then the staging mounts, when the log names a
`…/globalmount/…` path. Name the devices yourself; one that a Pod still uses is skipped:

```bash
kubectl -n ceph-csi-rbd exec $P -c csi-rbdplugin -- sh -c '
dead(){ timeout 5 ls "$1" >/dev/null 2>&1 && return 1; return 0; }
for d in 1 6 9 10; do
  grep -q "^/dev/nbd$d /var/lib/kubelet/pods/" /proc/mounts && { echo "nbd$d still used by a Pod, skipped"; continue; }
  m=$(grep "^/dev/nbd$d .*globalmount" /proc/mounts | cut -d" " -f2); [ -z "$m" ] && continue
  dead "$m" && umount "$m" && echo "nbd$d staging mount released"; done'
```

The remaining runners started within seconds of that.

### 7. Check filesystems outside the plugin, then start the last workloads

A mount runs `fsck` inside `NodeStageVolume`, under the same 10 minutes, and the new plugin Pod may still have the exit
on. Check large ext4 volumes, and those whose superblock records errors, before their Pod starts:

1. Scale the workload to 0 and wait until no VolumeAttachment names its PV and `rbd status` shows no watcher.
2. Map the image as in [Work on a filesystem outside the plugin](#work-on-a-filesystem-outside-the-plugin).
3. Replay the journal and repair, then check again without changes:

   ```bash
   dumpe2fs -h $DEV 2>/dev/null | grep -E 'Filesystem state|FS Error|Block count'
   e2fsck -fy $DEV                                                # qBittorrent, 5 GiB and 2 TiB: 2 minutes for both
   e2fsck -fn $DEV; dumpe2fs -h $DEV 2>/dev/null | grep 'Filesystem state'      # clean
   ```

   For the half-grown GitLab volume the first command was `e2fsck -y -E journal_only $DEV` instead. Without `-y` it
   refuses to run without a terminal. **Do not judge by `e2fsck -fn` before the journal is replayed:** it skips the
   journal, and it listed thousands of errors on a volume that was clean afterwards.
4. For a grow that was cut off, finish it now: `resize2fs $DEV`, then `e2fsck -fn $DEV`. The last 52 GiB and the check
   took 12 seconds.
5. Unmap, see `Watchers: none`, and scale the workload up. GitLab needed about 5 minutes to become ready.

### 8. Verify, and clean up later

```bash
while read ns n pool img fs pv; do echo "$ns/$n watchers=$(rbd status $pool/$img </dev/null | grep -c watcher=)"; done < $D/vols.txt
kubectl get pods -A --no-headers | awk '{split($3,a,"/"); if(a[1]!=a[2] && $4!="Completed") print}'
kubectl -n orbit-cloud exec mr-<runner uuid> -c runner -- sh -c 'touch /home/orbit && echo writable'
kubectl -n orbit-pg-standby exec pg-standby-0 -c postgres -- psql -U orbit -d orbit -Atc \
  "select status, now()-pg_last_xact_replay_timestamp() from pg_stat_wal_receiver"           # streaming, under a second
curl -sS -m 15 -o /dev/null -w '%{http_code}\n' https://git.orbitd.io/users/sign_in            # 200
```

Every volume of a running workload has one watcher; a stopped sandbox has none. Check a write in each workload, not only
that its Pod is ready. Remove the repair container.

Keep the snapshots for some days, then ask the owner before removing them (`rbd snap rm <pool>/<image>@<snapshot>`,
**Not verified**).
