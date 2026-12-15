# Cloud runner: should it run in microVMs (Kata / Firecracker)?

An evaluation, 2026-12-15. No code changed. Measurements cited are from the existing design records; nothing new was
measured on .3.

## 1. What runs where today

| Pod | Runtime | Boundary against the node |
|---|---|---|
| **Runner** (one per account, `orbit-cloud`) | **runc** (no `runtimeClassName`, `managed-runner-resources.ts`) | uid 10001, all capabilities dropped, no privilege escalation, read-only root, RuntimeDefault seccomp, NetworkPolicy. **Shares the host kernel.** |
| **Sandbox** (on demand, `orbit-cloud-sandboxes`) | **gVisor** (`runsc`, RuntimeClass `gvisor`, `sandbox.runtimeClass` in the profile) | gVisor's own kernel; root and `CAP_SYS_ADMIN` inside it (sandbox-design S1, S16, §11) |
| Android / Windows sandbox | runc + QEMU/KVM inside, two KVM slots on .3 | the guest VM |

The node is one machine, `workstation` (.3): 8 CPU / 62 GiB, Debian 12, kernel 6.1, k3s, `/dev/kvm` present. It
also runs a Ceph monitor, with the OSDs holding every account's data one hop away. Up to 32 runners run there
overcommitted: 250m / 1 GiB requests, 2 CPU / 4 GiB limits (managed-runner-k3s-xfs-deployment.md).

## 2. Where the risk actually is

The runner, not the sandbox, is the weaker boundary.

- A runner executes whatever the agent runs: builds, tests, scripts fetched from the web, prompt-injected commands.
  It does this on the **host kernel**, beside every other account's runner, the Ceph monitor and the kubelet.
- The runner also holds the account's most valuable things: model credentials, git credentials, the Drive mount.
- managed-runner-design.md already says this profile is fit for **invited testers only**, and that "public
  untrusted tenancy is blocked until the owner specifies and tests a stronger supported sandbox/VM runtime and its
  Ceph attach path". Open sign-up now gives every account a runner (`EVERY_ACCOUNT`). That gap is the real argument
  for a microVM.
- The sandbox already sits behind gVisor, a much smaller surface than the host kernel. A microVM improves it, but
  the gain there is mostly capability (§3), not safety.

## 3. What a microVM would buy

**Runner pods**
1. **A real tenant boundary.** A guest kernel per account; an escape needs a KVM or VMM flaw, not one of the
   host kernel's ~400 syscalls.
2. **Engines' own sandboxes would work.** Inside a guest kernel, user namespaces and mounts can be allowed without
   exposing the host. That unblocks Codex's bwrap sandbox and Antigravity Auto mode. Antigravity's Default fallback
   produced 204 approval cards for one user in one day (2026-12-13). The cheaper alternative (`hostUsers: false` plus
   a widened seccomp/AppArmor profile) needs kernel ≥ 6.3 on .3 and still widens the host kernel's surface.

**Sandbox pods** (sandbox-design v2 already names "Kata or Firecracker" for nested Docker)
1. Nested Docker and `docker compose`.
2. It removes gVisor's measured costs and quirks:
   - `pods/exec` seed throughput of 15.3 MB/s, against 49.1 MB/s with runc;
   - FUSE files cannot be `mmap`ed;
   - only `user.*` extended attributes; no file capabilities, `security.*`, `trusted.*` or ACLs;
   - `st_dev` cannot tell filesystems apart;
   - the FUSE root-lock deadlock that stops Go programs starting (wiki pitfall);
   - out of memory kills the whole sandbox (`gvisor_sentry`), not one process.

## 4. What it would cost here

1. **Memory and overcommit. This is the deciding cost.** A runc runner uses only what it touches, and the page cache
   is shared and reclaimable by the host. A VM is sized to its limit, so the guest fills its RAM with page cache that
   the host does not get back without balloon or free-page reporting. kata-deploy's RuntimeClasses also declare about
   130–160 MiB and 250m of fixed overhead per pod. With 32 runners overcommitted 4:1 on a 62 GiB node that also runs
   Ceph, the number of awake runners .3 can hold would likely fall, possibly a lot. This must be measured before
   anything else.
