# Windows sandbox images

The image behind Windows sandboxes ([design](../../../docs/windows-sandbox-design.md) §2): `orbit-windows-win11-dev`,
the one profile. It holds:

- Debian trixie with QEMU, OVMF, passt and swtpm at the versions `image.lock` pins.
- `orbit-win-init` as PID 1 (`serve`).
- Under `/opt/orbit/base`, the profile's baked guest: the compressed qcow2 disk, the RAM checkpoint `clean.state`,
  `vars.fd`, the TPM state, `vm.json` and `toolchain.json`.
- `/opt/orbit/image.lock`, `/opt/orbit/build.sha256` (the binaries, firmware and base files) and `/opt/orbit/packages.tsv`.

Labels on each image record its revision, the bake's revision, its profile, `image.lock`'s SHA-256, the QEMU, OVMF, swtpm
and passt packages, the firmware, the virtio-win and installation ISOs, the bake's `vm.json` and the installed toolchain.

| File | What it is |
| --- | --- |
| `image.lock` | Every input, pinned by URL and SHA-256: the machine type and CPU model, the build images, the ISOs, the toolchain's installers, each Debian package and the OVMF files. |
| `Dockerfile` | `build` (orbit-win-init and orbit-win-agent.exe), `runtime` (the pinned packages), `baker` (runtime, xorriso and both binaries), `device` (runtime, the bake and PID 1), `rewrap` (a published device image with a new PID 1). |
| `install-debs.sh` | Installs the pinned packages from the dated snapshot, failing unless apt fetches exactly the pinned files. |
| `autounattend-<profile>.xml` | Windows Setup's answers. Each bake replaces `__PASSWORD__` with a new random password, which nothing keeps. |
| `orbit-setup.ps1` | The first logon: virtio guest tools, the agent as a logon task, permanent autologon, a quiet desktop, Windows Update off, Defender exclusions. |
| `orbit-provision.ps1` | Run through the agent: the O5 toolchain, online activation, System Restore and BitLocker off, `C:\orbit\toolchain.json`, then `C:` shrunk to about 12 GiB free and trimmed. |
| `bake.sh` | Drives one profile's bake on workstation (.3). |
| `node/` | The two security profiles every Windows Pod names, and `node-profiles.sh` to install or remove them. |

## Publishing

Publish from workstation (.3) itself, as root. The checkpoint only restores on the CPU model and machine type it was
captured with.

1. Install the node profiles once, and again after any passt, containerd or kernel upgrade (§9):
   `deploy/managed-runner/windows-sandbox-image/node/node-profiles.sh install`. It refuses on kernels that restrict
   unprivileged user namespaces, because the profile has no qualified `userns` rule for them.
2. Run the publisher off-hours, or while Android is idle:

   ```sh
   ORBIT_REGISTRY=10.66.0.3:30500 deploy/two-stage/publish-windows-sandbox-images.sh <commit> [win11-dev]
   ```

   It builds and pushes `orbit-windows-baker:<commit>`, bakes the profile unless the registry has its image, builds the
   device image over the bake, pushes `orbit-windows-<profile>:<commit>`, then deletes the local image and the build's
   cache. Finally it reads the image back from the registry, checks its labels against the commit, and prints its
   `sandbox.windows.profiles` entry.
3. Pre-pull the digest on .3 before the profile names it (§9). Keep at most two revisions.
4. Delete `/var/lib/orbit-windows-bake/<commit>` (about 20 GiB) once no rewrap of that bake is planned.

Running it again is safe. An image already in the registry is kept, and a bake resumes where it stopped.

**Rewrapping a bake.** A change to `orbit-win-init` alone needs no new bake.
`ORBIT_WINDOWS_BAKE_REVISION=<earlier commit>` puts that commit's bake, still on the node, under this commit's PID 1.
The guest, its agent and the checkpoint stay as they were. The publisher refuses if `image.lock` changed in between.
Once the bake's directory is gone, `ORBIT_WINDOWS_REWRAP=<registry>/orbit-windows-<profile>@sha256:…` does the same from
that published image (the `rewrap` target): its layers are reused, so the node pulls only the new PID 1's layers, a few MB.

## The bake

`bake.sh PROFILE BAKER COMMIT` runs `orbit-win-init bake` in Pods of the baker image. They run in the scratch namespace
`orbit-win-bake`, never in `orbit-cloud-sandboxes`, with the run Pod's security context (§4). They have two hostPath
mounts: the work directory `/var/lib/orbit-windows-bake/<commit>/<profile>` (on `/`, never the data pool) and the
verified ISOs, read-only. The namespace has a one-slot KVM quota and an unchanged copy of production's `sandbox-egress`,
so the guest's downloads reach the public internet and nothing private. Each Pod waits for W1's capacity rule:

- no other Pod holds a KVM slot;
- one Android sandbox (2 CPU, 8 GiB, 2 GiB) still fits beside it;
- all four Cloud runners are Ready;
- the node is healthy, and is the only node, with its name pinned.

| Step | What happens |
| --- | --- |
| `install` | Windows Setup from the evaluation ISO, unattended from the cfg ISO that bake.sh builds: the answer file, both scripts, this commit's agent and the toolchain with its SHA-256 sums. At the first logon `orbit-setup.ps1` starts the agent. The bake then runs `orbit-provision.ps1` through the agent, saves `toolchain.json` and powers the guest off. |
| `capture` | A timed cold boot to the agent's hello, three minutes to settle, then checks that `C:` is decrypted and the evaluation has at least 60 days left. Then the free space, the `clean` checkpoint, and the disk converted to compressed qcow2 beside the firmware variables and TPM state. |

Each step's log is saved in the work directory as `install.log` or `capture.log`. QEMU's own logs are under `run/`, and
a screenshot every two minutes is under `shots/`. Delete the profile's work directory to start it over.

## Changing a pin

Any change to the machine type, the CPU model, QEMU, OVMF, swtpm or the guest means a new bake. Publish a new commit.

- **Packages:** change `fact packages` or `fact baker-packages`. A build then fails, listing the files apt fetched that the lock
  lacks. In the pinned Debian image with the snapshot's sources, `apt-get install --print-uris` lists their URLs. Pin
  each file with its SHA-256.
- **Evaluation ISO:** rebuild monthly, after Patch Tuesday, from Microsoft's refreshed evaluation media (§9). That also
  renews the evaluation window, which the canary checks.
