# macOS sandboxes: integration plan (draft, 2026-12-12)

How `sandbox_create {kind: "macos"}` reaches a macOS VM on a Mac, built on what the Windows sandbox already has.
The evidence is [macOS sandboxes: research and spike](macos-sandbox-research.md). The template is the Windows design,
`docs/windows-sandbox-design.md` on `project/orbit-cloud-windows-sandbox-v1-35ApCqwU`, cited below as **W§n**.
The owner's decisions in §9 come before any phase starts.

## 1. Shape

macOS is **Windows with a Mac in place of the KVM node and a host channel in place of Kubernetes.**

```text
runner: orbit sandbox exec / cp / screenshot / reset, bg_run {sandbox}
  → WSS /api/sandboxes/:id/exec?op=…                          unchanged (W§7), kind-aware
  → apiserver ExecRelay → MacChannelClient.exec(argv, stdio)   instead of kube.exec(pod, argv, stdio)
  → Mac host channel (HTTPS + WebSocket, bearer, WireGuard)    one per Mac, like docker-channel
  → orbit-mac-init ctl <verb>  → orbit-mac-init serve (one per VM)  = win-init with vz in place of QEMU
  → virtio-vsock → orbit-mac-agent in the guest                = win-init's agent package, vsock transport
```

What is reused, and from where:

