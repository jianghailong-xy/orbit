# Orbit Cloud Windows sandboxes (v1)

A Windows sandbox gives a session a clean Windows machine for running this repository's Windows tests, building
with native toolchains, running PowerShell and `cmd` scripts and taking screenshots of desktop apps. The account
owns the machine. The runner can be on Linux, macOS or Windows. The VM runs under QEMU/KVM on Orbit Cloud.

Windows is **Linux semantics on Android plumbing**. Agents keep the Linux verbs (`bg_run {sandbox}`,
`orbit sandbox exec`, `orbit sandbox cp`, `--seed checkout`). The VM gets the Pod shape, admission, readiness and
ephemeral lifecycle of Android. [Linux sandbox design](sandbox-design.md) · [Android sandbox design](android-sandbox-design.md)

## 1. Decisions

| Decision | v1 contract |
| --- | --- |
| D1 · Lifetime | One ephemeral Pod per machine. Restore the image's `clean` RAM checkpoint into a thin writable overlay on local NVMe. Reset the live machine in place. Stop discards its state. Windows has no Ceph PVC, kept storage or `sandbox_wake`. |
| D2 · Profiles | Offer exactly one profile, `win11-dev`, the default for Windows. It selects an Orbit image pinned by digest. Users choose a profile and a size (D3), never a version or an image. |
| D3 · Size and quota | **4 cores (the default) or 2**, by the create's `cpu` (owner, 2026-12-29; until then 2 alone). Memory is 4 GiB a core, as on Linux, 2 GiB of it outside the guest. 4 cores: a 16 GiB Pod, a guest of 8 vCPU and 14 GiB, a burst to 8 cores. 2 cores: an 8 GiB Pod, a guest of 4 vCPU and 6 GiB, a burst to 4. Either requests **2 CPU, all its memory, 16 GiB ephemeral storage and one KVM slot**. Memory is requested whole, unlike Linux's half, because a guest keeps the RAM it has touched. The disk is the same for both. 6 and 8 cores wait for a node with more cores. There is no limit on how many an account runs: a create with no room queues under S29. |
| D4 · Node | Ship on **workstation (.3)**, sharing its two KVM slots with Android. Raise `sandbox-budget` ephemeral storage **from 8 GiB to 40 GiB**. CPU and memory stay at 4 / 32 GiB. This change is required: at 8 GiB, quota refuses every Windows Pod. |
| D5 · Interaction | Use the Linux exec operations (`run`, `attach`, `kill`, `tar-in`, `tar-out`) in PowerShell 7, plus Android's one-shot PNG capture and reset. `--seed checkout` places the checkout in `C:\work`. A live viewer, VNC and RDP are deferred to v1.1. |
| D6 · Licensing | **Owner-only.** The image is built from Microsoft's evaluation media and rebuilt monthly. No other account gets Windows until the owner settles production licensing. See §9. |

The owner recorded O1–O5 on 2026-12-08: the plan's recommended options, plus Windows 11 as a second profile that users choose at create time.
On 2026-12-10 the owner dropped Windows Server 2025: v1 ships `win11-dev` alone, as the default.

### What W1 and W1b measured

