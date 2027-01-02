// The deployment topology this repository is allowed to run.
//
// The account owner removed the four sidecars (watchdog, both outcome-coordinator peers and the
// executable dead-man) from Compose on 2026-09-01, taking the stack from nine services to five.
// Two of those services also carried a production hazard this file fences off: postgres bind-mounts
// a RELATIVE ./data/postgres path and gateway a relative ./gateway/nginx.conf, so an edit to either
// block — or a Compose run from a worktree — has already once replaced the live database with an
// empty one. Both blocks are therefore compared byte-for-byte against fixed historical commits,
// not merely inspected for shape. The removal proof and later approved configuration stay separate.
//
// On 2026-10-07 the account owner approved one service back: wiki-worker, the wiki's server-side executor
// (docs/wiki-server-execution-design.md §4.1, project 34bmzOkov3xN2yLPrnsCk). It runs the apiserver's image
// with another entry point, serves no port, mounts nothing and runs no migration, and it is the only
// service given the System model's address and key. The stack is therefore six services: the five
// survivors, which every guard below still holds exactly as before, and this one, whose whole definition
// is pinned by (l) below. Any other addition is still what (a) and (c) exist to refuse.
//
// On 2026-10-17 the account owner decided that a new deployment runs managed runners on this host's Docker
// (project 34ZteKCnYMpKY46f63Leb, second phase): root Compose may carry what the Docker backend needs, its
// services in a Compose profile that is off by default and that a fresh install switches on, and nothing of
// Kubernetes, Rook, Ceph or CSI. That is one more service, docker-channel — the restricted Docker channel,
// the only holder of the Docker socket — whose whole definition (m) pins, and four lines of the apiserver's,
// pinned below. An existing deployment's .env names neither, so it runs the same six services as before,
// its apiserver with the switch off.
//
// On 2026-10-19 the account owner decided that a fresh install also firewalls the managed runners' network on the
// host, the rules applied again after Docker or the host restarts, unless the deployer turns that off (ask_owner
// 34hXDEryfBDt3Dq5b95wD; task D9, 34iSiGtPrJ0LWSqn17esR). That is one more service, managed-runner-firewall: the host's
// network and NET_ADMIN, never the Docker socket, under a profile of its own that only the install switches on, whose
// whole definition (n) pins. A deployment whose .env does not name that profile, every one installed before it
// included, runs exactly what it ran.
//
// On 2026-10-25 the runner link's connection tokens (project 34bc0CsOzPh9KshG7H3DW, task A3, whose plan the account
// owner confirmed; its coordinator approved this pin) added three lines to the apiserver's environment: the token
// signing key, the gateway's address and the gateway's secret, each empty unless the host's .env sets it. No service,
// mount or port is added, and a deployment whose .env names none of them runs with the link off, as before.
//
// On 2026-10-25 the runner link's gateway (project 34bc0CsOzPh9KshG7H3DW, task A4, of the plan the account owner
// confirmed: design D1 and section 11.5 put the gateway in Compose, its coordinator filed the service) added one more
// service, link-gateway: the WebSocket endpoint runners connect to directly, on a port of its own. It is given the token
// signing key's public half and the gateway's secret, never the signing key itself, and no database, Docker socket or
// host network, under a profile of its own that no install switched on then, whose whole definition (o) pins. A deployment
// whose .env does not name that profile runs exactly what it ran.
//
// On 2026-10-25 the runner link's hints (project 34bc0CsOzPh9KshG7H3DW, task B1, of the plan the account owner confirmed:
// design section 6.3 puts NATS beside the gateway and section 11.5 in Compose; its coordinator approved this pin) added one
// more service, nats: core NATS with no JetStream, no volume and no port on the host, run from flags alone so that the
// image's own configuration file never opens its cluster port, under the gateway's runner-link profile, whose whole
// definition (p) pins. The gateway gains the line naming it, and the apiserver one line of its environment: where it
// publishes the hints, read only while the link is configured. A deployment whose .env names neither the profile nor the
// link runs exactly what it ran, and its apiserver connects to nothing.
//
// On 2026-10-25 the runner link gateway's forwarding (project 34bc0CsOzPh9KshG7H3DW, task B4, of the plan the account owner
// confirmed; its coordinator approved this pin) added three lines to the apiserver's environment: the port and host of
// the listener the gateway calls the runner routes through, which opens only while the link is configured and is
// published nowhere, and the apiserver's NATS credential, an nkey seed, empty unless .env sets it. Because session
// content now crosses NATS, NATS authenticates: the nats service reads src/link-gateway/nats.conf, mounted read-only and
// pinned line by line by (q), with two nkey users, the apiserver and the gateway, each allowed only what it does, by
// public keys from .env, and refuses to start without them. The gateway gains the internal listener's address and its
// own seed. Every seed is given to its one service, the public keys to NATS alone. A deployment whose .env does not
// name the runner-link profile runs exactly what it ran, and its apiserver opens no listener.
//
// On 2026-10-25 the runner link's Welcome (project 34bc0CsOzPh9KshG7H3DW, task B4a, of the plan the account owner confirmed:
// design section 7 has Welcome and HeartbeatAck name the runner's release; its coordinator approved this pin) added one line
// to the apiserver's environment: the web container's /dl, which the apiserver reads the two published runner releases
// from, to state the release GET /api/runner/release would assign. No service, mount or port is added. It is read only for
// the link's answers, at most once a minute; while it cannot be read, the link states no release and runners ask that
// route as before.
//
// On 2026-10-28 several apiservers behind the link (project 34bc0CsOzPh9KshG7H3DW, task 34mNe8DOyUq2wlk81EGlZ; its
// coordinator approved this pin) gave the apiserver's NATS user api.> to publish and subscribe on, and the right to
// answer a request once: its processes hand each other an Antigravity code or a Cursor key that a runner's heartbeat
// collects from the process holding it, in a reply to the asking process's inbox. The gateway's user gains nothing.
// (q) pins the lines, and that NATS logs no trace or debug, which would print what a reply carries.
//
// On 2026-10-28 the session streams and the link tokens spread over every apiserver (project 34bc0CsOzPh9KshG7H3DW, task
// 34nb3xgCijTDzQJVXDVT7, whose coordinator decided the spreading and listed docker-compose.yml for the route) gave the
// apiserver one network alias, orbit-apiservers, which apiserver-2 and on take with the rest of its definition. The web
// gateway reaches every apiserver by it, and only where a deployment mounts gateway/several-apiservers/: the gateway's
// definition is unchanged, and gateway/nginx.conf does not name it. No service, port, mount or environment is added, and
// a deployment with one apiserver routes exactly as before. The block below pins its three lines.
//
// On 2026-10-28 the register approval page's "From" row (task 34nFH8xZ0PJ8LuC5yiCpk; the account owner chose an opt-in
// .env setting in that task's session, recorded in its comment 34npARzKj2DjmhFRbEmfy) added one line to the apiserver's
// environment: TRUSTED_PROXIES, the proxies in front of the gateway that a visitor's address is read through, empty
// unless the host's .env sets it. No service, mount or port is added, and a deployment whose .env does not name it reads
// every visitor's address exactly as before.
//
// On 2026-11-02 Drive' storage layer (project 34qIISTdcSurVokwRlp4w, task T1 34qId87cYLgqqL3UPTPMW, of the design the
// account owner approved that day, docs/drive-design.md §2.10) moved attachment bytes out of Postgres into a store
// named by sha256, and added to the apiserver six lines of environment — the store (local unless the host's .env says s3)
// and the S3-compatible bucket's endpoint, bucket, key pair and region, each empty unless .env sets it — and one bind
// mount, ./data/files, the local store's directory, beside ./data/postgres as the design asks. No service or port is
// added. The two blocks below pin those lines.
//
// On 2026-11-02 Drive' off-host copy (project 34qIISTdcSurVokwRlp4w, task T10 34qNRF5OyfOW3hQ6J0NF3, of the same
// design, whose §2.10 has the backup sidecar sync ./data/files; its coordinator filed this mount) gave pgbackup one
// read-only bind mount of ./data/files, so that scripts/pg-backup.sh can copy attachment bytes off the host. No service,
// port or environment is added, and with no ORBIT_BACKUP_SYNC_TARGET nothing reads the mount. (r) pins the line.
//
// On 2026-11-03 Drive' retention (project 34qIISTdcSurVokwRlp4w, task T9 34qId8ccRB4cbKVh8Bws1, of the same design,
// whose §2.8 and §2.10 ask for a per-account quota and a grace period no shorter than the Postgres backup retention; its
// coordinator approved this pin) added three lines to the apiserver's environment: the quota, empty unless the host's .env
// sets it, and the two values pgbackup keeps base backups by, with pgbackup's own defaults, so that the grace period reads
// the same numbers rather than a second one that could drift. No service, mount or port is added, and pgbackup's block is
// unchanged. The block below pins them.
//
// On 2026-11-05 the account owner decided that a default install and an upgrade bring the runner link up before task D2
// deletes the HTTPS work path (project 34bc0CsOzPh9KshG7H3DW, task 34sREuYT2DCEXiW6qZuOh; its coordinator approved this
// pin): the runner-link profile is now what scripts/install-server.sh and /upgrade switch on in .env for a deployment with
// no link. No service is added. link-gateway gains two things, so that its gateway can sit behind the web gateway's port:
// env_file, /dev/null unless .env names deploy/runner-link/behind-web-gateway.env, which turns its TLS off and lifts its
// limit per address, and a bind address on its port, empty unless .env sets it. A deployment that sets neither renders
// the service with the same config hash as before, so Compose recreates nothing: (o) pins the lines and
// test/upgrade-runner-link.test.mjs the rendering.
//
// Task D2 (34bsPmWGZjo7CPt4BFI5G), which the owner confirmed on 2026-11-05, deletes the HTTPS work path, so the same task's
// guard (the coordinator's decision of that day) makes the apiserver's signing key required: a deployment with no link gets
// a refusal from Compose naming what to run, and /upgrade's script reads the requirement as the mark of a link-only build.
//
// On 2026-11-11 Claude Code on an OpenAI key (project 34vZPMzFs7c8OTMPJYYHn, docs/claude-engine-openai-gateway-design.md,
// whose decisions the account owner took that day as the design recommends, D4 amended at 09:13Z) added three lines to
// the apiserver's environment, each empty unless the host's .env sets it: ORBIT_CLAUDE_OPENAI_GATEWAY, the deployment flag
// of D6, off by default (e1cc642fa0); ORBIT_CLAUDE_CODEX_LOGIN_GATEWAY, the flag of its own that D4 as amended puts the
// owner's own Codex login pool behind (3e93075ee5); and ORBIT_GATEWAY_UPSTREAM_HOSTS, the hosts besides api.openai.com an
// admin lists, per D3 (b147aca368). No service, mount or port is added, and a deployment whose .env names none of them
// gives every key and pool the engines and dispatch environment it had. They reached main without a pin here, which left
// this file red there; the block below pins them since 2026-11-14, when the two-stage release's project line merged main
// (task 34xD8F3ipgeg9vzbi4Ny0, whose coordinator asked for it).
//
// On 2026-11-11T15:21:29Z the account owner decided to give the apiserver a 30 s stop grace period (question card
// 34vneMIw93BkO20LqQJnS, "Raise to 30 s"; project 34uUvixOgW5SbuNGvkAKA, task 34vngrzu4tw2WTGXvvxaj), so that the
// requests in flight when it stops, long polls included, are answered rather than cut at Docker's default 10 s. It adds
// one line to the apiserver, `stop_grace_period: 30s`, and nothing else: no service, mount, port or environment. A
// second apiserver defined with `extends` takes it with the rest of the definition. The block below pins it.
//
// On 2026-11-13 the two-stage release (project 34wyV15NQg1Aa6H3cr6SH, whose instructions the account owner wrote: images
// built on one host, pulled on another; task 34wyYuIZzkg1g7DfIqdSR) named every image this file runs through variables
// which, unset, name it exactly as before, and gave web an image line that is empty unless they are set. postgres and
// pgbackup keep their line: deploy/postgres-pinned.yml pins them, on a host that lists it. No service, mount, port or
// environment is added. Each such line is read below as the line it replaced, web's is dropped with its comment, and so
// is the comment that introduces the variables; test/upgrade-two-stage.test.mjs renders the file both ways and finds it
// unchanged with the variables unset.
//
// On 2026-11-15 the downloadable runner built from the newest release tag (1f187cac2, "feat(upgrade): build the
// downloadable runner from the newest release tag") added two build args to web: ORBIT_RUNNER_SOURCE, the release tag's
// tree the runner binaries are built from, `.` (the context) unless set, and ORBIT_RUNNER_SOURCE_SHA, its commit, empty
// unless set. The upgrade skill sets both. No service, mount, port or environment is added. It reached main without a
// pin here, which left this file red there. The owner approved these two lines on 2026-11-14 (22:40Z, Orbit item
// 34xf9Nns4Dnab9eXTNyCa, project 34w2hTuJ3qOR1aQWnyGbS), and the block below pins them.
//
// Three more reached main without a pin, which left this file red there: VIEWER_STREAMS_MAX (92190ad890, the anonymous
// viewer stream caps; unset, 2000), APNS_SANDBOX_KEY/_KEY_ID and APNS_PRODUCTION_KEY/_KEY_ID (27cab27299, one APNs key
// per environment, falling back to APNS_KEY/APNS_KEY_ID) and ORBIT_RELEASE_REPOSITORY (6447f03346, where Help → Still
// stuck → Report on GitHub opens an issue). Each is one optional apiserver environment line, empty unless the host's .env
// sets it. No service, mount or port is added. The account owner approved all six lines on 2026-11-19 (in session
// 34zBKhFsZ22eRi985pbrK: "Approve them and add them to the baseline"), and the blocks below pin them. On 2026-12-29 the
// owner had Report on GitHub removed, and ORBIT_RELEASE_REPOSITORY with it: its line and its block are gone.
//
// Web Push to browsers (62c49e4e5c, docs/web-push-design.md) then added three apiserver environment lines,
// WEB_PUSH_PUBLIC_KEY, WEB_PUSH_PRIVATE_KEY and WEB_PUSH_SUBJECT: the VAPID key pair and its contact, each empty unless the
// host's .env sets it, and empty disables browser notifications. No service, mount or port is added. It reached main
// without a pin here, which left this file red there. The account owner approved the three lines on 2026-11-27 (in
// session 354bD7rmAscc6Yi0PBsEI: "Fix both of these"), and the block below pins them.
//
// Sign in with Apple (2247ecbb91, docs/configuration.md) added five apiserver environment lines, APPLE_SIGN_IN_CLIENT_IDS,
// APPLE_SIGN_IN_SIGNUP, APPLE_SIGN_IN_TEAM_ID, APPLE_SIGN_IN_KEY_ID and APPLE_SIGN_IN_KEY, each empty unless the host's
// .env sets it, and Sign in with Apple is off while CLIENT_IDS is empty. No service, mount or port is added. It reached
// main without a pin here, which left this file red there. The coordinator of project 356pdN9lE8BrVO0QzL5lK approved
// this pin on 2026-12-01 (Orbit task 356yaYqcmphctikQUNxFs), and the block below pins them. On 2026-12-09 web Sign in
// with Apple added APPLE_SIGN_IN_WEB_CLIENT_ID (the Apple Services ID for web browsers, empty unless .env sets it),
// pinned right after APPLE_SIGN_IN_CLIENT_IDS in the same block.
//
// On 2026-11-19 the Orbit Cloud browser's switch (project 34z8OKBXxDRYsIZwzJ35E, docs/runner-browser-design.md §2)
// gained its apiserver environment line, ORBIT_MANAGED_RUNNER_BROWSER_ENABLED, off unless the host's .env says true,
// right after the managed runners' switch (Orbit task 3507XXbnib94qfwmCPaOA, filed by that project's coordinator).
// No service, mount or port is added; the managed runners' block below pins the line.
//
// On 2026-12-02 the Orbit Cloud sandboxes' switch (project 3571fkZ2Ez9VJmCpr94rP, docs/sandbox-design.md §3) gained its
// apiserver environment line, ORBIT_MANAGED_RUNNER_SANDBOX_ENABLED, off unless the host's .env says true, right after the
// browser's (Orbit task 3571oISkxP13kIEyWLgwk, T19: the gate read it, and no Compose file passed it to the apiserver).
// No service, mount or port is added; the managed runners' block below pins the line.
//
// On 2026-12-02 the OpenCode free-model trial's Cloud switch (project 357kd689yOprR7VGEPNiP, docs/configuration.md)
// gained its apiserver environment line, ORBIT_OPENCODE_FREE_TRIAL_CLOUD, off unless the host's .env says true, right
// after the sandboxes'. It stays off until OpenCode approves Cloud use in writing. No service, mount or port is added;
// the managed runners' block below pins the line. The project's coordinator approved this pin on 2026-12-02 (Orbit task
// 357qfMEHgcEJflO5SE36f).
//
// ce80000db8 then added one apiserver environment line, ORBIT_RUN_STOPPED_WAKE (on unless the host's .env sets
// ORBIT_RUN_STOPPED_WAKE_MODE to off), and the three comment lines that explain it; the account owner approved it as a
// deployment setting on 2026-11-20. No service, mount or port is added; the block below pins the line.
//
// The run_event ping sweep (project 35GOGXD8h8J95QoVCdhWQ, owner ruling 5 of 2026-12-18: one environment switch, on by
// default) then added one apiserver environment line, ORBIT_RUN_EVENT_PING_SWEEP (on unless the host's .env sets
// ORBIT_RUN_EVENT_PING_SWEEP_MODE to off), and the four comment lines that explain it. No service, mount or port is
// added; the block below pins the line.
//
// On 2026-11-20 the account owner settled that every self-hosted deployment runs a monitoring stack in Compose (project
// 350mFkGGRDovIfipePH2O, whose instructions record the decision and its rules: no new internet-facing surface, never the
// Docker socket, a memory limit on every container, a pg_monitor role of its own for postgres-exporter). Its first phase
// (task 350mIIwdkZa5qmLnRglPv) adds four services under a profile of their own, monitoring, which (t) pins line by line:
// prometheus, node-exporter and postgres-exporter, resident, and pg-monitor-role, which runs once each time the profile
// comes up and exits, making postgres-exporter's role over the Postgres socket. None publishes a port; node-exporter
// mounts the host's /proc, /sys and / read-only, as nobody with every capability dropped. Two named volumes are added,
// Prometheus's data and the role's password. The apiserver gains two fixed environment lines, the internal listener
// Prometheus scrapes (src/apiserver/src/metrics/metrics-listener.ts), which serves /metrics alone and is published
// nowhere. A deployment whose .env does not name the profile renders exactly what it did, but for those two lines.
//
// Its logs phase (task 350mIJ1Dm9cOVsvHhJAhm) adds two more services under the same profile, which (t) pins line by line:
// loki, which keeps the lines, publishes no port and has a retention, and alloy, which ships this project's container
// logs to it from /var/lib/docker/containers mounted read-only, never from the Docker socket, and leaves out managed
// runners' containers (deploy/monitoring/alloy). Two named volumes are added, Loki's data and Alloy's read positions.
// The apiserver gains one environment line, ORBIT_LOG_FORMAT (json unless the host's .env says text), its JSON log lines
// carrying the web gateway's request id (src/apiserver/src/common/request-log.ts).
//
// On 2026-11-24 the drive was renamed Drive (project 352m8OwBHdxxcHAOboe9B, whose instructions the account owner
// chose: old names keep working wherever a host .env still uses them). The apiserver's and pgbackup's ORBIT_FILES_*
// lines become ORBIT_DRIVE_*, each defaulting to its ORBIT_FILES_* value and then to the default it had, so a host
// .env from before renders the same values under the new names. Nothing else moves; the blocks below pin the lines.
//
// On 2026-11-27 the account owner approved five lines of pgbackup's environment, asked in the session that added them, once
// Ceph S3 was available: the bucket and prefix the archive's off-host copy goes to instead of ORBIT_BACKUP_SYNC_TARGET, and
// that bucket's endpoint, region and key pair, each empty unless the host's .env sets it (docs/postgres-backup-restore.md).
// No service, mount or port is added, and a deployment whose .env sets none of them mirrors over rsync as before.
//
// On 2026-12-03 the owner asked to monitor Ceph and, next, other machines (task 3580Q6mVuh2uUpupiaH3r): the prometheus
// service gains one read-only mount, ./data/monitoring/targets, the operator's own file_sd target files, which no
// release writes. No service, port or volume is added; (t) pins the mount.
//
// On 2026-12-03 the monitoring project (task 3585Hs0wx8DObsWS9K0lg) added two exporters under the monitoring profile,
// nginx-exporter for the web gateway's stub_status port and nats-exporter for the runner link's NATS monitoring port.
// Neither publishes a port, mounts anything or is given a secret, and each has a memory limit; (t) pins them. The
// gateway's and NATS's definitions are unchanged: gateway/nginx.conf gains the stub_status server, on a port the
// gateway's definition does not publish, and src/link-gateway/nats.conf is as (q) pins it. Compose cannot ask for two
// profiles at once, so without the runner link nats-exporter runs with nothing to read, and Prometheus has no target for it.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const COMPOSE = 'docker-compose.yml';

