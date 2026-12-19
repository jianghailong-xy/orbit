# Cloud runner microVMs: keeping two tenants off one core's sibling threads on .3

The microVM spike (`docs/cloud-runner-microvm-spike.md` at be7a7b389d, finding 11) found that .3 cannot keep two
tenants' guests off the two threads of one core. Cloud Hypervisor warns `Kernel lacks CONFIG_SCHED_CORE support - no
SMT isolation`, SMT is on, and the CPU runs without microcode updates. This note measures what each way out would cost
on .3, recommends one, and records the owner's choice. Orbit task 35FbizouKmd7CPVRkFAZx.

- **Where:** node `workstation` (.3: hostname `gateway`, wg1 10.66.0.3), over ssh from HPC. Read-only: nothing was
  installed, rebooted or switched. The only thing written on .3 was a scratch directory in `/dev/shm`, which the probe
  removed.
- **When:** 2026-12-16, 09:25–09:57Z, with .3 under its normal daytime load (load average about 44).
- **Scripts:** [`scripts/microvm-smt/`](../scripts/microvm-smt). Each number names the job that produced it
  (`bgj_…`). Orbit keeps that job's command and output with the task.

## Decision

**Owner's choice: (c), a dedicated node for VM runners.** Chosen on owner request 35FcV7IWlwkJeZgdZg4X6 at
2026-12-16 09:57:16Z, where the owner said they will buy the machine ([The owner's answer](#the-owners-answer)).
Here is what that decides:

- **The new node: a CPU without SMT** (one thread per core, such as Intel's Core Ultra 200 series). No two guests can
  then share a core, and the node needs no `nosmt` and no kernel of our own. Debian 13's stock 6.12 kernel allows Cloud
  Hypervisor v55+, and the node has no ZFS to hold its kernel back.
  - Check `lscpu` for "Thread(s) per core: 1" before relying on it.
  - If the machine bought has SMT, turn it off on that node (option a there). The cost then falls on VM runners alone.
- **.3: the microcode at its next reboot** (0xc6 → 0x100), for the runc runners and gVisor sandboxes that stay there.
  .3 needs neither SMT off nor core scheduling for VM runners, because those move to the new node.
- **The Android and Windows sandboxes move to the new node too** (owner, 2026-12-16 12:00Z). The node is sized for
  them: see [The Android and Windows sandboxes](#the-android-and-windows-sandboxes).
- **Sizing,** by the spike's memory model: about 42–52 awake VM runners on 64 GiB, and about 80–90 on 96 GiB. Each
  building runner takes 2 vCPUs. The node needs a fast path to Ceph on the 192.168.1.x LAN.

Applying any of this is not part of this task, and nothing was changed on .3.

## Recommendation

This is the recommendation made before the owner said they would buy a node. Their choice is under
[Decision](#decision).

**Install the microcode, and turn SMT off (option a), together in one reboot. Before that reboot, halve the CPU requests
of everything scheduled on .3.** Add a dedicated node (option c) when VM runners outgrow .3, and buy it with a CPU that
has no SMT.

Why:
- **On this CPU, SMT is worth little.** A compiler thread whose sibling is busy runs at about half the speed of one that
  has the core to itself. A core running two compiles gets 4–18% more done than one running a single compile. So SMT
  off costs at most 4–16% of .3's compile throughput, and only when more than four threads want to run.
- **SMT off protects every tenant on .3.** That includes today's runc runners and gVisor sandboxes, which core scheduling
  would leave untagged.
- **It costs no kernel of our own.** The spike found that owning just a guest kernel was a burden (findings 15 and 16).
  A host kernel would sit under GitLab, a Ceph monitor, the database standby and a 72.8 TB ZFS pool.
- **Core scheduling would gain .3 at most the same 4–16%.** Its forced idle is bounded by what SMT yields. Its real
  advantage is accounting: k3s keeps 8 CPUs. A one-time change to CPU requests settles that more cheaply than rebuilding
  the kernel for every release .3 takes.
- **The cost of SMT off is CPU accounting, and it has to be paid first.** k3s would offer 4 CPUs instead of 8, and .3's
  Pods already request 7.85. Unless the requests are halved before the reboot, sandboxes and runners stay Pending.

## .3's CPU and microcode

| | On .3 | Source |
| --- | --- | --- |
| Machine | Intel NUC10i5FNH (board NUC10i5FNB), BIOS FNCML357.0038, dated 2020-01-31 | bgj_3f3a9aebca23 |
| CPU | Intel Core i5-10210U (Comet Lake-U, 15 W), family 6, model 142 (0x8e), stepping 12: signature 0x806EC, platform flags 0x4 | bgj_3f3a9aebca23 |
| Cores | 4 cores, 8 threads. SMT `on`, active `1`. Siblings 0+4, 1+5, 2+6, 3+7 | bgj_3f3a9aebca23 |
| Microcode | **0xc6** on all 8 threads: the revision of 2019-08-14 | bgj_3f3a9aebca23, bgj_0e406862ce98 |
| `intel-microcode` | not installed; no `/lib/firmware/intel-ucode` | bgj_3f3a9aebca23 |
| Kernel | Debian 6.1.180 (`6.1.0-52-amd64`), booted 2026-10-05. `# CONFIG_SCHED_CORE is not set`, `CONFIG_SCHED_SMT=y`, `# CONFIG_MICROCODE_LATE_LOADING is not set` | bgj_3f3a9aebca23, bgj_7460f7ab7d47 |
| Secure Boot | disabled (EFI boot) | bgj_cf212cb1c9b7 |
| Out-of-tree modules | `zfs-dkms` 2.1.11-1+deb12u1, built for every installed kernel; pool `data`, 72.8 TB | bgj_cf212cb1c9b7 |

