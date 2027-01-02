# Self-hosting Orbit

This guide covers the included Docker Compose deployment: PostgreSQL, the control plane, the wiki worker, web UI,
backup sidecar, and nginx gateway. It is a practical starting point for one trusted team. Production operators remain
responsible for TLS, host security, monitoring, and off-host backups.

For a fresh host, follow the [first-run checklist](first-run.md) through one completed task. Use the
[configuration reference](configuration.md) for defaults, secret handling, and rebuild/recreate requirements,
and [runner troubleshooting](runner-troubleshooting.md) when enrollment or execution fails.

## Requirements

- Docker Engine with the Compose and buildx plugins. Ubuntu's and Debian's `docker.io` packages leave buildx out:
  `scripts/install-server.sh` installs `docker-buildx` with apt where it is missing, and without it Compose warns
  on every build and falls back to its own builder
- Enough CPU, memory, and disk to build the images and retain Postgres data
- A Linux host for the server deployment
- One or more runner machines with a supported runtime installed and authenticated, or room on this host for
  [managed runners](#managed-runners): by default 2 CPUs, 4 GiB of memory and a 20 GiB volume for each runner awake.
  Their [firewall](#isolation-and-its-limits) needs Docker run as root with its iptables firewall backend (the
  default), not rootless

The server does not need the runtime credentials. Claude Code, Codex, Kimi, and OpenCode logins stay on the
runner machines.

The one exception is a Codex pool of one's own signed in with ChatGPT: the control plane runs the official codex
CLI's device-code sign-in (`codex login --device-auth`) itself and keeps that login encrypted with
`PROVIDER_SECRET_KEY`. The apiserver image ships the CLI, pinned in `src/apiserver/Dockerfile` to the version the
runners use, together with the CA certificates it verifies `auth.openai.com` with. A control plane run outside that
image needs the same: `codex` on its `PATH` (or its path in `CODEX_LOGIN_BIN`) and a system CA store. Point it at
the native binary, as the standalone installer does, rather than npm's Node wrapper, which cannot pass on the
SIGKILL that ends an abandoned sign-in.

## 1. Configure the deployment

```bash
git clone https://github.com/jianghailong-xy/orbit.git
cd orbit
```

For a new deployment, `scripts/install-server.sh` does the rest of this section and the next: it writes `.env`
with two independently generated secrets, sets up the [runner link](#runner-link), and starts the stack. With
`--managed-runners` it also prepares [managed runners](#managed-runners) (Orbit Cloud) and firewalls their network on
this host; without it they are off. Give it the external origin when you serve
Orbit on a domain or at an address of its own:

```bash
scripts/install-server.sh --public-origin https://orbit.example.com
```

It stops without changing anything where a `.env` or `data/postgres` already exists: that checkout holds a
deployment, which is [upgraded](#upgrading), never installed over. What follows is what it does, for configuring a
deployment by hand. A `.env` written by hand leaves managed runners off until it switches them on
([Turn them off or on](#turn-them-off-or-on)), and has no runner link until `.claude/skills/upgrade/upgrade.sh` first
runs in this checkout, which sets one up.

```bash
cp .env.example .env
```

Set at least these values in `.env`:

```dotenv
JWT_SECRET="generate-a-unique-value"
PROVIDER_SECRET_KEY="generate-a-different-unique-value"
PUBLIC_ORIGIN="https://orbit.example.com"
```

Generate the two secrets independently:

```bash
openssl rand -base64 32
```

`JWT_SECRET` signs user authentication. `PROVIDER_SECRET_KEY` encrypts model-provider API keys at rest and is
required by the Compose service definition. Losing either secret can invalidate credentials or make stored
provider keys unreadable, so include the values in a protected secret backup. Do not commit `.env`.

Anyone who can read `JWT_SECRET` can mint an owner JWT. Consequently, an agent with host/container control
cannot be distinguished from a person merely by checking that JWT; Orbit's project `HUMAN_ONLY` actions are
then workflow boundaries with action-specific traceability, not proof of human presence. Keep runners and
agents away from the apiserver environment and Docker control socket when that distinction matters. See
[HUMAN_ONLY authority and credential trust](human-only-authority.md) for the exact guarantee and stronger
deployment options.

`PUBLIC_ORIGIN` is baked into the web image and runner install instructions. Set it before building and
rebuild the web image whenever it changes.

## 2. Start the stack

The install script has started it already. By hand:

```bash
docker compose up -d --build
docker compose ps
```

The commit is embedded in the downloadable runner, read from the checkout at build time. Building
from a source archive, which carries no Git metadata, needs it named explicitly:
`ORBIT_SOURCE_SHA=<40-character commit> docker compose up -d --build`. Do not save it in `.env`,
where it would become stale after changing revisions.

By default, the gateway listens on <http://localhost:2086>. A fresh deployment redirects the first visitor to
`/setup`; that account becomes the initial administrator. Additional users are provisioned by an administrator.
There is no public self-service signup unless an administrator opens sign-up through
[Google sign-in](#google-sign-in).

To see Orbit as one of those users while helping them, an administrator opens **Admin → Users → View as**: Orbit as
that user sees it, read-only, for 30 minutes, under a band that says whose Orbit it is and offers **Exit**. The
reason asked for first is recorded with the account. Nothing can be changed while viewing, and administration and
stored keys stay out of reach. Your own account, another administrator's and a disabled one cannot be viewed, and
disabling either account ends the view.

Useful diagnostics:

```bash
docker compose ps
docker compose logs --tail=200 apiserver
docker compose logs --tail=200 gateway
docker compose logs --tail=200 wiki-worker
```

## 3. Put HTTPS in front

The included gateway serves HTTP. Before exposing Orbit beyond a trusted local host:

- terminate TLS in a reverse proxy or load balancer;
- redirect HTTP to HTTPS;
- forward the original host and protocol headers;
- list the proxy's addresses (a CDN's published ranges) in `TRUSTED_PROXIES`, so Orbit sees each visitor's own address
  rather than the proxy's ([configuration](configuration.md));
- allow long-lived SSE responses without proxy buffering or a short idle timeout;
- where managed runners on Kubernetes share a private network with this host, they can skip the proxy:
  [an internal route](#an-internal-route-for-managed-runners-on-kubernetes);
- pass WebSocket upgrades on to `/runner-link`, which is how runners [reach the link](#how-a-runner-reaches-the-link).
  Cloudflare, Caddy and Traefik do so as they stand. nginx needs it said:

  ```nginx
  location = /runner-link {
      proxy_pass http://127.0.0.1:2086;
      proxy_http_version 1.1;
      proxy_set_header Host $host;
      proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
      proxy_set_header X-Forwarded-Proto $scheme;
      proxy_set_header Upgrade $http_upgrade;
      proxy_set_header Connection "upgrade";
      proxy_read_timeout 120s;
  }
  ```

- with sandboxes on (docs/sandbox-design.md), also pass WebSocket upgrades on to `/api/sandboxes/<id>/exec`, with no
  buffering and an idle timeout over a minute: Orbit pings each exec every 30 s, and a copy streams up to 2 GiB. A
  proxy that logs request lines should drop this path's query, which carries the command line;
- pass on the `Content-Security-Policy` headers of Orbit's pages (`src/web/nginx.conf`), and add no script to the
  pages: the browser refuses any script but Orbit's own files, so a CDN feature that writes one in (on Cloudflare:
  Rocket Loader, Zaraz, automatic Web Analytics, JavaScript Detections) reports an error in the console, and can stop
  the page, until it is turned off;
- restrict database and control-plane ports so only the gateway can reach them;
- set `PUBLIC_ORIGIN` to the exact external HTTPS origin and rebuild the web image.

Orbit can execute code with the runner account's privileges. Do not expose an instance to untrusted users or
attach a runner with broader credentials than its users should be able to exercise.

### Live viewers of shared sessions

A public link's page and a guest's page follow the session over a live stream, which stays open while the page is.
Each apiserver caps how many are open at once:

| Cap | Limit |
| --- | --- |
| One visitor (address) on one public link | 4 |
| One public link, all visitors | 200 |
| One apiserver, every public and guest stream | 2000, or `VIEWER_STREAMS_MAX` |

A stream over a cap is refused with `429`, and the page then follows the session by reloading what is new every few
seconds instead. Set `VIEWER_STREAMS_MAX` in `.env` to a whole number of streams to change the per-apiserver total,
then recreate the apiserver. Any other value stops the apiserver at start. Behind a proxy, list it in
`TRUSTED_PROXIES` too: otherwise every visitor has the proxy's address, and four streams fill the first cap for a
link ([configuration](configuration.md)).

## 4. Register a runner

With managed runners on, every account is given a runner at sign-in, and this step is optional: register a machine
when the work needs that machine's repositories, network or credentials.

Open **Add a runner** in the web UI and use the generated command. It points at this deployment and enrolls
the machine through browser approval. A generic example is:

```bash
curl -fsSL https://orbit.example.com/install.sh | bash
```

Registration can attach routing labels and a concurrency limit:

```bash
curl -fsSL https://orbit.example.com/install.sh | bash -s -- \
  --labels linux,internal-network --max-concurrent 2
```

The installer can create a systemd or launchd service. Use `--foreground` for an interactive process, or set
`ORBIT_NO_REGISTER=1` to install only the binary. Run `orbit doctor` on the runner to diagnose missing runtime
installations or authentication.

The runner works as the OS account that registers it. Under sudo — `curl … | sudo bash`, `sudo orbit register`,
or `orbit register` in a `sudo -i` shell — registration runs as the account that ran sudo: the runner runs as
that account and keeps its config in that account's `~/.orbit`. That account's own sudo installs the system
service, so without a terminal it has to need no password. `orbit unregister` under sudo removes that same
account's runner. For a runner of root's own from a sudo shell, name root: `sudo -i env -u SUDO_USER orbit
register`. Registration says the machine is online only once its service has reached the deployment. When that
does not happen within two minutes, `orbit register` says why, shows the end of the service's log and the
commands to look further, and exits non-zero.

The service runs the account's own copy at `~/.orbit/bin/orbit`, which the runner replaces when it updates itself.
`/usr/local/bin/orbit`, which `sudo orbit` finds, stays root's own file. When the binary registering sits in
`/usr/local/bin`, as an older install's does, register copies it into `~/.orbit/bin` and leaves
`/usr/local/bin/orbit` as it is, so that `orbit` falls behind the runner's updates until root runs
`sudo /usr/local/bin/orbit upgrade`. `orbit version` and `~/.orbit/bin/orbit version` show the two. Earlier
releases of register and upgrade replaced `/usr/local/bin/orbit` with a link to the account's copy, which made
every `sudo orbit …` run a file the account can change as root. The next register or `sudo orbit upgrade` puts a
root-owned copy back in place of the link and says so:

```text
✓ /usr/local/bin/orbit is root's own copy again, not a link to a file this account can change; `sudo /usr/local/bin/orbit upgrade` keeps it current.
```

That command still runs the linked file as root once, before it can replace the link. Where an account may already
have changed its copy, put a verified release at `/usr/local/bin/orbit` first
([details](runner-machine-binary-design.md#what-the-repair-cannot-undo)).

Scripts can also act as a person rather than a machine. A user logs the `orbit` CLI in with a personal
access token, on a runner or on any other machine. `orbit login` opens the deployment's `/cli-login` page to
approve one, and `--with-token` takes one issued under **Settings → Access tokens**:

```bash
orbit login --server https://orbit.example.com
orbit login --with-token --server https://orbit.example.com < token.txt
orbit whoami
```

The binary this deployment serves already defaults to its own `PUBLIC_ORIGIN`, so `--server` can be left off
where it was installed from here. On a runner machine, have users script as an OS account other than the
runner service's: that service's agent sessions can read the account's saved login. See
[CLI automation](runner-cli.md#personal-access-tokens), including when to use a service token instead.

On a Linux machine where several accounts each run a runner of their own, set the machine up once and have each
account register itself: [Multi-user Linux machines](#multi-user-linux-machines).

### Session checkouts on the runner's disk

Each session works in a checkout of its own, under `<ORBIT_HOME>/worktrees` (`~/.orbit/worktrees` by default).
Three things keep them from filling the runner's disk:

- **Keep Free.** Set on the runner's page (Capacity), it is the free space below which the runner reclaims
  checkouts: finished sessions' first, then resting sessions' least recently worked in, when nothing in them would
  be lost (their work stays on their branch and the checkout comes back from it). Whatever the floor, a runner
  keeps no more than the 128 most recent finished sessions' checkouts and the 64 most recent resting sessions'. Set
  it at least as high as whatever else guards that disk. A managed runner has a default floor
  ([Their storage](#their-storage)).
- **Cloned checkouts.** Where the filesystem can clone files, on APFS, XFS made with `reflink=1`, btrfs, or
  OpenZFS 2.2 or later with block cloning enabled, a session's checkout is cloned from the workspace's own
  checkout and costs next to nothing on disk until its files change. The workspace's checkout has to be on the
  same filesystem as `ORBIT_HOME` (on btrfs, in the same subvolume). On ext4, exFAT and any other filesystem that
  cannot clone, the runner falls back to a plain checkout, which git writes out in full, as before. It needs no
  setting and no privilege either way.
- **Paths a repository leaves out.** A repository that commits `.orbit/checkout-exclude`, one pattern a line in
  gitignore syntax, gets session checkouts without those paths, on runners with git 2.34 or later. The runner
  reads the file from the commit a session forks from, and an agent brings a left-out path in with
  `git sparse-checkout add <path>`.

What the runner logs about each checkout, and why one went:
[runner troubleshooting](runner-troubleshooting.md#d-the-disk-is-short-or-a-sessions-checkout-has-gone),
sections D to F.

## 5. Back up and monitor

The Compose stack writes Postgres data to `./data/postgres` and attachment bytes to `./data/files`. A sidecar writes
base backups and archived WAL to `./data/pg-archive`.

- Set `ORBIT_BACKUP_SYNC_TARGET` (plus `ORBIT_BACKUP_SYNC_SSH_PORT` when it is not 22) so the sidecar mirrors
  `./data/pg-archive` to another host over ssh; give it a directory of its own, since the mirror deletes
  anything else there. A same-disk backup does not protect against disk or host loss.
- The same setting copies `./data/files` to the directory beside the target, `<target>-files`, leaving out `tmp/`.
  With no target, `./data/files` is the only copy of those bytes: they are not in Postgres or
  in any local backup. With `ORBIT_DRIVE_BACKEND=s3` the bucket holds them, and its versioning or replication is what
  protects them. See [Attachment files](postgres-backup-restore.md#attachment-files).
- The sidecar reads the target before mirroring, and refuses one holding another cluster's archive, with the reason in
  its log, rather than replace it: [The off-host mirror](postgres-backup-restore.md#the-off-host-mirror).
- Files do not expire, so `./data/files` grows with use until sessions or files are deleted:
  [File retention and quota](#file-retention-and-quota).
- Uploads pass through `./data/files/tmp`, with either store. A process killed during one leaves its file there. Each
  apiserver start removes regular files there that have not been written for a day, so that file stays on disk until the
  first start at least a day later, which on a deployment that rarely restarts can be weeks away.
- A restore goes Postgres first, then the files, then the apiserver:
  [Restore the attachment files](postgres-backup-restore.md#restore-the-attachment-files). On a replacement host,
  restore the archive before the first `docker compose up -d`, or you have a new, empty cluster to move aside first:
  [Restore on a replacement host](postgres-backup-restore.md#restore-on-a-replacement-host).
- Periodically perform the verification procedure in the [backup and restore runbook](postgres-backup-restore.md).
- Monitor container health, free disk, failed backups, runner heartbeat status, and HTTP error rates: the
  [monitoring profile](#monitoring) collects the metrics for it.
- Decide an attachment/artifact retention policy appropriate for your deployment.

### File retention and quota

Files do not expire. What agents upload with `file_upload` stays, like reply images, your own uploads and task attachments,
until its session is deleted for good or someone deletes the file under Settings → Storage. So `./data/files`, or the bucket,
grows with use: watch its disk.

Deleting a file in Settings writes a tombstone and keeps its name, size, sha256 and test summary, so evidence stays complete
and its cards show a placeholder. A file evidence holds cannot be deleted there until that evidence is sent back or replaced.
The bytes go a grace period later, once no row holds them: max(7 days, `ORBIT_BASE_BACKUP_INTERVAL` ×
(`ORBIT_BASE_BACKUP_KEEP` + 1)). The apiserver reads those two values for this, so set them where the sidecar reads them, in
`.env`, and recreate both services when they change. The sweep that deletes them runs on one apiserver about once an hour, and
says what it did in the apiserver's log.

A session in Trash stays there past its 30 days while one of its files is pinned (`file_pin`,
`PUT /api/attachments/:id/pin`) or held by evidence: a version still waiting for a decision, a confirmed one, or one sent back
or replaced less than 30 days ago. Everything else in the session stays with it, including its transcript. Once nothing holds
it, the hourly purge takes the session and its rows, and the bytes follow after their grace period.

Deleting a session from Trash by hand takes its files with it, pinned or cited. Whichever way a row goes, evidence that cited it
keeps only the sha256 it recorded, and its card shows an expired placeholder: the name and test summary went with the row.

Settings shows an account's storage, its largest projects and tasks, and what each week added. Attachments are never limited.
To limit what one account's Drive may keep, set `ORBIT_DRIVE_ACCOUNT_QUOTA_BYTES` in `.env` as the default, and give an account
its own limit, or none, from Admin → Users → Drive quota. Past it a Drive upload or mount write is refused with `507` and the
code `DRIVE_STORAGE_FULL` (the mount answers "No space left on device"); nothing is deleted. Current files, older versions,
Trash and uploads in progress all count, each content once, and writes racing at the limit can pass it by what they carry. A
self-hosted deployment needs no limit, and has none unless you set one. `ORBIT_DRIVE_QUOTA_BYTES`, the attachment quota of
earlier releases, is no longer read.

### Monitoring

The `monitoring` Compose profile runs Prometheus beside the stack, with its exporters, and collects the metrics of
every apiserver, the link gateway, the web gateway, the runner link's NATS, the [database
proxy](postgres-standby.md#database-proxy), PostgreSQL and the host; [Grafana](#grafana) shows them. Loki keeps the
stack's container logs, which Alloy ships to it ([Logs](#logs)). The only port it publishes on the host is Grafana's, on
`127.0.0.1`, and no monitoring container is given the Docker socket.

**It is on by default.** A fresh install (`scripts/install-server.sh`) writes `ORBIT_MONITORING=on`, a generated
`GRAFANA_ADMIN_PASSWORD` and a last `COMPOSE_PROFILES` line that repeats the profiles above it with `monitoring`, then
starts the eight services. The first upgrade (`/upgrade`'s script) of a deployment whose `.env` has no `ORBIT_MONITORING`
does the same, the way it adds the [runner link](#runner-link): it appends those lines at the end of `.env`, leaves every
line already there as it was, and starts the services. postgres-exporter's password is not in `.env`: the `pg-monitor-role`
service makes it into a volume. An upgrade that finds `ORBIT_MONITORING` in `.env` never adds the profile, whatever
`COMPOSE_PROFILES` says, so it happens once. A deployment that already lists `monitoring` has only `ORBIT_MONITORING=on`
recorded. A two-stage release (`ORBIT_REGISTRY`) leaves `.env` alone, as it does for the runner link: add the profile by hand.
The upgrade also warns when the disk is over 90% full, since Loki refuses every write past that, and Alloy reads each
container's log file from its start the first time it runs, dropping lines older than an hour.

To turn it on by hand, add `monitoring` to `COMPOSE_PROFILES` in `.env`, then make the directories of
[your own targets](#extra-targets) and start it:

```bash
COMPOSE_PROFILES=runner-link,monitoring      # keep the profiles the line already names
(umask 022 && mkdir -p data/monitoring/targets/ceph data/monitoring/targets/node data/monitoring/targets/postgres-standby \
  data/monitoring/targets/kube-state-metrics data/monitoring/targets/kubelet data/monitoring/targets/registry)
docker compose up -d --wait prometheus node-exporter postgres-exporter nginx-exporter nats-exporter grafana loki alloy
```

**What it runs.** Every image is pinned by version and digest; set the variable to use another
([configuration reference](configuration.md#images-and-the-two-stage-release)).

| Service | What it does | Memory limit |
| --- | --- | --- |
| `prometheus` | Scrapes the targets below every 15 seconds and keeps the series in the `prometheus-data` volume. | 1 GB |
| `node-exporter` | The host's CPU, memory, load and disks, from the host's `/proc`, `/sys` and `/` mounted read-only, and [the backup metrics](#the-backup-metrics) `pgbackup` writes. | 128 MB |
| `postgres-exporter` | PostgreSQL's statistics, read as the `orbit_monitor` role. | 128 MB |
| `nginx-exporter` | The web gateway's request and connection counters, read from its [`stub_status` port](#the-edge). | 64 MB |
| `nats-exporter` | The runner link's NATS, read from its monitoring port. Without the [runner link](#runner-link) it runs with nothing to read, and Prometheus does not scrape it. | 64 MB |
| `grafana` | The dashboards, on `127.0.0.1` only ([below](#grafana)). | 384 MB |
| `pg-monitor-role` | Runs once each time the profile comes up and exits: it makes `orbit_monitor` and sets its password. | 64 MB |
| `loki` | Keeps the log lines Alloy sends, in the `loki-data` volume ([Logs](#logs)). | 1 GB |
| `alloy` | Reads this project's container logs from `/var/lib/docker/containers`, mounted read-only, and sends them to Loki. | 256 MB |

**What it costs.** Measured on a test stack (postgres and one apiserver idle, no runners, no traffic) with the whole profile
up for about 15 minutes. Memory is `docker stats` in MiB; disk is `du -sb` of the volume, taken three times over 20 minutes.

| Service | Idle memory (MiB) | Limit (MiB) | Disk |
| --- | --- | --- | --- |
| `prometheus` | 26.3 | 1024 | About 296 MiB a day measured (736 samples a second, 11,085 series, 0.4 MiB a minute while the data sits in the write-ahead log). At 15 days that exceeds the 4 GB size cap, so the cap is what bounds it |
| `node-exporter` | 13.1 | 128 | None |
| `postgres-exporter` | 14.0 | 128 | None |
| `nginx-exporter` | 12.7 | 64 | None |
| `nats-exporter` | 15.6 | 64 | None |
| `grafana` | 24.9 | 384 | 50 MiB, fixed (`grafana-data`) |
| `loki` | 20.9 | 1024 | Follows the logs: about 7 MiB a day in, so about 48 MiB for 7 days if Loki compressed nothing, and about 5 MiB at the 10x gzip measured on these logs (estimate; see below). Under 1 MiB on an idle stack |
| `alloy` | 21.6 | 256 | Under 1 MiB (`alloy-data`) |
| `pg-monitor-role` | 0 (exited after it runs) | 64 | None |
| **Total** | **149.0** | | |

The `nginx-exporter` and `nats-exporter` rows were measured later, on a stack with one runner and steady traffic.

Loki's figure is an estimate from the json-file logs of Compose stacks on one host that had run for about a day
(`du` of each container's `*-json.log`, divided by its age): the web gateway wrote 0.7 to 4.0 MiB a day, the link gateway
0.1 to 6.3 MiB, PostgreSQL 0.14 MiB, so one stack is about 7 MiB a day. Those logs compress 7 to 26 times with gzip, 13 times
in the median; Loki's own ratio was not measured, so the table's upper figure assumes none. The apiserver's log, which
dominates on a loaded deployment, had no steady-state window and is not in it. Multiply by your own traffic.

A busy stack costs more: memory with more series and logs, and Loki's disk with the log volume. The Prometheus figure is the
write-ahead log before compaction, so it is an upper bound on the daily growth.

**What Prometheus scrapes** (`deploy/monitoring/prometheus.yml`):

| Job | Target | Found by |
| --- | --- | --- |
| `apiserver` | Every apiserver, on its internal metrics listener (port 9091) | DNS on `orbit-apiservers`, the name every apiserver answers to: `apiserver`, `apiserver-2` and on from [an override](#several-apiservers), and a two-stage release's `apiserver-next` while it runs |
| `link-gateway` | The link gateway's `/metrics` (port 9464) | DNS on `link-gateway`, which resolves only while the `runner-link` profile runs it. Without the link the job has no target, rather than one that is down |
| `nginx` | `nginx-exporter:9113`, the [web gateway's](#the-edge) counters | Its name |
| `nats` | `nats-exporter:7777`, the [runner link's NATS](#the-edge) | DNS on `nats`, which resolves only while the `runner-link` profile runs it; the address is then the exporter's. Without the link there is no target |
| `db-proxy` | HAProxy's own exporter in the [database proxy](#the-edge) (port 8404) | DNS on `db-proxy`, which resolves only where `COMPOSE_FILE` lists `deploy/db-proxy.yml`. Without it there is no target |
| `node` | `node-exporter:9100` | Its name |
| `postgres` | `postgres-exporter:9187` | Its name |
| `prometheus` | Prometheus itself | `localhost:9090` |
| `ceph` | A [Ceph cluster](#ceph) of yours | Files in `./data/monitoring/targets/ceph/` ([Extra targets](#extra-targets)) |
| `node-extra` | node-exporters on other machines | Files in `./data/monitoring/targets/node/` |
| `postgres-standby` | postgres-exporter beside a [hot standby](#a-standby) of this database | Files in `./data/monitoring/targets/postgres-standby/` |
| `kube-state-metrics` | kube-state-metrics in a [Kubernetes cluster](#kubernetes) of yours | Files in `./data/monitoring/targets/kube-state-metrics/` |
| `kubelet`, `kubelet-resource` | That cluster's kubelet, behind its metrics proxy: `/metrics` and `/metrics/resource` of the same target | Files in `./data/monitoring/targets/kubelet/` |
| `registry` | The [image registry](#the-image-registry) your releases go through | Files in `./data/monitoring/targets/registry/` |

The names are looked up every 15 seconds, so an apiserver that starts or stops is scraped, or dropped, within that.
A target that stops before the next lookup can be scraped as down once in between, and its series go stale a minute or
so after it is dropped: on a stack whose link gateway was removed, `up{job="link-gateway"}` had no series 60 seconds
later, and none at all in a Prometheus started while the link was off.
Each apiserver is a target of its own, labelled by its address in the project network, which changes when the
container is recreated.

**What the apiserver reports.** Beside the database-conflict, Watch and wiki counters it always served, each
apiserver's `/metrics` carries these. Every label comes from a closed set; none names a runner, a user, a session or a
task.

| Metric | What it is |
| --- | --- |
| `orbit_http_request_duration_seconds` | A histogram of the time from a request reaching the apiserver to its answer being written, labelled `route` (the template, such as `/api/sessions/:id`, never the URL; `unmatched` when no route matched), `method` (`GET`, `POST` and the other five, or `other`) and `status` (`2xx` to `5xx`, or `other`). Recorded when the answer is written, so the status is the one sent, 500s from a failed handler included. Past 1,024 label combinations, new ones are counted in one `overflow` series. |
| `orbit_event_loop_delay_p50_seconds`, `orbit_event_loop_delay_p99_seconds`, `orbit_event_loop_delay_max_seconds` | How late this process's event loop ran a timer due every 10 ms: the median, the 99th percentile and the longest, over the last 30 to 60 seconds. A scrape resets nothing, so any number of scrapers read the same figures, and one that scrapes at least every 30 seconds sees every stall. |
| `orbit_event_loop_seconds_total{state}` | A counter of the time this process's event loop has been `active` (running code) and `idle` (waiting for events). Its utilization, from 0 to 1 for each apiserver: `rate(orbit_event_loop_seconds_total{state="active"}[5m]) / ignoring(state) sum without (state) (rate(orbit_event_loop_seconds_total[5m]))`. |
| `orbit_process_cpu_seconds_total{mode}` | A counter of this process's CPU time, `user` and `system`. It covers every thread, garbage collection included, so its rate can pass 1 while the event loop's utilization cannot. |
| `orbit_background_loop_tick_duration_seconds{loop}` | A histogram of how long each tick of a heavy background loop took, failed ticks included. `loop` is one of `reaper_sweep`, `task_reconcile`, `auto_retry`, `landing_candidate_reaper`, `project_rollup_rebuild`, `open_list_hints`, `owner_request_hints`, `sandbox_exec_settle`, `managed_runner_worker`, `sandbox_worker` and `watch_evaluator`. `reaper_sweep` also covers the reaper's hourly purge: once an hour it records one tick for the purge, whose items are the rows it deleted across its four tables. The series count from when the process started: a process that never ran a loop reports 0 ticks for it, and an apiserver that held the sweeps' lock and lost it keeps its totals, which stop moving. |
| `orbit_background_loop_items_total{loop}` | What those ticks handled. An item differs by loop (sessions examined, rows claimed, hints sent): `src/apiserver/src/common/background-loop-metrics.ts` says which for each. |
| `orbit_background_loop_failed_ticks_total{loop}` | Ticks that threw, or in which one of the loop's passes failed and was logged. |
| `orbit_runners{state}` | Runners by state: `online` and `draining` were heard from in the last 90 seconds, `draining` taking no new work; `silent` were not, and did not sign off; `offline` signed off. |
| `orbit_runner_oldest_heartbeat_age_seconds` | Seconds since the least recently heard of the `online` and `draining` runners last beat, 0 with none. Runners beat every 30 seconds, so it sits near 30 and climbs to 90 as beats stop; a runner past that is counted `silent`. A runner on the link is also heard each time it opens a connection, for up to 5 minutes past its last beat. |
| `orbit_runner_reconcile_stale` | How many `online` and `draining` runners on the link last reconciled in full more than 5 minutes and 45 seconds ago (a runner reconciles at least once every 5 minutes). A runner whose reconcile is still owed is not counted. |
| `orbit_link_heartbeat_outcomes_total{outcome}` | Link heartbeats by how they were answered: `quiet` (nothing changed), `report` (changed facts written by one statement) or `full` (reconciled in full). A counter since the process started; the rate of `full` against the other two is the cost of heartbeats. |
| `orbit_link_heartbeat_reports_total{kind}` | The fact kinds `report` beats wrote, one count per kind. |
| `orbit_link_heartbeat_full_reconciles_total{reason}` | Why a beat reconciled in full: `no_record` (no reconcile recorded, or the last left something pending), `lease`, `changed` (the runner's change count moved), `inputs` (a fact that decides the answer changed), `period` (the 5-minute cycle), `managed` (a managed runner always does) or `report_unwritable`. |
| `orbit_sessions{state}` | Sessions not in the Trash whose turn is `queued` for a runner or `running` on one. |
| `orbit_tasks{state}` | Tasks a session is working on, as the task list shows them: `queued` while its turn waits for a runner, `running` otherwise, which includes a session waiting for something that will wake it. |
| `orbit_fleet_gauges_up` | 1 when the five above could be read from the database, 0 when they could not; they are then absent. |

The histogram leaves out the requests that are held open on purpose, because their time is what they wait for: the
event streams (`/api/events`, `/api/sessions/:id/events` and the share-link and guest streams), the approval
`orbit mcp` waits on for up to 25 seconds, and the model gateways under `/api/gw/`. The browser viewer's WebSocket
never reaches it. A request whose client left before the answer was written is not counted either; the web gateway's
access log has it, as a 499. Two routes can still hold for a while when asked to: a merge with `waitSeconds`, and the
Cursor key check. They are counted under their own routes, so they move only those routes' quantiles.

The runner, session and task gauges are read from the database at most once every 30 seconds by each apiserver, and
scrapes in between are answered from that read. Every apiserver reads the same rows, so combine them across
apiservers with `max`, never `sum`; the histogram is each apiserver's own requests, so `sum` it.

<a id="capacity-metrics"></a>**The capacity gauges.** Orbit enforces several limits, and each apiserver reports every
one as a limit beside what is taken of it. They are read from the database the same way, at most once every 30 seconds
by each apiserver, so combine them with `max` too. A deployment without a limit does not serve its gauges: the pool
and storage ones need [managed runners](#managed-runners) on, the sandbox ones `ORBIT_MANAGED_RUNNER_SANDBOX_ENABLED`,
and the store ones `ORBIT_DRIVE_STORE_QUOTA_BYTES`. No label names an account, a runner or a pool.

| Metric | What it is |
| --- | --- |
| `orbit_managed_runner_pool_limit{resource}`, `orbit_managed_runner_pool_reserved{resource}` | The managed runners' compute budget (`capacity` in the managed runner profile) and what admission has reserved of it. `resource` is `cpu` (cores), `memory` and `ephemeral_storage` (bytes), `pods`, `attachments` and `active_users` (counts; `active_users` is the profile's `maxActiveUsers`). With several Docker channel hosts each host is a pool of its own and these are their sums. A profile without `capacity.compute` or `maxActiveUsers` sets no limit on those: only what is reserved is reported, with no limit and no ratio. |
| `orbit_managed_runner_pool_fullest_ratio{resource}` | Reserved over limit in the fullest single pool, for the six resources above and `storage`. With one pool it is the ratio of the two gauges; with several it is the fullest host's, which the sums would hide. The alerts read this one. |
| `orbit_managed_runner_pools` | How many pools were read: one, or one for each Docker channel host that has admitted a runner. |
| `orbit_managed_runner_storage_usable_bytes`, `orbit_managed_runner_storage_headroom_bytes`, `orbit_managed_runner_storage_reserved_bytes` | The runners' storage pool: its usable bytes, the headroom kept free, and the bytes reserved for data volumes. New volumes are refused once reserved would pass usable less headroom. A profile without `capacity.storage` sets no limit: only the reserved bytes are reported. |
| `orbit_managed_runner_storage_volumes` | Managed runner data volumes holding a share of the storage pool, whether their runner is awake or asleep. |
| `orbit_sandboxes{state}` | Orbit Cloud sandboxes by state (`resolving` to `purged`; `other` is a state this version does not know). |
| `orbit_sandbox_reserved{resource}` | What all sandboxes hold together: `cpu` (cores), `memory`, `ephemeral_storage` and `disk` (bytes), `pods` and `attachments`. Orbit keeps no total for them: that is the sandbox namespace's ResourceQuota, which Orbit does not read, so compare this with the quota you set. A sandbox queued for room holds no compute, and its compute is left out. |
| `orbit_sandbox_account_limit{kind}`, `orbit_sandbox_accounts_at_limit{kind}` | The per-account limit Orbit enforces: the most sandboxes one account may have `kept` (1000, running and stopped together), and how many accounts are at it. An account at the kept limit recycles its oldest stopped sandbox on create (and refuses `SANDBOX_KEPT_LIMIT` only if all 1000 are running or queued). |
| `orbit_sandbox_recycled_youngest_age_seconds` | Of the stopped sandboxes deleted in the last 24 hours to make room for new ones, how long the most recently stopped one had been stopped. No sample with none deleted. Stopped sandboxes are kept for 30 days when there is room; a low figure says the storage quota is too small. |
| `orbit_sandbox_queue_length{kind, cause}` | Sandboxes queued for room now, `create` and `wake`, by `cause`: `quota` (the quota refused them), `scheduler` (the quota admitted their Pod, and for 30 seconds no node had room for it) or `behind` (behind an earlier request, with no refusal of their own). A queued create or wake waits until room frees or it is stopped: there is no time limit. |
| `orbit_sandbox_queue_oldest_wait_seconds` | How long ago the earliest queued request was asked for; 0 with none queued. One that stays above 20 minutes is the sign of too little room: with cause `quota` the quota is too small; with cause `scheduler` the node is fuller than the quota allows for. |
| `orbit_sandbox_queue_requested{resource}` | What the queued sandboxes ask for together: `cpu` (cores) and `memory` (bytes). |
| `orbit_sandbox_queue_wait_seconds` | A histogram of how long a queued request waited before its sandbox ran, with buckets from 10 seconds to 8 hours. |
| `orbit_sandbox_queue_ended_total{outcome}` | Requests that left the queue, by how: `started`, `cancelled` or `cannot_fit`; `timed_out` counts only requests that reached the 30-minute limit before it was removed (2026-12-05). |
| `orbit_drive_store_quota_bytes`, `orbit_drive_store_used_bytes` | The S3 store's configured capacity (`ORBIT_DRIVE_STORE_QUOTA_BYTES`, or its older `ORBIT_DOCUMENTS_` and `ORBIT_FILES_` names) and the bytes Orbit keeps in it: the two figures Drive → Storage warns on at 80%. |
| `orbit_drive_accounts_at_quota{percent}` | How many accounts' Drives are at or above `80` and `100` percent of the quota that applies to them: their own, or `ORBIT_DRIVE_ACCOUNT_QUOTA_BYTES`. The 80 count includes the 100 one. Accounts with no limit, and closed accounts, are not counted. Read from the Drive usage Orbit stores for each account, which follows a write within seconds. |
| `orbit_drive_account_max_usage_ratio` | The highest Drive usage over quota of any account, 0 when no account is under a quota. |
| `orbit_drive_direct_probe_passed`, `orbit_drive_direct_probe_timestamp_seconds`, `orbit_drive_direct_probe_failures_total` | Direct chunk transfer (`ORBIT_DRIVE_S3_DIRECT_ENDPOINT`): whether this API process's last integrity probe of the direct endpoint passed (1) or failed (0), when it finished, and how many have failed since the process started. Chunks go straight between runners and the bucket only while the first is 1; at 0 they go through the API. Absent when the setting is unset. |
| `orbit_capacity_gauges_up` | 1 when the gauges above could be read from the database, 0 when they could not; they are then absent. |

<a id="the-edge"></a>**The web gateway, NATS and the database proxy.** Each is read inside the project's network, on a port nothing
publishes:

| Service | Read from | Metrics |
| --- | --- | --- |
| `gateway` (nginx) | `stub_status` on port 8081, a `server` of its own in `gateway/nginx.conf`; the public server on port 80 has no route to it, and only port 80 is published | `nginx_up`, `nginx_http_requests_total`, `nginx_connections_*` |
| `nats` | Its monitoring port, 8222 (`src/link-gateway/nats.conf`) | `gnatsd_varz_*`: connections, messages and bytes, slow consumers, memory |
| `db-proxy` (HAProxy) | A frontend on port 8404 running HAProxy's built-in Prometheus exporter, `/metrics` alone | `haproxy_*`: the `postgres` backend's healthy servers, sessions, traffic and failures |

`stub_status` counts requests but not how they ended, so the gateway's 5xx rate comes from its access log in
[Loki](#logs), both in the alert and on the Edge dashboard.

**The first upgrade to a release with these metrics** changes `gateway/nginx.conf` and, where you run it,
`deploy/db-proxy/haproxy.cfg`, each mounted as a single file that a running container keeps from its start:

- The web gateway is recreated, **a brief break** of the web UI, the API and a same-origin runner link; clients
  reconnect. `/upgrade` does it by itself, as does a two-stage release's deploy.
- `db-proxy` is recreated, which ends every database connection once; the apiserver reconnects. A two-stage release
  does it by itself. On a single host, run `docker compose up -d --no-deps --force-recreate db-proxy`.
- A running Prometheus and Grafana keep the scrape jobs and alert rules they started with. Recreate them, and start the
  two new exporters, where `monitoring` is on:
  `docker compose up -d --wait --no-deps --force-recreate prometheus grafana nginx-exporter nats-exporter`.
  A two-stage release leaves the monitoring services as they are, so run it on that host too, from the images the
  release names.

#### Extra targets

Besides the stack's own targets, Prometheus scrapes whatever you list in files under `./data/monitoring/targets/` of the
deployment's directory, mounted read-only into the `prometheus` service. They are yours: no upgrade or release writes or
overwrites them (`./data` is never shipped, and `deploy/monitoring/`, which is, holds no targets). The install and the
upgrade scripts make the six directories; if you start the profile by hand, make them first, or Prometheus logs that it
cannot watch them:

```bash
(umask 022 && mkdir -p data/monitoring/targets/ceph data/monitoring/targets/node data/monitoring/targets/postgres-standby \
  data/monitoring/targets/kube-state-metrics data/monitoring/targets/kubelet data/monitoring/targets/registry)
```

| Job | Files | For |
| --- | --- | --- |
| `ceph` | `data/monitoring/targets/ceph/*.yml` | Ceph's manager metrics ([below](#ceph)) |
| `node-extra` | `data/monitoring/targets/node/*.yml` | node-exporter on other machines |
| `postgres-standby` | `data/monitoring/targets/postgres-standby/*.yml` | postgres-exporter beside a [standby](#a-standby) |
| `kube-state-metrics` | `data/monitoring/targets/kube-state-metrics/*.yml` | kube-state-metrics in a [Kubernetes cluster](#kubernetes) |
| `kubelet`, `kubelet-resource` | `data/monitoring/targets/kubelet/*.yml` | The kubelet metrics proxy of that cluster, read by both jobs |
| `registry` | `data/monitoring/targets/registry/*.yml` | An [image registry](#the-image-registry) of your own |

Each file is a Prometheus [file service discovery](https://prometheus.io/docs/prometheus/latest/configuration/configuration/#file_sd_config)
list: groups of `targets` (`host:port`), each with optional `labels`. For a Ceph cluster, `data/monitoring/targets/ceph/cluster.yml`:

```yaml
# Every manager of the cluster: the standby ones answer with no series, so whichever is active is scraped.
- targets:
    - 10.66.0.2:9283
    - 10.66.0.3:9283
```

For node-exporter on another machine, `data/monitoring/targets/node/hosts.yml`:

```yaml
- targets:
    - 10.66.0.7:9100
  labels:
    host: build-server
```

These jobs are scraped every 15 seconds over plain HTTP, at `/metrics` (the two `kubelet` jobs [differ](#kubernetes)). Prometheus watches the files and applies a change
by itself, with no restart; a job with no file has no target, and nothing alerts. The files must be readable by any user
(`chmod 644`), because Prometheus runs as `nobody`.

**Keep the path private.** These endpoints have no password and no TLS, and node-exporter and Ceph's metrics describe the
machine in detail. Reach them over a private network, such as a [WireGuard](https://www.wireguard.com/) tunnel between
this host and the others, and never publish ports 9283 or 9100, or a cluster's metrics NodePorts, on the internet. The `prometheus` container reaches
whatever this host can route to. node-exporter on the other machine should listen on its private address
(`--web.listen-address=10.66.0.7:9100`).

##### A standby

A hot standby of this deployment's PostgreSQL is invisible to the stack's own `postgres-exporter`, which reads the
primary. Run a second [postgres-exporter](https://github.com/prometheus-community/postgres_exporter) beside the
standby and list it in `data/monitoring/targets/postgres-standby/standby.yml`:

```yaml
- targets:
    - 10.66.0.7:9187
  labels:
    host: standby-server
```

It signs in as `orbit_monitor`, which [`pg-monitor-role`](#monitoring) makes on the primary and which replicates to
the standby; its password is the one in the `pg-monitor-secret` volume. Start it with `--collector.stat_wal_receiver`,
which is off by default and which the WAL receiver alert and panels need. Publish it on a private address alone.
[`deploy/pg-standby/standby.yaml`](../deploy/pg-standby/standby.yaml) runs one such exporter beside a standby on
Kubernetes ([PostgreSQL standby](postgres-standby.md#monitoring-the-standby)).

It is a job of its own, not more targets of `postgres`: the standby serves the same `pg_*` series as the primary, and
every dashboard query and rule about the primary selects `job="postgres"`, so a standby never adds to the primary's
figures. A query of your own should name the job too. With a target listed, the `Orbit database` [dashboard](#grafana)
shows the standby and these [alerts](#alerts) watch it. Without one they have no data, which is treated as OK.

##### Ceph

Ceph's manager serves the metrics once its module is on, on port 9283 of the active manager:

```bash
ceph mgr module enable prometheus
```

With a target listed, the `Ceph` [dashboard](#grafana) shows the cluster and these [alerts](#alerts) watch it. Without one,
all of them have no data, which is treated as OK, so a deployment without Ceph never alerts. A busy cluster's manager can
miss a scrape, so the rules about the cluster read its last value of the past 5 minutes: a single miss does not restart
their wait, and an endpoint that stays away raises "Ceph metrics unreachable". Both are written for one
cluster: with several, the dashboard and the rules combine them.

##### Ceph-CSI

For k3s nodes that mount Ceph volumes with `mounter: rbd-nbd`. One `rbd-nbd` process in the plugin's container carries each
volume's I/O. When it dies, the kernel holds the volume's I/O for 300 seconds (`--reattach-timeout`) and then fails it,
while Kubernetes still shows the container ready and Ceph reports nothing.
[`ceph-csi-metrics`](../deploy/monitoring/ceph-csi/ceph-csi-metrics) runs on each such node and writes these every 15
seconds for node-exporter's textfile collector, each with the label `node`:

| Metric | Meaning |
| --- | --- |
| `orbit_rbd_nbd_devices_connected` | `/dev/nbd` devices that are connected |
| `orbit_rbd_nbd_devices_lost` | Those of them that no `rbd-nbd` process serves. The kernel keeps the first process's pid in `/sys/block/nbdN/pid` even after another one attached, so the volume's cookie is looked up as well |
| `orbit_ceph_csi_plugin_up` | 1 while the plugin answers the `liveness-prometheus` container's probe, one a minute (`csi_liveness`); 0 when it does not, or when that container does not answer |
| `orbit_ceph_csi_slow_call_seconds` | How long the longest CSI call that outlived its caller's deadline has been running; 0 with none |
| `orbit_ceph_csi_check_timestamp_seconds` | When these were written |

`csi_liveness` is read on the node because port 8080 listens on the node's LAN address alone, not on the WireGuard address
Prometheus uses. The slow call comes from the plugin's log, where `Slow GRPC call` is repeated every 30 seconds: no metric
has it, because the kubelet's own counts a call only once it has ended. The line starts after the caller's deadline, 2
minutes for the kubelet, so a call whose caller set none is not seen.

To install it on a node, as root, from this repository (Python 3.11 or newer):

```bash
install -m 755 deploy/monitoring/ceph-csi/ceph-csi-metrics /usr/local/sbin/
install -m 644 deploy/monitoring/ceph-csi/ceph-csi-metrics.service /etc/systemd/system/
printf 'NODE=%s\nLIVENESS_URL=%s\n' <Kubernetes node name> http://<node IP>:8080/metrics > /etc/default/ceph-csi-metrics
systemctl daemon-reload && systemctl enable --now ceph-csi-metrics
cat /var/lib/ceph-csi-metrics/ceph-csi.prom
```

Then add `--collector.textfile.directory=/var/lib/ceph-csi-metrics` to the node's node-exporter, beside any it has (the flag
can be repeated), and restart it. The node has to be a [`node-extra` target](#extra-targets).

**When "Ceph volume lost its rbd-nbd process" fires,** there are about 3 minutes left. On the node:

1. `ceph-csi-metrics --lost` lists each lost device and its cookie, which is the volume's CSI id.
2. If the `csi-rbdplugin` container is down, get it running: it attaches its volumes again as it starts. A `resize2fs` or
   `fsck` waiting on a lost volume can keep the old container from stopping.
3. If it is running, attach only the lost devices: `rbd-nbd attach --device /dev/nbdN <pool>/<image> --try-netlink
   --reattach-timeout=300 --io-timeout=0 --cookie=<cookie>`, in a privileged container on the node with the host's `/dev`
   and network, `/etc/ceph/ceph.conf` and a Ceph key. The dead process's own key file cannot be used, because the plugin
   deletes it once the volume is mapped. The image is `csi-vol-` and the last 36 characters of the cookie, unless its class
   sets another prefix; the PersistentVolume's `imageName` says which. Do not restart the plugin or delete its Pod: that
   disconnects every other volume on the node.

##### Kubernetes

A Kubernetes cluster that runs this deployment's [managed runners](#managed-runners) and sandboxes is watched through
two small components that run in it, in a namespace of their own, `orbit-monitoring`
([`deploy/monitoring/k8s/`](../deploy/monitoring/k8s/kube-state-metrics.yaml)):

```bash
kubectl apply -f deploy/monitoring/k8s/
```

| Component | Serves | NodePort |
| --- | --- | --- |
| [kube-state-metrics](https://github.com/kubernetes/kube-state-metrics) | What the API server knows of Pods, nodes, volume claims and ResourceQuotas: phases, restarts, conditions, quota used and hard. | 30808 |
| The kubelet metrics proxy | The kubelet's own figures: how full each mounted volume is (`kubelet_volume_stats_*`), and the CPU and memory of every container, Pod and the node. | 30910 |

Both are read-only. kube-state-metrics may list and watch those four kinds of object and nothing else: not Secrets or
ConfigMaps, which it reads by default. The kubelet answers its metrics only to a token allowed to get `nodes/metrics`;
rather than keep one on this host, the proxy adds its own, the ServiceAccount token the kubelet mounts into its Pod and
renews. It forwards `GET /metrics` and `GET /metrics/resource` to the kubelet of the node it runs on and answers 404
to everything else. So no Kubernetes credential is stored outside the cluster, and Prometheus needs none. The manifest
is written for one node and for a cluster whose CA signs the kubelet's certificate, as k3s does. Both images are
pinned by digest.

List the two NodePorts, at an address of the node this host can reach, in `data/monitoring/targets/kube-state-metrics/cluster.yml`:

```yaml
- targets:
    - 10.66.0.3:30808
  labels:
    cluster: runners
```

and `data/monitoring/targets/kubelet/cluster.yml`:

```yaml
- targets:
    - 10.66.0.3:30910
  labels:
    cluster: runners
```

Three jobs read them. `kube-state-metrics` is scraped like the other extra targets. `kubelet` asks the proxy for
`/metrics` once a minute, waiting up to 30 seconds for it, and keeps the `kubelet_volume_stats_*` series alone: the kubelet's answer is megabytes of its
own internals, and how full a volume is moves slowly. `kubelet-resource` asks the same target for `/metrics/resource`
every 15 seconds.

**Keep the NodePorts private.** They have no password and no TLS, and they name every Pod and volume of the cluster.
A NodePort listens on every address of a node unless kube-proxy is told otherwise: start it with
`--nodeport-addresses=<the node's private address>/32` (k3s: `kube-proxy-arg: ["nodeport-addresses=10.66.0.3/32"]` in
`/etc/rancher/k3s/config.yaml`), or close the two ports to everything but this host in the node's firewall.

With targets listed, the `Kubernetes` [dashboard](#grafana) shows the cluster and these [alerts](#alerts) watch it.
Without them, all of them have no data, which is treated as OK, so a deployment without Kubernetes never alerts. The
rules about state read the last value of the past few minutes, so one missed scrape does not restart their wait. "Pod restarting
repeatedly" looks only at namespaces whose name starts with `orbit-`, which Orbit's own are; the other rules look at
the whole cluster. The kubelet reports a volume only while a Pod mounts it, so the volume of a sleeping runner has no
figure and cannot alert.

##### The image registry

A deployment that [releases through a registry](configuration.md#images-and-the-two-stage-release) pushes to it and
pulls from it at every deploy. [registry:2](https://distribution.github.io/distribution/) serves Prometheus metrics
from its debug server, which is off until three environment variables turn it on:

```bash
REGISTRY_HTTP_DEBUG_ADDR=:5001
REGISTRY_HTTP_DEBUG_PROMETHEUS_ENABLED=true
REGISTRY_HTTP_DEBUG_PROMETHEUS_PATH=/metrics
```

[`deploy/registry/registry.yaml`](../deploy/registry/registry.yaml), which runs one on Kubernetes, sets them and
publishes the port as NodePort 30501. For a registry run with `docker run`, add the three with `-e` and publish the port
on a private address alone, such as `-p 10.66.0.7:5001:5001`. Either way the registry restarts to take them, so do it
while nothing builds or deploys. Then list the port in `data/monitoring/targets/registry/registry.yml`:

```yaml
- targets:
    - 10.66.0.3:30501
```

**Keep the port private.** The debug server has no password and serves more than `/metrics`: `/debug/health`,
`/debug/vars` and Go's profiler under `/debug/pprof/`. [Extra targets](#extra-targets) says how a NodePort is kept to
one address.

With a target listed, the Registry row of the `Edge` [dashboard](#grafana) shows requests by method and status, latency,
pushed and pulled manifests and the volume's space, and these [alerts](#alerts) watch it. Without one they have no data,
which is treated as OK. The space panels and the volume alert read the claim `orbit-registry/registry-data` of that
manifest from the [Kubernetes](#kubernetes) `kubelet` job, so they need that target too, and stay empty for a registry
that keeps its images elsewhere: there, "Disk over 85%" watches its disk once node-exporter on that machine is a
`node-extra` target.

A running Prometheus and Grafana keep the scrape jobs and alert rules they started with: after the first upgrade or
release with this job, run `docker compose up -d --wait --no-deps --force-recreate prometheus grafana` where
`monitoring` is on.

###### Hosted runner pins

The [registry prune CronJob](../deploy/registry/prune.yaml) reads the live hosted-runner profile on the
production host (10.66.0.4) before pruning. It keeps the manifests reachable from `runner.image`,
`runner.previousImage` and `runner.stableImage` in `orbit-cloud-runner`, and from `sandbox.baseImage` and
`sandbox.defaultImage.image` in `orbit-sandbox-base` and `orbit-sandbox`, including their tags. If the profile
cannot be read, it skips those three repositories and still prunes the others. Besides the profile, it keeps every
image of the registry that a Pod of the cluster names, by tag or digest: a hosted runner started on an older release
runs it after the profile has moved on. If it cannot list the cluster's Pods, it prunes nothing that run.

To enable that read, give a dedicated `orbit-registry-prune` SSH account on the production host the image pins
of `profile.json` and nothing else. The profile is readable only by root, so the account's forced command runs
[`deploy/registry/profile-pins`](../deploy/registry/profile-pins) as root through one sudoers rule. Install that
script as `/usr/local/bin/orbit-registry-runner-pins`, owned by root and not writable by the reader, with its
`PROFILE` set to the live profile's absolute path. Then:

```bash
useradd --system --create-home --shell /bin/sh orbit-registry-prune
echo 'orbit-registry-prune ALL=(root) NOPASSWD: /usr/local/bin/orbit-registry-runner-pins' \
  > /etc/sudoers.d/orbit-registry-prune && chmod 0440 /etc/sudoers.d/orbit-registry-prune && visudo -c
# ~orbit-registry-prune/.ssh and its authorized_keys owned by root, so the account cannot change them:
#   restrict,command="sudo -n /usr/local/bin/orbit-registry-runner-pins" ssh-ed25519 <public-key>
```

On the registry cluster, create the read-only credential mount from the dedicated private key and a
`known_hosts` file containing the independently verified SSH host key for 10.66.0.4.

```bash
kubectl -n orbit-registry create secret generic registry-prune-profile-reader \
  --from-file=id_ed25519=/path/to/dedicated/private-key \
  --from-file=known_hosts=/path/to/verified/known_hosts
```

The CronJob's image has the SSH client built in ([`prune-image/Dockerfile`](../deploy/registry/prune-image/Dockerfile)).
Use the dry run in `prune.yaml` before relying on pruning, and check that it logs `profile pins:` and not
`could not read the live profile pins`. No credential or profile content belongs in Git.

#### The backup metrics

`pgbackup` writes `./data/pg-archive/metrics/pgbackup.prom` on every poll, which is at least every 15 minutes, and
node-exporter serves it from that directory alone, mounted read-only; it does not see the rest of the archive. The
off-host mirror leaves that directory out.

| Metric | What it is |
| --- | --- |
| `orbit_backup_base_last_success_timestamp_seconds` | When the newest completed base backup was finished, in Unix seconds; 0 with none. |
| `orbit_backup_base_interval_seconds` | `ORBIT_BASE_BACKUP_INTERVAL`, so that a rule can say "older than its interval" without repeating the setting: `time() - orbit_backup_base_last_success_timestamp_seconds > orbit_backup_base_interval_seconds + 3600`. The hour covers the poll and the backup's own run time. |
| `orbit_backup_wal_archive_failures_total` | Failed WAL archive attempts, `pg_stat_archiver.failed_count`. Postgres retries a failed segment about once a minute, so it keeps climbing while archiving is broken. It restarts from 0 when Postgres's statistics are reset. |
| `orbit_backup_wal_archive_failing` | 1 while archiving is failing (its last failure is newer than its last success), the state the sidecar logs `ERROR: WAL archiving is failing` in. |
| `orbit_backup_mirror_failures_total{copy}` | Polls whose off-host copy failed since the sidecar started, by `copy`: `archive`, `files` and `bucket`. A mirror the sidecar refuses counts as failed. Always 0 with no `ORBIT_BACKUP_SYNC_TARGET`. |

The two WAL lines are left out of a poll that could not read `pg_stat_archiver`. node-exporter adds
`node_textfile_mtime_seconds{file="/textfile/pgbackup.prom"}`, the file's own time: if it stops moving, the sidecar
has stopped. The sidecar picks up a new `scripts/pg-backup.sh` only when its container is recreated, so after an
upgrade that changes it, check that the file exists.

**Reading it.** Prometheus is reached inside the project network only. Ask it from its own container:

```bash
docker compose exec prometheus wget -qO- 'http://127.0.0.1:9090/api/v1/targets?state=active' | head -c 2000
docker compose exec prometheus wget -qO- 'http://127.0.0.1:9090/api/v1/query?query=up'
```

**The apiserver's metrics listener.** Each apiserver serves its metrics to Prometheus on a listener of its own, port
9091 (`METRICS_INTERNAL_PORT`), beside its API. It answers `GET /metrics` with the same body as `GET /api/metrics`,
without a token, and refuses every other path with 404 and every other method with 405; no request on it reaches the
API. It binds every interface of the container, so Prometheus reaches it over the project network, and it is
published nowhere. It opens whether or not the profile is on, and it stops with the API when the apiserver stops.
`GET /api/metrics` through the web gateway is unchanged and still needs a bearer token.

It carries no token because nothing outside the project network can reach it. A [managed runner](#managed-runners)
runs on a network of its own, `orbit-cloud-runners`, and Docker keeps traffic between two bridge networks apart, with
or without `managed-runner-firewall`: from a network made the way the install makes that one, with no firewall rules,
a connection to the listener's port fails on the apiserver's address, on the project network's gateway address and on
the host's own address, while the same port answers from inside the project network. Two things would undo that:
attaching a managed runner, or any container you do not trust, to the project network, and running Docker with
`"iptables": false`, which turns off that separation. Do neither.

**postgres-exporter's role.** `pg-monitor-role` connects over the Postgres socket, as `pgbackup` does, and makes
`orbit_monitor`: a login role in `pg_monitor`, which reads PostgreSQL's statistics views and settings and none of the
application's tables, with no other right and a connection limit of 3, which the
[connection budget](#database-connections) counts. Its password is 64 random hex digits that `pg-monitor-role`
generates the first time and keeps in the `pg-monitor-secret` volume, which postgres-exporter reads it from. It is not
in `.env` or in any environment. Every run sets the role's rights and password again. To replace the password:

```bash
docker compose rm -sf postgres-exporter pg-monitor-role
docker volume rm "$(docker compose config --format json | jq -r .name)_pg-monitor-secret"
docker compose up -d --wait postgres-exporter
```

**The host's disks.** node-exporter reports every filesystem the host mounts, under the host's own mount point. The
one that holds `./data`, where the database, its archive and the attachments are, is the mount point `df` names:

```bash
df --output=target ./data | tail -1     # for example /, or /mnt/data
```

Its free space is `node_filesystem_avail_bytes{mountpoint="<that mount point>"}`. node-exporter runs in the project
network rather than the host's, so that its port is reached by Prometheus alone; its network counters are therefore its
own container's, not the host's. The host's `/` shows it the path of the Docker socket too, which it cannot open: it
runs as `nobody`, with every capability dropped, and the socket belongs to root and the `docker` group.

#### Grafana

Grafana shows what Prometheus collects, in fifteen dashboards that ship in the repository
(`deploy/monitoring/grafana/dashboards/`) and load by themselves. Prometheus and [Loki](#logs) are its data sources,
provisioned (`deploy/monitoring/grafana/provisioning/`); none of these can be changed or deleted from Grafana's UI. To change a dashboard,
edit its file: Grafana picks the change up within a minute. Those in `infrastructure/` (Ceph, Kubernetes, the database, the host and
the edge) are in Grafana's Infrastructure folder, and those in `orbit/` in its Orbit folder, with the alert rules. Which
directory goes in which folder is provisioning, which Grafana reads only as it starts:
`docker compose restart grafana` applies a change to it.

**It is never on the Orbit origin.** Grafana is published as `127.0.0.1:3030` (`GRAFANA_PORT`) and nowhere else, and
neither the web gateway nor `gateway/nginx.conf` has a location for it. That is on purpose: the web app keeps its login
token in the browser's `localStorage`, and a script served from the same origin can read it. Grafana can run scripts
of its own making (panels and plugins), so it must not share an origin with Orbit. Do not add a `location /grafana`
to either nginx configuration.

**Reach it** from the host itself at `http://127.0.0.1:3030`, or from your own machine through an SSH tunnel:

```bash
ssh -L 3030:127.0.0.1:3030 you@your-server      # then open http://localhost:3030
```

Or serve it from a hostname of its own, one that is not the Orbit origin (not a subdomain's path, not a route of it), with
a reverse proxy on the host that forwards to `127.0.0.1:3030`, and set `GRAFANA_ROOT_URL` in `.env` to that address.
Put your own authentication or an IP allow-list in front of it as well: Grafana's login is its only lock.

**Signing in.** The user is `admin`. The password is `GRAFANA_ADMIN_PASSWORD` in `.env`, which a fresh install
(`scripts/install-server.sh`) generates (32 hex digits), and the upgrade script adds where it turns `monitoring` on or `.env` lists it and has none; neither replaces one.
Without one the `grafana` container refuses to start, so it can never come up on Grafana's own default password.
Sign-up, creating organizations and anonymous access are off. Grafana stores the password in its database the first
time it starts, and changing the line later does not change it; to set a new one:

```bash
docker compose exec grafana grafana cli admin reset-admin-password "$GRAFANA_ADMIN_PASSWORD"
```

##### The dashboards

| Dashboard | What it answers |
| --- | --- |
| Orbit overview | Are the targets up; requests per second, 5xx ratio and p95 latency; the slowest routes; queued work; the fullest disk. |
| Orbit runners & sessions | Runners by state and the oldest heartbeat; sessions and tasks, queued and running; whether the gauges could be read. |
| Orbit database | PostgreSQL's connections, transactions, rows, cache hit ratio and size; the apiservers' transaction counters and p95 time; base backup age and WAL-archive failures; with a [standby](#a-standby) target, whether it is up, in recovery and streaming, the age of its last replayed transaction and the WAL it has not received. |
| Orbit host | CPU, memory, load, disk space and throughput of the host, and the exporter container's network; in its Machines row, whether each node-exporter target ([extra](#extra-targets) ones included) is up and when it was last scraped. |
| Edge | The web gateway: whether it is read, requests per second, answers by status class and the 5xx ratio, and its connections; NATS: connections, messages, slow consumers and memory; the database proxy: healthy servers, sessions, traffic and failures; the [image registry](#the-image-registry): whether it is read, requests by method and status, latency, space used and free, and pushed and pulled manifests. The NATS and proxy panels are empty without the [runner link](#runner-link) or the [database proxy](postgres-standby.md#database-proxy), the registry's without a registry target. |
| Ceph | Health and the active health checks; OSDs up and in; raw and per-pool usage and what each pool can still take; client throughput and operations; OSD apply and commit latency. Empty without a [ceph target](#ceph). |
| Kubernetes | Are the cluster's metrics targets up and its nodes Ready; Pods by phase and namespace; container restarts; how full each mounted volume claim is; each ResourceQuota against its limit; node conditions; CPU and memory by namespace. Empty without [Kubernetes targets](#kubernetes). |
| Orbit capacity | How full each limit is ([the capacity gauges](#capacity-metrics)): the managed runner pool by resource, the runners' storage pool and volumes, sandboxes by state and what they hold, the sandbox quota `sandbox-budget` (storage used against its hard limit over time), the volume claims held and the sandboxes queued for room, the files and Drive store against its quota, and the Drive accounts near or at their quota. A panel is empty where the deployment has no such limit. |
| Orbit Cloud runners | [Managed runners](#managed-runners) on Kubernetes: how many are awake and asleep; what the budget still admits; the CPU and memory they use against what they reserve, together and by runner; how full each awake runner's volume is, and the storage pool. Its budget panels are empty without managed runners, the others without [Kubernetes targets](#kubernetes). |
| Orbit sandboxes | Why a sandbox waits: every resource of the sandbox quota `sandbox-budget` against its hard limit, and what it still admits; sandboxes by state; the queue by cause, its oldest wait and how requests leave it; the sandbox Pods by node, with what each reserves. It shows reservations, not measured use. Empty without [Kubernetes targets](#kubernetes) or sandboxes. |
| Orbit Hosted apps | Which hosted apps run and are ready, their CPU, memory and volumes, their quota `service-budget`, and the edge that serves them. The apps' own traffic is not measured. Empty without [Kubernetes targets](#kubernetes). |
| Orbit Drive | The files and Drive store against its capacity; accounts near their quota; Drive requests by status, latency and route; the direct transfer probe; the object store's throughput, with a [ceph target](#ceph); the plugin that mounts Drive in cloud runners, with [Kubernetes targets](#kubernetes). |
| Orbit watches | How late [watches](watch-operations.md) are evaluated and delivered; watches and deliveries by state; dead letters by cause; evaluations, attempts, wakes, refusals and repairs an hour. |
| Orbit wiki | The wiki worker's heartbeat and the System model's state; the model queue; how long calls wait and run; calls by outcome and HTTP status; tokens. |
| Orbit runner link | Runners connected through the [runner link](#runner-link), disconnects, refused handshakes, round trips and request times; the event queue; heartbeats by answer; hints and NATS reconnects; the apiservers' background loops. The link's own panels are empty without the runner link. |

The runner, session, task and capacity gauges are read from the database by every apiserver, so their panels combine them with
`max`; counters and histograms that each apiserver keeps for its own requests are combined with `sum`. Query the
same way when you build a panel of your own.

Grafana's own data is in the `grafana-data` volume (a few MB). Its image is pinned like the others
(`ORBIT_GRAFANA_IMAGE`).

**Retention.** Prometheus keeps 15 days (`ORBIT_PROMETHEUS_RETENTION`) and never more than 4 GB on disk
(`ORBIT_PROMETHEUS_RETENTION_SIZE`), whichever comes first; the oldest data goes first. It lives in the
`prometheus-data` volume, in Docker's data root rather than in `./data`, and is not backed up.

#### Alerts

Grafana's own alerting watches the metrics and sends to your phone. There is no Alertmanager. Every rule, contact point
and routing choice is a file in `deploy/monitoring/grafana/provisioning/alerting/`, loaded when Grafana starts and not
editable from its UI; to change a threshold, edit `rules.yml` and restart `grafana`.

| Alert | Fires when | For |
| --- | --- | --- |
| Apiserver down | No apiserver target is up. Judged across all of them, so a two-stage handover, where `apiserver-next` runs beside `apiserver` and one or the other is briefly gone, does not fire it. | 2 min |
| High HTTP 5xx rate | More than 5% of the answers of the last 5 minutes were 5xx. | 5 min |
| High gateway 5xx rate | More than 5% of the lines of the web gateway's access log over the last 5 minutes were 5xx. It also counts the 502s and 504s the gateway answers itself, which no apiserver sees. Read from [Loki](#logs). | 5 min |
| NATS slow consumers | NATS dropped a client too slow to keep up, in the last 5 minutes. | at once |
| NATS has no client while runners are online | NATS has no connection at all, neither the apiserver's nor the link gateway's, while a runner is `online`. | 5 min |
| Database proxy backend down | HAProxy's `postgres` backend has no healthy server. | 2 min |
| Gateway, NATS or database proxy metrics unreachable | The `nginx`, `nats` or `db-proxy` target does not answer, or nginx-exporter cannot read the gateway. | 5 min |
| Internal gateway certificate expires within 14 days | The certificate of the web gateway's [internal TLS listener](../gateway/internal-listener/README.md) ends within 14 days, so its renewal has failed for two weeks. Quiet where the deployment has no such listener. | 1 h |
| High p95 latency | The p95 of the last 5 minutes is over 2.5 s. The merge routes, the provider key checks and the runners' Drive change feed, which hold a request open on purpose, are left out. | 10 min |
| Work queued with no runner online | Sessions are queued, no runner is `online`, and the gauges could be read. | 10 min |
| Disk over 85% | A filesystem on any monitored machine (tmpfs, overlay and the like left out) is over 85% full and has less than 50 GiB free, so a very large disk with room to spare does not alert. Each machine and mount point alerts on its own. | 5 min |
| Memory below 10% free | Less than 10% of a monitored machine's memory is available (`MemAvailable`, which counts cache that can be dropped). One alert for each machine. On a Kubernetes node, what runs outside Kubernetes should be in the kubelet's `systemReserved`, or the scheduler goes on placing Pods there. | 15 min |
| Memory below 5% free | The same, under 5%. Critical: with none left the kernel kills processes, whichever they are. | 5 min |
| Cluster database disk below 200 GiB free | A filesystem mounted at `/mnt/develop`, where the k3s server keeps its datastore ([K3s deployment](managed-runner-k3s-xfs-deployment.md)), has less than 200 GiB free. No machine with that mount means no data, which is OK. | 5 min |
| Cluster database backup missing or old | The newest checked backup of the k3s datastore ([K3s backup and restore](k3s-backup-restore.md)) is over 30 hours old, or a machine with a filesystem at `/mnt/develop` reports no such backup at all. Critical. No machine with that mount means no data, which is OK. | 15 min |
| Base backup older than its interval | The newest base backup is older than `ORBIT_BASE_BACKUP_INTERVAL` plus an hour. | 10 min |
| WAL archiving failing | `pg_stat_archiver`'s last failure is newer than its last success. | 5 min |
| Off-host backup mirror failing | A poll's off-host copy failed in the last hour. | at once |
| Postgres conflict spike | Conflict 503s plus PostgreSQL deadlocks exceed 0.1 per second. | 5 min |
| Machine down | A node-exporter target (job `node` or `node-extra`) does not answer. One alert for each target, naming its instance and `host` label. Critical. See [a machine that stops answering](#a-machine-that-stops-answering). | 3 min |
| Machine unreachable from several jobs | Every target at one address, whatever its job, does not answer, and there are at least two (`host:port`) there. One alert for each address. Critical. | 3 min |
| Managed runner pool over 80% | More than 80% of a resource of a managed runner pool is reserved: CPU, memory, temporary storage, runner slots, attachments, active users, or the storage pool (against usable less headroom). One alert for each resource, named in its summary. | 15 min |
| Managed runner pool over 95% | The same, over 95%. Critical: the next runners will wait for room. Neither rule watches a resource the profile sets no limit on: see "Managed runner queued for room over 10 minutes". | 15 min |
| Files and Drive store over 80% | The S3 store holds more than 80% of `ORBIT_DRIVE_STORE_QUOTA_BYTES`. | 15 min |
| Files and Drive store over 95% | The same, over 95%. Critical. | 15 min |
| Drive accounts at their quota | At least one account's Drive is at or over its quota, so its writes are refused. | 15 min |
| Postgres standby down | A configured [standby](#a-standby) exporter does not answer, or cannot reach its PostgreSQL. | 5 min |
| Postgres standby not in recovery | `pg_is_in_recovery()` is false on the standby: it was promoted, or started as a primary. | 1 min |
| Postgres standby replay lag | The newest replayed transaction is over 5 minutes old while the primary wrote more than 1 MiB of WAL in the last 5 minutes. A primary with no writes counts as no lag. | 2 min |
| Postgres standby not streaming | The standby has no WAL receiver in the `streaming` state. | 5 min |
| Ceph health ERR | The cluster reports `HEALTH_ERR`. | 5 min |
| Ceph health WARN | The cluster reports `HEALTH_WARN`. One alert for each active health check, named in its summary. | 15 min |
| Ceph OSD down or out | An OSD is down or out. | 5 min |
| Ceph pool over 80% | A pool is over 80% used. | 15 min |
| Ceph raw use over 80% | More than 80% of the cluster's raw capacity is used. | 15 min |
| Ceph metrics unreachable | A configured [ceph target](#ceph) does not answer. | 5 min |
| Ceph volume lost its rbd-nbd process | A connected `/dev/nbd` device on a [Ceph-CSI node](#ceph-csi) has no `rbd-nbd` process. Evaluated every 30 seconds, so the notification leaves within about 2 minutes of the loss; the volume's I/O fails after 5. Critical. | 30 s |
| Ceph-CSI plugin not answering | The node plugin fails its liveness probe, or the container that probes it does not answer. Critical. | 2 min |
| Ceph-CSI call running over 3 minutes | The node's plugin log says that a CSI call has been running for more than 180 seconds. Without `--feature-gates=SlowGRPCRestart=false` the plugin exits at 10 minutes and disconnects the node's volumes. Critical. | at once |
| Ceph-CSI check stopped | `ceph-csi-metrics` has not written for over 2 minutes, so the three alerts above are blind on that node. | 2 min |
| Pod restarting repeatedly | In a [Kubernetes](#kubernetes) namespace whose name starts with `orbit-`, a container restarted more than 3 times in 15 minutes, or is crash-looping: waiting in `CrashLoopBackOff`, or ended in error after a restart and not running again. One alert for each Pod. | 5 min |
| Pod stuck Pending | A Pod has not left `Pending`: it cannot be scheduled, pull its image or attach its volume. A managed runner no node has room for is left to the next rule. | 10 min |
| Managed runner queued for room over 10 minutes | The Kubernetes scheduler finds no node for a managed runner's Pod. It starts by itself once room frees up. One alert for each runner. | 10 min |
| Pod failed | A Pod is in the `Failed` phase. It fires until the Pod is deleted. | 5 min |
| Volume claim over 85% | A mounted PersistentVolumeClaim is over 85% full and has less than 10 GiB free. | 5 min |
| ResourceQuota over 90% | More than 90% of a resource of a ResourceQuota is used. One alert for each resource. The volume storage of `sandbox-budget` is left out: when it is full, Orbit deletes the sandboxes stopped the longest to make room, which the next two rules watch. | 15 min |
| Stopped sandboxes deleted within 7 days | `orbit_sandbox_recycled_youngest_age_seconds` is under 7 days: in the last 24 hours a sandbox stopped for less than that was deleted to make room. Raise `requests.storage` of the ResourceQuota `sandbox-budget` (namespace `orbit-cloud-sandboxes`). The volumes are thin Ceph RBD images, so a quota can promise more than Ceph holds: read it beside "Ceph pool over 80%" first. | 5 min |
| Stopped sandboxes deleted within 3 days | The same, under 3 days. Critical. | 5 min |
| Sandboxes queued for room over 10 minutes | `orbit_sandbox_queue_oldest_wait_seconds` is over 600: a sandbox create or wake has waited for room for more than 10 minutes. The capacity dashboard's queue panels say how many wait and why. | 1 min |
| Sandboxes queued for room over 60 minutes | The same, over 3600. Critical. | 1 min |
| More than 10 sandboxes queued for room | `orbit_sandbox_queue_length` over all causes is over 10. | 15 min |
| Kubernetes node not ready or under pressure | A node is not `Ready`, or reports `MemoryPressure` or `DiskPressure`. | 5 min |
| Kubernetes metrics unreachable | A configured kube-state-metrics or kubelet target does not answer. | 5 min |
| Image registry metrics unreachable | A configured [registry target](#the-image-registry) does not answer. | 5 min |
| High image registry 5xx rate | More than 5% of the registry's answers of the last 5 minutes were 5xx, its `/v2/` check not counted. | 10 min |
| Image pushes or pulls failing | More than 5 failed requests in the last 15 minutes: for pushes any 4xx or 5xx answer to an upload, for pulls a 5xx answer to reading a blob or a manifest. One alert for each of the two. | 5 min |
| Image registry volume over 85% | The claim `orbit-registry/registry-data` is over 85% full and has less than 20 GiB free. | 5 min |
| Watchdog | Always. See [the Watchdog](#the-watchdog). | |

The NATS, database proxy and gateway rules treat no data as OK too, so a deployment without the runner link or
`deploy/db-proxy.yml` never raises theirs. A NATS or `db-proxy` container that is stopped rather than failing leaves no
target, since its name no longer resolves: `docker compose ps` shows it, and a stopped `db-proxy` also fails the
apiserver's own checks.

The standby, Ceph, Ceph-CSI, registry and capacity rules treat no data as OK, so a deployment with no such target never raises them: with no
standby, ceph or registry target, managed runners off, or no store quota set, their gauges are not served and the rule stays quiet. No
rule compares `orbit_sandbox_reserved` with a total, because Orbit does not know it; "ResourceQuota over 90%" reads the
ResourceQuota `sandbox-budget` from kube-state-metrics instead, and with no such quota it stays quiet. It leaves out that quota's
volume storage, which is full in normal use.

A rule that cannot read Prometheus raises a "DatasourceError" alert of its own, so a broken Prometheus is not silent.

<a id="a-machine-that-stops-answering"></a>**A machine that stops answering.** "Machine down" says that one machine's
node-exporter is silent, which a stopped exporter does too. "Machine unreachable from several jobs" says that nothing at
its address answers: it takes the part of `instance` before the port, so on a node that runs node-exporter,
kube-state-metrics and the kubelet metrics proxy it needs all of their jobs down. The machine or the network path to it
is then gone. It needs at least two `host:port` pairs at the address; `kubelet` and `kubelet-resource` share one, and a
machine with a single target has "Machine down" or its job's own rule. List each machine under one address in every
target file, either its IP or one name, or the two count as two machines. With no target of your own, every target
of the stack's has a name to itself, so the second rule has nothing to combine, and both treat no data as OK. The
machine Orbit runs on cannot report its own death: that is what the [Watchdog](#the-watchdog) is for.

Alerts about a target that does not answer (these two, "Ceph metrics unreachable", "Postgres standby down",
"Kubernetes metrics unreachable" and "Image registry metrics unreachable") carry an `address` label, and `policies.yml` groups them by it rather than by alert
name, for the Orbit app and for `ORBIT_ALERT_CONTACT` alike. So a machine that dies sends one notification, titled
`[FIRING:n] Machine <address>`, with a line for each alert. The price is time: the first notification of a group waits
3 min 30 s after its first alert, for the 5-minute rules to join it, so a dead machine reaches your phone about 7 to 8
minutes after it stops, and so does a single exporter's "Machine down". An alert that comes later still, such as the
once-a-minute `kubelet` job's on a slow round, follows in an update of the same group up to 5 minutes after the first.
The gateway, NATS and database proxy rule keeps its own grouping: those exporters are containers of this stack, not
machines, and if this host dies Grafana dies with it.

**Where alerts go.** Set these in `.env`, then `docker compose up -d grafana`:

| Variable | Meaning |
| --- | --- |
| `ORBIT_ALERT_CONTACT` | `orbit-ntfy` (the default), `orbit-email` or `orbit-webhook`. |
| `ORBIT_NTFY_SERVER` | The ntfy server; `https://ntfy.sh` by default. |
| `ORBIT_NTFY_TOPIC` | The topic your phone subscribes to. With none, ntfy refuses every alert and Grafana's contact point shows the error. |
| `ORBIT_ALERT_EMAIL` | `orbit-email`: the addresses, separated by `;`. Also set `GF_SMTP_ENABLED=true`, `GF_SMTP_HOST`, `GF_SMTP_USER`, `GF_SMTP_PASSWORD` and `GF_SMTP_FROM_ADDRESS`. |
| `ORBIT_ALERT_WEBHOOK_URL` | `orbit-webhook`: Grafana POSTs its standard webhook JSON here. |
| `ORBIT_NOTIFY_TOKEN` | Also push every alert but the Watchdog to your Orbit app. See [the Orbit app](#alerts-in-the-orbit-app). |

**ntfy, the default.** Install the ntfy app on your phone, subscribe to a topic name, and put the same name in
`ORBIT_NTFY_TOPIC`. Pick a long random one (`openssl rand -hex 16`): on the public `ntfy.sh` service the topic is the
only secret, and anyone who knows it can read your alerts and send you fake ones. The service also sees the alert text
(the alert's name and summary, with the addresses and `host` labels they name, and a mount point for a disk alert); nothing else leaves the host. To keep alerts off a
public service, run your own ntfy server and set `ORBIT_NTFY_SERVER` to it, or choose email or a webhook.

<a id="alerts-in-the-orbit-app"></a>**Alerts in the Orbit app.** Grafana can also push each alert to the Orbit app on your
iPhone or Android phone, through the "Orbit app" contact point (`orbit-app`). It calls this server's
[`POST /api/notify`](api-reference.md#sending-a-notification) over the project's own network, at
`http://orbit-apiservers:3000`, never through the public origin, and Orbit pushes the alert to the devices signed in to
the account that owns the token. To turn it on:

1. Sign in to Orbit as the account whose phone should ring, open Settings → Access tokens → New token, name it (for
   example "Grafana alerts"), choose Custom, untick every Read box, tick Notifications: Send, and create it. The token
   can send notifications to that account's apps and do nothing else.
2. Put it in `.env` as `ORBIT_NOTIFY_TOKEN=orbit_pat_…`, then `docker compose up -d grafana`.

Every alert but the Watchdog then goes to the Orbit app as well as to `ORBIT_ALERT_CONTACT`; firing alerts are sent at
high priority, resolved ones at normal. ntfy (or email, or the webhook) keeps receiving all of them, and has to: when the
apiserver is down there is nothing to send the push, so "Apiserver down" reaches you only there. With
`ORBIT_NOTIFY_TOKEN` empty, the route to the Orbit app matches nothing and alerts go to `ORBIT_ALERT_CONTACT` alone.

Orbit pushes only with this server's own Apple and Firebase keys (`APNS_*`, `FCM_*`, see
[configuration](configuration.md)). A server without them still accepts the call and answers
`{"delivered": false, "reason": "PUSH_NOT_CONFIGURED"}`: Grafana counts that as sent, nothing reaches the phone, and the
alert still goes to ntfy. `NO_DEVICES` means no Orbit app is signed in to the token's account. A token may send 20
notifications a minute, far more than Grafana sends; revoking it in Settings → Access tokens stops the pushes at once.

<a id="the-watchdog"></a>**The Watchdog.** The Watchdog is an alert that always fires. Grafana sends it to `ORBIT_ALERT_HEARTBEAT_URL` once a minute (a ping every 60 seconds, give or take a second), as
a POST with the webhook JSON. It reads no data source, so it stops only when Grafana, or the host, stops. Give the URL
of a dead-man's-switch service (healthchecks.io, Uptime Kuma's push monitor, Better Stack and the like) and let it
alert you when the pings stop; set its period to 1 minute and its grace to 3 to 5 minutes. With no URL the heartbeat goes to Prometheus on this host, and nothing leaves it.

**A whole-host outage cannot alert from the host.** If the machine, its network or Docker is down, Grafana is down with
it and sends nothing, so none of the alerts above can reach you. The only way to hear of it is the off-host Watchdog
check: the heartbeat service notices the silence. Without `ORBIT_ALERT_HEARTBEAT_URL` pointing at one, a dead host is silent.

**Turn it off.** Remove `monitoring` from `COMPOSE_PROFILES` in `.env` (the last `COMPOSE_PROFILES` line is the one
Compose takes), and keep the `ORBIT_MONITORING` line: it is the record that makes a later upgrade leave monitoring off.
Then stop and remove its containers. The apiserver's listener stays open, reached by nothing. The volumes stay until you remove them:

```bash
docker compose --profile monitoring rm -sf grafana prometheus node-exporter postgres-exporter nginx-exporter nats-exporter pg-monitor-role loki alloy
docker volume rm "$(docker compose config --format json | jq -r .name)_prometheus-data"   # only to drop the history
docker volume rm "$(docker compose config --format json | jq -r .name)_loki-data"         # only to drop the logs
```

#### Logs

Loki keeps the container logs of this Compose project, and Grafana searches them (**Explore**, data source **Loki**).
`docker compose logs` and `docker logs` read the same lines as before, from Docker's own files.

**What is collected.** Alloy reads Docker's json-file logs from `/var/lib/docker/containers`, mounted read-only. It
has no Docker socket, so it cannot ask Docker which container is which. Every 5 seconds it reads each container's
`config.v2.json` in that directory instead and keeps a container only when Compose's `com.docker.compose.project`
label names this project. It leaves out any container with an `orbit.managed-runner.*` label, which the Docker channel
puts on every [managed runner](#managed-runners) it makes, even when another label matches. A runner's log file, or
another project's on the same host, is therefore never opened, and nothing of a runner's reaches Loki. The list it
writes is in `deploy/monitoring/alloy/log-targets.sh`, the pipeline in `deploy/monitoring/alloy/config.alloy`. Lines a
container wrote more than an hour before Alloy read them are dropped, so that its first start sends no backlog. Docker
in another data root than `/var/lib/docker` needs that mount changed.

**Labels.** Every stream has `service` (the Compose service: `apiserver`, `gateway`, `postgres`…), `container` and
`stream` (`stdout` or `stderr`); an apiserver's also has `level` (`log`, `warn`, `error`…). The request id is not a
label, since there is one per request: it is carried as structured metadata named `request_id`.

**The request id.** The web gateway makes a 32-hex-digit id for every request (nginx's `$request_id`), writes it as
the last field of its access-log line and sends it to the apiserver as `X-Request-Id`, replacing any header of that
name a client sent. The apiserver writes its log as one JSON object a line (`ORBIT_LOG_FORMAT=json`, which Compose
sets), with `level`, `timestamp` (Unix milliseconds), `message` and `context`, a `stack` for an error, and
`requestId` on each line written while it served that request. The apiserver writes lines for few requests: slow
ones, failures and the events it logs anyway. One request's gateway line and apiserver lines are found together with:

```logql
{service=~"gateway|apiserver.*"} | request_id="3f1c9a0b5d7e4f2a8c6b1d0e9f8a7b6c"
```

And, for instance, an apiserver's errors: `{service=~"apiserver.*", level="error"}`.

**Reading logs with grep.** Each apiserver message is the text it always was, inside the JSON line, so every
`docker compose logs apiserver | grep …` in these docs matches as before. A line that is not JSON, such as the
migration's at boot, is written as it was. Set `ORBIT_LOG_FORMAT=text` in `.env` and recreate the apiserver to get
Nest's text lines back; their messages carry no request id.

**Who can read them.** The logs hold what the containers print: the web gateway's access log has every client's
address, user agent and request line (a query's `access_token` is removed first, as before), and the apiserver's lines
name ids of accounts, sessions and runners, and error messages. They are not credentials, but they are not public.

- Anyone signed in to Grafana with a role that can query a data source, which is `admin` unless you add users. Give
  others Grafana access only as you would give them the host's `docker logs`.
- Anyone who can run `docker` on the host, as before: root and the `docker` group.
- Any container on this project's network can query Loki, which has no login and publishes no port. Do not attach a
  container you do not trust to that network.

Alloy runs as root, which reading `/var/lib/docker/containers` takes, with every capability dropped. That directory
also holds each container's settings, environment included, so treat Alloy as you treat Docker itself.

**Retention.** Loki keeps 7 days (`ORBIT_LOKI_RETENTION`, in hours: `168h`) in the `loki-data` volume, in Docker's
data root rather than in `./data`, and it is not backed up. Its compactor deletes older lines every 10 minutes, at
most two hours after they expire. Alloy keeps where it has read each file to in the `alloy-data` volume. Loki has no
size limit, so its disk use grows with traffic until lines start to expire. It does stop at a full disk: while the disk
its volume is on is more than 90% full, Loki refuses every line (it logs `disk usage exceeded threshold`, and Alloy
logs pushes answered `500 … Ingester is shutting down`). Logs therefore never take the last tenth of the disk that
`./data` and the database usually share; what arrives meanwhile is lost to Loki, and stays in `docker logs`. Free
space and it accepts lines again by itself.

**When disk is tight,** shorten the retention: set `ORBIT_LOKI_RETENTION` in `.env` to fewer hours (`72h` keeps 3 days, `24h` one),
then `docker compose up -d loki`. The compactor deletes the older lines within two hours. Prometheus has its own
setting: lower `ORBIT_PROMETHEUS_RETENTION_SIZE`.

**Check it.** Both stay inside the project network. Ask from Grafana's container:

```bash
docker compose exec grafana wget -qO- 'http://loki:3100/loki/api/v1/labels'
docker compose exec grafana wget -qO- 'http://loki:3100/loki/api/v1/label/service/values'
```

## Google sign-in

People can sign in with their Google account as well as with their email and password, on the web and in
the iOS, macOS and Android apps. It is off until an administrator sets it up, and while it is off no login page
offers it. Orbit uses one Google OAuth client of the **Web application** type for the web and the apps. It asks
Google only for `openid`, `email` and `profile`, and keeps no Google token.

The settings live in the database, not in `.env`: an administrator enters them in the web UI, and they apply
from the next request without a restart. What the deployment itself must provide:

- `PUBLIC_ORIGIN` set to the address people open Orbit at. Google sends the browser back to
  `${PUBLIC_ORIGIN}/api/auth/google/callback`, the redirect URI, which must equal the one registered with Google
  character for character.
- An address Google accepts in a redirect URI: `https`, on a domain name whose top-level domain is a public one.
  Google refuses raw IP addresses and private names such as `.local`. The one exception is `http://localhost`
  (see [Limits](#limits)). Orbit need not be reachable from the internet: Google sends the browser to the
  redirect URI and never calls it itself.
- Outbound HTTPS from the apiserver to `oauth2.googleapis.com`, and from people's browsers to
  `accounts.google.com`.

### Set it up

1. In Orbit, sign in as an administrator and open **Admin → Sign-in** (Admin is in the account menu). Copy the
   **Authorized redirect URI** it shows: `https://orbit.example.com/api/auth/google/callback` for
   `PUBLIC_ORIGIN="https://orbit.example.com"`. If it shows another origin, correct `PUBLIC_ORIGIN` first
   (see [Configure the deployment](#1-configure-the-deployment)).
2. In the [Google Cloud console](https://console.cloud.google.com/), select or create a project and open
   **Google Auth Platform**. A project that has not used it yet asks you to **Get started**: an app name (for
   example, Orbit), a support email, the audience and a contact email. Then:
   - **Audience**: **External** lets any Google account sign in. **Internal** admits only the accounts of your
     Google Workspace organization, and is offered only to a project in that organization.
   - **Branding**: under **Authorized domains**, add the domain of your deployment (`example.com` for
     `orbit.example.com`).
   - **Data access**: nothing to add. Orbit asks only for the basic sign-in scopes.
   - **Clients → Create client**: application type **Web application**. Under **Authorized redirect URIs**, add
     the URI from step 1. Leave **Authorized JavaScript origins** empty.
   - Copy the **Client ID** and the **Client secret** from the dialog that follows. Google shows the secret only
     there. If you lose it, add a new secret to the client and enter that one in Orbit.
3. Back in **Admin → Sign-in**, paste the **Client ID** and **Client secret**, switch on **Allow signing in with
   Google**, choose **Who can sign in with Google** (below), and **Save**. The badge beside **Google sign-in**
   turns to **On**: Google sign-in is on only while it is switched on, both the client ID and the secret are
   saved, and the saved secret can still be read with the deployment's `PROVIDER_SECRET_KEY`.
4. In a private window, open the login page: it now offers **Continue with Google**.

The client secret is encrypted with `PROVIDER_SECRET_KEY` and never shown again. Leave the field empty to keep
the saved secret, or paste a new one to replace it. After `PROVIDER_SECRET_KEY` changes, the saved secret can no
longer be read: **Admin → Sign-in** says the saved client secret cannot be decrypted, the badge reads **Off**
while the switch stays on, and no Google sign-in works until the secret is entered again.

### Who can sign in with Google

- **Existing accounts only**, the default, signs in people who already have an Orbit account. A Google account
  with none is refused, and its owner is told to ask an administrator. To let someone in, create their account
  in **Admin → Users** with the email address of their Google account. **Google sign-in only**, offered there
  while Google sign-in is on, creates the account without a password.
- **Anyone with a Google account** opens sign-up. A Google account with no Orbit account gets one at its first
  sign-in: a member with no password, named after its Google profile. The login page adds "New to Orbit?
  Continue with Google to create an account."

A Google account is known by Google's own account ID, not by its email address. Its first sign-in links it to
the Orbit account with the same email address (capitalization aside), but only when Google vouches for that
address: a Gmail address, or an account of a Google Workspace organization. Anyone else is told to sign in with
their password and connect Google on their **Profile** page (**Sign-in methods → Connect Google**). Give such
people a password, not **Google sign-in only**: an account without a password, whose address Google does not
vouch for, has no way in.

Switching back to **Existing accounts only** stops sign-ups at once. Accounts already created keep working.

Open sign-up turns a deployment built for one trusted team into one that strangers can join. Nobody approves
a sign-up and no confirmation email is sent; Google's verified email address is the only check. Before you
open it:

- A new member sees only their own runners, workspaces and tasks, and uses a provider pool only once its owner
  adds them. A model provider an administrator added for everyone (one with no owner, made through
  `/api/admin/providers`) runs administrators' sessions only. A session on a model provider hands the
  provider's API key to the runner it runs on, which a member registers themselves, so members are not
  offered these providers. A member who names one, or whose session, task or agent was already on one, is
  told it is available to admins only. To share an OpenAI API key with members, put it in a shared Codex pool
  and add them: their sessions reach the key through the control plane's pool gateway, and it never reaches
  their runners. No other kind of key can be shared with members.
- Nothing limits how many accounts sign up, or what each one stores or runs.
- To keep someone out, disable their account: **Admin → Users → Disable**. They are signed out everywhere and
  can no longer sign in, with their password or with Google, and their personal access tokens, runners and service
  tokens are refused, all within 30 seconds. A provider pool they own stops with them: within the same 30 seconds
  it serves nobody's sessions, on any of its API keys or ChatGPT accounts, including keys other people put in it.
  An API key or ChatGPT account they put in someone else's pool stops serving that pool, while its other keys and
  accounts carry on. A session refused this way is told whose account is disabled. Their Google account cannot
  sign up again: it stays linked to the disabled account. Nothing they own is deleted. **Enable** lets them back
  in: they sign in again, their personal access tokens and runners work as before, and their pools, keys and
  ChatGPT accounts serve again. You cannot disable your own account or the last
  administrator. Disable rather than delete: deleting an account still fails while it owns runners, workspaces or
  tasks.
- **Admin → Users** shows how each account signs in, when it was created and when it last used Orbit (in one of
  the apps or with an access token), so unexpected sign-ups and accounts nobody uses any more stand out. Search
  finds an account by name or email.

### Testing and publishing the Google app

A new External app starts in **Testing**, where Google normally admits only up to 100 listed test users. Google
[exempts](https://support.google.com/cloud/answer/15549945) apps that ask only for the basic sign-in scopes, as
Orbit does: any Google account can already sign in while the app is in Testing, without a warning screen. Do not
rely on the test-user list to decide who uses Orbit; the setting above decides that.

Publish the app (**Audience → Publish app**) before it serves people outside your team. Google requires an
External app in production to give home page and privacy policy links (**Branding → App domain**). It shows the
app's name and logo on its sign-in screen only once it has verified your brand, the ownership of your domains
included (**Branding → Verify branding**); until then it shows your domain. The basic sign-in scopes need no
other review.

### Limits

- For a trial on one machine, Google accepts `http://localhost`. Keep the default
  `PUBLIC_ORIGIN="http://localhost:2086"`, register `http://localhost:2086/api/auth/google/callback`, and open
  Orbit at exactly that address, through an SSH tunnel (`ssh -L 2086:localhost:2086 <host>`) when it runs on
  another machine.
- Open Orbit at the `PUBLIC_ORIGIN` address, in browsers and in the apps' server setting. A sign-in started at
  another address, such as an IP address or another host name, fails when Google sends the browser back to
  `PUBLIC_ORIGIN`: "That Google sign-in expired or was finished in a different browser."
- The web login page starts a Google sign-in only over HTTPS or on `localhost`.
- People whose network cannot reach Google keep signing in with their password, which stays available. The first
  administrator is always created at `/setup` with a password; Google sign-in refuses everyone until then.
- Signing out of Google, or losing the Google account, does not sign anyone out of Orbit: an Orbit session
  lasts as long as its refresh token, up to 30 days after last use.
- One client address may start 30 Google sign-ins a minute, and complete 30. The address is the one the
  gateway sees: behind a reverse proxy, the proxy's, so everybody shares that budget.

### Troubleshooting

| Symptom | Likely cause |
| --- | --- |
| Google shows `Error 400: redirect_uri_mismatch` | The redirect URI registered on the client differs from the one **Admin → Sign-in** shows. |
| Google shows `Error 401: invalid_client` | The client ID is wrong. |
| Google shows `Error 401: deleted_client` | The client was deleted. Google deletes clients unused for six months; a deleted client can be restored within 30 days. |
| "Orbit couldn't confirm your sign-in with Google" | The apiserver log says why (below): most often a wrong client secret. |
| "That Google sign-in expired or was finished in a different browser" | The sign-in started at an address other than `PUBLIC_ORIGIN`, took more than ten minutes, or the browser blocked its cookie. |
| "Google sign-in is turned off on this Orbit server" | The switch is off, or the client ID or the secret is not saved. |
| **Admin → Sign-in** warns that the saved client secret cannot be decrypted; the badge reads **Off** while the switch is on | `PROVIDER_SECRET_KEY` changed since the secret was saved. Enter the client secret again under **Admin → Sign-in**. Until then Google sign-in fails. |
| "This Orbit account is disabled. Ask an administrator to enable it again." | An administrator disabled the account. **Admin → Users → Enable** lets it back in. |

The apiserver logs why a sign-in failed after Google sent the browser back, under `GoogleSignIn`
(`docker compose logs apiserver | grep GoogleSignIn`). The lines carry Google's error code at most, nothing else
of the request:

- `Google's token endpoint refused the code: 401 invalid_client`: Google does not accept the client ID and
  secret together, most often because the secret is wrong or was replaced in the Google console.
- `Google's token endpoint could not be reached`: the apiserver has no route to `oauth2.googleapis.com`.
- `the saved Google client secret cannot be decrypted; an administrator must enter it again`: `PROVIDER_SECRET_KEY`
  changed since the secret was saved. **Admin → Sign-in** reports it too, and asks for the secret again.
- `refused Google's ID token: its … claim did not pass`: the ID token Google returned does not fit this
  sign-in. The claim it names says how: `aud` names another client, and `exp` an expired token, which points
  at the apiserver's clock.

## Configure outgoing email

Orbit can send one email: a welcome email to each new account, through [Resend](https://resend.com). It is
off until an administrator sets it up. Like Google sign-in, the settings live in the database, not in `.env`,
and apply from the next request without a restart. The deployment itself must provide:

- `PUBLIC_ORIGIN`, the address people open Orbit at: the email's **Open Orbit** button and its links point there.
- `PROVIDER_SECRET_KEY`, which encrypts the saved Resend API key.
- Outbound HTTPS from the apiserver to `api.resend.com`.

### Set up Resend

1. Create an account at [resend.com](https://resend.com).
2. In Resend, open **Domains → Add Domain** and add the domain you will send from, for example `example.com`.
   Add the DNS records Resend lists (SPF, DKIM and, if offered, the return-path record) at your DNS provider,
   then press **Verify DNS Records**. Wait until the domain reads **Verified**; until then Resend refuses every
   send from it with `403 The example.com domain is not verified`.
3. In Resend, open **API Keys → Create API Key**. **Sending access** is enough; you can limit it to the domain
   from step 2. Copy the key (it starts with `re_`). Resend shows it only once.
4. In Orbit, sign in as an administrator and open **Admin → Email** (Admin is in the account menu). Paste the key
   under **Resend API key**, fill in **From** with an address on the verified domain, such as
   `Orbit <orbit@example.com>`, and switch on **Send email from this deployment**. **Reply-To** is optional:
   left empty, replies go to the first administrator's address. **Send a welcome email to new accounts** is on
   by default. Press **Save**. The badge beside **Outgoing email** turns to **On**.
5. Press **Send test email**. Orbit sends a short email to your own address and shows what Resend answered:
   the email's id, or the HTTP status and Resend's message.

### What gets sent

- Every account created after the setting is on gets one welcome email: a Google sign-up, and an account an
  administrator creates in **Admin → Users**. It says which address and deployment the account is on, how to
  sign in (with Google, or with the password the administrator gave them), and how to get started. It never
  contains a password, a token or a sign-in link. The first administrator created at `/setup` gets none.
- Accounts that existed before email was set up get none, and neither do accounts created while it was off or
  while the welcome toggle was off. An administrator can send one by hand: **Send welcome email** in the
  account's ⋯ menu in **Admin → Users**.
- A failed send is tried again after 1 minute, 10 minutes and 1 hour. After the fourth failure it is marked
  failed, and **Admin → Users** shows **Welcome email failed** under the account's status (hover for Resend's
  error), with **Send welcome email** in its menu. A `422` from Resend (an address it will not send to) is
  marked failed at once. **Admin → Email** shows how many were sent and failed in the last 7 days.
- Each send carries an `Idempotency-Key`, so Resend does not deliver an email twice when the apiserver
  restarts in the middle of a send. Several apiservers never send the same email twice.

The API key is encrypted with `PROVIDER_SECRET_KEY` and never shown again. Leave the field empty to keep the
saved key, or paste a new one to replace it. After `PROVIDER_SECRET_KEY` changes, the saved key can no longer be
read: **Admin → Email** asks for it again, and sending pauses (nothing is lost or counted as failed) until it is
pasted again.

### Email troubleshooting

| Symptom | Likely cause |
| --- | --- |
| Send test email: `Resend answered 403 — The example.com domain is not verified` | The From domain is not verified in Resend yet (step 2), or From uses another domain. |
| Send test email: `Resend answered 401 — API key is invalid` | The key was deleted or mistyped. Create a new one and paste it. |
| Send test email: `Resend answered 403 — You can only send testing emails to your own email address` | No domain is verified, and the account still sends from Resend's test domain. Verify a domain and use it in From. |
| The badge reads **Off** | The switch is off, or the API key or From is missing. The card says which. |
| Users show **Welcome email failed** | Hover the line for Resend's error. Fix the cause, then use **Send welcome email** in the account's menu. |

The apiserver logs a `401` or `403` from Resend under `EmailOutbox`
(`docker compose logs apiserver | grep EmailOutbox`). The line names the account's id and Resend's message,
never the key.

## Drive

Drive is the drive every account keeps files in, which its agents read and write with the drive tools. A
self-deployed server has it **off** until you turn it on:

```sh
# in .env
ORBIT_DRIVE_ENABLED=true
```

then `docker compose up -d apiserver`. Turning it off again hides it: the drive's routes answer
`404 DOCUMENTS_DISABLED`, share links to drive files stop opening, the clients show no Drive entry and new
sessions are started without the drive tools. What the drive holds stays on disk and in the database, and is all
there again when you turn it back on.

**Renamed settings.** While the drive was called Documents its settings were `ORBIT_DOCUMENTS_*`, and before that
`ORBIT_FILES_*`. Every `ORBIT_DRIVE_*` setting (the switch, the bucket and key pair, the quotas, the files directory, the
mount credential) reads the older names, newest first, whenever it is unset or empty, and Compose, the backup sidecar
and the mount daemon do the same, so an `.env` written under either old name keeps working through an upgrade with no
edit. Rename the lines when it suits you. If a new and an older name are both set, the new one wins.

A fresh install writes `ORBIT_DRIVE_ENABLED=false`, and an upgrade never writes the line: a deployment that
predates the switch has Drive off after its upgrade, with what its drive held kept, until you set it to `true`.

## Billing

A self-hosted server has no billing: any signed-in person can create a team, and its members count as its seats until
an administrator or one of its owners sets a number. A server that sells plans can require that an administrator starts
each one. It is **off** until you turn it on:

```sh
# in .env
ORBIT_BILLING_ENABLED=true
```

then `docker compose up -d apiserver`. With it on:

- A team whose plan has not started has no core-hours, running sandboxes, hosted services, Cloud Machines or default
  Drive space. A Drive quota that an administrator gave it still applies. Creating the team, inviting people and using
  its own runners work as before.
- What a team waits for or is refused says that its plan has not started, or that it has ended, and that an administrator
  must start one.
- Only an administrator sets a plan, seats or a spend cap. A team owner who tries is answered `403 BILLING_ADMIN_ONLY`.
- Every account has the limits of its plan, a person without one those of Free: 10 core-hours in a UTC calendar month and
  2 cores at once. What the limits do is set by `ORBIT_BILLING_LIMITS`, below.
- A person on Free whom an administrator gave an amount can use more than the 10 core-hours: the balance pays for the
  rest. They still run 2 cores at once at most. A team needs a started plan before its balance pays for anything.

`ORBIT_BILLING_LIMITS=record` is the default. The limits are only recorded: nothing waits, is refused, is warned or is
stopped for them, a team's 2 sandboxes a seat and its members' monthly caps included. Each request that would have
waited or been refused, and each running sandbox or hosted service that would have been warned or stopped, leaves a row
in the table `billing_limit_record`; so does the Cloud Machine of a team without a plan, which would have been put to
sleep. A team without a started plan is the one exception: nothing new starts for it in either mode. Read the rows for a
while, then set `ORBIT_BILLING_LIMITS=enforce` and run `docker compose up -d apiserver` again. With `enforce`:

- A sandbox that does not fit waits, and says why. A hosted service, more time for a sandbox, and a size the plan never
  runs are refused.
- The account's owners, a team's every owner, are warned when 30 minutes or less are left at the current rate. So is the
  session a running sandbox works for, unless a person woke that sandbox. Owners of hosted services are also warned when
  the core-hours are forecast to run out within 3 days.
- When nothing is left, running sandboxes and hosted services stop, with the reason `PLAN_LIMIT`. Only Linux sandboxes
  and hosted services keep their files. **Windows, Android and macOS sandboxes are discarded, and their files are
  lost**; the warning says so. A stopped Linux sandbox is kept for 30 days and can be woken.
- A team without a started plan has its sandboxes and hosted services stopped, with the reason `PLAN_NOT_STARTED` and
  the same effect on files, and its Cloud Machines put to sleep with their disks kept. Its own runners are not touched.
- Hosted services that the limit stopped start again by themselves once at least an hour is left for all of them,
  together with what else is running. One that a person, an agent or a crash stopped stays stopped.

**Every team that already exists has no started plan**, whatever seats it had, until you start it. **Start the plans of
your existing teams before you set `enforce`**: otherwise what they have running is stopped, and their Cloud Machines are
put to sleep, as above. The same happens to a team whose plan you end. With `record`, what such a team already has running
goes on running.

An administrator signed in to Orbit can open **Admin → Billing** (`/admin/billing`) to view open personal and team accounts, their plans, and their available balances (uncharged usage included), and to add a free balance (`Add balance`, recorded as `GRANT`, with the account's latest balance entries shown alongside). For a person, the same dialog is also in their row menu (`Add balance…`) on **Admin → Users**. Starting or ending plans, changing seats, setting spend caps, and lowering or adjusting a balance still use the API requests below:

| Request, under `/api` | What it does |
| --- | --- |
| `POST /admin/accounts/:id/plan` | Starts a plan now: `{"plan": "TEAM", "seats": 5, "currency": "USD"}`, or `{"plan": "PRO", "currency": "CNY"}` for a person. It renews every month until it is ended. |
| `PATCH /admin/teams/:id/seats` | Changes a team's seats: `{"seats": 8}`. More apply at once, with core-hours for what is left of the period; fewer apply from the next period. |
| `PUT /admin/accounts/:id/spend-cap` | Sets the most extra usage may cost in each period, in the account's currency: `{"spendCap": 50}`. `0` is no extra usage. `null` is no cap: extra usage then stops only where the balance ends. A person on Free can have one after an amount or a plan gave them a currency; a team needs a started plan. |
| `POST /admin/accounts/:id/grants` | Gives the account a free amount to pay extra usage with: `{"amount": 20, "currency": "USD", "reason": "Trial"}`. The currency must be the account's own. An account that has none yet is billed in it from then on. For a person on Free, the balance pays beyond the month's 10 core-hours from this moment; what they used before it is never charged. |
| `POST /admin/accounts/:id/adjustments` | Corrects the balance, up or down: `{"amount": -1.5, "currency": "USD", "reason": "Granted twice"}`. |
| `DELETE /admin/accounts/:id/plan` | Ends the plan now. A person is on Free from then on, where a balance they still have goes on paying. |

Each change to a team is in the team's audit log with the administrator's name. The log says that the balance was changed,
not by how much: a team's admins read it, and the balance is for its owners.

Core-hours beyond those included, on Free as on a plan, are **extra usage**, at the price list's price for the account's
currency. Once an account's balance, or its spend cap if it has one, no longer
covers more, it has nothing left, and the limits above apply: with `enforce`, new sandboxes wait, new hosted services are
refused, and what runs is warned and then stopped; with `record`, this is only recorded. The server charges extra usage to
the balance about an hour after each day ends (UTC), and also before a plan changes and when an account is closed. A run
whose end was recorded late is corrected by the next charge, up to 72 hours after the billing period ended. No payment is
taken: a balance holds only what an administrator gave. Before you start a plan in another currency, adjust the balance
to 0; on Free, stop what runs beyond the 10 core-hours first, or it goes on being charged.

After an upgrade from a release in which a balance did not pay on Free, a person on Free who has or had a balance is
charged for extra usage from the first run of the hourly job, about a minute after the start, and for nothing before it.

Turning billing off again brings back the seats and the cap from before it, starts the hosted services that a limit or a
missing plan stopped, and keeps the billing records. While it is off
nothing is charged. If you turn it back on, the days in between are charged too, for every plan that was not ended and for
every person on Free who has had a balance.

## Wiki System model

The `wiki-worker` service calls the wiki's System model: a model endpoint that speaks the Anthropic Messages API, such
as vLLM run by the deployment itself, or DeepSeek's API. It runs the apiserver image with another command, serves no
port, and starts once the apiserver is healthy. It is the only service given the model's address and key; users'
provider keys, subscriptions and account pools are not used for it.

To configure it, set all three in `.env` and recreate the worker:

```dotenv
ORBIT_WIKI_MODEL_BASE_URL="http://192.168.1.20:8000"
ORBIT_WIKI_MODEL_API_KEY="the key the endpoint expects"
ORBIT_WIKI_MODEL="the model name it serves"
```

For DeepSeek, use its Anthropic-compatible endpoint, your DeepSeek API key, the model `deepseek-v4-pro` or
`deepseek-flash`, and turn thinking off:

```dotenv
ORBIT_WIKI_MODEL_BASE_URL="https://api.deepseek.com/anthropic"
ORBIT_WIKI_MODEL_API_KEY="your DeepSeek API key"
ORBIT_WIKI_MODEL="deepseek-v4-pro"
ORBIT_WIKI_MODEL_THINKING="disabled"
```

DeepSeek's V4 models think unless a request turns thinking off, which makes every wiki call slower, bills more output
tokens, and can spend a small budget, such as a verification's 1,024 tokens, before any answer text arrives.

```bash
docker compose up -d wiki-worker
docker compose logs --tail=50 wiki-worker
```

The address must be reachable from inside the container, whose `127.0.0.1` is the container itself: for a model on
the Docker host, use the host's LAN or tunnel address. The worker probes `{base}/health` every 10 seconds (200 or 404
counts as up) and records the result. The wiki settings and health line show the model's name and its state, never
its address or key; if the endpoint refuses the key, correct it and recreate the worker. See the
[configuration reference](configuration.md#wiki-worker-and-system-model) for every variable. The worker runs every
account's wiki jobs with this model. To pause them, stop it with `docker compose stop wiki-worker`: the jobs wait in
the queue until it is started again.

## Runner link

Each runner keeps one WebSocket to a link gateway, which is part of this stack. Whenever work waits for a runner, the
apiserver tells it over that connection at once, and all of the runner's work travels over it. The `link-gateway`
service runs under the `runner-link` Compose profile, with the `nats` service beside it under the same profile.

### What you need to do

Nothing, on a default install or an upgrade. `scripts/install-server.sh` and `/upgrade`'s script
(`.claude/skills/upgrade/upgrade.sh`) set the link up, with no port, certificate or firewall rule of its own and no
question to answer. What they do, by what `.env` holds:

| `.env` holds | What happens |
| --- | --- |
| No `RUNNER_LINK_*` value and no `runner-link` profile | The link's secrets are generated once, and appended to `.env` with `RUNNER_LINK_URL=same-origin`. The existing lines stay as they were, byte for byte. `COMPOSE_PROFILES` gains `runner-link` in a line of its own at the end, repeating the list above it, since Compose takes the last. None of it is printed. `nats` and `link-gateway` start, and the web gateway is recreated if the `gateway/nginx.conf` it runs is not this checkout's. |
| `RUNNER_LINK_URL=same-origin` | `.env` stays as it is. The gateway's image is rebuilt, and named by the last commit under `src/link-gateway`, so that a commit elsewhere recreates nothing. |
| Anything else: a link you set up yourself, as under [A link gateway of its own](#a-link-gateway-of-its-own) | `.env` is not opened for writing, and `link-gateway` and `nats` are neither built nor restarted. An unfinished link, or a `link-gateway` that is not healthy, stops the upgrade before anything is built, naming what is missing, never its value. |

An upgrade that sets the link up prints these lines:

```text
==> Runner link: this deployment has none; setting it up
==> Building the link gateway from src/link-gateway (orbit-link-gateway:local, local, never pushed)
    Wrote the runner link's secrets to .env (not shown); keep them with this deployment's other secrets.
==> Starting the runner link (nats, link-gateway)
    http://192.168.1.20:2086/runner-link reaches the link gateway.
    Runner link: up. Runners connect at the address they reach this server at, within about 20 minutes, or at once
    as they update themselves. docs/self-hosting.md, "Runner link".
```

**Keep the new `.env` lines with the deployment's other secrets**, in the backup you already keep of `JWT_SECRET` and
`PROVIDER_SECRET_KEY`. Losing them costs little: with new ones in `.env`, runners fetch new tokens by themselves.

**An old `/upgrade` script.** Where the script is older than the link's and pulls this build itself, as it does in a
checkout on `main`, it stops when Compose refuses to render, having recreated nothing. Run it again: it is the new one now.
From the link's script on, a script that a pull changes runs the new one by itself.

**A hand-written `.env`:** run `.claude/skills/upgrade/upgrade.sh` once. Compose refuses to start a deployment with no link.

### How a runner reaches the link

Through the web gateway's own port, at the address the runner already uses: the gateway passes `/runner-link` on to
the link gateway inside the project's network. A runner registered at `http://192.168.1.20:2086` connects to
`ws://192.168.1.20:2086/runner-link`. A managed runner connects to the one address its firewall leaves it. Behind your
HTTPS, a runner connects to `wss://orbit.example.com/runner-link` through whatever serves your HTTPS, which has to
[pass WebSocket upgrades](#3-put-https-in-front). If it does not, the upgrade's check says so by name.

**The link is encrypted exactly where your deployment is.** On a plain `http://` deployment the link is plain `ws://`:
session content and a one-hour link token cross the network unencrypted, as session content and the long-lived runner
token do over its HTTP. Install and upgrade warn about it once on each run. Put [HTTPS in front](#3-put-https-in-front)
of anything beyond a trusted LAN.

How the apiserver decides each runner's address, and what a forged header can do to it
(`sameOriginLinkUrl` in `src/apiserver/src/runner-api/runner-link-token.ts`):

| `PUBLIC_ORIGIN` | A runner is told | What the request's headers can change |
| --- | --- | --- |
| `https://…` | That origin's `wss://…/runner-link` | Nothing. `Host`, `X-Forwarded-Proto`, `X-Forwarded-For` and `X-Forwarded-Host` are not read for the address. The one other answer is the plain address `runner.serverUrl` gives managed runners in their profile, for a request that names that host and shows no proxy in front. |
| `http://…` | `ws://` and the `Host` it arrived with, checked to be a host and a port | `Host` decides the address, since the deployment may not know its own (the default is `localhost`). It reaches only the answer to the request that carried it, which is not cached. `X-Forwarded-Proto: https` raises the answer to `wss://`, and nothing lowers it. |

So keep `PUBLIC_ORIGIN` set to your HTTPS origin behind a TLS proxy: with it, no header can move a runner off `wss://`.
`TRUSTED_PROXIES` is not needed for any of this. A request through a proxy it names counts as having come through a
proxy, whatever its `X-Forwarded-For` says. The web gateway overwrites the two `X-Orbit-Request-*` headers the apiserver
reads, so a client cannot write them.

**A runner behind an HTTP proxy.** Over `ws://` a runner dials through `HTTP_PROXY` as its HTTP calls do, and most
forward proxies drop the upgrade. Name the server in `NO_PROXY`, or use `https://`, which a proxy tunnels. `orbit doctor`
on the runner says what is in the way.

**The limit of this path.** Each runner holds two of an nginx worker's 1024 connections, so one worker carries about 500
runners, and the web gateway runs one worker per CPU. Past that, or to keep the link apart from web traffic, give it
[a host name of its own](#a-link-gateway-of-its-own).

### What it costs a small machine

Measured on a fresh default install with two runners connected and idle:

| Service | Memory | CPU | Image |
| --- | --- | --- | --- |
| `link-gateway` | 20 MiB | 0.15% of one core | 17 MB |
| `nats` | 8.5 MiB | 0.1% of one core | 42 MB |

Each connected runner adds about 158 KiB at the gateway, as measured at 15,000 connections, so 100 runners take about
16 MiB more. The gateway's image is built on this host from `src/link-gateway`. Its first build downloads
`golang:1.27.3-alpine` (about 380 MB, which stays in Docker's build cache) and then builds for about 15 seconds. A later
build of the same source takes seconds and recreates nothing.

### If the link does not come up

This build serves runners only over the link, so it has to be up before anything changes. An upgrade starts `nats` and
`link-gateway` before it recreates the apiserver, and then asks the web gateway's `/runner-link`, and `PUBLIC_ORIGIN`'s
where it has one of its own, for the link gateway's own refusal of a request with no token. When a step fails, the upgrade
stops there and exits 1. The apiserver is not recreated, so the deployment goes on running the build it has, and its
runners keep working:

```text
error: this build serves runners only over the runner link, and it did not come up: nats or link-gateway did not come up within 3 minutes
       NAME              IMAGE                      SERVICE        STATUS
       ...
       The apiserver was not recreated: this deployment goes on running the build it has, and its runners keep
       working. Fix that and run this script again: it keeps what it already wrote to .env.
       docs/self-hosting.md, "Runner link".
```

Fix what it names and run the script again. The secrets it wrote stay, and it writes none twice.

| Answer the check names | What it means |
| --- | --- |
| `502` from the web gateway | `link-gateway` is not running: `docker compose ps link-gateway nats`, `docker compose logs link-gateway nats` |
| `426 WEBSOCKET_REQUIRED` at your origin | Your TLS proxy does not pass upgrades on: [the lines it needs](#3-put-https-in-front) |
| Any other status at your origin | It does not send `/runner-link` to this deployment at all |
| `could not be checked from here` | This host cannot reach its own public address. That proves nothing: the runners' own logs and `orbit doctor` will say |

**`docker compose up -d --build` by hand,** on a deployment with no link, gets a refusal from Compose:
`required variable RUNNER_LINK_SIGNING_KEY is missing a value`, naming the script. That holds for every Compose command in
that checkout, `ps`, `logs` and `down` among them, until the script has run, and nothing is recreated. To read logs
meanwhile, use `docker logs orbit-apiserver`.

**If the gateway stops later,** `docker compose ps` shows `link-gateway` down or unhealthy, the runners log that the link
is not connected and go offline in the Runners page, and they come back by themselves once it runs.

### Old runners

A runner takes its updates from your deployment's own `/dl`, with the release its `GET /api/runner/release` names, and
those two stay on HTTP(S) in every build, so an upgrade of the server brings runners with it. A runner that is idle
updates itself within 10 minutes; a busy one waits for its turns to end.

One from before 0.1.237 does not wait: its first call is refused with 426, and it stops. The service `orbit register`
installs starts it again within seconds (systemd's `Restart=always`, launchd's `KeepAlive`), and it then updates itself
at once and comes back on the link, carrying on a turn it was running. A runner started another way, such as `orbit run`
in a terminal, stays stopped until you start it again.

A [managed runner](#managed-runners) never updates itself either: it takes the new image with its next container, made
when it wakes after it next sleeps, or, for one from before 0.1.237, when it exits at the 426 or the manager replaces it
([What an upgrade does](#what-an-upgrade-does)). Until then it runs the binary its container started with, as a runner
with self-update off does. One of those that is busy when you upgrade loses what its turns do after the upgrade, so let
them finish first.

A runner with self-update off (`ORBIT_NO_SELFUPDATE`, or an install directory it cannot write to):

- at 0.1.237 or later, speaks the link and needs nothing;
- older, cannot. Its first call is refused with 426 and it stops, and its log says
  `Run \`orbit upgrade\` to update this runner` each time its service starts it. Do what it says on that machine.

### How the link runs

The gateway forwards each runner's requests, heartbeats and events to the apiserver's [internal
listener](#runner-link-calls), and its live stream to NATS while someone watches the session.

Whenever work waits for a runner (a queued session, a message in its inbox, or a sign-in, merge or update that its
heartbeat delivers), the apiserver also publishes a hint on NATS, on the subject of that runner alone. The gateway
subscribes for the runners it holds connections of and relays each hint to that runner. NATS keeps nothing: no JetStream,
no volume. It has no port on the host, and a hint lost while it is down costs a runner one heartbeat interval. The
apiserver publishes to `nats://nats:4222` unless `RUNNER_LINK_NATS_URL` names another server. With NATS unreachable, it
logs the hints it dropped once a minute and goes on. Session content crosses NATS too (the live stream, and the text a
turn has streamed so far), so NATS admits only the apiserver and the gateway, each by its own
[nkey](#nats-credentials).
[src/link-gateway/README.md](../src/link-gateway/README.md) describes the gateway in full.

### Connection tokens

Before it connects, a runner trades its runner token for a connection token, and the gateway refuses the tokens of
revoked credentials. Both come from the apiserver, which offers them only when all three of these are set in `.env`,
as install and upgrade set them. While they are not, those routes answer 404. A value that cannot be used leaves the
link off too, and the apiserver logs why when it starts:

```dotenv
RUNNER_LINK_SIGNING_KEY="base64 of an Ed25519 private key in PEM"
RUNNER_LINK_URL="same-origin"   # or the gateway's own address: wss://link.orbit.example.com
RUNNER_LINK_GATEWAY_TOKEN="a secret only the gateway is given"
```

To make them by hand, generate the key and the secret. The gateway is given the public key and the secret, never the
private key. `docker compose run --rm --no-deps link-gateway secrets` prints all of them, the NATS pairs below too, as
`.env` lines:

```bash
openssl genpkey -algorithm ed25519 -out runner-link.pem
base64 -w0 runner-link.pem                          # RUNNER_LINK_SIGNING_KEY
openssl pkey -in runner-link.pem -pubout | base64 -w0  # RUNNER_LINK_PUBLIC_KEY, for the gateway
openssl rand -base64 32                             # RUNNER_LINK_GATEWAY_TOKEN, at least 32 characters
```

Keep `runner-link.pem` with the deployment's other protected secrets, then recreate the apiserver and check its log:

```bash
docker compose up -d apiserver
docker compose logs --tail=50 apiserver | grep RunnerLink
```

How the tokens work:

- A runner calls `POST /api/runner/link-token` with its runner token and the process identity it heartbeats with.
  The token it gets back lasts one hour and names the runner, its account, its cell (`cell-1`, the only cell) and
  the address it is to connect to, which the response repeats.
- Tokens are signed EdDSA over Ed25519 and name their key (`kid`, the public key's RFC 7638 thumbprint), so the
  gateway verifies them with the public key alone and can accept an old and a new key while the signing key is
  replaced. Tokens signed with the old key stop working within the hour.
- Deleting a runner, `orbit unregister`, rotating a runner's token and registering a runner again under the same
  name revoke every token minted with its old credential. The gateway reads `GET /api/runner/link-token/revocations`
  with `Authorization: Bearer <RUNNER_LINK_GATEWAY_TOKEN>` and refuses those tokens; one it has not yet heard of
  stops working when it expires.

### Runner link calls

Once the link carries the runners' work, the gateway calls the runner routes on the apiserver's behalf, through a
listener of their own that serves the gateway alone: every call must present `RUNNER_LINK_GATEWAY_TOKEN`, and only the
runner routes answer there. Compose sets it up:

```dotenv
RUNNER_LINK_INTERNAL_PORT=3001       # the listener's port; Compose's default
RUNNER_LINK_INTERNAL_HOST=0.0.0.0    # every interface of the apiserver's container; Compose's default
```

The listener opens only while the connection tokens above are configured; without them the apiserver logs
`runner link calls are not served: the runner link is off` and opens nothing. Inside its container, `0.0.0.0` means this
project's network: the gateway reaches it as `apiserver:3001` (its `LINK_INTERNAL_API_URLS`). **Never publish this
port** on the host or put it behind the web gateway. Outside Compose, the apiserver binds `127.0.0.1` unless
`RUNNER_LINK_INTERNAL_HOST` says otherwise; give it an address only the gateway's network reaches.

### NATS credentials

NATS admits two users, each by an nkey, an Ed25519 key pair: the apiserver, which publishes hints and reads live
streams, and the gateway, which reads hints and publishes live streams. `src/link-gateway/nats.conf`, which the `nats`
service reads, allows each nothing else, and a client without a key cannot connect. Install and upgrade make both pairs.
By hand, make two:

```bash
docker compose --profile runner-link build link-gateway
docker compose --profile runner-link run --rm --no-deps link-gateway nkey   # the apiserver's pair
docker compose --profile runner-link run --rm --no-deps link-gateway nkey   # the gateway's pair
```

Each run prints a new pair once, `seed=SU…` and `public=U…`, and keeps no copy. Put the four values in `.env`:

```dotenv
RUNNER_LINK_NATS_APISERVER_SEED=SU...   # the apiserver's seed: given to the apiserver alone
RUNNER_LINK_NATS_APISERVER_KEY=U...     # its public key: given to nats alone
RUNNER_LINK_NATS_GATEWAY_SEED=SU...     # the gateway's seed: given to the link gateway alone
RUNNER_LINK_NATS_GATEWAY_KEY=U...       # its public key: given to nats alone
```

A seed is a credential: keep it with the deployment's other secrets. To replace a pair, make a new one, set both its
values and recreate `apiserver` (or `link-gateway`) and `nats`.

What missing values look like:

- Either public key empty or unset: `nats` refuses to start, and `docker compose logs nats` says
  `User entry requires a user` (empty) or `variable reference for 'RUNNER_LINK_NATS_…_KEY' … can not be found`
  (unset). Hints and the live stream stop: runners learn of work at their next heartbeat, and a reply shows only as it
  is stored.
- The apiserver's seed unset: its log warns `RUNNER_LINK_NATS_SEED is not set` and then that NATS is unreachable
  (`Authorization Violation`); it drops hints and counts them.
- The gateway's seed unset: its log warns `LINK_NATS_SEED is not set`, `link_nats_connected` stays `0`, and no hint is
  relayed.

> **Upgrading a deployment that already runs the `runner-link` profile by hand:** an upgrade leaves it to you, so add the
> four values above to `.env` before you upgrade. `nats` reads `src/link-gateway/nats.conf` and refuses to start without
> the two public keys, and the apiserver and the gateway connect only with their seeds.

### A link gateway of its own

A deployment past [the web gateway's limit](#how-a-runner-reaches-the-link), or one that wants the link apart from its web
traffic, gives the gateway a host name and a port of its own, as orbitd.io does. Runners then connect to it directly. A
proxying CDN or the web gateway never stands between them: a CDN would terminate and inspect the connection, and its
outages and limits would become the link's. An upgrade leaves such a link as it is, `.env` included. Set it up in this
order.

1. **DNS.** Give the link a host name of its own, such as `link.orbit.example.com`, with an A or AAAA record for this
   host. Make the record **DNS only**: on Cloudflare, a grey cloud, not proxied. The web origin's own record stays as
   it is.
2. **Certificates.** Choose one way:
   - **ACME.** The gateway obtains a Let's Encrypt certificate on its first connection and renews it on its own. Set
     `RUNNER_LINK_ACME_DOMAINS` to the link's host name and `RUNNER_LINK_ACME_EMAIL` to a contact address. Its
     TLS-ALPN-01 challenge reaches the gateway on port 443, so set `RUNNER_LINK_PORT=443`. Certificates are kept in
     `RUNNER_LINK_GATEWAY_DIR/acme`.
   - **Files.** Put the certificate chain and its key in `RUNNER_LINK_GATEWAY_DIR/tls/fullchain.pem` and
     `RUNNER_LINK_GATEWAY_DIR/tls/privkey.pem`, from certbot, another ACME client or your own CA. Any port works.
     When the files change, the gateway loads them within 30 seconds without a restart, and open connections stay
     up. A certbot deploy hook that copies the renewed files there is enough. To load them at once, run
     `docker compose kill -s HUP link-gateway`.
3. **Firewall.**
   - Open TCP `RUNNER_LINK_PORT` to the internet: runners connect from wherever they are.
   - Leave the gateway's metrics port closed. Compose binds it to `127.0.0.1:RUNNER_LINK_METRICS_PORT` (9464).
   - Keep the web origin's rules: where it sits behind Cloudflare, it accepts only Cloudflare's address ranges. The
     link's port is a separate entrance and does not change them.
   - In ACME mode, the gateway needs outbound HTTPS to Let's Encrypt.
4. **Configure.** Add to `.env`, keeping any profiles `COMPOSE_PROFILES` already lists:

   ```dotenv
   COMPOSE_PROFILES=runner-link
   RUNNER_LINK_URL="wss://link.orbit.example.com"
   RUNNER_LINK_PUBLIC_KEY="base64 of the public key in PEM"
   RUNNER_LINK_GATEWAY_DIR=/srv/orbit/link-gateway
   RUNNER_LINK_PORT=443
   RUNNER_LINK_ACME_DOMAINS=link.orbit.example.com
   RUNNER_LINK_ACME_EMAIL=ops@example.com
   ```

   and the four [NATS credentials](#nats-credentials). Moving a deployment that `RUNNER_LINK_URL=same-origin` set up onto
   this: change that line, and remove `RUNNER_LINK_ENV_FILE`, `RUNNER_LINK_BIND`, `RUNNER_LINK_METRICS_PORT` and the
   `RUNNER_LINK_PORT` that says `0`.

   `RUNNER_LINK_URL` carries the port when it is not 443, as in `wss://link.orbit.example.com:8443`. Create
   `RUNNER_LINK_GATEWAY_DIR` before starting, with `tls/` inside it when certificates come from files. The gateway
   runs as root in its container, with every capability dropped, so root-owned certificate files are readable.
5. **Start and check.**

   ```bash
   docker compose up -d --build apiserver link-gateway nats
   docker compose ps link-gateway nats
   docker compose logs --tail=50 link-gateway
   docker compose logs apiserver | grep RunnerHints
   curl -s http://127.0.0.1:9464/metrics | grep -E '^link_(connections|handshakes_total|revocation_fetches_total|nats_connected)'
   curl -sI https://link.orbit.example.com   # 426: the gateway speaks WebSocket only
   ```

   `link_revocation_fetches_total{result="ok"}` rising every 30 seconds shows that the gateway reads the apiserver
   with the right secret. `link_nats_connected 1`, and `connected to NATS` in the apiserver's log, show that hints flow,
   both clients signed in with their seeds. `runner link calls are served on 0.0.0.0:3001` in the apiserver's log shows
   the listener the gateway forwards to.

### Operate the link gateway

- **Releases.** `docker compose up -d --force-recreate link-gateway`, or an upgrade that brings a new image of it on a
  deployment set up with `same-origin`, stops the gateway gracefully. It drains first:
  1. It refuses new connections.
  2. It tells its runners, in batches, to reconnect after a delay drawn at random within 30 seconds.
  3. It closes what is left within 80 seconds.

  Compose waits up to 90 seconds before it stops the container. Runners come back to the new gateway once it is up.
- **What recreates it.** `docker compose up` recreates the gateway, draining it as above, when its image or its rendered
  definition changes. It also does so once after Compose itself moves to a version that hashes the same definition
  otherwise: the first `up` of v5.5.1 recreates a gateway that v2.38.2 created. On
  [a link of its own](#a-link-gateway-of-its-own), `RUNNER_LINK_ENV_FILE` and `RUNNER_LINK_BIND` are unset: the
  `env_file` line adds nothing and the port is published on every address, so the definition is the one it had before
  a `same-origin` link needed those lines, and `up` leaves the gateway running. Compose from v2.22.0 to v5.4.x even so
  prints a `docker compose config --hash link-gateway` that differs from the container's `com.docker.compose.config-hash`
  label: it hashes the `env_file` line as written, where `up` merges it into the environment first
  ([docker/compose#14001](https://github.com/docker/compose/issues/14001)). To see what `up` would do, run
  `docker compose --dry-run up -d --no-deps link-gateway`: it prints `Recreate` for a gateway it would recreate.
- **Certificate rotation.** In ACME mode it is automatic. With files, replace them. Either way,
  `link_tls_certificate_not_after_timestamp_seconds` shows the expiry of the certificate in use (files mode).
- **Replacing the signing key.**
  1. Give the gateway both public keys, comma-separated (`RUNNER_LINK_PUBLIC_KEY="<old>,<new>"`), and recreate it.
  2. Switch the apiserver to the new `RUNNER_LINK_SIGNING_KEY`.
  3. After an hour, when every old token has expired, drop the old public key.
- **Monitoring.** `/metrics` on the metrics port (`docker compose port link-gateway 9464` finds it on a `same-origin`
  link, which takes a free port) counts connections, handshakes by result and their duration,
  disconnects by reason, ping round trips, token refusals by reason, revocation reads, and hints by kind and by what
  became of them. It also counts forwarded calls by result and
  their latency, retries across apiserver instances, events stored and their acknowledgement latency, the ingest queue
  and the credit it grants, the live stream by what became of it, and frames dropped or connections closed for slow
  reading.
  [The gateway's README](../src/link-gateway/README.md#metrics) lists them all.
- **Logs.** `docker compose logs link-gateway` shows one line per connection event. Set `LINK_FRAME_LOG=all` in the
  service's environment to log a summary of every frame, too. The gateway decodes frames that it or a runner logged:
  `docker compose logs link-gateway | docker compose exec -T link-gateway /link-gateway dump`.
- **Turning it off** stops every runner: runners work only over the link.

## Large deployments

The stack as installed runs one apiserver, which is enough for a team. Once runners work over the
[runner link](#runner-link), a deployment the size of a link cell needs more than that. A cell is up to 10,000
people, with 15,000 runner connections. Its runners' heartbeats, events and live streams alone keep several Node
processes and a database host of its own busy.

### The cell's size

The cell's load at its peak:

- 15,000 connections;
- 500 heartbeats a second, 11.4% of them reconciled in full: every five minutes, and whenever a report that changes in
  production changed, at production's rates. Commands, cancellations and settings changes mark more of them; an
  estimate puts production's share at a quarter, which the figures below do not cover;
- 2,000 durable events a second;
- 10,000 live deltas a second, forwarded to whoever watches.

A cell of the sizes below carried that load for an hour on the runner link's load test (task C2b, 2026-10-31), the
whole stack on one machine, a GCE c2d-standard-56 (AMD EPYC 7B13): once as the criterion has it, and once with the
live deltas too. What the table gives as measured comes from those two hours, the task's comments C2b evidence 24 to
29. What it gives as projected is linear in each rate, from what each operation cost on the same machine (C2b
evidence 23). [The load test's README](../scripts/runner-link/README.md#re-testing-at-cell-scale-task-c2b) gives the
runs, the arithmetic, and how to repeat both.

On 2026-12-01 the criterion's hour was run again at a newer code base (task 356ufaRkBDYN9f33iep3p), on the same kind
of machine and the cell's size, with two gateway nodes behind a balancer, migration 1900's index, and migrations 2000
and 2010 (below, "The database's share"). The database's 10-second peak was 57.5% of 11 cores (6.32 cores; 4.99 on
average), the EventAck p99 411 ms, and no caller saw an error. The live deltas' hour was not repeated.

| Part | For a cell | Measured | Projected, at the peak |
| --- | --- | --- | --- |
| Link gateway | 3 nodes, each 2 cores and 4 GB, behind a TCP (layer 4) load balancer | One node carried all 15,000 connections: 0.8 cores on average (1.5 with the live deltas) and 2.2 GiB | 5,000 connections a node, 7,500 with one node down (1.1 GiB of them); 1.5 cores across the cell |
| apiservers | 6 processes, each 2 GB | With the live deltas, each process's main thread was at most 49–52% busy over 10 seconds; without them, 33–37%. Each process used under 600 MiB. On 2026-12-01, without them, each process's whole CPU peaked at 0.44–0.46 cores over 10 seconds, the first one's at 0.63, and used under 1 GiB | Each main thread 52% busy, 62% with one process down. The first one also takes people's other requests |
| Database | 11 cores, 32 GB of memory, its own fast disk | 5.85 cores at its 10-second peak, 53.2% of its cores, during an autovacuum (43.4% outside one); 50.3% with the live deltas. On 2026-12-01: 6.32 cores, 57.5% | 4.2 cores on average, 6.3 at its 10-second peak |
| NATS | 1 node, 1 core | 0.34 cores with the live deltas | 0.3 cores |

- **Why six and 11.** The cell was first sized at four apiservers and 8 database cores, from a fifth of its load. On
  the same machine, four apiservers carrying the live deltas ran their main threads 63–64% busy at the 10-second peak,
  and the database's peak measured above would be 73.1% of 8 cores (C2b evidence 23, 26). Six and 11 are the
  projection from the costs measured there; the two hours above then measured a cell of that size.
- **The database's share, December 2026.** Between C2b and the rerun, an event's database cost had grown from 1.032 ms
  to 1.91 ms, and the cell's peak to 74% of 11 cores. Two changes made since did it: the trigram index over events' text
  had been set to take every entry inside the insert (migration 1220), which a merged link call's insert of about 100
  events pays for all at once; and the Open list's counters (migrations 0484 to 1464) compared every changed session row
  as JSON and bumped each owner's counter one statement at a time. Migration 2010 lets that index queue its entries
  again, in a pending list of 256 kB, and 2000 compares the columns the ingest writes first and bumps every counter in
  one statement. After them an event costs the database 1.226 ms and a heartbeat 5.07 ms (3.35 at C2b; 5.91 before
  them). The headroom is thinner than C2b's: projected from these costs with the live deltas and the peak taken as 1.5
  times the mean, as `cell-inputs.json` does, the cell would need 14 database cores and 7 apiservers; the hour measured
  above, without the live deltas, ran at 1.27 times its mean.
- **As `run_event` grows.** An event's database cost grows with the table: two runs of the criterion's hour on the same
  code (2026-12-01 and 2026-12-02, main 7f3713b0c5 and 4df058cf87) cost the database 1.445 ms an event with 18.9
  million stored events and 1.155 ms on a fresh database, while a heartbeat cost 5.11 and 5.13 ms. The first peaked at
  63.3% of 11 cores, with two batch inserts cancelled by the statement timeout while a 4.4 GB checkpoint was syncing;
  the second at 57.0%, with no error. One hour at the cell's peak adds about 7.9 million events (8.4 GB with indexes).
- **Past 15,000 runners, December 2026.** On the same machine (2026-12-02, main 4df058cf87, 20-minute windows, the
  events scaled with the runners), 30,000 runners kept 11 database cores at 9.5 on average and 97.5% at the 10-second
  peak, throttled. With 22 cores the same load took 9.8 cores on average (49.8% at the peak), and 36,000 runners took
  11.7 (58.7%), with no error a caller saw. The next limit was not CPU: each apiserver used about one core and each
  gateway node under one, yet the heartbeat's answer slowed from a p99 of 80 ms at 15,000 runners to 440 ms at
  30,000 and 1.3 s at 36,000 (p99.9 5.9 s). The slowest statements were the session updates of the event ingest and of
  the heartbeat's worktree snapshot (up to 3.6–4.7 s) while few waited on a lock, and WAL grew from 15 to 46 MiB a
  second, a checkpoint about every two minutes; the disk (500 GB of pd-ssd) is the likely limit, not measured. When
  all 36,000 runners left at once the reaper held them as one mass disconnection, with no error.
- **The apiservers' limit is the main thread.** It does nine tenths of a process's work, so a process carries about one
  core. The count leaves room for one process to fail: five carry the peak at 62% (projected).
- **Losing a gateway node.** Its 5,000 runners reconnect to the other two, which let in 200 handshakes a second each,
  for about 13 seconds. Projected as if each runner minted a link token and had its first heartbeat reconciled in full,
  that adds up to 5.4 apiserver cores and 8.7 database cores meanwhile, more than 11 cores have spare at the peak. A
  runner whose token is still good does not mint one. Measured: when the test's one gateway restarted, its 15,000
  runners came back at 200 a second over about 110 seconds, and the database's busiest 5 seconds took 6.5 cores (with
  four apiservers and 8 cores then; C2b evidence 20).
- **Commands and changes.** On the test's machine a heartbeat cost the database 3.35 ms on average, 11.4% of them
  reconciled in full (C2b evidence 17, 23), and 5.07 ms in the 2026-12-01 rerun; the two kinds were not measured apart
  there. On another host (task O1) a heartbeat cost the
  database 0.63 ms, or 6.37 ms when it was reconciled in full: when something it delivers changed (a merge, a commit, a
  sign-in, a cancellation), and at least every five minutes. Each percent of beats reconciled in full added about
  0.03 database cores there.
- **The database's disk and memory.** On the load test's sessions an event takes about 1.5 KB stored (its row, its tool
  call and their indexes) and about 5.7 KB of WAL. At 4,000 events a person a day that is about 60 GB of tables and
  230 GB of WAL a day for a cell, before the archive compresses it. Size the disk and the WAL archive for that.
  - Raise `max_wal_size` to 8 GB or more. At the default 1 GB the peak's WAL forces a checkpoint every 90 seconds or
    so, each followed by full-page writes. With 8 GB, checkpoints wait for `checkpoint_timeout` (5 minutes).
  - Give `shared_buffers` a quarter of the memory.
  - The test's database had 16 GiB of memory, and sat at that limit throughout: its page cache was evicted and read
    back all hour, though nothing was killed and its CPU stayed within the criterion (C2b evidence 26, 29). The 32 GB
    in the table is the earlier projection's, for the newest events' cache, and was not measured.
- **A failover must not lose an acknowledged commit.** A runner lets go of its copy of a batch of events once their
  acknowledgement arrives, so an event the database acknowledged exists nowhere else. An asynchronous standby can lose
  the last moments' commits when it takes over. A cell's database needs one of these:
  - a synchronous standby: `synchronous_commit = on`, with the standby named in `synchronous_standby_names`;
  - two standbys and a quorum (`ANY 1 (...)`), so that losing one standby does not stop commits;
  - a managed database whose failover keeps every acknowledged commit.

  Keep the standby near, since every commit that writes events waits for it.
- **The live relay** is spread over every apiserver, with the session streams it feeds (the web gateway's routes under
  [Several apiservers](#several-apiservers)).
  - **Its cost**, measured: each delta forwarded to a watcher took about 0.09 ms of CPU across the apiservers (0.1 ms
    over six), about one core at 10,000 a second. Every delta reached its watcher, 116 ms after it was produced at the
    p99: two 50 ms gatherings, the runner's and the stream's (C2b evidence 23, 29).
  - **Why it is spread.** On one apiserver it does not fit: the relay alone would keep its main thread about 99% busy
    at the peak (projected, C2b evidence 23). A test on a slower host measured it: at a cell's live rate, the first apiserver's main
    thread was 98% busy and the others' about 40%. Every delta still reached its watcher, but the other work of that
    process waited, the link tokens it alone signed among it.
- **Not measured here:** a cell of three gateway nodes, since the test's one node carried every connection; how the
  database's peak moves as its tables grow past the 18.9 million stored events above, each autovacuum longer and
  heavier; people's own requests (web and apps), which go to the first apiserver, their session
  streams apart; and what each apiserver's own background work costs a production database. Each process's figures
  leave room for them.

### Several apiservers

An apiserver is one Node process, and its main thread is what fills first. The link gateway can spread the runners'
calls over several apiservers. It sends each call, whether a request, a heartbeat or an event batch, to the next
apiserver in `LINK_INTERNAL_API_URLS`. A call that is safe to send again goes to the next apiserver when one cannot be
reached.

The web gateway sends these requests to every apiserver, once the deployment mounts its routes for several
apiservers (`gateway/several-apiservers/server/routes.conf`, below):

- **Session streams** (`GET /api/sessions/:id/events`, the transcript a person watches as it is written), by session.
- **Guest streams** (`GET /api/guest-sessions/:id/stream`), by session, so a guest's stream reaches the apiserver its
  owner's streams of that session reach.
- **Public link streams** (`GET /api/shared/:token/stream` and `GET /api/shared/:token/sessions/:id/stream`), by the
  link's token.
- **Link tokens** (`POST /api/runner/link-token`), to the apiserver with the fewest requests in flight. A runner asks for
  one when it connects and about once an hour after, and every runner asks at once when they all restart after a
  release.
- **Sandbox execs** (`GET /api/sandboxes/:id/exec`, a WebSocket held for as long as its command runs), to the apiserver
  with the fewest in flight. Any apiserver serves one, since the counts of attached clients are kept in PostgreSQL.

It sends everything else a person does to the first apiserver, with the others as its backup. A Codex "Sign in with
ChatGPT" runs its sign-in in the process that started it, so all of one person's other requests must reach that same
process. The one exception is the managed runner browser's viewer (`GET /api/runners/:id/browser/vnc`): it goes to the
first apiserver alone, with no backup, so while that apiserver is stopping or stopped the viewer fails until it is back.
Only a release's handover moves it (`gateway/nginx.conf`).

The same routing keeps on one process what each apiserver holds in its own memory:

- **The sign-in limiters**, such as the password login's budgets of wrong passwords (`auth/auth.service.ts`). Each
  apiserver process counts on its own, as every limiter there does, so on one process the limits hold as written. The
  public links' rate limit is the exception: it also counts the opens of a link's streams, which reach the apiserver
  the link's token hashes to, so a link's budget is counted on the first apiserver and on that one.
- **The Open list's delta cursors** (`GET /sessions?view=open&since=`, `sessions/open-list-delta.ts`). The snapshot a
  cursor names lives in the process that issued it. A cursor another process does not hold is answered with the whole
  list and a fresh cursor, so a client always recovers, but each such poll downloads the whole list.

While the first apiserver is stopping or stopped, as an upgrade recreates it, those requests go to the others
(`gateway/several-apiservers/first/`), and back to the first once it answers again. A sign-in that was under way when it
stopped has to be started again. The others share those requests in turn, so with three or more apiservers the
limiter counts and cursors are split across them while the first is away. When the requests come back to the recreated
first apiserver, its counts and cursors start over too.

**Runners on the link.** Several apiservers need every runner to work over the [runner link](#runner-link), as every
runner of this release does.

Add the other apiservers in `docker-compose.override.yml` beside `docker-compose.yml`. Compose reads the file with
every command run in the checkout:

```yaml
# docker-compose.override.yml: a second apiserver (docs/self-hosting.md, "Several apiservers").
services:
  apiserver-2:
    extends:
      file: docker-compose.yml
      service: apiserver
    build: !reset null
    container_name: orbit-apiserver-2
    depends_on:
      postgres:
        condition: service_healthy
      apiserver:
        condition: service_healthy
  gateway:
    volumes:
      - ./gateway/several-apiservers:/etc/nginx/several-apiservers:ro
  link-gateway:
    environment:
      LINK_INTERNAL_API_URLS: "http://apiserver:${RUNNER_LINK_INTERNAL_PORT:-3001},http://apiserver-2:${RUNNER_LINK_INTERNAL_PORT:-3001}"
```

- **`extends`** gives `apiserver-2` the first apiserver's whole definition: its image, environment, mounts, network
  name and health check. It builds nothing and runs the image the first one builds.
- **Migrations.** It starts only once the first apiserver is healthy. So the first applies any pending migrations, and
  the second finds none: its log says `No pending migrations to apply`.
- **The web gateway's routes** are the three files in `gateway/several-apiservers/`: `server/routes.conf` (the routes
  that go to every apiserver), `http/upstreams.conf` (their upstreams, and the first apiserver's with its backups) and
  `first/fallback.conf` (which sends the first apiserver's requests to that upstream). `gateway/nginx.conf` includes
  them only where that directory is mounted, so a deployment that does not mount it sends every request to the first
  apiserver. They reach the apiservers by `orbit-apiservers`, a name that `docker-compose.yml` gives the apiserver and
  that `apiserver-2` takes with the rest of its definition. The web gateway looks the name up every 10 seconds.
  `apiserver` still names the first apiserver alone.
- **More apiservers.** For a third and more, repeat the `apiserver-2` block as `apiserver-3` and on, and add each one
  to `LINK_INTERNAL_API_URLS`. Keep the first apiserver in the list. The web gateway finds them by their shared name.

**The routes need nginx 1.27.3 or later in the web gateway.** They use upstream `resolve`, which older versions do
not have, and an nginx that cannot read its configuration does not start: the gateway would serve nothing. A deployment
keeps the `nginx:alpine` image it first pulled, since upgrades refresh it only with `--pull-base`. So check the version
before you add the gateway's lines, and pull a newer image if it is older:

```bash
docker compose exec gateway nginx -v      # nginx version: nginx/1.27.3 or later
docker compose pull gateway
```

An older nginx refuses the routes with `"resolver" directive is not allowed here`. `gateway/nginx.conf` alone loads on
any version.

Start the new apiservers, and recreate both gateways so that they read the new settings:

```bash
docker compose up -d --wait apiserver-2 link-gateway gateway
docker compose ps apiserver apiserver-2 link-gateway gateway
docker compose logs apiserver-2 | grep -E 'pending migrations|runner link calls are served'
```

**Idle connections: the caller closes first.** Every apiserver keeps an idle HTTP connection open for 120 seconds,
on port 3000 and on `RUNNER_LINK_INTERNAL_PORT`. Whatever calls it must close an idle connection sooner. If the
apiserver closed it first, a request sent on it at that moment would be reset: through the web gateway the caller gets
a 502, and the link gateway sends the call again or tells the runner to.

- The web gateway closes an idle connection after 60 seconds. That is nginx's upstream `keepalive_timeout`, which
  applies with no `keepalive` directive since nginx 1.29.7.
- The link gateway closes one after 90 seconds (`IdleConnTimeout` in `src/link-gateway/backend.go`).
- If you set `keepalive_timeout` in the web gateway's upstreams, or put another proxy or load balancer in front of the
  apiservers, keep its idle timeout under 120 seconds.

One hop out the rule holds the same way. The web gateway keeps a client's idle connection for 120 seconds
(`keepalive_timeout` in `gateway/nginx.conf`), and runners close theirs after 90 seconds, Go's default. A test in the
runner (`src/runner-go/idle_connections_test.go`) fails if a runner's client would keep one as long as the gateway does.

**How an apiserver stops.** On `docker stop`, so also when an upgrade or `docker compose up` recreates it, an apiserver
stops by itself and loses nothing that is in flight (`src/apiserver/src/common/graceful-stop.ts`):

1. It stops accepting connections, on port 3000 and on `RUNNER_LINK_INTERNAL_PORT`. It first takes in the connections
   and requests that had already reached it, so that none of them is reset. The web gateway and the link gateway find
   the connection refused at once, and send the request to another apiserver. They do this for a POST too,
   since none of it was sent.
2. Its session streams and control-plane streams end. The clients open them again on another apiserver: each session
   stream picks up after the last stored event it had. The long polls end too, with the answer they give when their
   wait runs out: a runner's approval long poll says the card is still pending, and its reader asks again at once,
   of another apiserver; a merge called with `waitSeconds` says it has no outcome yet, and the merge goes on.
   Its sandbox exec WebSockets end the same way: a command's socket closes 1012 and its client reattaches on
   another apiserver, while a copy in flight (a checkout seed's, `orbit sandbox cp`'s) cannot reattach, so it is
   let to finish for up to 15 seconds (`ORBIT_SANDBOX_COPY_DRAIN_MS`) before its socket closes 1012 with
   "retry the copy" — which a runner's seed copy does on its own.
3. It finishes the requests in flight, for up to 23 seconds. Each answer tells the caller to close the connection, and
   the apiserver closes it once the answer is sent. It closes idle connections at once.
4. It then stops its background work and closes NATS, its coordination connection and the database. The leader's lock
   goes with that connection, so another apiserver takes over the reaper and the sweeps at its next poll.
5. It exits, but no sooner than 4 seconds after the stop began. Until then its address refuses connections, so a
   session stream that opens again a moment later is sent to another apiserver at once. An address that no longer
   answers at all would make the web gateway wait out its 2-second connect timeout first.

It exits 0 within 25 seconds of getting the signal, inside the grace period of 30 seconds that `docker-compose.yml`
gives the apiserver (`stop_grace_period`; a second apiserver defined with `extends` takes it too). The 5 seconds left
over are for a signal that reaches the process late, as it does on a loaded host. A request still unanswered after the
23 seconds is cut, and its caller asks again. Of the requests that wait on purpose, only the Cursor key check can take
that long: it waits up to 25 seconds for a runner's answer. One that began more than about 2 seconds before the stop is
answered; for a later one, the person checking the key is told it could not be checked. If the migration that runs
before the apiserver starts is still running when the stop comes, Docker waits out the grace period and kills the
container.

**How the session streams are spread:**

- **By session.** The web gateway hashes the session's id in the stream's address, so all of one session's streams,
  from every tab and device, reach one apiserver while the set of apiservers stays the same. That apiserver alone
  subscribes to the session's live stream on NATS and relays its deltas. The apps address a session by its public id;
  a stream addressed by its UUID can reach another apiserver, which costs that apiserver a subscription of its own.
  A guest's stream of a session (`/api/guest-sessions/<id>/stream`) is hashed the same way, so it reaches the apiserver
  its owner's streams of that session reach. A public link's streams (`/api/shared/<token>/stream` and
  `/api/shared/<token>/sessions/<id>/stream`) are hashed by the link's token.
- **When the set changes.** When an apiserver is added or stops, some sessions move to another apiserver, each when its
  stream next connects. A stream already open stays where it is.
- **When an apiserver stops.** Its streams end, and the clients open them again on the others. A stopping apiserver
  refuses connections, so the web gateway moves on at once. It gives up on one that went away without stopping after
  2 seconds, then leaves it out. Each stream picks up from the last stored event it had, and the deltas go on.
- **When the web gateway starts.** It looks the name up as it starts, which Compose does once the first apiserver is
  healthy. Had no apiserver been running then, these routes would answer 502 until its next look-up, 10 seconds
  later.
- **Who watches.** Each apiserver tells the link gateway how many streams it has of each session, and the gateway adds
  the counts up. The count of an apiserver that stopped lapses after 60 seconds.

**Events another apiserver stored.** The apiserver that stores a batch of a session's events tells the others, and the
one holding the session's streams hands the batch on to them. A batch too big to ride along in that notice is read back
from the database instead.

- **When the read fails**, it is tried again after 250 ms, 1 s and 3 s. Each failure is logged with the session, the
  events' sequence numbers and the error, never the events themselves:
  `session <id>: could not read back seq 3-14, stored by another apiserver (attempt 1 of 4: <error>); trying again in 250 ms`.
- **Meanwhile** the session's later events wait behind it, so its streams receive them in order.
- **After four failed reads**, or 10 seconds after the notice, the apiserver gives up and logs
  `gave up reading back seq 3-14`. It tells the session's streams to fetch the transcript again: the web and the apps
  drop the part they hold and load its newest page. The owner's session lists that follow that apiserver get the
  session's row again, read from the database.
- **When its listener drops.** Each apiserver hears the others' notices on a connection of its own, which it opens
  again 2 seconds after losing it. A notice sent in between never reaches it, and the database keeps no copy.
  - Once the connection is back, the apiserver checks whether another apiserver ran meanwhile, that is, wrote its row
    in `apiserver_process` during the gap or in the 30 seconds before it. If one did, the apiserver handles every
    session it has a stream of open as if it had given up a read: the streams fetch the transcript again, and the
    owner's lists there get the session's row again.
  - It logs one line, with how long and how many sessions:
    `LISTEN/NOTIFY back after 2345 ms without it: 1 other apiserver(s) ran meanwhile and what they announced did not reach this one, so this apiserver's streams of 3 session(s) were told to re-fetch`.
  - An apiserver that is alone missed nothing. It logs that no other apiserver ran, and sends nothing.
  - A database restart drops every apiserver's listener at once, so afterwards every session stream in the deployment
    loads its newest page again, within a few seconds.
  - The owner's lists are not re-read for the sessions it has no stream of. If another apiserver changed one of them in
    those seconds, the change shows at the session's next change, or when the list is next loaded.

This was tested with Docker Compose v5.5.1. Versions have treated `extends` from a service with `depends_on`
differently. `docker compose config apiserver-2` should list both `postgres` and `apiserver` under its `depends_on`.

**Upgrades.** [Upgrading](#upgrading) with `docker compose up -d --build` recreates the other apiservers too, because
their image is the one it rebuilt. So does `/upgrade`'s script. It finds them among the services Compose lists, by
their names (`apiserver-` and a number), and recreates them once the first apiserver has applied the migrations and is
healthy. Until then they run the old code against the schema the first apiserver has just migrated.

**Background jobs.** Most background jobs run in every apiserver. They coordinate through the database, so with
several processes they repeat work but do nothing twice:

- watches, open items and managed runners;
- scheduled wakeups and session requests;
- mentions and claims.

**Recaps, approval alerts and agents' notifications** are decided on the database rows they are about, not in the
memory of the apiserver that took the call. So with several apiservers, a session's recap still asks its model once per two-minute
window, one turn's tool approvals ring the owner's phone once, and an agent's `notify` rings it at most once a minute.

**The leader's jobs** run in one apiserver at a time, the leader:

- **The reaper**, every 30 seconds: it brings back to Open the filed sessions with a question waiting on their owner,
  reaps the runs of runners gone silent, and pushes an owner whose runner went offline without saying so. Its hourly
  purge also deletes the sessions whose time in Trash is up, the lapsed runner link revocations, the rows of apiserver
  processes gone more than a day, and the mass disconnections that hold nothing any more.
- **The task scheduler's sweep** (the tasks' reconcile tick), every 60 seconds: among other steps, it replaces the
  runs held for a lost runner, starts the tasks that are ready and the scheduled tasks that are due, and gives a stalled
  task list a foreman.
- **The auto-retry sweep**, every 30 seconds: it sends a message again once its wait is up, after a failure that
  sending it again fixes, such as a quota running out, a provider error, or a runner that went away mid-turn.
- **The pull request door's re-read**, every minute: it reads again the pull requests a landing waits on, and acts on
  GitHub's answer.
- **The adaptive model tiers' job**, hourly: it evaluates the tiers once their last evaluation is a day old.
- **The file retention sweep**, hourly: it carries out the files' expiry and deletes the bytes nothing holds.
- **The weekly file scrub** (Sunday 03:00 UTC), which checks the stored files against their rows.
- **The account purge**, hourly: it erases the accounts closed long enough ago.
- **The wiki's sweeps**: one, every minute, expires the pending wiki operations whose time is up, and one deletes the
  wikis in Trash that are due.
- **The Feishu purges**: of the inbox's and the outbox's rows settled 7 days ago, and of the expired setup sessions.
- **DingTalk's connections**: every connected DingTalk app's one Stream connection, and the purge of the inbox's and the outbox's rows
  settled 7 days ago. The next leader opens the connections again when this one stops.

- **Which one.** The one that holds a PostgreSQL advisory lock, on a connection of its own. Its log says
  `now runs the reaper, the task sweep and the auto-retry sweep`, and it runs every job above. The others ask for the
  lock every 5 seconds.
- **Takeover.** When that apiserver stops or loses the database, the lock is released with its connection, and another
  apiserver takes it within a few seconds. For its first 3 minutes the new one reaps no session for a silent runner,
  as an apiserver that has just started does.
- **Heartbeats another apiserver could not write.** Each apiserver records in the `apiserver_process` table when it last
  failed to write a runner's heartbeat, and reports there every 10 seconds. The reaper reads every other apiserver's
  row. So it reaps no session for a silent runner while another apiserver's heartbeat writes are failing, or while
  another apiserver has stopped reporting.

The rest of the work of the services above (Feishu's inbox and outbox workers, for example) runs in every
apiserver. The [wiki worker](#wiki-system-model)'s timers, its model probe, its request queue and its job runs, are in
the `wiki-worker` process, not in any apiserver.

**Antigravity's pasted sign-in code and the Cursor key check** are held in the memory of the apiserver that took them.
The apiserver a runner's heartbeat lands on asks that one for them over the runner link's NATS, so they reach the runner
whichever apiserver the link gateway hands its heartbeats to.

**Before production.** Several apiservers rely on all of the following. The first is the runners'; the others are in
the apiserver, and this section says how each works:

- Every runner works over the runner link.
- The leader's jobs run in one apiserver at a time.
- Antigravity's pasted sign-in code and the Cursor key check reach the runner from any apiserver.
- Recaps, approval alerts and agents' notifications are decided on the database rows they are about.
- An upgrade recreates every apiserver.
- A batch another apiserver stored reaches a session's streams, or they are told to fetch the transcript again.
- When an apiserver's listener comes back, the session streams on it fetch the transcript again if another apiserver
  ran meanwhile.

### Database connections

Each apiserver process opens at most 12 connections to PostgreSQL:

- ten are its pool (node-postgres's default, which the apiserver keeps);
- one listens for the notices the processes send each other;
- one holds the locks that decide which apiserver runs the reaper and the other sweeps above.

The wiki worker opens as many: its pool of ten, and a listener for each of its two queues.

So N apiservers and the wiki worker need up to 12 × (N + 1) connections. With the [monitoring profile](#monitoring)
on, postgres-exporter's role `orbit_monitor` adds at most 3, its connection limit: 12 × (N + 1) + 3. The backup sidecar
and anyone working in `psql` need a few more. The default `max_connections` is 100, which is reached at about seven apiservers. Raise it,
then restart PostgreSQL:

```bash
docker compose exec postgres psql -U orbit -d orbit -c "ALTER SYSTEM SET max_connections = 200"
docker compose restart postgres
```

`ALTER SYSTEM` writes `postgresql.auto.conf` in the data directory, so the setting stays until it is reset.

**Pool in session mode only.** The apiserver sends its most frequent statement, the runner link heartbeat's, as a
named prepared statement. It is prepared once on each connection and reused after that.

- A pooler in **transaction mode** (PgBouncer's `pool_mode = transaction`) hands each transaction whichever server
  connection is free, and that connection may never have prepared the statement. Never put the apiservers behind one.
- **Connect them directly, or through a pooler in session mode**, which gives each client connection one server
  connection for as long as it lasts.

**If the database runs hot.** Every statement is sent unnamed except that heartbeat statement and any others marked
the same way (`PREPARED_STATEMENT` in `src/apiserver/src/prisma/prisma-client.ts`). PostgreSQL then parses and plans
each unnamed statement every time it runs, at about 0.21 ms of database CPU each. Naming more statements is the first
optimization left. Only statements whose text is fixed can be named:

- **First: the merged event call's five fixed statements.** They run once per call, not per event, and save about
  0.02–0.05 ms of database CPU per event: 0.04–0.1 cores at a cell's 2,000 events a second.
- **Statements whose text varies with the batch** must be rewritten to fixed text first, with arrays as parameters,
  before they can be named. These are the event insert, the session updates, and the tool-call writes. Their parse
  and plan are most of what is left of an event's database cost.

## Managed runners

Managed runners (Orbit Cloud) are off in a new deployment unless it is installed with `--managed-runners`, or an
administrator switches them on later (below). Where they are on, every account gets a runner of its own, so nobody has to register a machine before a first
session. It is a container on this host's Docker, given when the account signs in, with a data volume that keeps
its checkouts, sessions and engine sign-ins. After an hour with nothing to do it sleeps: the container stops and
the volume stays. A new message, a task that can run or a scheduled wakeup starts it again, on the same volume.
Runners that people register themselves keep working beside it.

> The production deployment on 10.66.0.3 runs managed runners on **Kubernetes**, not the Docker backend described
> below. See the [Kubernetes runbook](managed-runner-kubernetes-operations.md) and
> [the .3 deployment record](managed-runner-k3s-xfs-deployment.md). The rest of this section describes the default
> Docker backend.

### What the install sets up

`scripts/install-server.sh --managed-runners` prepares managed runners, then writes three lines into `.env`:

```dotenv
ORBIT_MANAGED_RUNNERS_ENABLED=true
ORBIT_MANAGED_RUNNERS_DIR=./data/managed-runners
COMPOSE_PROFILES=managed-runners-docker,managed-runner-firewall
```

- **The switch.** `ORBIT_MANAGED_RUNNERS_ENABLED=true` turns managed runners on in the apiserver. Absent, empty or
  `false` is off, and so is any other value, with a warning in the apiserver's log.
- **The browser switch.** `ORBIT_MANAGED_RUNNER_BROWSER_ENABLED`, off by default and written by neither the install
  nor an upgrade, offers managed runners a browser the owner can watch and take over. It is on only when it says
  `true` and managed runners are on; absent, empty or `false` is off, and any other value is off with a warning in
  the apiserver's log. Self-registered runners are never offered it. Apply a change with
  `docker compose up -d apiserver`.
- **The Docker backend.** The `managed-runners-docker` Compose profile starts `docker-channel`, the
  [restricted Docker channel](../deploy/managed-runner/docker-channel/README.md): the only process given the Docker
  socket. It makes each runner's container and volume from its own template and touches nothing it did not make.
  The apiserver reaches it through a socket in `data/managed-runners` and is never given the Docker socket.
- **Their files.** `data/managed-runners` (mode 0700) holds the channel's token, its configuration
  (`channel.json`) and the apiserver's managed runner profile (`profile.json`, `"backend": "docker"`). The profile
  gives each runner 2 CPUs, 4 GiB of memory with its `/tmp` counted in it, 4096 processes and a 20 GiB volume, and
  the channel refuses anything above its own ceilings. The pool is what this host has, less a quarter of its CPU
  and memory and a tenth of the disk Docker's volumes live on, whichever filesystem the checkout is on; a runner
  that does not fit waits until another one sleeps. The channel also makes no more containers than one per CPU and
  per GiB of this host's memory, whichever is fewer, and deletes no volume unless an operator turns that on. To
  change these, edit both files and run `docker compose up -d --force-recreate docker-channel apiserver`
  ([where each setting lives](managed-runner-docker-operations.md#where-each-setting-lives)).
- **The image.** The script builds the managed runner image from
  [deploy/managed-runner/image](../deploy/managed-runner/image/Dockerfile) on this host, as
  `orbit-cloud-runner:local`, and pushes it nowhere. Both files name it by its local image ID. To use an image
  built elsewhere from a commit you reviewed, load it with `docker load` and pass `--managed-runner-image <image>`.
- **Their network.** `orbit-cloud-runners`, an IPv4-only bridge network on which containers cannot reach one
  another. A runner reaches the internet (its model's endpoint, Git hosts) and reaches this deployment the way a
  runner on another machine does: through the gateway's published port 2086, at the host's address on that network.
  It reaches neither another runner nor the stack's own containers.
- **Their firewall.** The `managed-runner-firewall` Compose profile starts `managed-runner-firewall`, which keeps rules
  on this host's iptables for that network: a runner reaches the gateway's port, DNS and public addresses, and nothing
  else of this host or the private networks behind it ([Isolation and its limits](#isolation-and-its-limits)). Before
  writing anything the install checks that this host can carry the rules; then it applies them once and checks from
  the network that this host and a private address are refused and that DNS still resolves, and once the stack is up
  that the gateway's port is reached. Where any of that fails it stops and says why.
- **Their server address.** `profile.json` gives each runner `http://<gateway of orbit-cloud-runners>:2086`. A
  runner sends its credential with every request, and a managed runner accepts plain HTTP to any private address,
  so keep `runner.serverUrl` on this host's own address on that network, or make it `https://`. Never point it at
  another machine over plain HTTP, a LAN address included.

The first account, the administrator created at `/setup`, is given its runner when it signs in. The runner takes
sessions once a runtime is signed in on it; until then it reports that none is installed and signed in.
Without `--managed-runners` the install writes `ORBIT_MANAGED_RUNNERS_ENABLED=false` and prepares none of the above
(`--no-managed-runners` says the same explicitly).
`--no-managed-runner-firewall` installs managed runners without their firewall and leaves this host's firewall alone:
`COMPOSE_PROFILES` then names `managed-runners-docker` alone, `.env` carries a note that the firewall is off, and the
install says so as it starts and as it ends. Read [Isolation and its limits](#isolation-and-its-limits) before
choosing it.

### Who gets one

Every account, including the ones open sign-up creates ("Anyone with a Google account" under
[Who can sign in with Google](#who-can-sign-in-with-google)), except a disabled one. Disabling an account
(**Admin → Users → Disable**) stops its runner from being given, started or woken, and puts a running one to sleep
with its volume kept.

### Isolation and its limits

Read this before opening sign-up on a deployment with managed runners. A managed runner is a container, and every
container shares this host's kernel: with every other managed runner and with the Orbit stack itself. The channel
makes each one from the same template: an unprivileged user, every capability dropped, no privilege escalation, a
read-only root filesystem, limits on CPU, memory, processes and disk, no host directory and no Docker socket. Its
`/tmp` is executable, as builds and `go test` need, and `nosuid` and `nodev`; on Docker older than 27 it stays
`noexec`.
Managed runners cannot reach one another on their network. That keeps honest users apart and contains their
mistakes. It is not a strong boundary against a malicious user: a flaw in the kernel or the container runtime lets
code in one container reach the host, other people's runners and data, and this deployment's secrets. Where anyone
can sign up, that risk comes with the deployment, and accepting it is the deployer's decision. Where it is not
acceptable, switch managed runners off or keep sign-up to people you trust.

Without a firewall, a runner can also reach every service this host listens to on an address other than loopback
(sshd and rpcbind, on the host task D5 measured), and through the host the private network it sits on. So the install
firewalls the managed runners' network on this host: from it a runner reaches the gateway's published port at the
network's gateway address (how it reaches this deployment), DNS, and public addresses. Every other port of this host,
on any of its addresses, is refused, and so are private (10/8, 172.16/12, 192.168/16), shared (100.64/10), link-local
(169.254/16, the cloud metadata address among them), loopback and reserved addresses behind it, and anything IPv6.
The rules match only traffic from that network's bridge: no other container and no service of this host is affected.
`managed-runner-firewall` keeps them: it checks them every 10 seconds, writes again what changed, and writes them anew
after this host restarts; Docker's own restarts leave them in place. The Docker channel starts no runner container
while the firewall does not report them in force, so a runner never starts unprotected. What a runner reaches, how to
check the rules, let runners reach an internal model endpoint, turn the firewall off and remove its rules:
[the managed runners' firewall](managed-runner-docker-operations.md#the-managed-runners-firewall).

That firewall is the Docker backend's. Managed runners on Kubernetes get the same limit from a NetworkPolicy the
cluster operator applies to the runner namespace:
[deploy/managed-runner/network](../deploy/managed-runner/network/README.md).

On Kubernetes there is also a stronger boundary than a container, **off by default**: a runner in a virtual machine with a
kernel of its own, so a flaw in the host's kernel is no longer one step away from the code in it. It needs a dedicated
Debian 13 node with KVM and a CPU with one thread per core, Ceph storage, and a storage plugin that is root on that node. It
covers only the runners an administrator moves to it; the others, and every runner on Docker, stay containers with the limits
above. [deploy/managed-runner/blk-csi](../deploy/managed-runner/blk-csi/README.md) has the manifests and the runbook. An
install or upgrade never applies them.

The firewall needs Docker's iptables (or iptables with firewalld) firewall backend, nft or legacy iptables underneath,
and Docker run as root. With rootless Docker, Docker's nftables backend, or `"iptables": false`, the install stops
before it writes anything. A cloud provider's firewall or security groups are neither changed nor needed. The firewall
decides where a runner's packets may go; it is not a boundary against a flaw in the kernel or the container runtime,
which the paragraph above is about.

Installing with `--no-managed-runner-firewall`, or turning the firewall off later, gives every account's runner this
host's services and the private networks behind it again: anyone who can sign in can probe and reach them from code
in their runner. Choose it only where those are firewalled otherwise, or where every account is trusted with them.

### Their storage

A managed runner keeps its sessions' checkouts on its data volume, 20 GiB by default (`storage.capacity` in
`profile.json`; on this Docker backend a resize does not change it — on Kubernetes the volume follows the runner's
CPU, `storage.diskGiBPerCore`). The channel stops a runner whose volume holds more than its limit (`VOLUME_OVER_LIMIT`), and the
runner reclaims checkouts before that:

- **Against the volume, not the host's disk.** The apiserver relays the channel's latest measurement of the volume
  to the runner with each heartbeat answer, and the runner judges free space by what the volume has left under its
  limit.
- **The floor** is the owner's **Keep Free** when one is set, and a quarter of the volume's limit otherwise: 5 GiB
  of 20 GiB. The default is worked out for each heartbeat answer and never stored, so the runner's page shows Keep
  Free only as its owner set it, and auto-run, which holds ready tasks while a runner's disk is under its floor,
  applies only that.
- **Before a new checkout** that would leave less than the floor free, the runner makes room for it first. Below
  the floor it reclaims resting sessions' checkouts however recently they were written, the oldest first, when
  nothing in them would be lost; each comes back at its session's next message.
- **A checkout is never refused,** and a session at work, or whose engine is still warm (up to four hours after
  its turn), keeps its checkout. So the volume has to hold the workspace and its runner's Max Concurrent + 1
  session checkouts, with what they install and build. The default profile (20 GiB, Max Concurrent 4) holds that
  for a repository the size of Orbit's, whose checkout is about 1.75 GiB, or 0.93 GiB with the paths it leaves out.
- **Clones count at full size.** Docker sizes a volume by adding up its files' apparent sizes, so the channel's
  limit counts a cloned file as much as a copy. Putting Docker's data root on XFS (`reflink=1`) or btrfs saves this
  host's disk, not an account's limit. A repository's `.orbit/checkout-exclude` lowers both.

All of this needs managed runners switched on: with `ORBIT_MANAGED_RUNNERS_ENABLED` off, a runner gets neither the
volume's measurement nor the default floor. The details and the runner's log lines are in
[the runbook](managed-runner-docker-operations.md#session-checkouts-and-the-volumes-limit).

### Turn them off or on

Managed runners are switched in `.env`, and only there. An upgrade never writes these lines.

- **Off:** set `ORBIT_MANAGED_RUNNERS_ENABLED=false` and recreate the apiserver with `docker compose up -d apiserver`.
  From then on no account is given a runner, and none is started or woken. Nothing is stopped or deleted: a runner
  that is running keeps running, every volume stays, and switching them on again carries on from where they were.
- **On again:** set `ORBIT_MANAGED_RUNNERS_ENABLED=true` and run `docker compose up -d apiserver`.
- **On, for a deployment installed without them:** every deployment installed before managed runners existed, and
  one installed without `--managed-runners`. Upgrade it first, then, from its checkout:

  ```bash
  scripts/install-server.sh --enable-managed-runners
  ```

  This prepares managed runners as a fresh install does, their firewall included, writes the three lines into `.env`
  (replacing an `ORBIT_MANAGED_RUNNERS_ENABLED=false` line, adding its profiles to a `COMPOSE_PROFILES` line the
  deployment already has, and leaving every other line as it was), starts
  `managed-runner-firewall` and `docker-channel`, and recreates the apiserver from the image it already runs. Add
  `--no-managed-runner-firewall` to leave this host's firewall alone.
- **Their firewall, for a deployment that has managed runners without it:** one installed before the firewall
  existed, or with `--no-managed-runner-firewall`. Upgrade it first, then run
  `scripts/install-server.sh --enable-managed-runner-firewall`. Turning the firewall off and removing its rules are in
  [the runbook](managed-runner-docker-operations.md#turn-it-off).

### Sandboxes

With managed runners on Kubernetes, a deployment can also offer agents **Orbit Cloud sandboxes**: a disposable
machine from any public container image, run under gVisor in its own namespace, with its own volume and no route to
the cluster's private network ([design](sandbox-design.md)). They are off unless `.env` says
`ORBIT_MANAGED_RUNNER_SANDBOX_ENABLED=true`, and neither the install nor an upgrade writes that line. Under the Docker
backend they stay off, with one warning in the apiserver's log.

Switching them on takes work on the cluster that Orbit does not do for you:

- gVisor and its containerd shim on every node, and k3s's network policy controller left on;
- the objects in [deploy/managed-runner/sandbox](../deploy/managed-runner/sandbox/README.md): the namespace, the
  `gvisor` RuntimeClass, the StorageClass, the egress NetworkPolicy, the ResourceQuota that holds the sandboxes'
  totals, the manager's own ServiceAccount and Role, and two admission webhook configurations;
- the release's sandbox images in your registry (`deploy/two-stage/publish-sandbox-images.sh`), and a `sandbox`
  section in the managed-runner profile naming them, the manager's kubeconfig, your hosts' public addresses to refuse,
  and the addresses a sandbox's network check must find refused.

In short, once the cluster is prepared:

- **Enable:** set `ORBIT_MANAGED_RUNNER_SANDBOX_ENABLED=true` in `.env`, then `docker compose up -d apiserver`.
- **Check:** within about a minute, `docker logs orbit-apiserver 2>&1 | grep 'sandbox readiness'` shows the runtime,
  the storage and the network ready (a line is written only when one changes). The network is proven by a canary Pod,
  and nothing starts until it has passed.
  `kubectl -n orbit-cloud-sandboxes describe resourcequota sandbox-budget` shows what the sandboxes hold of their
  totals; `kubectl edit` changes them.
- **Turn off:** set the switch to `false` and `docker compose up -d apiserver`. Every running sandbox is stopped and
  the stopped ones' volumes are kept until their 30-day purge. Keep the profile's `sandbox` section and the cluster
  objects until none is kept.

[The sandbox runbook](sandbox-operations.md) gives each step, the refusal codes, a check from inside a sandbox, and
what to do when a public address of yours changes.

Once they are on, each account also has a switch of its own, which only its owner turns: **Settings → Sandboxes**, on
by default. Off, that account's running sandboxes stop (their volumes kept the same 30 days) and its agents cannot
create or wake one until the owner turns it on again. The page also lists every sandbox the account has had, each
with its history, and the account's usage in **core-hours** (CPU cores requested × hours running) per calendar month.
Nothing in `.env` sets any of this; [the runbook](sandbox-operations.md#an-accounts-own-switch-and-its-usage) says how
an operator reads it.

An account has no running cap (submissions queue when the ResourceQuota is full) and keeps at most 1000 sandboxes,
running and stopped together. A create at 1000 kept is not refused while any stopped sandbox exists: it deletes the
account's oldest stopped sandbox to make room (recycling), and never a running or queued one. This limit is not a
setting. All accounts together are bounded by the ResourceQuota you set, which is usually reached first;
[the runbook](sandbox-operations.md#an-accounts-limits-and-recycling) says what each looks like.

### What an upgrade does

An upgrade (the `/upgrade` skill's script, or the steps under [Upgrading](#upgrading)) never writes `.env`, so
managed runners stay as they were: off on a deployment whose `.env` does not switch them on, which is every
deployment installed before them. There `/upgrade` builds and recreates exactly what it did before managed runners
existed, and writes nothing under `data/`.

`/upgrade` never builds, starts or recreates `managed-runner-firewall`, and changes no rule on this host's firewall:
a deployment without the firewall gets none, and one with it keeps its service and rules as they were. Add it to a
deployment with `scripts/install-server.sh --enable-managed-runner-firewall`.

Where the managed runner profile names channel hosts on other machines only
([Managed runners on another host](#managed-runners-on-another-host)), `/upgrade` builds no managed runner image and
leaves `channel.json` and `profile.json` as they are, even if `.env` still lists the `managed-runners-docker` profile;
after the other services it prints the image each host's channel reports. Each channel host then takes the same
commit with its own kit (`remote-host.sh upgrade <commit>`). A profile with a socket path or a loopback URL in it has a
channel on this host, and gets the steps below.

Where `.env` turns on the `managed-runners-docker` profile, `/upgrade` also keeps the managed runners current. The
runner in their image never updates itself, so each upgrade:

1. stops before building anything unless `channel.json` and `profile.json` are in the managed runners' directory,
   as Compose binds it into `docker-channel`;
2. rebuilds `docker-channel` with the other images, then the managed runner image from this checkout, as
   `orbit-cloud-runner:local`, on this host and pushed nowhere;
3. when the image ID is new, writes it into both files (the channel's `image`, the profile's `runner.image`), each
   file replaced whole by a rename;
4. recreates the other services, then the apiserver if that did not recreate it, and with it any
   [other apiservers](#several-apiservers), then `docker-channel`, last. Both read their file only as they start.
   Until the channel serves the image the apiserver's profile names, the apiserver starts no runner and only waits;
   in the other order, a channel already on the new image would refuse the previous apiserver and fail a runner it
   was starting.

Nothing a managed runner is doing is interrupted. A container keeps the image it was made from: the upgrade does not
stop, drain or restart it, and the channel still reads, stops and removes containers of the previous image. Each
runner moves to the new image with its next container, the one the wake after its next sleep makes, on the same
volume and with the same runner. A sleep comes after an hour with nothing to do, or sooner when its owner asks for
one through the API (`POST /api/managed-runner/sleep`), and only while nothing runs on it; one container per volume
and the stop proof are as for any sleep. A container of the previous image that was made and never started is never started: the
channel removes it and makes a new one from the current image.

The exception is a runner from before the runner link's client, in a container made before about 2026-10-25. This
version takes the runner daemon's calls over the [runner link](#runner-link) alone ([Old runners](#old-runners)) and
answers each of that runner's calls 426, and what happens next depends on whether it is busy:

- **Idle**, or with a slot free, it asks for work, takes the 426 as final and exits. The manager starts it again from the
  current image, on the same volume and with the same runner, as after any stop: in the drill of 2026-11-06 it was
  `READY` on the link 40 seconds after the new apiserver started, and its session answered the next message at once.
- **Busy**, every slot taken by a turn, it asks for no work and keeps going, unheard. The server sees nothing more of
  those turns, and its owner sees the runner offline. The reaper fails their sessions (`runner offline`): after 10
  minutes 45 seconds where every runner fell silent at once, as in the drill, and sooner where others are still heard.
  Once the runner has been silent for those 10 minutes 45 seconds, the manager asks the channel to stop the container,
  waits for Docker's report that it exited, and starts the next generation from the current image, which works over
  the link. The wait is as long as the reaper holds the silence of runners that lose contact together, so an outage
  that silences every runner at once, such as the apiserver or the link gateway restarting, stops none of them.

What a busy runner does after the upgrade is lost to its sessions. In the drill, each of two agent turns ran 46 tool
steps; the server holds the first 10, and the other 36, 12 commits among them, ran unseen for 11 minutes before the
container was stopped. Both sessions ended `FAILED`, so a new message to either is refused, and those commits were made
only in each session's worktree on the runner's volume. So before you upgrade to this version from one that still takes
runners' calls over HTTPS, let every managed runner from before the link client finish its turns. On a deployment already at a version from after 2026-10-25, you can also stop
each such container once it is idle (`docker stop mr-<runner id>`), and the manager makes its next one from the current
image, which has the link client. The `docker ps` command a few paragraphs below lists the containers and their images.

The apiserver logs the first line below at each pass, every few seconds, until Docker reports the exit, then the
second:

```text
WARN [ManagedRunnerManager] managed runner <mapping id>: READY, its container <instance uid> of generation 1 made from a previous image (sha256:…) and silent since <time>, on a server that takes runners over the link alone; asking it to stop, so that the next generation starts from the current image
WARN [ManagedRunnerManager] managed runner <mapping id>: POD_TERMINATED: container <instance uid> of generation 1 stopped in READY with exit code 0, not out of memory; starting generation 2 on the same volume in 8 s (attempt 1 of 5)
```

Until the new container is ready, its owner reads "The runner instance stopped, so it is being started again on the
same data volume." A container that ends without Docker's report of its exit, or disappears, is not replaced: the
runner waits in `FENCING`, as for any [container that vanished](managed-runner-docker-operations.md#a-runners-container-vanished-without-dockers-report).
A runner that still reports in is never stopped for its image, and a silent one on the current image is left as it
is. The manager takes Docker's report of a `docker stop` you ran as it takes any other, and starts the next generation
from the current image.

`/upgrade` deletes no image, and Docker keeps whatever a container still runs. What happens to the previous image
then depends on Docker's image store:

- In the containerd image store, which a fresh Docker 29 uses (`docker info` lists `io.containerd.snapshotter.v1`),
  the previous image loses its name as soon as the new one takes the tag: `docker image ls` no longer shows it and
  nothing new can be made from it, but containers made from it keep running on it, and its storage goes when the
  last of them is removed. Nothing is left to delete.
- In the classic store it stays as an untagged image. Docker refuses to remove it while any container, running or
  stopped, was made from it, and `/upgrade --prune` (`docker image prune -f`) removes it once none is.

Either way it is gone once every runner has slept once. To see which runners still run a previous image, list the
managed runner containers with their images:

```bash
docker ps -a --filter label=orbit.managed-runner.instance --format '{{.Names}} {{.Image}}'
```

The layers of every image an upgrade rebuilds also stay in Docker's build cache until `docker builder prune`.

If an upgrade stops between writing the files and starting both services on them, `data/managed-runners/.image-switch`
names the image, and the next `/upgrade` starts the apiserver and the channel again whatever it builds.

Every new commit gives a new image, since the image is stamped with the commit it was built from, and so a few
minutes of building on each upgrade: the build's package step runs again, which needs the network.

Each runner's data is on a Docker volume, `mr-data-<runner id>`, on this host's disk alone. The Postgres backups
above do not include it, and neither switching managed runners off nor disabling an account deletes it. Back the
volumes up, restore them, and handle a full disk, a memory limit, a channel or apiserver outage and a host restart as
[Managed runners on Docker: backup, restore and failure handling](managed-runner-docker-operations.md) describes.

### An internal route for managed runners on Kubernetes

Where managed runners run on a Kubernetes cluster that shares a private network with this deployment, and the public
route goes through a CDN, the runners can reach the server over that network instead. It is a split horizon: runner
Pods resolve the **public** host name to a **private** address of this host, where the web gateway serves the same
routes with a publicly trusted certificate for that name. Nothing else changes: `runner.serverUrl`, `PUBLIC_ORIGIN`
and every link a runner is given stay the public ones, and runners anywhere else keep the public route.

Four steps, in this order. Each leaves the deployment working if the next never happens.

1. **Limit runner egress** ([deploy/managed-runner/network](../deploy/managed-runner/network/README.md)): without that
   NetworkPolicy, opening the internal address to runner Pods would be one more private address among many.
2. **The gateway's internal listener and its certificate**
   ([gateway/internal-listener](../gateway/internal-listener/README.md)), reachable from the cluster's nodes only.
3. **The hole and the profile field.** Give the runner policy its one rule for the listener, the address as a `/32`
   and TCP 443 ([the deployment's internal address](../deploy/managed-runner/network/README.md#the-deployments-internal-address)),
   and check it with `verify.sh --reached`. Then add to the manager's profile, under `runner`:

   ```json
   "hostAliases": [{ "ip": "10.66.0.4", "hostnames": ["orbit.example.com"] }]
   ```

   The names reach a VM runner's guest as well. They must include `runner.serverUrl`'s host, and that URL must be `https`: the certificate for the public
   name is what proves the private address is this deployment. A Docker profile that names the field is refused,
   as the Docker channel gives a runner no host entries. The apiserver reads the profile at its start; a running
   runner Pod keeps its route, and each one takes the alias at its next start, which also makes the rollout one
   runner at a time. Where the runner link has [a host name of its own](#a-link-gateway-of-its-own), add that name
   to the same entry and render the listener's
   [link server](../gateway/internal-listener/README.md#the-runner-link), or the link stays on its public route.
4. **The Drive plugin**: the same alias in [its DaemonSet](../deploy/managed-runner/drive-csi/README.md#network) and
   the same hole in its policy, so the Drive's uploads take the route too.

What changes for the operator:

- **The region check reads unknown** for those runners: requests on the internal listener carry no `CF-IPCountry`,
  and unknown counts as allowed ([Claude region check](configuration.md#claude-region-check)). A runner keeps its
  last decided result for 24 hours, then reads unknown. Only take the route where those runners' current result is
  allowed: they all leave from the cluster's addresses, so the check tells nothing new about them.
- **They share one source address**, the node's on the private network. An access token used inside one of them
  records that address as where it was last used, a device sign-in started there shows it as the visitor's address,
  and `/shared` links fetched from them share one per-visitor budget. No runner route is limited by address.
- **`TRUSTED_PROXIES` must not cover the node's private address**, or code in a runner could write its own
  `X-Forwarded-For` and `CF-IPCountry` and be believed.

**Check** from a runner Pod started after the change: `getent hosts <public name>` prints the private address,
`curl -sS -o /dev/null -w '%{remote_ip} %{ssl_verify_result}\n' https://<public name>/healthz` prints it and `0`, and
the gateway's access log shows the node's private address as the source of `/api/runner/` requests.

**Switch it off** in the reverse order: take the field out of the profile and restart the apiservers, then put the
runners that started in between to sleep and wake them; then the Drive plugin's alias and hole; then the runner
policy's rule. A Pod with the alias and without the rule has no server.

### Managed runners on another host

The runners' containers and volumes can live on other machines than the server, each one a **channel host**. The
server's apiserver then reaches each host's Docker channel over a private link, and the runners reach the server
the way any runner on the internet does, at its public `https://` address. The design record is
[docs/managed-runner-remote-host-design.md](managed-runner-remote-host-design.md).

```text
server (10.66.0.1)                                   channel host (10.66.0.3)
apiserver ── HTTP + bearer token, private link ──▶  docker-channel   listens on 10.66.0.3:7300 only, for 10.66.0.1 only
  profile.json: docker.hosts[].channel.url            managed-runner-firewall   rules on this host
                                                      orbit-cloud-runner image   built here, from the server's commit
                                                      mr-<runner> containers ── https://<server> ──▶ the server
```

What a channel host needs:

- A private address the server reaches it at, on a link you trust: a WireGuard or other encrypted tunnel, not a LAN
  others share. The channel speaks plain HTTP with a bearer token, and answers only the source addresses you name.
- Docker with the Compose plugin, rootful, on its iptables firewall backend, as for the
  [managed runners' firewall](#isolation-and-its-limits) on a single host. No deployment with managed runners on the
  same host: the kit's containers have the same names (`orbit-docker-channel`, `orbit-cloud-runner-firewall`).
- A checkout of this repository, for the kit to build from, and root.
- The server at a public `https://` address its runners can reach. The firewall refuses every private address, so a
  runner never reaches the server over the private link, and the profile refuses a plain `http://` `runner.serverUrl`
  once a host is remote.

Every container on a channel host shares that host's kernel with whatever else it runs, as on a single host
([Isolation and its limits](#isolation-and-its-limits)). The firewall closes the network paths, not that one.

#### Install a channel host

On the channel host, as root, from the checkout:

```bash
deploy/managed-runner/remote-host/remote-host.sh install --listen 10.66.0.3 --allow-peer 10.66.0.1 --commit <the server's commit>
```

`--listen` is the host's own private address the channel listens on (in 10/8, 172.16/12, 192.168/16 or 100.64/10;
the channel refuses `0.0.0.0` and public addresses), `--allow-peer` the address the server's connections come from
(repeat it for several apiserver hosts). `--port` (7300) and `--instance` (`orbit-<8 hex>`, the label of everything
the channel makes) are optional; without `--commit` it builds the checkout as it is, which must have no uncommitted
changes. It then does what a single host's install does for its managed runners, with the same code
(`deploy/managed-runner/host.sh`):

1. checks that the host can carry the firewall's rules, makes the `orbit-cloud-runners` network, and builds the
   managed runner image as `orbit-cloud-runner:local`, pushed nowhere;
2. writes `data/channel-host` (mode 0700): the channel's `token`, `channel.json` (listening on `--listen` for the
   `--allow-peer` addresses alone, naming the image by its ID) after the channel's own check of it, `firewall/config.json`,
   and `compose.env`, which names the directory for
   [deploy/managed-runner/remote-host/compose.yml](../deploy/managed-runner/remote-host/compose.yml);
3. applies the firewall's rules once and checks from the runners' network that this host and private addresses are
   refused and that DNS resolves;
4. starts `managed-runner-firewall` and `docker-channel`, the channel in the host's network namespace;
5. prints the entry for the server's profile and where the token is:

   ```text
   { "instanceId": "orbit-1a2b3c4d", "channel": { "url": "http://10.66.0.3:7300" }, "tokenFile": "/var/lib/orbit-cloud-runners/orbit-1a2b3c4d.token" }
   ```

`remote-host.sh status` says what runs there: the instance and its listener, the image `channel.json` names and the
commit it was built from, both services, the firewall's status, and the runner containers and data volumes.

#### Point the server at it

On the server, managed runners are switched on in `.env` without the `managed-runners-docker` profile, which would
start a channel on the server itself:

```dotenv
ORBIT_MANAGED_RUNNERS_ENABLED=true
ORBIT_MANAGED_RUNNERS_DIR=./data/managed-runners
```

Copy the channel host's `data/channel-host/token` into the server's `data/managed-runners` as `<instance>.token`
(mode 0600, the directory 0700), and write `data/managed-runners/profile.json` with every host under `docker.hosts`:

```json
{
  "schemaVersion": 1,
  "valueKind": "actual",
  "backend": "docker",
  "environmentId": "orbit-prod",
  "clusterKey": "orbit-prod",
  "resourceProfileId": "docker-default",
  "docker": {
    "hosts": [
      { "instanceId": "orbit-1a2b3c4d", "channel": { "url": "http://10.66.0.3:7300" }, "tokenFile": "/var/lib/orbit-cloud-runners/orbit-1a2b3c4d.token" }
    ]
  },
  "storage": { "capacity": "20Gi" },
  "runner": {
    "image": "channel",
    "serverUrl": "https://orbit.example.com",
    "maxConcurrent": 4,
    "tmpSizeLimit": "1Gi",
    "resources": { "cpu": "2", "memory": "4Gi", "pids": 4096 }
  },
  "lifecycle": {
    "maxAttempts": 5, "backoffBaseSeconds": 10, "backoffMaxSeconds": 300, "startupDeadlineSeconds": 1800,
    "requestTimeoutSeconds": 60, "leaseSeconds": 60, "pollIntervalSeconds": 5, "heartbeatFreshSeconds": 120,
    "idleSeconds": 3600, "capacityRetrySeconds": 60, "drainSeconds": 600
  }
}
```

`"image": "channel"` takes the image each channel reports in `/v1/info`, so a channel host's upgrade changes one file,
its own `channel.json`; the apiserver still checks that the channel is the instance the profile names. A pinned
`"sha256:…"` works too, and must then be copied from the channel host after each of its upgrades: until it matches, the
apiserver makes no runner there. `runner.serverUrl` is the server's public `https://` origin. Then
`docker compose up -d --force-recreate apiserver`. The apiserver says at start whether managed runners are on
(`docker compose logs apiserver | grep 'managed runners are'`), and each host's pool is what that host has, less a
quarter of its CPU and memory and a tenth of its volumes' disk, unless the entry's `capacity` (or else the profile's)
states a dimension outright.

#### Add a host, drain one

To add a host, install it as above, add its entry to `docker.hosts`, copy its token, and recreate the apiserver. A new
account's runner goes to the host with the most room left in its pool, skipping draining hosts, and stays there: its
volume is on that host's disk. A host whose channel cannot be reached stops only its own runners (`CHANNEL_UNREACHABLE`);
the others go on.

To take a host out of use, add `"draining": true` to its entry and recreate the apiserver. No new runner is placed
there; the runners already there keep running on it and waking there. Nothing moves them: moving a sleeping runner is
a backup of its volume on the old host and a restore on the new one
([the runbook](managed-runner-docker-operations.md#on-a-channel-host)), which is not automatic yet. Drop the entry only
once `remote-host.sh status` on that host shows no data volume, since a runner whose host is not in the profile has
nowhere to run.

#### Upgrade

In this order, with the same commit:

1. **The server**, with `/upgrade` as always. On a profile whose channel hosts are all remote it builds no managed
   runner image and writes neither `channel.json` nor `profile.json`; at the end it prints the image each host
   reports, as the apiserver reaches it.
2. **Each channel host**, with the commit the server now runs:

   ```bash
   deploy/managed-runner/remote-host/remote-host.sh upgrade <commit>
   ```

   It checks that commit out (fetching it from `origin` if it is not there), rebuilds the channel, the firewall and the
   managed runner image, and, where the image ID is new, writes it into `channel.json` as `/upgrade` does on a single
   host: the file replaced whole by a rename, `data/channel-host/.image-switch` marking a switch not yet started on.
   It then recreates the firewall if its image changed (its rules stay in force meanwhile) and the channel, and
   prints its status. With `"image": "channel"`, the apiserver reads the new image from `/v1/info` before it
   makes its next container there; nothing on the server changes.

Running runners are not interrupted on either side: each moves to the new image with its next container, as on a single
host ([What an upgrade does](#what-an-upgrade-does)).

## Multi-user Linux machines

A Linux machine that several people use can carry a runner for each of their accounts. Each runner is a process of
its own account, with its own credential, heartbeat and sessions, runs that account's own copy of orbit, updates that
copy itself, and drains on its own when it stops. Root is needed once, to set the machine up. From then on, every
account registers, checks and removes its own runner without sudo. A machine that is not set up keeps the
single-account flow of [Register a runner](#4-register-a-runner), and macOS is not affected.

[scripts/hostd-e2e.sh](../scripts/hostd-e2e.sh) runs every command in this section, with the same arguments, on a
real systemd with no sudo installed (root runs the ones shown with `sudo` itself), and marks each one with the
heading it comes from.

### Set up the machine once

The machine runs a host broker, hostd, as root. It is what starts and stops each account's runner, so that no account
needs sudo for it. The broker runs one binary, `/usr/local/bin/orbit`, and no other: a regular file root owns and only
root can write, in directories only root can write all the way up to `/`. The accounts' runners do not run it. Each
runs its account's own `~/.orbit/bin/orbit`.

[install.sh](../src/web/public/install.sh) does not put the broker's copy in place: it installs into
`~/.orbit/bin/orbit` of whichever account runs it, root included, with a `~/.local/bin/orbit` launcher linked to it.
So first, as the account that ran install.sh, put a root-owned copy at `/usr/local/bin/orbit`:

```bash
sudo install -o 0 -g 0 -m 0755 ~/.orbit/bin/orbit /usr/local/bin/orbit
```

Then, once, set the machine up from that copy:

```bash
sudo /usr/local/bin/orbit host setup --server https://orbit.example.com
```

`--server` is the deployment's `PUBLIC_ORIGIN`. After these two commands, no account needs root to register, check,
remove or update its runner. Setup writes five files, each one whole every time it runs, so running it again is safe:

- `/etc/systemd/system/orbit-runner@.service`: the template every account's runner is an instance of,
  `orbit-runner@<user name>.service`. The instance name is the account's user name escaped by systemd's own rule,
  the one `systemd-escape` prints, which can be undone, so no two accounts share a unit: `alice` and `test.user` stay
  as they are, and `test-user` becomes `test\x2duser`, its runner `orbit-runner@test\x2duser.service`. The instance
  runs as that account (`User=%I`) and starts the account's own copy
  (`ExecStart=/bin/sh -c 'exec "$HOME/.orbit/bin/orbit" run'`, with `$HOME` from the passwd database).
  `Restart=always` brings a runner back when it exits, and `KillMode=mixed` with `TimeoutStopSec=180` lets it drain
  when it stops.
- `/etc/systemd/system/orbit-hostd.socket`: the host broker's socket, `/run/orbit/host.sock`, mode 0666. Setup
  enables and starts it.
- `/etc/systemd/system/orbit-hostd.service`: the host broker, `/usr/local/bin/orbit hostd`, run as root. The socket
  starts it when an account's `orbit` connects, and it exits after 30 quiet seconds.
- `/usr/lib/tmpfiles.d/orbit-hostd.conf`: recreates `/run/orbit` at every boot, for the socket to listen in.
- `/etc/orbit/config.json`: the control plane the machine belongs to, `{"server":"https://orbit.example.com"}`. The
  broker installs updates of its own binary from this server and from no other.

It then creates `/run/orbit`, reloads systemd and starts the socket:

```text
Created symlink /etc/systemd/system/sockets.target.wants/orbit-hostd.socket → /etc/systemd/system/orbit-hostd.socket.

✓ this host is set up for Orbit runners.
  Broker:  orbit-hostd.socket (socket-activated; /run/orbit/host.sock), running /usr/local/bin/orbit
  Runners: orbit-runner@<user>.service, one instance per Linux user,
           each running that user's own ~/.orbit/bin/orbit
  Server:  https://orbit.example.com

  Every user on this host can now run `orbit register` without root.
```

Run without root, it changes nothing and says what to run instead:

```text
orbit host: setup writes machine-wide systemd units and must run as root — re-run: sudo /usr/local/bin/orbit host setup --server https://orbit.example.com
```

Run without root from any other copy, such as the account's own one where install.sh put it, it names the copy to put
in place first, since setup would refuse to run from that copy under sudo too:

```text
orbit host: setup writes machine-wide systemd units, so it must run as root and from /usr/local/bin/orbit, the one binary the host broker runs, rather than /home/alice/.orbit/bin/orbit.
Put a root-owned copy in place, then set the host up from it:
  sudo install -o 0 -g 0 -m 0755 /home/alice/.orbit/bin/orbit /usr/local/bin/orbit
  sudo /usr/local/bin/orbit host setup --server https://orbit.example.com
```

Setup refuses any binary other than `/usr/local/bin/orbit` before it writes or runs anything. Root's own copy, where
install.sh puts it, is one:

```text
orbit host: refusing to set this host up with /root/.orbit/bin/orbit: the host broker runs only /usr/local/bin/orbit.
It runs as root, so it runs one binary, the root-owned copy at /usr/local/bin/orbit that hostd's updates replace; every account's runner runs that account's own ~/.orbit/bin/orbit instead.
Put a root-owned copy in place, then set the host up from it:
  sudo install -o 0 -g 0 -m 0755 /root/.orbit/bin/orbit /usr/local/bin/orbit
  sudo /usr/local/bin/orbit host setup --server https://orbit.example.com
```

It also refuses a binary an account could change, since the broker would run it as root. An account's own copy is
one, which the account, or any agent it runs, can replace, whether setup runs from it or through the link to it that
earlier releases of install.sh made `/usr/local/bin/orbit`:

```text
orbit host: refusing to set this host up with /home/alice/.orbit/bin/orbit: it belongs to uid 1000 rather than root.
The host broker would run this binary as root, so no account may be able to change it: it has to be a regular file root owns and only root can write, in directories only root can write, from its own up to /.
Put a root-owned copy in place, then set the host up from it:
  sudo install -o 0 -g 0 -m 0755 /home/alice/.orbit/bin/orbit /usr/local/bin/orbit
  sudo /usr/local/bin/orbit host setup --server https://orbit.example.com
```

In both, the first command puts a copy root owns at `/usr/local/bin/orbit`, in place of any link there, and leaves the
copy it was made from as it was. A directory its group can write is refused too. Older Debian installs have
`/usr/local` and `/usr/local/bin` owned by `root:staff` with mode 2775, which would let any member of `staff` put
another binary in place, so setup names every such directory (the mode it reports leaves out the setgid bit):

```text
orbit host: refusing to set this host up with /usr/local/bin/orbit: its directory /usr/local/bin is not root's alone (owned by uid 0, mode 0775); /usr/local, a directory above it, is not root's alone (owned by uid 0, mode 0775).
The host broker would run this binary as root, so no account may be able to change it: it has to be a regular file root owns and only root can write, in directories only root can write, from its own up to /.
Take that write access back, then set the host up again:
  sudo chmod g-w /usr/local/bin /usr/local
  sudo /usr/local/bin/orbit host setup --server https://orbit.example.com
```

Members of `staff` then need root to install there too. Whatever setup refuses, it names what is wrong and the
commands that put it right.

A machine set up by an earlier release, whose runners are `orbit-runner@<uid>`, is moved by running setup again:
[Moving a machine set up by an earlier release](#moving-a-machine-set-up-by-an-earlier-release).

### Register each account's runner

Each account registers its own runner, as itself:

```bash
orbit register --server https://orbit.example.com --name test-user-e2e
```

`--server` can be left off when the binary came from this deployment, whose origin is then its default. The name
defaults to the machine's host name, the same for every account. Where one Orbit account registers runners for
several of a machine's accounts, give each its own `--name`: registering under a name the Orbit account already has
re-issues that runner's credential instead of adding a runner. Approval is as under
[Register a runner](#4-register-a-runner).

An account can install orbit first, the way it does on a machine that is not set up: the install command **Add a
runner** generates, run as the account itself, puts the account's own copy in `~/.orbit/bin/orbit` with the
`~/.local/bin/orbit` launcher, asks for no sudo and never writes `/usr/local/bin/orbit`. It does not edit `~/.bashrc`
or `~/.zshrc`: where `~/.local/bin` is not on the account's PATH, it prints the line that adds it. Registration needs
no install of its own, though. Run from any orbit, `/usr/local/bin/orbit` included, `orbit register` first puts the
binary it runs from at the account's `~/.orbit/bin/orbit`, as the account: `~/.orbit` made mode 0700 if it is not
there, then a new file renamed over the old one. When it already runs from that file, through the launcher or not, it
copies nothing.

So which `orbit` a shell finds matters. Debian's `~/.profile` puts `~/.local/bin` first on PATH once it exists, so a
login shell finds the launcher:

```bash
command -v orbit
```

Where `/usr/local/bin` comes before `~/.local/bin` on PATH, a bare `orbit` is the broker's binary instead, and
`orbit register` copies that build over the account's own copy. Type the launcher's path, `~/.local/bin/orbit`, to
register from the account's own copy there.

The broker enables and starts the account's instance, nothing asks for a password, and the command ends with:

```text
    ✓ Approved — test-user-e2e is now a runner.
    ✓ Put this account's own copy of orbit at /home/alice/.orbit/bin/orbit, which its runner runs and updates.
    Waiting for the runner to reach https://orbit.example.com (up to 2m0s)…
    ✓ Background service started as alice (runs at boot).
      Stop or remove it later with `orbit unregister`.

✓ Setup complete — test-user-e2e is online.

    Machine  test-user-e2e (build-01)
    Next     Start a session
             https://orbit.example.com/runners/30tWePD4IYjCW1G8zmKpO/new
    orbit status · orbit doctor · orbit unregister
```

hostd-e2e also runs the receipt's `orbit status`, `orbit unregister` and `orbit doctor`; the last reports missing
coding engines on its test machine.

Before it starts the instance, the broker takes down every older runner unit of the account (see
[Migrating from per-user units](#migrating-from-per-user-units)), each drained on stop and confirmed down by systemd,
so the account never runs two runners. Taking one down can take up to three minutes, the unit's drain. The command
says when it is waiting for that, and waits; it never goes around a broker that is still working:

```text
    Waiting for the machine broker to finish "enable" — it may be draining an older runner, which takes up to 3 minutes (giving up after 15m0s)…
```

When an older runner will not stop, the broker neither enables nor starts the instance, and `orbit register` stops
there with the broker's answer and systemd's, without falling back to sudo. The older runner keeps running as it did:

```text
✗ Could not start the background service: refusing to enable orbit-runner@alice.service: alice's older runner orbit-runner-alice.service could not be stopped: systemctl stop orbit-runner-alice.service failed: exit status 4: Failed to stop orbit-runner-alice.service: Operation refused, unit orbit-runner-alice.service may be requested by dependency only (it is configured to refuse manual start/stop).
See system logs and 'systemctl status orbit-runner-alice.service' for details.
It is still alice's runner, so orbit-runner@alice.service was neither enabled nor started. Once it can be stopped, run `orbit register` again.
```

The runner is registered by then. Once root has let the old unit stop, the account runs its `orbit register` command
again, with the flags it registers with (`--server`, `--name` and any others). A broker that has not answered after
15 minutes stops the command the same way, naming `systemctl status orbit-hostd.service` to look at, since it may
still be carrying the request out. The broker also refuses an account with no home directory, or with no
`~/.orbit/bin/orbit` it can execute, and says what to run.

The account reads its runner's state and log itself:

```bash
systemctl status "orbit-runner@$(systemd-escape "$(id -un)")"
journalctl -u "orbit-runner@$(systemd-escape "$(id -un)")"
```

`systemd-escape` gives the account's instance name, `test\x2duser` for `test-user`. `journalctl` shows an account what
its own runner logged when the journal is persistent (`/var/log/journal` exists). systemd's own lines about the unit,
and other accounts' runners, need root or the `adm` or `systemd-journal` group.

To remove the runner:

```bash
orbit unregister --yes
```

Without `--yes` it asks first, and with no terminal to ask on it prints `aborted` and changes nothing. The broker
stops and disables the account's instance, the runner is deleted from the control plane and the account's runner
config is removed. Its own copy of orbit stays. Every other account's runner keeps running:

```text
✓ removed the orbit-runner@alice.service runner service
✓ deleted "test-user-e2e" from the control plane
✓ unregistered "test-user-e2e"
```

### Moving a machine set up by an earlier release

Machines set up by an earlier release run each account's runner as `orbit-runner@<uid>.service`, on the shared
`/usr/local/bin/orbit`. To move one, root puts the new release in place of the broker's binary, as under
[Set up the machine once](#set-up-the-machine-once), from root's own copy of the new release, where install.sh puts it:

```bash
sudo install -o 0 -g 0 -m 0755 ~/.orbit/bin/orbit /usr/local/bin/orbit
```

and runs setup again:

```bash
sudo /usr/local/bin/orbit host setup --server https://orbit.example.com
```

Setup writes the new template, then moves each `orbit-runner@<uid>` whose account has its own `~/.orbit/bin/orbit`
that it can execute, one account at a time: the uid instance is stopped, draining as it does, and disabled, each
confirmed by systemd, and only then is `orbit-runner@<user name>` enabled and started on the account's copy. No
account has two runners at any point. A move that fails is put back, and named. Setup then lists every account it
left, each with the one command that account runs:

```text
  Moved to instances named after their accounts:
    orbit-runner@1000.service → orbit-runner@alice.service (alice)

  Left on their orbit-runner@<uid> instance (1):
    bob (orbit-runner@1001.service): /home/bob/.orbit/bin/orbit is missing or bob cannot execute it.
      bob runs:  /usr/local/bin/orbit register
  An instance left keeps its current process. At its next restart it runs its account's own
  ~/.orbit/bin/orbit, so it needs that copy by then: the command above puts it in place and
  moves the runner to orbit-runner@<user name>.
```

An account without a copy is left on its uid instance, which keeps running the process it had. That process is still
the earlier release's, whose file root has replaced. The instance now reads the new template, though, so the next time
it starts, after a crash, a reboot or a restart, it starts `~/.orbit/bin/orbit`, and without that file it
keeps failing to start. So the account runs the command setup gave it, as itself, before then:

```bash
/usr/local/bin/orbit register
```

Registration puts the account's own copy in place and has the broker move its runner, taking the uid instance down
first, as above. Without arguments it asks the browser approval of [Register a runner](#4-register-a-runner) again and
takes the machine's host name; add `--name` and the other flags it was registered with to keep them.

### Root's runner and its legacy unit

Root is an ordinary account to hostd: root's register uses the same template, producing
`orbit-runner@root.service`, running as uid 0 from `/root/.orbit/bin/orbit`. Run the registration command above
in root's own shell, with a distinct runner name. For unattended registration with an enrollment token:

```bash
orbit register --server https://orbit.example.com --token <enrollment-token> --name <runner-name> --force
```

The root-access warning still applies.

To move an existing `orbit-runner-root.service`, run as root, with the deployment's server origin:

```bash
/usr/local/bin/orbit host setup --server https://orbit.example.com
```

Setup drains and confirms the legacy unit down before starting the instance, preserving the registration and runner
id without new approval. It puts root's `~/.orbit/bin/orbit` in place from the checked machine binary if missing.
The legacy unit file is removed. Its drop-ins are **not carried over**: they can override `User=` or `ExecStart=`.
Setup leaves them in place and names them, including files under both
`/etc/systemd/system/<unit>.d/` and `/etc/systemd/system.control/<unit>.d/` (written by
`systemctl set-property`).

Review the settings, then recreate the ones you need for the instance. For example, as root, recreate a PATH
drop-in and a CPU weight:

```bash
mkdir -p /etc/systemd/system/orbit-runner@root.service.d
printf '%s\n' '[Service]' 'Environment=PATH=/opt/node-v26/bin:/usr/local/bin:/usr/bin:/bin' > /etc/systemd/system/orbit-runner@root.service.d/path.conf
systemctl daemon-reload
systemctl set-property orbit-runner@root.service CPUWeight=200
systemctl restart orbit-runner@root.service
```

After reviewing and recreating the settings, remove the old directories by hand:

```bash
rm -r /etc/systemd/system/orbit-runner-root.service.d /etc/systemd/system.control/orbit-runner-root.service.d
```

Root's runner then updates its own `/root/.orbit/bin/orbit` and asks hostd to update `/usr/local/bin/orbit`,
like every account's runner. Hosts that are not set up keep root on the legacy `orbit-runner-root.service`.

### Migrating from per-user units

An account that registered before the machine was set up has a unit of its own that root wrote:
`orbit-runner-<user>.service`, or `orbit-runner.service` from older releases. Nothing has to be done about it by hand:

- The account's next `orbit register` has the broker stop, disable and delete that unit, and the account's
  `orbit-runner@<uid>` if it has one, before it starts `orbit-runner@<user name>.service`, so the account never runs
  two runners.
- `orbit unregister` has the broker take the same units down after the instance, so none is left behind on a
  credential the control plane has deleted.

A unit is the account's by its `User=`, never by its name, so another account's unit is left alone. A numeric
`User=` is that uid. Until an account registers again, its old unit keeps running as it did.

### Updates

Each account's runner updates its own copy, as on a machine that is not set up: offered a newer release, it installs
it into its `~/.orbit/bin/orbit` and re-executes into it, as its own account and without asking the broker. Then it
asks the broker once to bring its own binary along, and logs the answer:

```text
[orbit-runner 2026-11-01T02:48:12.402Z] installed orbit 0.1.250 into this runner's own copy; asked the host broker at /run/orbit/host.sock to update its own binary: it is installing orbit 0.1.250 as its own binary
```

The request names nothing: no server, release or account. The broker reads the server from `/etc/orbit/config.json`
and the release from its `/dl/version.json` as anybody reads it, without a runner's credential, and installs only a
release newer than its binary, checked as every install is: the manifest's SHA-256, then the version and write
contract the download reports, each run as the account that asked, or as the unprivileged account `nobody` when root
asks. It replaces only the binary `orbit-hostd.service` names, `/usr/local/bin/orbit`, and restarts no runner. Its journal, `orbit-hostd.service`,
records it:

```text
[orbit-runner 2026-11-01T02:48:43.188Z] installed orbit 0.1.250 at /usr/local/bin/orbit (verified as uid 1000); no runner restarted: each runs its account's own copy
```

It runs one update per five minutes; runners asking meanwhile are told that one just ran, and one asking after the
install is told the release is already there. The broker installs only what `/dl` publishes to everyone and takes no
part in staged rollouts or rollbacks, which are per runner
([Runner rollout and rollback](release-process.md#runner-rollout-and-rollback)). Each runner moves when its own
assignment offers it another release, and the broker's binary moves when the first runner that installed a newer one
asks.

An account's copy from a release before this layout, 0.1.243 say, updates itself just the same, but does not ask the
broker afterwards. The broker's binary then follows from the next release, which that runner, by then on the new code,
installs and asks about, or at once if root installs it:

```bash
sudo /usr/local/bin/orbit upgrade
```

`orbit upgrade` replaces `/usr/local/bin/orbit` where it is and restarts no runner, which none of the accounts' runners
needs, since none runs that file:

```text
checking https://orbit.example.com for updates...
updating 0.1.249 -> 0.1.250...
✓ orbit is now 0.1.250
```

The broker holds its binary to the rule setup does every time it replaces it: a regular file root owns and only root
can write, in directories only root can write all the way up to `/`. A directory that its group can write after setup,
such as `/usr/local/bin` changed to `root:staff` with mode 2775 as older Debian installs have it, would let any member
of the group replace what the broker runs as root, so the broker refuses to update its binary there. It fails closed:
the binary stays as it is, and the runner that asked logs why (the mode it reports leaves out the setgid bit). Its own
update stands:

```text
[orbit-runner 2026-11-01T02:54:42.491Z] installed orbit 0.1.250 into this runner's own copy; asked the host broker at /run/orbit/host.sock to update its own binary: it declined: refusing to update /usr/local/bin/orbit: its directory /usr/local/bin is not root's alone (owned by uid 0, mode 0775), and root writes nothing it downloaded where another account can reach
```

An administrator makes the directory root's alone:

```bash
sudo chmod g-w /usr/local/bin
```

Members of `staff` then need root to install there too. The broker installs the next release itself, or
`sudo /usr/local/bin/orbit upgrade` installs this one.

### Without the broker

`orbit register` and `orbit unregister` use the broker only where `/run/orbit/host.sock` exists. Without it, on a
machine that was never set up or whose socket is gone, they work as they did before the broker existed: on the
account's own `orbit-runner-<user>.service`, written or removed through sudo
([Register a runner](#4-register-a-runner)), with nothing said about a broker. A socket that is there with nothing
answering it, or a broker that refuses for any reason other than an older runner of the account that will not stop,
is reported before the same fallback:

```text
note: the machine broker at /run/orbit/host.sock did not answer "enable" (dial unix /run/orbit/host.sock: connect: connection refused) — falling back to the sudo path.
```

### Security model

- **Anyone may connect, and nobody gains anything by it.** The socket is mode 0666, but every verb acts on the
  caller's own runner: hostd takes the caller's uid from the kernel (`SO_PEERCRED`) and its name from the passwd
  database, never from the request, and refuses a request that names a user or any other target. A user name
  becomes a unit name only through systemd's own escaping, which can be undone, so no account can name another's
  unit.
- **hostd runs one binary, and never one an account can change or a download.** hostd runs only
  `/usr/local/bin/orbit`, held to the rule above. It never executes, reads or writes a file in an account's home:
  whether an account's `~/.orbit/bin/orbit` is there and executable is asked as that account. Checking a release
  means running it, to read its version and write contract, and each of those runs is dropped to the uid of the
  account that asked, or to `nobody` when root asks.
- **Root is an ordinary instance.** Each instance runs as its account (`User=%I`), from that account's own
  file. Only a caller with uid 0 can act on `orbit-runner@root.service`. Its heartbeat reports
  `runsAsRoot=true`, and registration warns that its agents have root access.

### Known limitations

**`--proxy` is not carried into the template.** The legacy path writes the proxy into a unit of the account's own;
the template is shared by every account and has no per-account environment. So on a machine that is set up,
`orbit register` starts the runner without the proxy, announcing the proxy first and then saying it is not used:

```text
the runner will use HTTP proxy http://proxy.example.com:3128 for claude
…
note: --proxy is not carried into orbit-runner@alice.service — the machine's shared runner template has no per-user proxy environment.
```

The runner comes online, but its coding engines get no proxy settings: where the model APIs are reachable only
through the proxy, they cannot reach them. Until a later release carries the proxy, do not set up a machine whose
runners need one. Register its accounts the single-account way instead, whose sudo step writes the proxy into each
account's own unit ([Register a runner](#4-register-a-runner)).

## Upgrading

Review the release notes and create a verified backup before upgrading. Then fetch and check out the desired
release tag or reviewed commit and rebuild the changed services:

```bash
git fetch --tags
git checkout <release-tag-or-reviewed-commit>
docker compose up -d --build
```

The control plane applies pending Prisma migrations on startup, and `wiki-worker`, which runs the same image,
starts once it is healthy. Keep Postgres running unless the release notes explicitly require a database change
outside the normal migration path. These steps leave `.env` as it was, and an upgrade leaves [managed
runners](#what-an-upgrade-does) as it found them.

These steps do not set up the [runner link](#runner-link), or bring a new image of it, or recreate the web gateway for a
new `gateway/nginx.conf`, which it reads only as it starts. `/upgrade`'s script (`.claude/skills/upgrade/upgrade.sh`) does
all three, and Compose refuses these steps on a deployment with no link until it has run once.

`pgbackup` keeps the `scripts/pg-backup.sh` it started on until it is recreated, and these steps recreate it only when
its Compose definition changes. After a change to the script alone, run `docker compose up -d --no-deps --force-recreate
pgbackup` in this checkout; `/upgrade`'s script does that by itself.

These steps leave the managed runner image as it was. On a deployment with managed runners, upgrade with
`/upgrade`'s script (`.claude/skills/upgrade/upgrade.sh`), which also rebuilds that image and switches to it, or do
its steps after the ones above:

```bash
docker build -f deploy/managed-runner/image/Dockerfile --build-arg "ORBIT_SOURCE_SHA=$(git rev-parse HEAD)" \
  -t orbit-cloud-runner:local .
docker image inspect -f '{{.Id}}' orbit-cloud-runner:local
# Write that ID as "image" in data/managed-runners/channel.json and as runner.image in profile.json, then:
docker compose up -d --wait --no-deps --force-recreate apiserver
docker compose up -d --wait --no-deps --force-recreate docker-channel
```

### Stored progress pings after an upgrade

Progress pings have not been stored in `run_event` since 2026-09-18. The ones stored before then are deleted by a
background sweep in the apiserver (`src/apiserver/src/realtime/run-event-ping-sweep.ts`). An upgrade needs no step of
its own: the control plane applies migration `2475_run_event_ping_sweep` on start, which creates the sweep's one-row
state table and reads and writes no row of `run_event`. About one minute after the apiserver starts (`tickMs` is
60 000), the process that holds the singleton lock begins deleting those old ping rows, once.

**Who has anything to delete.** An install that ran a release from before 2026-09-18 still holds the pings that
release stored. A newer install finishes in one quick pass: the sweep still walks the heap, finds nothing to delete,
and records that it is done. After a completed sweep, `scripts/pg-run-event-pings.sh` can still report `noise_rows`
larger than `sessions_ending_on_a_ping`: each session's highest-seq row stays if it is a ping, a ping that was locked
when its page was passed stays, a ping kept as the highest-seq row stays even if that session later stores more
events (the table is walked once), and a `system` row whose payload is not a JSON object is left.

If you upgrade straight from a release of 2026-08-02 to 2026-09-18, let running OpenCode turns finish first. Those
releases stored OpenCode's bare `step_start`, which the re-delivery guard reads; the sweep deletes it once the
session has a later row, and an unanswered turn handed out again after that gets the original message instead of the
continuation.

**What it costs.** The sweep holds the WAL of its own batches to about 250 MB an hour, so the archive and any replica
see that much from the sweep itself. That pace is `walBytesPerHour` 250 000 000 in `run-event-ping-sweep.ts`
(`pagesPerBatch` is 256, `minPauseMs` is 250, and `tickMs` is 60 000). A million pings take about 1.5 hours: that
duration is from the rehearsal at this pace, which deleted 680,880 rows an hour. The autovacuum that follows the
deletes (heap pruning, and the entries leaving `run_event_pkey`, `run_event_session_id_seq_key` and
`run_event_turn_id_idx`) writes about 0.70 to 0.91 byte for each byte the sweep writes, in bursts the pace does not
control. Sweep and vacuum together write about 0.54 to 0.60 GB per million pings.

**On disk.** The table file does not shrink. Postgres keeps the freed space and reuses it.

**How to see progress.** The apiserver logs these lines (Nest prefixes them with `[RunEventPingSweep]`). `P`, `M`,
`N`, `X` and the timestamp are filled in from the sweep's state:

```text
off (ORBIT_RUN_EVENT_PING_SWEEP=off): stored progress pings stay in run_event
ORBIT_RUN_EVENT_PING_SWEEP="false" is none of on, off: the sweep is off
off: stored progress pings stay in run_event
on: not started yet; the process that runs the singleton sweeps starts it
resuming at page P of M (N row(s) deleted, X MB of WAL so far)
page P of M done: N row(s) deleted, X MB of WAL
complete since TIMESTAMP: M page(s) scanned, N row(s) deleted, X MB of WAL
failed, and the next try goes on from the saved page: ERROR
```

The off line names the container variable `ORBIT_RUN_EVENT_PING_SWEEP`. On the host you set
`ORBIT_RUN_EVENT_PING_SWEEP_MODE` in `.env`. The first-start line is
`on: not started yet; the process that runs the singleton sweeps starts it`. A progress line is written every five
minutes while a pass is running.

To count remaining pings, run the read-only measurement from this checkout (it talks to the `orbit-postgres`
container by default):

```bash
scripts/pg-run-event-pings.sh
```

**How to turn it off.** Set `ORBIT_RUN_EVENT_PING_SWEEP_MODE=off` in `.env` and recreate the apiserver so Compose
passes the new value:

```bash
docker compose up -d apiserver
```

`docker-compose.override.yml` ([Several apiservers](#several-apiservers)) is the other documented way to set an
apiserver environment value. Turning the sweep off does not undo deletes already committed. Turning it back on
resumes from the saved page. A value that is neither `on` nor `off` is read as off, and the apiserver logs the
warning quoted above.

### The runner protocol switch

`ORBIT_SESSION_RELEASE_V1` ([configuration](configuration.md)) is off by default. While it is off, runners report a
failed turn and the end of a run as they always have. When it is `on`, runners from a release that knows the protocol
report a failed turn as the turn's outcome, and the session's release as a report of its own. Nothing turns it on for
you: no install, upgrade or Compose default sets it.

- **When to turn it on.** Only after the release that brought it is live on every apiserver. With
  [several apiservers](#several-apiservers), that means all of them have been recreated on it. Then set
  `ORBIT_SESSION_RELEASE_V1=on` in `.env` and run `docker compose up -d --no-deps apiserver` (and the same for each
  further apiserver). An apiserver without the protocol would release a session held by a failed turn as a stop. The
  failure would be lost, along with any retry armed for it.
- **Apiservers that disagree** (one on, one off, or one recreated without it) do no harm. A runner declares the
  protocol only while its latest heartbeat answer says so, and stops at the first answer that does not. A session that
  is already held still ends through its release, which every apiserver from that release onward serves.
- **Going back.** Turn it off, recreate the apiservers, and only then go back to a release older than the one that
  brought it.

### Moving old attachments out of Postgres

Attachments uploaded before the `./data/files` mount existed keep their bytes in Postgres. They move to the file store
(`./data/files`, or the bucket with `ORBIT_DRIVE_BACKEND=s3`) in two steps: a copy that runs by itself and can be undone,
and a clear that you run yourself and cannot undo. Attachments stay readable and uploads keep working during both, so
neither needs downtime.

**The copy.** After each start the apiserver copies those bytes to the file store in the background, at most 100
attachments or 64 MiB at a time, with a pause of a second in between. The start does not wait for it. Identical bytes are
stored once. Postgres keeps its copy, so `./data/files` or the bucket needs room for those bytes and nothing is freed
yet. The copy waits while the disk under `./data/files` has less than 2 GiB free, logs that it is waiting, and carries on
when there is room. You can stop the apiserver at any time, and the next start carries on from where it got to. If the
store fails, the apiserver logs the failure and tries again a minute later.

The apiserver logs its progress after each batch. With [several apiservers](#several-apiservers), each one that starts
with attachments waiting copies them, which does the work more than once but changes nothing else:

```text
attachment copy: 300 (52428800 bytes) copied this run, 1180 (734003200 bytes) left
```

To confirm the copy has finished, ask where every attachment's bytes are. This writes nothing:

```bash
docker compose exec apiserver node src/apiserver/dist/files/attachment-migration.cli.js status
```

```text
attachments waiting for the copy: 0 (0 bytes)
attachments copied and still in Postgres: 1480 (786432000 bytes)
attachments only in the file store: 2210 (1073741824 bytes)
```

The copy has finished when none are waiting. Any that an older apiserver wrote afterwards, during an upgrade of
[several apiservers](#several-apiservers), wait for the next start.

While a copied attachment still has its bytes in Postgres, it stays readable if the file store fails or has lost them:
the apiserver answers from Postgres and logs a warning naming the attachment, the store and the error, at most once a
minute for each store. Fix the store when you see this, because the clear refuses those attachments.

**The clear.** This removes the bytes from Postgres, which is the step you can't take back. Run it only when all of these
are true:

- `status` shows none waiting for the copy.
- You will not need to go back to an older version: after the clear,
  [an older version can't read any attachment](#going-back-to-an-older-version).
- The file store is backed up. Once the bytes leave Postgres they leave every new backup of it too, so `./data/files` is
  their only copy on this host. With `ORBIT_BACKUP_SYNC_TARGET` set, confirm that the sidecar has copied it to
  `<target>-files` since the copy finished, as described in
  [Attachment files](postgres-backup-restore.md#attachment-files). With a bucket, confirm its versioning or replication.
  Bytes kept in `./data/files` before a move to a bucket stay there, so they need the sidecar's copy either way.
- The disk has room for what the clear writes. It frees nothing at first: Postgres writes about as much WAL as the bytes
  it removes, and `./data/pg-archive` keeps that WAL until newer base backups replace the old ones. Have free at least
  what `status` shows as still in Postgres, plus 2 GiB.

Then run:

```bash
docker compose exec apiserver node src/apiserver/dist/files/attachment-migration.cli.js clear
```

For each copied attachment, the command reads the bytes back from the file store and checks them against the sha256 the
row names. It then checks that the bytes in Postgres are the same content, and only then removes them. It prints its
progress, then the same counts as `status`. It exits 0 when no attachment has bytes left in Postgres, and 1 otherwise.
You can stop it at any point and run it again: it carries on with the rows that still have bytes in Postgres, and changes
nothing on the others. Any attachment it has already cleared stays cleared, so stopping it does not bring back the
older version for those. It stops by itself, and says so, if the disk under `./data/files` falls below 2 GiB free, so
that it cannot fill the disk under Postgres; run it again when there is room.

An attachment that fails the check keeps its bytes in Postgres and is reported, and the command moves on to the next:

```text
refused 0198f6a2-7c3e-7a10-9d2b-5e1c4f0a8b37 (sha256 ab12…): the local file store does not hold these bytes
```

- **The store does not hold the bytes, or holds other bytes under that name.** Copy them again from Postgres. Remove
  whatever is at `./data/files/ab/ab12…` (in a bucket, the object `files/ab/ab12…`), take the row back to before the copy,
  restart the apiserver, and run the clear again once `status` shows none waiting:

  ```bash
  docker compose exec postgres psql -U orbit -d orbit \
    -c "UPDATE attachment SET sha256 = NULL WHERE id = '0198f6a2-7c3e-7a10-9d2b-5e1c4f0a8b37'"
  docker compose restart apiserver
  ```

- **The store could not be read.** Fix the store and run the clear again.
- **Its data in Postgres does not hash to this sha256.** The two copies differ, and only you can say which is right. The
  attachment stays as it is until you do.

The clear leaves the database the same size on disk: Postgres keeps the freed space and reuses it. To give the space back
to the host, run `VACUUM FULL attachment` in `psql` at a quiet time. Attachments can't be read or written while it runs.

### Going back to an older version

An apiserver with the `./data/files` mount keeps each new attachment's bytes there (or in the bucket, with
`ORBIT_DRIVE_BACKEND=s3`), and Postgres only names them. An older apiserver reads attachment bytes from Postgres alone,
so what it can read after you go back depends on where the bytes are:

- **Until the clear, attachments from before the upgrade work on both versions**, whether or not the copy has reached
  them, because the copy leaves their bytes in Postgres. So do the ones uploaded while the older version runs.
- **Attachments uploaded since the upgrade can't be read.** The older version fails on them: opening one, and anything
  else that needs its bytes, such as starting a run of a task that has one as an input.
- **After the clear, an older version can't read any attachment.** It fails on all of them in the same way, however old
  they are. See [Moving old attachments out of Postgres](#moving-old-attachments-out-of-postgres).
- **The bytes stay safe.** Going back changes nothing in `./data/files` or the bucket, and upgrading again serves those
  attachments as before.

A Compose upgrade replaces the apiserver in one step, so in normal operation no older version serves these attachments.
The exception is [several apiservers](#several-apiservers): the others run the old code until they are recreated, and
until then they fail on an attachment uploaded through the first one.

**The runner link, going back.** A version from before the link's default setup reads `RUNNER_LINK_URL=same-origin` as
no link: it logs that the value is not a `ws://` or `wss://` address, and its runners work over HTTPS. Its `link-gateway`
has no certificate to start with and restarts over and over, which harms nothing; take `runner-link` out of
`COMPOSE_PROFILES` to stop it, and put it back before you upgrade again.

## Production checklist

- [ ] `JWT_SECRET` and `PROVIDER_SECRET_KEY` are unique, protected, and backed up.
- [ ] `RUNNER_LINK_SIGNING_KEY`, `RUNNER_LINK_GATEWAY_TOKEN` and the NATS seeds are unique, protected and backed up, and
      the gateway holds the public key, not the private one.
- [ ] Where the link gateway has a host name of its own, its DNS record is DNS only (not proxied), its port is the only
      other one open to the internet, and its metrics port stays on loopback.
- [ ] The public endpoint uses HTTPS and the configured origin matches it.
- [ ] Only the gateway is publicly reachable.
- [ ] The first administrator uses a strong password and user access is reviewed.
- [ ] Runner machines use least-privilege OS accounts and narrowly scoped credentials.
- [ ] Personal access tokens carry only the scopes, workspaces and lifetime their scripts need, and nobody
      scripts with one under a runner service's OS account.
- [ ] If Google sign-in is on, the Google app is published and who can sign in with Google is a deliberate
      choice.
- [ ] Managed runners are on or off by a deliberate choice in `.env`, and where they are on and anyone can sign up,
      the shared-kernel risk under [Isolation and its limits](#isolation-and-its-limits) is accepted.
- [ ] Where managed runners are on, `managed-runner-firewall` is healthy (`docker compose ps`), or it is off by a
      deliberate choice and this host's services and private networks are firewalled otherwise.
- [ ] Backups are copied off-host and a restore has been tested.
- [ ] Container health, disk space, backup failures, and runner availability are monitored.
- [ ] [Monitoring](#monitoring) is on or off by a deliberate choice; where it is on, you can sign in to Grafana, `ORBIT_NTFY_TOPIC` (or another alert contact) is set and a test alert reached you, `ORBIT_ALERT_HEARTBEAT_URL` points at an off-host dead-man's-switch, and the disk has room for the retention above.
- [ ] The deployment is pinned to a known release or commit and has a documented upgrade cadence.
