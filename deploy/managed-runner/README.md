# Optional managed runner image and restore contract

This directory is an independent test delivery, except for the two parts a new deployment's Docker
backend uses: the image below, which `scripts/install-server.sh --managed-runners` builds on the host and `/upgrade`
rebuilds there (docs/self-hosting.md, "What an upgrade does"), and the
[restricted Docker channel](docker-channel/README.md), which root Compose runs under the
`managed-runners-docker` profile a fresh install with `--managed-runners` switches on (docs/self-hosting.md, "Managed
runners"). Root Compose, installation, release and upgrade entry points reference nothing else here
and nothing of Kubernetes, Rook, Ceph or CSI (`scripts/managed-runner/deployment_boundary_test.py`
checks that). The server's switch is off unless a deployment's `.env` turns it on, which an upgrade
never does. The image starts the foreground `orbit run` protocol in
one of two ways: from the runner credential the manager issued for its Pod's generation (the managed
path), or by one owner enrollment (standalone image smoke). The single-writer protection — the
admission guard, generation-bound runner authentication and the manager's stop/fencing gate — is
described under [Single-writer protection](#single-writer-protection). Fencing a node or Ceph
clients is an infrastructure operator's action; nothing here performs it.

The deployment owner confirmed on 2026-10-04 that no non-production Kubernetes/Ceph test cluster is
available. Do not create a cluster, use the current kubeconfig context, borrow production resources,
or infer permission from available credentials. Local fixtures are preparation evidence only.

## Image and build

[Dockerfile](image/Dockerfile) pins the base images by digest, Go 1.27.1, Node 26.10.0, a dated Debian
package snapshot and every engine Orbit runs: Codex 0.180.0, Claude Code 2.1.358 (which also runs
Anthropic-dialect API keys, DeepSeek's included), OpenCode 2.7.0, Kimi Code 2.12.0, Antigravity CLI 1.6.7,
Cursor CLI 2026.10.14-941492e and DeepSeek Harness 0.2.0-rc.2. [pins.json](image/pins.json) records each
pin and where its digest comes from. Kimi Code and Antigravity CLI are fetched by URL and checked against
the SHA-256/SHA-512 their publishers' manifests give; Codex, Claude Code and OpenCode are their npm
packages' native binaries, avoiding a Node wrapper between Orbit and the engine. Cursor CLI and DeepSeek
Harness are installed the way the runner installs them (the build and SHA-256 `cursor_install.go` pins,
`npm ci` from the runner's own Harness lock) into the read-only `/opt/orbit-engines`, which
`ORBIT_ENGINE_STORE` points the runner at; a Go spec keeps those pins in step with the runner's. Both are
measured on Linux x64 only, so an arm64 image ships the other five. Nothing is installed or updated at
run time (`autoInstallEngines: false`, `ORBIT_NO_ENGINE_UPDATE=1`), and Claude Code's own updater is off
(`DISABLE_AUTOUPDATER=1`). A neutral git identity, `Orbit Runner <runner@orbit.invalid>`,
is set at system level (`/etc/gitconfig`), so the runner's own commits (the `autoInitGit` baseline,
finalize, checkpoints) work on a fresh volume; an identity in the repository, the user's
`~/.gitconfig` or the environment takes precedence over it. The build checks both, and the image
smoke repeats the check. The generated `/usr/local/share/orbit/tool-versions.json`
records the source SHA, actual tool versions and installed package versions. That build artifact,
the final image digest and actual test environment must accompany later acceptance evidence.

Build only on an explicitly authorized isolated builder, with a reviewed clean source commit:

```bash
docker --host "$AUTHORIZED_TEST_DOCKER_HOST" build \
  --file deploy/managed-runner/image/Dockerfile \
  --build-arg ORBIT_SOURCE_SHA="$(git rev-parse HEAD)" \
  --tag orbit-cloud-runner:test .
```

Use a final image digest in Kubernetes. Do not point this command at the production daemon or mount
its socket in a runner. The file-specific Docker ignore file allowlists only runner/image inputs;
credentials, runtime homes and repository environment files are excluded. Updating the runner or
engine requires draining and replacing the pinned image. Both automatic update loops and automatic
engine installation are disabled; root-owned tools and a read-only root filesystem prevent explicit
update operations from replacing the image tools.

## Persistent paths and identity

Mount one user's entire original ext4 PVC at `/home/orbit`. Paths and UID/GID **10001:10001** must
stay constant across rebuilds and nodes:

| Fixed location | Retained data |
| --- | --- |
| `/home/orbit` | Entire user home, runtime histories and configuration. |
| `/home/orbit/.orbit/config.json` | Original runner ID, server URL and runner credential. |
| `/home/orbit/.orbit/runs` | Session metadata, recovery/lease markers, legacy and isolated engine homes. |
| `/home/orbit/.orbit/worktrees` | Linked Git checkouts, alongside the original repository's `.git`. |
| `/home/orbit/.orbit/uploads` | Attachment scratch retained until ordinary session-aware GC. |
| `/home/orbit/.orbit/codex-state` | Codex SQLite partitions, including database, WAL and SHM. |
| `/home/orbit/.codex` | Default Codex auth/configuration, transcripts and sessions. |
| `/home/orbit/.claude` | Claude Code configuration and session transcripts (`projects/<cwd>/<session>.jsonl`). |
| `/home/orbit/orbit-repos` | Where the runner clones repositories, made by the runner on its first clone; the image does not make it. The runner's work directory is home itself. An image before 2026-11-23 made `orbit-repos` and named it the work directory, and one before 2026-11-17 also made an empty `orbit-repos/default`; the entrypoint moves the config and identity marker to home, removes `orbit-repos/default` while it is still empty, and leaves `orbit-repos` as it is. |

A volume an image before 2026-11-17 (a944a7f362) ran on was mounted at `/var/lib/orbit`, with home in
its `home` folder. The entrypoint's start moves that folder's contents to the volume root, under the
volume lock (the earlier home's own `container.lock`, which moves with it) and one durable rename at a
time, so a start stopped at any step finishes on the next (`move_earlier_home`). If an image of today's
layout without that move already started beside it, it left a home at the root, and what happens to
that home depends on whether it was used:

- **Unused** (owner, 2026-11-22): it holds no engine sign-in and no workspace file. A sign-in is
  anything at Claude Code's `.claude/.credentials.json`, Codex's `.codex/auth.json`, Kimi Code's
  `.kimi-code/credentials/*`, Antigravity's `.orbit/antigravity/google/antigravity-cli/antigravity-oauth-token`
  (or `.gemini/antigravity-cli/...`) or Cursor's `.orbit/cursor/*/xdg-config/cursor/auth.json` (or
  `.config/cursor/auth.json`, `.cursor/auth.json`), or the same file of any account added on the runner
  (`.orbit/<engine>-accounts/<id>/...`). A workspace file is anything other than a folder under a
  root folder whose name does not start with `.`, which covers `orbit-repos` and every workspace's stored
  path under home, or under `.orbit/worktrees`. Empty folders are what a start makes before any work.
  Conversations, logs, the runner's state and the engines' settings do not count. An unused root home is
  set aside, not deleted: its entries move into `.orbit-setting-aside-home`, which is then renamed
  `.orbit-empty-home-<UTC time>` and stays on the volume. Then the earlier home moves to the root.
- **Used**: anything else. The root home is kept and `home` is left in place. The start logs a warning
  that names the sign-in or file it found.

A workspace stored under a hidden folder of home is not checked. If an unused home set aside held one,
its files are in the `.orbit-empty-home-*` folder.

The entrypoint fixes `HOME`, `ORBIT_HOME`, `CODEX_HOME` and `CLAUDE_CONFIG_DIR` to these paths. Codex
partitions hash the absolute engine home; Git worktree metadata also embeds absolute paths. Moving
paths or copying only a SQLite database is not a valid restore. Preserve the entire PVC, including
account slots, complete run metadata and original `.git`. `/tmp` is ephemeral.

Initialize with the same image's `init-volume` command. It uses root only for these known directory
ownership/mode changes, has no enrollment or model credentials, and does not recurse through user
files or launch user code. The runtime process then runs as UID 10001 with `umask 077`; the machine
directory is `0700`, and config/identity files are regular non-symlink files at `0600`, satisfying
`configStoragePrivate`. Unexpected owners, retained symlinks and an unmounted state path are refused.
No `fsGroup` is used because its recursive permission changes can widen private credential storage.

### Managed start (the manager's Pod)

The manager creates the runner row before the Pod and issues that row's credential for one
generation into Secret `mr-boot-<runner-uuid>` (keys `token` and `generation`), mounted at
`/run/orbit-bootstrap`. [runner-pod.yaml.example](runner-pod.yaml.example) is exactly the Pod it
creates. With `ORBIT_RUNNER_CREDENTIAL_FILE` set the entrypoint never enrolls; it requires:

- `ORBIT_RUNNER_SERVER_URL`, `ORBIT_RUNNER_NAME`, `ORBIT_RUNNER_MAX_CONCURRENT` as below;
- `ORBIT_RUNNER_EXPECTED_ID`: the runner UUID of the mapping;
- `ORBIT_MANAGED_RUNNER_GENERATION` and `ORBIT_MANAGED_RUNNER_POD_UID`, from the Downward API: the
  Pod's `orbit.dev/generation` annotation and `metadata.uid`;
- a non-empty credential whose Secret `generation` equals the Pod's generation.

It writes the expected runner ID and this generation's credential into `config.json`, refuses a
config or volume of another runner, a volume a later generation (or another Pod of this
generation) has already run on (`managed-instance.json`), and a volume with an uncertain
enrollment. It passes the generation and Pod UID to `orbit run`, which sends both with every
request (`src/runner-go/managed_instance.go`). The next generation's Pod brings its own credential;
only `runnerToken` changes in the retained config.

### Standalone enrollment (image smoke)

Without `ORBIT_RUNNER_CREDENTIAL_FILE`, first start requires all of:

- `ORBIT_RUNNER_SERVER_URL`: the explicitly authorized test Orbit HTTPS server, with no built-in
  hosted-server fallback. HTTP is accepted only for a loopback fake server.
- `ORBIT_RUNNER_NAME`: the user's stable runner name.
- `ORBIT_RUNNER_MAX_CONCURRENT`: the approved positive session concurrency; this is not capacity
  admission or a CPU/memory resource profile.
- `ORBIT_RUNNER_ENROLLMENT_TOKEN_FILE`: a Secret file containing that target user's one-time test
  enrollment token. Tokens are never baked into the image or documentation.

The entrypoint durably records `registration-pending.json`, calls `orbit register --no-service
--no-auto-install-engines` once, validates the saved config and records `container-identity.json`.
It then removes inherited session/bootstrap environment and execs `orbit run`. This preserves the
existing registration ownership checks and recovery protocol, rather than creating new identities.
The enrollment token passes through the existing CLI argument during registration; bootstrap logs
and process inspection belong to the same isolated user's trust boundary.

On rebuild, reuse the original PVC and supply `ORBIT_RUNNER_EXPECTED_ID` from the recorded mapping:
the runner UUID that `orbit register` printed and `orbit-container check` reports, not the public id
the owner API shows for the same runner (that spelling is refused as a mismatch).
Remove the enrollment Secret mount/reference and environment variable. The saved ID, token and config
bytes are reused without calling register, forcing a registration or unregistering. Malformed or
mismatched config fails closed. A populated repository/runtime home without config also fails; put
file-based engine credentials in place only after first enrollment, or provide an authorized key
through the test environment. Never erase state to make bootstrap pass.

If registration was interrupted before a usable config reached disk, the pending marker prevents
another registration attempt. An operator must inspect the **test** server's registration result and
restore that original credential/config, or establish that the attempt created no runner before
removing the marker. An existing valid config survives loss between registration and marker creation.
The local `flock` prevents duplicate processes on the mounted local filesystem; it is not evidence
of Kubernetes single-writer admission, node cessation or Ceph fencing.

## Optional Kubernetes test template

[runner-pod.yaml.example](runner-pod.yaml.example) is the bare Pod the manager creates for one
generation: `restartPolicy: Never`, an existing per-user PVC, immutable tools, no host
namespaces/sockets, no service-account token and no Kubernetes/Ceph credentials in user processes.
Its init container has only the filesystem capabilities needed for scoped ownership initialization.
It installs no storage backend, PVC, manager or server. All placeholders must be replaced from the
authorized environment record; resource amounts are not deployment defaults. The admission guard
refuses it unless the manager reserved its generation, so it is not applied by hand. A container
`Running` state or a local filesystem lock is not readiness evidence.

Before applying, the coordinator needs the exact context/API identity, namespace/node allowlists,
original PVC/PV/RBD identity, Ceph/CSI/kernel versions, supported access mode, resource profile,
test Orbit server/database, target owner, approved model/credential references, tenant isolation
and verified admission/cessation gates described in [the design](../../docs/managed-runner-design.md).
For this contract, RWO alone does not prevent a second Pod on the same node. This template must wait
for the storage task and manager/admission implementation before being used as a managed deployment.

The test operator explicitly sets `ORBIT_MANAGED_RUNNERS_ENABLED=true` **only on the authorized
isolated test apiserver** when testing managed flows. This runner template does not enable a product
flag, change defaults or install infrastructure. Independently registered image smoke can run with
the server flag absent; that does not validate managed provisioning.

Every Kubernetes command must include both the approved context and namespace:

```bash
kubectl --context "$AUTHORIZED_TEST_CONTEXT" --namespace "$AUTHORIZED_TEST_NAMESPACE" \
  apply --filename "$REVIEWED_RENDERED_TEST_POD"
```

Do not run this until those resources and actions are explicitly authorized. Do not enable rolling
replacement or force-delete a predecessor. Stop claims through SIGTERM/SIGINT, await the original
drain, prove process cessation/unmount, then recreate the fixed Pod against the same PVC. The template
gives **240 seconds** termination grace for the existing 100-second turn drain and 170-second
supervisor/lease/event envelope, which also bounds the work the heartbeat started: a landing still
checking after 100 seconds is stopped and handed back for immediate re-dispatch, and the heartbeat
keeps beating until then. It has no preStop sleep. Tini forwards the signal to the foreground
runner, which owns signaling/draining its engine children; do not broadcast a signal to the whole
process group and prematurely kill active turns. Budget expiry or uncertain old-node status requires
operator reconciliation/fencing, not a second writer. Keep the original PVC on sleep or failure.

### Isolation model

The Pod is the sandbox for everything a session runs. The runner container is non-root (uid 10001),
with no capabilities, `allowPrivilegeEscalation: false`, a read-only root filesystem and seccomp
`RuntimeDefault`; the host firewall limits where it can connect. Under those settings an engine's own
sandbox cannot start, because bubblewrap cannot create a user namespace, and the Pod's settings are not
relaxed to let it: that would loosen the boundary between tenants on a shared kernel to keep one inside
a session. So on Orbit Cloud:

- Codex Auto runs with `danger-full-access` (Auto's approval policy and reviewer unchanged), and
  app-server starts with that default, so Codex does not look for bubblewrap. Codex has no file or
  network boundary of its own here; the Pod is the only one (`src/runner-go/codex_cloud_sandbox.go`).
- Codex's read-only runs (a read-only SubAgent, a scheduled check-only run) run the same way rather than
  not at all: their commands work, and only their instructions keep them from writing.
- Chromium runs with `--no-sandbox` for the same reason (`src/runner-go/browser_supervisor.go`).

A self-registered runner keeps Codex's own sandbox.

On the Kubernetes backend the limit on where a runner Pod can connect is a NetworkPolicy the cluster operator
applies to the runner namespace: [network/README.md](network/README.md). It lets a Pod reach cluster DNS and public
IPv4 and nothing private, and `network/verify.sh` proves the cluster enforces it. Without that policy a runner Pod
reaches every private address its node does.

## Manager environment profile

An apiserver with `ORBIT_MANAGED_RUNNERS_ENABLED=true` reconciles only in the environment that
`ORBIT_MANAGED_RUNNERS_PROFILE` names: an absolute path to a JSON profile shaped like
[manager-profile.example.json](manager-profile.example.json). The example is refused as it stands
(`valueKind: example`, placeholders). An actual profile names the JSON kubeconfig file, context,
expected API server and namespace, the storage class and capacity, a digest-pinned image, the runner's
Orbit URL, the resource amounts of this Pod template and every lifecycle budget. Its `capacity`
section is the environment's fixed budget — CPU and memory requests, ephemeral storage, Pod and attach
slots, managed users active at once, and the storage pool's safe usable bytes and headroom — which
admission reserves from; the lifecycle budgets include the idle interval before a runner drains to
sleep, how often an intent waiting for capacity looks again, and how long a stop for sleep may take
before the delay is reported. The test owner supplies every value. Without a valid
profile the feature reports itself unavailable and nothing is reconciled. Only the authorized isolated
test apiserver may set these variables; no default entry point does. The optional `sandbox` section (Orbit Cloud sandboxes, docs/sandbox-design.md §3–§5) is shaped like
[manager-profile-sandbox.example.json](manager-profile-sandbox.example.json), which holds only that section: paste it under
`sandbox` in an actual profile. Absent, the environment has no sandboxes, whatever
`ORBIT_MANAGED_RUNNER_SANDBOX_ENABLED` says. The optional `backend` field
names the run backend: absent or `kubernetes` is this Kubernetes environment; `docker` is one host's
Docker, reached only through the restricted Docker channel — its profile shape is
[docker-channel/manager-profile.example.json](docker-channel/manager-profile.example.json), and the
channel, its rules and the disk limit are described in [docker-channel/README.md](docker-channel/README.md).
A Docker profile builds nothing for Kubernetes, and a Kubernetes one nothing for Docker.
The optional `runner.hostAliases` (Kubernetes only) puts host entries in every runner Pod, so the server's public
name resolves to a private address of the deployment: [an internal route](../../docs/self-hosting.md#an-internal-route-for-managed-runners-on-kubernetes).
Absent, the Pod has none.

The manager creates the PVC above from `storage/pvc.template.json` (`${storage.capacity}` there is the claim's
size, below) and the Pod above, by the fixed names `mr-data-<runner-uuid>` and `mr-<runner-uuid>`, with the runner credential of the Pod's
generation in Secret `mr-boot-<runner-uuid>`. The profile's `admission` section names the manager's
Kubernetes username (the only identity allowed to create a Pod that uses a managed volume) and the
SHA-256 of the bearer token the API server presents to the admission webhook. See the implementation
records in [the design](../../docs/managed-runner-design.md#implementation-record-single-writer-protection).

### The data volume's size

A runner's volume follows its CPU: `storage.diskGiBPerCore` GiB for each core of the size it is built at (its own
Cloud Runner size, or the profile's default, the runner container's CPU limit), **128** unless the profile says
otherwise, rounded up to a whole GiB and never less than `storage.capacity`, which is now the floor. So 1 core is
128 GiB and 2 cores 256 GiB. Capacity admission reserves that size for each runner from `capacity.storage`, and the
profile is refused when `usable` less `headroom` cannot hold one volume of the default size. These are the volumes' full
sizes, not what is written to them. Leave `capacity.storage` out to set no limit: no runner then waits for storage and no
resize is refused for it, and you watch how full Ceph itself is, which stops every write once it is full.

`capacity.compute` and `capacity.maxActiveUsers` may be left out the same way on Kubernetes: Orbit then admits every
runner and the scheduler decides what fits, by the Pods' requests against each node's allocatable. That is only as good
as allocatable is: reserve on each node (the kubelet's `systemReserved`) what runs there outside Kubernetes.

**A resize to more cores grows the volume.** The administrator's size write (Admin → Users) reserves the extra
storage in the same transaction that stores the size; when the pool has no room for it, the size is refused (409,
saying so) and nothing is written. When the manager recreates the runner at its new size, it raises the claim's
`requests.storage` (a JSON Patch that tests the claim's UID) before the new Pod is made, and makes no Pod until the
PV has grown: the Ceph-CSI `csi-resizer` grows the RBD image, and the kubelet runs `xfs_growfs` when the Pod mounts
the volume. A smaller size keeps the volume, and its reservation, as they are: a volume never shrinks. This needs
`allowVolumeExpansion: true` on the runner StorageClass (`storage/storageclass.template.json`; on an existing cluster,
`kubectl patch storageclass <class> --type=merge -p '{"allowVolumeExpansion":true}'`) and `patch` on PVCs for the
manager. Without them the API server refuses the growth (403): the manager logs it and the runner starts on the
volume as it is, keeping the larger reservation, and asks again on its next start. Existing volumes keep the size
they were made with until a resize grows them. The Docker backend's volumes keep `storage.capacity` as their limit,
whatever the size: the channel sets a volume's limit when it makes it.

### Pinning the stable image

Accounts without Beta updates have their hosted runners made from the profile's `runner.stableImage`. On every two-stage
deploy (`deploy/two-stage/deploy-stage.sh`, run by `/upgrade`) that field, with `runner.stableImageRevision` and
`runner.stableImageVersion`, is rewritten from the newest stable `vX.Y.Z` tag at or behind the release, or removed when
there is none. To serve another image instead, such as a beta newer than the last stable release, pin it in the profile
on the deployment host:

```json
"runner": {
  "stableImage": "<registry>/orbit-cloud-runner@sha256:<64 hex>",
  "stableImageRevision": "<the tag's commit, e.g. 731de09bfb>",
  "stableImageVersion": "0.2.2-beta.17",
  "stableImagePinned": true,
  ...
}
```

With `"stableImagePinned": true` the deploy leaves those three fields exactly as the profile has them, and its plan says
so (`stableImage ...: in the registry, kept as the profile has it`). It still moves `runner.image` and its revision and
version as usual. The pinned image must be pinned by digest and present in the registry: a plan or deploy whose pinned
image the registry does not serve (`docker manifest inspect`) stops before anything changes, naming the image. The digest
of a published release image comes from `deploy/two-stage/publish-managed-runner.sh <tag>`'s output, or from
`docker manifest inspect -v --insecure <registry>/orbit-cloud-runner:<version>`. With the pin, and only with it, the
apiserver accepts a prerelease `runner.stableImageVersion` (`0.2.2-beta.17`); without it that field must be `X.Y.Z`.
Absent or `false`, nothing is pinned and the deploy behaves as before. An apiserver from before this field ignores
`stableImagePinned` but refuses a prerelease `stableImageVersion`, so before rolling back to such a release, set that
field to an `X.Y.Z` value or remove it.

Retiring the pin: once a stable release at or above the pinned one (`v0.2.2` or later) is tagged and its image published,
remove the `stableImagePinned` line from the profile (the other three fields may stay). The next deploy, or a plan first
to see it, writes that release's image, revision and version as it does without a pin.

## Single-writer protection

ReadWriteOnce lets two Pods on one node mount the same claim, and RBD `exclusive-lock` passes between
clients cooperatively; neither is the protection here. Three pieces are, together, and none alone:

1. **Single-Pod admission guard.** [admission/pod-admission-webhook.template.json](admission/pod-admission-webhook.template.json)
   is a `ValidatingWebhookConfiguration` with `failurePolicy: Fail` for every Pod create and update
   (and `pods/ephemeralcontainers`) in the managed namespace, selected by namespace, never by labels.
   The Orbit apiserver answers it at `POST /api/managed-runner/admission` and decides from the
   database: a Pod that refers to a managed claim is admitted only if the mapping owns that claim,
   the manager's identity creates it, it has the fixed name, the owner/runner/PVC annotations and the
   generation the manager reserved (STARTING, no Pod recorded, a CREATE_POD pending), the pinned
   image and the runner template. Other names, unlabelled Pods, Jobs, read-only mounts, other nodes
   and stale generations are refused; concurrent creates under the fixed name are left to the API
   server's one-object-per-name rule. A webhook is used rather than a ValidatingAdmissionPolicy
   because the reservation lives in PostgreSQL under the mapping's compare-and-set: CEL would need a
   copy of it in the cluster that could lag or go backwards. Off (404), unavailable (503), without
   its token (401), timing out or with its database down, the webhook fails and the API server
   refuses the Pod. Before it creates a Pod the manager proves the guard is in force with a dry-run
   create the guard must refuse; admitted, it creates nothing (`ADMISSION_GUARD_MISSING`).

   Installing it needs the cluster operator: replace the placeholders (`__AUTHORIZED_TEST_NAMESPACE__`,
   the Orbit host and its CA bundle — drop `caBundle` for a publicly trusted certificate), and
   configure the API server to present the webhook token, through its admission configuration:

   ```yaml
   # --admission-control-config-file
   apiVersion: apiserver.config.k8s.io/v1
   kind: AdmissionConfiguration
   plugins:
     - name: ValidatingAdmissionWebhook
       configuration:
         apiVersion: apiserver.config.k8s.io/v1
         kind: WebhookAdmissionConfiguration
         kubeConfigFile: /etc/kubernetes/orbit-webhook-kubeconfig.yaml
   ```

   where that kubeconfig has a `users` entry named after the Orbit host carrying `token:` — the
   token whose SHA-256 the manager profile holds. A cluster whose API server cannot present it
   cannot run managed Pods: every create is refused.

2. **Generation-bound runner authentication.** Every request a managed runner makes with its
   credential names its generation and Pod UID (`X-Orbit-Cloud-Runner-Generation`,
   `X-Orbit-Cloud-Runner-Pod-Uid`) and declares `managed-runner-instance-v1`; the runner guards
   accept it only from the recorded instance and refuse a predecessor (403
   `MANAGED_RUNNER_INSTANCE_SUPERSEDED`), another Pod, a fenced mapping, or no instance at all;
   claims and inbox polls re-check it where work is handed out. Self-managed runners are unaffected.
   The owner cannot rotate a managed runner's credential (409 `MANAGED_RUNNER_ROTATE_REFUSED`).

3. **Stop or fencing proof before another generation.** The manager issues generation N+1's
   credential, Secret and Pod only after generation N's Pod was reported stopped by its kubelet,
   its object is gone and no VolumeAttachment holds the volume — or after an operator's fencing
   receipt bound to that instance and volume, with the object gone and the volume detached.
   Otherwise the mapping is FENCING: the predecessor's credential is replaced at once, the disk and
   Secret stay, and nothing starts. A stale heartbeat, an expired lease or an owner's retry never
   opens it. Every Pod the manager creates carries its finalizer `orbit.dev/managed-runner-stop-report`,
   so a Pod deleted by anyone — `kubectl delete`, an eviction, `kubectl drain` — stays, terminal,
   with its kubelet's report until the manager has recorded it; the manager then takes the
   finalizer off and starts the next generation by itself. Without it the kubelet's final delete
   would remove the report before the manager's next look, and a routine deletion would fence.
   A deleted Pod of a mapping the manager no longer drives (`FAILED`, or not wanted running) is
   released by the manager too. It waits until no container is running, the Pod has ended or a
   container is reported terminated (a node reboot does this), and 300 s have passed since its
   deletion stamp. Then it records the kubelet's report as the stop proof, or fences the mapping
   with `STOP_REPORT_MISSING` if that report is incomplete. A live runner keeps the finalizer until
   its report arrives
   ([operations](../../docs/managed-runner-kubernetes-operations.md#the-stop-report-finalizer)).

### Fencing receipt

After fencing the old node (power-off through its BMC or hypervisor, kept quarantined) or its Ceph
clients (a tested, persistent blocklist), the operator records it for the manager as ConfigMap
`mr-fence-<runner-uuid>` in the managed namespace, key `receipt.json`, shaped like
[fencing-receipt.example.json](fencing-receipt.example.json):

```bash
kubectl --context "$AUTHORIZED_TEST_CONTEXT" --namespace "$AUTHORIZED_TEST_NAMESPACE" \
  create configmap "mr-fence-$RUNNER_UUID" --from-file=receipt.json="$REVIEWED_RECEIPT"
```

The receipt names the predecessor exactly as the mapping recorded it (runner, generation, Pod name
and UID, node, PVC UID, CSI volume handle, RBD pool/image), the action (who, when, what, reference)
and an independent observation that it took effect. `NODE_POWER_OFF` needs `POWERED_OFF` and a
quarantined node; `STORAGE_FENCE` needs `CLIENTS_BLOCKLISTED`, the blocklisted addresses and nonces,
the OSD map epoch and propagation time, a tested procedure reference, `persistent: true`,
`expiresAt: null` and a rejoin policy. An incomplete or unbound receipt is reported on the mapping
(`FENCING_RECEIPT_INVALID`) and opens nothing; an accepted one is recorded on the mapping. The
manager can read ConfigMaps and cannot write them. For a VM-shaped runner the receipt stands in for the
record of its storage daemon (ConfigMap `blk-<runner-uuid>-<generation>` in `orbit-blk-system`), so it must also
match that record's `start` part: `nodeName` and `nodeUid` are its `node`, `rbdImage` its `image`, and a
`STORAGE_FENCE` lists its `daemon.watcher` address and nonce among `blocklistedClients`, both exactly as
written there. When that record is missing, malformed or not this predecessor's, only a `NODE_POWER_OFF` of the
recorded node is accepted. `NODE_REBOOT` does not apply to a VM-shaped runner. The receipt is read both while the mapping is `FENCING` and while it waits on
`STORAGE_DAEMON_NOT_STOPPED`, and the mapping's `lastError.detail` names the receipt that releases the wait.
The operator's runbook still has to remove the stale Pod object and attachment (`node.kubernetes.io/out-of-service`); the gate waits for both. A
Pod whose node cannot report keeps the manager's finalizer, and so its object, however it is
deleted: once the node is powered off or fenced and the receipt is in place, the operator takes the
finalizer off as well, and the manager reads the receipt when the object is gone:

```bash
kubectl --context "$AUTHORIZED_TEST_CONTEXT" --namespace "$AUTHORIZED_TEST_NAMESPACE" patch pod "mr-$RUNNER_UUID" --type=json \
  -p '[{"op":"test","path":"/metadata/finalizers/0","value":"orbit.dev/managed-runner-stop-report"},{"op":"remove","path":"/metadata/finalizers/0"}]'
```

### VM runners (off by default)

[blk-csi](blk-csi/README.md) has what a node and the cluster need before a runner can run as a VM: the storage plugin, its
RBAC and admission rule, the KVM slots, passt's profiles, the VM image's pin, and the runbook to install, upgrade, move a
runner over and back, clear a stuck record and remove it all.

### Manager permissions

In the managed namespace: Pods get, create (including `dryRun`), delete, patch (only to take its own
finalizer off a Pod whose stop it recorded); PVCs get, create, patch (only to raise a runner's claim when a resize to
more cores grows its volume, below); Secrets get, create, delete;
ConfigMaps get. With VM-shaped runners, also ConfigMaps get in `orbit-blk-system`, for the storage daemon records
the `blk.orbit.dev` plugin writes there; never create, update, patch or delete. Cluster-scoped and read-only: PersistentVolumes get, VolumeAttachments list. Nothing
on nodes, Ceph or the webhook configuration. For the purge of a closed account and for the pool of blank volumes (`volumePool`,
[docs/managed-runner-volume-pool.md](../../docs/managed-runner-volume-pool.md)), also PVCs delete and PersistentVolumes
patch, which `admission/volume-pool-admission-webhook.template.json` limits to a purged account's own claim and PV, the pool's own claims and one reservation. With the Drive (the profile's `files`
section), also Secrets get, create, update and delete in `orbit-drive-system`, for the mount
credentials (drive-csi/rbac.yaml).

## Reproducible checks and pending acceptance

Run the local preparation checks from the checkout, preferably through a runner-hosted background job:

```bash
bash scripts/managed-runner/local-smoke.sh /tmp/orbit-cloud-local-evidence
```

These clear all inherited `ORBIT_*` variables and provider keys, use scratch homes and recording
provider tripwires, build the current Orbit binary, test entrypoint bootstrap/reuse/refusal behavior,
and run selected existing config, Codex layout, Git worktree and graceful-drain tests with fakes.
The PASS count and original exit status are checked. Entrypoint tests substitute the local mapped
UID and mount check: they cannot prove UID 10001 execution or an actual persistent-volume mount.

After an isolated container builder/daemon is supplied, run the optional image smoke. Its environment
file records `kind: "isolated-container-test"`, `approved: true`, `environmentId` and `dockerHost`;
it does not discover a daemon from inherited Docker configuration. The image must be addressed by
digest or immutable local image ID:

```bash
python3 scripts/managed-runner/image-smoke.py \
  --environment-file "$AUTHORIZED_CONTAINER_TEST_RECORD" \
  --image "$RUNNER_IMAGE_DIGEST_OR_ID" --evidence-dir "$NEW_IMAGE_EVIDENCE_DIRECTORY"
```

This uses disposable resources on that daemon, a loopback fake control plane without provider
network access, fixture Git/worktree/attachment/engine files, actual nonroot image execution and
container recreation. Fixture engine files are not a real session. Retain logs, image/package/runtime
versions and artifact hashes; sanitise credentials before submitting evidence.

What the local checks cannot show was run in the authorized lab
([docs/managed-runner-lab.md](../../docs/managed-runner-lab.md#runner-image-t03), task T03):
- the actual image build with its version record and digest;
- the image in Kubernetes on an RBD volume, enrolled standalone and as the manager's Pod;
- recreations on the original claim keeping the runner ID and token, worktrees, attachments and the
  engine session;
- a first real engine session on the owner's DeepSeek key, and its continuation after recreation;
- stops during real active work: a model turn, and a landing's merge check.

Cross-node mounting, migration and takeover are recorded by T02 and T08x on the lab's two nodes.
`image-smoke.py` (Docker) has not been run end to end: it needs an isolated Docker endpoint, not the
host's default socket. Only its git-identity step was run against the image. Production deployment
remains outside the project scope.
