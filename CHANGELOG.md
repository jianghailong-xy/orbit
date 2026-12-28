# Changelog

<!-- markdownlint-disable MD024 -- each version repeats the Added/Changed/Fixed sections -->

All notable public changes to Orbit, curated by maintainers. This file is the long-lived summary across
releases. The operator-facing notes for a specific tag live in [`release-notes/`](release-notes/) and become
the GitHub Release body; they remain authoritative for upgrade impact, known limitations, artifacts,
verification, and rollback.

Versions follow the [release process](docs/release-process.md): the root `package.json` version is the
version of record and the tag is that version with a `v` prefix. Orbit is pre-1.0, so appearing in this file
does not imply compatibility between releases. `main` is a development branch, not a supported release.

Before a tag is cut, the release maintainer moves the `Unreleased` entries under the new version and links
that version's release notes. Entries are written for an operator or contributor: name the user-visible
change, the affected surface, and the upgrade or migration impact.

## Unreleased (main)

### Added

- The Feishu and Lark bot takes images, files, voice messages, videos and rich text, in direct messages and in group
  @mentions, up to 25 MB a file; before, it answered that only text was supported. **Upgrade impact:** an app connected
  earlier needs the `im:message:readonly` permission added in its developer console and a new version published; until
  then text keeps working and the bot answers a file with what to add.