**2026-12-16: microcode loaded.** With the owner's OK, `intel-microcode` 3.20251111.1~deb12u1 was installed and .3 rebooted: microcode **0xc6 → 0x100** (kernel: `microcode updated early to revision 0x100`), k3s node Ready and Ceph mon quorum including `mon.gateway` (192.168.1.11) after the reboot (bgj_bbf128eb02e1 before, bgj_d9b3cf044745 reboot and after).

What the kernel reports (`/sys/devices/system/cpu/vulnerabilities`, bgj_3f3a9aebca23). Every other entry reads `Not
affected` or `Mitigation`:

| Entry | Today |
| --- | --- |
| `gather_data_sampling` | `Vulnerable: No microcode` |
| `srbds` | `Vulnerable: No microcode` |
| `mmio_stale_data` | `Vulnerable: Clear CPU buffers attempted, no microcode; SMT vulnerable` |

### Debian's package covers it

- **Package:** Debian bookworm's `intel-microcode` **3.20251111.1~deb12u1** (sha256 `0c3227e1…`, the same as in the
  archive's `Packages` index). It ships `intel-ucode/06-8e-0c` with **revision 0x100, dated 2024-11-17**, for signature
  0x806EC with platform mask 0x94. The mask includes .3's 0x4 (bgj_0e406862ce98, parsed by
  `scripts/microvm-smt/ucode-headers.py`).
- **It is already in .3's apt sources.** The tuna mirror and `bookworm-security` both list `non-free-firmware`, so
  `apt-cache policy` names it as the candidate. bookworm-security also has 3.20250812.1~deb12u1 (bgj_3f3a9aebca23).
- **The revisions in between** (bgj_0e406862ce98, the package changelog):
  - 0xd6 (2020-04-23) is the SRBDS update.
  - 0xf8 (2023-02-26) is in the release that carried the Downfall mitigations (INTEL-SA-00828, `gather_data_sampling`).
  - 0x100 is the newest.
