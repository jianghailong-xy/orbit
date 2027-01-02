import { randomUUID } from 'node:crypto';

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma, type ManagedRunner } from '@prisma/client';
import {
  MANAGED_RUNNER_BUSY,
  MANAGED_RUNNER_CURRENT,
  MANAGED_RUNNER_REVISION_CONFLICT,
  MANAGED_RUNNER_SLEEP_CAPABILITY,
  MANAGED_RUNNER_TRANSITION_REFUSED,
  type ManagedRunnerBusyTurn,
  type ManagedRunnerStatus,
} from '@orbit/shared';

import { heldBetaVersion } from './managed-runner-beta';
import { compareRunnerReleaseVersions, isRunnerReleaseVersion } from '../runner-api/runner-release';
import { generateToken, sha256 } from '../common/crypto.util';
import { planEndedFor } from '../accounts/allowances';
import { BILLED } from '../accounts/billing';
import { billingEnabled, billingLimitsEnforced } from '../accounts/billing-switch';
import { heldFilter } from '../common/session-release';
import { turnStateFilter } from '../sessions/session-turn-state';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { PrismaService } from '../prisma/prisma.service';
import {
  EVERY_ACCOUNT,
  MANAGED_RUNNER_ELIGIBILITY,
  enabledAccountsOnly,
  managedRunnerAccountDisabledReason,
  managedRunnerNotEligibleReason,
  managedRunnerPlanNotStartedReason,
  ownerAccountDisabled,
  ownerPlanNotStarted,
  type ManagedRunnerEligibility,
} from './managed-runner-eligibility';
import { MANAGED_RUNNER_GATE, managedRunnerDisabledError, type ManagedRunnerGate } from './managed-runner-gate';
import type { ManagedRunnerManager } from './managed-runner-manager';
import { MANAGED_RUNNER_NAME } from './managed-runner-resources';
import { placeNewMapping } from './managed-runner-placement';
import { MANAGED_RUNNER_RUNTIME, type ManagedRunnerRuntime } from './managed-runner-runtime';
import { clampManagedConcurrency, managedConcurrencyCeiling } from './managed-runner-concurrency';
import type { ManagedRunnerSignIn } from './managed-runner-sign-in';
import { SIGNED_IN_PAGE, SIGNED_IN_PASS_SECONDS, SignedInPassTimer, signedInWithoutMapping } from './managed-runner-signed-in';
import { managedRunnerWork, recordManagedDemand } from './managed-runner-work';
import { cloudMachineTierOf, pendingResize, withCloudMachineTier, type CloudMachineTier } from './managed-runner-size';
import { selectsVm } from './managed-runner-profile';
import { freshInstanceReport, managedRunnerResizeHold, workloadIdle, type StoredManagedWorkload } from './managed-runner-sleep';
import { DEFAULT_HEARTBEAT_FRESH_MS, managedRunnerStatus, managedRunnerUnavailableReason, ownerUpdatePending } from './managed-runner-status';
import { ownerModels } from '../free-model-trial/free-model-trial';
import { openCodeFreeTrialCloudOn } from '../free-model-trial/free-model-trial-cloud-switch';
import { managedFirstSessionKeyOf, ownerManagedKeys } from './managed-runner-supply';
import {
  MANAGED_RUNNER_VOLUME_SWITCH_REFUSED,
  ManagedVolumeSwitchRefused,
  ManagedVolumeSwitchRevisionMoved,
  VOLUME_SWITCH_CHECKS,
  type ManagedRunnerVolumeSwitchAnswer,
  type ManagedVolumeSwitchOutcome,
} from './managed-runner-volume-switch';
import type { ManagedRunnerVolumeSwitchDto } from './dto';
import { RUNNER_BEATS, runnerLastBeatAt } from '../runners/runner-presence';
import { recordForTeam } from '../accounts/team-audit';
import { roleIn } from '../auth/work-decisions';
import { hiddenWork, viewerOf } from '../auth/work-visibility';
import {
  TEAM_CLOUD_MACHINE_NAME,
  assertCanOperateTeamMachine,
  noMachineReason,
  seatMachineName,
  takeSeat,
  takeTeamMachine,
  type TeamFirstMachine,
  teamMachineActionPermissions,
  teamPlanStarted,
  teamsWithoutMachine,
  theirMachine,
} from './team-machines';

export const MANAGED_RUNNER_NOT_FOUND = 'MANAGED_RUNNER_NOT_FOUND';

/** The record of each accepted Update Now (`updateNow`): who asked, the builds, and the sessions whose turns it interrupts. */
export const MANAGED_RUNNER_UPDATE_NOW_ACTIVITY = 'managed_runner.update_now';

type AvailableRuntime = Extract<ManagedRunnerRuntime, { available: true }>;

/**
 * The owner's side of managed runners: the status read and the requested transitions
 * (docs/managed-runner-design.md, "Server and three client interfaces").
 *
 * Every read and write is keyed by the authenticated owner and nothing a request names: a caller
 * reaches its own mapping or none, so another account's runner, instance and volume are not even
 * addressable here. In a team that is the machine assigned to the caller (team-machines.ts), which `actorId`
 * says. Requests record desired state and nothing else; the manager performs every
 * resource operation, outside these transactions. The one exception is an administrator's: a switch of
 * a runner's data volume to a restored one (`switchVolume`), addressed by runner id behind
 * AdminRoleGuard, which the manager verifies and performs at once.
 *
 * With the feature off this is the inert status facade the design allows: `status` reads, the
 * writes are refused by ManagedRunnerEnabledGuard before they get here (and again here, should
 * anything call them), `signedIn` and `provisionSignedIn` return before reading anything, and no
 * runtime, client or timer exists.
 *
 * Whether an account is given a mapping at all is ManagedRunnerEligibility's decision, asked by every
 * way one is created: a sign-in, a team being made, the signed-in pass and an explicit ensure.
 *
 * An account an administrator disabled (`User.disabledAt`) is refused every write here, 403
 * ACCOUNT_DISABLED, after the switch and before anything is read of its mapping or written: no
 * mapping is created, retried, woken or put to sleep for it. The manager puts what it has to sleep.
 */
