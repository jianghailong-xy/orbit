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
so the helper must give concurrent clones their own MAC (and machine identifier) before restoring.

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

## 6. Decisions for the owner

| # | Question | Recommendation |
| --- | --- | --- |
| M1 | Host for the lab | 10.66.0.5, VMs on the internal SSD (one VM; 21 GiB left free). A USB4/Thunderbolt NVMe SSD for a second VM or an Xcode image. The spinning disk holds image archives only. |
| M2 | Host for production | A **dedicated** Mac (M4, ≥ 32 GB, ≥ 512 GB, FileVault off or `authrestart`, automatic login, **screen never locked** (save/restore needs it), no desktop apps, no personal files): the guest is untrusted code beside the host, and 16 GiB already swaps under the desktop load. |
| M3 | VM manager | Superseded by the [integration plan](macos-sandbox-plan.md): Go on Code-Hex/vz inside a `vm-init` shared with Windows, not a separate Swift helper. Tart for the lab now. |
| M4 | Accounts | Owner-only, recorded as for Windows O1, until Apple's terms for serving others are settled. |
| M5 | Lifetime | Ephemeral with a `clean` checkpoint, as Windows D1. |
| M6 | First profile | macOS 26 + CLT (`macos26-dev`); an Xcode + Simulator profile after the first is proven (~60–90 GB each). |

## 7. Next steps once M1–M3 are decided

1. On 10.66.0.5's SSD, now that restoring one `clean` state into fresh clones is proven (6–10 s): a 1 GiB copy over
   vsock, two VMs at once with their own MACs and the host's memory, and a third VM refused.
2. Network: Tart `--net-fd` with a userspace stack, proving the §4 readiness matrix with 0 private targets reached.
3. The [integration plan](macos-sandbox-plan.md) carries these as phase M1.

Lab files on 10.66.0.5: `~/orbit-macvm` (Tart, VM `orbit-spike-1`, 28 GB, scripts) and `/Volumes/long/orbit-macvm`
(the 33 GB OCI image, the spinning-disk copy of the VM). Removable with `rm -rf` of both.