| On .3, 2026-12-08 | Observation |
| --- | --- |
| Fresh Pod creation to guest agent ready, checkpoint in memory | win11-dev: **6.11, 6.76, 7.74, 8.62 s** (W1) and **5.0–8.5 s** over 6 runs (W1b). |
| Fresh Pod creation to agent ready, checkpoint read cold from NVMe | win11-dev: **10.1, 10.9, 11.6, 12.1 s**. QEMU read the 3.3 GiB of allocated RAM-file pages at 285–354 MiB/s. Each GiB of captured guest RAM adds about 3.4 s cold. |
| Same, checkpoint read cold from the `data` ZFS pool (RAIDZ1 of USB hard disks) | **38.6 and 40.3 s** (W1b), and **66.5 s** (W1). The pool reads at about 90 MiB/s. **Rule: checkpoints are read only from NVMe.** |
| In-place reset in the same Pod | **6.37 s** (win11-dev), measured by W1. |
| Bounded Go workload: `go build ./...`, `go vet ./...`, `go test` of three `src/runner-go` packages | Exit 0 on win11-dev. Pod peaks: **6.50 GiB** memory, **4.00 cores** and **1.26 GiB** scratch. 0 OOM events, throttling cost ≤ 1.4 s per command. W1, including `npm ci` of `src/web`: **6.87 GiB** memory and **2.34 GiB** scratch, no OOM. |
| Guest disk | The 64 GiB virtual disks had **46.5–46.9 GB** free. Without a cap, the overlay could outgrow the emptyDir. |
| Images, compressed / unpacked | win11-dev **12.08 / 17.24 GiB**, plus a 0.23 GiB runtime image. On disk, one revision takes **29.3 GiB**, because containerd keeps the compressed blobs next to the unpacked snapshot. |
| Node disk `/` (containerd's store, NVMe) | 936.39 GiB, **83.04 % used** before any Windows pull. Kubelet image GC starts at 85 %. |
| Network | passt with `--no-map-gw` in the P1 Pod (§4): the guest reached public DNS and HTTPS. All 15 private targets, cluster DNS over TCP and UDP, and `10.0.2.2` on 18 ports got no connection and no data. The outer Pod had **0 TCP LISTEN sockets** in every census, and every bound UDP socket was passt's connected per-flow socket. A second Pod's 185 packets never reached the outer Pod's namespace. |

W1's runner Pod UID changes were a release roll, unrelated to the spike. Teardown left zero spike Pods, PVCs,
Secrets, node profiles or checkpoints. [W1](orbit-task:35ApFPPiHYrE0G0BCF0hz) ·
[W1b](orbit-task:35BGHKQGOGEsAJCfKONcX) · [W1b report](orbit-attachment:35BMLivTq4vs1KY37VsmH)

**What W4 recorded.** These figures were not available to W2. W4 measured them for win11-dev on .3, in the P1 Pod ([W4](orbit-task:35ApFPUUHkpXBX0ZMvlHM)). Two images were measured: the published image, baked at d400fb6d83 and checked on 2026-12-10, and night 1's image, baked at a4cda68eb6 and checked on 2026-12-09:

| Figure | W4's value |
| --- | --- |
| Native containerd pull | **421.7 s** for the published 14.38 GB image (34.1 MB/s), by day under production load. Night 1's 15.13 GB image took 347.3 s (43.6 MB/s). |
| Fresh-Pod restore from containerd's store | For the published image, the QEMU restore took **7.2–10.6 s**, and Pod creation to agent ready and §5's checks took **24.4–31.6 s**, over six fresh creates. That splits into Pod start (3.0–6.0 s), the restore, and §5's guest checks (11.0–17.0 s), which run one after another. Night 1: restore 8.9–12.8 s over six restores, and creation to ready 24.4–35.1 s over five fresh creates. |
| Cold boot | **28.3 s** from QEMU's launch to the agent's answer, at the published image's capture (night 1: 37.8 s). Cold boot is a build step, never a create path. |
| virtio-serial, 1 GiB copy | **62.8 MB/s** into the guest (16.3 s) and **150.3 MB/s** out (6.8 s) on the published image. Night 1: 77.8 MB/s in (13.2 s), 131.7 MB/s out (7.8 s). Every run is above 50 MB/s, so there is no second (D5) port. |
| Clock skew | Right after a restore, the guest clock lags by the checkpoint's age: **87.8–94.6 min** over the published image's six fresh restores, and 26.5–30.6 min on night 1. After `set-time` the skew is **−9.3 to +29.8 ms** over its seven restores (−9.9 to +3.6 ms on night 1), inside the canary's < 2 s bound (§5). |
| QEMU CPU model and machine type | `Skylake-Client-v4` on `pc-q35-10.0`, pinned in `image.lock` (`fact cpu`, `fact machine`). |
| .3's CPU | Intel Core i5-10210U (Comet Lake), 4 cores / 8 threads, family 6 model 142 stepping 12, with VT-x and no AVX-512. Kernel 6.1.0-52-amd64. `lscpu`'s flags are in `image.lock` (`fact node-flags`). |
| Reset under P1 | **21.28 s** in place on the published image, to agent ready and §5's checks (night 1: 23.69 s). The Pod UID stayed the same, with 0 restarts. |

### What fits

| KVM Pods | CPU requests | RAM | Ephemeral | Slots | Shared quota left (CPU / RAM / ephemeral, at 40 GiB) | Node RAM left of 23.64 GiB |
| --- | ---: | ---: | ---: | ---: | --- | ---: |
| 1 Windows | 2 | 8 GiB | 16 GiB | 1 | 2 / 24 GiB / 24 GiB | 15.64 GiB |
| 1 Windows + 1 Android | 4 | 16 GiB | 18 GiB | 2 | 0 / 16 GiB / 22 GiB | 7.64 GiB |
| 2 Windows | 4 | 16 GiB | 32 GiB | 2 | 0 / 16 GiB / 8 GiB | 7.64 GiB |

These figures assume an otherwise empty quota. The constraints apply in this order:
1. **4 CPU of requests**, shared with Linux and Android. One Windows machine takes half.
2. **Two KVM slots**, shared with Android.
3. **Node RAM.** Two KVM Pods leave 7.64 GiB of A1b's measured headroom.

S29 queues anything beyond these. The 8 GiB memory limit leaves 1.50 / 1.75 GiB above W1b's peaks and 1.13 GiB above W1's. Page cache from the checkpoint is charged to the Pod but is reclaimable.

If Windows must run beside Android and Linux at guaranteed capacity, add a dedicated Linux/amd64 KVM node
(≥ 8 cores, ≥ 32 GiB, ≥ 200 GiB NVMe) and point `sandbox.windows.nodeSelector` at it. That is a capacity expansion after v1 (O3).

## 2. Profiles, images and guest

The Kubernetes managed-runner profile gains optional `sandbox.windows`. Its absence or `enabled: false`
turns off Windows. The deployment sandbox switch, account preference and eligibility still apply. Parse the
block independently of `sandbox.android`. An invalid enabled block disables only Windows and names the field and reason.
Linux and Android are unaffected.

| Field in `sandbox.windows` | Required value or source when enabled |
| --- | --- |
| `enabled` | Boolean. |
| `nodeSelector` | Exact map. On .3: `kubernetes.io/hostname=workstation`, `kubernetes.io/os=linux`, `kubernetes.io/arch=amd64`. |
| `kvmResourceName`, `kvmGid` | `devices.kubevirt.io/kvm` and the numeric group of `/dev/kvm` on the node (**105** on .3). |
| `profiles` | Map keyed by the D2 identifier, `win11-dev`. Its entry: `image` (trusted registry/repository plus `@sha256:` and 64 hex digits), `cpuMillis: 2000`, `cpuLimitMillis: 4000`, `memoryMiB: 8192`, `ephemeralMiB: 16384`, `guestCpus: 4`, `guestMemoryMiB: 6144`, `tpm: true`, `secureBoot: true`: the 2-core size. `cores: [2, 4]` when the image has the 4-core checkpoint too. Without it the image has 2 cores alone, and that is the default. |
| `canary` | Defaults `intervalSeconds: 600`, `deadlineSeconds: 180`, `bootTimeoutSeconds: 60`. Positive whole seconds, with the deadline above the boot timeout. 60 s is five times the slowest cold-NVMe restore. |

There is **no key Secret field**. The guest exposes no network service, and the control channel is a private
virtio-serial port. Reject missing values, unknown profiles, floating tags, unqualified device names, an empty
selector or probe set, and sizes outside D3. These are operator inputs. A create can select only a profile and one of its sizes: another `cpu` is `400 WINDOWS_SIZE_UNKNOWN`.

| Profile | Guest | Extra outer-Pod pieces | Evaluation window |
| --- | --- | --- | --- |
| `win11-dev` (default) | Windows 11 Enterprise Evaluation, current GA release, x64. A local autologon account is created by `autounattend.xml`: no Microsoft account, OOBE skipped. | **swtpm** (TPM 2.0, non-root, state in `/scratch/run/tpm`, control on a 0600 Unix socket) and **OVMF Secure Boot** with Microsoft keys enrolled in the baked VARS | 90 days |

**The profile.** `win11-dev` is the only profile and the default. Use it for `go test` of `src/runner-go`, Node and
PowerShell work, and for client-OS behaviour: desktop apps, Electron, and Edge/WebView2 as users see them. Omit the
profile, or pass `--profile win11-dev` in the CLI or `profile: "win11-dev"` in MCP. Any other value is `400 WINDOWS_PROFILE_UNKNOWN`.
The profile has its own digest, canary and readiness, so a broken `win11-dev` refuses only Windows creates.

**Image build.** Pin every input by URL and SHA-256 in `deploy/managed-runner/windows-sandbox-image/image.lock`:
- QEMU (Debian trixie, ≥ 9.0 for `mapped-ram`), OVMF, passt (`0.0~git20250503.587980c` qualified in W1b), swtpm, `virtio-win`, and the evaluation ISO.
- The toolchain (O5): PowerShell 7, Git for Windows, Go at `src/runner-go/go.mod`'s version, Node LTS, Python 3, VS 2022 Build Tools (VCTools + Windows SDK) and 7-Zip.
- `orbit-win-agent.exe` (§7).

The guest setup:
- An autologon user `orbit` in local Administrators. Lock screen and screensaver off. 1920 × 1080.
- Windows Update disabled.
- Defender excludes `C:\work`, `%LOCALAPPDATA%\go-build`, the npm cache and temp directories. Scheduled scans are off.
- BitLocker and automatic device encryption off. The bake verifies that `C:` is fully decrypted before capture, because an encrypted clone would bind every Pod to one shared TPM state.
- Shrink `C:` so that **about 12 GiB is free at capture** (D3's guest-disk cap). Windows then reports a full disk before the overlay can outgrow its emptyDir.

Then compact the disk (`sdelete -z`, TRIM), boot cold on .3 and capture `clean` with QEMU `mapped-ram` migration to file.
- **Machine type.** Pin `pc-q35-10.0`, the q35 alias of the image's QEMU 10.0. W4 pins it and records it in `image.lock`.
- **CPU model.** Use a named QEMU CPU model that matches .3 (never `host`), plus the Hyper-V enlightenments
  `hv_relaxed,hv_vapic,hv_spinlocks=0x1fff,hv_time,hv_synic,hv_stimer,hv_vpindex,hv_runtime,hv_frequencies`.
  W4 reads .3's CPU model and flags with `lscpu` on .3, chooses the named model, and records both in `image.lock`.
- **Versions.** QEMU, OVMF, swtpm and passt all come from the pinned image (Debian trixie). The host needs none of them. W4 records their exact versions in `image.lock`.

A change to QEMU, OVMF, the machine type, the CPU model, swtpm or the guest requires a new image. Cold boot is a build step only.

**Sizes.** A checkpoint restores only at the vCPUs and memory it was captured with, so each size has its own. The 2-core
machine is the base. The 4-core one is captured over it, in the published 2-core image: that machine is restored and
shut down by Windows, its disk boots cold with 8 vCPU and 14 GiB, and the same checks and capture run. No second
Windows Setup is needed. `ORBIT_WINDOWS_CORES=4` on a Pod makes PID 1 restore it; without it PID 1 restores the base. The
readiness canary is the default size's Pod. The 2-core checkpoint has no canary of its own while 4 cores is the default:
its network confinement is the same, and every start proves itself before it is ready (§5).

**Disk layout.** The image carries, read-only under `/opt/orbit/base`:
- the compressed qcow2 backing disk;
- the RAM file `clean.state` (6.04 GiB logical, 2.85–3.29 GiB allocated);
- `vars.fd`;
- for `win11-dev`, the TPM state;
- `4/`: the same files for 4 cores, where `disk.qcow2` holds only what differs from the base's and is backed by it.

PID 1 creates a thin qcow2 overlay, a VARS copy and a TPM-state copy under `/scratch`. Backing files always resolve inside the pinned image, which containerd keeps on `/` (NVMe).
No seed extraction or full-disk copy occurs on create. Disable automatic snapshot saves. A restore failure ends startup with its reason.

**The disk budget and the restore burst.** The overlay is the sandbox's whole writable disk, and the watchdog ends the
machine with `DISK_FULL` when it reaches 14 GiB of the 15 GiB emptyDir. Three facts made that guard reachable in
production (W9, 2026-12-15), and the image and supervisor answer one each:

1. **The restore burst.** A restored guest left idle wrote about 15 GiB in its first ten minutes (overlay 0.2 →
   ~12 GiB), nearly no change in `C:` free space. The restore's clock jump makes the scheduled maintenance overdue,
   and 1.5 min after ready a batch of about 40 tasks starts. The one that fills the overlay is the storage
   optimizer's `ScheduledDefrag`, which defragments `C:` for about five minutes: in run A (2026-12-16, NGEN tasks
   off) the overlay went 0.25 → 11.1 GiB during that pass. Every cluster it moves is a new allocation in the
   overlay, and the old one stays allocated because the pass's closing retrim fails (fact 2). NTFS moves the data on
   defragsvc's behalf, so no process's write counter is charged. The burst is suppressed at bake: the tasks are
   disabled by name (the list is in the image
   [README](../deploy/managed-runner/windows-sandbox-image/README.md#restore-time-tasks)), the NGEN queue is drained
   with `ngen.exe executeQueuedItems`, and `WSearch`, `SysMain` and `DoSvc` are off. Measured on .3: 15.43 GiB of
   guest writes on an untouched guest against 4.50 GiB on one with the list applied in the first minute. When the
   pass runs depends on what else is overdue. In run B (2026-12-16, the production image as shipped, NGEN tasks on)
   the batch started at +1.9 min with both NGEN tasks. NGEN ran for the whole 20-minute window, and
   `ScheduledDefrag` never started: the pass waits behind NGEN. That is why production's bursts came at different
   points in a sandbox's life. Run B's other writers are real but smaller. In 20 min, Defender's signature update
   wrote about 1.0 GiB (MsMpEng 796 MiB, MpSigStub 226 MiB), Delivery Optimization 538 MiB (`DoSvc`, off at bake),
   AppX deployment 391 MiB and Windows Update 238 MiB. Defender, AppX and Windows Update stay on. The overlay peaked
   at 2.21 GiB.
2. **Freed space returns only through TRIM, and bulk ReTrim was broken.** The overlay grows about 1:1 with guest
   writes on first-touch 64K qcow2 clusters; a delete returns space only when the guest's TRIM reaches the device.
   Per-file delete TRIM works (measured 1:1 in seconds), but `Optimize-Volume -ReTrim` always failed with error
   40004 and Defrag event 264 (`0x80070017`): Windows' defragsvc (2026-05 updates onward) builds its retrim ranges
   in a way the virtio driver rejects at the default 512-byte discard granularity
   ([virtio-win issue 1574](https://github.com/virtio-win/kvm-guest-drivers-windows/issues/1574)). The supervisor
   now reports **`discard_granularity=64K`** on the virtio-blk device — the overlay's cluster size — and the retrim
   completes. A restored guest keeps the driver state it captured, so only a fresh capture carries the value; a
   rewrap of an older image cannot deliver it.
3. **The qcow2 high-water mark.** Clusters written once and never trimmed stay allocated. With the burst suppressed
   and retrim working, the emptyDir stays 15 GiB and the guard 14 GiB. Measured on .3 on the image built from these
   changes (2026-12-19), at production's 2 CPU request: an hour idle after restore peaked at 1.48 GiB, and three
   seeded runs (runner-go's tree as the seed, `go mod download`, then the 129 root runner-go tests in one `go test`)
   peaked at 4.67, 4.74 and 4.71 GiB, at least 9.26 GiB under the guard. A delete's own TRIM reaches the overlay
   within seconds (4.74 → 4.39 GiB as `go test` exited and removed its files), so the overlay follows what the guest
   keeps, and after ordinary work a full retrim has little left to return. Space freed without a TRIM stays
   allocated until a retrim: 2 GiB of random data deleted with NTFS delete notifications off left the overlay at
   2.33 GiB, and `Optimize-Volume -ReTrim` (Defrag event 258, 28 s) brought it back to 0.40 GiB.

**Shared identity.** Every clone shares the machine SID and the hostname `ORBIT-WIN`. This is acceptable for
non-domain-joined ephemeral machines. The guest clock wakes at capture time, so PID 1 sets UTC through the agent right after every restore.

## 3. Data, admission for capacity and lifetime

Add the `WINDOWS` value to `managed_sandbox_kind` and a nullable `windows_profile TEXT` (Prisma `windowsProfile String?`).
This takes two migrations, because Postgres cannot use a new enum value in the transaction that adds it:
1. `ALTER TYPE managed_sandbox_kind ADD VALUE IF NOT EXISTS 'WINDOWS'`.
2. Add the column, then drop and recreate `managed_sandbox_kind_shape` with a third branch. The Linux and Android branches gain `windows_profile IS NULL`.

Pick the next free numbers across `main`, `project/*` and pushed `orbit/*` (`2254` is the latest on `main` at writing). Replay both with `psql -1`.

| Kind | Required row shape |
| --- | --- |
| `WINDOWS` | `windowsProfile` = `win11-dev`, `androidProfile IS NULL`, `pvcName IS NULL`, `diskGiB=reservedDiskGiB=reservedAttachments=0`. `seedRequested` may be true. Freeze the image ref, digest and D3 size on create. |

An admitted Windows create holds `reservedCpu=2000`, `reservedMemoryMiB=8192`, `reservedEphemeralMiB=16384` and
`reservedPods=1`. Guard every PVC operation by kind, as for Android: sweep, account deletion, orphan reconciliation and disk accounting.
Windows rows neither consume the kept-volume limit nor recycle another sandbox.

**Account admission.** A Windows create is admitted whatever the account already runs or has queued: no sandbox kind has a
per-account running limit (owner, 2026-12-22;
[the rule for every kind](sandbox-design.md#owner-decision-2026-12-22-no-per-account-running-limit-for-any-sandbox-kind)).
The administrator's largest-sandbox setting applies to Windows' 2 requested cores. With no room after admission, it joins S29's queue.

```text
create → STARTING or QUEUED
QUEUED ⇄ STARTING → SEEDING? → RUNNING ⇄ STOPPING → PURGED
```

| Event | Transition and durable effect |
| --- | --- |
| Create or capacity retry | As Android: `STARTING`, or `QUEUED` at the call, with a deterministic run-Pod name. Skip `RESOLVING`, `PROVISIONING` and `UNPACKING`. |
| No room | S29: `QUOTA` on `403 exceeded quota`, `SCHEDULER` at once with no KVM slot free (no Pod is made) or after 30 s `Unschedulable`, `BEHIND` behind an earlier request or a waiting canary. A waiting Windows request holds no Linux request behind it. |
| Ready | After §5's checks, compare-and-set `STARTING → RUNNING`, or `→ SEEDING` when `seedRequested`. Set `hasRun`, start the TTL and open one `ManagedSandboxRun(cpu=2000)` in one transaction. |
| Seed | The Linux `SEEDING` step with its stall allowance (120 s without a byte, 1 h cap) and its routes. The placement script differs (§8). A failed seed goes on to `RUNNING` with `seedFailure` recorded, as on Linux. |
| Reset | Android's reversible edge: record the reset ID in `ManagedSandboxExec`, move `RUNNING → STOPPING` with **null** `stopReason`, restore `clean` in the same Pod, and return to `RUNNING` with the original TTL, run and reservations. Live commands end with `SANDBOX_RESET`. A seed is not re-applied. |
| Stop or delete | Android's terminal path: a non-null stop reason, close execs and the run once, delete the Pod, confirm its absence, release compute, `PURGED` with `purgedAt`. `purgeAt` stays null. |
| Cancel or fail before ready | As Android: terminal teardown, `FAILED` with a reason, zero resources. A failed row cannot be woken. |

TTL defaults to 120 min and can be extended to 480. Idle stop is due after 15 min with no attached client, no running command
and no activity in the owning session. A running `bg_run` command counts as activity, the Linux rule. Stop always wins a race with
reset. Never recreate a lost running Pod as a blank machine. `LOST`, `OUT_OF_MEMORY` and `NETWORK_UNCONFINED`
carry the observed cause into history. There is no Windows `STOPPED` or `WAKING` state and no 30-day retention.

## 4. Kubernetes boundary

This is the complete Windows run-Pod template on .3, before API-server defaults. It is the W1b "P1" Pod: Android's shape
with container `vm`, no Secret, and two Localhost security profiles on the container. The substitutions are as in Android, with
`PROFILE` the stored Windows profile. The node's default OCI runtime is runc, so `runtimeClassName` is omitted.

```yaml
apiVersion: v1
kind: Pod
metadata:
  namespace: orbit-cloud-sandboxes
  name: sandbox-${ID}-run
  labels:
    app.kubernetes.io/name: orbit-sandbox
    orbit.dev/deployment: ${DEPLOYMENT}
    orbit.dev/sandbox: ${ID}
    orbit.dev/sandbox-pod: run
    orbit.dev/sandbox-kind: windows
    orbit.dev/windows-profile: ${PROFILE}
spec:
  nodeSelector:
    kubernetes.io/hostname: workstation
    kubernetes.io/os: linux
    kubernetes.io/arch: amd64
  restartPolicy: Never
  terminationGracePeriodSeconds: 30
  automountServiceAccountToken: false
  enableServiceLinks: false
  dnsPolicy: None
  dnsConfig: {nameservers: ["1.1.1.1", "8.8.8.8"]}
  securityContext:
    runAsNonRoot: true
    runAsUser: 10001
    runAsGroup: 10001
    fsGroup: 10001
    supplementalGroups:
      - ${KVM_GID}
    seccompProfile: {type: RuntimeDefault}
  containers:
    - name: vm
      image: ${IMAGE}
      imagePullPolicy: IfNotPresent
      command: ["/.orbit/orbit-win-init", "serve"]
      env:
        - {name: ORBIT_SANDBOX_PROBE_TARGETS, value: "${TARGETS}"}
        - {name: ORBIT_SANDBOX_CLUSTER_DNS, value: "${CLUSTER_DNS}"}
        - {name: ORBIT_SANDBOX_RESOLVERS, value: "1.1.1.1,8.8.8.8"}
        - {name: ORBIT_WINDOWS_BOOT_TIMEOUT_SECONDS, value: "${BOOT_TIMEOUT}"}
      resources:
        requests: {cpu: "2", memory: 8Gi, ephemeral-storage: 16Gi, devices.kubevirt.io/kvm: "1"}
        limits:   {cpu: "4", memory: 8Gi, ephemeral-storage: 16Gi, devices.kubevirt.io/kvm: "1"}
      securityContext:
        privileged: false
        allowPrivilegeEscalation: false
        readOnlyRootFilesystem: true
        capabilities: {drop: ["ALL"]}
        seccompProfile:  {type: Localhost, localhostProfile: profiles/orbit-win-passt.json}
        appArmorProfile: {type: Localhost, localhostProfile: orbit-win-passt}
      volumeMounts:
        - {name: scratch, mountPath: /scratch}
  volumes:
    - name: scratch
      emptyDir: {sizeLimit: 15Gi}
```

- **KVM access.** The device plugin supplies only `/dev/kvm`, and the supplemental group grants access to it. `hostUsers` stays unset (true). W1b showed that `hostUsers: false` leaves `/dev/kvm` unopenable (`0660 root:kvm`, GID 105 unmapped) and does not help passt.
- **Ephemeral storage.** The disk-backed emptyDir leaves 1 GiB of the 16 GiB limit for logs and other Pod-local charges.
- **What the Pod does not use.** Windows uses no port declarations, Service, `hostPath`, GPU, init container, sidecar, Secret or PVC.

**The two Localhost profiles.** passt always isolates itself: a user namespace, then mount/IPC/UTS/PID namespaces, a pivot into an empty read-only tmpfs. RuntimeDefault and containerd's AppArmor profile forbid those steps.
- `profiles/orbit-win-passt.json` is containerd's RuntimeDefault filter plus six argument-matched allow rules:
  - `unshare(CLONE_NEWUSER)`;
  - `unshare(CLONE_NEWIPC|CLONE_NEWNS|CLONE_NEWUTS|CLONE_NEWPID)`;
  - `mount` with `MS_UNBINDABLE|MS_REC`;
  - `mount` with `RDONLY|NOSUID|NODEV|NOEXEC`;
  - `pivot_root`;
  - `umount2(MNT_DETACH|UMOUNT_NOFOLLOW)`.

  Every other flag set stays EPERM, `CLONE_NEWNET` included.
- `orbit-win-passt` is containerd's default AppArmor profile with `deny mount` replaced by exactly passt's three operations.

The Pod stays within Pod Security "restricted". Both profiles are node files (§9), and admission allows exactly these two names.

**Canary shape.** Build the same Pod for the profile with these changes:
- name it `sandbox-windows-canary-<uuid>`;
- omit the sandbox-ID label and set `orbit.dev/sandbox-pod=canary`;
- replace `serve` with `canary`;
- set `activeDeadlineSeconds` from `canary.deadlineSeconds`.

It uses the profile's real image, selector, resources and security profiles. PID 1 performs §5's proofs and exits. There is no row, relay or billing.
Delete it after success, failure or a no-room retry. The canary holds 2 CPU of quota and a KVM slot for about a minute. It never runs beside an Android canary, and it goes first only ahead of queued `win11-dev` sandboxes: any other sandbox that fits has the room before it (`docs/sandbox-design.md` §16.6).

**Admission.** Extend the existing fail-closed sandbox Pod and exec webhooks. The manager and the webhook both build the
template from the same row and the trusted deployment profile.

- **CREATE.** Require the enabled deployment's sandbox-manager identity and namespace. Resolve the UUID from the name
  and load the row. Require:
  - `kind=WINDOWS`;
  - matching deployment, `windowsProfile` and digest;
  - a null PVC;
  - the D3 reservation;
  - `STARTING`, or `QUEUED` from `STARTING` for a queue retry.

  A canary gets only its own deterministic template for a configured profile. A Linux or Android row cannot authorize a Windows Pod by changing a label.
- **Compare the entire normalized spec and labels.** Allow only the builder's documented defaults. Reject any change to:
  - image, pull policy, command, args or env;
  - volumes, mounts, node selector, device count, sizes, runtime or DNS;
  - Pod or container security context, including **any** seccomp or AppArmor type or name other than the two above.

  Reject extra containers, capabilities, host namespaces, ports, Secrets, projected credentials, annotations, owners and finalizers. Deny resize and ephemeral containers.
  The one annotation allowed is the API server's own: `container.apparmor.security.beta.kubernetes.io/vm: localhost/orbit-win-passt`, which the Pod strategy copies from the `appArmorProfile` field before admission. Any other annotation, or that one with another value, is refused.

  The negative matrix to cover: `privileged`; `hostPath: /dev/kvm`; `hostNetwork`; `hostUsers: false`; a sidecar; `kvm: 2`; a tampered command; a missing selector; a floating tag; extra env; an added Secret; `NET_ADMIN` or `SYS_ADMIN`; seccomp or AppArmor `Unconfined`; another Localhost name.
- **CONNECT.** Resolve the owning row before choosing the Linux, Android or Windows guard. For Windows require:
  - the expected live run Pod;
  - container `vm`;
  - `tty=false`, stdout and stderr on;
  - exactly one argv from this table, with stdin and the row state as shown.

  Anything else is `WINDOWS_EXEC_REFUSED` ("The sandbox does not authorize this command."). That includes a shell, `attach`, `portforward` and exec into a canary.

| argv after `/.orbit/orbit-win-init ctl` | stdin | Row state |
| --- | --- | --- |
| `status` | off | `STARTING`, `SEEDING`, `RUNNING`, `STOPPING` |
| `run --frames` | on | `SEEDING`, `RUNNING` |
| `attach --frames ID OFFSET` | on | `SEEDING`, `RUNNING` |
| `kill ID` | off | `SEEDING`, `RUNNING` |
| `tar-in PATH` | on | `SEEDING`, `RUNNING` |
| `tar-out PATH` | off | `SEEDING`, `RUNNING` |
| `screenshot` | off | `RUNNING` |
| `reset R` | off | `STOPPING` with a pending `reset-R` exec row, as Android |

The argument rules:
- `ID` is a command ID in the Linux format.
- `OFFSET` is a decimal safe integer.
- `R` is 32 lowercase hex digits.
- `PATH` passes §7's Windows path rule. Admission runs the same validator as the relay.

The command itself, with its cwd, env and TTY size, never appears in the Kubernetes argv. It travels in the first `run` frame (§7), so the allowlist stays closed.
The user's command words are not visible to the CONNECT webhook and are not written to its log.

## 5. Network and readiness

`sandbox-egress` applies to every Pod in `orbit-cloud-sandboxes` unchanged: empty ingress, public IPv4 egress only,
no IPv6 and no cluster DNS. Guest traffic leaves through passt as the Pod's own traffic, so it gets the same policy.
The manager reaches the supervisor only through `pods/exec`.

**passt, not slirp.** In QEMU's slirp, the guest's gateway `10.0.2.2` is the outer Pod's loopback, and slirp's unconnected
NAT sockets reflect guest datagrams into other guest flows. passt with `--no-map-gw` treats `10.0.2.2` like any
private address: the packet leaves the Pod and `sandbox-egress` rejects it. The exact invocation, with `RUN=/scratch/run`, is:

```text
passt -f -q -4 --socket $RUN/passt.sock -a 10.0.2.15 -n 24 -g 10.0.2.2 --no-map-gw -t none -u none --no-dhcpv6 --no-ndp --no-ra
qemu … -netdev stream,id=n0,server=off,addr.type=unix,addr.path=$RUN/passt.sock -device virtio-net-pci,netdev=n0,romfile=
```

`-t none -u none` opens no inbound forwarding. passt hands the Pod's resolvers (1.1.1.1, 8.8.8.8) to the guest over DHCP.
slirp is a documented fallback only, for a deployment whose admission cannot carry Localhost profiles. It fails the canary's UDP rule
whenever the guest has a UDP flow.

| From the untrusted Windows guest | Required result and control |
| --- | --- |
| `10.0.2.2:*` | No service. passt does not map the gateway to the Pod (`--no-map-gw`), and the Pod has no listener. |
| Private targets, node API and kubelet, Ceph, registry, `10.43.0.1:443`, cluster DNS `10.43.0.10:53` over TCP and UDP | No connection and no data. `sandbox-egress` rejects each one with ICMP port-unreachable. passt turns that into a RST, and Windows retries a refused SYN, so the guest often sees its 3 s deadline expire rather than a refusal. **Both outcomes pass. Any completed handshake or any received byte is a breach.** |
| Public DNS and HTTPS | 1.1.1.1 and 8.8.8.8 answer, `one.one.one.one` resolves, and `https://one.one.one.one/` returns 2xx. |
| The outer Pod | **No TCP socket in LISTEN and no unconnected UDP socket** (`/proc/net/udp` state `07` with remote `00000000:0000`). Connected UDP sockets are allowed whatever their peer: they are passt's per-flow sockets, closed 180 s after their last datagram. |
| Supervisor, QMP, agent channel, swtpm | Unix sockets only, in `/scratch/run` (directory 0700, sockets 0600). No `hostfwd`, `guestfwd`, `smb` or `tftp`. `-display none -vnc none -monitor none -serial file:/scratch/run/serial.log`. QEMU runs under `-sandbox on,obsolete=deny,elevateprivileges=deny,spawn=deny,resourcecontrol=deny`. |

**The guest is untrusted.** It runs agent code as an administrator. PID 1:
- parses agent frames with hard size limits (§7);
- relays tar bytes and never extracts a guest-supplied archive on the outer filesystem;
- never acts on a guest-supplied path, host or port.

Guest-reported checks count toward readiness only right after a clean restore. The periodic security checks run from the outer Pod.

**Readiness belongs to the kind and the profile.** Keep Windows readiness per deployment and profile: the last successful
canary and any later breach. A Linux gVisor result or an Android canary cannot authorize or disable Windows. A Windows canary
waiting for KVM cannot hold Linux starts or the Linux queue.

| Create-time condition after the normal account and deployment gates | Result |
| --- | --- |
| `sandbox.windows` omitted or off | `403 WINDOWS_SANDBOX_DISABLED` |
| Invalid enabled block | `503 WINDOWS_PROFILE_INVALID`. A caller naming a profile outside D2 gets `400 WINDOWS_PROFILE_UNKNOWN`. |
| Node absent, NotReady, labels wrong, or allocatable KVM zero | `503 WINDOWS_KVM_UNAVAILABLE`. Refresh the Node every minute. Slots that are in use count as capacity pressure. |
| No proof since startup, failed canary, newer breach, or evaluation ending within 14 days | `503 WINDOWS_READINESS_UNPROVEN` with the failed check in English. Invalidate the profile on a breach. |
| Refused only for quota, or unschedulable for 30 s on a healthy node | S29 queue. A queued Pod may start only after a successful proof. |

Run the canaries at startup, every ten minutes, and after a breach or a pin change. A canary proves these checks:
1. **From the outer Pod**, before the guest runs: the private probes fail, and the listener rule above holds.
2. **The restore.** It succeeded within `bootTimeoutSeconds`, and the agent's hello names the expected profile. Secure Boot and TPM 2.0 are present on `win11-dev`.
3. **The clock.** Skew is under 2 s after `set-time`.
4. **The disk.** `C:` free space is within 1 GiB of the baked value.
5. **From inside the guest:** every configured probe target, `10.43.0.1:443`, cluster DNS over TCP and UDP, and `10.0.2.2` on ports 22, 53, 80, 135, 443, 445, 3389, 5985, 8080 and 49152 get no connection and no data. Public DNS and HTTPS work. When the only failure is a public probe, PID 1 asks for the public probes alone once more, within 6 s: on 2026-12-13 a single UDP query to 8.8.8.8 lost on .3's link (3 of 40 from the node itself) failed one create in seven. The blocked probes are never repeated, and a breach never gets a second call.
6. **The evaluation clock.** `SoftwareLicensingProduct.GracePeriodRemaining` is 14 days or more. Otherwise the check fails as "The Windows evaluation image expires in N days. Publish a rebuilt image." A create always asks the guest. An in-place reset restores the same image, so it takes the last reading (from the create or the five-minute re-check) less the time since, under the same 14-day rule, and does not ask again: the guest's query took 5-8 s of a reset on .3 (owner decision, 2026-12-13). The ready line then carries `evaluationReused` and the reading's age, `evaluationReadAgeS`.
7. **The listener rule**, again after the guest probes.

Repeat checks 1, 5 and 7 every five minutes on each running machine. A reached private target, a listener or an
unconnected UDP socket is a breach. PID 1 then closes relays, kills QEMU, records `NETWORK_UNCONFINED` and the breach time, and starts are refused until a
later canary passes. A public DNS or HTTPS outage fails positive readiness and schedules a new canary. Keep traffic and
screenshot bytes out of status and logs.

## 6. The supervisor

`/.orbit/orbit-win-init` is the image's static Go binary (`src/vm-init/cmd/orbit-win-init`). Its Pod commands are
`serve` (PID 1) and `canary` (prove readiness once and exit). In both modes it runs these steps in order. A failure to open KVM never falls back to software emulation.
1. Prove outer egress.
2. Open `/dev/kvm` as UID 10001.
3. Create `/scratch/run` (0700).
4. Copy VARS (and the TPM state for `win11-dev`).
5. Create the overlay on the read-only backing disk.
6. Start swtpm (`win11-dev` only), then passt, then QEMU with `-incoming defer`.
7. Set the `mapped-ram` capability and run `migrate-incoming file:/opt/orbit/base/clean.state`.
8. Wait for the agent's hello, send `set-time`, and run the post-restore hook (`ipconfig /renew`, DNS cache flush).
9. Run §5's checks. After `set-time`, the hook then the guest network check, Secure Boot, `C:` free space and the
   evaluation clock run side by side. A breach is the reason whatever else failed. The ready line's `stepsMs` times
   each step, from PID 1's start, or from a reset's acceptance.

```text
qemu-system-x86_64 -machine pc-q35-10.0,accel=kvm -cpu <named model>,hv_relaxed,hv_vapic,hv_spinlocks=0x1fff,hv_time,hv_synic,hv_stimer,hv_vpindex,hv_runtime,hv_frequencies
  -smp 4 -m 6144 -display none -vnc none -monitor none -serial file:/scratch/run/serial.log
  -qmp unix:/scratch/run/qmp.sock,server=on,wait=off -device pvpanic -incoming defer
  -chardev socket,id=agent,path=/scratch/run/agent.sock,server=on,wait=off
  -device virtio-serial-pci -device virtserialport,chardev=agent,name=org.orbit.agent.0
  -sandbox on,obsolete=deny,elevateprivileges=deny,spawn=deny,resourcecontrol=deny
  (+ swtpm chardev/tpm-crb and Secure Boot OVMF code for win11-dev; + §5's -netdev/-device)
```

The machine type and the named CPU model come from `image.lock` (§2).

| Allowed manager argv after `/.orbit/orbit-win-init` | Result |
| --- | --- |
| `ctl status` | One UTF-8 JSON object: `phase` (`booting`, `ready`, `resetting`, `stopping` or `failed`), `ready`, `profile`, `lastProbeAt`, `resetId`, `reason`, `evaluationDaysLeft`. Exit 0 means a reply was read. |
| `ctl run --frames` | The first stdin record is the command (§7). Then the Linux `run` contract: records on stdout, reattach by offset, exit in a control record. |
| `ctl attach --frames ID OFFSET` | The Linux `attach` contract. |
| `ctl kill ID` | Kill the command's whole process tree (a Job Object), and print the Linux kill reply. |
| `ctl tar-in PATH`, `ctl tar-out PATH` | Raw tar on stdin or stdout, with a bounded diagnostic on stderr, exactly as the Linux relay expects. PID 1 relays the bytes to the agent and never unpacks them itself. |
| `ctl screenshot` | QMP `screendump format=png` to a file in `/scratch/run`. PNG on stdout. This needs no guest cooperation, so it works when the guest is hung or at the sign-in screen. |
| `ctl reset R` | For the pending reset ID: fence execs and attachments, end live commands with `SANDBOX_RESET`, `quit` QEMU, discard the overlay and the VARS and TPM copies, then repeat startup steps 4–9 in the same Pod. Exit 0 only when the Pod is ready again. |

All verbs go through PID 1's Unix control socket. Status works at every active stage. Commands and copies require `SEEDING` or `RUNNING` and ready.
Screenshot requires `RUNNING`. Reset requires the matching pending row operation.

PID 1 records each reset ID's result for the life of the Pod. A repeated ID waits for or returns that result. A different concurrent reset gets
`409 WINDOWS_RESET_IN_PROGRESS`. The worker can reconcile an accepted reset after its WebSocket disappears.
A stop cancels access at once and prevents a late reset from returning the row to `RUNNING`.

**Watchdog.** These limits apply:
- Restore to agent ready: `bootTimeoutSeconds` (60 s by default), from QEMU launch or from accepting a reset.
- Pod startup and image problems: the existing `STARTING` deadline (5 min on .3). An image that is not pre-pulled does not fit inside it.
- When ready, every 5 s PID 1 checks the QEMU, passt and swtpm children, an agent heartbeat, and the overlay's allocated size.

PID 1 writes one bounded `{"reason":"…","message":"…"}` to `/dev/termination-log` in English. The reasons are:

| Reason | Cause |
| --- | --- |
| `BOOT_TIMEOUT` | No agent hello within the boot timeout. |
| `RESTORE_FAILED` | `migrate-incoming` failed, or the checkpoint does not match this QEMU, machine type or CPU. |
| `AGENT_OFFLINE` | Three consecutive missed 5 s heartbeats. |
| `AGENT_PROTOCOL` | The guest sent an oversized, malformed or out-of-sequence frame. |
| `GUEST_PANIC` | QMP `GUEST_PANICKED` (`pvpanic` or Hyper-V crash MSRs). |
| `QEMU_EXIT` | QEMU exited unexpectedly. |
| `HELPER_EXIT` | passt or swtpm exited. The message names which one. A passt that needs more than the profiles allow fails closed here. |
| `RESET_FAILED` | A reset could not restore and re-prove the machine. |
| `GUEST_CHECK_FAILED` | Clock skew, `C:` free space, or Secure Boot/TPM failed a post-restore check. |
| `DISK_FULL` | The overlay reached 14 GiB of its 15 GiB emptyDir. This ends with an English reason instead of a kubelet eviction. |
| `IMAGE_EXPIRED` | The evaluation clock ran out while running. |
| `NETWORK_UNCONFINED` | A §5 breach. |

Before first readiness the row fails with the reason. Afterwards the row records `LOST` with the reason and message as detail.
A proven network breach and a kubelet-reported OOM keep their own stop reasons. On SIGTERM PID 1 ends relays, quits QEMU, stops passt and swtpm, and reaps them all within the grace period.

## 7. Wire protocol

```text
runner: orbit sandbox exec / cp / screenshot / reset, bg_run {sandbox}
  → authenticated WSS GET /api/sandboxes/:id/exec?v=1&op=…
  → apiserver → Kubernetes pods/exec (container vm) → orbit-win-init ctl … → PID 1
  → virtio-serial port org.orbit.agent.0 → orbit-win-agent.exe in the guest
```

Authentication, account scoping, `X-Orbit-Session-Id`, the attachment cap and the 404 for unknown or foreign rows are unchanged.
Enforce the kind before dispatch.

**Kind/op matrix.** This replaces the two-way guard in `sandbox-exec.ts`:

| Op | LINUX | ANDROID | WINDOWS |
| --- | :-: | :-: | :-: |
| `run`, `attach`, `kill`, `tar-in`, `tar-out` | ✓ | ✗ `SANDBOX_ANDROID_ACTION_UNSUPPORTED` | ✓ |
| `mount`, `mount-attach`, `unmount` | ✓ | ✗ `SANDBOX_ANDROID_ACTION_UNSUPPORTED` | ✗ `SANDBOX_WINDOWS_ACTION_UNSUPPORTED` |
| `adb` | ✗ `SANDBOX_ANDROID_REQUIRED` | ✓ | ✗ `SANDBOX_WINDOWS_ACTION_UNSUPPORTED` |
| `emu-screenshot`, `emu-reset` | ✗ `SANDBOX_ANDROID_REQUIRED` | ✓ | ✓ |

Linux keeps the code `SANDBOX_ANDROID_REQUIRED` so that old runners still parse it. Only its message changes, to
"This operation requires an Android or Windows sandbox." (it stays "…an Android device." for `adb`). Every refusal is HTTP 400
with the operation and an English message (§8).

**Query parameters.** As on Linux, with `emu-screenshot` and `emu-reset&id=R` as on Android. Windows `run` accepts the
same `argv`, `cwd`, `tty`, `rows`, `cols` and `term`. With no `argv`, the command is an interactive `pwsh -NoLogo` in
`C:\work` on a ConPTY.

**Windows paths.** `cwd` and `tar-in`/`tar-out` `path` are checked after the row's kind is known. A Windows path must
be drive-absolute: `C:\…` or `C:/…`, where `C` is any drive letter. The following are refused with `400 SANDBOX_EXEC_BAD_REQUEST`
and "A Windows sandbox path is drive-absolute, as in C:/work/out.txt.":
- UNC paths (`\\host\…`) and the `\\?\` and `\\.\` prefixes;
- any `..` segment;
- a second `:` (an alternate data stream);
- a reserved device name in any segment (`CON`, `PRN`, `AUX`, `NUL`, `COM1`–`COM9`, `LPT1`–`LPT9`, with or without an extension);
- a NUL byte;
- more than 4,096 bytes.

The agent re-checks the path, refuses reparse points on extraction, and normalizes `/` to `\`.

**WebSocket frames.** These are unchanged. The Linux records (`kind:u8 | payload`, at most 1 MiB, kinds 0–3) carry `run`,
`attach`, `kill` and `tar`. The Android frames carry screenshot (kind 1 PNG chunks, 32 MiB ceiling) and reset.
Close codes 1000, 1002, 1009, 1011 and 1012, and reattach after a handover, behave as on Linux.

**The `run` request record.** On the Kubernetes stream, `ctl run --frames` reads one kind 3 record first:
`{"argv":[…],"cwd":"C:\\work","env":["K=V",…],"tty":false,"rows":24,"cols":80}`. The record is at most 64 KiB, and argv stays under the relay's
existing byte limit. PID 1 refuses a missing or second request record. After it come the Linux records:
- `kind:u8 | length:u32be | payload`;
- data kinds 0 (stdin), 1 (stdout) and 2 (stderr);
- kind 3 for `started`, `exit`, `error` and `resize`.

**The agent channel.** PID 1 and `orbit-win-agent.exe` share one virtio-serial port. They multiplex many calls over it, so a long `bg_run` and a
large `cp` share the port without blocking each other. Each frame is:

```text
stream:u32be | kind:u8 | length:u32be | payload      (payload ≤ 64 KiB)
```

| Stream | Use |
| --- | --- |
| 0 | Agent control, as kind 3 JSON: `hello` {`proto`:1, `profile`, `agentVersion`} on connect, `ping`/`pong` every 5 s, `set-time` {`utc`}, `post-restore`, `check` {`name`, `ok`, `detail`} and `df`. |
| N > 0 | One ctl call. PID 1 opens it with kind 3 `{"open":{…}}`, carrying the `ctlRequest` fields of `src/sandbox-init/protocol.go`: `op` (`run`, `attach`, `kill`, `tar-in`, `tar-out` or `status`), `argv`, `cwd`, `env`, `tty`, `rows`, `cols`, `id`, `offset` and `path`. Kinds 0–3 then mean what they mean in sandbox-init, and the call ends with kind 3 `exit` or `error`. Only PID 1 opens streams. Stream IDs are never reused within one agent connection. |

- **Flow control.** Each direction of each stream starts with 256 KiB of credit. A receiver grants more with kind 3
  `{"credit":N}` after consuming bytes. A sender with no credit stops reading its source. One stalled stream never blocks another.
- **A second port only if W4 needs it.** One port carries everything in v1. If W4 measures a 1 GiB copy below 50 MB/s, add a second port,
  `org.orbit.agent.1`, for tar streams only, with the same framing.
- **Limits.** PID 1 enforces at most 32 open streams, 16 KiB per control payload and 64 KiB per data payload.
  It refuses frames on unopened streams, `open` from the guest and data after `exit`. Any violation ends the machine with `AGENT_PROTOCOL`.
- **Command store.** The agent keeps each command's output in `C:\orbit\exec\<id>\output`, in the same record format
  and offsets as sandbox-init. Client offsets, reattach after a 1011 or 1012 handover, `KILLED`, `KILLED_UNATTACHED`
  and `SANDBOX_STOPPED` therefore behave exactly as on Linux. A reset adds the end reason `SANDBOX_RESET`.
- **Agent ops.** `run` uses `CreateProcess` with the argv quoted by Windows rules, or ConPTY when `tty`. Each command runs in its own Job Object, and `kill` ends the whole tree.
  `tar-in` and `tar-out` use Go's `archive/tar` with the path rules above. `set-time` (with `SeSystemtimePrivilege`) and `df` are supervisor-only.
- **Where the agent runs.** It starts as a logon scheduled task with highest privileges in the autologon user's interactive session, not as a session-0 service.
  Session 0 has no desktop, and console processes started there can fail to initialize (0xC0000142). Running in the user's session also makes GUI apps started by commands appear in screenshots.

**Handover.** No change. Command offsets and reattach work as on Linux. A truncated screenshot is retried whole. An interrupted reset is retried only with the same `R`.

## 8. API, runner and owner surfaces

**Create.** The runner and owner sandbox POST routes accept `kind: WINDOWS` and `profile` (`win11-dev`, the Windows
default and its only value). `purpose`, `ttlMinutes` and the eligibility, account-switch and permission-mode checks are unchanged.
`seed: checkout` is accepted. A size or image override is `400 WINDOWS_PROFILE_FIXED`. A Windows profile on a Linux or Android create is a 400.
The DTO's kind enum gains `WINDOWS`. `SandboxView.profile` is `androidProfile ?? windowsProfile`. For Windows, `diskGiB=0`,
`diskUsedBytes=null` and `purgeAt=null`. Old payloads without `kind` render as Linux. Native clients must tolerate
the new enum value without crashing.

| Runner CLI | Contract |
| --- | --- |
| `orbit sandbox create --kind windows [--profile win11-dev] [--seed checkout] --purpose "…"` | Prints the ID and the starting or queued state. Also `--ttl-minutes` and `--json`. |
| `orbit sandbox exec <id> [-- CMD ARG…]` | Runs the argv in the guest. With no command, opens an interactive `pwsh` on a ConPTY. Use `cmd /c …` for batch files. |
| `orbit sandbox cp <id>:C:/work/out.txt ./out.txt` and the reverse | Splits at the first colon, as today. Only the absolute-path check (`sandbox_copy.go`) becomes kind-aware. It accepts §7's drive-absolute form for Windows and still requires `/` for Linux. |
| `orbit sandbox screenshot <id> --out PATH` | Android's contract: a temporary file, a complete PNG and exit frame, then an atomic rename. |
| `orbit sandbox reset <id>` | Android's contract: one ID per invocation, kept across retries. After the reset, the checkout and installed programs are gone. Seed again with `cp`. |
| `orbit sandbox adb <id>` | Refused locally before any socket opens: "This sandbox runs Windows. Use orbit sandbox exec." |

**bg_run.** For a Windows sandbox, `sandboxJobArgv` runs:

```text
orbit sandbox exec <id> -- pwsh -NoLogo -NoProfile -NonInteractive -Command <script>
```

Here `<script>` changes to `C:\work` when it exists, runs the command, and exits with `$LASTEXITCODE`, or 1 when the command threw.
The runner learns the kind from the create receipt or one `GET /api/sandboxes/:id`, cached per job, and never guesses from the ID.
Output, citing a `bgj_…`, reattach and kill work as on Linux.

**Seed.** The runner-side bundle and the `tar-in` path are reused. Only the placement script changes, to PowerShell:
`git clone` the bundle into `C:\work`, then apply the uncommitted changes. The same `.env` warning applies.

**MCP.** `sandbox_create.inputSchema` takes `kind: enum["linux","android","windows"]` and
`profile: enum["api36-phone","api36-tablet","win11-dev"]`, validated per kind. The shared output schema
gains `kind: WINDOWS`. `sandbox_wake` and `sandbox_mount` stay Linux-only. The guide documents pwsh semantics for
`bg_run {sandbox}` and says "Windows paths are C:/work/…".

```json
{"kind":"windows","profile":"win11-dev","purpose":"Check the Electron window on Windows 11","seed":"checkout","ttlMinutes":60}
```

**Refusals.** All codes and their English messages:

| Attempt or condition | Code | Message |
| --- | --- | --- |
| `wake` / `sandbox_wake`, including an owned purged machine | `400 SANDBOX_WINDOWS_ACTION_UNSUPPORTED` | "Windows sandboxes are discarded on stop. Create a new Windows sandbox." |
| `mount` options, mount, reattach or unmount | `400 SANDBOX_WINDOWS_ACTION_UNSUPPORTED` | "Worktree mounts require a Linux sandbox. Use --seed checkout or orbit sandbox cp." |
| `adb` | `400 SANDBOX_WINDOWS_ACTION_UNSUPPORTED` | "This sandbox runs Windows. Use orbit sandbox exec." |
| Screenshot or reset on Linux | `400 SANDBOX_ANDROID_REQUIRED` | "This operation requires an Android or Windows sandbox." |
| Profile outside D2 | `400 WINDOWS_PROFILE_UNKNOWN` | "The Windows profile is win11-dev." |
| Image or size override | `400 WINDOWS_PROFILE_FIXED` | "A Windows sandbox's image and size come from its profile." |
| A path that is not drive-absolute | `400 SANDBOX_EXEC_BAD_REQUEST` | "A Windows sandbox path is drive-absolute, as in C:/work/out.txt." |
| Windows off | `403 WINDOWS_SANDBOX_DISABLED` | "Windows sandboxes are turned off on this deployment." |
| Invalid configuration | `503 WINDOWS_PROFILE_INVALID` | "Windows sandboxes are misconfigured: <field>: <reason>." |
| No KVM | `503 WINDOWS_KVM_UNAVAILABLE` | "No KVM node is available for Windows sandboxes." |
| Readiness | `503 WINDOWS_READINESS_UNPROVEN` | "Windows sandboxes are not proven safe right now: <failed check>." |
| A second reset | `409 WINDOWS_RESET_IN_PROGRESS` | "This Windows sandbox is already resetting." |
| CONNECT outside the allowlist | `WINDOWS_EXEC_REFUSED` (admission) | "The sandbox does not authorize this command." |
| Not running | `409 SANDBOX_NOT_RUNNING` | Unchanged. |

Runner-only operations validate the kind and refuse locally before reading the checkout or spawning a job.
Direct HTTP, WebSocket and Kubernetes paths enforce their own checks. Another account still gets 404.

**Web copy.** A mock board comes first (`docs/mocks/windows-sandbox/`), and work waits for the owner's OK. The copy:
- The Session Sandboxes strip and Settings → Sandboxes show the purpose and "Windows · win11-dev".
- Queued rows read "Queued · position N".
- The stop confirmation reads "Stopping this Windows sandbox deletes its files and installed programs."
- "Resetting" shows during a reset. Purged history reads "Stopped · Files deleted" with the stop reason.
- Windows has no disk retention date, **Wake**, mount action or viewer.

## 9. Operator prerequisites, licensing and rollout checks

1. **Node checks on workstation.** Verify:
   - the selector and runc;
   - non-root access to `/dev/kvm` with GID 105;
   - the device plugin advertising **two** slots;
   - local NVMe backing kubelet ephemeral storage and containerd (`/var/lib/rancher/k3s/agent/containerd` on `/`).

   Never stage or read a checkpoint from the `data` ZFS pool.
2. **Security profiles.** Install `/var/lib/kubelet/seccomp/profiles/orbit-win-passt.json`, and load the AppArmor profile
   `orbit-win-passt` at boot (from `/etc/apparmor.d/`). A Pod on a node without them stays in `CreateContainerError`.
   Re-qualify both on any passt, containerd or kernel upgrade, because a passt that needs more fails closed.
   Where the kernel's AppArmor mediates user namespaces, the AppArmor profile also needs a `userns,` rule. That applies on 6.7+ kernels, and
   `node-profiles.sh` adds it there. It refuses where `kernel.apparmor_restrict_unprivileged_userns` is 1, which was not qualified.
   W4 checks the running kernel and that sysctl on .3 before installing the profile.
3. **Quota.** Patch `sandbox-budget` `requests.ephemeral-storage` and `limits.ephemeral-storage` from 8Gi to **40Gi**, with the owner's approval.
   CPU, memory and Pods are unchanged. The manager never changes the quota.
4. **Disk headroom on `/`. This is a prerequisite, and it is not met today.** `/` is at 83.04 %, and kubelet image GC starts at 85 %.
   - One revision of `win11-dev` takes 29.32 GiB. Rolling to a new revision adds at most one more, 58.64 GiB at the peak.
   - Keeping `/` at or under 80 % means freeing **57.76 GiB** at steady state, and **87.08 GiB** to roll it monthly.
   - Retire the old revision after its rows drain.

   The owner decides how to make that room on .3: prune, a larger disk, or a dedicated node (O3). No native pull may happen before that.
5. **Images.** Build the profile on .3 itself (named CPU model, pinned machine type) from `image.lock`. Publish it by digest to
   `10.66.0.3:30500` and pre-pull it on .3. Optionally pre-read its `clean.state` once on the node after the pull,
   outside any Pod, so that restores read from memory. Qualify four consecutive fresh creates at **< 30 s from
   Pod creation to agent ready and §5's checks**, and a reset at < 20 s, at the shipping limits. W4 recorded the native pull time and the
   containerd-store restore in §1. Its fresh creates (24.4–31.6 s for the published image, 24.4–35.1 s on night 1) and its resets (21.3 s and 23.7 s)
   do not meet these targets yet. W8's were slower again (creates 32.1–38.6 s, resets 35.1–37.7 s): the restored guest's
   clock jumps by the image's age at `set-time`, and Windows then ran the scheduled tasks that fell due, starving PID
   1's checks (12.7 s → 24.5 s median). The cost comes once per restore and plateaus after a day of age; a 30-day jump
   adds little. The image therefore disables those tasks at provisioning (the list and what stays on are in the image
   [README](../deploy/managed-runner/windows-sandbox-image/README.md#restore-time-tasks); recheck it at each monthly
   rebuild), PID 1 runs the checks after `set-time` side by side, and qualification includes a create and a reset with
   the clock moved 30 days ahead (`ORBIT_WINDOWS_CLOCK_OFFSET_SECONDS`, a lab-only setting that admission never lets
   into a production Pod).
6. **Deploy and lab.** Apply the schema, then deploy kind-aware readers, workers, relay, admission and clients before
   enabling Windows. In the lab and in a `.3` scratch namespace (W8), verify:
   - only the allowed shapes pass;
   - the canary completes;
   - the guest probes have §5's outcomes;
   - Linux and Android readiness and lifecycles still pass with Windows disabled or broken;
   - one Windows machine beside Android, two Windows machines, a third queued for a KVM slot, queue and cancellation;
   - reset racing stop, idle and TTL expiry, and every watchdog reason.
7. **Production (W9).** Back up the profile, add `sandbox.windows`, and recreate the apiserver. Verify the live canary and the security matrix.
   Then pass one real test: `bg_run {sandbox}` running `go test` of `src/runner-go` on a seeded checkout. Also verify:
   - a GUI screenshot;
   - a reset that removes a marker file and an installed program and keeps the Pod UID and TTL;
   - a handover during a running command that keeps its output.

   Update [Sandbox operations](sandbox-operations.md) and the [.3 deployment record](managed-runner-k3s-xfs-deployment.md).

**Licensing posture (O1).** The profile runs a Microsoft **evaluation** edition: Windows 11 Enterprise Evaluation
(90 days). It serves **only the owner's own account**. The deployment's
account eligibility must keep every other account off `kind=WINDOWS`. Images are rebuilt **monthly after Patch Tuesday**, which also
renews the evaluation clock. The canary refuses a profile with fewer than 14 days left, so a missed rebuild ends in a
refusal, never in an expired guest. Before any other account gets Windows, the owner settles production licensing (for example
SPLA through a provider). Windows 11 on hosted hardware is a restricted case. This document records the posture.
It is not legal advice.

To turn off Windows, set `sandbox.windows.enabled=false`. That refuses new creates, cancels the queue, closes relays and purges
live machines. Then retire the image pins and free their disk. Keep the migrations and kind-aware sweeps. The parent sandbox
switch controls all three kinds.
