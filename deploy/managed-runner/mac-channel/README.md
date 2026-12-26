# Mac host channel (macOS sandboxes)

`orbit-mac-channel` is the one process on a Mac that starts macOS VMs for Orbit's sandboxes. The apiserver reaches the
Mac only through it: JSON over HTTP, and a WebSocket for each exec, with a bearer token. The design is
[docs/macos-sandbox-plan.md](../../../docs/macos-sandbox-plan.md) §3. It follows the rules of
[docker-channel](../docker-channel/README.md).

The code is Go, beside the VM driver that it is a front for: the program is
[src/vm-init/cmd/orbit-mac-channel](../../../src/vm-init/cmd/orbit-mac-channel), its service
[internal/macchannel](../../../src/vm-init/internal/macchannel), and the driver
[internal/macvm](../../../src/vm-init/internal/macvm). This directory has what an operator puts on the Mac.

## What it offers

| Request | Answer |
| --- | --- |
| `GET /v1/info` | The instance; the Mac's model, macOS version, CPUs, memory and free disk; `maxMachines`; `consoleLocked` (null when it could not be checked, which refuses creates as true does); and each profile's image: its digest, whether every slot has its clean state, when each was baked, and the last bake. |
| `GET /v1/machines` | Every machine of this instance: `name`, `uid` (the sandbox row), `profile`, `image`, `startedAt`, `phase`, `ready`. |
| `PUT /v1/machines/ms-<row UUID>` | Create the row's machine from `{"uid", "profile"}`: clone the clean state, restore it, and prove the guest. It answers once the machine is ready (201). The same request again waits for that create, or returns the machine in whatever state it is (200). |
| `GET /v1/machines/<name>` | The machine, with the reason once it has ended by itself (`failure`). |
| `DELETE /v1/machines/<name>?uid=<row UUID>` | Stop it and delete its VM, also while it is being created. 204 once the VM is gone; 502 `VM_NOT_REMOVED` while it is not, also when its create failed, and then the same request tries again. |
| `GET /v1/machines/<name>/exec?command=…` | An exec, as a WebSocket (below). |
| `POST /v1/images/<digest>/bake` | The operator's token only. Fetch the image from its registry and save a clean state for each slot. It answers 202 at once, and `/v1/info` says how it goes. |

A phase is `starting`, `ready`, `resetting`, `stopping`, `stopped` or `failed`. A machine that has ended holds no slot,
and stays listed with its reason until it is deleted.

## Exec

`command`, once for each word, is a verb of the guest agent's `ctl` with its arguments, and **nothing else**:

`status` · `run --frames` · `attach --frames ID OFFSET` · `kill ID` · `tar-in PATH` · `tar-out PATH` · `screenshot` · `reset ID`

The channel runs `tart exec <vm> /usr/local/bin/orbit-mac-agent ctl <verb …>`, for a call with stdin with `-i` and under a fixed `/bin/sh`
script in the guest that keeps its exit code (`untilStdinEnds` in `internal/macvm/tart.go`). It does `screenshot` and `reset` itself:
`screenshot` with a fixed script in the guest too (`screenshotScript` there), which takes the picture itself when the guest has no main display.
Any other argv is refused before the WebSocket opens, so a request reaches no shell on the Mac. What a `run` runs in the
guest is in its first stdin record, as on Windows.

The WebSocket is framed as Kubernetes frames `pods/exec` (`v5.channel.k8s.io`), so the apiserver's exec client works on it:
a binary message is one channel byte and its data. 0 is stdin, 1 stdout, 2 stderr, 3 the final Status, 4 a resize, and
255 with a byte 0 ends stdin. `stdin=true`, `stdout=true` and `stderr=true` open those streams. The Status carries the exit code
as Kubernetes does. A call that a reset or a stop ended has the reason `SANDBOX_RESET` or `SANDBOX_STOPPED`.
For `run` and `attach`, a resize goes to the guest between two stdin records. The other verbs have no terminal, and ignore it.

A client that goes ends its call and not the command of a `run`, which waits for an `attach`.

## Refusals

`{"code", "message"}`, with one of these codes:

| Status | Codes |
| --- | --- |
| 400 | `PARAMETER_REFUSED` (anything a request may not name, by its name), `BODY_REFUSED`, `NAME_REFUSED`, `PROFILE_UNKNOWN`, `PROTOCOL_REFUSED` |
| 401 | `UNAUTHENTICATED`, before anything else of the request is looked at |
| 403 | `ARGV_REFUSED`, `OPERATOR_ONLY` |
| 404, 405 | `NOT_FOUND`, `IMAGE_UNKNOWN`, `METHOD_REFUSED` |
| 409 | `CONSOLE_LOCKED`, `MACHINE_CONFLICT`, `MACHINE_DELETED`, `MACHINE_NOT_READY`, `UID_MISMATCH`, `BAKE_IN_PROGRESS`, `MACHINES_RUNNING`, `NOT_MANAGED` |
| 412 | `IMAGE_NOT_BAKED` |
| 413, 426 | `BODY_REFUSED`, `UPGRADE_REQUIRED` |
| 429 | `MACHINE_LIMIT` |
| 502 | Why the VM or its guest failed (`BOOT_TIMEOUT`, `RESTORE_FAILED`, `GUEST_CHECK_FAILED`, `NETWORK_UNCONFINED`, `HELPER_EXIT`), and `VM_NOT_REMOVED` |
| 503 | `DISK_FULL`, `STOPPING`, `VMS_UNKNOWN` |