// The commit the sidecar removal was based on: nine services, all four sidecars present. Keep this
// pin: it proves the removal and still fences gateway, whose definition has not changed.
const BASELINE_SHA = 'ac1b16e752fb11c7230052e5c7ffbbc0096e3e22';

// Fixed configuration after the approved PG timeout change landed on main, not HEAD or the file
// being tested. The complete Compose history from BASELINE_SHA accounts for these later changes:
// 7334a09c: obsolete apiserver env removed; 5969060e: web comment only.
// ef932ff2: Watch env; edc0bba9: Wiki env; 1c241c89: both read the host's *_MODE names.
// fea8580c: apiserver PUBLIC_ORIGIN forwarding.
// c8ba68cd: pg_stat_statements preload/max/track and log_temp_files=1024.
// 4d443784: logging (already normalized below).
// 030ca7f9, merged by this pin: statement_timeout=300s, lock_timeout=30s and
// idle_in_transaction_session_timeout=300s. docs/postgres-runtime-settings.md records approval;
// work_mem and shared_buffers were NOT changed. New settings still require an explicit review.
const CONFIGURATION_SHA = '0022dd5f9f8c6b3dae4f0a625509e2b48ef24c37';

// a68a3fe8 adds exactly four apiserver FCM env forwards after CONFIGURATION_SHA, and was merged
// into main by 4652d58d. Pin its definitions for pgbackup/apiserver/web; postgres keeps its earlier
// approved configuration and gateway keeps the removal baseline. No FCM prefix is exempted.
const SURVIVING_CONFIGURATION_SHA = 'a68a3fe8774e4f181b9584443bfaeb1dca39547e';

// e223d8ee adds exactly one postgres directive after CONFIGURATION_SHA, shm_size: "256m", and the six
// comment lines that explain it: Docker's default 64MB /dev/shm made a manual VACUUM die with ENOSPC on
// 2026-10-09. docs/postgres-runtime-settings.md §9 records the account owner's approval. a2adab1d then
// adds `-c jit=off` and the one comment line that explains it: production already ran jit = off for its
// role and database, and the bundled Postgres JIT-compiled the dispatch sweep's scan.
// docs/postgres-runtime-settings.md §10 records that approval (2026-11-01). 4695c8db then adds
// `-c shared_buffers=4GB` and `-c effective_cache_size=12GB` and the three comment lines that explain them:
// production had run both since 2026-11-06, set with ALTER SYSTEM, and the account owner asked that day for
// them to be committed; docs/postgres-runtime-settings.md §11 records it. Postgres alone is compared
// with this pin; every other service keeps the pin it had. New settings still require an explicit review.
const POSTGRES_CONFIGURATION_SHA = '4695c8db4f43f242270b40f727e8f1eab70c3933';

const EXPECTED_SERVICES = ['postgres', 'pgbackup', 'apiserver', 'web', 'gateway'];
// Added by the account owner on 2026-10-07 (see the top of this file), after every pinned commit above.
const WIKI_WORKER = 'wiki-worker';
// Decided by the account owner on 2026-10-17 (see the top of this file): started only under its profile.
const DOCKER_CHANNEL = 'docker-channel';
const MANAGED_RUNNERS_PROFILE = 'managed-runners-docker';
// Decided by the account owner on 2026-10-19 (see the top of this file): started only under its own profile.
const MANAGED_RUNNER_FIREWALL = 'managed-runner-firewall';
const FIREWALL_PROFILE = 'managed-runner-firewall';
// Added by the runner link project on 2026-10-25 (see the top of this file): started only under its own profile.
const LINK_GATEWAY = 'link-gateway';
const LINK_PROFILE = 'runner-link';
// Added by the runner link project on 2026-10-25 (see the top of this file): started only under the gateway's profile.
const NATS = 'nats';
// NATS's whole configuration since task B4, pinned by (q).
const NATS_CONF = 'src/link-gateway/nats.conf';
// Added by the monitoring project on 2026-11-20 (see the top of this file): started only under their own profile.
const MONITORING_PROFILE = 'monitoring';
const PROMETHEUS = 'prometheus';
const NODE_EXPORTER = 'node-exporter';
const PG_MONITOR_ROLE = 'pg-monitor-role';
const POSTGRES_EXPORTER = 'postgres-exporter';
const NGINX_EXPORTER = 'nginx-exporter';
const NATS_EXPORTER = 'nats-exporter';
const GRAFANA = 'grafana';
const LOKI = 'loki';
const ALLOY = 'alloy';
const MONITORING = [PROMETHEUS, NODE_EXPORTER, NGINX_EXPORTER, NATS_EXPORTER, PG_MONITOR_ROLE, POSTGRES_EXPORTER, GRAFANA, LOKI, ALLOY];
// Each image by version and index digest, the default its ORBIT_*_IMAGE variable falls back to.
const PROMETHEUS_IMAGE = 'prom/prometheus:v3.16.0@sha256:e04987641b57704f408e31f6373ba4138ecf27cb4a165d24aabb6c38fddd0f06';
const NODE_EXPORTER_IMAGE = 'prom/node-exporter:v1.13.1@sha256:7296504d4ada44b7d7ab4431e27e9f9900d8488f8d55842f4b12ae2704e16dfe';
const POSTGRES_EXPORTER_IMAGE = 'prometheuscommunity/postgres-exporter:v0.21.1@sha256:3b8e05a84282cd1199ad2fb6c66f362738bf4c68c1547d8f4226a34a7dd6d8d7';
const NGINX_EXPORTER_IMAGE = 'nginx/nginx-prometheus-exporter:1.5.3@sha256:85666e7fde7e253f1c6d978f9a961245df4c9cdb7677e1866d9bb28e8f9ee41d';
const NATS_EXPORTER_IMAGE = 'natsio/prometheus-nats-exporter:0.20.3@sha256:4b8ddc1c86fec360b5cd3d5e1fbc6fb52bdafd5805bba3901cc52926538af255';
// Its two named volumes, the last lines of the file, and the comment above them.
const GRAFANA_IMAGE = 'grafana/grafana:12.2.0@sha256:74144189b38447facf737dfd0f3906e42e0776212bf575dc3334c3609183adf7';
const LOKI_IMAGE = 'grafana/loki:3.7.10@sha256:b43c257ccfc925d4a50b8717cac61a3b51df8c48d01847936057e5c4075a24a7';
const ALLOY_IMAGE = 'grafana/alloy:v1.22.0@sha256:9acc2529bc1edb7f5b2bd801dd8334ebc80c158e3a9e5526ecd7c9a273d43189';
const MONITORING_VOLUMES = ['  prometheus-data:', '  pg-monitor-secret:', '  grafana-data:', '  loki-data:', '  alloy-data:'];
// pg-monitor-role is the one approved addition that is not resident: it runs once each time the profile comes up.
const ONE_SHOT = [PG_MONITOR_ROLE];
const APPROVED_ADDITIONS = [WIKI_WORKER, DOCKER_CHANNEL, MANAGED_RUNNER_FIREWALL, LINK_GATEWAY, NATS, ...MONITORING];
const REMOVED_SERVICES = [
  'watchdog', 'outcome-coordinator', 'outcome-coordinator-secondary', 'executable-dead-man',
];

function git(...args) {
  return execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
}

// The two-stage release's lines (the top of this file), each exactly as the file has it, and the line it replaced.
const TWO_STAGE_IMAGES = new Map([
  ['    image: ${ORBIT_REGISTRY:+${ORBIT_REGISTRY}/}orbit-apiserver:${ORBIT_IMAGE_TAG:-local}', '    image: orbit-apiserver:local'],
  ['    image: ${ORBIT_REGISTRY:+${ORBIT_REGISTRY}/}${ORBIT_NGINX_IMAGE:-nginx:alpine}', '    image: nginx:alpine'],
  ['    image: ${ORBIT_REGISTRY:+${ORBIT_REGISTRY}/}orbit-link-gateway:${ORBIT_LINK_GATEWAY_TAG:-local}', '    image: orbit-link-gateway:local'],
  ['    image: ${ORBIT_REGISTRY:+${ORBIT_REGISTRY}/}${ORBIT_NATS_IMAGE:-nats:2.15-alpine}', '    image: nats:2.15-alpine'],
]);
const TWO_STAGE_WEB_IMAGE = [
  '    # Empty unless ORBIT_IMAGE_TAG is set, and an empty image is none: Compose names the image it builds after the',
  '    # project, as it always has.',
  '    image: ${ORBIT_IMAGE_TAG:+${ORBIT_REGISTRY:+${ORBIT_REGISTRY}/}orbit-web:${ORBIT_IMAGE_TAG}}',
].join('\n');
const TWO_STAGE_COMMENT = /\n# Where each image comes from\.[^\n]*\n(?:#[^\n]*\n)*\n/;

/**
 * The file as it read before the two-stage release. Only those exact lines are read back: one that differs stays as it
 * is, so the pin of its service sees it, and (s) says which line is missing.
 */
