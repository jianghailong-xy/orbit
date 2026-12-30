# macOS sandboxes: research and spike (2026-12-12)

Can `sandbox_create` give a session a clean macOS machine, as it gives Linux, Android and (on the project
branch) Windows? This records the options, the constraints that decide between them, and a spike on the
Mac mini at 10.66.0.5. It is research, not a design: the owner's decisions in §6 come first.
[Linux sandbox design](sandbox-design.md) · [Android sandbox design](android-sandbox-design.md) ·
Windows: `docs/windows-sandbox-design.md` on `project/orbit-cloud-windows-sandbox-v1-35ApCqwU`

## 1. Answer

- **Yes, as a macOS VM on Apple hardware, under Apple's `Virtualization.framework`.** It is the only
  route that is both licensed and fast. Every serious tool (Tart, Lume, Anka, Orka, UTM) is a front end to it.
- **It is the Windows design with a Mac where the KVM node was.** Agents keep the Linux verbs
  (`bg_run {sandbox}`, `orbit sandbox exec`, `cp`, `--seed checkout`, screenshot, reset). The guest runs a
  Darwin build of the exec agent over virtio-vsock, the way `orbit-win-agent.exe` uses virtio-serial.
  Kubernetes is not in the path: a small **Mac host channel** on each Mac, like
  [docker-channel](../deploy/managed-runner/docker-channel/README.md), owns the VMs.
- **Owner-only, at most 2 running per Mac.** Apple's licence allows two macOS guests per Mac, for
  development and testing, and not as a service bureau. `Virtualization.framework` enforces the two.
- **10.66.0.5 is usable for development now, not for production.** With the VM on its internal SSD a guest
  boots to a working `exec` in 24.5 s and `exec` answers in 0.1 s. Its external disk is a spinning disk
  (19 minutes to boot); VMs never go there.
- **Save/restore needs an unlocked console session.** Virtualization.framework encrypts the state file with
  a key it makes in the user's keychain, which fails while the screen is locked. A production Mac host logs
  in by itself and never locks its screen.

## 2. Constraints that decide the design

