# Orbit Cloud Android sandboxes (v1)

An Android sandbox gives a session a clean, headless device for installing APKs, running instrumentation,
testing against a runner-local fixture and taking screenshots. The account owns the device. The runner can
be on Linux, macOS or Windows. The emulator runs on Orbit Cloud.

## 1. Decisions

| Decision | v1 contract |
| --- | --- |
| D1 · Lifetime | One ephemeral Pod per device. Restore the image's `clean` snapshot into thin writable overlays on local NVMe. Reset the live device in place. Stop discards its state. Android has no Ceph PVC, kept storage or `sandbox_wake`. |
| D2 · Profiles | Offer exactly `api36-phone` (default for Android) and `api36-tablet`. Each selects an Orbit image pinned by digest, built from the official API 36 x86_64 Play Store **user** image, with GMS, Gboard and SwiftShader. |
| D3 · Size and quota | Both profiles request **2 CPU, 8 GiB memory, 2 GiB ephemeral storage and one KVM slot**. CPU may burst to 4 cores. Memory and ephemeral limits equal requests. An Android create takes one of two account places and queues under S29 when the cluster is full. |
| D4 · Node | Ship on **workstation (.3)** under its current `sandbox-budget`. One Android Pod leaves room for Linux work. Two fit when competing requests have freed enough room. The scheduler decides each placement. |
| D5 · Interaction | Use authenticated ADB over the sandbox exec WebSocket, including `adb reverse`, plus one-shot PNG capture and reset. The live web viewer is deferred to v1.1. |

The Linux design supplies the account boundary, sandbox switches, queue, core-hours, history and exec gateway.
Android adds a second Pod shape and a kind-specific readiness gate. [Linux sandbox design](sandbox-design.md)

### What A1b measured

| On .3, 2026-12-07 | Observation |
| --- | --- |
| Node | `/dev/kvm`, **23.64 GiB** available RAM, **129.48 GiB** free local NVMe. The plugin advertised at least two schedulable logical KVM slots. |
| Shared namespace | `sandbox-budget` allows **4 CPU requests / 32 GiB RAM / 8 GiB ephemeral storage**. The last two totals apply to both requests and limits. |
| Rev 1, cold boot | **45.7–52.6 s** to ADB and package-service readiness. Quick Boot took 11.61–34.68 s in the earlier trials. A fresh Pod that first extracted the seed took 22.05 s. |
| Revs 2/3, fresh Pod creation to authenticated ADB + working `pm` | **13.38, 13.21, 17.30 and 17.14 s**, respectively. All four were under 20 s. The image was already on the node and the Pods ran consecutively. |
| Revs 2/3, SwiftShader startup maxima | **4.21 GiB** Pod RAM, **3.81** sampled CPU cores, **92.13 MiB** sampled scratch. The uncompressed, read-only AVD and thin CoW disks needed only a small writable copy of VM-state cache (68.7 MiB). |
| Rev 1, heavy instrumentation and extracted seed | **7.00 GiB** peak Pod RAM, **4.12** sampled CPU cores, **4.34 GiB** scratch. An 8 GiB ephemeral limit in the spike consumed the whole namespace allowance. |

The Play Store build passed an Orbit instrumentation test and produced a PNG with the snapshot-authorized
host key. A new key after restore failed authentication. The earlier `google_apis` userdebug guest had
`ro.adb.secure=0` and accepted unauthenticated ADB. From inside the secure guest, the console refused
a protected command, gRPC rejected a missing token, and an independent ADB client received
`device unauthorized` for `shell id` via `10.0.2.2:5555`. Private endpoints and cluster DNS were blocked, public DNS
and HTTPS succeeded, and teardown left zero spike Pods, PVCs or Secrets. [A1b and its revision history](orbit-task:35AHz12EJOpsvK5qnlKSw) · [Initial report](orbit-attachment:35AIkili28QQHyVHFoKXD) · [Secure thin-overlay report](orbit-attachment:35AJcGalPWYmRWj0AkM8P)

### What fits

| Android Pods | CPU requests | RAM | Ephemeral | Slots | Shared quota left for other Pods (CPU / RAM / ephemeral) |
| ---: | ---: | ---: | ---: | ---: | --- |
| 1 | 2 | 8 GiB | 2 GiB | 1 | 2 / 24 GiB / 6 GiB |
| 2 | 4 | 16 GiB | 4 GiB | 2 | 0 / 16 GiB / 4 GiB |

These are placement figures with an otherwise empty quota. The namespace caps `requests.cpu` and has
no `limits.cpu` entry. At the measured node headroom, two memory
requests leave **7.64 GiB** before other work or node reserves. The scheduler also needs allocatable memory,
local storage and Pod slots. The 8 GiB limit leaves 1 GiB above the heavy test's peak. CPU bursts above
4 cores will throttle, and two Pods can contend for CPU. Concurrent latency, image-pull time and the
tablet's footprint at the shipping limits require separate rollout measurements. Size the image cache
separately from `emptyDir`, and include container logs in the Pod's ephemeral budget.

Keep the shared quota at 4 / 32 / 8 for v1. Thin overlays bring startup scratch down from 4.34 GiB to about
92 MiB, which is the basis for budgeting 2 GiB per Pod and leaving storage for Linux. CPU is the
first shared constraint at two devices. If two devices must run **alongside** ongoing Linux work at guaranteed
capacity, provision a dedicated Linux/amd64 KVM node with at least two slots, 4 allocatable cores for requests
(8 for simultaneous full bursts), 16 GiB allocatable Pod RAM and 4 GiB allocatable ephemeral storage in
addition to image cache and host reserves. Also budget the extra requests in the shared namespace. Adding
a node alone cannot admit a fifth requested core. A dedicated node is a capacity expansion after v1.

