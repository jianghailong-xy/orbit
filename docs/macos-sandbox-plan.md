# macOS sandboxes: integration plan (draft, 2026-12-12)

How `sandbox_create {kind: "macos"}` reaches a macOS VM on a Mac, built on what the Windows sandbox already has.
The evidence is [macOS sandboxes: research and spike](macos-sandbox-research.md). The template is the Windows design,
`docs/windows-sandbox-design.md` on `project/orbit-cloud-windows-sandbox-v1-35ApCqwU`, cited below as **W§n**.
The owner's decisions in §9 come before any phase starts.

## 1. Shape

macOS is **Windows with a Mac in place of the KVM node, a host channel in place of Kubernetes, and Tart in place
of QEMU** (owner, 2026-12-12: wrap Tart/Lume rather than write a VM layer).

```text
runner: orbit sandbox exec / cp / screenshot / reset, bg_run {sandbox}
  → WSS /api/sandboxes/:id/exec?op=…                          unchanged (W§7), kind-aware
  → apiserver ExecRelay → MacChannelClient.exec(argv, stdio)   instead of kube.exec(pod, argv, stdio)
  → Mac host channel (HTTPS + WebSocket, bearer, WireGuard)    one per Mac, like docker-channel
  → VmDriver: tart exec -i <vm> /usr/local/bin/orbit-mac-agent ctl <verb>      Tart's guest agent is the transport
  → orbit-mac-agent ctl  ⇄ unix socket ⇄  orbit-mac-agent serve (LaunchAgent in the guest)
                                           = win-init's agent package and its ctl/agentlink client half
```

**The driver.** The channel drives VMs through one small interface, `VmDriver`: `clone`, `run`, `suspend`, `exec`,
`stop`, `delete`, `screenshot`, `ip`. v1's driver shells out to Tart 2.43+, which the spike proved for clone, headless
boot, `exec -i` (stdin, stdout, exit code), suspend and repeated restore. A Lume driver (MIT, `lume serve` HTTP API)
is evaluated in M1 against the same interface.

**Licence.** Tart is FSL-1.1-ALv2: internal use is allowed, "making the Software available to others in a commercial
product or service" that substitutes for it is not. The owner-only posture (M4) is internal use. **Before any other
account gets macOS sandboxes, the channel moves to the Lume driver** (or to a Tart release old enough to be Apache-2.0:
each turns Apache-2.0 two years after it ships). That switch is a driver change, not a design change.

What is reused, and from where:

| Piece | Windows (project branch) | macOS |
| --- | --- | --- |
| Agent wire and multiplexing (`stream:u32 \| kind:u8 \| len:u32`, credit flow control, W§7) | `src/vm-init/internal/{wire,mux}` | Same code. |
| Guest agent: run/attach/kill/status/tar, command store, offsets | `src/vm-init/internal/agent` (already `//go:build !windows` for Unix) | Same package, built for darwin/arm64; transport is a vsock listener instead of a serial port. |
| `ctl` verbs and their framing: `status/run/attach/kill/tar-in/tar-out` | `src/vm-init/internal/{ctl,agentlink}` | The client half runs **inside the guest** as `orbit-mac-agent ctl`, talking to the guest's `serve` over a unix socket. QEMU, QMP, passt, swtpm and PID 1's watchdog are not needed: the channel and Tart take those roles. |
| VM lifecycle, watchdog reasons, screenshot, reset | `orbit-win-init` `supervisor.go`, `vm.go` | The channel, through `VmDriver` (Tart). Reasons as W§6 where they apply (`BOOT_TIMEOUT`, `RESTORE_FAILED`, `AGENT_OFFLINE`, `DISK_FULL`, `NETWORK_UNCONFINED`), plus `CONSOLE_LOCKED`, `VM_EXIT`, `HELPER_EXIT` (the network filter), `GUEST_CHECK_FAILED` and `RESET_FAILED`. |
| Exec relay, kind/op matrix, refusals, record format | `sandbox-exec.ts`, `sandbox-exec-protocol.ts` | Same, with `MACOS` added to the matrix and the transport switched by kind (§4). |
| Profile, admission, capacity, queue, readiness canary | `windows-sandbox-profile.ts`, `managed-sandbox-capacity.ts`, `sandbox-readiness.ts` | Mirrored for `sandbox.macos`; capacity comes from the channels' slots, not a quota (§5). |
| Runner CLI, `bg_run`, seed, copy | `sandbox_win.go`, `sandbox_cli.go`, `sandbox_seed.go`, `sandbox_copy.go` | Kind `macos`: POSIX paths as on Linux, `bash -lc` instead of `pwsh`, seed into `/Users/orbit/work`. |
| Clients | sandbox rows and Settings in web, macOS, iOS, Android | "macOS · macos26-dev"; a mock board first. |