function beforeTwoStage(source) {
  return source.replace(TWO_STAGE_COMMENT, '\n').replace(`  web:\n${TWO_STAGE_WEB_IMAGE}\n`, '  web:\n')
    .split('\n').map((line) => TWO_STAGE_IMAGES.get(line) ?? line).join('\n');
}

const asWritten = readFileSync(path.join(repo, COMPOSE), 'utf8');
const current = beforeTwoStage(asWritten);
const baseline = git('show', `${BASELINE_SHA}:${COMPOSE}`);
const configuration = git('show', `${CONFIGURATION_SHA}:${COMPOSE}`);
const survivingConfiguration = git('show', `${SURVIVING_CONFIGURATION_SHA}:${COMPOSE}`);
const postgresConfiguration = git('show', `${POSTGRES_CONFIGURATION_SHA}:${COMPOSE}`);

/**
 * Split a Compose document into its top-level `services:` blocks, in file order. Blank lines and
 * top-level comments trailing a block introduce the NEXT service, so they are dropped rather than
 * attributed to the previous one — otherwise removing a service would look like an edit to the
 * service that happened to precede it.
 */
function services(source) {
  const body = source.match(/^services:\n([\s\S]*?)(?=^\S|(?![\s\S]))/m)?.[1] ?? '';
  const blocks = new Map();
  let name = null;
  let lines = [];
  const close = () => {
    while (lines.length && /^( {2}#|\s*$)/.test(lines[lines.length - 1])) lines.pop();
    blocks.set(name, lines.join('\n'));
  };
  for (const line of body.split('\n')) {
    const header = line.match(/^ {2}([a-z][a-z0-9_-]*):$/);
    if (header) {
      if (name) close();
      name = header[1];
      lines = [line];
    } else if (name) {
      lines.push(line);
    }
  }
  if (name) close();
  return blocks;
}

// Log rotation is the one line every service gained in 4d443784, on purpose: an uncapped
// json-file log is how orbit-gateway's access log reached 1GB. It sets a driver option, not a mount
// or a process, so it is set aside before any comparison below rather than moving the pin.
const LOGGING = '    logging: *logging';
const withoutLogging = (block) => block.split('\n').filter((line) => line !== LOGGING).join('\n');

const currentServices = new Map(
  [...services(current)].map(([name, block]) => [name, withoutLogging(block)]));
const baselineServices = services(baseline);
const configurationServices = new Map(
  [...services(configuration)].map(([name, block]) => [name, withoutLogging(block)]));
const survivingConfigurationServices = new Map(
  [...services(survivingConfiguration)].map(([name, block]) => [name, withoutLogging(block)]));
const postgresConfigurationServices = new Map(
  [...services(postgresConfiguration)].map(([name, block]) => [name, withoutLogging(block)]));

test('the baseline commit really is the nine-service stack this change removes from', () => {
  assert.deepEqual([...baselineServices.keys()],
    [...EXPECTED_SERVICES.slice(0, 3), ...REMOVED_SERVICES, ...EXPECTED_SERVICES.slice(3)]);
});

test('the approved configuration commits still have exactly the five surviving services', () => {
  assert.deepEqual([...configurationServices.keys()], EXPECTED_SERVICES);
  assert.deepEqual([...survivingConfigurationServices.keys()], EXPECTED_SERVICES);
});

test('(a) Compose declares exactly the five surviving services, the wiki worker, the Docker channel, the managed runners\' firewall, the runner link gateway, its NATS and the monitoring profile\'s', () => {
  assert.deepEqual([...currentServices.keys()].sort(), [...EXPECTED_SERVICES, ...APPROVED_ADDITIONS].sort());
  assert.equal(currentServices.size, 19);
});

test('(b) no removed sidecar is named anywhere in Compose', () => {
  for (const removed of REMOVED_SERVICES) {
    assert.equal(current.includes(removed), false,
      `docker-compose.yml still mentions ${removed}`);
  }
});

test('(c) nothing was added back: no new service, no new always-on process, no init job', () => {
  // Every surviving service already existed at the baseline — a replacement observer cannot hide
  // behind a new name. The one exception is the service the owner added on 2026-10-07, by its name.
  for (const name of currentServices.keys()) {
    if (APPROVED_ADDITIONS.includes(name)) continue;
    assert.ok(baselineServices.has(name), `${name} is a service the baseline did not have`);
  }
  const alwaysOn = (blocks) => [...blocks]
    .filter(([, block]) => /^\s+restart: unless-stopped$/m.test(block))
    .map(([name]) => name);
  // No resident process beyond the ones the five surviving services already ran, the wiki worker and
  // the Docker channel: resident processes too (restart: unless-stopped), which is what the owner approved.
  assert.deepEqual(alwaysOn(currentServices).sort(),
    [...alwaysOn(baselineServices).filter((name) => currentServices.has(name)),
      ...APPROVED_ADDITIONS.filter((name) => !ONE_SHOT.includes(name))].sort());
  // The one run-once service the owner's monitoring decision allows, by name: it sets no restart policy at all.
  for (const name of ONE_SHOT) assert.doesNotMatch(currentServices.get(name), /^\s+restart:/m, `${name} restarts`);
  // No one-shot substitute: nothing may declare a run-once profile or a restart policy that
  // re-runs a job, and no service may be introduced solely to be `docker compose run`. The three
  // profiles are the Docker channel's, the managed runners' firewall's and the runner link's, which the gateway
  // and its NATS share, and they keep each off where a deployment's .env does not name it.
  const profiled = [...currentServices]
    .filter(([, block]) => /^\s+profiles:/m.test(block))
    .map(([name, block]) => [name, block.match(/^\s+profiles:.*$/gm)]);
  assert.deepEqual(profiled, [
    [DOCKER_CHANNEL, [`    profiles: [${MANAGED_RUNNERS_PROFILE}]`]],
    [MANAGED_RUNNER_FIREWALL, [`    profiles: [${FIREWALL_PROFILE}]`]],
    [LINK_GATEWAY, [`    profiles: [${LINK_PROFILE}]`]],
    [NATS, [`    profiles: [${LINK_PROFILE}]`]],
    ...MONITORING.map((name) => [name, [`    profiles: [${MONITORING_PROFILE}]`]]),
  ]);
  assert.equal(current.match(/^\s+profiles:/gm).length, 13);
  assert.doesNotMatch(current, /^\s+restart: (on-failure|always)$/m);
  assert.doesNotMatch(current, /\bexecutable-acceptance-dead-man\b/);
});

test('(i) the postgres service definition matches the approved configuration, byte for byte', () => {
  assert.equal(currentServices.get('postgres'), postgresConfigurationServices.get('postgres'));
  // The bind mount whose relative path once served production an empty database.
  assert.match(currentServices.get('postgres'), /- \.\/data\/postgres:\/var\/lib\/postgresql\/data/);
});

test('(j) the gateway service definition is unchanged and still mounts ./gateway/nginx.conf', () => {
  assert.equal(currentServices.get('gateway'), baselineServices.get('gateway'));
  assert.match(currentServices.get('gateway'),
    /- \.\/gateway\/nginx\.conf:\/etc\/nginx\/conf\.d\/default\.conf:ro/);
});

test('(s) the two-stage release names each image through variables, and changes nothing else in the file', () => {
  assert.match(asWritten, TWO_STAGE_COMMENT, 'docker-compose.yml no longer introduces the image variables');
  assert.ok(asWritten.includes(`  web:\n${TWO_STAGE_WEB_IMAGE}\n`), 'web\'s image line is not the two-stage release\'s');
  const lines = asWritten.split('\n');
  // The apiserver and the wiki worker run one image.
  const uses = { 'orbit-apiserver': 2, nginx: 1, 'orbit-link-gateway': 1, nats: 1 };
  for (const [line, before] of TWO_STAGE_IMAGES) {
    const name = before.match(/image: ([a-z-]+)/)[1];
    assert.equal(lines.filter((each) => each === line).length, uses[name], `docker-compose.yml no longer has ${line.trim()}`);
  }
  // postgres and pgbackup as before, which deploy/postgres-pinned.yml pins where it is listed, and the two images no
  // two-stage release deploys, still built where they run and named as before.
  assert.deepEqual(lines.filter((line) => /^\s+image:/.test(line) && !TWO_STAGE_IMAGES.has(line) && !TWO_STAGE_WEB_IMAGE.endsWith(line)),
    ['    image: postgres:16-alpine', '    image: postgres:16-alpine', '    image: orbit-docker-channel:local',
      '    image: orbit-cloud-runner-firewall:local',
      // The monitoring profile's (2026-11-20, the top of this file): (t) pins them. pg-monitor-role runs pgbackup's image,
      // which deploy/postgres-pinned.yml pins with theirs.
      `    image: \${ORBIT_REGISTRY:+\${ORBIT_REGISTRY}/}\${ORBIT_PROMETHEUS_IMAGE:-${PROMETHEUS_IMAGE}}`,
      `    image: \${ORBIT_REGISTRY:+\${ORBIT_REGISTRY}/}\${ORBIT_NODE_EXPORTER_IMAGE:-${NODE_EXPORTER_IMAGE}}`,
      `    image: \${ORBIT_REGISTRY:+\${ORBIT_REGISTRY}/}\${ORBIT_NGINX_EXPORTER_IMAGE:-${NGINX_EXPORTER_IMAGE}}`,
      `    image: \${ORBIT_REGISTRY:+\${ORBIT_REGISTRY}/}\${ORBIT_NATS_EXPORTER_IMAGE:-${NATS_EXPORTER_IMAGE}}`,
      '    image: postgres:16-alpine',
      `    image: \${ORBIT_REGISTRY:+\${ORBIT_REGISTRY}/}\${ORBIT_POSTGRES_EXPORTER_IMAGE:-${POSTGRES_EXPORTER_IMAGE}}`,
      `    image: \${ORBIT_REGISTRY:+\${ORBIT_REGISTRY}/}\${ORBIT_GRAFANA_IMAGE:-${GRAFANA_IMAGE}}`,
      `    image: \${ORBIT_REGISTRY:+\${ORBIT_REGISTRY}/}\${ORBIT_LOKI_IMAGE:-${LOKI_IMAGE}}`,
      `    image: \${ORBIT_REGISTRY:+\${ORBIT_REGISTRY}/}\${ORBIT_ALLOY_IMAGE:-${ALLOY_IMAGE}}`]);
});

/** What Compose acts on: comments and blank lines document a block, they cannot run a process. */
function directives(block) {
  return block.split('\n').filter((line) => !/^\s*(#|$)/.test(line));
}

/**
 * The directives of a service block the baseline block does not account for. Both are walked in
 * order, each directive claiming the earliest baseline line that still matches it, so a directive
 * the current block no longer has just moves the pointer along and costs nothing, while one that is
 * added, duplicated, or moved earlier in the block finds nothing left to claim. An unmatched
 * directive leaves the pointer where it was, so a single addition is reported as a single line.
 */
function directivesNotInBaseline(block, baselineBlock) {
  const baselineLines = directives(baselineBlock);
  const unaccounted = [];
  let i = 0;
  for (const line of directives(block)) {
    const at = baselineLines.indexOf(line, i);
    if (at === -1) unaccounted.push(line);
    else i = at + 1;
  }
  return unaccounted;
}

// Unlike postgres and gateway, these three carry no relative bind mount to fence off — but for the
// apiserver's ./data/files, which is pinned line for line among its approved blocks below — so the
// guarantee here is one-directional on purpose: nothing beyond the fixed configuration may be
// added to a surviving service, while
// a directive the repository has genuinely stopped needing is free to leave and the prose around
// it is free to be rewritten. Byte equality made both of those look like the thing this file exists
// to catch, and left this test red on main: 7334a09c dropped a rollout-gate env the apiserver had
// stopped reading, and 5969060e reworded a comment in web. Neither can start a resident observer,
// which is the one thing being fenced off here.
//
// That env is cited by its SHA rather than spelled out on purpose. 0225's removal census
// (src/apiserver/src/sessions/session-current-work-startup-removal.spec.ts, case (c)) asserts the
// repository holds no mention of that identifier outside the migration that dropped it, and it
// cannot tell a READER of the flag from prose about its removal — which is exactly why it carves
// out the migration's own comment. Naming it here put main's only red on the board.
//
// The exception is an approved block of the apiserver's. It is listed here as directives — comments
// explaining it do not count — so a line added anywhere else still turns this red exactly as it did before.
const APPROVED_APISERVER_BLOCKS = [
  // The stop grace period (2026-11-11, card 34vneMIw93BkO20LqQJnS, the top of this file): 30 s, which
  // src/apiserver/src/common/graceful-stop.spec.ts reads and holds the apiserver's own stop bounds under. Listed first
  // because the line comes right after `logging`, before the environment.
  [
    '    stop_grace_period: 30s',
  ],
  // Hold main's switch (project 35L8Xr0aXIy8WbGPNyL0M, "Give the front project a clear run into main"): the repositories in
  // which one landing may hold its target branch, empty unless the host's .env sets it, which is off. The account owner
  // approved the project, whose goal says that the feature ships behind a switch that is off (rules approved 2026-12-30).
  // Turning it on needs a separate approval. No service, mount or port is added. It comes right after the Wiki's canary
  // owners in the file, before the Run stopped wake's.
  [
    '      ORBIT_LANDING_HOLD_REPOS: "${ORBIT_LANDING_HOLD_REPOS:-}"',
  ],
  // The Run stopped wake's switch (2026-11-20, ce80000db8, the top of this file): on unless the host's .env sets
  // ORBIT_RUN_STOPPED_WAKE_MODE to off. It comes right after the Wiki's canary owners in the file, before PORT.
  [
    '      ORBIT_RUN_STOPPED_WAKE: "${ORBIT_RUN_STOPPED_WAKE_MODE:-on}"',
  ],
  // The ping sweep's switch (2026-12-18, project 35GOGXD8h8J95QoVCdhWQ, the top of this file): on unless the host's .env
  // sets ORBIT_RUN_EVENT_PING_SWEEP_MODE to off. It comes right after the Run stopped wake, before PORT.
  [
    '      ORBIT_RUN_EVENT_PING_SWEEP: "${ORBIT_RUN_EVENT_PING_SWEEP_MODE:-on}"',
  ],
  // The log format (2026-11-23, task 350mIJ1Dm9cOVsvHhJAhm, the top of this file): JSON lines with the request id unless
  // the host's .env says text. It comes right after PORT in the file, before CORS_ORIGINS.
  [
    '      ORBIT_LOG_FORMAT: "${ORBIT_LOG_FORMAT:-json}"',
  ],
  // Claude Code on an OpenAI key (2026-11-11, the top of this file): its flag, the flag of the owner's own Codex login
  // pool, and the upstream hosts an admin lists besides api.openai.com, each empty unless the host's .env sets it. They
  // come right after PUBLIC_ORIGIN's line in the file, before the proxies'.
  [
    '      ORBIT_CLAUDE_OPENAI_GATEWAY: "${ORBIT_CLAUDE_OPENAI_GATEWAY:-}"',
    '      ORBIT_CLAUDE_CODEX_LOGIN_GATEWAY: "${ORBIT_CLAUDE_CODEX_LOGIN_GATEWAY:-}"',
    '      ORBIT_SESSION_RELEASE_V1: "${ORBIT_SESSION_RELEASE_V1:-}"',
    '      ORBIT_GATEWAY_UPSTREAM_HOSTS: "${ORBIT_GATEWAY_UPSTREAM_HOSTS:-}"',
  ],
  // Orbit's own models (2026-12-30, task 35NPCICulahLTY61tPyZi of project 35NP8QvJxYTTWJ0fCp4yD, whose description asks for
  // both lines "with the switch off"): the switch and Orbit's DeepSeek key for them, and the daily limit on free use (task
  // 35NPCIEfcqyHbIVbizmvP of the same project), each empty unless the host's .env sets it. They come right after the upstream hosts' line in the file, before the proxies'.
  [
    '      ORBIT_MODELS_ENABLED: "${ORBIT_MODELS_ENABLED:-}"',
    '      ORBIT_MODELS_DEEPSEEK_API_KEY: "${ORBIT_MODELS_DEEPSEEK_API_KEY:-}"',
    '      ORBIT_MODELS_FREE_DAILY_LIMIT_USD: "${ORBIT_MODELS_FREE_DAILY_LIMIT_USD:-}"',
  ],
  // The proxies in front of the gateway (2026-10-28, the top of this file), empty unless the host's .env sets it.
  // The line comes right after those of Orbit's own models, before the runner link's.
  [
    '      TRUSTED_PROXIES: "${TRUSTED_PROXIES:-}"',
  ],
  // The live viewer streams' cap (2026-11-19, the top of this file), empty unless the host's .env sets it. The line comes
  // right after the proxies', before the push channels.
  [
    '      VIEWER_STREAMS_MAX: "${VIEWER_STREAMS_MAX:-}"',
  ],
  // One APNs key per environment (2026-11-19, the top of this file), each empty unless the host's .env sets it. The lines
  // come right after APNS_KEY_ID, before the runner link's.
  [
    '      APNS_SANDBOX_KEY: "${APNS_SANDBOX_KEY:-}"',
    '      APNS_SANDBOX_KEY_ID: "${APNS_SANDBOX_KEY_ID:-}"',
    '      APNS_PRODUCTION_KEY: "${APNS_PRODUCTION_KEY:-}"',
    '      APNS_PRODUCTION_KEY_ID: "${APNS_PRODUCTION_KEY_ID:-}"',
  ],
  // Sign in with Apple (2026-12-01, extended 2026-12-09 with WEB_CLIENT_ID, the top of this file), each empty unless
  // the host's .env sets it. The lines come right after the APNs ones, before FCM's.
  [
    '      APPLE_SIGN_IN_CLIENT_IDS: "${APPLE_SIGN_IN_CLIENT_IDS:-}"',
    '      APPLE_SIGN_IN_WEB_CLIENT_ID: "${APPLE_SIGN_IN_WEB_CLIENT_ID:-}"',
    '      APPLE_SIGN_IN_SIGNUP: "${APPLE_SIGN_IN_SIGNUP:-}"',
    '      APPLE_SIGN_IN_TEAM_ID: "${APPLE_SIGN_IN_TEAM_ID:-}"',
    '      APPLE_SIGN_IN_KEY_ID: "${APPLE_SIGN_IN_KEY_ID:-}"',
    '      APPLE_SIGN_IN_KEY: "${APPLE_SIGN_IN_KEY:-}"',
  ],
  // Web Push to browsers (2026-11-27, the top of this file), each empty unless the host's .env sets it. The lines come
  // right after FCM's, before the runner link's.
  [
    '      WEB_PUSH_PUBLIC_KEY: "${WEB_PUSH_PUBLIC_KEY:-}"',
    '      WEB_PUSH_PRIVATE_KEY: "${WEB_PUSH_PRIVATE_KEY:-}"',
    '      WEB_PUSH_SUBJECT: "${WEB_PUSH_SUBJECT:-}"',
  ],
  // The runner link's connection tokens (2026-10-25, the top of this file): the Ed25519 signing key, the link
  // gateway's address and the secret the gateway reads revocations with, each empty unless the host's .env sets it.
  // Listed before the managed runners' because the lines come before theirs in the file.
  [
    '      RUNNER_LINK_SIGNING_KEY: "${RUNNER_LINK_SIGNING_KEY:?this build serves runners only over the runner link, and this deployment has none. Run .claude/skills/upgrade/upgrade.sh, which sets it up. docs/self-hosting.md, Runner link}"',
    '      RUNNER_LINK_URL: "${RUNNER_LINK_URL:-}"',
    '      RUNNER_LINK_GATEWAY_TOKEN: "${RUNNER_LINK_GATEWAY_TOKEN:-}"',
  ],
  // The runner link's hints (2026-10-25, the top of this file): where the apiserver publishes them, the nats service unless
  // the host's .env names another server, and read only while the link above is configured. It comes after the link's
  // lines in the file, and before the managed runners'.
  [
    '      RUNNER_LINK_NATS_URL: "${RUNNER_LINK_NATS_URL:-nats://nats:4222}"',
  ],
  // The runner link gateway's forwarding (2026-10-25, the top of this file): the listener the gateway calls the runner
  // routes through, on every interface of the container and published nowhere, and the apiserver's NATS nkey seed, empty
  // unless the host's .env sets it. It comes after the hints' line in the file, and before the managed runners'.
  [
    '      RUNNER_LINK_INTERNAL_PORT: "${RUNNER_LINK_INTERNAL_PORT:-3001}"',
    '      RUNNER_LINK_INTERNAL_HOST: "${RUNNER_LINK_INTERNAL_HOST:-0.0.0.0}"',
    '      RUNNER_LINK_NATS_SEED: "${RUNNER_LINK_NATS_APISERVER_SEED:-}"',
  ],
  // The internal metrics listener (2026-11-20, the top of this file): fixed, so that deploy/monitoring/prometheus.yml
  // scrapes the port it opens on, on every interface of the container and published nowhere. It comes right after the
  // forwarding's lines in the file, before the releases'.
  [
    '      METRICS_INTERNAL_PORT: "9091"',
    '      METRICS_INTERNAL_HOST: 0.0.0.0',
  ],
  // The runner link's releases (2026-10-25, the top of this file): where the apiserver reads what /dl publishes, the web
  // container beside it unless the host's .env names another. It comes after the forwarding's lines in the file, and
  // before the managed runners'.
  [
    '      RUNNER_RELEASE_DL_URL: "${RUNNER_RELEASE_DL_URL:-http://web/dl/}"',
  ],
  // Drive' store (2026-11-02, the top of this file): local unless the host's .env says s3, and the S3-compatible
  // bucket's endpoint, bucket, key pair and region, each empty unless .env sets it. It comes after the releases' line in
  // the file, and before the managed runners'. Amended on 2026-11-24, when the drive was renamed Drive (project
  // 352m8OwBHdxxcHAOboe9B): each is ORBIT_DRIVE_*, falling back to its ORBIT_FILES_* name in the host's .env.
  [
    '      ORBIT_DRIVE_BACKEND: "${ORBIT_DRIVE_BACKEND:-${ORBIT_DOCUMENTS_BACKEND:-${ORBIT_FILES_BACKEND:-local}}}"',
    '      ORBIT_DRIVE_S3_ENDPOINT: "${ORBIT_DRIVE_S3_ENDPOINT:-${ORBIT_DOCUMENTS_S3_ENDPOINT:-${ORBIT_FILES_S3_ENDPOINT:-}}}"',
    '      ORBIT_DRIVE_S3_BUCKET: "${ORBIT_DRIVE_S3_BUCKET:-${ORBIT_DOCUMENTS_S3_BUCKET:-${ORBIT_FILES_S3_BUCKET:-}}}"',
    '      ORBIT_DRIVE_S3_ACCESS_KEY_ID: "${ORBIT_DRIVE_S3_ACCESS_KEY_ID:-${ORBIT_DOCUMENTS_S3_ACCESS_KEY_ID:-${ORBIT_FILES_S3_ACCESS_KEY_ID:-}}}"',
    '      ORBIT_DRIVE_S3_SECRET_ACCESS_KEY: "${ORBIT_DRIVE_S3_SECRET_ACCESS_KEY:-${ORBIT_DOCUMENTS_S3_SECRET_ACCESS_KEY:-${ORBIT_FILES_S3_SECRET_ACCESS_KEY:-}}}"',
    '      ORBIT_DRIVE_S3_REGION: "${ORBIT_DRIVE_S3_REGION:-${ORBIT_DOCUMENTS_S3_REGION:-${ORBIT_FILES_S3_REGION:-}}}"',
    '      ORBIT_DRIVE_S3_MIRROR: "${ORBIT_DRIVE_S3_MIRROR:-${ORBIT_DOCUMENTS_S3_MIRROR:-${ORBIT_FILES_S3_MIRROR:-0}}}"',
  ],
  // Direct chunk transfer (2026-12-04; project 358OsKReFbvmRoMQ6dFw3, step 3, task 358Ou7EgHyuzscv6MBDZ6; the account
  // owner decided that day that any deployment turns it on by setting ORBIT_DRIVE_S3_DIRECT_ENDPOINT, design section 9
  // items 5 and 6): the endpoint runners reach the bucket at and the key pair that signs their URLs, each empty unless
  // the host's .env sets it. New names, with no older ones. No service, mount or port is added, and a deployment whose
  // .env names none of them sends every chunk through the apiserver, as before. Right after the store's lines.
  [
    '      ORBIT_DRIVE_S3_DIRECT_ENDPOINT: "${ORBIT_DRIVE_S3_DIRECT_ENDPOINT:-}"',
    '      ORBIT_DRIVE_S3_DIRECT_ACCESS_KEY_ID: "${ORBIT_DRIVE_S3_DIRECT_ACCESS_KEY_ID:-}"',
    '      ORBIT_DRIVE_S3_DIRECT_SECRET_ACCESS_KEY: "${ORBIT_DRIVE_S3_DIRECT_SECRET_ACCESS_KEY:-}"',
  ],
  // Drive' quota and grace period (2026-11-03, the top of this file): the quota, empty unless the host's .env sets it,
  // and pgbackup's two retention values with its own defaults. They come right after the store's lines in the file.
  // Amended on 2026-11-24 like the store's lines: ORBIT_DRIVE_*, falling back to ORBIT_FILES_*. On 2026-12-01 the quota
  // became the Drive's default per account (docs/mocks/drive-account-quota, D1 B): a new name, with no older one.
  [
    '      ORBIT_DRIVE_ACCOUNT_QUOTA_BYTES: "${ORBIT_DRIVE_ACCOUNT_QUOTA_BYTES:-}"',
    '      ORBIT_DRIVE_STORE_QUOTA_BYTES: "${ORBIT_DRIVE_STORE_QUOTA_BYTES:-${ORBIT_DOCUMENTS_STORE_QUOTA_BYTES:-${ORBIT_FILES_STORE_QUOTA_BYTES:-}}}"',
    '      ORBIT_BASE_BACKUP_INTERVAL: "${ORBIT_BASE_BACKUP_INTERVAL:-86400}"',
    '      ORBIT_BASE_BACKUP_KEEP: "${ORBIT_BASE_BACKUP_KEEP:-2}"',
  ],
  // Multi-machine workspaces (project 35CjAc5RKiCV02rda8jNh, T7 35Cjbpk6Cgyelk3wW51QX): owner Gate G1 ruling
  // 35D6Sy6QkfVwt1gUT3ulL (2026-12-11T23:55:51Z). The switch stays false unless the host's .env sets it.
  // No service, mount, or port is added. Task 35EKyLEBdLnu8lwU94fzC added the second switch, ORBIT_MULTI_MACHINE_ATTACH
  // (Gate G3), right after it, also false unless the host's .env sets it: without the line, .env never reached the apiserver.
  [
    '      ORBIT_MULTI_MACHINE_READS: "${ORBIT_MULTI_MACHINE_READS:-false}"',
    '      ORBIT_MULTI_MACHINE_ATTACH: "${ORBIT_MULTI_MACHINE_ATTACH:-false}"',
  ],
  // Managed runners on this host's Docker (2026-10-17, the top of this file): the switch, off unless the
  // host's .env says true; the profile's fixed path; and the directory holding the profile and the Docker
  // channel's token and socket, read-only, with /dev/null standing in where .env names none, so that an
  // existing deployment gains nothing on its disk.
  [
    '      ORBIT_MANAGED_RUNNERS_ENABLED: "${ORBIT_MANAGED_RUNNERS_ENABLED:-false}"',
    // Approved by the account owner on 2026-11-24 (13:24:44Z, Orbit owner question item 353A3PcmP9bnqWpDCRayY, project
    // 35370KiEBDnxlOS5Yyaxh), added by main commit 84eab3a5fb: the drive's switch, off unless the host's .env says true.
    // The owner approved the line in both forms at that time; fix task 353ADwf90oOHuEm2Jp52K pinned the Drive form
    // and this is the Drive form: ORBIT_DRIVE_ENABLED, falling back to ORBIT_DOCUMENTS_ENABLED and then ORBIT_FILES_ENABLED.
    '      ORBIT_DRIVE_ENABLED: "${ORBIT_DRIVE_ENABLED:-${ORBIT_DOCUMENTS_ENABLED:-${ORBIT_FILES_ENABLED:-false}}}"',
    // Approved by the coordinator of project 35LzkFFwDjFJKGNU8Ek6j on 2026-12-30 for task 35LzmA2qouYm4opQIdYMM: billing's switch,
    // off unless the host's .env says true. It does not approve turning billing on in production.
    '      ORBIT_BILLING_ENABLED: "${ORBIT_BILLING_ENABLED:-false}"',
    // Added by task 35LzmA6SQER3gcqA1oGGS, whose description asks for the setting: what a plan's limits do while billing is on,
    // recorded only unless the host's .env says enforce. It does not approve enforcing them in production.
    '      ORBIT_BILLING_LIMITS: "${ORBIT_BILLING_LIMITS:-record}"',
    '      ORBIT_MANAGED_RUNNER_BROWSER_ENABLED: "${ORBIT_MANAGED_RUNNER_BROWSER_ENABLED:-false}"',
    '      ORBIT_MANAGED_RUNNER_SANDBOX_ENABLED: "${ORBIT_MANAGED_RUNNER_SANDBOX_ENABLED:-false}"',
    // Approved by owner rulings 35K5uxsRL4hVhEKZLRzcP (P7c preview rollout) and 35KKCstJHYJAMtNNGrUcq (O3 hosted services), 2026-12-24.
    '      ORBIT_MANAGED_RUNNER_PREVIEW_ENABLED: "${ORBIT_MANAGED_RUNNER_PREVIEW_ENABLED:-false}"',
    '      ORBIT_MANAGED_RUNNER_SERVICES_ENABLED: "${ORBIT_MANAGED_RUNNER_SERVICES_ENABLED:-false}"',
    // Approved by the coordinator of project 35M2mydzMslw5dnXLkLLd on 2026-12-28 for task 35M2oALx31UOuSOVVaYtM: the bucket
    // the hosted services' backups go to, each empty unless the host's .env sets it. Off unless all five are set. It does
    // not approve turning them on in production.
    '      ORBIT_SERVICE_BACKUP_S3_ENDPOINT: "${ORBIT_SERVICE_BACKUP_S3_ENDPOINT:-}"',
    '      ORBIT_SERVICE_BACKUP_S3_BUCKET: "${ORBIT_SERVICE_BACKUP_S3_BUCKET:-}"',
    '      ORBIT_SERVICE_BACKUP_S3_REGION: "${ORBIT_SERVICE_BACKUP_S3_REGION:-}"',
    '      ORBIT_SERVICE_BACKUP_S3_ACCESS_KEY_ID: "${ORBIT_SERVICE_BACKUP_S3_ACCESS_KEY_ID:-}"',
    '      ORBIT_SERVICE_BACKUP_S3_SECRET_ACCESS_KEY: "${ORBIT_SERVICE_BACKUP_S3_SECRET_ACCESS_KEY:-}"',
    '      ORBIT_OPENCODE_FREE_TRIAL_CLOUD: "${ORBIT_OPENCODE_FREE_TRIAL_CLOUD:-false}"',
    '      ORBIT_MANAGED_RUNNERS_PROFILE: /var/lib/orbit-cloud-runners/profile.json',
    '    volumes:',
    '      - "${ORBIT_MANAGED_RUNNERS_DIR:-/dev/null}:/var/lib/orbit-cloud-runners:ro"',
    // Amended on 2026-11-20, when the owner renamed orbit-managed to orbit-cloud with a migration: the same directory,
    // read-only, at its path from before, which profile.json and channel.json written by an earlier install name.
    '      - "${ORBIT_MANAGED_RUNNERS_DIR:-/dev/null}:/var/lib/orbit-managed-runners:ro"',
  ],
  // Drive' directory (2026-11-02, the top of this file): the local store and the uploads' temporary files, a bind
  // mount of ./data/files beside ./data/postgres. It is the next entry of the managed runners' `volumes:`, before the name
  // every apiserver answers to.
  [
    '      - ./data/files:/var/lib/orbit/files',
  ],
  // The name every apiserver answers to (2026-10-28, the top of this file), which the web gateway's routes for several
  // apiservers reach them by. It comes after the managed runners' lines in the file, behind the port the service exposes.
  [
    '    networks:',
    '      default:',
    '        aliases: [orbit-apiservers]',
  ],
];
const APPROVED_APISERVER_ADDITIONS = APPROVED_APISERVER_BLOCKS.flat();
// The runner binaries' source (2026-11-15, 1f187cac2, the top of this file): two of web's build args.
const APPROVED_WEB_BLOCK = [
  '        ORBIT_RUNNER_SOURCE: "${ORBIT_RUNNER_SOURCE:-.}"',
  '        ORBIT_RUNNER_SOURCE_SHA: "${ORBIT_RUNNER_SOURCE_SHA:-}"',
];
// Google Analytics (2026-12-16, 48ee317cce): web's measurement ID build arg, empty by default, which sends nothing.
// It sits before ORBIT_SOURCE_SHA, apart from the runner source's two, so it is a block of its own.
const APPROVED_WEB_ANALYTICS = [
  '        GA_MEASUREMENT_ID: "${GA_MEASUREMENT_ID:-}"',
];
// The public homepage's switch (2026-12-23), which the account owner asked for in place of the orbitd.io host name: web's
// only environment, off unless the host's .env says true. No service, mount or port is added.
const APPROVED_WEB_HOMEPAGE = [
  '    environment:',
  '      ORBIT_HOMEPAGE: "${ORBIT_HOMEPAGE:-false}"',
];
// Drive' off-host copy (2026-11-02, the top of this file): the sidecar reads the files directory and cannot write it.
// Its bucket settings were amended on 2026-11-24 like the apiserver's: ORBIT_DRIVE_*, falling back to ORBIT_FILES_*.
const PGBACKUP_FILES_MOUNT = '      - ./data/files:/var/lib/orbit/files:ro';
const PGBACKUP_S3_MIRROR = [
  '      ORBIT_DRIVE_S3_MIRROR: "${ORBIT_DRIVE_S3_MIRROR:-${ORBIT_DOCUMENTS_S3_MIRROR:-${ORBIT_FILES_S3_MIRROR:-0}}}"',
  '      ORBIT_DRIVE_S3_ENDPOINT: "${ORBIT_DRIVE_S3_ENDPOINT:-${ORBIT_DOCUMENTS_S3_ENDPOINT:-${ORBIT_FILES_S3_ENDPOINT:-}}}"',
  '      ORBIT_DRIVE_S3_BUCKET: "${ORBIT_DRIVE_S3_BUCKET:-${ORBIT_DOCUMENTS_S3_BUCKET:-${ORBIT_FILES_S3_BUCKET:-}}}"',
  '      ORBIT_DRIVE_S3_ACCESS_KEY_ID: "${ORBIT_DRIVE_S3_ACCESS_KEY_ID:-${ORBIT_DOCUMENTS_S3_ACCESS_KEY_ID:-${ORBIT_FILES_S3_ACCESS_KEY_ID:-}}}"',
  '      ORBIT_DRIVE_S3_SECRET_ACCESS_KEY: "${ORBIT_DRIVE_S3_SECRET_ACCESS_KEY:-${ORBIT_DOCUMENTS_S3_SECRET_ACCESS_KEY:-${ORBIT_FILES_S3_SECRET_ACCESS_KEY:-}}}"',
  '      ORBIT_DRIVE_S3_REGION: "${ORBIT_DRIVE_S3_REGION:-${ORBIT_DOCUMENTS_S3_REGION:-${ORBIT_FILES_S3_REGION:-}}}"',
];
// The archive's S3 copy (2026-11-27, the top of this file), right after the Drive bucket's lines.
const PGBACKUP_S3_ARCHIVE = [
  '      ORBIT_BACKUP_S3_TARGET: "${ORBIT_BACKUP_S3_TARGET:-}"',
  '      ORBIT_BACKUP_S3_ENDPOINT: "${ORBIT_BACKUP_S3_ENDPOINT:-}"',
  '      ORBIT_BACKUP_S3_REGION: "${ORBIT_BACKUP_S3_REGION:-}"',
  '      ORBIT_BACKUP_S3_ACCESS_KEY_ID: "${ORBIT_BACKUP_S3_ACCESS_KEY_ID:-}"',
  '      ORBIT_BACKUP_S3_SECRET_ACCESS_KEY: "${ORBIT_BACKUP_S3_SECRET_ACCESS_KEY:-}"',
];
// The approved additions to postgres's command that (k) sets aside, which (i) pins byte for byte with the rest of the
// service. Each is found by its LAST line: `      - -c` opens every setting, so a block's first line would find the
// command's first setting instead. Only its lines and the comment directly above them go, up to the directive before
// that comment, so the work_mem and JIT comments above jit=off still count.
const APPROVED_POSTGRES_BLOCKS = [
  // shared_buffers and effective_cache_size (2026-11-06, POSTGRES_CONFIGURATION_SHA above), right after jit=off.
  [
    '      - -c',
    '      - shared_buffers=4GB',
    '      - -c',
    '      - effective_cache_size=12GB',
  ],
];
test('nothing beyond the approved configuration was added to pgbackup, apiserver or web', () => {
  const approved = { pgbackup: [...PGBACKUP_S3_MIRROR, ...PGBACKUP_S3_ARCHIVE, PGBACKUP_FILES_MOUNT], apiserver: APPROVED_APISERVER_ADDITIONS, web: [...APPROVED_WEB_ANALYTICS, ...APPROVED_WEB_BLOCK, ...APPROVED_WEB_HOMEPAGE] };
  for (const [name, additions] of Object.entries(approved)) {
    assert.deepEqual(
      directivesNotInBaseline(currentServices.get(name), survivingConfigurationServices.get(name)),
      additions,
      `${name} declares something the baseline did not: adding to a surviving service is forbidden`);
  }
});

/**
 * `source` without the service `name` and the comment lines that introduce it, as the file read before
 * that service was added: the blank line before its comment stays, the one after its block goes.
 */
/** `source` without the monitoring profile's volumes and the comment that introduces them. */
function withoutMonitoringVolumes(source) {
  let lines = source.split('\n');
  const first = lines.indexOf(MONITORING_VOLUMES[0]);
  assert.ok(first > 0, 'docker-compose.yml has no prometheus-data volume');
  assert.deepEqual(lines.slice(first, first + MONITORING_VOLUMES.length), MONITORING_VOLUMES);
  let from = first;
  while (/^ {2}#/.test(lines[from - 1])) from -= 1;
  lines = [...lines.slice(0, from), ...lines.slice(first + MONITORING_VOLUMES.length)];
  return lines.join('\n');
}

function withoutService(source, name) {
  const lines = source.split('\n');
  const header = lines.indexOf(`  ${name}:`);
  assert.ok(header > 0, `docker-compose.yml has no ${name} service`);
  let from = header;
  while (/^ {2}#/.test(lines[from - 1])) from -= 1;
  let to = header + 1;
  while (to < lines.length && !/^ {0,2}\S/.test(lines[to])) to += 1;
  return [...lines.slice(0, from), ...lines.slice(to)].join('\n');
}

/**
 * `source` without the approved additions to a surviving service and the comment blocks that introduce
 * them, the way `withoutService` sets the wiki worker aside: (k) proves what the SIDECAR REMOVAL did, and
 * a pinned addition explained by five lines of prose must not move that proof by six. Each block is set
 * aside on its own, and holds exactly its pinned directives, so everything else in the file still weighs
 * in: a line added anywhere unapproved still turns this red.
 */
function withoutApprovedAdditions(source) {
  let lines = source.split('\n');
  for (const block of [PGBACKUP_S3_MIRROR, PGBACKUP_S3_ARCHIVE, ...APPROVED_APISERVER_BLOCKS, [PGBACKUP_FILES_MOUNT], APPROVED_WEB_ANALYTICS, APPROVED_WEB_BLOCK]) {
    const first = lines.indexOf(block[0]);
    assert.ok(first > 0, `docker-compose.yml no longer has the approved ${block[0].trim()}`);
    const last = lines.indexOf(block[block.length - 1], first);
    assert.ok(last >= first, `docker-compose.yml no longer ends the approved block with ${block[block.length - 1].trim()}`);
    assert.deepEqual(directives(lines.slice(first, last + 1).join('\n')), block);
    let from = first;
    while (from > 0 && /^\s*#/.test(lines[from - 1])) from -= 1;
    lines = [...lines.slice(0, from), ...lines.slice(last + 1)];
  }
  // Found by their last line: their first, such as `    environment:`, opens other blocks too.
  for (const block of [...APPROVED_POSTGRES_BLOCKS, APPROVED_WEB_HOMEPAGE]) {
    const last = lines.indexOf(block[block.length - 1]);
    assert.ok(last > 0, `docker-compose.yml no longer has the approved ${block[block.length - 1].trim()}`);
    const first = last - (block.length - 1);
    assert.deepEqual(lines.slice(first, last + 1), block);
    let from = first;
    while (from > 0 && /^\s*#/.test(lines[from - 1])) from -= 1;
    lines = [...lines.slice(0, from), ...lines.slice(last + 1)];
  }
  return lines.join('\n');
}

// The sidecar removal stays subtraction. The wiki worker the owner added on 2026-10-07 and the Docker
// channel of 2026-10-17 are services of their own, whose every line (l) and (m) pin, and the apiserver's
// approved blocks are pinned beside them, as postgres's are by (i); all are set aside here, so that a line added
// anywhere else still turns this red exactly as it did before those decisions.
test('(k) removing the sidecars is subtraction: setting the approved wiki worker aside, Compose lost more lines than it gained', () => {
  const rest = withoutMonitoringVolumes(withoutApprovedAdditions([WIKI_WORKER, DOCKER_CHANNEL, MANAGED_RUNNER_FIREWALL,
    LINK_GATEWAY, NATS, ...MONITORING].reduce(withoutService, current)));
  const scratch = mkdtempSync(path.join(tmpdir(), 'compose-topology-'));
  try {
    writeFileSync(path.join(scratch, 'baseline.yml'), baseline);
    writeFileSync(path.join(scratch, 'current.yml'), rest);
    // --no-index exits 1 when the files differ, which they do: read its output, not its status.
    const diff = spawnSync('git', ['diff', '--no-index', '--numstat', 'baseline.yml', 'current.yml'],
      { cwd: scratch, encoding: 'utf8' });
    assert.ok([0, 1].includes(diff.status), diff.stderr);
    const [added, deleted] = diff.stdout.trim() ? diff.stdout.trim().split(/\s+/).map(Number) : [0, 0];
    assert.ok(deleted > added, `docker-compose.yml, less the wiki worker, added ${added} and deleted ${deleted} lines`);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  assert.ok(rest.split('\n').length < baseline.split('\n').length);
  // And only the two approved services and the approved additions were set aside: every other service —
  // the apiserver's own added lines and pgbackup's are what the test above pins, line by line, and postgres's what (i)
  // pins — reads exactly as it does in the file, so this test cannot pass by quietly rewriting something else.
  assert.deepEqual(
    new Map([...services(rest)].filter(([name]) => name !== 'apiserver')),
    new Map([...services(withoutApprovedAdditions(current))].filter(([name]) => !['apiserver', ...APPROVED_ADDITIONS].includes(name))));
});

// The definition the owner approved on 2026-10-07 (docs/wiki-server-execution-design.md §4.1), every
// directive of it in order: the apiserver's image with the worker's entry point, no port, no mount, no
// build of its own, no migration — it waits for the apiserver, which applies them — and the System
// model's variables: the four of 2026-10-07, and ORBIT_WIKI_MODEL_THINKING, the opt-in thinking switch the
// owner approved on 2026-11-01 (task 34q5GS4qKNliE7wQoDkep). Changing any of it is a new decision, made here.
test('(l) the wiki worker is exactly the service the owner approved on 2026-10-07', () => {
  assert.deepEqual(directives(currentServices.get(WIKI_WORKER)), [
    '  wiki-worker:',
    '    image: orbit-apiserver:local',
    '    container_name: orbit-wiki-worker',
    '    restart: unless-stopped',
    '    command: node src/apiserver/dist/wiki-worker/main.js',
    '    stop_grace_period: 30s',
    '    environment:',
    '      DATABASE_URL: "postgresql://orbit:orbit@postgres:5432/orbit?schema=public"',
    '      ORBIT_WIKI_MODEL_BASE_URL: "${ORBIT_WIKI_MODEL_BASE_URL:-}"',
    '      ORBIT_WIKI_MODEL_API_KEY: "${ORBIT_WIKI_MODEL_API_KEY:-}"',
    '      ORBIT_WIKI_MODEL: "${ORBIT_WIKI_MODEL:-}"',
    '      ORBIT_WIKI_MODEL_CONCURRENCY: "${ORBIT_WIKI_MODEL_CONCURRENCY:-4}"',
    // Approved by the owner on 2026-11-01 (task 34q5GS4qKNliE7wQoDkep): the opt-in thinking switch, empty by default.
    '      ORBIT_WIKI_MODEL_THINKING: "${ORBIT_WIKI_MODEL_THINKING:-}"',
    '    depends_on:',
    '      apiserver:',
    '        condition: service_healthy',
  ]);
});

test('(l) the System model\'s address and key are given to the wiki worker and to no other service', () => {
  for (const [name, block] of currentServices) {
    const given = directives(block).join('\n').match(/\bORBIT_WIKI_MODEL(?:_[A-Z]+)*\b/g) ?? [];
    // Five: the four of 2026-10-07, and the thinking switch the owner approved on 2026-11-01 (task 34q5GS4qKNliE7wQoDkep).
    if (name === WIKI_WORKER) assert.equal(new Set(given).size, 5, `${name} lacks a System model variable`);
    else assert.deepEqual(given, [], `${name} is given the System model's ${given.join(', ')}`);
  }
  // None of them is a name an agent session carries: Compose prefers the shell's environment to .env.
  assert.doesNotMatch(directives(currentServices.get(WIKI_WORKER)).join('\n'), /ANTHROPIC_/);
});

// The definition the owner's decision of 2026-10-17 allows (see the top of this file), every directive of it in
// order: the restricted Docker channel built from its own Dockerfile, under the one profile a fresh install switches
// on, with no network, no port and two mounts — the Docker socket, which no other service is given, and the managed
// runners' directory it shares with the apiserver. Changing any of it is a new decision, made here.
//
// Amended on 2026-10-17 for task D8 (34hXCWEWAgHqtrxZsMBOh) of the same project, filed from D5's finding that the
// storage budget measured the disk under the managed runners' directory instead of the one Docker's volumes live on:
// a third mount, an anonymous volume, read-only, which Docker keeps beside every runner's data volume, and the command
// naming it to the channel as the disk to measure. The channel gains no write access and no view of Docker's data
// root, and nothing is declared outside this service, so a deployment without the profile has nothing new.
test('(m) the Docker channel is exactly the service the owner allowed on 2026-10-17, off unless its profile is on', () => {
  assert.deepEqual(directives(currentServices.get(DOCKER_CHANNEL)), [
    '  docker-channel:',
    `    profiles: [${MANAGED_RUNNERS_PROFILE}]`,
    '    build:',
    '      context: .',
    '      dockerfile: deploy/managed-runner/docker-channel/Dockerfile',
    '    image: orbit-docker-channel:local',
    '    container_name: orbit-docker-channel',
    '    restart: unless-stopped',
    '    network_mode: none',
    '    command: ["serve", "--config", "/var/lib/orbit-cloud-runners/channel.json", "--disk-probe-path", "/var/lib/orbit-docker-volumes"]',
    '    volumes:',
    '      - /var/run/docker.sock:/var/run/docker.sock',
    '      - "${ORBIT_MANAGED_RUNNERS_DIR:-/dev/null}:/var/lib/orbit-cloud-runners"',
    // Amended on 2026-11-20 (orbit-managed renamed orbit-cloud, with a migration): the same directory at its path from
    // before, which an earlier install's channel.json names.
    '      - "${ORBIT_MANAGED_RUNNERS_DIR:-/dev/null}:/var/lib/orbit-managed-runners"',
    '      - type: volume',
    '        target: /var/lib/orbit-docker-volumes',
    '        read_only: true',
    '    healthcheck:',
    '      test: ["CMD", "python3", "-c", "import socket; socket.socket(socket.AF_UNIX).connect(\'/var/lib/orbit-cloud-runners/channel.sock\')"]',
    '      interval: 5s',
    '      timeout: 5s',
    '      retries: 6',
    '      start_period: 10s',
  ]);
});

test('(m) Docker\'s socket is given to the Docker channel and to no other service', () => {
  for (const [name, block] of currentServices) {
    const given = directives(block).filter((line) => line.includes('docker.sock'));
    assert.deepEqual(given, name === DOCKER_CHANNEL ? ['      - /var/run/docker.sock:/var/run/docker.sock'] : [],
      `${name} is given the Docker socket`);
  }
});

test('(m) Compose names nothing of Kubernetes, Rook, Ceph or CSI', () => {
  assert.doesNotMatch(directives(current).join('\n'),
    /kube|rook|ceph|\bcsi\b|deploy\/managed-runner\/(?!docker-channel\/|firewall\/)|runner-pod|pod-admission|managed-runner-lab/i);
});

// The definition the owner's decision of 2026-10-19 allows (see the top of this file), every directive of it in order:
// the managed runners' host firewall built from its own Dockerfile, under the one profile the install switches on for
// it, in the host's network namespace — where the rules it keeps live — with every capability dropped but NET_ADMIN
// and NET_RAW, no privilege escalation and a read-only root filesystem. Two mounts: its directory in the managed
// runners' (its configuration, and the status the Docker channel reads), and the host's xtables lock, which only the
// legacy iptables backend takes, /dev/null unless the install names it and never made on the host. No Docker socket and
// no port. Changing any of it is a new decision, made here.
test('(n) the managed runners\' firewall is exactly the service the owner allowed on 2026-10-19, off unless its profile is on', () => {
  assert.deepEqual(directives(currentServices.get(MANAGED_RUNNER_FIREWALL)), [
    '  managed-runner-firewall:',
    `    profiles: [${FIREWALL_PROFILE}]`,
    '    build:',
    '      context: .',
    '      dockerfile: deploy/managed-runner/firewall/Dockerfile',
    '    image: orbit-cloud-runner-firewall:local',
    '    container_name: orbit-cloud-runner-firewall',
    '    restart: unless-stopped',
    '    network_mode: host',
    '    cap_drop: [ALL]',
    '    cap_add: [NET_ADMIN, NET_RAW]',
    '    security_opt: ["no-new-privileges:true"]',
    '    read_only: true',
    '    volumes:',
    '      - "${ORBIT_MANAGED_RUNNERS_DIR:-/dev/null}/firewall:/var/lib/orbit-cloud-runner-firewall"',
    '      - type: bind',
    '        source: "${ORBIT_MANAGED_RUNNER_FIREWALL_XTABLES_LOCK:-/dev/null}"',
    '        target: /run/xtables.lock',
    '        bind:',
    '          create_host_path: false',
    '    healthcheck:',
    '      test: ["CMD", "python3", "-I", "/opt/orbit-cloud-runner-firewall/firewall.py", "status"]',
    '      interval: 10s',
    '      timeout: 5s',
    '      retries: 3',
    '      start_period: 10s',
  ]);
});

test('(n) the host\'s network and NET_ADMIN are given to the managed runners\' firewall and to no other service', () => {
  for (const [name, block] of currentServices) {
    const given = directives(block).filter((line) => /network_mode: host|NET_ADMIN|NET_RAW|privileged/.test(line));
    assert.deepEqual(given, name === MANAGED_RUNNER_FIREWALL ? ['    network_mode: host', '    cap_add: [NET_ADMIN, NET_RAW]'] : [],
      `${name} is given ${given.join(', ')}`);
  }
});

// The definition the runner link project's task A4 added on 2026-10-25 (see the top of this file), every directive of it
// in order: the gateway built from src/link-gateway, under the one profile no install switches on; a read-only root, every
// capability dropped and no privilege escalation; time to drain before Docker stops it; the token signing key's public
// half, the gateway's secret, and the apiserver's and NATS's addresses inside this network (NATS's added by task B1 on
// the same day; the apiserver's listener for runner link calls and the gateway's NATS nkey seed by task B4, the same
// day); certificates from files in its directory or
// over ACME; the runners' port published as RUNNER_LINK_PORT and its metrics on the host's loopback only; and one mount,
// its own directory, /dev/null unless .env names one. No database, no Docker socket, no host network. Changing any of it
// is a new decision, made here.
test('(o) the runner link gateway is exactly the service the runner link project added on 2026-10-25, off unless its profile is on', () => {
  assert.deepEqual(directives(currentServices.get(LINK_GATEWAY)), [
    '  link-gateway:',
    `    profiles: [${LINK_PROFILE}]`,
    '    build:',
    '      context: src/link-gateway',
    '      args:',
    '        ORBIT_SOURCE_SHA: "${ORBIT_SOURCE_SHA:-}"',
    '    image: orbit-link-gateway:local',
    '    container_name: orbit-link-gateway',
    '    restart: unless-stopped',
    '    mem_limit: 512m',
    '    env_file: ["${RUNNER_LINK_ENV_FILE:-/dev/null}"]',
    '    stop_grace_period: 90s',
    '    read_only: true',
    '    cap_drop: [ALL]',
    '    security_opt: ["no-new-privileges:true"]',
    '    environment:',
    '      LINK_PUBLIC_KEYS: "${RUNNER_LINK_PUBLIC_KEY:-}"',
    '      LINK_GATEWAY_TOKEN: "${RUNNER_LINK_GATEWAY_TOKEN:-}"',
    '      LINK_API_URL: http://apiserver:3000',
    '      LINK_INTERNAL_API_URLS: "http://apiserver:${RUNNER_LINK_INTERNAL_PORT:-3001}"',
    '      LINK_NATS_URL: nats://nats:4222',
    '      LINK_NATS_SEED: "${RUNNER_LINK_NATS_GATEWAY_SEED:-}"',
    '      LINK_TLS_CERT_FILE: /var/lib/orbit-link-gateway/tls/fullchain.pem',
    '      LINK_TLS_KEY_FILE: /var/lib/orbit-link-gateway/tls/privkey.pem',
    '      LINK_ACME_DOMAINS: "${RUNNER_LINK_ACME_DOMAINS:-}"',
    '      LINK_ACME_EMAIL: "${RUNNER_LINK_ACME_EMAIL:-}"',
    '      LINK_ACME_CACHE_DIR: /var/lib/orbit-link-gateway/acme',
    '    ports:',
    '      - "${RUNNER_LINK_BIND:-}:${RUNNER_LINK_PORT:-8443}:8443"',
    '      - "127.0.0.1:${RUNNER_LINK_METRICS_PORT:-9464}:9464"',
    '    volumes:',
    '      - "${RUNNER_LINK_GATEWAY_DIR:-/dev/null}:/var/lib/orbit-link-gateway"',
    '    depends_on:',
    '      apiserver:',
    '        condition: service_healthy',
    '    healthcheck:',
    '      test: ["CMD", "/link-gateway", "health"]',
    '      interval: 5s',
    '      timeout: 5s',
    '      retries: 6',
    '      start_period: 10s',
  ]);
});

test('(o) the link token signing key is given to the apiserver alone, and the gateway secret to the apiserver and the link gateway', () => {
  for (const [name, block] of currentServices) {
    const text = directives(block).join('\n');
    assert.equal(/RUNNER_LINK_SIGNING_KEY/.test(text), name === 'apiserver', `${name} and the token signing key`);
    assert.equal(/RUNNER_LINK_PUBLIC_KEY/.test(text), name === LINK_GATEWAY, `${name} and the signing key's public half`);
    assert.equal(/RUNNER_LINK_GATEWAY_TOKEN/.test(text), ['apiserver', LINK_GATEWAY].includes(name), `${name} and the gateway secret`);
  }
});

// The definition the runner link project's task B1 added on 2026-10-25 (see the top of this file), every directive of it in
// order: the official NATS image on its 2.15 line, under the gateway's profile; a read-only root, every capability dropped
// and no privilege escalation; the client port exposed to this project's network and published nowhere. No store, no
// host network. Task B4 (the same day) gave it authentication: it reads src/link-gateway/nats.conf and nothing else,
// mounted read-only, so the image's configuration file and the cluster port it opens are still never loaded, and (q)
// pins that file's every line; the two users' public keys, which nats.conf names, come from .env, empty unless it sets
// them, and with either empty the server refuses to start. Changing any of it is a new decision, made here.
test('(p) the runner link\'s NATS is exactly the service the runner link project added on 2026-10-25, off unless its profile is on', () => {
  assert.deepEqual(directives(currentServices.get(NATS)), [
    '  nats:',
    `    profiles: [${LINK_PROFILE}]`,
    '    image: nats:2.15-alpine',
    '    container_name: orbit-nats',
    '    restart: unless-stopped',
    '    mem_limit: 256m',
    '    read_only: true',
    '    cap_drop: [ALL]',
    '    security_opt: ["no-new-privileges:true"]',
    '    command: ["--config", "/etc/orbit-nats/nats.conf"]',
    '    environment:',
    '      RUNNER_LINK_NATS_APISERVER_KEY: "${RUNNER_LINK_NATS_APISERVER_KEY:-}"',
    '      RUNNER_LINK_NATS_GATEWAY_KEY: "${RUNNER_LINK_NATS_GATEWAY_KEY:-}"',
    '    volumes:',
    `      - ./${NATS_CONF}:/etc/orbit-nats/nats.conf:ro`,
    '    expose:',
    '      - "4222"',
    '    healthcheck:',
    '      test: ["CMD", "wget", "-q", "-O", "/dev/null", "http://127.0.0.1:8222/healthz"]',
    '      interval: 5s',
    '      timeout: 5s',
    '      retries: 6',
    '      start_period: 5s',
  ]);
});

test('(p) NATS is named to the apiserver and the link gateway alone, and stores nothing', () => {
  for (const [name, block] of currentServices) {
    const text = directives(block).join('\n');
    assert.equal(/RUNNER_LINK_NATS_URL/.test(text), name === 'apiserver', `${name} and where hints are published`);
    assert.equal(/nats:\/\/nats:4222/.test(text), [LINK_GATEWAY, 'apiserver'].includes(name), `${name} and the NATS address`);
    // Each NATS seed to its one client, and the public keys to the server alone (task B4).
    assert.equal(/RUNNER_LINK_NATS_APISERVER_SEED/.test(text), name === 'apiserver', `${name} and the apiserver's NATS seed`);
    assert.equal(/RUNNER_LINK_NATS_GATEWAY_SEED/.test(text), name === LINK_GATEWAY, `${name} and the gateway's NATS seed`);
    assert.equal(/RUNNER_LINK_NATS_(APISERVER|GATEWAY)_KEY/.test(text), name === NATS, `${name} and the NATS users' public keys`);
  }
  assert.doesNotMatch(directives(currentServices.get(NATS)).join('\n'), /jetstream|-js\b|store_dir|ports:|nats-server\.conf/i);
  // The one file it reads, read-only, is the one (q) pins.
  assert.deepEqual(directives(currentServices.get(NATS)).filter((line) => /^\s+- /.test(line) && !/"4222"/.test(line)),
    [`      - ./${NATS_CONF}:/etc/orbit-nats/nats.conf:ro`]);
});

// src/link-gateway/nats.conf, the nats service's whole configuration since task B4 (see the top of this file), every
// directive of it in order, comments aside: the client port and the monitoring port its health check reads and no other
// listener; no cluster, routes, leaf nodes, gateways, JetStream, WebSocket or MQTT, and nothing included; and exactly
// two users, each by the public key the environment names, with exactly what it may do. The apiserver publishes runners'
// hints and turn prefix requests and reads live streams and the answers to its requests, and its processes ask and
// answer each other on api.> (2026-10-28, the top of this file); the gateway reads runners' hints and requests, publishes
// live streams, answers a request once, and relays the browser's byte streams on vnc.> (docs/runner-browser-design.md §4,
// 2026-11-17), which the apiserver sends on vnc.*.down and reads on vnc.*.up (the viewer route, 2026-11-18); its nodes
// ask each other for a runner process's heartbeat facts on lfx.<runnerId> and take the answers on their own inbox,
// _LFX.> (docs/runner-link-design.md §15.17, 2026-11-27). No trace or debug logging, here or in the service's command (p). Changing
// any of it is a new decision, made here.
test('(q) the runner link\'s NATS configuration is exactly the one task B4 added: two nkey users, each allowed only what it does', () => {
  const conf = readFileSync(path.join(repo, NATS_CONF), 'utf8');
  const lines = conf.split('\n').map((line) => line.replace(/#.*$/, '').trim()).filter((line) => line !== '');
  assert.deepEqual(lines, [
    'port: 4222',
    'http_port: 8222',
    'ping_interval: 30s',
    'ping_max: 2',
    'authorization {',
    'users: [',
    '{',
    'nkey: $RUNNER_LINK_NATS_APISERVER_KEY',
    'permissions: {',
    'publish: { allow: ["rnr.>", "api.>", "vnc.*.down"] }',
    'subscribe: { allow: ["ses.*.live", "_INBOX.>", "api.>", "vnc.*.up"] }',
    'allow_responses: true',
    '}',
    '}',
    '{',
    'nkey: $RUNNER_LINK_NATS_GATEWAY_KEY',
    'permissions: {',
    'publish: { allow: ["ses.*.live", "vnc.>", "lfx.*"] }',
    'subscribe: { allow: ["rnr.>", "vnc.>", "lfx.*", "_LFX.>"] }',
    'allow_responses: true',
    '}',
    '}',
    ']',
    '}',
  ]);
  assert.doesNotMatch(lines.join('\n'), /cluster|routes|leafnode|gateway\s*[{:]|jetstream|websocket|mqtt|include|listen|no_auth_user|token|password/i);
  // Neither the file nor the command the service runs turns on trace or debug logging, which prints message payloads.
  assert.doesNotMatch(lines.join('\n'), /trace|debug|\blog_file\b|\bsyslog\b/i);
  const command = directives(currentServices.get(NATS)).find((line) => /^\s+command:/.test(line));
  assert.equal(command, '    command: ["--config", "/etc/orbit-nats/nats.conf"]');
  assert.doesNotMatch(command, /"-(?:V|D|DV|VV|DVV)"|--trace|--debug/);
});

// The files directory since Drive (see the top of this file): the apiserver writes it, the backup sidecar reads it
// and nothing else sees it. A writable mount in the sidecar could damage the only local copy of every attachment.
test('(r) ./data/files is the apiserver\'s to write and pgbackup\'s to read, and no other service mounts it', () => {
  const mounts = { apiserver: ['      - ./data/files:/var/lib/orbit/files'], pgbackup: [PGBACKUP_FILES_MOUNT] };
  for (const [name, block] of currentServices) {
    const given = directives(block).filter((line) => /- .*(\.\/data(\/files)?:|:\/var\/lib\/orbit\/files)/.test(line));
    assert.deepEqual(given, mounts[name] ?? [], `${name} and the files directory`);
  }
});

/**
 * One round of scripts/pg-backup.sh's loop on a scratch archive and files directory. Every tool it runs is a stub on PATH:
 * rsync records each call and fails for the destination `failing` names, and sleep fails, which ends the script under
 * `set -e` once the round is done, with its status: 7 means the loop got that far. `files`, the entries of the files
 * directory, may be null for a directory that is not there. `wal` is whether Postgres has written to this archive, and
 * `backups` whether pg_basebackup works.
 */
function backupRound({ target = '', files = [], failing = '', wal = true, backups = true } = {}) {
  const scratch = mkdtempSync(path.join(tmpdir(), 'pg-backup-round-'));
  try {
    const stubs = path.join(scratch, 'stubs');
    const filesDir = path.join(scratch, 'files');
    const calls = path.join(scratch, 'rsync-calls');
    mkdirSync(stubs);
    for (const [name, body] of Object.entries({
      psql: 'echo 0',
      pg_basebackup: backups ? 'for arg; do case "$arg" in --pgdata=*) mkdir -p "${arg#--pgdata=}" ;; esac; done' : 'exit 1',
      pg_archivecleanup: ':',
      ssh: ':',
      sleep: 'exit 7',
      rsync: `printf '%s\\n' "$*" >> '${calls}'
for last; do :; done
[ "$last" != '${failing}/' ] || { echo 'connection refused' >&2; exit 12; }`,
    })) writeFileSync(path.join(stubs, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    if (files) {
      mkdirSync(filesDir);
      for (const entry of files) mkdirSync(path.join(filesDir, entry));
    }
    const cutShort = path.join(scratch, 'archive/base/.staging-20260101T000000Z');
    mkdirSync(cutShort, { recursive: true });
    mkdirSync(path.join(scratch, 'archive/wal'));
    // A segment of the cluster the psql stub answers for: the zeros it prints are also this header's system identifier.
    if (wal) writeFileSync(path.join(scratch, 'archive/wal/000000010000000000000001.gz'), gzipSync(Buffer.alloc(32)));
    const round = spawnSync('sh', ['scripts/pg-backup.sh'], {
      cwd: repo,
      encoding: 'utf8',
      env: {
        PATH: `${stubs}:${process.env.PATH}`,
        ORBIT_ARCHIVE_DIR: path.join(scratch, 'archive'),
        ORBIT_DRIVE_DIR: filesDir,
        ORBIT_BACKUP_SYNC_TARGET: target,
        ORBIT_BACKUP_MIN_FREE_MB: '0',
      },
    });
    let rsyncCalls = [];
    try {
      // What it copies. It also reads the target first, which the stub answers as empty: test/pg-backup-offhost.test.mjs
      // holds what it does with a real one.
      rsyncCalls = readFileSync(calls, 'utf8').trim().split('\n').filter((call) => !call.includes('--list-only'));
    } catch (error) {
      assert.equal(error.code, 'ENOENT');
    }
    return { status: round.status, log: round.stdout + round.stderr, rsyncCalls, cutShortLeft: existsSync(cutShort) };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

const SYNC_TARGET = 'root@backup-host:/data/backup/orbit-pg-archive';
const FILES_SYNC_TARGET = `${SYNC_TARGET}-files`;

test('(r) with no off-host target the sidecar copies nothing, whatever the files directory holds', () => {
  const { status, log, rsyncCalls } = backupRound({ files: ['ab', 'tmp'] });
  assert.equal(status, 7, log);
  assert.match(log, /completed base backup/);
  assert.doesNotMatch(log, /ERROR/);
  assert.deepEqual(rsyncCalls, []);
});

test('(r) a base backup cut short by a stopped container does not outlive it', () => {
  const { status, log, cutShortLeft } = backupRound();
  assert.equal(status, 7, log);
  assert.equal(cutShortLeft, false);
});

test('(r) the sidecar copies the files after the archive, beside its target, with no --delete and without tmp/', () => {
  const { status, log, rsyncCalls } = backupRound({ target: SYNC_TARGET, files: ['ab', 'tmp'] });
  assert.equal(status, 7, log);
  assert.doesNotMatch(log, /ERROR/);
  assert.equal(rsyncCalls.length, 3, log);
  const [wal, archive, files] = rsyncCalls;
  assert.ok(wal.endsWith(` ${SYNC_TARGET}/`), wal);
  assert.doesNotMatch(wal, /--delete/);
  assert.ok(archive.endsWith(` ${SYNC_TARGET}/`), archive);
  assert.match(archive, /--delete/);
  assert.ok(files.endsWith(` ${FILES_SYNC_TARGET}/`), files);
  assert.doesNotMatch(files, /--delete/);
  assert.match(files, / --exclude \/tmp\/ /);
  // A target written with its trailing slash names the same two directories.
  const slashed = backupRound({ target: `${SYNC_TARGET}/`, files: ['ab'] });
  assert.ok(slashed.rsyncCalls[2].endsWith(` ${FILES_SYNC_TARGET}/`), slashed.rsyncCalls[2]);
});

test('(r) a files directory with nothing but tmp/ has nothing to copy, as with ORBIT_DRIVE_BACKEND=s3, and that is no error', () => {
  for (const files of [['tmp'], []]) {
    const { status, log, rsyncCalls } = backupRound({ target: SYNC_TARGET, files });
    assert.equal(status, 7, log);
    assert.doesNotMatch(log, /ERROR/);
    assert.equal(rsyncCalls.length, 2, log);
    assert.ok(rsyncCalls.every((call) => call.endsWith(` ${SYNC_TARGET}/`)), rsyncCalls.join('\n'));
  }
});

test('(r) a files directory that is not there is still tried, so that a container missing its mount says so', () => {
  const { status, log, rsyncCalls } = backupRound({ target: SYNC_TARGET, files: null });
  assert.equal(status, 7, log);
  assert.equal(rsyncCalls.length, 3, log);
});

test('(r) the mirror refuses an archive that cannot be the real one, so that --delete cannot empty its target', () => {
  // An empty mount under a healthy Postgres: this round's own base backup lands in it, and Postgres writes no WAL there.
  for (const archive of [{ wal: false }, { backups: false }, { wal: false, backups: false }]) {
    const { status, log, rsyncCalls } = backupRound({ target: SYNC_TARGET, files: ['ab'], ...archive });
    assert.equal(status, 7, log);
    assert.ok(log.includes(`ERROR: refusing off-host sync to ${SYNC_TARGET}:`), log);
    assert.deepEqual(rsyncCalls.filter((call) => call.includes('--delete')), [], log);
    // The files copy deletes nothing, so it still goes.
    assert.equal(rsyncCalls.length, 1, log);
    assert.ok(rsyncCalls[0].endsWith(` ${FILES_SYNC_TARGET}/`), rsyncCalls[0]);
  }
});

test('(r) a failed off-host copy is logged and costs neither the other copy nor the base backup', () => {
  for (const [failing, other] of [[FILES_SYNC_TARGET, SYNC_TARGET], [SYNC_TARGET, FILES_SYNC_TARGET]]) {
    const { status, log, rsyncCalls } = backupRound({ target: SYNC_TARGET, files: ['ab'], failing });
    assert.equal(status, 7, log);
    assert.match(log, /completed base backup/);
    assert.ok(log.includes(`ERROR: off-host sync to ${failing} failed: connection refused`), log);
    assert.ok(rsyncCalls.some((call) => call.endsWith(` ${other}/`)), rsyncCalls.join('\n'));
  }
});

// The monitoring profile's four services as task 350mIIwdkZa5qmLnRglPv added them on the owner's decision of 2026-11-20
// (see the top of this file), every directive of each in order. Prometheus: its image by digest, a read-only root, every
// capability dropped, a memory limit, its configuration read-only and a volume of its own, retention from .env. node-exporter:
// the host's /proc, /sys and / read-only, as nobody with no capability. pg-monitor-role: pgbackup's image and socket, run
// once, no restart policy. postgres-exporter: orbit_monitor's password from the volume pg-monitor-role writes. None
// publishes a port or has the host's network, and none is given the Docker socket. Changing any of it is a new decision,
// made here. Task 350mIIyOWkjqn2a9K7iMR (same project) gave node-exporter its textfile collector: pgbackup's backup
// metrics, from ./data/pg-archive/metrics alone, read-only, never the rest of the archive.
test('(t) the monitoring services are exactly the ones the monitoring project added on 2026-11-20, off unless its profile is on', () => {
  assert.deepEqual(directives(currentServices.get(PROMETHEUS)), [
    '  prometheus:',
    `    profiles: [${MONITORING_PROFILE}]`,
    `    image: \${ORBIT_REGISTRY:+\${ORBIT_REGISTRY}/}\${ORBIT_PROMETHEUS_IMAGE:-${PROMETHEUS_IMAGE}}`,
    '    container_name: orbit-prometheus',
    '    restart: unless-stopped',
    '    mem_limit: 1g',
    '    read_only: true',
    '    cap_drop: [ALL]',
    '    security_opt: [\"no-new-privileges:true\"]',
    '    command:',
    '      - --config.file=/etc/prometheus/prometheus.yml',
    '      - --storage.tsdb.path=/prometheus',
    '      - --storage.tsdb.retention.time=${ORBIT_PROMETHEUS_RETENTION:-15d}',
    '      - --storage.tsdb.retention.size=${ORBIT_PROMETHEUS_RETENTION_SIZE:-4GB}',
    '    volumes:',
    '      - ./deploy/monitoring/prometheus.yml:/etc/prometheus/prometheus.yml:ro',
    '      - ./data/monitoring/targets:/etc/prometheus/targets:ro',
    '      - prometheus-data:/prometheus',
    '    expose:',
    '      - \"9090\"',
    '    healthcheck:',
    '      test: [\"CMD\", \"wget\", \"-q\", \"-O\", \"/dev/null\", \"http://127.0.0.1:9090/-/ready\"]',
    '      interval: 10s',
    '      timeout: 5s',
    '      retries: 6',
    '      start_period: 30s',
  ]);
  assert.deepEqual(directives(currentServices.get(NODE_EXPORTER)), [
    '  node-exporter:',
    `    profiles: [${MONITORING_PROFILE}]`,
    `    image: \${ORBIT_REGISTRY:+\${ORBIT_REGISTRY}/}\${ORBIT_NODE_EXPORTER_IMAGE:-${NODE_EXPORTER_IMAGE}}`,
    '    container_name: orbit-node-exporter',
    '    restart: unless-stopped',
    '    user: \"65534:65534\"',
    '    mem_limit: 128m',
    '    read_only: true',
    '    cap_drop: [ALL]',
    '    security_opt: [\"no-new-privileges:true\"]',
    '    command:',
    '      - --path.procfs=/host/proc',
    '      - --path.sysfs=/host/sys',
    '      - --path.rootfs=/host/root',
    '      - --web.listen-address=:9100',
    '      - --collector.textfile.directory=/textfile',
    '    volumes:',
    '      - /proc:/host/proc:ro',
    '      - /sys:/host/sys:ro',
    '      - /:/host/root:ro,rslave',
    '      - ./data/pg-archive/metrics:/textfile:ro',
    '    expose:',
    '      - \"9100\"',
  ]);
  assert.deepEqual(directives(currentServices.get(NGINX_EXPORTER)), [
    '  nginx-exporter:',
    `    profiles: [${MONITORING_PROFILE}]`,
    `    image: \${ORBIT_REGISTRY:+\${ORBIT_REGISTRY}/}\${ORBIT_NGINX_EXPORTER_IMAGE:-${NGINX_EXPORTER_IMAGE}}`,
    '    container_name: orbit-nginx-exporter',
    '    restart: unless-stopped',
    '    mem_limit: 64m',
    '    read_only: true',
    '    cap_drop: [ALL]',
    '    security_opt: ["no-new-privileges:true"]',
    '    command: ["--nginx.scrape-uri=http://gateway:8081/stub_status"]',
    '    expose:',
    '      - "9113"',
  ]);
  assert.deepEqual(directives(currentServices.get(NATS_EXPORTER)), [
    '  nats-exporter:',
    `    profiles: [${MONITORING_PROFILE}]`,
    `    image: \${ORBIT_REGISTRY:+\${ORBIT_REGISTRY}/}\${ORBIT_NATS_EXPORTER_IMAGE:-${NATS_EXPORTER_IMAGE}}`,
    '    container_name: orbit-nats-exporter',
    '    restart: unless-stopped',
    '    user: "65534:65534"',
    '    mem_limit: 64m',
    '    read_only: true',
    '    cap_drop: [ALL]',
    '    security_opt: ["no-new-privileges:true"]',
    '    command: ["-varz", "http://nats:8222"]',
    '    expose:',
    '      - "7777"',
  ]);
  assert.deepEqual(directives(currentServices.get(PG_MONITOR_ROLE)), [
    '  pg-monitor-role:',
    `    profiles: [${MONITORING_PROFILE}]`,
    '    image: postgres:16-alpine',
    '    container_name: orbit-pg-monitor-role',
    '    mem_limit: 64m',
    '    entrypoint: [\"/bin/sh\", \"/usr/local/bin/pg-monitor-role.sh\"]',
    '    environment:',
    '      PGHOST: /var/run/postgresql',
    '      PGUSER: orbit',
    '      PGDATABASE: orbit',
    '    depends_on:',
    '      postgres:',
    '        condition: service_healthy',
    '    volumes:',
    '      - ./scripts/pg-monitor-role.sh:/usr/local/bin/pg-monitor-role.sh:ro',
    '      - pg-socket:/var/run/postgresql',
    '      - pg-monitor-secret:/secret',
  ]);
  assert.deepEqual(directives(currentServices.get(POSTGRES_EXPORTER)), [
    '  postgres-exporter:',
    `    profiles: [${MONITORING_PROFILE}]`,
    `    image: \${ORBIT_REGISTRY:+\${ORBIT_REGISTRY}/}\${ORBIT_POSTGRES_EXPORTER_IMAGE:-${POSTGRES_EXPORTER_IMAGE}}`,
    '    container_name: orbit-postgres-exporter',
    '    restart: unless-stopped',
    '    mem_limit: 128m',
    '    read_only: true',
    '    cap_drop: [ALL]',
    '    security_opt: [\"no-new-privileges:true\"]',
    '    environment:',
    '      DATA_SOURCE_URI: \"postgres:5432/orbit?sslmode=disable\"',
    '      DATA_SOURCE_USER: orbit_monitor',
    '      DATA_SOURCE_PASS_FILE: /secret/password',
    '    depends_on:',
    '      pg-monitor-role:',
    '        condition: service_completed_successfully',
    '    volumes:',
    '      - pg-monitor-secret:/secret:ro',
    '    expose:',
    '      - \"9187\"',
  ]);
});

test('(t) every monitoring service has a memory limit, logs like the rest, and publishes no port', () => {
  for (const name of MONITORING) {
    const block = services(current).get(name);
    assert.match(block, /^ {4}mem_limit: \d+[mg]$/m, `${name} has no memory limit`);
    assert.match(block, /^ {4}logging: \*logging$/m, `${name} does not rotate its log`);
    assert.doesNotMatch(block, /^ {4}(network_mode|pid|privileged|cap_add):/m, `${name} widens its sandbox`);
    // Grafana alone publishes a port, on this host's loopback.
    if (name !== GRAFANA) assert.doesNotMatch(block, /^ {4}ports:/m, `${name} publishes a port`);
  }
});

// Grafana is never on the Orbit origin (the task of 2026-11-23, "Grafana on loopback"): the web app keeps its login token
// in localStorage, and a script served from the same origin can read it. So its one published port is on 127.0.0.1, with
// no location for it in either nginx configuration, and it cannot start with Grafana's default password.
test('(t) Grafana is published on 127.0.0.1 only, is on no nginx route, and signs nobody up or in without the generated password', () => {
  const block = currentServices.get(GRAFANA);
  assert.deepEqual([...block.matchAll(/^ {4}ports:\n((?: {6}- .*\n)+)/gm)].map((m) => m[1].trim()),
    ['- "127.0.0.1:${GRAFANA_PORT:-3030}:3000"']);
  for (const file of ['gateway/nginx.conf', 'src/web/nginx.conf']) {
    assert.doesNotMatch(readFileSync(path.join(repo, file), 'utf8'), /grafana/i, `${file} routes to Grafana`);
  }
  for (const [name, value] of [['GF_USERS_ALLOW_SIGN_UP', 'false'], ['GF_AUTH_ANONYMOUS_ENABLED', 'false']]) {
    assert.match(block, new RegExp(`^ {6}${name}: "${value}"$`, 'm'));
  }
  assert.match(block, /^ {6}GF_SECURITY_ADMIN_PASSWORD: \$\{GRAFANA_ADMIN_PASSWORD:-\}$/m);
  assert.match(block, /\[ -n "\$\$GF_SECURITY_ADMIN_PASSWORD" \] \|\|/, 'Grafana starts with no password');
  assert.match(block, /^ {4}mem_limit: \d+m$/m);
});

test('(t) the monitoring profile adds exactly five named volumes, and the file ends with them', () => {
  assert.ok(asWritten.endsWith(`${MONITORING_VOLUMES.join('\n')}\n`), 'docker-compose.yml no longer ends with the monitoring volumes');
  assert.deepEqual([...asWritten.matchAll(/^ {2}([a-z][a-z0-9-]*):$/gm)].map((m) => m[1]).slice(-6),
    ['pg-socket', 'prometheus-data', 'pg-monitor-secret', 'grafana-data', 'loki-data', 'alloy-data']);
});

// The logs phase (task 350mIJ1Dm9cOVsvHhJAhm, the top of this file), every directive of both services in order. Loki: no
// port, a read-only root, no capability, a memory limit with GOMEMLIMIT below it, and ORBIT_LOKI_RETENTION. Alloy: Docker's containers directory
// read-only and never the Docker socket, nor any other host path; it tells this project's containers from others, and from
// managed runners', by their own records there (deploy/monitoring/alloy/log-targets.sh).
test('(t) Loki keeps the logs with a bounded retention, and Alloy reads them without the Docker socket', () => {
  assert.deepEqual(directives(currentServices.get(LOKI)), [
    '  loki:',
    `    profiles: [${MONITORING_PROFILE}]`,
    `    image: \${ORBIT_REGISTRY:+\${ORBIT_REGISTRY}/}\${ORBIT_LOKI_IMAGE:-${LOKI_IMAGE}}`,
    '    container_name: orbit-loki',
    '    restart: unless-stopped',
    '    mem_limit: 1g',
    '    read_only: true',
    '    cap_drop: [ALL]',
    '    security_opt: ["no-new-privileges:true"]',
    '    command: ["-config.file=/etc/loki/loki.yml", "-config.expand-env=true"]',
    '    environment:',
    '      ORBIT_LOKI_RETENTION: "${ORBIT_LOKI_RETENTION:-168h}"',
    '      GOMEMLIMIT: "900MiB"',
    '    volumes:',
    '      - ./deploy/monitoring/loki.yml:/etc/loki/loki.yml:ro',
    '      - loki-data:/loki',
    '    tmpfs:',
    '      - /tmp',
    '    expose:',
    '      - "3100"',
  ]);
  const loki = readFileSync(path.join(repo, 'deploy/monitoring/loki.yml'), 'utf8');
  assert.match(loki, /^ {2}retention_period: \$\{ORBIT_LOKI_RETENTION:-168h\}$/m);
  assert.match(loki, /^ {2}retention_enabled: true$/m);
  assert.deepEqual(directives(currentServices.get(ALLOY)), [
    '  alloy:',
    `    profiles: [${MONITORING_PROFILE}]`,
    `    image: \${ORBIT_REGISTRY:+\${ORBIT_REGISTRY}/}\${ORBIT_ALLOY_IMAGE:-${ALLOY_IMAGE}}`,
    '    container_name: orbit-alloy',
    '    restart: unless-stopped',
    '    init: true',
    '    mem_limit: 256m',
    '    read_only: true',
    '    cap_drop: [ALL]',
    '    security_opt: ["no-new-privileges:true"]',
    '    entrypoint: ["/bin/bash", "/etc/orbit-alloy/run.sh"]',
    '    environment:',
    '      ORBIT_COMPOSE_PROJECT: "${COMPOSE_PROJECT_NAME}"',
    '    depends_on:',
    '      loki:',
    '        condition: service_started',
    '    volumes:',
    '      - ./deploy/monitoring/alloy:/etc/orbit-alloy:ro',
    '      - /var/lib/docker/containers:/var/lib/docker/containers:ro',
    '      - alloy-data:/alloy-data',
    '    tmpfs:',
    '      - /run/orbit-alloy',
    '      - /tmp',
    '    healthcheck:',
    '      test: ["CMD", "bash", "-c", "exec 3<>/dev/tcp/127.0.0.1/12345 && printf \'GET /-/ready HTTP/1.0\\\\r\\\\n\\\\r\\\\n\' >&3 && grep -q \' 200 \' <&3"]',
    '      interval: 10s',
    '      timeout: 5s',
    '      retries: 6',
    '      start_period: 30s',
  ]);
  // No monitoring service is given the Docker socket, by any path to it.
  for (const name of MONITORING) assert.doesNotMatch(currentServices.get(name), /docker\.sock|\/var\/run\/docker|\/run\/docker/, `${name} mounts the Docker socket`);
  // Alloy's list leaves a managed runner out on its own labels, before anything else matches.
  const targets = readFileSync(path.join(repo, 'deploy/monitoring/alloy/log-targets.sh'), 'utf8');
  assert.match(targets, /grep -qE '"orbit\\.managed-runner\\.\[a-z-\]\+":' "\$cfg" && continue/);
});

test('(t) Prometheus scrapes the apiservers by their shared name on the internal listener, and the link gateway by its own name', () => {
  const config = readFileSync(path.join(repo, 'deploy/monitoring/prometheus.yml'), 'utf8');
  const jobs = [...config.matchAll(/^ {2}- job_name: ([a-z-]+)$/gm)].map((m) => m[1]);
  assert.deepEqual(jobs, ['apiserver', 'link-gateway', 'nginx', 'nats', 'db-proxy', 'node', 'postgres', 'prometheus', 'ceph', 'node-extra', 'postgres-standby', 'kube-state-metrics', 'kubelet', 'kubelet-resource', 'registry', 'app-domains-entry']);
  // The operator's jobs read the files under the read-only mount alone, at the global scrape interval. The kubelet's
  // two jobs share one directory: the same target, asked for two paths.
  for (const [job, sub] of [['ceph', 'ceph'], ['node-extra', 'node'], ['postgres-standby', 'postgres-standby'], ['kube-state-metrics', 'kube-state-metrics'], ['kubelet', 'kubelet'], ['kubelet-resource', 'kubelet'], ['registry', 'registry'], ['app-domains-entry', 'app-domains-entry']]) {
    assert.ok(config.includes(`  - job_name: ${job}\n    file_sd_configs:\n      - files: [/etc/prometheus/targets/${sub}/*.yml]\n`), job);
  }
  // One job alone has an interval and a timeout of its own: the kubelet's /metrics, megabytes of which only the volume statistics are kept.
  assert.deepEqual([...config.slice(config.indexOf('scrape_configs:')).matchAll(/^ +scrape_(?:interval|timeout): .*$/gm)].map((m) => m[0].trim()), ['scrape_interval: 1m', 'scrape_timeout: 30s']);
  assert.match(config, /job_name: kubelet\n {4}file_sd_configs:\n {6}- files: \[[^\]]+\]\n {4}scrape_interval: 1m\n {4}scrape_timeout: 30s\n {4}metric_relabel_configs:\n {6}- source_labels: \[__name__\]\n {8}regex: kubelet_volume_stats_\.\+\n {8}action: keep\n/);
  assert.match(config, /job_name: kubelet-resource\n {4}file_sd_configs:\n {6}- files: \[[^\]]+\]\n {4}metrics_path: \/metrics\/resource\n {4}track_timestamps_staleness: true\n/);
  assert.match(config, /job_name: apiserver\n {4}dns_sd_configs:\n {6}- names: \[orbit-apiservers\]\n {8}type: A\n {8}port: 9091\n/);
  assert.match(config, /job_name: link-gateway\n {4}dns_sd_configs:\n {6}- names: \[link-gateway\]\n {8}type: A\n {8}port: 9464\n/);
  // The gateway's stub_status, on a port of its own that the gateway publishes nowhere, read by nginx-exporter.
  assert.match(config, /job_name: nginx\n {4}static_configs:\n {6}- targets: \["nginx-exporter:9113"\]\n/);
  const gateway = readFileSync(path.join(repo, 'gateway/nginx.conf'), 'utf8').replace(/^\s*#.*$/gm, '');
  assert.deepEqual([...gateway.matchAll(/^\s*listen\s+([^;]+);/gm)].map((m) => m[1]), ['80', '8081']);
  assert.equal(gateway.match(/stub_status;/g).length, 1);
  assert.ok(gateway.indexOf('stub_status;') > gateway.indexOf('listen 8081;'), 'stub_status is on the public server');
  assert.deepEqual([...currentServices.get('gateway').matchAll(/^ {6}- "(\d+:\d+)"$/gm)].map((m) => m[1]), ['2086:80']);
  // NATS has a target only while the name nats resolves, as the link gateway does, and then it is the exporter's.
  assert.match(config, /job_name: nats\n {4}dns_sd_configs:\n {6}- names: \[nats\]\n {8}type: A\n {8}port: 7777\n {8}refresh_interval: 15s\n {4}relabel_configs:\n {6}- target_label: __address__\n {8}replacement: nats-exporter:7777\n/);
  // The database proxy's own exporter, only where it runs, on a port deploy/db-proxy.yml publishes nowhere.
  assert.match(config, /job_name: db-proxy\n {4}dns_sd_configs:\n {6}- names: \[db-proxy\]\n {8}type: A\n {8}port: 8404\n/);
  const haproxy = readFileSync(path.join(repo, 'deploy/db-proxy/haproxy.cfg'), 'utf8');
  assert.match(haproxy, /\nfrontend metrics\n {4}mode http\n {4}bind :8404\n[^\n]*\n[^\n]*\n[^\n]*\n {4}http-request use-service prometheus-exporter if \{ path \/metrics \}\n {4}http-request deny\n/);
  assert.doesNotMatch(readFileSync(path.join(repo, 'deploy/db-proxy.yml'), 'utf8'), /^ {4}(ports|network_mode):/m);
  // The apiserver's listener opens on the port Prometheus scrapes.
  assert.match(currentServices.get('apiserver'), /^ {6}METRICS_INTERNAL_PORT: "9091"$/m);
});