## The rules it keeps

- **Its own VMs only.** Tart keeps no labels, so a VM's name is its label: `ms-<row UUID>`. The channel stops and deletes VMs
  with such a name, its own `orbit-bake-…` images, and clean states it has a record of. It reads, changes and removes no
  other. It locks its Tart home, so a second channel cannot start on it.
- **Identities, never parameters.** A create names a row and a profile. The image, the size, the network and every path are this
  Mac's configuration, and a request that names one is refused.
- **At most `maxMachines`,** which is 1 or 2: Apple's licence and its framework both allow two. A VM that could not be removed
  still holds its slot.
- **A restart starts clean.** A channel that ends takes its machines with it. One that was killed leaves its VMs, and
  the next one stops and deletes them before it serves.
- **The operator bakes, not the apiserver.** Baking needs a second token. Without `operatorTokenFile`, nobody can bake.
  No machine runs during a bake, since the bake replaces what a reset restores.

## Configuration

[channel.example.json](channel.example.json) shows every field but `tls`.

- `listen`: `127.0.0.1`, or one private IPv4 address of the Mac. The second needs `allowPeers`: a connection from another
  address is closed before a byte of it is read. The traffic is plain HTTP inside WireGuard. On a network that does not
  encrypt, give `"tls": {"certFile", "keyFile"}`.
- `tokenFile`, `operatorTokenFile`: 32 to 512 characters, mode 0600.
- `tart`: two pinned releases and [the network filter](../../../src/mac-netfilter). `home` is this channel's alone.
- `network`: what every guest is checked against before it is called ready. List this Mac's own addresses, its router and
  its neighbours under `blocked` and `blockedUdp`.
- `profiles.<name>.clean`: one clean state for each slot, in order. Give each slot its own: clones of one state share a MAC
  address and a machine identifier, and two of those running at once are not proven (plan §8, M1c).

## Installing it on a Mac

The Mac needs what plan §2 says: a user of its own (`orbit-vm`) that logs in automatically, a screen that never locks,
and FileVault off. As that user:

```bash
# On any machine with Go, from src/vm-init and src/mac-netfilter:
GOOS=darwin GOARCH=arm64 go build -trimpath -o orbit-mac-channel ./cmd/orbit-mac-channel
GOOS=darwin GOARCH=arm64 go build -trimpath -o orbit-mac-netfilter .

# On the Mac, with both in ~/orbit-mac-channel/bin and the two Tart releases beside it:
mkdir -m 700 -p ~/orbit-mac-channel/state ~/orbit-mac-channel/tart-home
(umask 077; openssl rand -hex 32 > ~/orbit-mac-channel/token; openssl rand -hex 32 > ~/orbit-mac-channel/operator-token)
~/orbit-mac-channel/bin/orbit-mac-channel check-config --config ~/orbit-mac-channel/channel.json
cp org.orbit.mac-channel.plist ~/Library/LaunchAgents/
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/org.orbit.mac-channel.plist
```

Then bake each profile's image. It fetches about 30 GB, and stops if the disk reaches `minFreeBytes`. The request must come from
an address in `allowPeers`, so not from the Mac itself. From a machine that reaches both over SSH, this keeps the token out of
command lines and logs:

```bash
ssh orbit-vm@10.66.0.5 'printf "Authorization: Bearer "; cat orbit-mac-channel/operator-token' |
  ssh root@10.66.0.4 'curl -sS -H @- -X POST http://10.66.0.5:7400/v1/images/sha256:…/bake'
```

To take the channel off the Mac, first turn off `sandbox.macos` ([sandbox operations](../../../docs/sandbox-operations.md#turning-off-macos-sandboxes)).
Then stop it, which deletes its machines, and remove its LaunchAgent:

```bash
launchctl bootout gui/$(id -u)/org.orbit.mac-channel
rm ~/Library/LaunchAgents/org.orbit.mac-channel.plist
```

## Tests

`go test -race ./internal/macchannel ./internal/macvm` in `src/vm-init`, on Linux or a Mac: the real HTTP and WebSocket service
over fake guests, and the driver over a fake Tart. `TestLabChannel` is the client of a channel that runs on a real Mac:

```bash
ORBIT_MAC_CHANNEL_URL=http://10.66.0.5:7400 ORBIT_MAC_CHANNEL_TOKEN=<file> go test -count=1 -v -run TestLabChannel ./internal/macchannel
```
