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
| `orbit-provision.ps1` | Run through the agent: the O5 toolchain, online activation, System Restore and BitLocker off, the restore-time tasks off (below), `C:\orbit\toolchain.json`, then `C:` shrunk to about 12 GiB free and trimmed. |
| `bake.sh` | Drives one profile's bake on workstation (.3). |
| `node/` | The two security profiles every Windows Pod names, and `node-profiles.sh` to install or remove them. |

## Publishing

Publish from workstation (.3) itself, as root. The checkpoint only restores on the CPU model and machine type it was
captured with.

1. Install the node profiles once, and again after any passt, containerd or kernel upgrade (§9):
   `deploy/managed-runner/windows-sandbox-image/node/node-profiles.sh install`. Where the kernel's AppArmor
   mediates user namespaces (Debian 13's 6.12, not .3's 6.1) it adds the `userns,` rule passt then needs. It refuses on
   kernels that also restrict them for unconfined processes, which were not qualified.
2. Run the publisher off-hours, or while Android is idle:

   ```sh
   ORBIT_REGISTRY=10.66.0.3:30500 deploy/two-stage/publish-windows-sandbox-images.sh <commit> [win11-dev]
   ```

   It builds and pushes `orbit-windows-baker:<commit>`, bakes the profile unless the registry has its image, builds the
   device image over the bake, pushes `orbit-windows-<profile>:<commit>`, then deletes the local image and the build's
   cache. Before that last build it captures the 4-core
   machine in a Pod of the 2-core image, which it pushes as `orbit-windows-<profile>-2core:<commit>` (see
   [The 4-core size](#the-4-core-size)). Finally it reads the image back from the registry, checks its labels against the commit, and prints its
   `sandbox.windows.profiles` entry.
3. Pre-pull the digest on .3 before the profile names it (§9). Keep at most two revisions.
4. Delete `/var/lib/orbit-windows-bake/<commit>` (about 20 GiB) once no rewrap of that bake is planned.

Running it again is safe. An image already in the registry is kept, and a bake resumes where it stopped.

**Rewrapping a bake.** A change to `orbit-win-init` alone needs no new bake.
`ORBIT_WINDOWS_BAKE_REVISION=<earlier commit>` puts that commit's bake, still on the node, under this commit's PID 1.
The guest, its agent and the checkpoint stay as they were. The publisher refuses if `image.lock` changed in between.
Once the bake's directory is gone, `ORBIT_WINDOWS_REWRAP=<registry>/orbit-windows-<profile>@sha256:…` does the same from
that published image (the `rewrap` target): its layers are reused, so the node pulls only the new PID 1's layers, a few MB.

## The 4-core size

`bake.sh PROFILE IMAGE COMMIT 4` captures the 4-core machine over a published 2-core image, named by digest, in one Pod of
that image (16 GiB of memory, up to 8 CPU), and leaves it in `/var/lib/orbit-windows-bake/<commit>/<profile>-4/base`. The
publisher runs it and adds the result as `/opt/orbit/base/4`. It needs 30 GiB on `/` under 85 %, where the kubelet starts
to delete images. It does not install Windows: with `ORBIT_WINDOWS_REWRAP` set to the image in production, the publisher
adds 4 cores to that image, and the 2-core checkpoint stays byte for byte as it was. The evaluation must still have 60
days left at the capture, so an older image needs a new bake first.

A profile offers 4 cores only when its entry says `"cores": [2, 4]`, as the publisher prints it. **Order:** deploy the
apiserver first, then pre-pull the image, then change the image and `cores` in the profile together.

## Restore-time tasks

A restore's `set-time` moves the guest clock forward by the image's age: 1.5 h the day it is baked, about a month at
its end. The task scheduler answers the jump twice over: it stamps `LastRunTime` on every overdue task without
running it (the stamp is the set-time moment, so it looks as if ~40 tasks fired within seconds — that count is an
artifact and the earlier "about 40 fired within 12 s" figure is uncertain for it), and it actually starts the subset
that idle or maintenance conditions allow. The real firings are the ones with times clearly later than set-time.
On .3 (2026-12-13, an image 58 h old) the real ones cost about 10 s of CPU each from `taskhostw` and `TiWorker`,
and PID 1's checks took 20–24 s instead of W4's 11–17 s. A further jump of 30 days on the same guest fired only 9
more, all cheap: the cost comes once per restore and does not grow with the image's age.

`orbit-provision.ps1` therefore disables, by name, the tasks that fired for real and that nothing in the sandbox
needs, and it takes three more steps against the restore burst (2026-12-15, task 35EzXwQ2TVuuHXSORmZcE): a restored
guest left idle wrote about 15 GiB in its first ten minutes (the overlay reached ~12 GiB of the 14 GiB DISK_FULL
guard), an idle-gated burst from exactly this machinery. The burst is `Defrag\ScheduledDefrag` (measured
2026-12-16, run A: NGEN off, burst unchanged). Overdue after the clock jump, it starts with the maintenance batch
1.5 min after ready and defragments C: for about five minutes (Defrag event 258). Every cluster it moves is a new
allocation in the overlay, and the closing retrim that would return the old ones fails (event 264), so the overlay
grew 0.25 → 11.1 GiB while C:'s free space moved by under 1 GiB. NTFS moves the data for defragsvc, and no
process's write counter is charged, which is why the burst showed no writer.

| Group | Tasks |
| --- | --- |
| Updaters | Edge's `MicrosoftEdgeUpdateTaskMachine*`; OneDrive's per-user `OneDrive *` tasks; `InstallService\ScanForUpdates`, `InstallService\RestoreDevice` (Store apps), `InstallService\ScanForUpdatesAsUser`, `InstallService\SmartRetry` |
| Flighting and feedback | `Flighting\OneSettings\RefreshCache`, `Flighting\FeatureConfig\BootstrapUsageDataReporting`, `Flighting\FeatureConfig\ReconcileFeatures`, `Flighting\FeatureConfig\SafeguardsReconciliation`, `Flighting\FeatureConfig\UsageDataReceiver`, `Flighting\FeatureConfig\UsageDataReporting`, `Flighting\FeatureConfig\UsageDataFlushing`, `Feedback\Siuf\DmClientOnScenarioDownload`, `Feedback\Siuf\DmClient`, `Customer Experience Improvement Program\Consolidator`, `UsageAndQualityInsights\UsageAndQualityInsights-MaintenanceTask`, `Windows Error Reporting\QueueReporting`, `Application Experience\PcaPatchDbTask`, `Application Experience\StartupAppTask`, `Device Information\Device`, `Device Information\Device User` |
| Languages | `LanguageComponentsInstaller\Installation`, `LanguageComponentsInstaller\ReconcileLanguageResources`, `International\Synchronize Language Settings` |
| Accounts and content | `DeviceDirectoryClient\RegisterDeviceAccountChange`, `DeviceDirectoryClient\RegisterUserDevice`, `DeviceDirectoryClient\RegisterDeviceProtectionStateChanged`, `PushToInstall\LoginCheck`, `PushToInstall\Registration`, `Work Folders\Work Folders Logon Synchronization`, `Work Folders\Work Folders Maintenance Work`, `AppListBackup\BackupNonMaintenance`, `AppListBackup\Backup`, `ConsentUX\UnifiedConsent\UnifiedConsentSyncTask`, `WindowsAI\Settings\InitialConfiguration`, `WindowsAI\ClickToDo\ModelCachingIdle`, `WindowsAI\ClickToDo\ModelCachingUpdate`, `Sustainability\PowerGridForecastTask`, the per-user `\SoftLanding\*` folder |
| Disk churners | `Defrag\ScheduledDefrag` (the restore burst: its pass defragments C:, every moved cluster lands in new overlay space, and the retrim at its end fails), `Chkdsk\ProactiveScan`, `DiskCleanup\SilentCleanup`, `DiskFootprint\Diagnostics`, `DiskFootprint\StorageSense`, `Shell\IndexerAutomaticMaintenance`, `WOF\WIM-Hash-Validation` |
| Framework and apps | `.NET Framework\.NET Framework NGEN v4.0.30319` and `... 64` (they recompile native images on a clock-jumped restore; not the burst, but off, with the queue drained at bake), `AppxDeploymentClient\Pre-staged app cleanup`, `AppxDeploymentClient\UCPD velocity`, `AppListBackup\Backup`, `ApplicationData\appuriverifierdaily`, `ApplicationData\DsSvcCleanup`, `StateRepository\MaintenanceTasks`, `capabilityaccessmanager\maintenancetasks`, `Speech\SpeechModelDownloadTask`, `Shell\ThemesSyncedImageDownload`, `Sysmain\WsSwapAssessmentTask`, `Power Efficiency Diagnostics\AnalyzeSystem`, `MemoryDiagnostic\ProcessMemoryDiagnosticEvents`, `Hotpatch\Monitoring`, `License Manager\TempSignedLicenseExchange` |

Also: **services** `WSearch` (search indexing), `SysMain` (prefetch) and `DoSvc` (delivery optimization) are disabled
at provisioning (DoSvc only keeps it through its registry Start value — `Set-Service` does not stick; recheck on a
restored guest), and the **NGEN queue is drained** with `ngen.exe executeQueuedItems` (64- and 32-bit) so a restored
guest has no backlog even if an item survives.

Kept on purpose, although some fire at a restore too: licensing (`SoftwareProtectionPlatform`, which the evaluation
clock and `IMAGE_EXPIRED` read), `OrbitAgent`, Defender (real-time protection on; none of its tasks fired),
`PI\Secure-Boot-Update`, the certificate tasks (`CertificateServicesClient\*`, `AppID\VerifiedPublisherCertStoreCheck`)
and Windows Update's `UpdateOrchestrator\*`, which end at once because its service is off. A task missing from a new
Windows build is logged and skipped; one that stays enabled fails the bake. The provisioning lists the tasks it
disabled in `C:\orbit\tasks-off.txt`, and just before its snapshot the capture disables again any that Windows turned
back on, failing if one stays on: `PcaPatchDbTask` was back on at the 2026-12-25 bake's capture, and in the 2026-12-19 bake, `PcaPatchDbTask`, `RegisterDeviceAccountChange` and `RegisterUserDevice` passed the
provisioning's check and were enabled in a guest restored from the image. **At each monthly rebuild, recheck the
list**: list the tasks that ran for real in a fresh Pod — only times clearly later than `set-time` count, because
the scheduler stamps every overdue task at the jump — and add any new one that nothing needs.

## The bake

`bake.sh PROFILE BAKER COMMIT` runs `orbit-win-init bake` in Pods of the baker image. They run in the scratch namespace
`orbit-win-bake`, never in `orbit-cloud-sandboxes`, with the run Pod's security context (§4). They have two hostPath
mounts: the work directory `/var/lib/orbit-windows-bake/<commit>/<profile>` (on `/`, never the data pool) and the
verified ISOs, read-only. The namespace has a one-slot KVM quota and an unchanged copy of production's `sandbox-egress`,
so the guest's downloads reach the public internet and nothing private. Each Pod waits for W1's capacity rule:

- no other Pod holds a KVM slot;
- one Android sandbox (2 CPU, 8 GiB, 2 GiB) still fits beside it;
- every Cloud runner the account has (however many, on any node) is Ready, and none restarts during the two-minute hold;
- the node is healthy, and is the machine the bake runs on, with its name pinned.

| Step | What happens |
| --- | --- |
| `install` | Windows Setup from the evaluation ISO, unattended from the cfg ISO that bake.sh builds: the answer file, both scripts, this commit's agent and the toolchain with its SHA-256 sums. At the first logon `orbit-setup.ps1` starts the agent. The bake then runs `orbit-provision.ps1` through the agent, saves `toolchain.json` and powers the guest off. |
| `capture` | A timed cold boot to the agent's hello, three minutes to settle, then checks that `C:` is decrypted and the evaluation has at least 60 days left. Then the free space, the provisioning's scheduled tasks disabled again where Windows turned one back on, and checked, the `clean` checkpoint, and the disk converted to compressed qcow2 beside the firmware variables and TPM state. |

Each step's log is saved in the work directory as `install.log` or `capture.log`. QEMU's own logs are under `run/`, and
a screenshot every two minutes is under `shots/`. Delete the profile's work directory to start it over.

## Changing a pin

Any change to the machine type, the CPU model, QEMU, OVMF, swtpm or the guest means a new bake. Publish a new commit.

- **Packages:** change `fact packages` or `fact baker-packages`. A build then fails, listing the files apt fetched that the lock
  lacks. In the pinned Debian image with the snapshot's sources, `apt-get install --print-uris` lists their URLs. Pin
  each file with its SHA-256.
- **Evaluation ISO:** rebuild monthly, after Patch Tuesday, from Microsoft's refreshed evaluation media (§9). That also
  renews the evaluation window, which the canary checks.