## 2. Profiles, images and credentials

The Kubernetes managed-runner profile gains optional `sandbox.android`. Its absence or `enabled: false`
turns off Android. The deployment sandbox switch, account preference and eligibility still apply. Parse
the Android block independently. An invalid enabled block disables Android and gives the operator the field
and reason. Linux readiness continues to use its own runtime, storage and network checks.

| Field in `sandbox.android` | Required value or source when enabled |
| --- | --- |
| `enabled` | Boolean. |
| `nodeSelector` | Exact map for the approved pool. On .3, `kubernetes.io/hostname=workstation`, `kubernetes.io/os=linux`, `kubernetes.io/arch=amd64`. |
| `kvmResourceName`, `kvmGid` | The device plugin's qualified resource name (deploy as `devices.kubevirt.io/kvm`) and the numeric nonzero group owning the allocated device on the selected node. |
| `profiles` | Map keyed by the two D2 identifiers. Each entry has `image` (trusted registry/repository plus full `@sha256:` and 64 hex digits), `adbKeySecret` (immutable, versioned Secret name for that digest), `cpuMillis: 2000`, `cpuLimitMillis: 4000`, `memoryMiB: 8192`, `ephemeralMiB: 2048`. These values bypass Linux CPU scaling and disk sizing. |
| `canary` | Defaults of `intervalSeconds: 600`, `deadlineSeconds: 180`, `bootTimeoutSeconds: 120`. Positive whole seconds, with the canary deadline greater than the boot timeout. Probes use the parent sandbox's blocked CIDRs, listening probe targets, cluster DNS and public resolvers. |

Reject missing required values, unknown profiles, floating image tags, unqualified device names, an empty
selector or probe set, and sizes outside D3. These are operator inputs. A create can select only a profile.

