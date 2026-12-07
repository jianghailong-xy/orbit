# Implementation plan: one runner image across apiservers during a deploy

Plan for [the proposal](managed-runner-image-skew-design.md) (revision 2, with liveness by advisory lock only). Written
by Claude Fable 5.2 on 2026-12-01 from the code of that day; line numbers may have moved since. Nothing is implemented yet. Paths under `src/…` are
relative to `src/apiserver/` unless they start with `deploy/`, `test/`, `docs/` or `src/shared`. Line numbers are from
that commit.

## 1. Where the proposal is wrong or underspecified, and what the plan does

| # | Finding | Evidence | Resolution |
|---|---|---|---|
| F1 | The manager cannot evaluate the rule: it holds no image and no presence service. It gets `Pick<ManagedRunnerProfile,'lifecycle'>` and a backend, and `rollImage` is also set on Docker. | `managed-runner-manager.ts:430-448`, `docker-backend.ts:283`, `managed-runner-runtime.ts:92,113` | New manager option `imageAgreement?: () => Promise<RunnerImageAgreement>`. The runtime passes it only on the Kubernetes branch (`:113`). Absent means no gate, so every hand-built manager (19 spec files) and every Docker manager behaves as today. |
| F2 | A Docker process reporting `none` and running the rule would hold every Docker create while an old (NULL) peer lives on the first deploy, for a guard that does not exist there. | Proposal, part 1; `managed-runner-admission.controller.ts:65` | Docker managers get no gate (F1). Docker still reports `none`, so a Kubernetes peer reads it as a disagreement. A "remote-host profile" is just a Docker profile (`managed-runner-profile.ts:213,585`), so there is one `none` case, not two. |
| F3 | Case 3 (rolling back and forth) also exists on Docker with a pinned local image ID. The proposal's `none` leaves it uncovered without saying so. | `docker-backend.ts:168,284` | Out of scope; recorded as open in S8. |
| F4 | `RunnerPresenceService` cannot import the runtime token to learn the pin: that closes an import cycle, and a top-level constant would become `NaN` (`PREVIOUS_IMAGE_SILENCE_MS = RUNNER_SILENT_AFTER_MS + …`). | `managed-runner-manager.ts:224` imports from `runner-presence.ts`; `managed-runner-runtime.ts:12` imports the manager | A leaf file `managed-runners/apiserver-runner-image.ts` (type-only imports) holds the DI token `APISERVER_RUNNER_IMAGE` and the pure `apiserverRunnerImage(enabled, runtime)`. `ManagedRunnerModule` (already `@Global`) provides and exports it; `RunnerPresenceService` takes it `@Optional()`. |
| F5 | "Gate `rollPreviousImage` and `rollWhenIdle`" is redundant and misses two owner-update paths. During skew, a process whose pin equals the Pod's image writes `updateCompletedAt` for an Update Now that updated nothing. `stopForOwnerUpdate` deletes the Pod and then leaves the runner down in the STARTING wait. | `managed-runner-manager.ts:958-961`, `:980-986`, `:989`, `:1013-1023`, `:1031-1061` | One read in `rollWhenIdle`, after the idle checks and just before the `updateMany` (`:1036`). One read at the top of `ownerUpdate` (only when `ownerUpdatePending`), returning null while the processes disagree. `stopSilentPrevious` needs none: it never runs on Kubernetes (`:454`, `kubernetes-backend.ts:217`). |
| F6 | "The wait ends as the VOLUME_IN_USE one does" has no code to ride on: the restore is keyed on that one code. Placed after it, the gate would restore the deadline and null it again in two commits. | `managed-runner-manager.ts:847-853` | Order in `starting()`: the holders check (`:845-846`), then the skew check, then one restore for either code, then `requireInstanceGuard` (`:854`). `waitReason` already carries `restart` through a change of wait code (`:1576-1597`). |
| F7 | "What stays open: a rollback" is overstated. On a rollback to the release just before, `-next` pins exactly the image the running process holds as `runner.previousImage`, so its Pods are admitted. It stays open only when the target's image is neither. | `deploy-stage.sh:563-599` runs before `replace_without_a_gap` (`:627`) | S7 tests it; S8 corrects the proposal. |
| F8 | A rollback driven from a checkout with the old `deploy-stage.sh` refuses to run once `previousImage` exists: the written-file check requires exactly one occurrence of the target image and would find two. It fails before anything is recreated. | `deploy-stage.sh:585`; `release.sh:328` ships the script from the checkout that runs it, not from `$COMMIT` | Operational rule: after this lands, drive rollbacks from a checkout that has the new script. Stated in S8 and the upgrade skill. |
| F9 | Lock-only liveness has a fail-open window the proposal does not state. A process whose coordination connection drops is invisible until its next 5 s poll reconnects, while it still serves the webhook and runs its manager. A new process is likewise invisible until its first connect. | `control-plane-leader.ts:84,118-141,196-210` | Accepted. Each actor checks its peers before acting, so the new process's own invisibility is harmless. What remains is a blip on the process the gateway points at, during the roughly one-minute overlap. It reproduces the 2026-11-30 refusal once, which is now retried (`75ef1eac92`). Recorded in S8. |
| F10 | Shutdown order between the leader dropping its lock and the worker's last pass is not guaranteed (both in `onModuleDestroy`). | `managed-runner.service.ts:118-121`, `graceful-stop.ts:27` | Harmless: the stopping process still checks its peers, and by then the gateway points at `-next`. No change; S3 has a case for it. |
| F11 | "Error line after 10 minutes, once per process per hour" has no home. | — | In memory on the manager (`skewSince`, `skewErrorAt`), reset when a read agrees. |
| F12 | Proposal step 1 asks for a pg spec per profile kind, but deriving the pin is pure. | — | A unit spec for `apiserverRunnerImage`; one pg case for the write. |
| F13 | What happens when the agreement read fails is not specified. | `managed-runner-manager.ts:651-671` rethrows unknown errors | It throws: the pass logs it, nothing is written or created, and the next pass reads again. This fails closed. |
| F14 | A new migration must be registered in the migration census. | `src/tasks/task-judgment-data-preserved.spec.ts:2525-3645` | In S1. |