@Injectable()
export class ManagedRunnerService implements OnModuleInit, OnModuleDestroy, ManagedRunnerSignIn, TeamFirstMachine {
  private readonly log = new Logger('ManagedRunners');
  /** The rule provided under the token, or EVERY_ACCOUNT, asked only about an account that is not disabled. */
  private readonly eligibility: ManagedRunnerEligibility;
  /** The signed-in pass's timer, while the switch is on and the environment available. */
  private signedInPass?: SignedInPassTimer;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(MANAGED_RUNNER_GATE) private readonly gate: ManagedRunnerGate,
    @Inject(MANAGED_RUNNER_RUNTIME) private readonly runtime: ManagedRunnerRuntime | null,
    @Optional() @Inject(MANAGED_RUNNER_ELIGIBILITY) rule?: ManagedRunnerEligibility,
  ) {
    this.eligibility = enabledAccountsOnly(rule ?? EVERY_ACCOUNT, prisma);
  }

  onModuleInit(): void {
    if (!this.gate.enabled || !this.runtime?.available) return;
    this.runtime.worker.start();
    this.signedInPass = new SignedInPassTimer(async () => {
      await this.provisionSignedIn();
      await this.provisionTeams();
    }, SIGNED_IN_PASS_SECONDS * 1000, this.log);
    this.signedInPass.start();
  }

  async onModuleDestroy(): Promise<void> {
    await this.signedInPass?.stop();
    if (this.runtime?.available) await this.runtime.worker.stop();
  }

  /** The caller's own mapping (or the team's shared Team Cloud Machine when `runnerId` is given), with derived usability and allowed actions. Writes nothing. */
  async status(ownerId: string, actorId = ownerId, runnerId?: string): Promise<ManagedRunnerStatus> {
    const found = runnerId
      ? await this.prisma.managedRunner.findFirst({ where: { ownerId, runnerId, teamShared: true } })
      : await this.prisma.managedRunner.findFirst({ where: theirMachine(ownerId, actorId) });
    if (runnerId && !found) {
      throw new NotFoundException({ code: MANAGED_RUNNER_NOT_FOUND, message: 'No Team Cloud Machine has this runner id.' });
    }
    const mapping = found && this.gate.enabled ? await withCloudMachineTier(this.prisma, found) : found;
    const runner = mapping
      ? await this.prisma.runner.findUnique({
          where: { id: mapping.runnerId },
          select: { status: true, ...RUNNER_BEATS, engines: true, defaultRemoved: true, capabilities: true, version: true },
        })
      : null;
    const available = !!this.runtime?.available;
    // Off, management is frozen and nothing more is read than the mapping and its runner.
    const ownerDisabled = this.gate.enabled ? await ownerAccountDisabled(this.prisma, ownerId) : false;
    const ownerUnstarted = mapping && this.gate.enabled && !ownerDisabled && billingEnabled() && billingLimitsEnforced()
      ? await ownerPlanNotStarted(this.prisma, ownerId)
      : false;
    const standardSize = mapping && this.runtime?.available ? this.managerOf(this.runtime, mapping).backend.standardSize?.() : undefined;
    // Counted only while a resize waits for them: the sentence names what holds its drain.
    const resizeHold = mapping && standardSize && this.runtime?.available && mapping.managementState === 'READY' && pendingResize(standardSize, mapping)
      ? await managedRunnerResizeHold(this.prisma, mapping, new Date(), this.runtime.profile.lifecycle.heartbeatFreshSeconds * 1000)
      : undefined;
    // Only what could still be offered is asked: a caller with a mapping has had their answer.
    const offered = !mapping && this.gate.enabled && available && !ownerDisabled;
    const status = managedRunnerStatus({
      enabled: this.gate.enabled,
      available,
      eligible: offered ? await this.eligibility.eligible(ownerId) : true,
      noMachineReason: offered ? await noMachineReason(this.prisma, ownerId, actorId) : null,
      ownerDisabled,
      ownerPlanNotStarted: ownerUnstarted,
      ownerPlanEnded: ownerUnstarted && await planEndedFor(this.prisma, ownerId, 'PLAN_NOT_STARTED'),
      mapping,
      runner,
      // What a first session would wait for the runner on, until READY records what it starts on: the
      // owner's first key that runner can run, never one on an engine it does not have.
      firstSessionKey: this.gate.enabled && mapping && !mapping.initialProvider
        ? managedFirstSessionKeyOf(await ownerManagedKeys(this.prisma, ownerId), runner)
        : null,
      firstSessionTrial: this.gate.enabled && !!mapping && !mapping.initialProvider && openCodeFreeTrialCloudOn()
        ? !(await ownerModels(this.prisma, ownerId)).real
        : false,
      now: new Date(),
      heartbeatFreshMs: this.runtime?.available ? this.runtime.profile.lifecycle.heartbeatFreshSeconds * 1000 : DEFAULT_HEARTBEAT_FRESH_MS,
      stopsInstances: mapping && this.runtime?.available ? !!this.managerOf(this.runtime, mapping).backend.stopInstance : undefined,
      standardSize,
      resizeHold,
    });
    // A previous image can have a target release label without the commit needed for an update offer.
    const versionOnly = !ownerDisabled && !ownerUnstarted && mapping?.managementState === 'READY' && !mapping.currentImageSha
      && mapping.currentImageVersion !== runner?.version ? mapping.currentImageVersion : undefined;
    const latest = await heldBetaVersion(this.prisma, ownerId, status.update?.current.version ?? versionOnly);
    if (latest) {
      delete status.update;
      status.betaHeld = { latest };
    }
    // Where a stable release is pinned (runner.stableImage), an account without Beta updates is measured against it, so
    // `update` above offers only the stable image. The newer beta it does not take is said when there is no such update
    // to offer, since a held card stands in place of Update Now.
    const ahead = !latest && !status.update && !ownerDisabled && !ownerUnstarted && mapping?.managementState === 'READY' ? this.betaBesideStable(runner?.version) : undefined;
    const held = ahead ? await heldBetaVersion(this.prisma, ownerId, ahead) : undefined;
    if (held) status.betaHeld = { latest: held };
    if (runnerId && mapping && ownerId !== actorId) {
      const role = await roleIn(this.prisma, ownerId, actorId);
      const perms = teamMachineActionPermissions(role);
      status.actions.canWake &&= perms.canWake;
      status.actions.canSleep &&= perms.canManage;
      status.actions.canRetry &&= perms.canManage;
      status.actions.canDelete &&= perms.canManage;
    }
    return status;
  }

  /**
   * The release of `runner.image` where the Kubernetes profile pins another stable release's image beside it
   * (docs/runner-beta-updates-design.md §3), when a runner reporting `running` runs an older release: one it reports
   * no release for (`managed-<sha>`) is older. Undefined otherwise.
   */
  private betaBesideStable(running: string | null | undefined): string | undefined {
    const profile = this.runtime?.available ? this.runtime.profile : undefined;
    if (!profile || profile.backend === 'docker' || !running) return undefined;
    const { image, imageVersion, stableImage } = profile.runner;
    if (!stableImage || stableImage === image || !imageVersion) return undefined;
    return !isRunnerReleaseVersion(running) || compareRunnerReleaseVersions(running, imageVersion) < 0 ? imageVersion : undefined;
  }

  /**
   * A sign-in (ManagedRunnerSignIn): AuthService.completeLogin calls this after it has issued the
   * tokens, and nothing else does. Off, it returns before reading anything. On, an eligible owner
   * without a mapping gets one — its runner row with it, once — and the manager
   * is woken to provision it in the background: the sign-in waits for no instance and makes no
   * Kubernetes call. A mapping that exists is left as it is, whatever its state: a sign-in neither
   * retries a FAILED one nor recreates a deleted one. Nothing here throws. A sign-in whose intent
   * could not be recorded stands; an explicit ensure, or the next sign-in, records it.
   */
  async signedIn(user: { id: string }): Promise<void> {
    if (!this.gate.enabled) return;
    // Enabled without a usable environment: the status read reports MANAGED_RUNNER_UNAVAILABLE.
    const runtime = this.runtime;
    if (!runtime?.available) return;
    try {
      if (await this.prisma.managedRunner.findFirst({ where: { ownerId: user.id }, select: { id: true } })) return;
      if (!(await this.eligibility.eligible(user.id))) return;
      await this.createMapping(user.id, `sign-in:${randomUUID()}`, runtime);
      runtime.worker.kick();
    } catch (error) {
      this.log.warn(`managed runner intent not recorded at sign-in for owner ${user.id}; an explicit ensure records it: ${(error as Error).message}`);
    }
  }

  /**
   * The signed-in pass (managed-runner-signed-in.ts): every account with a live login session, not
   * disabled and with no mapping in any state, that the eligibility rule gives one, gets its mapping
   * as a sign-in would make it, and the manager is woken once for them all. Every page is read, so an
   * account the rule refuses never keeps the ones after it waiting. An account whose mapping cannot be
   * written is logged and left to the next pass; with no host to place one on, the pass stops there.
   * Off, or unavailable, it reads nothing. Answers how many mappings it made.
   */
  async provisionSignedIn(now = new Date()): Promise<number> {
    if (!this.gate.enabled) return 0;
    const runtime = this.runtime;
    if (!runtime?.available) return 0;
    let created = 0;
    try {
      for (let after: string | null = null; ;) {
        const owners = await signedInWithoutMapping(this.prisma, now, after);
        for (const ownerId of owners) {
          if (!(await this.eligibility.eligible(ownerId))) continue;
          try {
            await this.createMapping(ownerId, `signed-in:${randomUUID()}`, runtime);
            created += 1;
          } catch (error) {
            if (error instanceof ServiceUnavailableException) return created;
            this.log.warn(`managed runner intent not recorded for signed-in owner ${ownerId}; the next pass tries again: ${(error as Error).message}`);
          }
        }
        if (owners.length < SIGNED_IN_PAGE) return created;
        after = owners[owners.length - 1];
      }
    } finally {
      if (created > 0) runtime.worker.kick();
    }
  }

  /** A team was made (TeamFirstMachine). What could not be recorded here, the next pass over the teams records. */
  async teamMade(accountId: string, ownerId: string): Promise<void> {
    const runtime = this.runtime;
    if (!this.gate.enabled || !runtime?.available) return;
    try {
      if (await this.giveTeamMachine(accountId, ownerId, `team-made:${randomUUID()}`, runtime)) runtime.worker.kick();
    } catch (error) {
      this.log.warn(`managed runner intent not recorded for new team ${accountId}; the next pass tries again: ${(error as Error).message}`);
    }
  }

  /**
   * The pass over the teams, after the signed-in one: every team that never had a Team Cloud Machine gets one
   * (team-machines.ts `teamsWithoutMachine`), those made before this was so and those that already have seat machines
   * included. A team whose plan has not started is asked about again on the next pass. Answers how many it made.
   */
  async provisionTeams(): Promise<number> {
    const runtime = this.runtime;
    if (!this.gate.enabled || !runtime?.available) return 0;
    let created = 0;
    try {
      for (let after: string | null = null; ;) {
        const teams = await teamsWithoutMachine(this.prisma, after, SIGNED_IN_PAGE);
        for (const { accountId, ownerId } of teams) {
          try {
            if (await this.giveTeamMachine(accountId, ownerId, `team:${randomUUID()}`, runtime)) created += 1;
          } catch (error) {
            if (error instanceof ServiceUnavailableException) return created;
            this.log.warn(`managed runner intent not recorded for team ${accountId}; the next pass tries again: ${(error as Error).message}`);
          }
        }
        if (teams.length < SIGNED_IN_PAGE) return created;
        after = teams[teams.length - 1].accountId;
      }
    } finally {
      if (created > 0) runtime.worker.kick();
    }
  }

  /** Whether a team's shared Team Cloud Machine was recorded, or false when it already has one or is not to have one now. */
  private async giveTeamMachine(accountId: string, ownerId: string, key: string, runtime: AvailableRuntime): Promise<boolean> {
    if (!(await this.eligibility.eligible(accountId)) || !(await teamPlanStarted(this.prisma, accountId))) return false;
    const { created } = await this.createTeamMachine(accountId, key, runtime, ownerId);
    return created;
  }

  /**
   * Record RUNNING intent: the caller's one mapping, with its runner row,
   * created together if it does not exist yet. Idempotent per caller — a repeated or concurrent
   * ensure answers with the same mapping. Creating one is for an eligible owner only, and in a team
   * for a member while a seat has none yet (team-machines.ts).
   */
  async ensure(ownerId: string, idempotencyKey: string, actorId = ownerId): Promise<ManagedRunnerStatus> {
    const runtime = this.operable();
    await this.refuseDisabledOwner(ownerId);
    const existing = await this.prisma.managedRunner.findFirst({ where: theirMachine(ownerId, actorId) });
    if (existing) await this.refuseUnstartedTeamPlan(ownerId);
    const mapping = existing ?? (await this.createEligibleMapping(ownerId, idempotencyKey, runtime, actorId));
    if (mapping.desiredState === 'DELETED' || mapping.managementState === 'DELETING' || mapping.managementState === 'DELETED') {
      throw new ConflictException({
        code: MANAGED_RUNNER_TRANSITION_REFUSED,
        message: 'This managed runner was deleted; ensuring it again does not recreate its data.',
      });
    }
    runtime.worker.kick();
    return this.status(ownerId, actorId);
  }

  /**
   * An explicit retry of a FAILED mapping whose cause is safe to retry: the attempt budget starts
   * again from REQUESTED with the same mapping, runner, workspace and PVC. Conflicts that need an
   * operator are not retryable, and nothing here can authorize a new instance past the stop gate.
   */
  async retry(ownerId: string, idempotencyKey: string, revision: number | undefined, actorId = ownerId, runnerId?: string): Promise<ManagedRunnerStatus> {
    const runtime = this.operable();
    await this.refuseDisabledOwner(ownerId);
    await this.refuseUnstartedTeamPlan(ownerId);
    const mapping = runnerId
      ? await this.owned(ownerId, actorId, runnerId, 'manage')
      : undefined;
    if (revision === undefined) {
      throw new BadRequestException({ code: 'MANAGED_RUNNER_REVISION_REQUIRED', message: 'A retry names the revision it was read at.' });
    }
    const target = mapping ?? await this.owned(ownerId, actorId);
    // The same request again, already applied: answered as it was.
    if (target.lastRequestKey === idempotencyKey) return this.status(ownerId, actorId, runnerId);
    if (target.revision !== revision) throw this.revisionConflict(target);
    const retryable = (target.lastError as { retryable?: unknown } | null)?.retryable === true;
    if (target.managementState !== 'FAILED' || !retryable) {
      throw new ConflictException({
        code: MANAGED_RUNNER_TRANSITION_REFUSED,
        message: target.managementState === 'FAILED'
          ? 'This failure needs an operator; retrying cannot resolve it.'
          : `A ${target.managementState} managed runner is not retried.`,
      });
    }
    const { count } = await this.prisma.managedRunner.updateMany({
      where: { id: target.id, ownerId, revision, managementState: 'FAILED' },
      data: {
        managementState: 'REQUESTED',
        stateEnteredAt: new Date(),
        attempt: 0,
        nextAttemptAt: null,
        startupDeadlineAt: null,
        ...(selectsVm(runtime.profile, mapping) ? {} : { volumeInitializedAt: null }),
        lastError: Prisma.DbNull,
        lastRequestKey: idempotencyKey,
        revision: { increment: 1 },
      },
    });
    if (count === 0) throw this.revisionConflict(await this.owned(ownerId, actorId, runnerId, 'manage'));
    runtime.worker.kick();
    return this.status(ownerId, actorId, runnerId);
  }

  /**
   * An explicit wake: demand from the owner, the same as a message would be. A sleeping or draining
   * runner is started again (a drain the instance has not accepted is called off; one it has accepted
   * finishes, and the runner starts again after it); anything else on its way up is left as it is. A
   * FAILED runner is retried, not woken, and a fenced one waits for its proof.
   */
  async wake(ownerId: string, idempotencyKey: string, actorId = ownerId, runnerId?: string): Promise<ManagedRunnerStatus> {
    const runtime = this.operable();
    await this.refuseDisabledOwner(ownerId);
    await this.refuseUnstartedTeamPlan(ownerId);
    const mapping = await this.owned(ownerId, actorId, runnerId, 'wake');
    if (mapping.lastRequestKey === idempotencyKey) return this.status(ownerId, actorId, runnerId);
    if (!['REQUESTED', 'WAITING_CAPACITY', 'PROVISIONING', 'STARTING', 'READY', 'DRAINING', 'SLEEPING'].includes(mapping.managementState)) {
      throw new ConflictException({
        code: MANAGED_RUNNER_TRANSITION_REFUSED,
        message: mapping.managementState === 'FAILED'
          ? 'A failed managed runner is retried, not woken.'
          : `A ${mapping.managementState} managed runner cannot be woken.`,
      });
    }
    await recordManagedDemand(this.prisma, mapping.runnerId, new Date());
    await this.prisma.managedRunner.updateMany({ where: { id: mapping.id, ownerId }, data: { lastRequestKey: idempotencyKey } });
    runtime.worker.kick();
    return this.status(ownerId, actorId, runnerId);
  }

  /**
   * An explicit sleep of a READY runner. Never of one with work: the records showing a turn queued or
   * running, a job, a landing or any other operation for it refuse the request (409
   * MANAGED_RUNNER_BUSY), and so does a runner that cannot sleep. Accepted, it is a desire: the
   * manager drains the runner once its instance reports nothing in flight in a report sent after the
   * request, and demand that comes first keeps it running.
   */
  async sleep(ownerId: string, idempotencyKey: string, revision: number | undefined, actorId = ownerId, runnerId?: string): Promise<ManagedRunnerStatus> {
    const runtime = this.operable();
    await this.refuseDisabledOwner(ownerId);
    await this.refuseUnstartedTeamPlan(ownerId);
    const mapping = runnerId
      ? await this.owned(ownerId, actorId, runnerId, 'manage')
      : undefined;
    if (revision === undefined) {
      throw new BadRequestException({ code: 'MANAGED_RUNNER_REVISION_REQUIRED', message: 'A sleep names the revision it was read at.' });
    }
    const target = mapping ?? await this.owned(ownerId, actorId);
    if (target.lastRequestKey === idempotencyKey) return this.status(ownerId, actorId, runnerId);
    if (target.revision !== revision) throw this.revisionConflict(target);
    if (target.managementState !== 'READY' || target.desiredState !== 'RUNNING') {
      throw new ConflictException({ code: MANAGED_RUNNER_TRANSITION_REFUSED, message: `A ${target.managementState} managed runner is not put to sleep.` });
    }
    const runner = await this.prisma.runner.findUnique({ where: { id: target.runnerId }, select: { capabilities: true } });
    if (!runner?.capabilities.includes(MANAGED_RUNNER_SLEEP_CAPABILITY)) {
      throw new ConflictException({ code: MANAGED_RUNNER_TRANSITION_REFUSED, message: 'This managed runner cannot be put to sleep: its runner does not report what it is doing.' });
    }
    const work = await managedRunnerWork(this.prisma, target.runnerId);
    if (work.length > 0) {
      throw new ConflictException({
        code: MANAGED_RUNNER_BUSY,
        message: 'This managed runner has work in flight or waiting, and sleep never interrupts work. Try again once it is done.',
        work,
      });
    }
    const { count } = await this.prisma.managedRunner.updateMany({
      where: { id: target.id, ownerId, revision, managementState: 'READY', desiredState: 'RUNNING' },
      // When it was asked, on the clock the manager judges reports by: only a report sent after it lets it drain.
      data: { desiredState: 'SLEEPING', sleepRequestedAt: runtime.manager.now(), lastRequestKey: idempotencyKey, revision: { increment: 1 } },
    });
    if (count === 0) throw this.revisionConflict(await this.owned(ownerId, actorId, runnerId, 'manage'));
    runtime.worker.kick();
    return this.status(ownerId, actorId, runnerId);
  }

  /**
   * The owner's Update Now (docs/managed-runner-update-now-design.md, "What changes" 3): a READY runner whose status
   * says it runs an older image (`update`) is moved onto the current one. Refused 409 MANAGED_RUNNER_CURRENT without an
   * `update`, and 409 MANAGED_RUNNER_TRANSITION_REFUSED unless it is READY and wanted running (a sleeping runner already
   * wakes on the current image). Asked again while one is in progress, it is answered with the status as it stands.
   *
   *   - Idle — by its instance's fresh report and with nothing in the records (`managedRunnerWork`), as for an image
   *     roll: the manager's READY pass drains it marked `imageRollTo` without waiting out the idle interval, and it
   *     wakes at once as the next generation (ManagedRunnerManager.ownerUpdate). It interrupts nothing.
   *   - Busy, without `interruptTurns`: refused 409 MANAGED_RUNNER_BUSY with the turns running on it (session, title,
   *     start) and how many background jobs a new container would end. Nothing is written.
   *   - Busy, with `interruptTurns: true`, the owner's word: recorded as a request that may interrupt its turns
   *     (`updateInterruptTurns`). The manager asks the backend to stop the instance, and its host's report of the exit
   *     starts the next generation from the current image on the same volume and runner (Docker and Kubernetes). On a
   *     backend that cannot stop an instance it waits for idle instead, and the status says so (`update.waitsForIdle`).
   *
   * Accepted, one transaction records when, by whom and whether it may interrupt on the mapping, and a
   * `managed_runner.update_now` activity naming the sessions whose turns it interrupts; then the manager is woken. The
   * status reads `updating` until the next generation is READY, and demand never calls it off.
   *
   * The write is conditioned on what the decision read, never on the mapping's revision: the manager bumps that on
   * nearly every pass (a production runner was at revision 1172), so a press read a moment before a pass was refused
   * as a conflict. It holds while the mapping is still READY and wanted running on the same generation, and no other
   * request was recorded since the read (`updateRequestedAt` unchanged). A press that loses to a concurrent one is
   * answered with the status as it stands, as any press while one is in progress is.
   */
  async updateNow(ownerId: string, interruptTurns = false, actorId = ownerId, runnerId?: string): Promise<ManagedRunnerStatus> {
    const runtime = this.operable();
    await this.refuseDisabledOwner(ownerId);
    await this.refuseUnstartedTeamPlan(ownerId);
    const mapping = await this.owned(ownerId, actorId, runnerId, 'manage');
    if (ownerUpdatePending(mapping)) {
      const status = await this.status(ownerId, actorId, runnerId);
      if (!status.betaHeld) return status;
      throw new ConflictException({ code: MANAGED_RUNNER_CURRENT, message: 'This managed runner already runs the current version.' });
    }
    if (mapping.managementState !== 'READY' || mapping.desiredState !== 'RUNNING') {
      throw new ConflictException({ code: MANAGED_RUNNER_TRANSITION_REFUSED, message: `A ${mapping.managementState} managed runner is not updated.` });
    }
    const { update } = await this.status(ownerId, actorId, runnerId);
    if (!update) {
      throw new ConflictException({ code: MANAGED_RUNNER_CURRENT, message: 'This managed runner already runs the current version.' });
    }
    const now = new Date();
    const runner = await this.prisma.runner.findUnique({
      where: { id: mapping.runnerId },
      select: { capabilities: true, ...RUNNER_BEATS, managedWorkload: true },
    });
    const report = freshInstanceReport(runner, runnerLastBeatAt(runner), mapping, now, runtime.profile.lifecycle.heartbeatFreshSeconds * 1000);
    const work = await managedRunnerWork(this.prisma, mapping.runnerId);
    const busy = !report || !workloadIdle(report) || report.draining || work.length > 0;
    const { sessionIds, ...stopping } = busy
      ? await this.busyWith(ownerId, actorId, mapping.runnerId, report)
      : { sessionIds: [], turns: [], backgroundJobs: 0 };
    if (busy && !interruptTurns) {
      throw new ConflictException({
        code: MANAGED_RUNNER_BUSY,
        message: 'This managed runner is busy, and updating it now would stop its work. It updates by itself once it is idle.',
        work,
        ...stopping,
      });
    }
    const waitsForIdle = busy && !this.managerOf(runtime, mapping).backend.stopInstance;
    const payload = {
      mappingId: mapping.id,
      runnerId: mapping.runnerId,
      interruptTurns: busy,
      waitsForIdle,
      running: update.running.sha,
      current: update.current.sha,
      // The turns it interrupts; on a backend that waits for idle instead, the ones it waits for.
      sessionIds,
      backgroundJobs: stopping.backgroundJobs,
    };
    const accepted = await withTransactionRetry(
      this.prisma,
      async (tx) => {
        const { count } = await tx.managedRunner.updateMany({
          where: {
            id: mapping.id,
            ownerId,
            managementState: 'READY',
            desiredState: 'RUNNING',
            generation: mapping.generation,
            updateRequestedAt: mapping.updateRequestedAt,
          },
          data: { updateRequestedAt: now, updateRequestedBy: actorId, updateInterruptTurns: busy, revision: { increment: 1 } },
        });
        if (count === 0) return false;
        await tx.activity.create({
          data: {
            actorId,
            type: MANAGED_RUNNER_UPDATE_NOW_ACTIVITY,
            payload: payload as unknown as Prisma.InputJsonValue,
            credentialKind: 'LOGIN',
            createdAt: now,
          },
        });
        return true;
      },
      loggedRetry(this.log, 'managedRunners.updateNow'),
    );
    if (!accepted) {
      const now = await this.owned(ownerId, actorId, runnerId, 'manage');
      if (ownerUpdatePending(now)) return this.status(ownerId, actorId, runnerId);
      throw this.revisionConflict(now);
    }
    this.log.log(
      `managed runner ${mapping.id}: its owner asked to update it now; `
        + (!busy ? 'idle, it is rolled onto the current image'
          : waitsForIdle ? `busy with ${payload.sessionIds.length} turn(s), and its backend cannot stop it: it is rolled once idle`
            : `interrupting ${payload.sessionIds.length} turn(s) and ${payload.backgroundJobs} background job(s), it is stopped and made again from the current image`),
    );
    runtime.worker.kick();
    return this.status(ownerId, actorId, runnerId);
  }

  /**
   * What a busy Update Now would stop: the turns running on the runner, oldest first, and its background jobs — the
   * instance's own count when its report is fresh, or else the shells the records show alive, whichever is more. A turn
   * of another member's private work is among `turns` as no more than one.
   */
  private async busyWith(
    ownerId: string, actorId: string, runnerId: string, report: StoredManagedWorkload | null,
  ): Promise<{ sessionIds: string[]; turns: ManagedRunnerBusyTurn[]; backgroundJobs: number }> {
    const running = await this.prisma.session.findMany({
      where: { assignedRunnerId: runnerId, ...turnStateFilter(['IN_FLIGHT']) },
      select: { id: true, title: true, startedAt: true },
      orderBy: [{ startedAt: 'asc' }, { id: 'asc' }],
    });
    const open = await this.prisma.session.findMany({
      where: { assignedRunnerId: runnerId, ...heldFilter() },
      select: { runningBgShells: true },
    });
    const recorded = open.reduce((sum, s) => sum + s.runningBgShells.length, 0);
    const sessionIds = running.map((s) => s.id);
    const hidden = await hiddenWork(this.prisma, viewerOf({ ownerId, actorId }), sessionIds);
    return {
      sessionIds,
      turns: running.map((s) => (hidden.has(s.id)
        ? { sessionId: '', title: "Another member's private session", startedAt: null }
        : { sessionId: s.id, title: s.title, startedAt: s.startedAt?.toISOString() ?? null })),
      backgroundJobs: Math.max(recorded, report?.backgroundJobs ?? 0),
    };
  }

  /**
   * An administrator's switch of a runner's data volume to the restored one under its name
   * (managed-runner-volume-switch.ts): the manager verifies it, and that the recorded one is no longer in use, and
   * records it in the recorded one's place with an audit row naming `actorId`. Found by the runner id the
   * administrator names, whoever owns it: an administrator acts on other accounts by design, and AdminRoleGuard
   * refuses everybody else before this is reached. A refused check is answered 409 (503 while the cluster cannot be
   * asked) with the check, its sentence and the operator's detail, and nothing is written.
   */
  async switchVolume(actorId: string, runnerId: string, dto: ManagedRunnerVolumeSwitchDto): Promise<ManagedRunnerVolumeSwitchAnswer> {
    const runtime = this.operable();
    const mapping = await this.prisma.managedRunner.findUnique({ where: { runnerId } });
    if (!mapping) throw new NotFoundException({ code: MANAGED_RUNNER_NOT_FOUND, message: 'No managed runner has this runner id.' });
    let outcome: ManagedVolumeSwitchOutcome;
    try {
      outcome = await this.managerOf(runtime, mapping).switchVolume({
        mappingId: mapping.id,
        actorId,
        revision: dto.revision,
        volumeUid: dto.volumeUid.toLowerCase(),
        confirmReplacement: dto.confirmReplacement === true,
        reason: dto.reason,
        idempotencyKey: dto.idempotencyKey,
      });
    } catch (error) {
      if (error instanceof ManagedVolumeSwitchRevisionMoved) throw this.revisionConflict({ revision: error.revision });
      if (error instanceof ManagedVolumeSwitchRefused) {
        const body = { code: MANAGED_RUNNER_VOLUME_SWITCH_REFUSED, check: error.check, message: VOLUME_SWITCH_CHECKS[error.check], detail: error.detail };
        throw error.check === 'BACKEND_UNAVAILABLE' ? new ServiceUnavailableException(body) : new ConflictException(body);
      }
      throw error;
    }
    // Asleep on the new volume: demand already waiting wakes it now.
    if (!outcome.replayed) runtime.worker.kick();
    const switched = outcome.mapping;
    return {
      runnerId: switched.runnerId,
      replayed: outcome.replayed,
      managementState: switched.managementState,
      desiredState: switched.desiredState,
      revision: switched.revision,
      generation: switched.generation,
      from: outcome.from,
      to: outcome.to,
      switchedAt: outcome.at?.toISOString() ?? null,
    };
  }

  /** Delete: authenticated and enabled, but performed by a later version of the manager. */
  async refuseUnsupported(ownerId: string, action: 'delete', actorId = ownerId, runnerId?: string): Promise<never> {
    this.operable();
    await this.refuseDisabledOwner(ownerId);
    await this.refuseUnstartedTeamPlan(ownerId);
    await this.owned(ownerId, actorId, runnerId, 'manage');
    throw new ConflictException({
      code: MANAGED_RUNNER_TRANSITION_REFUSED,
      message: `This Orbit server cannot ${action} a managed runner yet; nothing was changed.`,
    });
  }

  /** The manager of the mapping's own host: on several Docker hosts each drives only its location's mappings. */
  private managerOf(runtime: AvailableRuntime, mapping: Pick<ManagedRunner, 'backend' | 'clusterKey' | 'namespace'>): ManagedRunnerManager {
    return runtime.hosts?.find((host) => host.manager.owns(mapping))?.manager ?? runtime.manager;
  }

  /** The enabled runtime, or the refusal of a server that has none. Checked before anything is written. */
  private operable(): AvailableRuntime {
    if (!this.gate.enabled) throw managedRunnerDisabledError();
    if (!this.runtime?.available) throw new ServiceUnavailableException(managedRunnerUnavailableReason());
    return this.runtime;
  }

  /**
   * A disabled account's write, refused 403 ACCOUNT_DISABLED before anything is read of its mapping
   * or written. Read afresh from its row: JwtAuthGuard's view of the disabled accounts can be half a
   * minute old on another replica, and this answer must not be.
   */
  private async refuseDisabledOwner(ownerId: string): Promise<void> {
    if (await ownerAccountDisabled(this.prisma, ownerId)) throw new ForbiddenException(managedRunnerAccountDisabledReason());
  }

  private async refuseUnstartedTeamPlan(ownerId: string): Promise<void> {
    if (billingEnabled() && billingLimitsEnforced() && await ownerPlanNotStarted(this.prisma, ownerId)) {
      throw new ForbiddenException(managedRunnerPlanNotStartedReason(await planEndedFor(this.prisma, ownerId, 'PLAN_NOT_STARTED')));
    }
  }

  /** The caller's own mapping (or the Team Cloud Machine when `runnerId` is given, checked against team roles); seat machines and other accounts answer 404. */
  private async owned(ownerId: string, actorId: string, runnerId?: string, action: 'wake' | 'manage' = 'manage'): Promise<ManagedRunner> {
    if (runnerId) {
      const mapping = await this.prisma.managedRunner.findFirst({ where: { ownerId, runnerId, teamShared: true } });
      if (!mapping) throw new NotFoundException({ code: MANAGED_RUNNER_NOT_FOUND, message: 'No Team Cloud Machine has this runner id.' });
      await assertCanOperateTeamMachine(this.prisma, ownerId, actorId, action);
      return mapping;
    }
    const mapping = await this.prisma.managedRunner.findFirst({ where: theirMachine(ownerId, actorId) });
    if (!mapping) throw new NotFoundException({ code: MANAGED_RUNNER_NOT_FOUND, message: 'You have no managed runner.' });
    return mapping;
  }

  /**
   * An administrator's VM runner for an account that has no mapping yet (ManagedRunnerSizeAdminController.setVmShape):
   * the mapping a sign-in would make, with `vmShape` set before the manager first admits it, so its first start is a VM
   * start. Held to what a sign-in is: an enabled environment, an account not disabled, the eligibility rule. The manager
   * is woken to start it now. Answers the mapping made, or the one a concurrent sign-in made first, whatever its shape.
   */
  async createVmMapping(ownerId: string): Promise<ManagedRunner> {
    const runtime = this.operable();
    await this.refuseDisabledOwner(ownerId);
    const mapping = await this.createEligibleMapping(ownerId, `admin-vm-shape:${randomUUID()}`, runtime, ownerId, true);
    runtime.worker.kick();
    return mapping;
  }

  /** An explicit ensure's new mapping, after the decision that the owner may have one. */
  private async createEligibleMapping(ownerId: string, idempotencyKey: string, runtime: AvailableRuntime, actorId: string, vmShape = false): Promise<ManagedRunner> {
    if (!(await this.eligibility.eligible(ownerId))) throw new ForbiddenException(managedRunnerNotEligibleReason());
    return this.createMapping(ownerId, idempotencyKey, runtime, actorId, vmShape);
  }

  private revisionConflict(mapping: Pick<ManagedRunner, 'revision'>): ConflictException {
    return new ConflictException({
      code: MANAGED_RUNNER_REVISION_CONFLICT,
      message: 'The managed runner changed since it was read; read it again and decide again.',
      revision: mapping.revision,
    });
  }

  /**
   * The mapping and the runner row, in one retriable transaction. No workspace: the managed runner starts
   * with none, like any machine, and its first is made from the setup card
   * (docs/managed-runner-no-default-workspace.md). The runner row starts OFFLINE with a credential nobody holds: the manager issues the real one with the
   * bootstrap credential. The data volume's location and name are the run backend's, and so is the
   * mapping: only that backend's manager drives it. With several Docker channel hosts the backend is the
   * one placement chose (managed-runner-placement.ts), and the mapping stays on its location for good. A
   * concurrent request that loses the owner's unique key reads the winner. A member's of a team is made
   * with the team locked, for a seat that has none, and is theirs (team-machines.ts `takeSeat`).
   */
  private async createMapping(ownerId: string, idempotencyKey: string, runtime: AvailableRuntime, actorId = ownerId, vmShape = false): Promise<ManagedRunner> {
    const { profile } = runtime;
    const placed = await placeNewMapping(this.prisma, runtime);
    if (!placed) {
      this.log.error('managed runners: every Docker channel host is draining; no new runner can be placed');
      throw new ServiceUnavailableException(managedRunnerUnavailableReason());
    }
    const { backend } = placed;
    try {
      return await withTransactionRetry(
        this.prisma,
        async (tx) => {
          const seat = ownerId === actorId ? null : await takeSeat(tx, ownerId, actorId);
          if (seat?.theirs) return seat.theirs;
          const planTier: CloudMachineTier | null = seat
            ? 'TEAM_SEAT'
            : billingEnabled() && typeof tx.account?.findUnique === 'function'
              ? cloudMachineTierOf(await tx.account.findUnique({ where: { id: ownerId }, select: { kind: true, ...BILLED } }), null)
              : null;
          const runner = await tx.runner.create({
            data: {
              ownerId,
              name: MANAGED_RUNNER_NAME,
              ...(seat ? { displayName: seatMachineName(seat.seat, seat.memberName) } : {}),
              tokenHash: sha256(generateToken(32)),
              status: 'OFFLINE',
              // The profile's seed, at most what the runner's memory allows (managed-runner-concurrency.ts): a new
              // mapping has no explicit override yet, so its memory is its plan/role tier's or the profile's.
              maxConcurrent: clampManagedConcurrency(
                profile.runner.maxConcurrent,
                managedConcurrencyCeiling(runtime, { sizeCpuMillis: null, sizeMemoryMiB: null, planTier }),
              ),
              // Not the column's 10 GB default: with no floor set, a managed runner keeps a share of its volume free
              // (managed-runner-storage.ts).
              minFreeDiskMb: null,
            },
          });
          await recordForTeam(tx, ownerId, actorId, 'team.runner_registered', { runnerId: runner.id, name: runner.displayName || runner.name });
          return tx.managedRunner.create({
            data: {
              ownerId,
              ...(seat ? { seat: seat.seat, assignedToId: seat.assignedToId } : {}),
              runnerId: runner.id,
              backend: backend.name,
              clusterKey: backend.location.clusterKey,
              namespace: backend.location.namespace,
              pvcName: backend.names(runner.id).volume,
              resourceProfileId: profile.resourceProfileId,
              lastRequestKey: idempotencyKey,
              ...(vmShape ? { vmShape: true } : {}),
            },
          });
        },
        loggedRetry(this.log, 'managedRunners.createMapping'),
      );
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const winner = await this.prisma.managedRunner.findFirst({ where: theirMachine(ownerId, actorId) });
        if (winner) return winner;
      }
      throw error;
    }
  }

  /**
   * Creates a team's one shared Team Cloud Machine (`teamShared = true`, `seat = 0`, `assignedToId = null`) under the
   * team lock. Concurrent callers (such as `teamMade` racing `provisionTeams`) wait on the lock or lose P2002 and read
   * the winner with `created: false`.
   */
  private async createTeamMachine(
    accountId: string, idempotencyKey: string, runtime: AvailableRuntime, actorId: string,
  ): Promise<{ mapping: ManagedRunner | null; created: boolean }> {
    const { profile } = runtime;
    const placed = await placeNewMapping(this.prisma, runtime);
    if (!placed) {
      this.log.error('managed runners: every Docker channel host is draining; no new runner can be placed');
      throw new ServiceUnavailableException(managedRunnerUnavailableReason());
    }
    const { backend } = placed;
    try {
      return await withTransactionRetry(
        this.prisma,
        async (tx) => {
          const claim = await takeTeamMachine(tx, accountId, actorId);
          if (claim.existing) return { mapping: claim.existing, created: false };
          if (!claim.allowed) return { mapping: null, created: false };
          const runner = await tx.runner.create({
            data: {
              ownerId: accountId,
              name: MANAGED_RUNNER_NAME,
              displayName: TEAM_CLOUD_MACHINE_NAME,
              tokenHash: sha256(generateToken(32)),
              status: 'OFFLINE',
              maxConcurrent: clampManagedConcurrency(
                profile.runner.maxConcurrent,
                managedConcurrencyCeiling(runtime, { sizeCpuMillis: null, sizeMemoryMiB: null, teamShared: true, planTier: 'TEAM_SHARED' }),
              ),
              minFreeDiskMb: null,
            },
          });
          await recordForTeam(tx, accountId, actorId, 'team.runner_registered', { runnerId: runner.id, name: TEAM_CLOUD_MACHINE_NAME });
          const mapping = await tx.managedRunner.create({
            data: {
              ownerId: accountId,
              seat: 0,
              teamShared: true,
              customName: false,
              assignedToId: null,
              runnerId: runner.id,
              backend: backend.name,
              clusterKey: backend.location.clusterKey,
              namespace: backend.location.namespace,
              pvcName: backend.names(runner.id).volume,
              resourceProfileId: profile.resourceProfileId,
              lastRequestKey: idempotencyKey,
            },
          });
          return { mapping, created: true };
        },
        loggedRetry(this.log, 'managedRunners.createTeamMachine'),
      );
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const winner = await this.prisma.managedRunner.findFirst({ where: { ownerId: accountId, teamShared: true } });
        if (winner) return { mapping: winner, created: false };
      }
      throw error;
    }
  }
}