| Constraint | Source | Consequence |
| --- | --- | --- |
| macOS runs only on Apple-branded hardware | macOS SLA | No macOS on .3's KVM or any Linux node. QEMU/Darling routes are out. |
| At most **2** macOS guests per Mac, "for software development, testing during software development, macOS Server, or personal non-commercial use", unless Apple agrees in writing | macOS 27 SLA §2B(iii), quoted in [Apple forum 845455](https://developer.apple.com/forums/thread/845455) | Capacity is 2 per Mac, and the slot count is a hard limit, not a quota. Linux guests do not count against it. |
| No "service bureau, time-sharing, terminal sharing or similar" use of virtualized copies | macOS SLA | **Owner-only**, like Windows v1 (O1). Other accounts stay off `kind=MACOS` until the owner settles this with Apple. |
| `Virtualization.framework` refuses a third macOS VM | [wiki: Apple limits macOS VMs to 2](orbit-wiki:35BEhK6zN57bWRHaL4INk) | The channel counts slots itself and S29 queues the rest. |
| Guest macOS ≤ host macOS | Virtualization.framework | Host 27.2.1 runs 26.x and 27.x guests. A host upgrade comes before a guest upgrade. |
| No nested virtualization in a macOS guest | Virtualization.framework | No Android emulator or Docker inside a macOS sandbox. Use `kind=android` / `linux` beside it. |
| Save/restore of a running VM (`saveMachineStateTo` / `restoreMachineStateFrom`) since macOS 14, arm64 only. The state file is encrypted with a key made in the user's keychain, so saving fails while the console session is locked (§5) | [Apple docs](https://developer.apple.com/documentation/virtualization/vzvirtualmachine/restoremachinestatefrom(url:completionhandler:)) | The Windows "restore a `clean` checkpoint" lifetime (D1) can carry over: boot once at image build, restore per create. Not yet working on 10.66.0.5 (§5). |
| A VM process needs the `com.apple.security.virtualization` entitlement | Virtualization.framework | Free entitlement, no Apple approval; a Developer ID-signed helper is enough. Root is not needed to run a VM. |

## 3. Options

| Option | What it is | Verdict |
| --- | --- | --- |
| **A. Own helper on `Virtualization.framework`** | A Swift binary in this repository (`src/macos/…`), run by the Mac host channel: APFS-clone a base bundle, restore its `clean` state, attach virtio-vsock (agent), a file-handle NIC (network), a framebuffer (screenshot). | **Recommended for production.** No third-party licence on the product path; save/restore, vsock and the NIC are ours to shape; Orbit already ships Swift on macOS. Roughly the size of `orbit-win-init`. |
| B. Tart | Cirrus Labs' CLI ([openai/tart](https://github.com/openai/tart)), now owned by OpenAI. OCI images on ghcr.io, APFS clones, `exec` through a guest agent, Softnet isolation, suspend. | **Use for the lab and image bootstrap only.** Its licence is now **FSL-1.1-ALv2** with a *No Competing Use* clause (making it "available to others in a commercial product or service" that substitutes for it). Offering VM sandboxes is close to that line; internal use is allowed. Each release becomes Apache-2.0 two years after it ships. Note: Homebrew's `cirruslabs/cli` tap no longer carries it. |
| C. Lume (`trycua/cua`, MIT) | CLI plus a local HTTP API (`lume serve`) over Virtualization.framework; OCI images; v0.10.0 on 2026-12-08. | **Viable fallback** if A is too much work: MIT, and its HTTP API is already the shape of a host channel. Less proven at fleet scale than Tart; check its exec/isolation story before relying on it. |
| D. Seatbelt (`sandbox-exec`) or a separate user on the host | Process sandbox on the runner's own macOS. | **No.** Not a clean machine, no root, no reset, the host's files and LAN in reach, and `sandbox-exec` is deprecated. |
| E. Hosted Macs (AWS EC2 Mac, MacStadium/Orka, Scaleway) | Rented Apple hardware, often with its own VM layer. | **Capacity expansion later**, not v1. EC2 Mac bills a dedicated host for 24 h minimum; Orka is MacStadium's own orchestrator. The same 2-VM and service-bureau terms apply. |
| F. macOS under QEMU/KVM on Linux | OSX-KVM and similar. | **No.** Violates the SLA, and has no Apple Silicon guest. |

## 4. How it would fit Orbit

```text
runner: orbit sandbox exec / cp / screenshot / reset, bg_run {sandbox}
  → WSS /api/sandboxes/:id/exec?op=…            (unchanged, kind-aware as in Windows §7)
  → apiserver → Mac host channel (HTTPS + bearer over WireGuard 10.66.0.x, one per Mac)
  → orbit-mac-vm helper (one process per VM, under the channel's launchd agent)
  → virtio-vsock → orbit-mac-agent in the guest (Darwin build of sandbox-init's run/attach/kill/tar)
```

| Piece | Proposal | Windows counterpart |
| --- | --- | --- |
| Kind and profile | `kind: macos`, one profile `macos26-dev` (macOS 26 + Xcode CLT; an Xcode profile later). Image and size fixed by the profile. | `kind: windows`, `win11-dev` (D2) |
| Lifetime | Ephemeral: APFS-clone the base bundle (0.05 s measured), restore `clean`, discard on stop. No wake. | D1 |
| Size | 4 vCPU, 4–6 GiB, a 50 GiB sparse disk (12 GiB used in the Cirrus base). Two per Mac at most, fewer if host RAM says so. | D3 |
| Control channel | virtio-vsock to a LaunchDaemon agent in the guest; no guest network service. Tart's `exec` proves the shape (stdin, exit code 7 came back intact). | virtio-serial, §7 |
| Network | Guest NIC on `VZFileHandleNetworkDeviceAttachment` (Tart: `--net-fd`), fed by a userspace stack in the helper that allows public egress only, like passt. Root-free. Softnet does the same but needs root. **The default NAT is not acceptable** (§5). | passt, §5 |
| Screenshot | The VM's framebuffer from the helper, PNG out; works with the guest hung. | QMP `screendump` |
| Seed | `tar-in` of the runner's bundle into `/Users/orbit/work`, `git clone` the bundle there. | `C:\work` |
| Host channel | Launchd agent in a dedicated host user's GUI session (VMs need an Aqua session for graphics), Python stdlib or Swift, docker-channel rules: its own label only, template only, slot cap, bearer token. | k8s Pod + quota |
| Readiness | Canary: restore, agent hello, `set-time`, egress to the public internet allowed, 192.168.0.0/16, 10.0.0.0/8, 172.16.0.0/12 and the host refused. | §5 |

Runner, MCP and client surfaces follow Windows §8 with `MACOS` for `WINDOWS`, POSIX paths (no drive-letter rule),
`bash -lc` instead of `pwsh` for `bg_run`, and refusals named `SANDBOX_MACOS_*`. Worktree mounts stay Linux-only.

## 5. Spike on 10.66.0.5 (2026-12-12)

**Which machine.** 10.66.0.5 is runner **"long's Mac mini"** (workspace `wikova`). The workspace named
`orbit-ws05` is bound to a different runner, `longdeMac-mini.local` (an M2 with 8 GB at 192.168.1.3), which
the 12-10 study found unfit ([session](orbit-session:35CGJxmHUxxikLUqCer3C)).

| Host fact | Value |
| --- | --- |
| Model | Mac mini `Mac16,10`, Apple M4, 10 cores (4P + 6E), 16 GiB, macOS 27.2.1, `kern.hv_support=1` |
| Internal SSD | 228 GiB, **7.4 GiB free** |
| External | 1.8 TiB APFS on USB at 5 Gb/s through a hub, **a spinning disk: 60 random 4 KiB reads/s, 16.6 ms each** |
| Memory | Desktop apps, Xcode Simulator and the runner's Codex sessions in use; swap 9.5–10.7 GiB of 10–11 GiB used during the spike |
| Admin | No passwordless `sudo`; FileVault on (a reboot needs a person); SIP on |

Tart 2.43.0 from the notarized release (checksum matched), everything under `/Volumes/long/orbit-macvm`
(nothing installed in the system), image `ghcr.io/cirruslabs/macos-tahoe-base:latest` (macOS 26.6.2), VM at 4 vCPU / 4 GiB:

| Step | Measured |
| --- | --- |
| Pull 33 GB from ghcr.io to the external disk | 793 s (~40 MB/s) |
| Clone the 50 GB VM (APFS clone) | **0.05 s** |
| Cold boot to `tart exec` answering, on the spinning disk | **19 min 9 s** on the second boot (sshd banner at ~100 s, desktop drawn at ~3 min, the agent last); **448 s** and **519 s** on the third and fourth, with the host's cache warmer. A first boot right after the clone never got that far in 10 min. |
| `exec true` round trip | 10.8 s right after boot, 5.1 s a minute later, 3.1 s on a settled guest (guest I/O bound; this is the disk, not vsock) |
| Stop | 0.7 s |
| `git clone --depth 1` of swift-argument-parser in the guest | not finished after 13 min at ~100 IOPS; stopped |
| Suspend (save state), spinning disk | **Failed twice**, with and without `--suspendable` (which drops the audio, entropy and input devices save cannot carry): "The virtual machine failed to save with error “permission denied”", no state file written. The next `run` was therefore a cold boot (519 s) and the marker file was gone. **Not explained yet.** Candidates: the state file is on an external volume and Virtualization's sandboxed XPC service writes it, from a process started over SSH with no Removable Volumes (TCC) grant; or a macOS 27.2 host change. Not tested: the internal SSD has no room for a VM. Save/restore is what the `clean`-checkpoint lifetime (M5) rests on, so it is the lab's first check. |
| Guest | macOS 26.6.2, user `admin` with passwordless `sudo`, 46 GiB disk with 17 GiB free, git, CLT swift, Homebrew, Node 24, Python 3 |
| Guest network on the default NAT | Public HTTPS 200. **Reached the host (192.168.64.1), the LAN router (192.168.1.1) and the k3s node .3 (192.168.1.11).** Did not reach WireGuard 10.66.0.x. |

**The same VM on the internal SSD.** After freeing 51 GB (Ollama models, simulator devices, user caches; owner's
request), the VM bundle was copied to `~/orbit-macvm` and its zero blocks released (28 GB on disk):

| Step | Spinning disk | Internal SSD |
| --- | --- | --- |
| Random 4 KiB reads of the VM disk | 60 IOPS, 16.6 ms | **13,920 IOPS, 0.1 ms** |
| Cold boot to `tart exec` answering | 7.5–19 min | **24.5 s** (35 s when started through `open`) |
| `exec true` round trip | 3.1–10.8 s | 0.75 s, 0.25 s, then **0.10 s** |
| `git clone --depth 1` of swift-argument-parser | > 13 min | **5.4 s** |
| `swift build -c release` of it, 4 vCPU | — | **141 s** |
| Host while building | swap 9.5–10.7 GiB used | swap 2.8 GiB used, VM resident 1.9 GiB |
| Stop | 0.7 s | 0.1 s |

**Why suspend fails.** It failed on the SSD too, and again with Tart started in the console session through `open`.
The unified log (`/usr/bin/log`: zsh's `log` is a builtin) names the cause at the moment of the save:
`com.apple.Virtualization.VirtualMachine: SecKeyCreateRandomKey_ios failed: -25308 errSecInteractionNotAllowed
("Failed to generate keypair")`. The console session was locked (`CGSSessionScreenIsLocked=Yes`), so the keychain
could not make the key that encrypts the state file, and Tart reported it as "permission denied".

**Suspend/resume with the console unlocked** (owner unlocked it; two cycles, same VM, 4 GiB guest):

| Step | Cycle 1 | Cycle 2 |
| --- | --- | --- |
| Suspend (pause, save, exit) | 4.39 s | 3.99 s |
| State file `state.vzvmsave` | 1.78 GB | 1.68 GB |
| Resume to `exec` answering | **18.07 s** | **6.79 s** (state file still in the host's cache) |
| After resume | marker file and a background `sleep` (same PID) intact; guest uptime 40 s → 43 s, so a true resume, not a boot | same |

Tart deletes the state file once it has resumed. For the `clean`-checkpoint lifetime the helper must keep it and
restore a copy per create. The key is in this user's keychain on this Mac, so a checkpoint restores only where it
was made: each Mac builds its own `clean` state from the shared disk image, and cannot pull one from a registry.

**One `clean` state restored many times.** The VM booted fresh (21.9 s), wrote `/tmp/clean-marker` and started a
background `sleep`, and was saved once (2.3 s, 1.78 GB). Each trial APFS-cloned the bundle (`cp -c` of disk, NVRAM,
config and state file: 0.02–0.03 s), resumed the clone, checked it, wrote `/tmp/trial-N`, stopped and deleted it:

| Trial | Restore to `exec` answering | Clean marker | `sleep` from the checkpoint | Files of earlier trials | Saved state afterwards |
| --- | --- | --- | --- | --- | --- |
| 1 | 10.42 s | present | same PID 674 | none | unchanged (SHA-256) |
| 2 | 9.68 s | present | same PID 674 | none | unchanged |
| 3 | 9.68 s | present | same PID 674 | none | unchanged |
| 4 | 5.90 s | present | same PID 674 | none | unchanged |

So the Windows D1 lifetime carries over: one checkpoint, a CoW clone per create, about 6–10 s to a working guest,
nothing leaking between creates, and the checkpoint never consumed. Each clone keeps the checkpoint's MAC address,
and M3 found that it must: a state restores only under the identity it was saved with (see M3 results below).

**Clock.** Each restored guest's uptime read 23–26 s, the checkpoint's. Trials 1–3 showed the host's time, but trial
4's guest clock still read the checkpoint's (26 min behind) when checked. The helper sends `set-time` after every
restore, as Windows does, rather than waiting for the guest to sync.

**The keychain rule, measured.** Saving needs the key once (first save, console unlocked); later saves work while
locked. **Restoring needs the console unlocked every time:** four restores while it was locked all failed with
`VZErrorDomain Code=12 … “permission denied”`, logged as `SecKeyCreateDecryptedDataWithParameters failed: -25308`
on a Secure Enclave key (`sepk:p256`). The same four succeeded once it was unlocked.

**What this proves.** The VM path works on this Mac without root: clone, headless boot from an SSH session,
agent exec with stdin and exit codes, a real build, stop, at usable speed on the internal SSD. **Not yet proven:**
two VMs at once (clones need their own MAC), and the network filter.

### M1a results (2026-12-22, one VM)

Phase M1 (a), (d) and (e) of the [plan](macos-sandbox-plan.md), on the same Mac (host macOS 27.2.1, guest 26.6.2, 4 vCPU / 4 GiB).
Each result names its `bg_run` job (`bgj_…`). Free space on `/` never fell below 20.1 GiB, and every clone was deleted.

**The VM and its clean state are back on the SSD** (`bgj_ae6e0863015b`).

| Step | Measured |
| --- | --- |
| Copy the 50 GB disk from the spinning disk, all-zero 4 KiB blocks kept as holes | 369 s; 28.49 GiB written, 28.59 GiB allocated; source and copy have the same SHA-256 (`f95bc35b…`) |
| Boot to `exec` | 26.7 s |
| Save the clean state | 2.4 s, 1.51 GB, SHA-256 `24672fc1…` |
| Clone, then restore the clone to `exec` | 0.03 s, then **6.09 s**; marker file and the background `sleep` (same PID 771) present |
| Clean state afterwards | unchanged, and unchanged again after every clone below |

Skipping a 4 KiB block with a seek does not make a hole on APFS: the copier (`m1a-copy4k.py`) writes and then punches each hole with
`F_PUNCHHOLE` as it goes.

**1 GiB through `tart exec -i`, tar on stdin/stdout** (`bgj_688cbda2fbe6`). Random data was generated on the host and hashed as it
came back, never stored there. In all three rounds the hash sent, the guest file's and the one that came back were equal.

| | Round 1 | Round 2 | Round 3 | No disk or tar |
| --- | --- | --- | --- | --- |
| Into the guest, its `sync` included | 273 MB/s | 323 MB/s | 340 MB/s | 363 MB/s (to `/dev/null`) |
| Out of the guest | 204 MB/s | 197 MB/s | 222 MB/s | 160 MB/s (from `/dev/zero`) |

**This needs a `tart exec` client that is not 2.43.0.** The rounds used 2.42.0's client against the VM run by 2.43.0. With 2.43.0's own client
16 MiB of stdin arrives, and 64 MiB or more fails every time with `Transport became inactive`, at any rate from 50 MB/s up
(`bgj_c15cda0ef371`, `bgj_ed0bb93c14fc`). It is a known Tart bug, [openai/tart#1492](https://github.com/openai/tart/issues/1492): its HTTP/2 library now closes a
connection after 200 control frames in 30 s. The fix, [#1493](https://github.com/openai/tart/pull/1493), was not merged on 2026-12-22. Until a release has it, the driver
ships 2.42.0's client, or sends stdin in parts of at most 16 MiB, one `exec` each (the issue's workaround, not tried here). The issue
reports output as unaffected; we measured output with 2.42.0's client only.

**Screenshot.** Both ways work headless, with `--no-graphics` from an SSH session. **The plan should use `screencapture` in the guest.**

| Method | Works | Time | Notes |
| --- | --- | --- | --- |
| `screencapture -x` from our own LaunchAgent, as the image ships | **No**, exit 1, "could not create image from display" | — | It has no Screen Recording permission (`bgj_9655f32de14c`, `bgj_2dc92631b688`). |
| The same, after adding its program to the guest's `TCC.db` | Yes, 5 of 5 | 0.45–1.18 s with the PNG on the host; capture alone 0.10–0.82 s | SIP is off in this image, so root can write the grant (`bgj_2dc92631b688`). |
| `screencapture -x` through `tart exec` | Yes, 5 of 5 | 0.11–0.34 s with the PNG on the host | Tart's agent is itself a LaunchAgent in the autologin session, and the image already grants it (`bgj_9655f32de14c`). |
| A frame from `--vnc-experimental` | Yes, 10 of 10, plus 6 of 6 from the first moment after a restore | **0.02–0.03 s** | Restored and cold-booted guests; a frame also came 6 s into a boot, before `exec` answered, still a single colour (`bgj_dee9aedc94d1`, `bgj_2dc92631b688`). |

Why the guest: VNC is faster and does not need the guest's help, but it is a private Apple server inside the `tart run` process, and **a
client can kill the VM through it**. A client that asked for raw frames only, without the pseudo-encodings the server expects, ended `tart run`
with SIGTRAP on both tries (`bgj_3dac8fe5012a`, `bgj_9655f32de14c`), and [openai/tart#1382](https://github.com/openai/tart/issues/1382) reports crashes with ordinary clients.
So the v1 driver leaves `--vnc-experimental` off, and a hung guest has no screenshot. A capture that `orbit-mac-agent ctl` runs itself, as a child of
`tart exec`, should need no new permission, as `bash` needed none; one made by `orbit-mac-agent serve` needs the image (M4) to grant that binary Screen Recording.

**Lume 0.11.0** (`trycua/cua`, MIT, commit `4c39ae2`). Installed under `~/orbit-macvm/lume` with its home redirected there. `lume serve` ran our own VM: an
APFS clone of its disk and NVRAM, plus a `config.json` in Lume's format. No image was pulled. Rows marked *run* are from
`bgj_ac9a0b74d4aa`, *read* from its source at that commit.

| `VmDriver` verb | `lume serve` HTTP API | Covered | How we know |
| --- | --- | --- | --- |
| `clone` | `POST /lume/vms/clone`, under 0.01 s | **Yes** | run |
| `run` | `POST …/:name/run {"noDisplay": true}`: 202 at once, SSH answered 7.1 s after a cold start | **Yes**, but a failed start shows only by polling | run |
| `suspend` | `POST …/:name/suspend`, 2.2 s, with the default devices | **Yes** | run |
| restore into a clone | `clone` with `withSavedState: true`, then `run`: SSH in 6.1 s, twice; marker and PID kept, nothing left from the first clone, source state unchanged | **Yes, with two gaps** (below) | run |
| `exec` with stdin and exit code | No route (`POST …/exec` is 404). The CLI's `lume ssh` returns exit codes (7 came back) but never sends stdin: `cat` timed out | **No** | run |
| `stop` | `POST …/:name/stop`, 6.3 s even with `force`: the handler always waits 5 s | **Yes**, slow | run; the wait is read |
| `delete` | `DELETE /lume/vms/:name`, 0.2 s | **Yes** | run |
| `ip` | `ipAddress` in `GET /lume/vms/:name` | **Yes** | run |
| `screenshot` | No route (404). `GET /lume/vms/:name` gives a `vncUrl`, and frames came from it in 0.04–0.08 s (`bgj_c3999a1472e7`) | **No**, only through the same private VNC server | run |

The gaps a Lume driver has to close:

1. **`exec`.** `run` takes `forwards`, guest TCP ports published on the host's loopback over vsock, if the guest answers Cua's small protocol on vsock port 1024
   (read). `orbit-mac-agent` could speak it, which needs no guest SSH. The CLI's `--vsock-unix` connects the other way, guest to host, and is not in the HTTP API (read).
2. **A failed restore boots instead.** Given a damaged state, Lume logged the error, deleted the clone's state and cold-booted; the API reported a
   running VM (run). The source reads the same for any restore error, so a locked console would look like a slow, unclean create.
   The driver must check `CONSOLE_LOCKED` first and prove the clean marker after.
3. **Two restored clones at once.** A clone with a saved state keeps its source's MAC address and machine identifier, and Lume cold-boots a second one
   while the first runs (read). M1c decides whether Tart can do better.
4. **`screenshot`**: use the guest's `screencapture` through gap 1's `exec`, as with Tart.
5. **It logs in to the guest.** With VNC on, `serve` runs `ssh lume@<guest>` to write the VNC password into the guest (read); two of those processes
   outlived `serve` and had to be stopped by hand. `vnc: "disabled"` avoids it (read).

Also read: `run` takes `network: "gateway:<socket>"`, which hands the guest's frames to a socket as Tart's `--net-fd` does (relevant to M1b), and a third macOS guest
is refused with 409. Not tested: whether a state saved by Tart restores under Lume.

**End state** (`bgj_974cf1648ebd`): no VM running, `orbit-spike-1` and its clean state on the SSD, no clones, 22.0 GiB free on `/`.

### M1b results: the network filter (2026-12-22, one VM)

Phase M1 (c) of the [plan](macos-sandbox-plan.md), on the same Mac (host now macOS 27.3), as its ordinary user (uid 501), with no sudo.
**The plan should use Tart `--net-fd` with our own filter on gvisor-tap-vsock.** It needs no root, refused every private target we tried and
costs no measurable speed. Softnet does not start without root.

| Option | Runs without root | Public HTTPS | Private targets | 100 MiB public download, 3 runs |
| --- | --- | --- | --- | --- |
| Default NAT, the control (`bgj_85474d06f125`) | Yes | 200 | **Reached** the host, the router and the k3s node | 51.1, 52.1, 47.7 MB/s |
| **`--net-fd` + filter**, cold boot (`bgj_4629877b5c71`) | **Yes** | 200 | **All refused** | 46.2, 47.2, 55.1 MB/s |
| The same, restored from a saved state (`bgj_4629877b5c71`) | **Yes** | 200 | **All refused** | 51.6, 43.7, 55.9 MB/s |
| `--net-softnet-block` (`bgj_965bdea66434`, `bgj_1c3a99ae6805`) | **No** | not run | not run | not run |

The host itself downloaded the same file at 52.0–56.5 MB/s, so the internet line sets these numbers and the filter's own ceiling was not measured. It used
about 0.5 s of CPU per 100 MiB, and 78 MB of memory.

**The matrix, from inside the guest.** The host, LAN and mesh ports below all answered the host itself in the same job as the NAT column, except on
192.168.64.1. Nothing answered it at 169.254.169.254, 172.16.0.1 or 100.64.0.1, so for those three only the refusal says anything.

| Target | Default NAT | `--net-fd` + filter |
| --- | --- | --- |
| `https://www.apple.com`, `github.com`, `one.one.one.one` | 200 | 200 |
| Host, 192.168.64.1 ports 22, 5000 | **reached** | refused |
| Host, its LAN address 192.168.1.35 ports 22, 5000 | **reached** | refused |
| Host, its mesh address 10.66.0.5 ports 22, 5000 | **reached** | refused |
| LAN router 192.168.1.1, TCP 53, 80, 443 and UDP 53 | **reached** | refused |
| LAN gateway 192.168.1.254 ports 80, 443 | **reached** | refused |
| k3s node 192.168.1.11 port 445 | **reached** | refused |
| 10.66.0.2 ports 22, 8443; 10.66.0.4 port 22; 10.66.0.3 ports 6443, 30500 | no answer | refused |
| 169.254.169.254 | no answer | refused (see below) |
| 172.16.0.1, 100.64.0.1 port 80 | no answer | refused |
| A public name that resolves to 192.168.1.1 (`192.168.1.1.nip.io`) port 80 | **reached** | refused |
| IPv6 `2606:4700:4700::1111` | no route | no route |

- 192.168.64.1 did not answer the host before the VM started, because the NAT creates it; in the filter runs that address is the filter's own gateway.
- **169.254.169.254:** macOS treats 169.254/16 as on-link and asks for it by ARP, which the filter did not answer then, so an ordinary connect timed out. (Since 2026-12-26 it answers for this one address; see below.) With a guest route
  sending it to the gateway, the filter refused it on ports 80 and 443 (`bgj_1c3a99ae6805`).
- A refused target gets a TCP reset, or "port unreachable" for UDP, in about 1 ms, and a line in the filter's log.

**The filter** is now [`src/mac-netfilter`](../src/mac-netfilter/main.go) (M3 moved it from the spike's `scratch/macvm-netfilter`), about 300 lines of Go on gvisor-tap-vsock v0.9.1. It starts `tart run … --net-fd 3` as its child and holds
the other end of the NIC's datagram socket. It takes the library's switch, DHCP server and UDP proxy, but not its `virtualnetwork` package, whose TCP and UDP forwarders
call `net.Dial` with no hook for a policy. Each guest flow ends in the filter's own stack and is dialled again from the host user's sockets. One function checks the address of
each of those sockets just before `connect`, so a DNS name cannot get around it. DNS sent to the gateway goes to 1.1.1.1.

What M3 and M5 must do with it:

1. **Bake `clean` with `--net-fd`.** The state saved on the default NAT does not restore onto a socket: both tries logged `VZErrorDomain Code=1 "Internal Network Error."` and the VM
   stopped; on the second we read Tart's exit status, which was 0 (`bgj_3db2aec9a223`, `bgj_1c3a99ae6805`). A state saved under the filter restored under a new filter process in 3.3 s, and HTTPS
   worked 0.3 s later with no DHCP renewal. Keep the gateway's address and MAC fixed, since the guest remembers both.
2. **Run one filter per VM and watch it.** With the filter killed the guest had no network at all, so it fails closed, but Tart keeps running (`bgj_1c3a99ae6805`).
3. **Know what it leaves out.** `ping` gets no reply from anywhere, because ICMP is not forwarded, and there is no IPv6. The router's own public address counts as public; whether the
   router answers on it from inside was not tested.
4. **Choose the resolver.** The spike used 1.1.1.1. Sent one at a time with a fixed query ID, 82 and 95 of 150 queries to it went unanswered from the host, and 86 of 150 and 53 of 100
   from the guest. 8.8.8.8 lost 1 of 300 from the host and 0 of 250 from the guest. So the loss is not the filter's, and it explains the one unanswered query in each matrix run
   (`bgj_c03eeea2c6a8`). With random IDs nothing was lost to either (`bgj_1c3a99ae6805`). We suggest 8.8.8.8.

**Softnet 0.26.0** stops before it creates an interface, both alone and started by Tart with the plan's ranges blocked:

```text
root privileges are required to run and passwordless sudo was not available
RuntimeFailed(why: "Softnet process terminated prematurely")
```

The first line is Softnet's and the second is Tart's, which exits 1. Its README asks for the SUID bit on a root-owned binary, or passwordless sudo, so we stopped there. `sudo` was kept
out of its `PATH`, so nothing asked for it. Tart's help also says Softnet lets the guest reach the bridge's gateway, which is the host, unless that is blocked too (read, not run).

**End state** (`bgj_f7a91104dbd4`): no VM or filter running, no clones, `orbit-spike-1` and its clean state unchanged (`24672fc1…`), 19.96 GiB free on `/`; the lowest recorded during the
runs was 18.25 GiB. That clean state was saved on the default NAT, so M3 has to bake a new one under the filter. The filter's binary and the `m1b-*` scripts stay in `~/orbit-macvm`.

### M3 results: the agent and the driver (2026-12-22, one VM)

Phase M3 of the [plan](macos-sandbox-plan.md), on the same Mac (macOS 27.3). The guest agent is `src/vm-init/cmd/orbit-mac-agent`, and the driver is
`src/vm-init/internal/macvm`, whose `lab_test.go` holds the tests below. **Every `ctl` verb passes through `tart exec -i` against a VM restored
from a clean state saved under the filter** (`bgj_c9d39aa866f6`).

| Check | Result |
| --- | --- |
| Create, from the clone to a proven guest | 5.9–7.1 s. The agent answers after 5.4–5.6 s; the rest is `set-time` and the network matrix |
| `status` | The agent instance the clean state was saved with, which is the driver's proof that the guest was restored and not booted |
| `run` with stdin, stdout, stderr and an exit code; `run` on a terminal | Pass, exit code 7 came back |
| `attach` from an offset, then `kill` | Output resumed at the offset asked for; both processes ended, one of them a child that had left the group |
| `tar-in` and `tar-out` of a directory | Names, contents, modes and a link kept |
| `tar-in` and `tar-out` of 300 MiB | 213 MB/s in, 110 MB/s out, same SHA-256 |
| Screenshot by `screencapture` as a child of `tart exec` | 205 KB of PNG in 0.48 s |
| `set-time` with the guest's clock 354 days off | 20 ms off afterwards |
| The clean state after all of it | Unchanged (SHA-256) |

| Fault (`bgj_01563392289e`) | Reported as | After |
| --- | --- | --- |
| The network filter is killed | `HELPER_EXIT` | 1.3 s |
| Tart is killed | `VM_EXIT` | 0.2 s |
| The guest agent is killed; launchd starts it again | `AGENT_OFFLINE` | 5.9 s |
| A public address listed as private, so that the guest does reach it | `NETWORK_UNCONFINED`, at create | — |

A reset took 6.25 s, with eight busy loops running on the four vCPUs until then; under that load the slowest of 20 `status` calls took 2.3 s. The
job also proved that a file and the processes from before the reset were gone.

**A saved state is bound to its VM's identity** (`bgj_3373af3c20d9`). Clones of one clean state, restored one after another:

| Changed in the clone | Restore |
| --- | --- |
| Nothing | Works, 6.7 s |
| MAC address (`tart set --random-mac`) | `VZErrorDomain Code=12 "The virtual machine failed to restore with error “invalid argument”."` |
| Machine identifier (`--random-serial`) | The same |
| Both | The same |

So a clone of a saved state keeps both, and the driver gives a new identity only to a clone of an image, which is what a bake starts from. The shared MAC address
does no harm, because each VM is alone on its own filter's network. Two VMs at once with one machine identifier were not tried (M1c). If macOS refuses them, a Mac
with two slots bakes one clean state per slot, each with an identity of its own.

**The clean state** (`bgj_477cbe27cde9`): the base image with the agent, its LaunchAgent and a new identity booted in 18.2 s. The bake took 51 s, 30 s of it
letting the desktop settle, and the state is 1.58 GB. The guest's own `shutdown -h now` had not ended the VM after 60 s (`bgj_e7153c3f6fdc`), so the image is synced and then stopped by Tart.

**The console lock** (`bgj_dd523e96ae1b`). With the screen locked by the Mac's owner, a create was refused with `CONSOLE_LOCKED` in 21 ms, and nothing was cloned. This Mac
never locks by itself, because its display-sleep and screen-saver timers are both 0. The production host needs the same two settings (plan §2).

**Also found:**

- The host's `tar` packs extended attributes as `._` files, and the guest extracts them as ordinary files. Whatever packs a copy on a Mac should set `COPYFILE_DISABLE=1`.
- From the lab Mac itself, the router did not answer on its own public address on the ten TCP ports tried or on UDP 53, so the filter has no extra rule for it. Another router might.

### M4 results: the guest image (2026-12-25, one VM)

Phase M4 of the [plan](macos-sandbox-plan.md), on the same Mac (macOS 27.3.1). The recipe is
[`deploy/managed-runner/macos-sandbox-image`](../deploy/managed-runner/macos-sandbox-image/README.md).
**The image is `10.66.0.3:30500/orbit/macos26-dev@sha256:74c6ac8e0d7507e6ce5d6dcde6d78411d040c9a781458482cd7125db4fbb4075`** (tag `0008e8436c`).

| Step | Measured |
| --- | --- |
| The pinned base on the SSD: a clone of `orbit-spike-1`, then only the blocks that differ from the archive (`bgj_3fdeac754c2a`) | 362 s, 1.57 GiB written; all 94 chunks match the manifest of `sha256:f747a198…` |
| Build: Packer, first login, second boot and its checks (`bgj_40491f121a38`) | about 3 min 20 s |
| Push, then compare the VM with the registry's manifest (`bgj_31bcf9e9bff0`) | about 4 min; 23.2 GiB, of which 6.0 GiB is not in the image that was published before it; all 95 parts match |
| Pull it back by digest, over the parts that the Mac already had (`bgj_1e30bbb3375c`) | all 95 parts match; 23.0 GiB of the SSD free after it |
| The pulled image boots and its agent answers (`bgj_3c9c61a2d654`) | hello after 27 s, on a busy Mac |
| `ssh admin@<guest>` from the Mac (`bgj_3c9c61a2d654`) | connection refused; the guest has no user `admin` |
| Clean state and every `ctl` verb, through the driver and the network filter (`bgj_01309834f1f8`) | baked in 63 s; all eight verbs pass |
| Sleep, screen saver and screen lock, after a restore and after a 36 h clock jump (`bgj_26af353db675`) | still off in 5 of 5 restores |

What the build found:

- **The base answers on ports 22 and 5900**, with Remote Login and Screen Sharing on (`bgj_3c194823d2c1`). Both refuse in the finished image.
- **macOS does not delete its last administrator.** `dscl` answers `eDSPermissionError`, and `sysadminctl` says that it is the last admin or secure token user. With its
  record file removed and `opendirectoryd` started again, the account is gone (`bgj_7c3073e2d61e`).
- **macOS 26 ignores `softwareupdate --schedule off`** and drops `AutomaticCheckEnabled`. Disabling the service `com.apple.softwareupdated` works.
- **`sysadminctl -screenLock off` early in a first login changes nothing and exits 0.** The lock stayed at 300 s (`bgj_c40acf06f949`), so the recipe repeats it until
  the status says off.
- **Deleting files in the guest gives their blocks back to the Mac**, so a smaller guest is a smaller image with no zeroing.
- **A bake loses the screen's settings.** macOS files the screen saver and screen lock settings under the machine's UUID, and a bake gives its VM a new one: in the first
  image's clean state the lock was back to "immediate" (`bgj_10ca5744d740`). Defaults for every host, in `/Library/Preferences` or in `/Library/Managed Preferences`, did
  not carry over either (`bgj_27780ad94157`). A root daemon now sets them at every boot.
- **A screenshot right after a clock jump can still fail,** and the screen's settings are not why. With them right, `screencapture` exited 1 on the first screenshot in 2 of 5
  restores (`bgj_0f7b23e71055`); then 4 of 4 restores took all ten (`bgj_14558b70b9a6`). Clones that were booted, not restored, never failed. `TestLabScreenshotAfterJump`
  tries it. The cause is open.
- **`tart exec -i` can fail a command that worked.** Once, `ctl status` exited 1 with "close |1: file already closed" (`bgj_01309834f1f8`). The driver no longer does this; see M4b.
- **`tart delete` of one cached image also removed the seeded base.** Tart clears every cached digest that it did not pull itself. A base that Tart pulled stays.

### M4b results: a command's end and its stdin (2026-12-25, one VM)

By its source, Tart's guest agent answers with an error in place of the command's exit code when it cannot pass stdin on, and any of it that arrives after the command
has exited is such a case. In 0.15.0, which the image has, that is both the end of stdin (`close |1: file already closed`) and data (`write |1: broken pipe`); 0.16.0 forgives
the data only. Every call with input can meet it, because `run`, `attach`, `tar-in` and `check-network` may all exit before their input ends. The driver now avoids it:

- **A call without input has no `-i`**, so its stdin is `/dev/null` in the guest. That includes the driver's own `status` and `set-time`, which used to pass an empty input.
- **A call with input runs under `/bin/sh` in the guest,** which marks the command's end on stderr, reads what is left of stdin, and exits with the command's code. The driver
  takes the mark out and ends stdin when it sees it, so the end always finds a reader. No error text is matched and nothing runs twice.

| On one restored guest | Driver before (`bgj_f72cb90fb05e`) | Driver now (`bgj_ac76ca4153a3`) |
| --- | --- | --- |
| 200 × `status` | 200 right, about 41 ms each | 200 right, about 42 ms each |
| 220 calls with input that ends at once, never ends, or is read | All right | All right |
| 50 × `run` that exits 7 with 4 MiB of input unread | **All 50 exit 1, "broken pipe"** | 29 exit 7; `ctl` itself answers 255 to 21 |

The close race is rare: it did not come up in the lab with the driver before, and a unit test shows it instead. Six creates in a row worked, each guest without the file and the process that
the one before had left, and the clean state kept its SHA-256 (`bgj_ac76ca4153a3`).

**Fixed in the code and now in an image: `ctl` could miss the end of a command while its client still sent input.** This was a second race, in our own code and not in Tart: it also
happened on Linux, without a VM. The call ended with 255 and no exit record, which says that the command's state is unknown; `attach` still gave the code. The record was lost in three places:

- **In `ctl`.** The agent closes the call's socket when the command has ended. `ctl`'s next write to it failed, and `ctl` took that for a client that went and closed before it read the exit
  record. A failed write now only stops the relay of stdin.
- **In `serve`.** Its own failed write to the ended call cancelled the output. Now only the client's going does.
- **In the agent's channel (`internal/mux`).** The agent could give credit for stdin just after it had sent the exit record. The other end takes any frame after the last one as a broken
  protocol, and the record could go with the connection. No credit follows the end now.

`TestEndWhileTheClientStillSends` runs and attaches to commands that end while their client still sends 4 MiB, and `TestClientThatGoes` shows that a client that really went is still
noticed. All three fixes are in `orbit-mac-agent`. Image `sha256:d71f39b8…` includes them: on its guest, 50 of 50 runs with 4 MiB unread returned exit code 7 and the exit record, with
no lost calls (`bgj_bd98ff817101`).

The Windows sandbox had the same race in its supervisor and `ctl`, and the same late credit in `orbit-win-agent`, where it is worse: the supervisor ends the whole machine for it
(`AGENT_PROTOCOL`). The code is fixed there too, and needs a new supervisor image and a new Windows guest image.

### M9a results: every create is clean, through the whole stack (2026-12-25, one VM)

Phase M9 of the [plan](macos-sandbox-plan.md), on the same Mac, with the published image. A throwaway stack from the project branch: the apiserver, link gateway and
runner on the HPC host, and the channel on the Mac. Every command was a session's `bg_run {sandbox}`. No Kubernetes was behind the apiserver, and macOS sandboxes worked without it.

| Check | Result |
| --- | --- |
| The channel bakes the clean state from the image already in Tart's cache (`bgj_db83ad259950`) | 59 s |
| 4 creates in a row. Each left marker files in four directories, a background process and a launchd job, seen by a later command; the next create had none of them (`bgj_82dc66ecb040`) | Pass. 7.6–10.6 s from the request to `RUNNING` |
| `orbit sandbox reset` of the fourth, checked the same way (same job) | Pass, 8.1 s |
| SHA-256 of the clean VM's state, disk, configuration and NVRAM, before and after (same job) | Identical |
| `--seed checkout`, then `swift build` of `src/macos/OrbitKit` (`bgj_5f8868d80dcd`) | Pass, exit 0. Build 81.64 s; create and seed 23.2 s |

Two defects kept this from working before, each fixed with a test:

- **The channel could not bake from a registry with a port** (`bgj_16efad196d4a`). Tart names the cache directory `10.66.0.3%3A30500`, and the driver looked for the colon.
- **Every seeded create failed with "/Users/orbit/work is not empty"** (`bgj_357acee988e8`). The image puts `.metadata_never_index` there. The runner now removes that file before it clones.

### Screenshot-after-restore results and the new image (2026-12-26, one VM)

The `bgj_a1ce8fa6eb29` failure did not appear in this task's forty-three restored guests. **It is real and came back later the same day**, once, on the next image; the next section has the record. The original Mac's load average of about 100 was not recreated; these runs had one-minute load averages around 1.4–5.0.

| Restored guest and clock condition | Result |
| --- | --- |
| Previous image's clean state, no extra jump (`bgj_68d1540c827e`) | One valid 4,172,889-byte PNG immediately after create |
| The same, an explicit one-hour jump (`bgj_91de2270bb79`) | One valid 4,172,226-byte PNG; CoreGraphics: display 1 online, asleep 0 |
| The same, 20 restores with an explicit 36-hour jump (`bgj_ea82ad16941e`) | 200 of 200 screenshots passed. Two restores also entered create with the clock 7.2–7.3 hours behind |
| New image's clean state, an explicit 36-hour jump (`bgj_bd98ff817101`) | Ten of ten screenshots passed; display online, asleep 0 |
| New image's clean state at 24 hours old (`bgj_c427e98b3051`) | **20 consecutive creates, 20 valid PNGs immediately after create** |

In the final 20, the clean state's age was 24h3m16s–24h7m34s. Nine restores began about 24.1 hours behind and `set-time` corrected them; the other eleven had already synchronized to within 239 ms. After `set-time`, every offset was within 346 ms. PNGs were 519,226–4,173,874 bytes, every CoreGraphics check said online and awake, and the one-second disk guard never saw less than 36.69 GiB free. The source and backup state SHA-256 both stayed `7d10bad13efa9a3d4743328e68c946e09cf6ac783d5ab2b06215eb169c3fe68c`.

Six of the 20 valid acceptance PNGs—creates 1, 9, 10, 11, 14 and 20—were about 0.52 MB with a black wallpaper area; the other fourteen were about 4.17 MB with the full landscape. Representative small and large images were both 2048×1536 (`bgj_33d3faa2dbc0`). The small image has the menu bar, widgets, dialog and Dock, so it is a valid capture of an incompletely drawn desktop, not a smaller resolution.

The dialog in every inspected comparison and timeline frame is macOS's Local Network privacy prompt: **Allow “orbit-mac-agent” to find devices on local networks?**, with **Don't Allow** and **Allow**. `Host.Create` runs the agent's `check-network` TCP/UDP probes before the screenshot, which opens this prompt in the current image.

One same-VM timeline (`bgj_1535b10a6018`) measured black-wallpaper frames at 2.071, 2.445 and 2.931 seconds after create; at 4.203 seconds the wallpaper was still black and the Dock was no longer drawn; at 8.919 seconds the full wallpaper and Dock were present. Thus a screenshot in roughly the first nine seconds after create can be incomplete. This is one timeline, not an upper bound. It is separate from the original exit-1 failure; the next section has its cause and what was done about it.

Since no screenshot failed, there was no evidence for a display-sleep, agent or create-order change. No retry or wake workaround was added. The failure has been reproduced once since, in create 11 of `bgj_57b43118ada0`; the next section has that record, and the cause is still unknown. Commit `597f789296` does fix its missing diagnostic: the agent's error now contains `screencapture`'s own stderr, and the host preserves the guest's stderr tail. `TestScreenshotReportsCaptureError` and `TestTartExec` show that text reaching the client (`bgj_b2dae8e65509`).

**The new image is `10.66.0.3:30500/orbit/macos26-dev@sha256:d71f39b8538208d59ff215d7b2c4048df41daf86506f8899bbd81a98b5dc05fe`** (tag `58fae485b0`). Its agent reports version `58fae485b0`, which includes the screenshot diagnostic and the ctl stdin/exit-record fix. The image has 96 layers and 22.95 GiB of compressed content, of which 5.81 GiB was new relative to tag `0008e8436c`; all 95 VM parts match the published digest (`bgj_cb4a548a8ce5`). `guest-check.sh`, `TestLabCreates`, and all `TestLabExecEnds` cases passed, including 50 of 50 commands leaving 4 MiB unread and returning code 7 (`bgj_baea5669d22b`, `bgj_bd98ff817101`). One first clone check passed the guest assertions but `tart ip --resolver agent` returned `RPC timed out`; the second, standalone check passed in full.

Its clean state is `orbit-screenshot-58fa-clean` (instance `9afe7f4c4aa342e4`), saved at `2026-12-25T01:41:18Z`. The APFS-cloned backup outside every Tart home is `~/orbit-macvm/screenshot-35Jig/kept-clean/orbit-screenshot-58fa-clean`; both state hashes are the one above (`bgj_6a6c5621f46e`).

**Both saved states were deleted on 2026-12-26,** and so was the Mac's local VM of this image (`macos26-dev-58fae485b0`), with the coordinator's permission, to make room for the `swift test` runs below. The image is still in the registry.

**The first build attempt also exposed and fixed a destructive lab guard.** The base cache was absent, so Packer tried to materialize it and the 17 GiB disk guard fired. The old `bake.sh` guard ran `tart stop` on every bundle in its Tart home; Tart 2.43.0's `stopSuspended` deleted M9a's `orbit-macos26-dev-clean-a/state.vzvmsave`. No copy survived. Commits `58fae485b0` and `1118bacf1f` restrict cleanup to the main script's own stateless VM, and a stub test covers both a suspended neighbour and a stateful run-owned VM (`bgj_576e2457272f`). M4's verified seeder restored all 94 base chunks with 1.57 GiB written (`bgj_d01c6beb90ce`) before the successful build. The released, unrestorable M9a bundle was removed later with the coordinator's authorization.

### The desktop is redrawn after some restores, and the Local Network prompt (2026-12-26, one VM)

**What redraws it is macOS itself, on some restores.** Virtualization unplugs the guest's display when it restores a VM and plugs it in again some 6 ms later. What follows depends on whether the
guest's WindowServer runs in between:

| | A whole desktop | A black one |
| --- | --- | --- |
| WindowServer sees | only `Display 1 hot plug 1` | `hot plug 0` at 03:19:22.5636, then `hot plug 1` at 22.5698 |
| It then | enables display 1 again | disables display 1, enables a virtual display 2 of its own (1920×1080, not Retina) 0.55 s after the unplug, and has display 1 back 0.29 s later |
| The Dock | keeps its windows | drops the real display's wallpaper window, which leaves it black, and draws its icons again for display 2, one after another through `iconservices`. Only then does it answer for display 1 |
| The host's log for the VM | `PGDisplayNub[0]: Created` | the same, then `sleep (handled)` and `wake (handled)` within a second |

The Dock draws both the wallpaper and itself, so one busy process explains both missing parts. No process restarts: the Dock, WindowServer and the wallpaper's processes have the same ids before the save and after the restore. The host's marker matched the
picture in every restore where both were kept: 89 restores with 4 black ones at first, and all those below.

Ruled out: a clean state saved too early (its desktop was whole at the save, and one and the same state restores both ways), the clock correction, and the prompt below, which can be up over a whole desktop.

**How often, and how long.** It varies widely, and quiet runs are not safe:

| Restores of the image `27a4152c` | Desktop redrawn |
| --- | --- |
| No load of ours (`bgj_8a9251dff5f9`, `bgj_b607dcb24b4e`, `bgj_468a1b4997f5`, `bgj_99d5be90f9a3`) | 1 of 41 |
| 8 or 10 busy loops on the Mac (`bgj_4db0aa305062`, `bgj_1da7e47e6ea6`, `bgj_d701977297f4`, `bgj_b7937197dc37`) | 5 of 54 |
| No load of ours, a video player and a browser open on the Mac's desktop (`bgj_10720a2d703a`) | **10 of 20**, in runs of 6 and 4. That the player is the reason is a guess, not tested |

The desktop is whole again 7–12 s after the agent's first answer. The longest seen was 12.8 s after the create returned, with 8 busy loops on the Mac (`bgj_ed6fec4c2f01`).

**It is accepted as a limit of macOS, and the screenshot waits for it.** Nothing found in the guest or in Tart stops the unplug. Having the Dock draw its icons for such a display before the save shortened the redraw to 6–8 s and did not prevent it (8 of 30 restores under load,
`bgj_aefc2bfd0382`), so it was dropped. Instead:

- The host sets the clock right after a restore and at no other time. From then on `orbit-mac-agent` watches the Dock's windows. The Dock moves them to a display last of all, so once the one below the others (the wallpaper) and the one above (the Dock) have the display's
  size, the desktop is whole.
- `screenshot` waits for that, until 20 s after the restore at most. Then it takes the picture anyway, exits 0 and says on stderr that the desktop may be incomplete; `orbit sandbox screenshot` prints that. No later screenshot waits, whatever became of the Dock.
- **A create does not wait** (decided 2026-12-26). Most sandboxes run builds and tests and never look at the desktop, so they do not pay for it. Someone who drives the desktop by other means in its first 13 seconds or so still meets the redraw,
  in 1 of 41 to 10 of 20 restores, as the table says. So **before driving the desktop of a new sandbox, take a screenshot**: it returns when the desktop is whole. The sandbox guide and `sandbox_create`'s description say so too.
- **The limit is 20 s because 10 s is too short.** It is counted from the clock being set. Under load the desktop was whole 11.4, 12.3 and 11.5 s after that (`bgj_ed6fec4c2f01`), so 10 s would have given three incomplete pictures. Only a sandbox whose Dock does not run waits all of
  it, once.

On the Mac (`TestLabScreenshotDock`, `bgj_10720a2d703a`): with the Dock hidden the first screenshot took 0.5 s and a later one 0.8 s. With the Dock ended, the first took 20.1 s and had the note, and one 21 s after the restore took 0.6 s without it.

**The dialog was macOS's Local Network prompt**, and it was in every sandbox. Two of the network check's targets raised it: 192.168.64.1, the guest's own network, and 169.254.169.254, because macOS counts 169.254.0.0/16 as on the link. Allowing the first range alone left the
prompt (`bgj_ca4e84d75248`). The image now allows **192.168.64.0/24 and 169.254.0.0/16** with Apple's setting for managed Macs, `AllowedEthernetLocalNetworkAddresses` ([TN3179](https://developer.apple.com/documentation/technotes/tn3179-understanding-local-network-privacy)), and
`guest-check.sh` fails if the prompt appears; on `27a4152c` it does (`bgj_10720a2d703a`).

For a guest this means that macOS no longer asks about those two ranges, for any program. It opens nothing: `orbit-mac-netfilter` is what blocks them, before and after. In one create each, its log names the
same 17 refused targets with the prompt and without it (both logs are with the task's evidence). The eighteenth, 169.254.169.254, was never in that log: macOS had answered for the filter there. With the prompt gone the probe went out, nothing on the link had the address, and each create waited out the check's 3 s
timeout. The filter now answers ARP for that one address and refuses it like the others, so its log names all 18. That is a change to `orbit-mac-netfilter`, not to the image. **A Mac must take the new filter** (`47067819cc` or later): with the older one creates still work, but take about 10 s, and the filter's log does not show that it refuses 169.254.169.254.

**The isolation was proven again with the new filter and image**, because the filter is the sandbox's boundary. It was M9b's own matrix, through a throwaway apiserver, runner and channel built from `4b75dbaa9f`: `sandbox_create`, then `bg_run {sandbox}` (`bgj_8294cb50c3e3`).

| From inside the sandbox | Result |
| --- | --- |
| M9b's 31 private endpoints: the Mac's own addresses, the LAN, the mesh, 172.16.0.0/12, 100.64.0.0/10 and 169.254.169.254 | **0 connected.** The filter's log names all 31 with the range that refused them; in M9b's run it did not have 169.254.169.254 |
| UDP to 169.254.169.254, ports 53 and 123 | Refused, and both are in the filter's log |
| Another address of each local range, on TCP and UDP: 169.254.10.10 and 192.168.64.10 (`bgj_0265c0fc3eff`, below) | No connection: timeouts, `EHOSTUNREACH` and `EHOSTDOWN`. **The filter's log does not have them.** The filter answers ARP for 169.254.169.254 and the gateway alone, so nothing answers for any other, and the guest gives up by itself |
| Three public HTTPS sites | 200 from all three |
| The readiness canary, before it | Passed by itself: 18 endpoints blocked, public DNS and HTTPS work |
| The same matrix on the Mac itself (control) | 15 of the 31 connect |

192.168.64.10 was added in a second run of the whole matrix, with the filter built from `4b75dbaa9f` too, but through the driver (`Host.Create` and `Host.Exec`) and not through `bg_run`. It gave the same result: 0 of 31, all 31 in the filter's log, and 200 from the three sites.

No address or route of the guest changed. It has 192.168.64.2 and a default route to 192.168.64.1, and 169.254.0.0/16 was on its link in M9b's run too (`bgj_037bd70e3f8c`). The one difference is a neighbour entry: 169.254.169.254 now has the filter's hardware address, where it had none.

**The image is `10.66.0.3:30500/orbit/macos26-dev@sha256:186d4f63a1e5afaf5391b1326fc1ee83286c6859487b641f357a8e1fa5217c9d`** (tag `bcb98e5223`). It has the new agent and the two allowed ranges; nothing else in it was changed on purpose. It
built in 7 min 12 s (`bgj_7f42dfa7b23a`) and pushed in 4 min 26 s, 9.53 GiB of it new (`bgj_03a2f270f54b`). A fresh clone passes `guest-check.sh`, and all 95 parts match the digest (`bgj_7a4220a9e908`). A first build had stopped at `mdutil`, which could
not yet tell one volume's indexing state (`bgj_67bc5f324379`); `guest-setup.sh` now asks again when it says so.

**20 consecutive creates, each with a screenshot as it returned: 20 of 20 show the whole wallpaper, menu bar and Dock, and no dialog** (`bgj_dd937d76b6e2`). The test compares each picture with a reference (`desktop_test.go`). It fails on four of the incomplete
pictures from before (`bgj_4c58680919f2`) and on all 20 of the "before" run below (`bgj_c0dc53171077`).

| Least / median / most, in seconds | Before: `27a4152c` (`bgj_10720a2d703a`) | New image, older filter (`bgj_57b43118ada0`) | New image and filter (`bgj_dd937d76b6e2`) | The same, 8 busy loops (`bgj_ed6fec4c2f01`) |
| --- | --- | --- | --- | --- |
| Create | 6.0 / 6.6 / 7.4 | 8.9 / 10.1 / 12.3 | 6.4 / 7.5 / 11.4 | 9.0 / 9.6 / 10.5 |
| First screenshot | 1.2 / 1.9 / 3.0 | 1.5 / 2.4 / 6.4 | 1.3 / 2.4 / 4.9 | 2.0 / 3.2 / 12.8 |
| Restores with the unplug in the host's log | 10 of 20 | 6 of 20 | 4 of 20 | 3 of 17 |
| Whole desktop, no dialog | 0 of 20 | 19 of 20, and one failure (below) | 20 of 20 | 17 of 17 |

- **Under load, the three affected restores waited for the desktop and were complete:** 11.5, 12.8 and 11.7 s for the first screenshot, and 0.6–0.9 s for the next. The unaffected ones took 2.0–3.9 s.
- **A create is still about 0.9 s slower than before the prompt was removed.** That is no wait of ours. The filter's log often has 192.168.64.1 and 169.254.169.254 twice, about 1 s apart: the guest's macOS seems to try a refused address on its own link again.
- **`swift test` of OrbitKit on the new image:** 7,313 tests, 5 skipped, 0 failures, exit 0, as in the runs below; build 82 s, tests 58 s (`bgj_3a395a991e59`). It ran through the driver on the Mac, without an apiserver or a runner. A first run failed four tests (`bgj_076e8a7b8555`), because the files copied in left out
  `docs/evidence/antigravity-google-login`, which they read and every session checkout has. The other verbs and the two Dock cases pass on this image too (`bgj_076e8a7b8555`).

**Still open: `screencapture` failed once.** It is the failure of `bgj_a1ce8fa6eb29`, and not the redraw. Every screenshot taken right after a restore of the new image:

| Run | Restores | `screencapture` failed |
| --- | --- | --- |
| First 20 creates, older filter (`bgj_57b43118ada0`) | 20 | **1, create 11** |
| Looking for it, three screenshots a restore, `screencapture`'s own log on (`bgj_f993909d54fc`) | 40 | 0 of 120 screenshots |
| A second 20, not valid as a run: its first four creates were refused, because it was started while an earlier VM was still there (`bgj_1e2a1b5cde9d`) | 16 | 0 |
| The accepted 20, new filter (`bgj_dd937d76b6e2`) | 20 | 0 |
| Under 8 busy loops (`bgj_ed6fec4c2f01`) | 17 | 0 of 34 screenshots |

- **The text:** `the guest's screencapture exited 125: orbit-mac-agent: the screenshot failed: exit status 1: could not create image from display`. The 125 is the agent's, the 1 is `screencapture`'s.
- **When:** the VM had resumed at 12:48:43.1 and the create returned at 12:48:47.3. The screenshot was asked for then and had failed before the VM was deleted at 12:48:49.7, so 4.2 to 6.6 s after the restore.
- **Load:** the Mac's one-minute load average was 17.9 at the end of that run, 2.5 minutes later, from other sessions' Swift builds. It was not read at the failure itself. The 17 restores under our own load did not fail.
- **The host's log** has the same lines as for an ordinary create: `Begin resume`, `PGDisplayNub[0]: Created`, `Finished resume`, and no `sleep` or `wake`, so no unplug. The six restores in the same run that had one gave complete pictures.
- **The guest's log is lost:** the test deleted the VM as it ended. The one thing read from the guest after the failure is CoreGraphics' answer, display 1 online and not asleep.
- **Whether a second screenshot would have worked is not known.** None was tried.

The cause is not known, and no retry was added. Later the same day it was found that such a guest has no main display, and the channel [now takes the picture anyway](#a-screenshot-without-a-main-display-fixed-in-the-channel-2026-12-26).

**Disk.** Free space on the Mac fell to 14.4 GiB for about a minute, under the floor of 15, when another session's Xcode build ran beside the loop that looked for the `screencapture` failure (`bgj_c1c5dcbf63b3`). The lab's guard stopped the VM. Longer runs now wait for 18 GiB first.

To make room for the build, the Mac's copies of `27a4152c` were deleted with the coordinator's permission: the VM `macos26-dev-3808e2f8c0`, its saved state `orbit-st35-new`, and Tart's cached copy of the pull. The image comes back by a pull by digest (tag `3808e2f8c0`); the saved state is gone, and a new bake makes another.

### M1c results: two macOS VMs at once and a third refused (2026-12-25)

Phase M1 (b) of the [plan](macos-sandbox-plan.md), on the same 16 GiB Mac (macOS 27.3.1), in an isolated `~/orbit-macvm/m1c` Tart home, with each VM behind its own `orbit-mac-netfilter`.
Preflight (`bgj_d9c90ba47897`, `bgj_19c132dd93d3`): console unlocked (`IOConsoleLocked` false), 37.29 GiB free on `/`, no other VM or filter running.

**Two clones of one clean state cannot both restore at once** (`bgj_34af72e96dbc`, logs in `bgj_b4431baee9c7`, `bgj_b5f45f839374`):

- In **one `TART_HOME`** (`bgj_34af72e96dbc`), `clone-a` restored (`restoring VM state from a snapshot... resuming VM...`) and answered `exec` with the clean state's agent instance `9afe7f4c4aa342e4`. `clone-b` **did not restore**: Tart's own check detected the duplicate MAC address, logged:
  ```text
  There is already a running VM with the same MAC address!
  Resetting VM to assign a new MAC address...
  ```
  and cold-booted `clone-b` instead, answering `exec` ~37 s later with a new agent instance `9a38c0e69d9c199b`. Because `macvm.Host` proves a restore by matching the agent's `instance` ID, a second slot from the same clean state would fail with `RESTORE_FAILED`.
- In **two separate `TART_HOME` directories** (`bgj_b5f45f839374`, bypassing Tart's check), `vm-a` restored (`9afe7f4c4aa342e4`), and `Virtualization.framework` itself refused to restore `vm-b` with the same saved MAC and machine identifier:
  ```text
  Error Domain=VZErrorDomain Code=12 "The virtual machine failed to restore with error “invalid argument”." UserInfo={NSLocalizedFailure=An error occurred while restoring the virtual machine., NSLocalizedFailureReason=The virtual machine failed to restore with error “invalid argument”.}
  ```

**Arrangement the plan must use:** **one `clean` state per slot**, each baked with its own MAC address and machine identifier (`profiles.<name>.clean` in `orbit-mac-channel`, one per slot). A single clean state with a `TART_HOME` per slot is refused by `Virtualization.framework` itself (`VZErrorDomain Code=12`), so baking once per slot is required.

**Two separate clean states running at once, and a third refused** (`bgj_4bc6bfedd573`, `bgj_7b2fbe1e2582`). Each slot was baked with its own MAC address and machine identifier behind `orbit-mac-netfilter`, then restored at the same time:

| Check | Result |
| --- | --- |
| `slot-1` and `slot-2` restore to `exec` (`bgj_4bc6bfedd573`, `bgj_7b2fbe1e2582`) | Both answered `exec` with their own baked agent instances (`862471f4e75efbde` / `8947b74c37030d36` in `bgj_4bc6bfedd573`; `d31eb27c35fd54f3` / `cee356af447d8d89` in `bgj_7b2fbe1e2582`) |
| Distinct MACs, IPs, and public HTTPS 200 (`bgj_7b2fbe1e2582`) | Both passed on try 1: `slot-1` (`d6:1a:5b:93:04:43`, `192.168.64.2`, `HTTP/2 200` to `one.one.one.one`); `slot-2` (`82:cb:1a:9a:ec:81`, `192.168.64.2`, `HTTP/2 200` to `one.one.one.one`) |
| Isolation between `slot-1` and `slot-2` (`bgj_7b2fbe1e2582`) | Each guest has the same IP (`192.168.64.2`) because each is alone behind its own `orbit-mac-netfilter` point-to-point switch (gateway `192.168.64.1` only in `arp -an`, `192.168.64.1:22` `Connection refused`, no shared bridge or route between guests); `/tmp/m1c-slot-1` only in `slot-1`, `/tmp/m1c-slot-2` only in `slot-2` |
| Third VM in the same `TART_HOME` (`slot-3`, `bgj_4bc6bfedd573`) | Tart refused immediately: `The number of VMs exceeds the system limit (other running VMs: slot-2, slot-1)` |
| Third VM in an isolated `TART_HOME` (`slot-3b`, `bgj_4bc6bfedd573`) | Virtualization.framework refused: `Error Domain=VZErrorDomain Code=6 "The maximum supported number of active virtual machines has been reached." UserInfo={NSLocalizedFailure=The number of virtual machines exceeds the limit., NSLocalizedFailureReason=The maximum supported number of active virtual machines has been reached.}` |
| `slot-1` and `slot-2` after the third VM was refused (`bgj_4bc6bfedd573`) | Both still answered `exec` with their marker files and agent instances intact |

**Host memory and swap** (16 GiB Mac, 16 KiB pages, `bgj_4bc6bfedd573`):

| Stage | Disk free | Swap used / total | Pages free | Active / Inactive / Wired | Compressor (occupied) |
| --- | --- | --- | --- | --- | --- |
| Before | 32.18 GiB | 2949.00M / 4096.00M | 109,613 | 276,854 / 304,643 / 215,505 | 108,215 (1.65 GiB) |
| One VM (`slot-1`) | 32.17 GiB | 2933.00M / 4096.00M | 21,486 | 267,163 / 261,599 / 225,612 | 237,043 (3.62 GiB) |
| Two VMs (`slot-1` + `slot-2`) | 32.07 GiB | 2933.00M / 4096.00M | 1,292 | 197,870 / 196,452 / 223,775 | 394,310 (6.02 GiB) |
| After cleanup | 36.21 GiB | 2937.38M / 4096.00M | 429,221 | 121,204 / 125,564 / 194,091 | 143,424 (2.19 GiB) |

**End state** (`bgj_0d59f06c8012`): no VM or filter running, `~/orbit-macvm/m1c` removed, 36 GiB free on `/`, `System-wide memory free percentage: 64%`, and both protected `state.vzvmsave` files (`orbit-screenshot-58fa-clean` and `kept-clean`) verified unchanged at SHA-256 `7d10bad13efa9a3d4743328e68c946e09cf6ac783d5ab2b06215eb169c3fe68c`. Both were deleted on 2026-12-26; see the screenshot section above.

### `swift test` of OrbitKit in a macOS sandbox, and what a production Mac needs (2026-12-26, one VM)

The question before buying a Mac: can a macOS sandbox run a real Swift test suite? **Yes, with a new image that has Xcode.** Three fresh sandboxes in a row passed the whole
suite: 7,313 tests, 5 skipped, 0 failures, exit 0. Each was created with `--seed checkout` and ran `swift test` through `bg_run {sandbox}`, on a throwaway apiserver and runner
built from the project branch at `e08d4eb85d`, against this Mac's lab channel. Two parts were not the real ones: a scripted stand-in took the model engine's place, and there was no Kubernetes.

**The image is `10.66.0.3:30500/orbit/macos26-dev@sha256:27a4152c1850f9451400d399eeef84c2828189defb176806ab991e70c59afcc8`** (tag `3808e2f8c0`).

**The gap.** On the image before it (`d71f39b8`) the first attempt failed: `error: no such module 'XCTest'`, after 330 s that had built OrbitKit itself (`bgj_a10c57adf1d7`). The Command Line
Tools have no XCTest. The new image adds the lab Mac's own Xcode 27.3, pinned by its code signature, with no simulator runtime. `guest-check.sh` now builds and runs one XCTest and passes on
a fresh clone (`bgj_bb097f889bbc`).

**The five skipped tests** are all `PerfBaselineTests`, which run only with `ORBIT_PERF=1`. An ordinary Mac (M2, 8 GB, macOS 27.3) skips the same five and gives the same counts, so nothing is skipped because of the sandbox.

| Measured | Run 1 (`bgj_bc9a683389c6`) | Run 2 (`bgj_4e3bb81616bc`) | Run 3 (`bgj_d2b93b51d854`) | The ordinary Mac |
| --- | --- | --- | --- | --- |
| Create, with the checkout seeded | 22.8 s | 49.3 s, about 20 of them waiting for the slot | 33.3 s | – |
| of which the seed | about 14 s | about 18 s | about 19 s | – |
| Build | 281 s | 126 s | 140 s | 77 s |
| Tests | 91 s | 88 s | 95 s | 64 s |
| Guest memory used, peak, of 4,096 MiB | 3,459 MiB | 3,444 MiB | 3,463 MiB | – |
| Guest swap | 0 | 0 | 0 | – |
| Tart's VM process, resident, peak | 3,919 MiB | 1,882 MiB | 2,485 MiB | – |
| Tart's VM process, `phys_footprint`, peak | 8,031 MiB | 8,046 MiB | 8,051 MiB | – |
| Host swap in use, before and peak | 4,304 and 5,560 MiB | 4,407 and 4,407 MiB | 3,917 and 4,655 MiB | – |
| Host disk free, least | 19.9 GiB | 22.1 GiB | 19.7 GiB | – |

**These times are pessimistic.** Other sessions ran native Swift builds on this Mac during the runs, with up to 6.9 GiB in their compilers, and run 1 saw a load average of 584. The guest has 4 processors.

**The two host figures for one VM disagree.** The resident size is too low, because the Mac swaps the guest's pages out. `phys_footprint` is probably too high: the 4 GiB guest is one 4.0 GiB
region, and the sum over the process's regions is about 4.4 GiB, so the counter seems to count that region twice. Neither was settled; the sums below use both.

| Size | Measured |
| --- | --- |
| Image in the registry | 26.88 GiB compressed, 9.76 GiB of it new; the image before it is 22.95 GiB. All 95 parts match (`bgj_943a4816be7c`) |
| Image on the Mac's disk | 31.3 GiB |
| One clean state | about 1.9 GiB beyond the image; saved in 88 s (`bgj_d0e1fefdd3d6`) |
| One running clone, after a full build and test | about 2.5 GiB of its own |
| Building the image | 10 min 17 s; pushing it, 5 min 18 s |

**Recommendation: 32 GB of memory and 512 GB of disk are enough for two sandboxes at once.** *Extrapolated:* this Mac has 16 GB, so two loaded VMs were never run together.

| Two loaded VMs | Estimate | From |
| --- | --- | --- |
| Memory, two guests of 4 GiB | 13–22 GiB | 9 GiB by regions or 16 GiB by `phys_footprint`, and 4–6 GiB assumed for macOS |
| Memory, two guests of 6 GiB | 17–30 GiB | The same, scaled |
| Disk | about 90 GiB in ordinary use, 220 GiB at worst | macOS 40 (assumed), the image 31, two clean states 4, two clones 5, swap 10. At worst, a second image during a replacement (31), both 46.6 GiB guest disks rewritten in full, and swap 20 |

- **Give each guest 6 GiB, not 4.** 4 GiB is enough for this suite, with no guest swap, but the peak is 84% of it, about 1.5 GiB of that is the guest's compressor, and OrbitKit is still growing. Two guests of 8 GiB may not fit in 32 GB; they need 48 GB.
- **Keep the Mac dedicated**, as M2 below says. Most of the swap and the slow builds here came from the other work on it.
- **512 GB also leaves room for an iOS profile later**, whose simulator runtimes are estimated at 60–90 GB. 256 GB would not hold the worst case.
- **Two sandboxes need two clean states**, one for each slot (M1c above). The disk estimate counts both.
- **Still to prove on the production Mac:** two suites at once, and one `swift test` through production (M10).

### M10 results: production on the owner's Mac (2026-12-26, one VM)

The channel runs on 10.66.0.5 for production, with image `186d4f63`, one slot, 4 GiB. The limits that follow from this Mac are in [sandbox operations](sandbox-operations.md#productions-mac-and-its-limits).

**Some clean states wake without a network.** The first two creates that failed (`GUEST_CHECK_FAILED`, "network is unreachable") did so on a Mac with a load of 24 to 405, but load was not the cause. The same check, on a calm Mac (load 1.5 to 3.1):

| Clean state | Restores | Old check failed | Guest when its agent first answers | HTTPS works |
| --- | --- | --- | --- | --- |
| Production's first bake (`bgj_5852e513358a`, `bgj_a4bb6485d819`) | 7 | 7 | No address and no route on `en0` (sampled in 3) | 2.2–2.9 s after the agent |
| The lab's `orbit-35l8-clean` (`bgj_a4bb6485d819`) | 3 | 0 | Address and route there | At once |
| Production's first bake, new check (`bgj_2643dc8daa9b`) | 4 | 0 | As in the first row | The check waited 2.2–3.2 s |

- **The old check gave up after 0.2 to 0.4 s,** because both of its tries fail at once without a route. Its second try also left out the private targets, which had "passed" for lack of a network. The new one (`0f12531bd0`) tries the public targets for up to 20 s,
  and only one call with the private and the public targets together makes a guest ready.
- **The network filter is not the cause.** Both states ran under the same build of it.
- **The clock goes with it.** In the states without a network it is behind by the state's age; in the lab's it was within 14 ms. `set-time` corrected it to within 40 ms, and it was within 0.5 s about 9 s later.
- **Open question: why two bakes of one image wake differently.** A second bake, on a calm Mac, wakes without a network too. It was not looked into further.

**20 creates in a row through the production channel** (`bgj_783634490bb1`, load 1.4 at the start, 2.7 at the end): 20 of 20 succeeded, in 9.7 / 10.7 / 11.3 s (least, median, most). All 20 waited for the network, 1.6 to 3.6 s after the agent's answer, and passed with all 19 blocked endpoints in the deciding call.
In the last one, M9b's matrix reached 0 of 31 private targets, and all three public sites answered 200.

**`screencapture` failed in 5 of those 20**, the failure left open above, now with a state to it: `CGMainDisplayID()` is 0 while display 1 is online, active and awake. `screencapture` without `-D` takes the main display. It does not heal by itself, and one `reset` cleared it in the guest that was kept (`bgj_18cdd1d25d3a`).
Load is not needed. `screencapture -D 1` works when Tart's agent starts it, as it starts `ctl`; [the channel does that now](#a-screenshot-without-a-main-display-fixed-in-the-channel-2026-12-26). As a sandbox command `screencapture` never works, with or without `-D 1`, in good guests too.

**The first production sandbox** (`7gc5sGjCE3RUE67uqSr4N0`) was running 9.2 s after it was asked for. **Its checkout was not copied in:** the runner of the session (v0.2.4-beta.30) lacks `6a53f91a6d`, the fix for the Spotlight marker that M9a found. Seeding needs runner 0.2.4-beta.32 or later. The files of the
session's sparse checkout were then copied in by hand with `orbit sandbox cp`, and `swift test` of OrbitKit ran through `bg_run {sandbox}` (`bgj_00626fdc408e`): 7,313 tests, 5 skipped, 0 failures, exit 0; build 91 s, tests 62 s.
Meanwhile the Mac had a load of at most 4.1, at least 24.1 GiB free (25.6 at the start), an unchanged 2.6 GiB of swap and at least 58% of its memory free, with 6.5 GiB resident in the VM's processes. The guest used 7 MiB of swap at the end.

**A heavy build starves the heartbeat** (2026-12-26). A `swift test` on a seeded checkout lost its sandbox in the build: three heartbeats of 5 s each timed out (`AGENT_OFFLINE`), though nothing says that the guest had stopped. Each heartbeat starts processes through
Tart's guest agent, which run at priority 20. The build runs under `orbit-mac-agent`, whose `ProcessType` is `Interactive`, at priority 31. One `status`, asked every second in lab copies of production's clean state (4 vCPUs, 4 GiB, one VM at a time):

| In the guest | Runs | Median | Slowest |
| --- | --- | --- | --- |
| `swift build --build-tests` or `swift test`, load 25 to 32 | 11 | 0.4–0.6 s | 2.7–9.9 s |
| The same build under `taskpolicy -c utility`, which is priority 20 (`bgj_85b7cf55abfb`) | 2 | 0.33, 0.36 s | 0.67 s |
| 32 busy processes, at priority 31 and at 20 | 1 each | 1.3, 0.34 s | 2.1, 0.67 s |
| The build beside 64 busy processes, load 85 (`bgj_2ba27c2caabe`) | 2 | 1.4 s | 3.0, 3.7 s |

- **The guest did not freeze.** A 50 ms ticker in it was late by at most 1.05 s, and it always came back by itself. The loss itself was not reproduced: the nearest was 9.9 s and then 7.6 s in a row.
- **Not Spotlight, not the host.** Indexing is off on the guest's volume, and it made no difference whether the marker file was kept. The Mac's memory pressure stayed normal. The longest silences came with the guest's memory at its lowest, so a shortage may add to them.
- **`nice` changes nothing here.** The priority stays at 31.
- **What changed:** the channel now gives a guest up after 60 s without an answer (`a6f4a4e25e`; [what it means](sandbox-operations.md#productions-mac-and-its-limits)). `ProcessType` `Interactive` for Tart's agent too should remove the cause. `guest-setup.sh` sets it since `c5cf0478ec`, for the next image. It is not in the published one, and has not been tried.
- **Do not run a VM made from production's clean state in the lab while the canary restores it.** macOS refused the second restore (`VZErrorDomain Code=12`), and macOS creates were refused for a minute.

The new limit in production: four `swift test` runs, one of them beside 64 busy processes, passed with 7,314 tests, 5 skipped, 0 failures, and no guest was lost (`bgj_cbcd9bd4bb8c`, `bgj_c7bc19803d2f`; slowest `status` 2.9 s, longest silence 6.6 s, so the old rule would have kept them too).
With the guest agent suspended for 30 s the guest was silent for 32.9 s and was kept. With it suspended for good the guest was given up after 65 s, and the slot was free 2 s later (`bgj_7d85be3fa7c2`).
The files of these runs were copied in with `orbit sandbox cp`.

**`swift test` on a seeded checkout passed in production** with that limit (`bgj_c4aa2922b9de`, sandbox `1VofohAsmcoOdqn8ssc9M7`): 7,314 tests, 5 skipped, 0 failures, exit 0, in 2 min 38 s for the whole job. A session on a runner of 0.2.4-beta.32 seeded its checkout of main
`2e64909687`, 42 s after the sandbox was ready at the latest. The seeded tree was exactly main's without the paths that `.orbit/checkout-exclude` leaves out (`bgj_66a1a63b854a`). Two attempts before it failed because their sessions' checkouts came from an old commit, with old code and an old exclude list.

### A screenshot without a main display, fixed in the channel (2026-12-26)

**A guest that has no main display now gives a screenshot,** with the published image `186d4f63`. The driver asks the guest for its main display first. If there is none, it takes the picture itself, through `tart exec`, with `screencapture -D 1`
(`screenshotScript` in `src/vm-init/internal/macvm/tart.go`). In every other guest the image's agent takes it, as before.

- **`-D` takes a position, not a display's ID.** 1 is the first active display. With one display, `-D 2` answers `Only 1 display, the only valid value is 1` (tried in a guest without a main display). So `-D 1` is right whatever ID the display has.
- **The wait is the same:** until the Dock's windows have the active display's size, and until 20 s after the restore at most. Then the picture is taken anyway, with the note that it may be incomplete.
- **Other failures still reach the channel's client with their text.** `orbit sandbox screenshot` does not pass it on: it prints only `Android operation failed` (`src/runner-go/sandbox_device.go`). That was so before, and is not changed.

**100 creates in a row through production, each with a screenshot as it was running: 100 of 100 gave a whole desktop, none with the note** (`bgj_939a596e472e`, channel `c5cf0478ec`, load 2 to 7, at least 26 GiB free). The times include Orbit's CLI, apiserver and channel.

| | Guests | First screenshot, least / median / most |
| --- | --- | --- |
| Fixed channel, with a main display | 98 | 1.3 / 1.7 / 6.4 s, all good |
| Fixed channel, **without one** (creates 47 and 50) | 2 | 3.4 and 6.7 s, both good |
| Old channel, with a main display (`bgj_18f0c842beed`) | 13 | 1.1 / 1.6 / 4.2 s, all good |
| Old channel, without one (create 14) | 1 | **failed after 18.0 s** |

In that last guest the new script was run by hand before the channel was replaced: three pictures, all good, in 2.1, 0.9 and 0.4 s, where the agent's own way still failed.

- **The state was much rarer than in the morning:** 3 of 126 creates (the first 12 of them had only their display read, `bgj_9cf97dec83b2`), against 5 of 20. The clean state, the image and the Mac were the same. Why is not known, nor why the main display goes missing at all.
- **Not seen: the 20 s limit in such a guest.** Both times the desktop was whole well before it. The limit and its note are covered by unit tests only.
- **The Local Network prompt is back in some guests:** it is in 6 of the 100 pictures (creates 4, 22, 27, 34, 36, 45), and in pictures from the old channel too. The 20 creates that proved this image had none. It covers part of the desktop and is not looked into here.

**For the next image, unproven until a bake:** `orbit-mac-agent` itself passes `-D 1` and measures the first active display in its wait. Once an image with it is in production, the driver's script can go.

## 6. Decisions for the owner

| # | Question | Recommendation |
| --- | --- | --- |
| M1 | Host for the lab | 10.66.0.5, VMs on the internal SSD (one VM; 21 GiB left free). A USB4/Thunderbolt NVMe SSD for a second VM or an Xcode image. The spinning disk holds image archives only. |
| M2 | Host for production | A **dedicated** Mac (M4, ≥ 32 GB, ≥ 512 GB, FileVault off or `authrestart`, automatic login, **screen never locked** (save/restore needs it), no desktop apps, no personal files): the guest is untrusted code beside the host, and 16 GiB already swaps under the desktop load. 32 GB and 512 GB are enough for two sandboxes, by estimate (`swift test` results above). |
| M3 | VM manager | Decided 2026-12-12: wrap Tart (v1, owner-only) with Lume (MIT) as the driver before other accounts; see the [integration plan](macos-sandbox-plan.md). |
| M4 | Accounts | Owner-only, recorded as for Windows O1, until Apple's terms for serving others are settled. |
| M5 | Lifetime | Ephemeral with a `clean` checkpoint, as Windows D1. |
| M6 | First profile | macOS 26 + CLT + Xcode without simulators (`macos26-dev`; Xcode added 2026-12-26, since XCTest needs it); a Simulator profile after the first is proven (~60–90 GB each). |

## 7. Next steps once M1–M3 are decided

1. On 10.66.0.5's SSD, now that restoring one `clean` state into fresh clones is proven (6–10 s) and the 1 GiB copy is
   measured (§5, M1a): two VMs at once with their own MACs and the host's memory, and a third VM refused.
2. Network: settled (§5, M1b): Tart `--net-fd` with our filter on gvisor-tap-vsock. 0 private targets reached, no root.
3. The [integration plan](macos-sandbox-plan.md) carries these as phase M1.

Lab files on 10.66.0.5: `~/orbit-macvm` (Tart 2.43.0 and 2.42.0, Lume, VM `orbit-spike-1`, 30 GB, scripts) and `/Volumes/long/orbit-macvm`
(the 33 GB OCI image, the spinning-disk copy of the VM). Removable with `rm -rf` of both.