## 2. Steps

### S1. Each process reports its pin (M)

- **Changes**
  - `prisma/migrations/1860_apiserver_process_runner_image/migration.sql`:
    `ALTER TABLE "apiserver_process" ADD COLUMN IF NOT EXISTS "runner_image" TEXT;`, re-runnable, with 0449's header
    style. Take the next free number when it lands.
  - `prisma/schema.prisma:1385`: `runnerImage String? @map("runner_image")`.
  - New `managed-runners/apiserver-runner-image.ts` (F4): `'off'` when the gate is off or the runtime is unavailable;
    `'none'` on Docker; `profile.runner.image` on Kubernetes.
  - `managed-runner.module.ts`: provide and export `APISERVER_RUNNER_IMAGE`.
  - `runner-presence.ts`: a third constructor parameter; `writeReport` (`:448-453`) writes the column in both the
    INSERT and the `DO UPDATE SET`.
  - `common/db-write-inventory.ts:4470`: update the `#writeReport` note.
  - `task-judgment-data-preserved.spec.ts`: add the migration with its comment.
- **Depends on:** nothing.
- **Verify**
  - New `managed-runners/apiserver-runner-image.spec.ts`: five cases (Kubernetes, Docker pinned, Docker `channel`,
    gate off, invalid profile).
  - `realtime/control-plane-leader.pg.spec.ts`: a new case reads the row of a service built with a pin (the value) and
    without one (NULL). Red before the change.
  - Unchanged and green: `runners/runner-presence.spec.ts` (`:242` matches the INSERT text),
    `common/db-write-inventory.spec.ts`, `auth/tenant-isolation-census.spec.ts`,
    `realtime/realtime-listener-back.spec.ts`.
  - Commands: `cd src/apiserver && npm test`;
    `scripts/run-pg-spec.sh src/apiserver/src/realtime/control-plane-leader.pg.spec.ts`.
- **Traps**
  - Old binaries name their columns in the INSERT, so they keep working and leave NULL. That NULL is how an old process
    is recognised: do not add a default.
  - There are 22 `new RunnerPresenceService(` call sites: the new parameter must be optional and last.
  - No value import from `managed-runner-runtime.ts` into `runner-presence.ts` (F4).
  - `-next` applies the migration while the old process writes its row every 10 s. The brief lock is fine on a table
    of a few rows.

### S2. `runnerImageAgreement(prisma, image)` (S)