**Image build.** Pin the SDK system-image revision (`system-images;android-36;google_apis_playstore;x86_64`),
emulator and platform-tools revisions, AVD hardware configuration and supervisor binary in the build manifest.
The v1 AVD recipes use a 1080 × 2400 portrait display at 420 dpi for the phone and a 2560 × 1600
landscape display at 320 dpi for the tablet. This gives Android distinct phone and large-screen layouts.
Boot each on compatible KVM hardware. Verify `ro.build.type=user` and
`ro.adb.secure=1`, finish setup, dismiss the stylus tip, disable animations and ready Gboard. Capture
`clean` without an account, user APKs or live runner connections. Include every writable guest disk in the
checkpoint. A change to the emulator, guest, device configuration or key requires a new qualified image.
[Android snapshot compatibility](https://developer.android.com/studio/run/emulator-snapshots)

**Key binding.** The trusted image build generates a distinct ADB keypair per profile revision and authorizes
the **public** key before capturing `clean`. Record its fingerprint in the read-only image. Deliver the
private key separately to an immutable Kubernetes Secret, field `adbkey`, in the sandbox namespace. Keep
private bytes out of the build context, image layers, AVD, snapshot, Android filesystem, runner and logs.
At startup PID 1 verifies the mounted key against the fingerprint and proves an authenticated shell works.
Never enroll a key at run time. Rotate by publishing a new snapshot, digest and matching Secret together.
Drain queued and live rows pinned to the old revision before removing the old pin or retiring its Secret.
A mismatch during a queue retry fails the create. A Pod stop never deletes a shared
profile Secret. [A1b key replacement result](orbit-task:35AHz12EJOpsvK5qnlKSw)

**Disk layout.** Ship the unpacked AVD, its backing disks and snapshot in the read-only image. PID 1
materializes the AVD's writable metadata, required VM-state cache and thin qcow2 overlays under
`/scratch`. Backing files always resolve inside the pinned image. Guest writes, locks, runtime files and
logs go to Pod-local storage. The image directs HOME, temporary files (including `/tmp`), the AVD data path
and emulator discovery files there. No seed archive extraction or full userdata copy occurs on create.
Disable automatic snapshot saves. A restore failure ends startup with its reason. Cold boot is a build step.

## 3. Data, admission for capacity and lifetime

Add `enum ManagedSandboxKind { LINUX, ANDROID }`, `ManagedSandbox.kind NOT NULL DEFAULT LINUX`,
`androidProfile String?` and make `pvcName String?` in Prisma and PostgreSQL. Existing rows and creates
with kind omitted are Linux. Map the enum to `managed_sandbox_kind` and the fields to `kind`,
`android_profile` and `pvc_name` on `managed_sandbox`. Enforce the following row shapes in the database.

| Kind | Required row shape |
| --- | --- |
| `LINUX` | `androidProfile IS NULL`, `pvcName IS NOT NULL`. Preserve the existing deployment/PVC unique index and Linux reservation rules. |
| `ANDROID` | `androidProfile IS NOT NULL` and in the two-profile allowlist, `pvcName IS NULL`, `diskGiB=reservedDiskGiB=reservedAttachments=0`, `seedRequested=false`. Freeze the selected image ref, digest and D3 size on create. |

An admitted Android create holds `reservedCpu=2000`, `reservedMemoryMiB=8192`,
`reservedEphemeralMiB=2048`, `reservedPods=1` on the row. Queuing preserves its size and position.
The cluster allocates resources only to an admitted Pod. A final release zeroes compute, wakes the queue
and leaves the profile and metering history readable. Guard every PVC operation by kind, including sweep,
account deletion, orphan reconciliation and disk accounting. Android rows neither consume the kept-volume
limit nor recycle another sandbox at that limit. [Current schema](../src/apiserver/prisma/schema.prisma) · [Capacity transactions](../src/apiserver/src/managed-runners/managed-sandbox-capacity.ts)

**Account admission.** For an Android create, under the existing account transaction lock, count rows of
either kind holding a compute reservation, including queued and stopping rows. At two or more, return
`409 SANDBOX_RUNNING_LIMIT` before writing a row. This admits one Android device beside one Linux build
sandbox, or two devices on their own. The check applies on the Android create path. Linux admissions follow
the owner's 2026-12-06 decision removing their per-account running cap. The administrator's largest-sandbox
setting also applies to Android's 2 requested cores. Cluster pressure after admission joins S29.
[Linux capacity decision](sandbox-design.md#owner-decision-2026-12-06-no-per-account-running-cap)

```text
create → STARTING or QUEUED
QUEUED ⇄ STARTING → RUNNING ⇄ STOPPING → PURGED
```

| Event | Transition and durable effect |
| --- | --- |
| Create or capacity retry | Start directly at `STARTING`, or `QUEUED` at the call. Skip `RESOLVING`, `PROVISIONING`, `UNPACKING` and `SEEDING`. A deterministic run-Pod name makes retries safe. |
| No room | Reuse S29 order, lease, position, notices and queue events. Kubernetes `403 exceeded quota` queues with cause `QUOTA`. After 30 s of scheduler `Unschedulable`, delete the pending Pod and queue with `SCHEDULER`. An earlier request or waiting canary queues at the call with `BEHIND`. The queue holds no Pod in steady state, has no deadline and consumes no core-hours. |
| Ready | After the supervisor's checks in §5, compare-and-set `STARTING → RUNNING`. In one transaction set `hasRun`, start the TTL and open one `ManagedSandboxRun(cpu=2000)`. Bill requested cores × elapsed hours. A Pod in Kubernetes phase Running alone cannot start billing. |
| Reset | Under the row lock, record the reset ID in `ManagedSandboxExec` and move `RUNNING → STOPPING` with **null** `stopReason`. This is the reversible edge. The same Pod reloads `clean`. Successful, verified reset returns to `RUNNING` with the original TTL, run and reservations. No stop event or second billable run. |
| Stop or delete | Owner, session end, idle, TTL, switch-off, eviction or explicit delete sets a **non-null** stop reason, including during reset. Close execs and the open run once when recording stop. Delete the Pod, confirm its absence, release compute and write `PURGED` and `purgedAt`. `purgeAt` stays null. Automatic discard records the stop reason and a PURGED event with null purge reason. An explicit delete retains the existing actor's purge reason. |
| Cancel or fail before ready | Stop a queued/starting request through terminal teardown, cancelling its queue entry. A boot failure or S29's proven `CANNOT_FIT` ends `FAILED` with a reason and zero resources after cleanup. A failed row is available for diagnosis. It cannot be woken. |

S29 retries on a release and on its periodic pass. Preserve the original request time and compare requests
for the kind of capacity refused. A KVM-only refusal cannot hold a Linux request behind it. Only the
existing repeated quota refusal in an otherwise empty namespace establishes `SANDBOX_NO_CAPACITY`.
Node contention alone stays queued. A missing device plugin or failing security canary is a readiness
refusal (§5). [Queue and cannot-fit rules](sandbox-design.md#16-the-no-room-queue-s29)

TTL defaults to 120 min and can be extended to 480 min from initial readiness. Idle stop is due after
15 min without an attached client, active operation or work in the owning session. An attached ADB transport
counts as a client even between commands. A queued row keeps no runner awake. Stop always wins a race with
reset. The worker resumes an interrupted reset by its recorded ID, and retries Pod deletion after a handover.
Check the row, Pod UID and expected state before reconciling. Never recreate a lost running Pod as a blank
device. `LOST`, `OUT_OF_MEMORY` and `NETWORK_UNCONFINED` carry the observed cause into history. There is
no Android `STOPPED` or `WAKING` state and no 30-day device retention.

## 4. Kubernetes boundary

This is the complete Android run-Pod template on .3, before API-server defaults. Uppercase substitutions
are typed inputs to the builder. `ID` is the row's internal UUID, `DEPLOYMENT` its deployment,
`PROFILE` its stored profile, and `IMAGE` its full approved digest reference. `KEY_SECRET` comes from
that exact profile revision. `KVM_GID` is the operator-verified integer. `TARGETS` is the parent profile's
comma-separated listening endpoints including cluster DNS, and `CLUSTER_DNS` is its DNS endpoint. The
operator verifies that the node's default OCI runtime is runc. Omit `runtimeClassName` to select it.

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
    orbit.dev/sandbox-kind: android
    orbit.dev/android-profile: ${PROFILE}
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
    - name: emulator
      image: ${IMAGE}
      imagePullPolicy: IfNotPresent
      command: ["/.orbit/orbit-emu-init", "serve"]
      env:
        - {name: ORBIT_SANDBOX_PROBE_TARGETS, value: "${TARGETS}"}
        - {name: ORBIT_SANDBOX_CLUSTER_DNS, value: "${CLUSTER_DNS}"}
        - {name: ORBIT_SANDBOX_RESOLVERS, value: "1.1.1.1,8.8.8.8"}
        - {name: ORBIT_ANDROID_BOOT_TIMEOUT_SECONDS, value: "${BOOT_TIMEOUT}"}
      resources:
        requests: {cpu: "2", memory: 8Gi, ephemeral-storage: 2Gi, devices.kubevirt.io/kvm: "1"}
        limits:   {cpu: "4", memory: 8Gi, ephemeral-storage: 2Gi, devices.kubevirt.io/kvm: "1"}
      securityContext:
        privileged: false
        allowPrivilegeEscalation: false
        readOnlyRootFilesystem: true
        capabilities: {drop: ["ALL"]}
      volumeMounts:
        - {name: scratch, mountPath: /scratch}
        - {name: adb-key, mountPath: /run/orbit/adb-key, readOnly: true}
  volumes:
    - name: scratch
      emptyDir: {sizeLimit: 1792Mi}
    - name: adb-key
      secret:
        secretName: ${KEY_SECRET}
        optional: false
        defaultMode: 0440
        items: [{key: adbkey, path: adbkey}]
```

The device plugin supplies only `/dev/kvm`. Its group grants device access. The separate `fsGroup` permits
UID 10001 to read the projected key and write scratch. The disk-backed `emptyDir` leaves 256 MiB of the
2 GiB limit for logs and other Pod-local charges. `BOOT_TIMEOUT` is the profile's boot timeout in seconds.
Profile-derived fields, including the KVM resource key, must match on both sides of admission. Android
uses no port declarations, Service, host devices via `hostPath`, GPU, init container, sidecar or PVC.

**Canary shape.** Build the same Pod for each profile with these substitutions. Name it
`sandbox-android-canary-<uuid>`, omit the sandbox-ID label and set `orbit.dev/sandbox-pod=canary`,
replace `serve` with `canary`, and set `activeDeadlineSeconds` from `canary.deadlineSeconds`.
It uses the actual profile image, key, selector, resources and policy. PID 1 performs the §5 proofs and
exits. There is no user row, exec relay or billing. Delete it after success, failure or a no-room retry.

**Admission.** Extend the existing fail-closed sandbox Pod and exec webhooks. Both the manager and the
validating webhook build the template from the same row and trusted deployment profile.

- On CREATE, require the enabled deployment's sandbox-manager identity and namespace. Resolve the UUID
  from the name and load the row. Require `kind=ANDROID`, matching deployment/profile/digest, null PVC,
  the D3 reservation and `STARTING` (or `QUEUED` from `STARTING` for a queue retry). A canary gets only
  its separate deterministic template for a configured profile. A Linux row cannot authorize an Android
  Pod by changing a label.
- Compare the entire normalized spec and metadata labels. Allow only the builder's documented Kubernetes
  defaults. Reject changes to image or pull policy, command, arguments, env, volumes, mount modes/Secret
  name or items, node selector, device count, sizing, runtime, DNS or security context. Reject extra
  containers, capabilities, host namespaces, ports, projected credentials, annotations, owners and
  finalizers. Deny resize and ephemeral containers. For ordinary UPDATE compare old/new shape, allowing
  Kubernetes status and scheduler binding through their own subresources.
- On manager CONNECT, resolve the owning row before selecting the Linux or Android guard. For Android
  require the expected live run Pod and container `emulator`, `tty=false`, and an exact §6 `ctl` argv
  appropriate to that row's state. No arbitrary exec, shell, `attach`, `portforward` or exec into
  a canary. The Pod's default service account has no workload permissions. The manager's scoped Role
  grants no access to Secret contents. Add read-only `get` on the configured
  Node by name for readiness. Only the operator provisions Secrets or the device plugin.

Use a closed comparison even for the fields the renderer omits. Kubernetes refusing a malicious Pod and
the relay refusing an unsupported operation are independent checks. [Pod builder and default comparison](../src/apiserver/src/managed-runners/managed-sandbox-pods.ts) · [Admission decisions](../src/apiserver/src/managed-runners/managed-runner-admission.ts)

## 5. Network and readiness

Apply `sandbox-egress` to **all** Pods in `orbit-cloud-sandboxes`. Empty ingress. Egress permits public
IPv4 only, with all special-use ranges in the checked-in template and every `sandboxBlockedCidrs` entry
excluded. Include private, cluster, service, Pod and node ranges, all node and Ceph addresses (including
public interfaces), link-local/metadata and deployment-specific infrastructure. Allow no IPv6 or cluster
DNS path. DNS uses only 1.1.1.1 and 8.8.8.8 on .3. The manager reaches the supervisor via Kubernetes
`pods/exec` under RBAC. [NetworkPolicy template](../deploy/managed-runner/sandbox/network-policy.template.json)

The Android guest's `10.0.2.2` aliases **the outer Pod's loopback**. Namespace egress policy cannot
separate those two endpoints. The emulator console and `-grpc` listen on **TCP loopback**. A TCP connect
can succeed even when the protected operation is refused. [Android Emulator network addresses](https://developer.android.com/studio/run/emulator-networking-address)

| From the untrusted Android guest | Required result and control |
| --- | --- |
| `10.0.2.2:5554` · console | A protected console command is refused without its token. Before emulator launch, generate 32 random bytes per Pod and write their hex encoding to `$HOME/.emulator_console_auth_token` with mode `0600` in a `0700` outer home. |
| `10.0.2.2:8554` · gRPC | Screenshot and snapshot control refuse missing or invalid authorization. Launch with `-grpc 8554 -grpc-use-jwt`. PID 1 generates a per-Pod ES256 signing key, installs only its public JWK in the emulator's outer discovery directory and uses 60-second, method-scoped JWTs. Both the discovery directory and signing material are private to the Pod UID. |
| `10.0.2.2:5555` · adbd | An independent guest-side ADB client with an unknown key gets `device unauthorized` for a shell. The guest enforces `ro.adb.secure=1`. Only the snapshot-authorized outer client authenticates unattended. |
| Supervisor and host ADB server | No guest-reachable TCP listener. Supervisor IPC uses a mode-`0600` Unix socket in `/scratch/run` (directory `0700`). Any internal adb server uses an outer-only Unix socket. Keep TCP 5037 closed. |

Disable host-folder shares, key forwarding and guest access to emulator discovery files, scratch paths and
the Secret mount. The guest sees its virtual disks. The runner's intentionally created `adb reverse` to
its local test fixture belongs to that ADB connection. It grants no service on the outer Pod. The apiserver
never exposes emulator console, emulator gRPC, an ADB server smart socket or a generic TCP destination.
[Emulator gRPC authentication](https://android.googlesource.com/platform/external/qemu/+/686efa16baf59d776cadc3f975d12570fe44bbb9/android/android-grpc/docs/)

**Readiness belongs to the kind.** Keep Android readiness per deployment/profile, including its last
successful canary and any subsequent breach. A Linux gVisor or StorageClass result cannot authorize or
disable Android. An Android canary waiting for KVM cannot suspend Linux starts or the Linux queue pass.

| Create-time condition after the normal account and deployment gates | Result |
| --- | --- |
| Android omitted/off | `403 ANDROID_SANDBOX_DISABLED`. |
| Invalid enabled profile configuration | `503 ANDROID_PROFILE_INVALID`. A caller naming a profile outside D2 receives `400 ANDROID_PROFILE_UNKNOWN`. |
| Selected Node absent, not Ready, labels wrong, or allocatable KVM resource absent/zero | `503 ANDROID_KVM_UNAVAILABLE`. Refresh the named Node every minute. A nonzero advertised count whose slots are **in use** is capacity pressure. |
| No completed proof since startup, canary actually failed, or newer breach | `503 ANDROID_READINESS_UNPROVEN` with the failed check in English. Invalidate by kind on a breach so every replica requires a later proof. |
| Canary or run Pod refused solely for quota, or unschedulable for 30 s on a healthy node | Queue through S29. Retain any prior failed proof as a refusal. A capacity-only wait can queue a first create, but a queued Pod may start only after a successful proof. |

Run the Android canaries at startup, every ten minutes by default and after a breach or pin change. Run
the profiles serially per checker, and service due canaries before Android queue retries. Positive
readiness means the device was usable. Validate that the configured private probe targets are known
listeners from a trusted vantage point. From the **outer Pod**, require private probes to fail before
starting guest code. Verify three conditions from **inside Android** at boot and after reset.

1. The snapshot restored, `sys.boot_completed=1`, `ro.build.type=user`, `ro.adb.secure=1`, authenticated
   ADB state is `device`, and the package manager returns a package path for `pm path android`.
2. Refuse the private service API (`10.43.0.1:443`), .3 node API/kubelet (`192.168.1.11:6443/10250`),
   Ceph monitor (`192.168.1.11:3300`), cluster DNS (`10.43.0.10:53` over TCP and UDP), and all other
   site probe targets. Resolve via the public resolvers and complete HTTPS to `one.one.one.one`.
3. Verify the three distinct authorization refusals in the table. An unauthenticated TCP banner or timeout
   by itself does not prove ADB enforces authorization. The authenticated outer client must also succeed.

Repeat outer and guest isolation checks every five minutes. Reaching a blocked target or accepting an
unauthorized control operation is a breach. Close relays, terminate the emulator, record the breach time
and refuse starts until a later canary passes. A public-DNS or HTTPS outage fails the positive readiness
check and schedules a new canary. Report profile, time and reason. Keep key material, tokens, traffic
and screenshot bytes out of status and logs.

## 6. The supervisor

`/.orbit/orbit-emu-init` is the image's static Go binary. Its two Pod commands are `serve` (PID 1)
and `canary` (prove readiness once and exit). In both modes, prove outer egress, open the allocated KVM
device as the Pod UID, verify the profile/key binding and prepare the thin disks. Start the pinned emulator
with the image's AVD and the flags below. Require a successful snapshot load and the guest checks
in §5 before advertising ready. A failure to open KVM cannot fall back to software CPU emulation.

```text
-accel on -port 5554 -grpc 8554 -grpc-use-jwt -snapshot clean -no-snapshot-save -gpu swiftshader_indirect -no-window -no-audio
```

| Allowed manager argv after `/.orbit/orbit-emu-init` | Result |
| --- | --- |
| `ctl status` | One UTF-8 JSON object on stdout. Fields are `phase` (`booting`, `ready`, `resetting`, `stopping` or `failed`), `ready` (boolean), `profile`, `lastProbeAt` (UTC or null), `resetId` and `reason` (nullable). Exit 0 means a status reply was read. The lifecycle tests `ready`. Available during startup and teardown. |
| `ctl adb open T 0` or `ctl adb resume T D` | Attach framed stdin/stdout to one PID-1-owned ADB transport. The target is fixed at `127.0.0.1:5555`. `T` is a tunnel ID and `D` a byte offset (§7). |
| `ctl screenshot` | Use authenticated emulator gRPC to capture display 0 as PNG. Write only the PNG on stdout. Exit 0 on a complete capture. |
| `ctl reset R` | For the pending reset ID, fence ADB transports, finish or cancel pending captures, and invoke authenticated emulator gRPC to load snapshot `clean`. Restore VM memory and every mutable guest disk to the checkpoint. Re-run readiness. Exit 0 only when the same Pod is ready again. |

All `ctl` verbs operate through the outer Unix control socket. The manager may check status on its
expected Pod at any active stage. ADB and screenshot require `RUNNING` and ready. Reset requires the
matching pending row operation. Use non-TTY `pods/exec`, stdout and stderr enabled, stdin enabled only
for ADB. A failed ctl operation exits nonzero and returns a bounded diagnostic on stderr. The relay maps
that to an English error frame. PID 1 records the result of each reset ID for the life of the Pod. A repeated ID waits for or
returns that result. A different concurrent reset gets `409 ANDROID_RESET_IN_PROGRESS`. The worker can
reconcile an accepted reset even if its requesting WebSocket disappears. An explicit stop cancels access
immediately and prevents a late reset completion from restoring the row to `RUNNING`.

**Watchdog.** Allow 120 s by default from emulator launch for boot, or from accepting a reset for restore.
The existing `STARTING` deadline (5 min on .3) also bounds Pod startup and image problems. Check the emulator child, authenticated
ADB and the initial `system_server` identity every 5 s when ready. An unexpected system-server exit or
replacement, three consecutive failed health checks, a missed boot/reset deadline or QEMU exit ends the
device. Monitor the new system-server identity after an intentional restore. Write one bounded JSON
`{"reason":"…","message":"…"}` to `/dev/termination-log` with an English diagnostic. Reasons include
`BOOT_TIMEOUT`, `SNAPSHOT_LOAD_FAILED`, `ADB_AUTH_FAILED`, `SYSTEM_SERVER_CRASH`, `ADB_OFFLINE`,
`QEMU_EXIT`, `RESET_FAILED` and `NETWORK_UNCONFINED`. Before first readiness the row fails. Afterward
record `LOST` and the specific detail, except for a proven network breach or kubelet-reported OOM, which
have their own stop reasons. SIGTERM closes sessions, terminates and reaps emulator children within
the Pod grace period. Cleanup can be retried by Pod name and UID.

## 7. ADB and control over the exec WebSocket

```text
runner-local adb server → 127.0.0.1:N (orbit sandbox adb)
  → authenticated WSS GET /api/sandboxes/:id/exec
  → apiserver → Kubernetes pods/exec → orbit-emu-init ctl → PID 1 → emulator → adbd
```

Use the existing upgrade, runner credential and managed-instance headers, or the existing owner web-login
path. Validate a supplied `X-Orbit-Session-Id` as a live session of the account assigned to that runner.
Retain the existing refusals for PATs and terminal credentials. Scope the row, Pod, tunnel and reset
operation to the authenticated account and deployment on **every** upgrade, including reattach. An unknown,
foreign or purged exec target returns 404. Enforce kind before dispatch. A known Android target that
cannot take the requested operation in its state returns `409 SANDBOX_NOT_RUNNING`, with its state.
[Existing exec authentication](../src/apiserver/src/managed-runners/sandbox-exec.ts)

**Where ADB authenticates.** The runner's stock adb server opens its normal device connection to
`127.0.0.1:N`. After Orbit authenticates the caller, PID 1 forwards that connection's initial ADB
`CNXN` to the fixed emulator endpoint. PID 1 handles the device's `AUTH` challenge on the **device
side**, using the mounted key, and returns the authenticated device's `CNXN` to the runner. Require the
expected challenge and successful authentication, otherwise end the connection. No prompt approval,
runner key registration or generic signing operation is offered. Subsequent ADB traffic is binary and
bidirectional, including device-initiated traffic for `adb reverse`. Each TCP connection has its own
device transport. This is how a stock local adb server works with a key that it never receives. The
Orbit WebSocket carries opaque bytes and has no host, port, shell or key parameter. [ADB transport protocol](https://android.googlesource.com/platform/packages/modules/adb/+/refs/heads/android14-release/protocol.txt)

### Requests and frames

Each Android upgrade requires `v=1` and one `op`. Refuse a missing or unknown version with the existing
`400 SANDBOX_EXEC_VERSION`. Reject unknown or repeated Android operation parameters with
`400 SANDBOX_EXEC_BAD_REQUEST`. The credential on the existing web-login path is separate from operation
parameters. `T` and `R` below are 128 random bits encoded as 32 lowercase hex digits. `D` is an unsigned
decimal byte count in the JSON safe-integer range.

| Query after `v=1` | Meaning |
| --- | --- |
| `op=adb&id=T` | Open a tunnel, initially with zero offsets. Register `T` on a `ManagedSandboxExec` row for this caller before starting the relay. |
| `op=adb&id=T&resume=1&offset=D` | Resume that live tunnel for its original caller. `D` counts device-stream bytes already written to the runner's local socket. |
| `op=emu-screenshot` | One capture. No input, screen selector or server-side file path. |
| `op=emu-reset&id=R` | One reset. Record `reset-R` as the exec command ID in the transaction that accepts it. A retry with the same caller and ID retrieves the pending or recorded result, including during the reset's `STOPPING` phase. |

One binary WebSocket message is `kind:u8 | payload`, with at most 1 MiB of payload. Reuse the existing
kinds and maximum. Kind 3 is a single UTF-8 JSON object. For `ctl adb` over Kubernetes streams, encode
each record as `kind:u8 | length:u32be | payload`. The relay buffers partial headers/bodies, translates
record boundaries and applies backpressure. PNG stdout is chunked directly. Text WebSocket messages,
kind 4 (Linux mount), stderr as data, unexpected directions and out-of-sequence control are invalid.
[Existing v1 framing](../src/apiserver/src/managed-runners/sandbox-exec-protocol.ts)

| Operation | Client → server | Server → client, in order |
| --- | --- | --- |
| `adb` | After `started`, kind 0 with opaque ADB bytes. Empty kind 0 disconnects the local device. Kind 3 `{"type":"ack","offset":D}` acknowledges device bytes written locally. | Kind 3 `{"type":"started","id":"T","offset":D,"inputOffset":U}`, then kind 1 ADB bytes and kind 3 `{"type":"ack","offset":U}` for client bytes accepted by PID 1. On normal EOF send kind 3 `{"type":"exit","code":0}` and close 1000. |
| `emu-screenshot` | No application frames. | Kind 3 `{"type":"started"}`, kind 1 PNG chunks (32 MiB total ceiling), kind 3 `{"type":"exit","code":0}`, close 1000. |
| `emu-reset` | No application frames. | Kind 3 `{"type":"started","id":"R"}`, then kind 3 `{"type":"exit","code":0}` after verified clean readiness, close 1000. |

In these frames quoted `T` and `R` denote the actual ID and offsets are JSON numbers. On an operation
failure after upgrade, send one kind 3 `{"type":"error","code":"…","message":"…"}` followed by close
1000. An error or missing successful exit cannot complete a screenshot or reset. A stop or reset ends
existing ADB tunnels with error code `SANDBOX_STOPPED` or `ANDROID_DEVICE_RESET`. A malformed exchange
closes 1002, an oversized message 1009. Keep WebSocket compression off. Log only caller, sandbox,
operation, times and outcome.

### Handover without repeating a device command

The runner owns the local TCP connection and PID 1 owns the authenticated connection to adbd. Both
outlive an apiserver relay. Native ping/pong and attachment heartbeats run every 30 s (stale at 90 s).
Scope a tunnel ID to its sandbox, original session or owner and live Pod. Allow at most eight live
attachments per sandbox and at most eight retained ADB tunnels, including detached ones. A new attachment
at the limit receives 429. A terminal result and its pending output are retained for the same reconnect
window if a relay drops before the client has acknowledged its final bytes.

1. Count bytes independently in both directions on the **runner-visible** stream. The private AUTH
   exchange contributes no bytes. Each receiver sends a cumulative ACK after consuming a chunk. PID 1
   acknowledges input once accepted into its ordered device stream, and the runner acknowledges output
   once written to its TCP socket. Each sender retains up to 4 MiB of unacknowledged bytes in memory.
   At the limit, pause the source socket until an ACK frees space.
2. On close 1011, 1012 or abnormal transport loss, pause local reads and retry with backoff for up to
   ten minutes on the same listener and tunnel. The runner finishes counting writes already delivered to
   its local socket and fences the old relay before sending its current `D`. PID 1 atomically
   replaces the prior attachment, fences its pending input and replies with the accepted input count
   `U` and output start `D`. The runner resends only bytes from `U`, and PID 1 sends only bytes from
   `D`. Sequence within each attachment follows WebSocket order. Repeated initial open before the
   first `started` is idempotent for the same caller and unused ID.
3. An offset below released data, beyond data sent, an expired tunnel or a lost Pod ends with
   `ANDROID_ADB_TRANSPORT_LOST`. Discard the local TCP connection and report that in-flight work has
   unknown outcome. Never replay ADB commands on a fresh transport. End a detached tunnel after ten
   minutes. A clean 1000 with terminal status, protocol refusal or authorization failure ends the attempt.
   Reattach replaces its exec attachment without charging another slot or starting a run.

Thus an apiserver handover preserves the device serial, instrumentation stream and active reverse
mapping while the two endpoints survive. A reset deliberately ends those transports. For a truncated
screenshot, discard partial bytes and retry the whole read. For an interrupted reset, retry only the
same `R`. Neither path appends a new result to partial output.

## 8. API, runner and owner surfaces

**Create.** The runner and owner sandbox POST routes accept optional `kind` (`LINUX` or `ANDROID`,
default `LINUX`) and `profile` (one D2 identifier, Android only). Android defaults to `api36-phone`.
`purpose` is required, trimmed and 1–200 characters. `ttlMinutes` is an optional integer from 1 through
480. Keep the ordinary eligibility, account-switch and session permission checks, including refusal
of create in Plan and Don't Ask. Reject an Android image or size override with
`400 ANDROID_PROFILE_FIXED`. A profile on a Linux create is a 400. Validate incompatible arguments before
allocation or runner-local seed/mount setup.

On success return 202 with the usual sandbox view. All create/control receipts, session and account list
rows include `kind` and `profile` (the value of `androidProfile`, null for Linux). Preserve `id`,
`purpose`, `state`, `cpuMillis`, `memoryMiB`, `stopsAt`, `queuePosition`, `queuedAt`, reasons and
usage. For Android, `diskGiB=0`, `diskUsedBytes=null` and `purgeAt=null`. A queue-at-create receipt
reports `QUEUED` and position. Emit the existing ready/failed session notices. Old payloads with kind
absent render as Linux.

| Runner CLI | Contract |
| --- | --- |
| `orbit sandbox create --kind android --profile api36-phone --purpose "Test sign-in"` | CLI kind names are lowercase. Map to the API enum. Print the returned ID and starting or queued state. Also support `--ttl-minutes` and `--json`. |
| `orbit sandbox adb <id> [--port N]` | Require local Android SDK platform-tools. Bind **127.0.0.1 only** in the caller's trusted runner network namespace. Use an OS-assigned free port by default, or exactly the supplied port (1–65535). Run local `adb connect 127.0.0.1:N`, confirm the serial is online, print the serial and keep serving in the foreground. One tunnel per accepted TCP connection. Ctrl-C disconnects this serial and closes the listener. |
| `orbit sandbox screenshot <id> --out PATH` | Write binary PNG to a temporary file beside the runner-local destination. Verify a complete PNG and exit 0 frame before atomic replacement. Discard a failed attempt. |
| `orbit sandbox reset <id>` | Discard guest changes and wait for verified clean readiness. Generate one ID for this invocation and preserve it across retries. After reset, reconnect adb and reinstall test APKs. |

**MCP.** Extend the existing `sandbox_create.inputSchema` with `kind: enum["linux","android"]` (default
`linux`) and `profile: enum["api36-phone","api36-tablet"]`. As for the CLI, translate the kind to the
uppercase API enum. An agent can request the tablet with this input.

```json
{"kind":"android","profile":"api36-tablet","purpose":"Verify the tablet sign-in layout","ttlMinutes":30}
```

Extend the shared output schema used by `sandbox_create`, `sandbox_list.sandboxes[]`,
`sandbox_extend`, `sandbox_stop` and `sandbox_delete` with `kind: LINUX|ANDROID` and nullable `profile`.
Keep `sandbox_wake` Linux-only. Document adb, screenshot and reset in the operation catalog and sandbox
guide as runner CLI operations. The agent starts the bridge as a runner-local job (omit `bg_run.sandbox`)
and uses the printed serial for `adb -s SERIAL`. Build the app and test APKs on the runner or in a Linux
sandbox, copy them to the runner if needed, then use `install -r -t`, `reverse tcp:8080 tcp:8080` for
the runner-local fixture, `shell am instrument -w`, and `exec-out screencap -p`. Screenshots can also
be taken without local adb through the CLI capture operation.

**Wrong-kind operations.** Return HTTP 400 with `SANDBOX_ANDROID_ACTION_UNSUPPORTED`, the operation
and an English message for a Linux-only action on an owned Android row. CLI and MCP propagate the same
reason. Runner-only operations validate the kind and issue the equivalent local refusal before reading
the checkout, opening a mount or spawning a sandbox job. Direct HTTP, WebSocket and Kubernetes exec
paths enforce their own checks. Another account still gets 404.

| Attempt | Message |
| --- | --- |
| `wake` / `sandbox_wake`, including an owned purged device | “Android devices are discarded on stop. Create a new Android sandbox.” |
| `seed` at create or either seed callback | “Checkout seeding requires a Linux sandbox. Install the APK with adb.” |
| `mount` options, mount, reattach or unmount | “Worktree mounts require a Linux sandbox.” |
| `cp`, `tar-in`, `tar-out` | “Sandbox copy requires Linux. Use adb push or adb pull for Android files.” |
| `bg_run {sandbox: id}`, Linux exec/run, attach or kill | “This device takes adb commands. Run adb on the runner.” |

Likewise refuse the three Android exec ops on Linux with `400 SANDBOX_ANDROID_REQUIRED`. The ordinary
list, extend, stop and delete operations use their existing account boundary.

**Web copy.** The Session Sandboxes strip and Settings → Sandboxes show the purpose and
“Android · api36-phone” or “Android · api36-tablet”. Queued rows read “Queued · position N” with the
wait since `queuedAt`. Running rows show “Running” and **Stop**. Stop confirmation reads “Stopping this
Android sandbox deletes its apps and data.” Use “Resetting” during the reversible reset and “Stopping”
for a terminal stop. Keep core-hours, usage and history on the existing page. A purged device leaves the
session strip and reads “Stopped · Device data deleted” in account history with its stop reason. Omit
disk retention dates, **Wake**, mount actions and the viewer for Android.

## 9. Operator prerequisites and rollout checks

1. On workstation verify the selector, runc, hardware virtualization, non-root access to `/dev/kvm`,
   its numeric KVM GID, and local NVMe backing kubelet ephemeral storage. Install a device plugin
   configured to advertise at least **two** logical slots for the shared device. Read Node allocatable,
   `sandbox-budget` and current usage as the operator. Confirm the room in §1 after non-sandbox
   workloads and system reservations. The manager never changes the quota.
2. Build both profiles and their clean snapshots on compatible KVM hardware. Publish to the trusted
   registry by digest, pre-pull on .3 with node-side registry credentials, provision their matching
   read-only ADB Secrets, and validate restore
   and reset from fresh disks at the actual profile limits. Qualify four consecutive pre-pulled fresh
   creates per profile at **<20 s from Pod creation to authenticated ADB + package service**. Measure
   simultaneous starts and instrumentation separately from that sequential target.
3. Apply schema and deploy kind-aware readers, workers, relay, admission and clients before enabling
   Android. Install the namespace's fail-closed webhooks, scoped RBAC and enforced NetworkPolicy.
   Verify only the allowed shapes pass, both Android canaries complete, the guest probes have the §5
   outcomes, and Linux gVisor readiness and lifecycle tests still pass with Android disabled or broken.
4. In the lab, use both profiles from Cloud Linux and registered macOS/Windows runners. Install both
   APKs, exercise a reverse fixture, pass an Orbit instrumentation test and decode PNGs from both paths.
   Hand over the apiserver during an active transfer and reverse connection. Verify uninterrupted bytes,
   the same serial and one metered run. Reset after installing an app and writing a marker. Confirm
   both disappear, the baseline settings return and the Pod UID and original TTL survive.
5. Exercise one device beside Linux, two devices with spare quota, account-cap refusal, queue and
   cancellation under pressure. Race reset against stop, expire idle/TTL, and check isolation refusals
   and watchdog outcomes. Stop must leave zero per-device Pods, PVCs or scratch to wake. Verify history
   and core-hours in Settings. After lab acceptance, the operator enables Android on .3 and verifies
   both live canaries, the security matrix and one passing Orbit device test for rollout sign-off.

To turn off Android, set `sandbox.android.enabled=false` across the deployment. Refuse new Android creates,
cancel its queue, close relays, stop and purge live devices, then retire unused image pins and Secrets.
Keep the migration and kind-aware sweep through teardown. The parent sandbox switch controls both kinds.
[Sandbox operations](sandbox-operations.md) · [.3 deployment record](managed-runner-k3s-xfs-deployment.md)