| Piece | Windows (project branch) | macOS |
| --- | --- | --- |
| Agent wire and multiplexing (`stream:u32 \| kind:u8 \| len:u32`, credit flow control, W§7) | `src/win-init/internal/{wire,mux}` | Same code. |
| Guest agent: run/attach/kill/status/tar, command store, offsets | `src/win-init/internal/agent` (already `//go:build !windows` for Unix) | Same package, built for darwin/arm64; transport is a vsock listener instead of a serial port. |
| Supervisor: `serve`, `canary`, `ctl status/run/attach/kill/tar-in/tar-out/screenshot/reset`, watchdog reasons | `src/win-init/cmd/orbit-win-init` (`ctl.go`, `control.go`, `agentlink.go`, `supervisor.go`) | Same, with `vm.go` (QEMU, QMP, passt, swtpm) replaced by a `vm_darwin.go` on [Code-Hex/vz](https://github.com/Code-Hex/vz) v4 (MIT, Go 1.26): `MacPlatformConfiguration`, `SaveMachineStateToPath` / restore, `VirtioSocketDevice`, `FileHandleNetworkDeviceAttachment`, `NewMACAddress`, `NewMacMachineIdentifier`. |
| Exec relay, kind/op matrix, refusals, record format | `sandbox-exec.ts`, `sandbox-exec-protocol.ts` | Same, with `MACOS` added to the matrix and the transport switched by kind (§4). |
| Profile, admission, capacity, queue, readiness canary | `windows-sandbox-profile.ts`, `managed-sandbox-capacity.ts`, `sandbox-readiness.ts` | Mirrored for `sandbox.macos`; capacity comes from the channels' slots, not a quota (§5). |
| Runner CLI, `bg_run`, seed, copy | `sandbox_win.go`, `sandbox_cli.go`, `sandbox_seed.go`, `sandbox_copy.go` | Kind `macos`: POSIX paths as on Linux, `bash -lc` instead of `pwsh`, seed into `/Users/orbit/work`. |
| Clients | sandbox rows and Settings in web, macOS, iOS, Android | "macOS · macos26-dev"; a mock board first. |

**Dependency.** All of the above is on the Windows project branch, not on main. macOS starts after that branch lands, or
branches from it; it must not fork `win-init`. The shared Go code moves once to a neutral module (`src/vm-init`), with
`cmd/orbit-win-init` and `cmd/orbit-mac-init` beside each other. That move is the first macOS change (M2).

## 2. Lifetime (W§1 D1, proven in the research §5)

- **Bake, once per Mac:** boot the image's disk fresh, wait for the agent's hello, save the `clean` state. The state
  file is encrypted to a Secure Enclave key of the channel's user on that Mac, so it is made on the Mac that uses it
  and never shipped. A new image digest or a new channel user means a new bake.
- **Create:** APFS-clone the bundle (`clonefile`: disk, NVRAM, config, state; 0.02–0.03 s), give the clone its own
  MAC address and machine identifier, restore (6–10 s measured), `set-time`, post-restore hook, readiness checks.
- **Reset:** stop, discard the clone, clone and restore again; the Pod-UID rule of W§6 becomes "same row, same channel
  machine name".
- **Stop:** stop the VM and delete the clone. No wake, no kept storage (W§8: `SANDBOX_MACOS_ACTION_UNSUPPORTED`).

**Host rule from the spike:** restoring needs the channel user's console session **unlocked**. The host logs that user
in automatically and never locks the screen; FileVault is off, because FileVault disables automatic login. A host
that finds its console locked reports `CONSOLE_LOCKED` in `/v1/info`, and readiness refuses creates (§6).

## 3. The Mac host channel

`deploy/managed-runner/mac-channel/`: one process per Mac, run as a launchd agent of a dedicated host user
(`orbit-vm`) in its GUI session, following [docker-channel](../deploy/managed-runner/docker-channel/README.md)'s rules:
it acts only on machines it labelled, a request names identities and amounts only, a bearer token is required, and
it caps how many machines run at once.

| Request | Answer |
| --- | --- |
| `GET /v1/info` | Instance, host model, macOS version, CPU, memory, free disk, slots (`maxMachines` ≤ 2), console locked or not, the images it has baked (digest, bake time, `clean` present). |
| `GET /v1/machines` | Every machine of this instance: name, row id, state, image digest, started at. |
| `PUT /v1/machines/<name>` | Create from a profile name and a row id: clone, restore, start `orbit-mac-init serve`. `429 MACHINE_LIMIT` past `maxMachines`; `409 CONSOLE_LOCKED`; `412 IMAGE_NOT_BAKED`. |
| `GET /v1/machines/<name>` | State and the supervisor's termination reason (W§6 table, plus `CONSOLE_LOCKED`). |
| `DELETE /v1/machines/<name>?uid=` | Stop and delete the clone. |
| `GET /v1/machines/<name>/exec` (WebSocket) | Runs `orbit-mac-init ctl <argv…>` for that machine, nothing else: stdin, stdout, stderr, resize and exit status framed as Kubernetes' `pods/exec` v5 channels. `MacChannelClient.exec` then satisfies the existing `KubeExec` interface, so `ExecRelay` is unchanged. |
| `POST /v1/images/<digest>/bake` | Operator only: fetch the image bundle from the registry (OCI, as Tart's layout), boot, save `clean`. |

Its argv allowlist is the `ctl` verbs alone; a request cannot reach a shell on the host. The apiserver reaches it over
WireGuard (`10.66.0.x`); a deployment without a mesh gets an outbound-dialling variant later, not in v1.

## 4. apiserver

| Change | Where |
| --- | --- |
| `ManagedSandbox.kind` gains `MACOS`; `macosProfile` and `macHost` (the channel instance) columns | two migrations, numbered after the Windows ones; check for collisions on main, `project/*` and pushed `orbit/*` first |
| `sandbox.macos` in the managed-runner profile: `enabled`, `hosts` (`name`, `url`, `tokenSecret`), `profiles` (`macos26-dev`: image digest, `guestCpus: 4`, `guestMemoryMiB: 4096` or 6144), `canary` | `macos-sandbox-profile.ts`, parsed independently like `sandbox.windows` |
| `MacChannelClient`: info, machines, and `exec` implementing `KubeExec` | new `mac-channel-client.ts` |
| Lifecycle: create, stop, reset, sweep and reconcile through the channel instead of Pods | `sandbox-lifecycle.ts`, `sandbox-sweep.ts`: one branch on kind, beside Windows' |
| Exec: `ExecRelay` picks `MacChannelClient.exec` for `MACOS`; the kind/op matrix gains a `MACOS` column equal to `WINDOWS`'s | `sandbox-exec.ts` |
| Capacity: a macOS create needs a channel with a free slot and its console unlocked; S29 queues otherwise; no quota | `managed-sandbox-capacity.ts` |
| Readiness and canary: every 10 min per host, create, prove the agent, `set-time` skew < 2 s, egress (§6), stop | `sandbox-readiness.ts` |
| Eligibility: owner account only (M4) | `managed-runner-admission.ts` |
| Refusals: `MACOS_SANDBOX_DISABLED`, `MACOS_PROFILE_UNKNOWN`, `MACOS_PROFILE_FIXED`, `MACOS_HOST_UNAVAILABLE`, `MACOS_READINESS_UNPROVEN`, `SANDBOX_MACOS_ACTION_UNSUPPORTED`, `MACOS_RESET_IN_PROGRESS`, with English messages as in W§8 | same files |

## 5. Capacity

Two macOS VMs per Mac at most (licence and framework). On 10.66.0.5 (16 GiB, desktop in use): **one** at 4 GiB.
A dedicated 32 GiB Mac: two at 6 GiB with 16 GiB left for the host. The channel's `maxMachines` is the truth the
apiserver plans with; there is no per-account cap beyond the existing one.

## 6. Network

The default Virtualization NAT reached the host, the LAN router and the k3s node (research §5). That is never shipped.
The guest NIC is a `FileHandleNetworkDeviceAttachment` whose other end is a userspace stack in `orbit-mac-init`,
[gvisor-tap-vsock](https://github.com/containers/gvisor-tap-vsock) (Apache-2.0, v0.9.1), dialling out from the host
user's sockets. Every outbound dial passes one check: public addresses only. 10/8, 172.16/12, 192.168/16, 100.64/10,
169.254/16, 127/8, the host's own addresses, multicast and IPv6 ULA/link-local are refused. DNS goes to a fixed
public resolver, and nothing listens toward the guest. The canary proves the same matrix as W§5: public HTTPS works,
and 0 of the private targets connect.

## 7. Guest image

- Base: [cirruslabs/macos-image-templates](https://github.com/cirruslabs/macos-image-templates) (MIT Packer templates)
  for macOS 26 "Tahoe", rebuilt by us, not pulled from ghcr.io, so the inputs are pinned in `image.lock` like W§2.
- Added: `orbit-mac-agent` as a LaunchAgent of the autologin user `orbit`, so commands that open windows appear in screenshots
  (W§7 "Where the agent runs"); the Command Line Tools; Homebrew, Go, Node and Python as the profile's toolchain.
- Removed: the `admin`/`admin` account and its SSH (the image ships with Remote Login on), Spotlight indexing on `/Users/orbit/work`,
  software update.
- Published to the registry at `10.66.0.3:30500` by digest. Each channel bakes `clean` itself (§2).

## 8. Phases

| # | Phase | Depends on | Done when | Size |
| --- | --- | --- | --- | --- |
| M0 | Owner decisions (§9) | — | §9 answered | — |
| M1 | **Spikes on 10.66.0.5** with a Go program on vz: (a) boot, vsock echo and 1 GiB copy; (b) save, then restore into two clones **at once** with their own MAC and machine identifier, and a third refused; (c) gvisor-tap-vsock with the dial filter, proving §6's matrix; (d) screenshot: a guest-side `screencapture` from the LaunchAgent vs. the host framebuffer | M0 | Each with numbers in the research doc | M |
| M2 | Move win-init's shared code to `src/vm-init`; Windows unchanged and green | Windows branch landed | Windows tests pass on the new layout | M |
| M3 | `orbit-mac-init`: vz backend, vsock transport, reset, watchdog, `CONSOLE_LOCKED`; fake-VM tests on Linux, real tests on 10.66.0.5 | M1, M2 | serve/canary/ctl pass on a real VM | L |
| M4 | Guest image pipeline and `image.lock`; publish `macos26-dev` | M1 | Image boots, agent says hello, no admin SSH | L |
| M5 | Mac host channel and its tests | M3 | Rules of §3 under test; runs as a launchd agent | M |
| M6 | apiserver `MACOS` (§4), migrations, pg specs | M5 | Create → exec → reset → stop on the lab host from a pg spec stack | L |
| M7 | Runner CLI, `bg_run`, seed, copy, MCP schema and guide | M6 | `bg_run {sandbox}` runs `swift build` on a seeded checkout | M |
| M8 | Clients: mock board, then web, macOS, iOS, Android rows | M6 (board can start at M0) | Owner's OK on the board; shots against web | M |
| M9 | Lab acceptance on 10.66.0.5: the W§9 list for macOS, plus console-lock refusal and recovery | M7, M8 | Every check with evidence | M |
| M10 | Production host: a dedicated Mac on the mesh, channel enabled in the profile, canary green | M9, hardware | One real `swift test` of `src/macos/OrbitKit` through `bg_run {sandbox}` in production | M |

## 9. Decisions for the owner

| # | Question | Recommendation |
| --- | --- | --- |
| M1 | Lab host | 10.66.0.5, VMs on its internal SSD, one at a time (research §6 M1). |
| M2 | Production host | A dedicated Mac: M4, ≥ 32 GB, ≥ 512 GB, automatic login, screen never locks, FileVault off, no personal files. |
| M3 | VM layer | **Go on Code-Hex/vz inside a shared `vm-init`** (this plan), replacing the research's "own Swift helper": it reuses the Windows supervisor, agent and wire whole. Tart stays a lab tool. |
| M4 | Accounts | Owner-only, as Windows O1. |
| M5 | Lifetime | Ephemeral, restored from a per-Mac `clean` state (§2). |
| M6 | First profile | `macos26-dev`: macOS 26, Command Line Tools, Go, Node, Python. Xcode and Simulator later, as a second profile. |
| M7 | Order against Windows | Start after the Windows branch lands (M2 of §8 moves its code); M1's spikes and the mock board can start now. |