- **Changes**
  - New `managed-runners/managed-runner-image-agreement.ts`. It returns `{ agreed, others: { id, image | null }[] }`
    over the `apiserver_process` rows whose lock is held now and whose `runner_image IS DISTINCT FROM` the caller's
    image. No self-exclusion and no row-age filter: the caller's own row carries its own pin.
  - Export the `held` CTE from `runner-presence.ts:475-480` as a `Prisma.Sql` fragment and use it in both places.
- **Depends on:** S1.
- **Verify**
  - New `managed-runners/managed-runner-image-agreement.pg.spec.ts`. Peers are real `ControlPlaneLeader`s built with
    `{ databaseUrl, processId, pollMs }`, plus rows inserted by hand as in `control-plane-leader.pg.spec.ts:457`.
  - Cases: agreed; NULL; `off`; `none`; a row 40 s quiet whose leader holds its lock (disagrees); a fresh row with no
    lock (ignored); a peer destroyed (gone at the next read); no rows (agreed).
  - Command: `scripts/run-pg-spec.sh src/apiserver/src/managed-runners/managed-runner-image-agreement.pg.spec.ts`.
- **Traps**
  - `DELETE FROM "apiserver_process"` before each case, as `control-plane-leader.pg.spec.ts:201` does.
  - Wait for a leader's lock with `until(...)`: `tick()` connects asynchronously.
  - Keep the lock-key expression byte-identical to `otherProcesses` (`hashtextextended(prefix || id::text, 0)`,
    `objsubid = 1`).
  - It is a `$queryRaw` read, not a write; `db-write-inventory.spec` in S1's unit run confirms no census counts it.

### S3. Gate the create and the roll starts (L)

- **Changes in `managed-runner-manager.ts`**
  - `ManagedRunnerManagerOptions.imageAgreement` (F1).
  - `REASONS.RUNNER_IMAGE_SKEW`: "A new version of Orbit is being deployed, so this runner starts once it is in
    place.", `retryable: false`.
  - `starting()` per F6. A new `imageSkew(mapping, others)`, modelled on `volumeInUse` (`:2309-2318`): commit
    `lastError: waitReason(mapping, 'RUNNER_IMAGE_SKEW')` and `startupDeadlineAt: null` only on entering; return
    `{ done: 'WAITING' }`; leave `attempt` and `nextAttemptAt` alone. One warn line on entry naming the peers and their
    pins.
  - `rollWhenIdle` and `ownerUpdate` per F5: return null and write nothing.
  - The F11 error line.
  - Extend the class comment (`:141-147`).
- **Change in `managed-runner-runtime.ts:113`:** pass
  `imageAgreement: () => runnerImageAgreement(deps.prisma, profile.runner.image)`.
- **Depends on:** S2.
- **Verify**
  - New `managed-runners/managed-runner-image-skew.pg.spec.ts`, built on `managedRunnerWorld`,
    `installManagedRunnerAdmission` and the shape of the `upgrade()` helper in
    `managed-runner-image-roll.pg.spec.ts:66-73`. Two managers with different profiles, each with `imageAgreement`
    bound to its own image; peers as in S2.
  - Red before the change: the seven cases in step 3 of the proposal's plan.
  - Added cases:
    - an Update Now pending during skew is neither completed nor rolled, and the Pod is not stopped (F5);
    - a mapping waiting `VOLUME_IN_USE` that meets skew, and the reverse, keeps its `restart` reason and has no
      deadline (F6);
    - an agreement read that throws creates nothing and writes nothing (F13);
    - a manager whose own leader has dropped its lock still holds while the peer lives (F10);
    - the error line appears after 10 minutes on the test clock, and once more an hour later.
  - Unchanged and green: the `managed-runner-image-roll`, `-slow-retry`, `-update-now`, `-recovery`, `-wake` and
    `-manager` pg specs.
  - Commands: `scripts/run-pg-spec.sh src/apiserver/src/managed-runners/managed-runner-image-skew.pg.spec.ts`, then the
    six specs above in one invocation; `npm test` for `db-write-inventory.spec`.
