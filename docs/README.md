# Orbit documentation

This is the entry point for Orbit's user, operator, contributor, and maintainer documentation. The root
[README](../README.md) is intentionally short; use this page to find the detailed guide for a task.

## Start here

| If you want to… | Read |
| --- | --- |
| Understand the product and its use cases | [Product introduction](product-intro.md) |
| Watch or record the 90-second product walkthrough | [90-second demo storyboard](90-second-demo.md) |
| Read the long-running-work article | [When a coding task outlives a context window](article-durable-agent-work.md) |
| Read the private multi-runtime article | [A control plane for private, multi-runtime agent work](article-private-multi-runtime-control-plane.md) |
| Reuse the approved public positioning and launch copy | [GitHub launch messaging brief](messaging-brief.md) |
| Prepare a launch announcement | [First-launch copy pack](launch-copy.md) |
| Tag launch links per channel and write the 30-day review | [First-launch tracking and 30-day review](launch-tracking.md) |
| Collect a design-partner story | [Design partner case-study template](design-partner-case-study-template.md) |
| Follow project direction | [Public roadmap](../ROADMAP.md) |
| Read what changed recently | [Public changelog](../CHANGELOG.md) |
| Give feedback on a release | [Release feedback discussion](https://github.com/jianghailong-xy/orbit/discussions/159) |
| Run Orbit on your own server | [Self-hosting](self-hosting.md) |
| Complete the first task on a fresh host | [Clean-machine first-run checklist](first-run.md) |
| See the first seven screens, step by step | [Onboarding, step by step](onboarding.md) |
| Find deployment settings and defaults | [Configuration reference](configuration.md) |
| Call the HTTP API from a script or integration | [External HTTP API reference](api-reference.md) |
| Diagnose runner enrollment, heartbeat, or runtime failures | [Runner troubleshooting](runner-troubleshooting.md) |
| Publish or upgrade a release | [Release process](release-process.md) |
| Verify a release's checksums, SBOM, provenance and signing identity | [Verifiable release supply chain](supply-chain.md) |
| Write the notes a release publishes | [Release notes template](release-notes-template.md) |
| Verify a fresh install and runner heartbeat | [Clean-host smoke record](evidence/clean-install-2026-09-29.md) |
| Understand the system and trust boundaries | [Architecture overview](architecture.md) |
| Build or change Orbit | [Development guide](development.md) and [contribution guide](../CONTRIBUTING.md) |
| Automate tasks and sessions | [Runner CLI and automation](runner-cli.md) |
| Learn how agents use Orbit — MCP first, your record vs their plan, which object, create vs start, the CLI, troubleshooting, examples to ask | [How agents use Orbit](agent-tools-guide.md) |
| Look up every operation an agent can call, with its risk, approval and receipt | [Operation catalogue](operation-catalog.md) |
| See what each permission mode does with Orbit's own calls on Claude Code and Codex | [Permission matrix](permission-matrix.md) |
| Check that agents still use Orbit correctly on the supported Claude Code and Codex versions, read an eval report, or ship an agent-facing change | [Agent-contract eval, telemetry and release gate](agent-contract-eval.md) |
| Restore or validate a backup | [Postgres backup and restore](postgres-backup-restore.md) |
| Back up, restore or recover managed runners on Docker | [Managed runners on Docker: operations](managed-runner-docker-operations.md) |
| Deploy, back up, restore, roll back or fail over managed runners on Kubernetes (test environments) | [Managed runners on Kubernetes: operations](managed-runner-kubernetes-operations.md) |
| Run and operate the .3 managed-runner environment (k3s, Ceph RBD, XFS reflink) | [Managed runners on .3: k3s, Ceph RBD and XFS reflink](managed-runner-k3s-xfs-deployment.md) |
| Grow a Ceph volume on k3s, or recover a node whose volumes all disconnected | [Ceph volumes on k3s](ceph-volume-operations.md) |
| Check, restore or set up the daily backup of the k3s server | [K3s backup and restore](k3s-backup-restore.md) |
| Diagnose database conflicts, or deploy and roll back the code that handles them | [PostgreSQL conflict runbook](postgres-conflict-runbook.md) |
| Understand project direction | [Project maturity and brand roadmap](project-maturity.md) |

## Product and operations

- [Product introduction](product-intro.md) — the problem Orbit solves, a day-in-the-life walkthrough, and
  current boundaries.
- [90-second demo storyboard](90-second-demo.md) — timed shots, narration, evidence rules, and the canonical
  opening/close for a GitHub product demo.
- [When a coding task outlives a context window](article-durable-agent-work.md) — a technical scenario for
  durable task graphs, resumable sessions, handoffs, and human review.
- [A control plane for private, multi-runtime agent work](article-private-multi-runtime-control-plane.md) — a
  deployment scenario for private runners, approvals, worktrees, and several runtimes.
- [First-launch copy pack](launch-copy.md) — release, Discussion, social, reply, and design-partner copy with
  evidence and boundary checklists.
- [Design partner case-study template](design-partner-case-study-template.md) — consent, evidence, quote, and
  publication fields for a fact-checked partner story.
- [Self-hosting](self-hosting.md) — Docker Compose, secrets, runners, TLS, upgrades, and production checks.
- [Clean-machine first-run checklist](first-run.md) — prerequisites, bootstrap, enrollment, one completed task,
  and a reusable evidence table.
- [Onboarding, step by step](onboarding.md) — the first administrator, runner, workspace, session, task graph,
  approval, and recovery, with a screenshot of the current UI for each.
- [Configuration reference](configuration.md) — every Compose and runner setting with its type, requirement,
  default, secret status, and change procedure; ports, storage paths, and retention.
- [External HTTP API reference](api-reference.md) — every route the control plane mounts, generated from the
  controllers, with who may call it and the request DTO it validates.
- [Runner troubleshooting](runner-troubleshooting.md) — enrollment, heartbeat/connectivity, runtime authentication,
  and safe support evidence.
- [Runner CLI and automation](runner-cli.md) — task/session commands, service tokens, and authorization
  boundaries.
- [Postgres backup and restore](postgres-backup-restore.md) — base backups, WAL archiving, point-in-time
  recovery, and restore verification.
- [Managed runners on Docker: backup, restore and failure handling](managed-runner-docker-operations.md) — each
  account's data volume backed up, checked and restored, and what to do on a volume over its limit, a full disk, a
  container over its memory, a channel or apiserver outage, and a host restart or power loss.
- [Managed runners on Kubernetes: deployment, backup and restore, rollback and failover](managed-runner-kubernetes-operations.md)
  — an authorized test environment's deployment order, finding an account's runner, when the stop-report finalizer may
  and may not be removed, an independent RBD backup checked off the cluster and restored to a new PVC, switching off and
  rolling back, and fencing a node that stops reporting.
- [Managed runners on .3: k3s, Ceph RBD and XFS reflink](managed-runner-k3s-xfs-deployment.md) — the production
  deployment record: who is eligible and the capacity budget, the patched Ceph-CSI XFS class with `rbd-nbd`, the runner
  image and checkout index fast path, the admission guard, the Docker cutover, and the outstanding XFS drills.
- [K3s backup and restore](k3s-backup-restore.md) — the k3s server's daily encrypted backup to Ceph: what it survives,
  how to check it, and the steps for a damaged database, a lost disk and a lost machine.
- [Verifiable release supply chain](supply-chain.md) — the checksums, CycloneDX SBOM, SLSA provenance and
  signing identities every release publishes, the commands that verify them, and the rollback path when a
  check fails.
- [PostgreSQL conflict runbook](postgres-conflict-runbook.md) — the transaction-conflict counters and where to
  read them, how to tell an injected fault from absorbed contention, a lock-order defect, a database resource
  fault and an unretried path, alert thresholds, PostgreSQL log correlation, and the deploy, mixed-schema,
  rollback and data-check procedures for the migrations behind them.
- [macOS app](../src/macos/OrbitApp/README.md) and [iOS app](../src/ios/README.md) — native build and release
  details.

## Architecture

- [Architecture overview](architecture.md) — components, data flow, execution model, and trust boundaries.
- [Managed runner deployment and data contract](managed-runner-design.md) — default disabled Kubernetes runners,
  per-user Ceph RBD storage, lifecycle, fencing, client status, and isolated test prerequisites.
- [Orbit Cloud sandboxes](sandbox-design.md) — a gVisor Pod on its own Ceph RBD volume that an agent on any of the account's runners asks
  for, reaches with `orbit sandbox exec`, runs its checks in, and can wake again for 30 days after it stops.
- [Account balance](account-balance-design.md) — draft: counting, limiting and charging cloud compute beyond the plan, in the
  account's local currency, from a prepaid balance.
- [Orbit models](orbit-models-design.md) — draft: models on Orbit's own key, with a free credit first and then paid from the
  prepaid balance.
- [Interactive runner sessions](interactive-claude-runner-design.md) — the original long-lived session design.
- [Runner link protocol v1](runner-link-design.md) — one WebSocket per runner to its cell's gateway, protobuf
  frames, five traffic classes, presence, and the shadow-then-cutover plan that replaces the HTTP long polls.
- [Session lifecycle](session-lifecycle-design.md) — run state, lifecycle state, and task state.
- [Suggested replies](prompt-suggestions-design.md) — Claude Code's guess at the next message after a turn,
  how it reaches the transcript, and where the clients offer it.
- [A guide in Ask](guide-in-ask-design.md) — proposed: the help drawer's Ask opens at a failure, proposes fixes as
  owner-approved cards, and explains named probes from the person's machine; research on other products and two
  model reviews included.
- [Realtime control-plane stream](realtime-control-plane-stream.md) — user-level SSE events and replay.
- [Watch contract](watch-contract.md) — the frozen domain and product semantics for persistent cross-Session
  and cross-Task watching: the versioned typed predicate, the Watch/Match/Delivery state machines, why
  `AWAITING_INPUT` is not task completion, and why realtime events are not the fact source.
- [Orbit Agent Contract v1](orbit-agent-contract.md) — the frozen contract for how an in-session Claude or
  Codex agent uses Orbit: the five objects and their routing, MCP-first and the CLI boundary,
  create-vs-start, permissions and approvals, errors and retries, success receipts, the eight black-box
  scenarios, and the measured baseline with its confirmed gaps.
- [Agent-contract eval, telemetry and release gate](agent-contract-eval.md) — the contract's scenarios played on
  the real Claude Code and Codex with real models and by a scripted agent in CI, the comparable report and its
  metrics, the counts-only per-turn telemetry, version drift, and the release gate with its rollback conditions.
- [Session search](session-search-design.md) — server-side multilingual search.
- [Rate-limit retry](quota-limit-retry-design.md) — usage-limit detection and automatic retry.
- [Cross-platform badge sync](cross-platform-badge-sync.md) — attention state across clients.
- [Public ID migration](public-id-migration-design.md) — external ID rules and migration.
- [macOS client design](macos-client-design.md) and [OrbitKit](../src/macos/OrbitKit/README.md) — native-client
  architecture.
- [Phase 0 findings](phase0-findings.md) — empirical Claude CLI streaming-input results.
- [Codex `turn/steer` contract](codex-turn-steer-contract.md) — the frozen wire format, failure taxonomy,
  capability gating, and mixed-version rollout rules for steering a running Codex turn, with the
  [engine evidence](evidence/codex-turn-steer-0.149.0/transcript.md) behind them.
- [The database write audit](db-write-audit.md) — every write in the API server with its lock order,
  identity, replayability, effects and retry decision, the trigger set derived from the migrations,
  and the static tests that fail when any of it stops being true.
- [PostgreSQL lock-order barrier fixture](postgres-deadlock-barrier.md) — the isolated multi-connection
  harness that reproduces the two 2026-08-21 `40P01` deadlocks deterministically, their lock graphs and
  `pg_locks`/`pg_blocking_pids` evidence, and how the fix regression reuses the same schedule.
- [Session Project-event trigger scope](session-event-trigger-scope.md) — why migration 0133 declares the
  Session event source over `status`/`deleted_at`/`merge_status` only, what that removes from a
  telemetry write's lock set, and how to upgrade, roll back and tell a missing signal from an absent one.
- [Task dependency revision](task-dependency-revision.md) — HISTORY: why migration 0132 replaced the
  dispatch boundary's `task.updated_at` touch with a per-Task revision row, what that took out of an edge
  write's lock set, and the deferred commit-boundary check that still holds. Migration 2341 dropped the
  revision, which nothing had read since the dispatch decision was deleted.
- [Task completion criteria](task-completion-criteria.md) — the three peer completion facts and the exact
  cwd, environment, timeout, and PostgreSQL contract for executable acceptance.
- [HUMAN_ONLY authority and credential trust](human-only-authority.md) — why the project-level
  owner-review actions are judgment-role boundaries with action-specific traceability rather than
  proof of human presence, including the same-host threat model and stronger alternatives.

Design notes capture the reasoning and implementation state at the time they were written. They are historical
context, not a promise that every proposed behavior exists. When a design note conflicts with current code or a
current operator guide, the code and operator guide are authoritative. Notes that include an "implementation
differences" section should be read with that section in mind; contributors should append such a section rather
than silently rewriting the historical decision.

## Project and community

- [Community guide](../COMMUNITY.md) — channel choice, labels, good first issues, maintainer response targets,
  community update cadence, and the boundary between current guides and design history.
- [Public roadmap](../ROADMAP.md) — now / next / later direction without date promises.
- [Public changelog](../CHANGELOG.md) — maintainer-curated notable changes across releases, with links to each
  tag's operator notes.
- [Contributing](../CONTRIBUTING.md) — workflow, tests, and pull-request expectations.
- [Governance](../GOVERNANCE.md) — decision making and the path to maintainership.
- [Security](../SECURITY.md) — supported versions and vulnerability reporting.
- [Dependency security baseline](dependency-security.md) — alert reachability, remediation evidence, and update policy.
- [Support](../SUPPORT.md) — where to ask questions and report problems.
- [Code of Conduct](../CODE_OF_CONDUCT.md) — expected community behavior.
- [Project maturity and brand roadmap](project-maturity.md) — current gaps and a phased path to independent
  open-source operation.
- [Plan review, 2026-11-13](project-plan-review-2026-11-13.md) — the brand plan reviewed against the
  2026-11-13 `main`, with task-by-task verdicts, dependency and integration findings, and owner decisions.

## Documentation conventions

- Public user and contributor documentation is written in English so it can serve the widest contributor base.
- Commands should be copyable and should state their prerequisites and side effects.
- Security-sensitive examples use placeholders and must never contain working credentials.
- Feature changes update the nearest user-facing guide in the same pull request.
- New design proposals belong under `docs/`; temporary mocks belong under `docs/mocks/` or `docs/ux/`.