- After an upgrade, the apiserver deletes `run_event`'s stored progress pings in the background
  (`src/apiserver/src/realtime/run-event-ping-sweep.ts`). The host switch is `ORBIT_RUN_EVENT_PING_SWEEP_MODE`
  (`on` by default, `off` to stop); Compose maps it to the container's `ORBIT_RUN_EVENT_PING_SWEEP`. Migration
  `2377_run_event_ping_sweep` creates only the sweep's state table and reads and writes no row of `run_event`.
  About a minute after start the leader walks the heap once, paced to about 250 MB of the sweep's own WAL an hour.
  A million pings take about 1.5 hours (from the rehearsal at this pace). The autovacuum that follows writes about
  0.70 to 0.91 byte for each byte the sweep writes, in bursts the pace does not control; sweep and vacuum together
  write about 0.54 to 0.60 GB per million pings. Installs that ran a release from before 2026-09-18 still hold
  those pings; a newer install finishes in one quick pass. The table file does not shrink; the space is reused. Progress is in
  the apiserver log and `scripts/pg-run-event-pings.sh`. Turning the switch off and recreating the apiserver
  stops the sweep; turning it back on resumes from the saved page. See
  [self-hosting](docs/self-hosting.md#stored-progress-pings-after-an-upgrade) and
  [configuration](docs/configuration.md). **Upgrade impact:** no operator step; recreate the apiserver so
  Compose passes the new mapping. An install that upgrades straight from a release of 2026-08-02 to 2026-09-18
  should let running OpenCode turns finish first.
- A public front page on the hosted service (web): a signed-out visitor to `orbitd.io/` now sees what Orbit is
  (every machine, many agents, one project, Orbit Cloud, and the requests that reach a person) instead of the sign-in
  page, with links to sign in, the downloads, the help center and the source. A server you run yourself is unchanged:
  its root still goes to sign in, or to first-run setup. **Upgrade impact:** none; no setting.
- The `monitoring` Compose profile now collects the web gateway's (nginx), the runner link's NATS' and the database
  proxy's (HAProxy) metrics, with alerts on the gateway's 5xx rate, NATS slow consumers and lost connections, a proxy
  backend with no healthy server and an unreachable target, and an Edge dashboard. **Upgrade impact:** because
  `gateway/nginx.conf` changed, the next deploy recreates the web gateway, a brief break; a deployment with
  `deploy/db-proxy.yml` also recreates `db-proxy`, which ends every database connection once (on a single host, by
  hand). Recreate `prometheus` and `grafana` and start `nginx-exporter` and `nats-exporter` where monitoring is on, a
  two-stage release's host included
  ([Monitoring](docs/self-hosting.md#the-edge)). Two images are added to `deploy/two-stage/base-images.env`.
- Each apiserver's metrics now say how busy its main thread is: event-loop delay (median, 99th percentile and longest),
  the event loop's active and idle time, and the process's CPU time
  ([Monitoring](docs/self-hosting.md#monitoring)). **Upgrade impact:** none; no setting.
- A maintainer-curated public changelog, linked from the README, the documentation index, the community
  guide, and the website.
- A fixed [release feedback discussion](https://github.com/jianghailong-xy/orbit/discussions/159) for
  upgrade reports and release-note corrections.
- Five scoped, independently reviewable `good first issue` tasks with stated scope, environment, acceptance
  criteria, contribution guidance, and maintainer response cadence.

### Changed

- Runners follow OpenCode 2 (npm's `@opencode/cli`). They used to ask npm for `opencode-ai`, OpenCode 1's package,
  which stopped at 1.19.6, so OpenCode 1.19 counted as up to date for good and OpenCode 2 was never updated. The Orbit
  Cloud image moves from OpenCode 2.6.3 to 2.6.4. **Upgrade impact:** a runner on OpenCode 1 moves to OpenCode 2 by
  itself (`opencode upgrade --major`) once no OpenCode session is running on it, and conversations started on
  OpenCode 1 go on there. To keep a runner on OpenCode 1, set `ORBIT_NO_ENGINE_UPDATE=1` on it, which also stops the
  updates of its other engines.
- The public roadmap now separates current work, recently shipped work, and later direction, and no longer
  lists the onboarding, configuration-reference, API-reference, or release-verification work as upcoming.
- The community guide states a sustainable maintainer response and community update cadence, including the
  monthly roadmap/changelog review and the stale-issue sweep.
- The release checklist now includes moving the `Unreleased` changelog entries under the version being
  tagged.

## 0.1.257-beta.1

The current version of record on `main`; its operator notes are in
[`release-notes/0.1.257-beta.1.md`](release-notes/0.1.257-beta.1.md). This release establishes the single
version of record and the verifiable supply chain, and publishes the onboarding and reference documentation
written against them.

### Added

- Current-UI screenshots and a four-step product demo on the public website, with the checked-in 90-second
  storyboard as the recording source ([public entrance](https://jianghailong-xy.github.io/orbit/)).
- Screenshot-led onboarding that walks the first administrator, runner, workspace, session, task graph,
  approval, and recovery through the current UI ([onboarding guide](docs/onboarding.md)).
- A complete operator configuration reference, covering every Compose and runner setting with its type,
  requirement, default, secret status, and change procedure ([configuration reference](docs/configuration.md)).
- An external HTTP API reference generated from the control-plane controllers
  ([API reference](docs/api-reference.md)).
- Verifiable release artifacts: `SHA256SUMS`, a CycloneDX SBOM, an in-toto/SLSA provenance statement, and a
  GitHub artifact attestation for every release, with the commands that verify each part
  ([supply chain guide](docs/supply-chain.md)).

### Changed

- One version of record across `package.json`, the tag, the GitHub Release, the macOS and Android builds,
  the TestFlight build, the runner binaries, the update feeds, and the release notes.
- Release notes are now the GitHub Release body instead of a generated changelog.

### Upgrade notes

- Runners released before the single-version rule compare versions component by component and do not see
  `0.1.257-beta.1` as newer. Reinstall such a runner once; later releases update normally. See the
  [release notes](release-notes/0.1.257-beta.1.md) for the command and the full upgrade impact.

## Earlier releases

Releases before `0.1.257-beta.1` were tagged from the `0.1.2-beta.N` line; their GitHub Release bodies were
generated from pull-request labels and many are terse or empty. This changelog starts with the single
version rule and does not rewrite those historical notes. Use the
[GitHub Releases page](https://github.com/jianghailong-xy/orbit/releases) for the tag list and the
[project maturity record](docs/project-maturity.md) for the capability history behind the current docs.