2. **Storage path.**
   - The PVC is XFS (reflink) over `rbd-nbd`, mounted on the host. Under Kata it reaches the guest through
     virtio-fs, so every `git`, `npm` and `go` metadata call crosses the VM boundary. That is usually faster than
     gVisor's gofer and slower than runc.
   - The fast path is `volumeMode: Block`: the guest mounts XFS itself. That is a storage-template change and needs
     re-proving the reflink and fencing work.
3. **The Drive mount.** The runner sees the Drive through the `drive.orbit.dev` CSI FUSE mount with
   `mountPropagation: HostToContainer`, which is also how a remount after a plugin restart reaches it. Kata does not
   carry host mount propagation into the guest the way runc does. This is the most likely functional blocker for
   runners; it needs a test, or the Drive moves to a FUSE mount inside the guest.
4. **Operations.**
   - A second runtime and a guest kernel and image to keep patched.
   - kata-deploy on k3s, to repeat on every k3s upgrade, like the gVisor shim and the local Ceph-CSI patch.
   - VM boot adds about a second to each start.
   - CPU contention with the two KVM slots Android and Windows share.

## 5. Kata or Firecracker

- **Kata with Cloud Hypervisor (or QEMU)** is the fit. It is a RuntimeClass, the same mechanism the sandboxes already
  use, so the manager's code barely changes:
  - Sandboxes: `sandbox.runtimeClass` is already a profile value, and admission compares a Pod's class against the
    profile's (`managed-runner-admission.ts:691`). The code comments and sandbox-design §11 that name gVisor would
    need rewording.
  - Runners: they need a new profile field, set into `runtimeClassName` and checked by the pod admission webhook.
- **Kata with Firecracker** is a poor fit. Firecracker has no virtio-fs and no hot-plug, so Kata needs the devmapper
  snapshotter and can hand the guest only block devices. That breaks Secret volumes, the CSI Drive mount and
  filesystem PVCs as they are used here.
- **Firecracker on its own**, the E2B or Fly pattern with snapshot and restore in about 100 ms, means replacing the
  Kubernetes backend: scheduling, PVC attach, fencing, NetworkPolicy, `pods/exec` and the admission webhooks. Its
  advantage is fast cold start and dense, short-lived VMs at scale. Neither is Orbit's problem today: one node,
  tens of long-lived runners. Not worth it.

## 6. Recommendation

1. **Yes in direction, for the runner first, as Kata + Cloud Hypervisor, but only after a spike settles memory and
   the Drive mount.**
   - The runner is the open-sign-up exposure the design itself names as blocked.
   - Engine sandboxes (Codex, Antigravity Auto) are a concrete product payoff.
2. **Sandboxes: keep gVisor for v1.** Move them to the same Kata class when v2's nested Docker is taken up. It is a
   profile value plus wording, once the runner spike has proven Kata on this cluster.
3. **Do not adopt Firecracker** directly or as Kata's hypervisor.
4. **If the spike shows .3 cannot hold enough Kata runners,** the honest alternatives are:
   - keep runc and restrict sign-up, as self-hosting.md already advises;
   - or run runners under the gVisor class already installed. That costs build speed, and engine sandboxes stay
     blocked.

### Spike, before any decision

Run this on a lab k3s with nested KVM, **not .3**: the wiki convention says .3's runtime configuration is not changed
without the owner.

1. Install kata-deploy with Cloud Hypervisor.
2. Run one runner Pod under runc, Kata and gVisor, and measure:
   - idle and post-build host RSS, and whether guest page cache is returned;
   - `npm ci`, web vitest, and runner-go `go test ./...` wall time on a reflink XFS PVC over virtio-fs, and on a
     block PVC;
   - whether the Drive CSI FUSE mount is visible, and whether it survives a plugin restart (remount);
   - whether Codex bwrap and Antigravity `set_mode auto` work with userns allowed in the guest;
   - time to start a Pod, and whether `pods/exec`, the NetworkPolicy and the egress probe still hold.
3. From the memory figures, compute how many awake runners .3 could hold under Kata.