- **Traps**
  - The new writes go through `#commit`, which is already inventoried (`db-write-inventory.ts:4636`). If `imageSkew`
    gets its own `updateMany`, it needs a `STATEMENT_UNITS` entry. The note for `rollWhenIdle` (`:4642`) should
    mention the gate.
  - The world's clock is the test's, but the agreement read uses Postgres: do not drive liveness from `w.now`.
  - A waiting mapping is revisited every poll (STARTING with `nextAttemptAt` null, `:507`). Check that the spec does
    not bump `revision` on every pass, only on entering and leaving.
  - `fail()` from the wait would release compute. The wait must never reach `waitWithin` with a deadline set; assert
    `startupDeadlineAt === null`.

### S4. The owner-facing state in the shared fixture (S)

- **Changes:** `src/shared/src/managed-runner-states.fixture.json`: one case, "waking: a new version of Orbit is being
  deployed", copied from "waking: its data volume held by something else" (`:1565`) with
  `lastErrorCode: "RUNNER_IMAGE_SKEW"`.
- **Depends on:** S3 (the `REASONS` entry).
- **Verify**
  - `managed-runners/managed-runner-states-fixture.spec.ts` derives the status from the server inputs; it is red until
    the stored `status` matches.
  - `src/shared/src/managedRunnerDisplay.spec.ts`.
  - The web tests that read the fixture: `App.managedRunner`, `ManagedRunnerNotice`, `ManagedRunnerSurfaces`,
    `WorkspaceView.managedRunner`, `settings/ManagedRunnerEntry`.
  - OrbitKit `ManagedRunnerFixtureTests` and `ManagedRunnerLogicTests`; Android `ManagedRunnerFixtureTest`.
  - Commands: `cd src/apiserver && npm test`; `cd src/shared && npm test`; `cd src/web && npm test`; Swift and Android
    in CI.
- **Traps**
  - No client branches on wait codes (no `VOLUME_IN_USE` in web, OrbitKit or Android sources), so this should be
    fixture-only. If a client test enumerates case names or counts, update it in the same commit.
  - The copy must be English (`copyLanguage.test.ts`).
  - OrbitKit tests do not run on the Linux host.

### P1. The guard admits `runner.previousImage` (S)

- **Changes**
  - `managed-runner-profile.ts:61,348`: an optional `runner.previousImage`, with the `PINNED_IMAGE` shape, on a
    Kubernetes profile only.
  - `managed-runner-admission.ts:100-104,193`: `PodAdmissionPolicy.previousImage?`. In `templateProblem`, every
    container runs one image, and it is `image` or `previousImage`.
  - `managed-runner-admission.controller.ts:128-132`: pass it.
  - The guard's header comment (`:43`).
- **Depends on:** nothing.
- **Verify**
  - `managed-runner-admission.spec.ts`: a new test in which the current image is admitted, the previous one is
    admitted (red before), a third is refused, a Pod mixing the two is refused, and a profile without `previousImage`
    behaves as today.
  - `managed-runner-profile.spec.ts`: extend the `:68` case (optional, checked when given).
  - Command: `cd src/apiserver && npm test`.
- **Traps**
  - A malformed `previousImage` makes the whole profile invalid, so every Pod is refused. That is deliberate, but it
    means P2 must only ever write a value that was a valid `runner.image`.
  - `identityChanged` (UPDATE) is untouched.
  - The manager and `instanceOf` still use `runner.image` only, so an admitted previous-image Pod reads as "previous"
    and rolls later.

### P2. The deploy writes `runner.previousImage` (M)

- **Changes:** `deploy/two-stage/deploy-stage.sh:471-599`. When `MR_FROM != MR_IMAGE`, set or insert
  `"previousImage": "$MR_FROM"` in the same `.new` file and the same `mv`, reusing the `MR_FIELDS` replace-or-insert
  code (`:570-582`), which already handles one-line profiles. Add it to the written-file check (`:585-593`). When the
  image is unchanged, leave it alone. Update the header comment (`:19-29`).
- **Depends on:** nothing in code: old apiservers ignore unknown profile keys (`managed-runner-profile.ts:273`). Land it
  no earlier than P1, so the field is never written without a reader.
- **Verify**
  - `test/upgrade-two-stage.test.mjs`, in the profile cases around `:955-1121`, red before:
    - the first image change writes `previousImage` equal to the old image, in one rename, with the backup intact;
    - the next image change replaces it;
    - a deploy changing only the revision or version leaves it;
    - a rollback (image B to A) yields `image: A, previousImage: B`;
    - a one-line profile.
  - Command: `node --test test/upgrade-two-stage.test.mjs`.