- **It needs a reboot.** Debian ships this CPU's file only in the initramfs, as `06-8e-0c.initramfs`, and blacklists
  model 0x8e from late loading, because 0x806EC hung on a late load (LP#1883002). .3's kernel cannot late-load
  anyway (`CONFIG_MICROCODE_LATE_LOADING` is off). So it means `apt install intel-microcode` and a reboot.
- **A BIOS update is the other source.** The board's BIOS dates from 2020-01-31. The package is simpler, and it updates
  with apt.

### Microcode alone, as the precondition for every option

- **What it does:** after the reboot, `gather_data_sampling` and `srbds` should read as mitigated. `mmio_stale_data`
  should lose "no microcode", but it keeps "SMT vulnerable" while SMT is on. That is the part options (a)–(c) close.
  This is expected, not measured, because measuring it needs the reboot.
- **What it costs:** one reboot, and nothing after it beyond `apt upgrade`. Each later revision applies at the next
  reboot.
- **Speed:** the Downfall and SRBDS microcode slow AVX gather and `RDRAND`/`RDSEED`. Their effect on builds here was
  not measured.

**Without it, no option holds.** SMT off and core scheduling stop two threads from sharing a core, but data sampling
across a context switch on one thread needs the microcode's buffer clearing. That applies to `gather_data_sampling` and
to the "no microcode" half of `mmio_stale_data`.

## What .3's threads do today

**Census** (`smt-probe.py`, bgj_7483992bd75f). A "busy thread" is not idle and not waiting for I/O, sampled every 5 s.

| | Busy threads (of 8) | Over 4 busy |
| --- | --- | --- |
| Since boot (71 days) | 0.58 on average | |
| 09:30–09:35Z, before the probe | mean 2.86; p10 1.07, p50 2.03, p90 6.51 | 23% of samples |
| 09:52–09:57Z, after it | mean 1.69; p10 0.98, p50 1.49, p90 2.61 | none |

The spike saw everything else on .3 use 1–8 threads during its night runs.

**CPU requests** (`kubectl describe node workstation`, bgj_fa28ef5b1258):
- k3s offers 8 CPUs, and Pods request **7.85 (98%)**.
- Sandboxes request 4 (2 + 1 + 1), and the four runc runners 1.5. Everything else requests **2.35**: GitLab 1,
  qbittorrent 0.5, the database standby 0.25, two CSI node plugins 0.24, CoreDNS and metrics-server 0.2, and smaller
  Pods.
- That is the spike's "2.3 CPUs". It is why 22 runners at 250m fit when no sandbox runs ((8 − 2.35) ÷ 0.25).

## How much SMT is worth on .3

`scripts/microvm-smt/smt-probe.py` (bgj_7483992bd75f, 09:35–09:52Z) compiled one C file of 250 generated functions
with `gcc -O2`, from `/dev/shm`, in a loop pinned to one thread. It never used more than two threads.
- **The measure** is CPU time per compile. It counts only the time the compiler ran, so waiting for the CPU is not in
  it. It rises when the other thread of the core is busy.
- **Single:** one loop on thread k (cores 1–3, 12 s windows). /proc/stat gave how busy its sibling (k+4) was with the
  node's own work.
- **Pair:** two loops, on k and k+4, in the same rounds. Eight rounds made 24 singles and 24 pairs.

| | CPU seconds per compile |
| --- | --- |
| Single, sibling idle (linear fit over 24 singles, sibling 10–94% busy, read at 0%) | **3.28** |
| Single, the 6 singles with the quietest sibling (10–16% busy), median | 3.74 |
| Single, sibling busy (the fit read at 100%) | 6.98 |
| Pair, both threads compiling, per compile (median of 24) | **6.32** |

- **A thread whose sibling is busy runs at about half speed:** 3.28 against 6.32–6.98 s.
- **What a core gains from SMT:** two threads compiling finish 2 ÷ 6.32 compiles per second against 1 ÷ 3.28 for one
  thread alone, **3.8% more**. Read against the quietest singles instead, it is **18%** more. Their siblings were not
  quite idle, so the true figure lies between the two.
- **Caveats:**
  - **It is one workload.** A compiler is branchy and heavy on memory. `npm ci` mostly waits for storage, and SMT
    matters less there. It was not measured for runner-go's tests, which start many short processes.
  - **The fit is linear in the sibling's busy share,** and the node's work on that sibling was not a compile. The reading
    at a busy sibling (6.98) is close to the pair's (6.32), which suggests the fit is sound.
  - **The chip is a 15 W part.** Its clock fell from about 3.3 GHz with one loop to about 2.9 GHz with two (`mean_mhz` in
    the rows, averaged over all 8 threads). That is part of why the second thread adds so little, and SMT off would not
    change it.

## Option (a): SMT off

`nosmt` on the kernel command line, or `echo off > /sys/devices/system/cpu/smt/control`. The control file is writable
on .3, so it works at runtime and can be switched back with `on`, with no reboot (bgj_cf212cb1c9b7). The kubelet reads
the CPU count when it starts, so k3s would probably need a restart to see 4 CPUs. That was not tried.

| | |
| --- | --- |
| **Threads lost** | 4 of 8: threads 4–7 go offline. Compute lost: at most 4–16% of the node's compile throughput (1 − 1 ÷ 1.04 to 1 − 1 ÷ 1.18), and only while more than four threads want to run (23% of the first census, none of the second) |
| **Awake runners** | **By memory: 18–19, unchanged.** The spike's model is memory-bound, and SMT changes no memory. **By CPU requests: 6 instead of 22,** unless requests change: (4 − 2.35) ÷ 0.25 = 6.6 with no sandbox, and none with today's 4 CPUs of sandboxes. Today's Pods (7.85) would not fit in 4. Halving every CPU request on .3 brings back the same room: (4 − 1.18) ÷ 0.125 = 22 |
| **Build time** | **Unchanged** while four or fewer threads want to run (77% and 100% of the two censuses): each gets a core either way, and none shares its core with another tenant. **4–18% longer** for a build that mostly computes while the node is busy. Two building 2-vCPU runners would take all four cores, where today they take 4 of 8 threads |
| **Maintenance** | Changes before the reboot: one kernel argument, or the runtime switch, plus the request change. Requests: runner 250m → 125m (`managed-runner-resources.ts`); the sandbox profile's requests; GitLab, qbittorrent and the other Pods on .3. Nothing to maintain afterwards. No kernel of our own, and no ZFS or Cloud Hypervisor interplay. The Android and Windows sandboxes' QEMU guests also see 4 threads |

## Option (b): core scheduling

A kernel of our own with `CONFIG_SCHED_CORE=y`, and a VMM that tags each tenant.

**The tagging is already done.** Cloud Hypervisor gives each VM's vCPU threads one core-scheduling cookie by default
(`--cpus core_scheduling=vm`). It has done so since v52.0, and the spike's v54.1 does too. The warning the spike saw is
the `EINVAL` branch of that call (`vmm/src/cpu.rs:273` at v54.1, commit 74aeae19cb, bgj_d05f736aeb69). So a kernel with
`CONFIG_SCHED_CORE=y` is all that is missing. With it:
- No other VM's vCPU, and no untagged host task, can run on a vCPU's sibling. Untagged tasks are cookie 0: the storage
  daemon, passt, the runc runners and the sandboxes.
- The runc runners and gVisor sandboxes stay untagged and keep sharing siblings with each other, as they do today.
  Tagging them would be launcher work for those Pods too.

| | |
| --- | --- |
| **Threads lost** | None on paper. A sibling is forced idle while its core runs a VM's vCPU and nothing of the same VM is ready to run beside it. That forced idle is bounded by what SMT yields: at most the same 4–16% as option (a), less when a 2-vCPU VM fills both threads of one core |
| **Awake runners** | **18–19** (by memory). CPU requests are unchanged: k3s keeps 8 CPUs, so 22 by requests with no sandbox |
| **Build time** | Within the same bounds: a 2-vCPU guest gets one core's two threads (6.32 s a compile each) or two cores with idle siblings (3.28 s), and the scheduler decides which. Not measured, because .3's kernel cannot do it |
| **Maintenance** | A kernel package of our own, rebuilt from Debian's source with one option changed, for every kernel .3 takes. See below |

**What maintaining that kernel takes on .3:**
- **How often.** Debian released 8 bookworm kernels in the first half of 2026 (bgj_7460f7ab7d47), plus security uploads
  outside that changelog: 6.1.180 is installed, and 6.1.190 is the candidate (bgj_fa28ef5b1258). It released 22 trixie
  6.12 kernels up to 2026-11-12, which is what bookworm-backports tracks (bgj_d05f736aeb69). .3 itself took only two
  kernels in a year: 6.1.158 on 2025-12-19 and 6.1.180 on 2026-08-23, rebooted 2026-10-05 (bgj_7460f7ab7d47).
- **What each one needs.** A build of the image and headers packages, so that ZFS's DKMS module builds against it. Then
  a check that the config still has the option and Debian's other settings, and a reboot. A reboot is an outage of
  everything on .3: GitLab, the database standby, one of the three Ceph monitors, the registry, every runner and every
  sandbox. How long a build takes was not measured.
- **Secure Boot is off,** so the kernel needs no signing.
- **Security fixes arrive only when we rebuild.** At .3's present pace that is twice a year, the same as today. Debian's
  own kernel would no longer be the fallback the moment a fix lands.

**The Cloud Hypervisor and kernel versions pull against each other:**

| Kernel of our own | Cloud Hypervisor | ZFS on .3 | Verdict |
| --- | --- | --- | --- |
| Debian 6.1 + `SCHED_CORE` | v54 only: v55 needs Linux 6.8 (`KVM_CAP_USER_MEMORY2`, spike finding 1) | 2.1.11 keeps working: its `Linux-Maximum` is 6.2 | Smallest step. Stuck on v54 |
| Debian 6.12 (bookworm-backports 6.12.95) + `SCHED_CORE` | v55 and later possible | **2.1.11 cannot build for it.** It needs `zfs-dkms` 2.3.2 from bookworm-backports (`Linux-Maximum` 6.14), a module jump under the 72.8 TB pool | Unlocks v55, but ties a ZFS upgrade to the kernel |
| Debian's 6.12 or 7.2 as shipped | v55+ | as above | No core scheduling: both leave `SCHED_CORE` off (spike finding 11) |

Sources: bgj_941480891289 (ZFS `META`), bgj_fa28ef5b1258 (kernel candidates), `scripts/microvm-spike/build-pod-image.sh`
at be7a7b389d (v54.1 and the 6.8 requirement).

## Option (c): a dedicated node for VM runners

VM runners move to a node of their own. .3 keeps its runc runners, sandboxes and services, and the sibling question
leaves .3 for VMs.
- **A dedicated node does not isolate siblings by itself.** If its CPU has SMT, it still needs (a) or (b). It moves that
  cost onto the VM runners alone.
- **The way to avoid the question is a CPU without SMT.** HPC's Intel Core Ultra 7 270K Plus is one: 24 cores, 1 thread
  per core (bgj_c4bc9366b07a).
- **A node like that needs no isolation work, and no kernel of our own.** Its stock Debian 13 kernel (6.12) allows Cloud
  Hypervisor v55+, and with no ZFS on it there is no DKMS interplay.

| | |
| --- | --- |
| **Threads lost** | None on .3. None on the node either, with a CPU that has no SMT |
| **Awake runners** | The spike's formula, building + (available − 6 − 5.0 × building) ÷ 0.83, with an assumed 6 GiB for the OS and k3s. **64 GiB node** (58 available): 52 with 2 building, 42 with 4. **32 GiB** (26 available): 14 with 2 building. A 24-core CPU fits 12 two-vCPU builds at once. .3's own 18–19 then go back to runc runners |
| **Build time** | Depends on the node. The same probe on HPC took **1.50 s** of CPU per compile (bgj_c4bc9366b07a), against .3's 3.28 with an idle sibling and 6.32 with a busy one. HPC runs gcc 14 and .3 gcc 12, so that compares machines, not just cores |
| **Maintenance** | One more machine: hardware (no price was looked up), Debian and k3s agent upgrades, monitoring, its own KVM slots (.3 offers 2, spike risk 9), and a network path to Ceph for the storage daemon. No kernel of our own |

## Side by side

All three assume the microcode first.

| | Threads lost on .3 | Awake VM runners | Build time | Maintenance |
| --- | --- | --- | --- | --- |
| Today (SMT on, no isolation) | none | 18–19 | baseline | none, but guests can share a core |
| **(a) SMT off** | 4 of 8; at most 4–16% of compile throughput, only when the node is busy | 18–19 by memory; 6 by CPU requests unless every request is halved, then 22 | unchanged when quiet; 4–18% longer when busy | one-time request change and kernel argument; reversible at runtime |
| **(b) core scheduling** | none; forced idle bounded by the same 4–16% | 18–19 | between (a) and today | a kernel of our own for every kernel .3 takes; 6.1 keeps CH v54; 6.12 needs ZFS 2.3.2 |
| **(c) dedicated node** | none | 42–52 on a 64 GiB node; .3's room goes back to runc | faster on a desktop CPU (1.50 vs 3.28–6.32 s) | a second machine; none of the kernel work with a no-SMT CPU |

## The Android and Windows sandboxes

Left open by the decision above: these are tenants' QEMU/KVM guests on .3, so they share sibling threads with other
tenants' work today. Orbit task 35FebcF0lAmmhoYRfLekz. Read on .3 only, 2026-12-16 11:40–11:46Z: `kubectl` for the
node and quota, and [`scripts/microvm-smt/kvm-sandbox-usage.sql`](../scripts/microvm-smt/kvm-sandbox-usage.sql) on
production's hot standby (`pg_is_in_recovery()` true, so it could not write).

**What each Pod asks for** (`android-sandbox-profile.ts`, `publish-windows-sandbox-images.sh`, the design docs):

| | CPU request / limit | Memory (request = limit) | Ephemeral | `/dev/kvm` | Guest |
| --- | --- | --- | --- | --- | --- |
| Android (phone or tablet) | 2 / 4 | 8 GiB (peaks 4.2–7.0 GiB) | 2 GiB | 1 slot | emulator, `user` build |
| Windows `win11-dev` | 2 / 4 | 8 GiB (peaks 6.5–6.9 GiB) | 16 GiB | 1 slot | 4 vCPU, 6 GiB, admin |

.3 advertises 2 KVM slots (`devices.kubevirt.io/kvm: 2`), and `sandbox-budget` caps every sandbox together at
4 CPU / 32 GiB / 40 GiB ephemeral. Two KVM Pods fill its CPU and both slots.

**How often they run** (every row ever, up to 11:46Z):

| | Sandboxes | Runs | Run hours | Days with runs | Accounts | Purposes |
| --- | --- | --- | --- | --- | --- | --- |
| Android | 39 | 37 | 3.46 | 12-07 (16), 12-08 (21) | 1 | rollout checks (A9) and Android UI verification by agents |
| Windows | 6 | 6 | 1.61 | 12-15 (6) | 1 | the W9 production matrix |
| Linux, for scale | 191 | 167 | 110.24 | 12-02 to 12-16 | 3 | |

At most 2 KVM sandboxes ran at once. None has run since 12-15 06:41Z.

**What moving them costs the new node.** By the spike's model each awake VM runner takes 0.83 GiB, so one KVM Pod
(8 GiB) costs about **9.6 awake runners** and both cost about **19**: as many as .3's whole VM-runner room (18–19).

| Node (available) | Building | Awake runners, no KVM Pod | One KVM Pod | Two KVM Pods |
| --- | --- | --- | --- | --- |
| 64 GiB (58) | 2 | 52 | 43 | 33 |
| 64 GiB (58) | 4 | 42 | 32 | 23 |
| 96 GiB (90) | 2 | 91 | 81 | 71 |
| 96 GiB (90) | 4 | 81 | 71 | 61 |

- **CPU:** 2 requested cores each. On a 24-core node two of them take room for 2 of its 12 two-vCPU builds (4 at
  full bursts).
- **That room is held only while they run.** A KVM Pod exists only while its sandbox runs: 5.07 hours so far. Sizing
  for both still reserves the 16 GiB.
- **What else the move takes:**
  - The node's KVM device plugin advertises 2 more slots, beside the VM runners'.
  - `sandbox.android` and `sandbox.windows` point their `nodeSelector` at the node, with a sandbox quota there.
  - Each image is re-qualified on the new CPU. Windows' checkpoint was captured on .3 with the named model
    `Skylake-Client-v4`, and the Android snapshots were built on .3.
- **What .3 gets back:** both KVM slots, and 4 CPU / 16 GiB of `sandbox-budget` for gVisor sandboxes.

**What staying on .3 leaves exposed.**
- A tenant's guest shares cores with other tenants' work. That is the other KVM sandbox, runc runners, gVisor
  sandboxes, and .3's own services (GitLab, the database standby, a Ceph monitor).
- After the microcode, `mmio_stale_data` still reads "SMT vulnerable" while SMT is on. Any later sibling-thread leak
  would also apply.
- A Windows guest runs its own kernel as administrator.
- **The gap is not theirs alone.** .3's runc runners and gVisor sandboxes keep it too, under the decision above, and
  their code runs natively on the same cores. Moving the KVM sandboxes closes the gap for their guests, not for .3.

**Recommendation: move both to the new node when it is commissioned, and size it for them.** They are tenants' guests,
which is what the owner ruled must not share a core's siblings. They run rarely, so the 16 GiB they hold is mostly
free. Re-qualifying the images is a one-time cost, and .3 gets its KVM slots and sandbox room back. On a 64 GiB node,
both running leaves 33 awake runners with 2 building; a 96 GiB node leaves 71.

**Owner's decision: move both to the new node** when it is commissioned. Chosen on owner request
35FfGnMZMAFpdjeXqwcYq (internal id 01a27ead-30cd-7205-9754-5f7c0c77b2d8), which ended `DONE` at
2026-12-16T12:00:18.306Z with option index 0, "Move both to the new node", the recommended one. Here is what that
decides:
- **Size the node for 2 VM-runner builds plus both KVM sandboxes running:** at least 16 GiB, 4 CPU of requests and
  2 KVM slots more than the VM runners need. With both sandboxes running, a 64 GiB node holds 33 awake runners and a
  96 GiB node 71 (the table above).
- **Re-qualify both images on its CPU.** Then point `sandbox.android` and `sandbox.windows` at it.
- **.3 keeps them until then.** Its 2 KVM slots and 4 CPU / 16 GiB of `sandbox-budget` free up after the move.

Applying any of this is not part of this task, and nothing was changed on .3.

## What this did not measure

- **What the microcode does after the reboot.** Neither the vulnerability strings after the update nor its effect on
  build time was measured: both need a reboot.
- **SMT off on .3 itself.** The task forbids that reboot, and switching `smt/control` would have changed a production
  node. The cost above comes from pinned measurements.
- **Core scheduling's real forced idle.** .3's kernel has no `CONFIG_SCHED_CORE`, and no other machine here has SMT
  (HPC has none). Only its bound is given.
- **How long a Debian kernel build takes,** and the price of a dedicated node.
- **SMT yield for workloads other than a compile.**

## The owner's answer

- **Asked** 2026-12-16 09:53Z, with the four choices of the side-by-side table above and (a) as the recommended default.
- **How it was asked.** The task names `ask_owner`, but that tool takes questions only from the project's coordinating
  conversation, and it refused this task's session (`ASK_OWNER_COORDINATOR_ONLY`). The same question went to the owner
  as an owner request of kind DECISION, 35FcV7IWlwkJeZgdZg4X6.
- **The owner's question back.** Before answering, the owner wrote on the card's chat: "I will buy a dedicated node
  machine; considering the long term, which option do you recommend?"
- **The long-term recommendation given in reply:** (c) with a CPU that has no SMT, plus the microcode on .3, as under
  [Decision](#decision).
- **Answer:** owner request 35FcV7IWlwkJeZgdZg4X6 (internal id 01a27e45-e3d2-758b-8edb-786b1f447514) ended `DONE` at
  2026-12-16T09:57:16.944Z, chosen option index 2, **"(c) Dedicated node"**.