**Dependency.** All of the above is on the Windows project branch, not on main. macOS code starts after that branch
lands; it must not fork `win-init`. The agent, wire, mux and `ctl` client code move once to a neutral module
(`src/vm-init`), with `cmd/orbit-win-agent`, `cmd/orbit-win-init` and `cmd/orbit-mac-agent` beside each other. That
move is the first macOS code change (M2).

## 2. Lifetime (W§1 D1, proven in the research §5)

- **Bake, once per Mac:** boot the image's disk fresh, wait for the agent's hello, save the `clean` state. The state
  file is encrypted to a Secure Enclave key of the channel's user on that Mac, so it is made on the Mac that uses it
  and never shipped. A new image digest or a new channel user means a new bake.
- **Create:** APFS-clone the bundle (disk, NVRAM, config, state; 0.02–0.03 s), `tart run --suspendable` restores it (6–7 s to a
  proven guest), then `set-time`, the post-restore hook and the readiness checks. The clone keeps the MAC address and machine identifier
  of `clean`: with either changed, the state does not restore (research §5, M3). A bake gives `clean` its own.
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
| `PUT /v1/machines/<name>` | Create from a profile name and a row id (`{"uid", "profile"}`): clone, restore, wait for the agent's hello. The name is `ms-<row UUID>`: Tart keeps no labels, so the name is one, and a VM name has at most 40 characters. `429 MACHINE_LIMIT` past `maxMachines`; `409 CONSOLE_LOCKED`; `412 IMAGE_NOT_BAKED`. |
| `GET /v1/machines/<name>` | State and the supervisor's termination reason (W§6 table, plus `CONSOLE_LOCKED`). |
| `DELETE /v1/machines/<name>?uid=` | Stop and delete the clone. |
| `GET /v1/machines/<name>/exec` (WebSocket) | Runs `tart exec -i <vm> /usr/local/bin/orbit-mac-agent ctl <argv…>` for that machine, nothing else: stdin, stdout, stderr, resize and exit status framed as Kubernetes' `pods/exec` v5 channels. `command=` is the verb and its arguments, without the program. `MacChannelClient.exec` then satisfies the existing `KubeExec` interface, so `ExecRelay` is unchanged. `screenshot` and `reset ID` are verbs here too, which the channel does itself. |
| `POST /v1/images/<digest>/bake` | Operator only: fetch the image bundle from the registry (OCI, as Tart's layout), boot, save `clean` for each slot. It has a token of its own, and answers 202 while `/v1/info` says how it goes. |

The channel is a front for `src/vm-init/internal/macvm`: `Host.Bake`, `Host.Create`, and a `Machine`'s `Ctl`, `Screenshot`, `Reset`, `Stop` and `State`.
A restarted channel has lost its machines, so it stops and deletes the clones it finds before it creates any.
Its refusals, configuration and installation are in [its README](../deploy/managed-runner/mac-channel/README.md).
Its argv allowlist is the `ctl` verbs alone; a request cannot reach a shell on the host. The apiserver reaches it over
WireGuard (`10.66.0.x`); a deployment without a mesh gets an outbound-dialling variant later, not in v1.

## 4. apiserver

| Change | Where |
| --- | --- |
| `ManagedSandbox.kind` gains `MACOS`; `macosProfile` and `macHost` (the channel instance) columns | two migrations, numbered after the Windows ones; check for collisions on main, `project/*` and pushed `orbit/*` first |
| `sandbox.macos` in the managed-runner profile: `enabled`, `ownerAccountId`, `hosts` (`name`: the channel's `instanceId`; `url`; `tokenSecret`: the token's file), `profiles` (`macos26-dev`: image digest, `guestCpus: 4`, `guestMemoryMiB: 4096` or 6144), `canary` | `macos-sandbox-profile.ts`, parsed independently like `sandbox.windows` |
| `MacChannelClient`: info, machines, and `exec` implementing `KubeExec` | new `mac-channel-client.ts` |
| Lifecycle: create, stop, reset, sweep and reconcile through the channel instead of Pods | `sandbox-lifecycle.ts`, `sandbox-sweep.ts`: one branch on kind, beside Windows' |
| Exec: `ExecRelay` picks `MacChannelClient.exec` for `MACOS`; the kind/op matrix gains a `MACOS` column equal to `WINDOWS`'s | `sandbox-exec.ts` |
| Capacity: a macOS create needs a channel with a free slot and its console unlocked; S29 queues otherwise; no quota | `managed-sandbox-capacity.ts` |
| Readiness and canary: every 10 min per host, create, prove the agent, `set-time` skew < 2 s, egress (§6), stop | `sandbox-readiness.ts` |
| Eligibility: owner account only (M4). The profile names the account (`ownerAccountId`), as a deployment may have several administrators; any other is refused `MACOS_OWNER_ONLY` | `sandbox-lifecycle.ts` |
| Refusals: `MACOS_SANDBOX_DISABLED`, `MACOS_PROFILE_UNKNOWN`, `MACOS_PROFILE_FIXED`, `MACOS_HOST_UNAVAILABLE`, `MACOS_READINESS_UNPROVEN`, `SANDBOX_MACOS_ACTION_UNSUPPORTED`, `MACOS_RESET_IN_PROGRESS`, with English messages as in W§8 | same files |

## 5. Capacity

Two macOS VMs per Mac at most (licence and framework). On 10.66.0.5 (16 GiB, desktop in use): **one** at 4 GiB.
A dedicated 32 GiB Mac: two at 6 GiB with 16 GiB left for the host. The channel's `maxMachines` is the truth the
apiserver plans with; there is no per-account cap beyond the existing one.

## 6. Network

The default Virtualization NAT reached the host, the LAN router and the k3s node (research §5). That is never shipped.
**Settled in M1 ([research](macos-sandbox-research.md) §5, M1b): Tart `--net-fd`.** The guest NIC's frames go to a socket the
channel owns, served by a filter on [gvisor-tap-vsock](https://github.com/containers/gvisor-tap-vsock) (Apache-2.0, v0.9.1) that dials
out from the host user's sockets, no root. Softnet (`--net-softnet`) was the other candidate and does not start without root.
One filter process runs per VM, and `clean` is baked under it, because a state saved on the default NAT does not restore onto a socket.
Every outbound dial passes one check: public addresses only. 10/8, 172.16/12, 192.168/16, 100.64/10,
169.254/16, 127/8, the host's own addresses, multicast and IPv6 ULA/link-local are refused. DNS goes to a fixed
public resolver, and nothing listens toward the guest. The canary proves the same matrix as W§5: public HTTPS works,
and 0 of the private targets connect.

## 7. Guest image

- The recipe is [`deploy/managed-runner/macos-sandbox-image`](../deploy/managed-runner/macos-sandbox-image/README.md): `image.lock`, a Packer template and `bake.sh`.
- Base: `macos-tahoe-base` of [cirruslabs/macos-image-templates](https://github.com/cirruslabs/macos-image-templates) (MIT Packer templates),
  macOS 26 "Tahoe", pinned by digest in `image.lock`. It is pulled from ghcr.io; rebuilding it from Apple's restore image waits for a Mac with the disk for it.
- Added: `orbit-mac-agent` as a LaunchAgent of the autologin user `orbit`, so commands that open windows appear in screenshots
  (W§7 "Where the agent runs"); the Command Line Tools and Xcode without simulator runtimes, for XCTest; Homebrew, Go, Node and Python as the profile's toolchain.
- Removed: the `admin`/`admin` account and its SSH (the image ships with Remote Login on), Spotlight indexing on `/Users/orbit/work`,
  software update.
- What the agent needs from the image: the binary at `/usr/local/bin/orbit-mac-agent`, its
  [plist](../src/vm-init/cmd/orbit-mac-agent/org.orbit.mac-agent.plist) in `/Library/LaunchAgents`, and passwordless `sudo` for
  `orbit-mac-agent __set-clock`, which `set-time` uses.
- Published to the registry at `10.66.0.3:30500` by digest. Each channel bakes `clean` itself (§2).

## 8. Phases

| # | Phase | Depends on | Done when | Size |
| --- | --- | --- | --- | --- |
| M0 | Owner decisions (§9) | — | §9 answered | — |
| M1 | **Spikes on 10.66.0.5** with Tart: (a) 1 GiB copy in and out through `tart exec -i` (tar on stdin/stdout); (b) one `clean` state restored into two clones **at once**, and a third refused; the clones share one MAC and machine identifier (research §5, M3), so if macOS refuses that, one `clean` per slot; (c) the network filter, Softnet vs. `--net-fd` + gvisor-tap-vsock, proving §6's matrix; (d) screenshot: guest-side `screencapture` from the LaunchAgent vs. a frame from `--vnc-experimental`; (e) the Lume driver: does `lume serve` cover `VmDriver` (exec, suspend, restore into clones)? | M0 | Each with numbers in the research doc | M |
| M2 | Move win-init's shared code to `src/vm-init`; Windows unchanged and green | Windows branch landed | Windows tests pass on the new layout | M |
| M3 | `orbit-mac-agent` (serve + ctl over a unix socket, darwin/arm64) and the channel's Tart `VmDriver` (clone, restore, reset, watchdog, `CONSOLE_LOCKED`); fake-driver tests on Linux, real tests on 10.66.0.5 | M1, M2 | Every `ctl` verb passes through `tart exec -i` on a real VM | L |
| M4 | Guest image pipeline and `image.lock`; publish `macos26-dev` | M1 | Image boots, agent says hello, no admin SSH | L |
| M5 | Mac host channel and its tests | M3 | Rules of §3 under test; runs as a launchd agent | M |
| M6 | apiserver `MACOS` (§4), migrations, pg specs | M5 | Create → exec → reset → stop on the lab host from a pg spec stack | L |
| M7 | Runner CLI, `bg_run`, seed, copy, MCP schema and guide | M6 | `bg_run {sandbox}` runs `swift build` on a seeded checkout | M |
| M8 | Clients: mock board, then web, macOS, iOS, Android rows | M6 (board can start at M0) | Owner's OK on the board; shots against web | M |
| M9 | Lab acceptance on 10.66.0.5: the W§9 list for macOS, plus console-lock refusal and recovery | M7, M8 | Every check with evidence | M |
| M10 | Production host: the owner's current Mac for now (§9 M2), channel enabled in the profile, canary green | M9 | One real `swift test` of `src/macos/OrbitKit` through `bg_run {sandbox}` in production | M |

## 9. Decisions for the owner

| # | Question | Recommendation |
| --- | --- | --- |
| M1 | Lab host | 10.66.0.5, VMs on its internal SSD, one at a time (research §6 M1). |
| M2 | Production host | **Decided 2026-12-26: go live on the owner's current Mac first** (10.66.0.5, M4, 16 GiB, their desktop). It runs one sandbox at a time with 4 GiB, and none while it is locked, off, or below 15 GiB free ([limits](sandbox-operations.md#productions-mac-and-its-limits)). The recommendation stands for later: a dedicated Mac, M4, ≥ 32 GB, ≥ 512 GB, automatic login, screen never locks, FileVault off, no personal files; [how to move](sandbox-operations.md#productions-mac-and-its-limits). |
| M3 | VM layer | **Decided 2026-12-12: wrap Tart/Lume.** Tart driver for v1 (proven); Lume evaluated in M1 and required before any other account gets macOS (licence, §1). Code-Hex/vz (MIT Go binding) stays the fallback if neither covers `VmDriver`. |
| M4 | Accounts | Owner-only, as Windows O1. |
| M5 | Lifetime | Ephemeral, restored from a per-Mac `clean` state (§2). |
| M6 | First profile | `macos26-dev`: macOS 26, Command Line Tools, Xcode (added 2026-12-26: XCTest needs it), Go, Node, Python. Simulator runtimes later, as a second profile. |
| M7 | Order against Windows | **Decided 2026-12-12:** M1's spikes and the client mock board start now; code waits for the Windows branch to land. |