- **Traps**
  - `:585` requires exactly one occurrence of `"$MR_IMAGE"`. On a rollback the old `previousImage` equals the target
    until it is rewritten, so rewrite it before the check.
  - The plan-output regexes at `:1046-1091` pin stdout: either print nothing new or update them.
  - `:487` counts `"image"` occurrences, and `"previousImage"` does not match it. Keep it that way: no `"image"`
    substring after a quote.
  - F8.

### S7. Lab run (M; needs the k3s lab, workspace `orbit-ws03`)

- **Depends on:** S3, P1, P2.
- **Runs**, each a gapless two-stage deploy that changes `runner.image`, per `docs/managed-runner-lab.md`:
  1. The first deploy that carries the change (the old binary lacks it): an idle runner rolls once, after the old
     process is gone, and the k3s journal shows no `pods.managed-runner.orbit.dev` denial.
  2. A wake timed between the handover and the old process's stop: admitted on the old image, then rolled once.
  3. A second deploy, both sides carrying the change: a runner woken mid-overlap shows `RUNNER_IMAGE_SKEW`, then READY,
     with `attempt` unchanged.
  4. A rollback to the previous release from the new checkout: expect admission (F7), and record what happens.
  5. `-next` left running (a failed deploy): the error line appears after 10 minutes.
- **Trap:** `docs/managed-runner-lab.md` records the lab's firewall and managed-path quirks. Use an isolated stack, not
  production's profile.

### S8. Records (S)

- **Changes**
  - `docs/managed-runner-design.md`: an implementation record.
  - `docs/managed-runner-image-skew-design.md`: the status, and F3, F7 and F9 under "What stays open".
  - `docs/managed-runner-kubernetes-operations.md`: the two log lines, and what an operator does about a standing skew.
  - `.claude/skills/upgrade/SKILL.md`: F8.
- **Depends on:** S7.

## 3. Parallelism, environments, deploy order

- **Parallel:** the chain S1 → S2 → S3 → S4 runs beside P1 and P2. P1 and P2 are independent of that chain, and of
  each other in code. S7 needs all of them; S8 follows S7.
- **Lab only:** S7. Nothing needs production before the release.
- **Before the first production deploy that carries it:**
  - P1 and P2 must be in the same release as S3, or an earlier one. If S3 ships alone with an image change, case 2
    stays open on that deploy.
  - Part 2 does not need a deploy of its own first: `release.sh:328` ships the new script with the release, and the
    new guard reads the field `-next` was started with.
  - S7 runs 1, 2 and 4 have passed.
  - The release is driven from a checkout containing the new `deploy-stage.sh`, and so is any later rollback (F8).
- **The first production deploy is the observation.** Check that the k3s journal on `orbit-ws03` shows no admission
  denial, that no mapping goes FAILED `KUBERNETES_ADMISSION_REFUSED`, and that the profile holds both images.

## 4. Acceptance criteria

1. With two live processes pinning different images, neither creates a Pod, starts a roll or completes an Update Now.
   A STARTING mapping waits with `RUNNER_IMAGE_SKEW`, no deadline, and unchanged `attempt` and restart reason. It goes
   on with a fresh deadline within one pass of the peer's lock going (S3 spec).
2. A peer with NULL, `off` or `none` holds a Kubernetes process. A quiet row with a held lock holds; a fresh row
   without a lock does not (S2 spec).
3. The gate never writes to a READY runner, and the process on the older pin does not roll it back (S3 spec).
4. The guard admits a Pod wholly on `runner.image` or wholly on `runner.previousImage`, and nothing else. The deploy
   writes both in one rename and replaces the older one on the next image change (P1 and P2 specs).
5. With one process, or on Docker, behaviour is unchanged: the existing image-roll, slow-retry, update-now, recovery,
   wake, manager and Docker pg specs pass unmodified.
6. The fixture case renders in the web, OrbitKit and Android tests; `db-write-inventory.spec`,
   `tenant-isolation-census.spec` and `task-judgment-data-preserved.spec` are green.
7. Lab: a gapless deploy changing the image produces no admission denial in the k3s journal and one roll per idle
   runner, on the first deploy that carries the change and on the next. A rollback to the previous release is
   admitted. A standing skew logs its error line.
8. The docs state what remains open: a rollback to an image that is neither pinned nor previous, Docker's roll flap
   (F3), and the lock-blip window (F9).
