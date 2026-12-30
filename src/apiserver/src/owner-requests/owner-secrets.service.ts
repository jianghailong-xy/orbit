import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import {
  isValidServiceSecretName,
  sealServiceSecret,
  serviceSecretAad,
  serviceSecretStoreAvailable,
} from '../managed-runners/service-secret-crypto';
import { componentsOf, refuseNameClash } from '../managed-runners/service-components';
import { targetRelease, WEB_COMPONENT } from '../managed-runners/service-folders';
import { refuseTooManySecrets } from '../managed-runners/service-lifecycle';
import { PrismaService } from '../prisma/prisma.service';
import { WORK_PEOPLE } from '../auth/work-people';
import { visibleUnderSql } from '../auth/work-places';
import { readerOf, viewerFrom, type WorkReader } from '../auth/work-visibility';
import { RealtimeService } from '../realtime/realtime.service';
import { onlyPersonOf, runnerAccountsSql, runnerRefusal, runnersIn, runnerWorksForSql } from '../runners/added-runner';
import { runnerIsOnline, runnerPresenceSql } from '../runners/runner-presence';
import { translationInto } from '../sessions/card-translation';
import { translationLanguages, type TranslationLanguages } from '../sessions/turn-translation';
import { WatchDeliveryService } from '../watches/watch-delivery.service';
import {
  OWNER_SECRET_MAX_DAYS,
  OWNER_REQUEST_NOT_PENDING,
  secretKeysOf,
  secretKeyTarget,
  type OwnerRequestSecretKey,
  type StoredOwnerRequestSecretSpec,
} from './owner-request';
import { enqueueResolutions } from './owner-request-endings';
import { filedBySession } from './owner-request-origin';
import {
  SECRET_STORE_UNAVAILABLE,
  grantAad,
  openOwnerSecret,
  ownerSecretStoreAvailable,
  savedSecretAad,
  sealOwnerSecret,
} from './owner-secret-crypto';
import { recordForTeam } from '../accounts/team-audit';

/**
 * Owner-entered secrets delivered to one runner (design docs/design/owner-request-secrets.md, migration 0506).
 *
 * A grant is PENDING_DELIVERY from the owner's submit until the named runner acknowledges it, then ACTIVE until its
 * scope ends, then REMOVING (ciphertext already gone) until the runner confirms, then REMOVED. Whether a grant's scope
 * is still live is ONE SQL predicate (`LIVE`, §6.2), read by the heartbeat, the fetch and the sweep — no hook on the
 * many doors that can end a task or a session.
 *
 * Nothing here logs, returns or stores a value outside `value_enc`; the only plaintext leaves through `fetch`, to the
 * runner the grant names.
 */

/** The runner capability that says it can hold a secret (runner-go transport.go). */
export const OWNER_SECRET_CAPABILITY = 'owner-secret/v1';

export const SECRET_RUNNER_UNSUPPORTED = 'SECRET_RUNNER_UNSUPPORTED';
export const SECRET_ALREADY_DELIVERED = 'SECRET_ALREADY_DELIVERED';
export const SECRET_OWNER_CHANNEL_ONLY = 'SECRET_OWNER_CHANNEL_ONLY';

/** A value shorter than this could not be scrubbed without mangling ordinary text (§4.2). */
export const OWNER_SECRET_MIN_BYTES = 8;
export const OWNER_SECRET_MAX_BYTES = 16 * 1024;

const SWEEP_TICK_MS = 30_000;

export type GrantEndReason =
  | 'TASK_ENDED' | 'SESSION_ENDED' | 'EXPIRED' | 'WITHDRAWN' | 'REVOKED' | 'MOVED' | 'RUNNER_DELETED'
  | 'KEY_UNREADABLE' | 'DELIVERY_FAILED';

/**
 * Grant `g` as the runner that asks holds it: the one it names, and one that works for the account it asks in. The grant
 * itself may be of any account the runner works for (runners/added-runner.ts).
 */
const onRunner = (runner: { id: string; ownerId: string }, grantId: string) => Prisma.sql`
  g."id" = ${grantId}::uuid AND g."runner_id" = ${runner.id}::uuid
  AND ${runner.ownerId}::uuid IN ${runnerAccountsSql(Prisma.sql`g."runner_id"`)}`;

/**
 * Is grant `g` still allowed to exist (§6.1)? Its runner still exists and works for its session (a member may take
 * their own back from a team or close it to the others, docs/team-design.md §6.1), it has not passed its expiry, its
 * session is not deleted and still on that runner; task scope: the task has not ended; session scope: the session is not
 * completed or archived. A grant not yet delivered also needs its request still PENDING and not past its deadline.
 */
const LIVE = Prisma.sql`
  g."runner_id" IS NOT NULL
  AND g."expires_at" > now()
  AND EXISTS (
    SELECT 1 FROM "session" s
     WHERE s."id" = g."session_id" AND s."deleted_at" IS NULL
       AND ${runnerWorksForSql(Prisma.sql`g."runner_id"`, 's')}
       AND (s."assigned_runner_id" IS NULL OR s."assigned_runner_id" = g."runner_id")
       AND (g."task_id" IS NOT NULL OR (s."completed_at" IS NULL AND s."archived_at" IS NULL)))
  AND (g."task_id" IS NULL OR EXISTS (
    SELECT 1 FROM "task" t WHERE t."id" = g."task_id" AND t."status"::text NOT IN ('DONE', 'CANCELLED', 'FAILED')
      AND COALESCE((SELECT p."lifecycle_epoch" FROM "task_progress" p WHERE p."task_id" = t."id"), 0) = COALESCE(g."task_epoch", 0)))
  AND (g."state" <> 'PENDING_DELIVERY' OR EXISTS (
    SELECT 1 FROM "owner_request" r
     WHERE r."id" = g."request_id" AND r."state" = 'PENDING' AND (r."expires_at" IS NULL OR r."expires_at" > now())))`;

/** Why a grant `LIVE` refuses ended, in the order §6.1 lists the triggers. */
const END_REASON = Prisma.sql`
  CASE
    WHEN g."runner_id" IS NULL THEN 'RUNNER_DELETED'
    WHEN EXISTS (
      SELECT 1 FROM "session" s
       WHERE s."id" = g."session_id" AND NOT ${runnerWorksForSql(Prisma.sql`g."runner_id"`, 's')})
      THEN 'REVOKED'
    WHEN g."expires_at" <= now() THEN 'EXPIRED'
    WHEN g."task_id" IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM "task" t WHERE t."id" = g."task_id" AND t."status"::text NOT IN ('DONE', 'CANCELLED', 'FAILED')
      AND COALESCE((SELECT p."lifecycle_epoch" FROM "task_progress" p WHERE p."task_id" = t."id"), 0) = COALESCE(g."task_epoch", 0))
      THEN 'TASK_ENDED'
    WHEN EXISTS (
      SELECT 1 FROM "session" s
       WHERE s."id" = g."session_id" AND s."deleted_at" IS NULL
         AND s."assigned_runner_id" IS NOT NULL AND s."assigned_runner_id" <> g."runner_id")
      THEN 'MOVED'
    WHEN g."state" = 'PENDING_DELIVERY' AND EXISTS (
      SELECT 1 FROM "owner_request" r WHERE r."id" = g."request_id" AND r."state" = 'EXPIRED')
      THEN 'EXPIRED'
    WHEN g."state" = 'PENDING_DELIVERY' AND EXISTS (
      SELECT 1 FROM "owner_request" r WHERE r."id" = g."request_id" AND r."state" = 'WITHDRAWN')
      THEN 'WITHDRAWN'
    WHEN g."state" = 'PENDING_DELIVERY' AND EXISTS (
      SELECT 1 FROM "owner_request" r WHERE r."id" = g."request_id" AND r."state" <> 'PENDING')
      THEN 'REVOKED'
    WHEN g."state" = 'PENDING_DELIVERY' AND EXISTS (
      SELECT 1 FROM "owner_request" r WHERE r."id" = g."request_id" AND r."expires_at" <= now())
      THEN 'EXPIRED'
    ELSE 'SESSION_ENDED'
  END`;

/** A grant whose copy may still be on its runner: the Saved list counts these as a saved secret's live copies. */
const LIVE_COPY_STATES = ['PENDING_DELIVERY', 'ACTIVE', 'REMOVING'] as const;

const RUNNER_DELETED_NOTE = 'Removal unconfirmed: the runner was deleted before it could confirm.';

/** What the owner's card reads of a grant: never the value, its length, or anything derived from it. */
export interface OwnerSecretGrantView {
  state: string;
  endReason: string | null;
  exposure: string;
  expiresAt: Date;
  deliveredAt: Date | null;
  removedAt: Date | null;
  removalNote: string | null;
  runnerOnline: boolean;
  runnerLastSeenAt: Date | null;
  /** Whether the grant ends with a task (TASK_ENDED) rather than with its session (§6.1). Not the task's id. */
  taskScoped: boolean;
  /** How many keys the owner entered on this request: one grant per key, which move together. */
  keyCount: number;
  /** A request asking for several keys whose delivery failed: the env var or path of the key that failed. */
  failedKey: string | null;
}

/** The note on a key of a multi-key request that was not delivered because another of its keys failed. */
export const SIBLING_NOT_DELIVERED_NOTE = 'Not delivered: another key of this request did not reach the runner.';

/** A runner's DELIVERED ack of one key of a multi-key request whose other keys it has not all acknowledged yet. */
export const SECRET_GRANT_WAITING = 'SECRET_GRANT_WAITING';

export interface SecretSubmission {
  value?: string;
  saveAs?: string;
  savedSecretId?: string;
  /** A request asking for several keys: one entry per key, each naming the key as filed. */
  keys?: SecretKeySubmission[];
}

/** One key's entry in a multi-key submit. */
export interface SecretKeySubmission {
  name?: string;
  value?: string;
  saveAs?: string;
  savedSecretId?: string;
}

/** A single-key submit (`{ value }` or `{ savedSecretId }`) on a request that asks for several keys: an older client. */
export const SECRET_KEYS_REQUIRED = 'SECRET_KEYS_REQUIRED';

/**
 * Which entry answers each key of the request: `order[keyIndex]` is the entry's index. Every key needs exactly one entry,
 * named as filed; a single-key request also takes the single-key form, and a `keys` entry with no name.
 */
function keysInOrder(keys: OwnerRequestSecretKey[], entries: SecretKeySubmission[], multi: boolean): number[] {
  if (keys.length === 0) throw new ConflictException('this request names no key; the agent has to file it again');
  if (!multi) {
    if (keys.length > 1) {
      throw new BadRequestException({
        code: SECRET_KEYS_REQUIRED,
        message: `This request asks for ${keys.length} keys; update Orbit to answer it, or answer it on the web.`,
      });
    }
    return [0];
  }
  if (keys.length === 1 && entries.length === 1 && (!entries[0].name || entries[0].name === keys[0].name)) return [0];
  const order: number[] = [];
  entries.forEach((entry, at) => {
    const index = keys.findIndex((key) => key.name === entry.name);
    if (index < 0) throw new BadRequestException(`keys names “${entry.name ?? ''}”, which this request does not ask for`);
    if (order[index] !== undefined) throw new BadRequestException(`keys names “${entry.name}” twice`);
    order[index] = at;
  });
  const missing = keys.filter((_, index) => order[index] === undefined).map((key) => key.name);
  if (missing.length > 0) {
    throw new BadRequestException(`this request asks for ${keys.length} keys; send one for each (missing: ${missing.join(', ')})`);
  }
  return order;
}

/** A value the owner typed, checked before it is sealed. The message never quotes it. */
export function ownerSecretValueError(value: unknown): string | undefined {
  if (typeof value !== 'string') return 'value is required';
  const bytes = Buffer.byteLength(value, 'utf8');
  if (bytes < OWNER_SECRET_MIN_BYTES) return `the key must be at least ${OWNER_SECRET_MIN_BYTES} bytes`;
  if (bytes > OWNER_SECRET_MAX_BYTES) return `the key may be at most ${OWNER_SECRET_MAX_BYTES} bytes`;
  if (value.includes('\0')) return 'the key may not contain a NUL byte';
  return undefined;
}

const REVOKED_GRANT = { runnerId: true, runnerName: true, name: true } as const satisfies Prisma.OwnerRequestSecretSelect;

/** One row for the keys taken back together: they were given on one card. */
async function recordRevoked(
  tx: Prisma.TransactionClient, ownerId: string, actorId: string, requestId: string,
  grants: ReadonlyArray<{ runnerName: string | null; name: string | null }>,
): Promise<void> {
  if (grants.length === 0) return;
  await recordForTeam(tx, ownerId, actorId, 'team.secret_revoked', {
    cardId: requestId, runner: grants[0].runnerName, keys: grants.map((grant) => grant.name ?? 'a file'),
  });
}

@Injectable()
export class OwnerSecretsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OwnerSecretsService.name);
  private timer?: ReturnType<typeof setInterval>;

  constructor(
    private readonly prisma: PrismaService,
    /** Marks a runner changed after a commit, so its next link beat reconciles in full; then hints it. */
    @Optional() private readonly realtime?: RealtimeService,
    @Optional() private readonly delivery?: WatchDeliveryService,
  ) {}

  onModuleInit(): void {
    this.timer = setInterval(() => {
      void this.sweep().catch((e) => this.logger.error(`secret grant sweep failed: ${(e as Error).message}`));
    }, SWEEP_TICK_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  // ─── Filing ────────────────────────────────────────────────────────────────────────────────

  /**
   * The runner a SECRET request filed by this session goes to (§4.1): the session's own, never the caller's choice.
   * A `claimed` runner id is accepted only when it is that one. Refused when the store has no key, the runner cannot hold
   * a secret, or it is a member's own that does not work for this session (runners/added-runner.ts).
   */
  async runnerForFiling(ownerId: string, sessionId: string, claimed: string | undefined): Promise<string> {
    if (!ownerSecretStoreAvailable()) {
      throw new ConflictException({
        code: SECRET_STORE_UNAVAILABLE,
        message: 'this Orbit server has no PROVIDER_SECRET_KEY, so it cannot keep a secret; ask the owner another way',
      });
    }
    const session = await this.prisma.session.findFirst({
      where: { id: sessionId, ownerId, deletedAt: null },
      select: { assignedRunnerId: true, ...WORK_PEOPLE },
    });
    const runnerId = session?.assignedRunnerId;
    if (!runnerId) throw new BadRequestException('this session runs on no runner, so a secret has nowhere to go');
    if (claimed && claimed !== runnerId) {
      throw new BadRequestException('secretSpec.runnerId must be omitted: a secret goes to the runner this session runs on');
    }
    const refused = await runnerRefusal(this.prisma, runnerId, ownerId, onlyPersonOf(session));
    if (refused) throw refused;
    const runner = await this.prisma.runner.findFirst({
      where: { id: runnerId, ...runnersIn(ownerId) },
      select: { capabilities: true },
    });
    if (!runner?.capabilities.some((c) => c.toLowerCase() === OWNER_SECRET_CAPABILITY)) {
      throw new ConflictException({
        code: SECRET_RUNNER_UNSUPPORTED,
        message: 'the runner this session runs on cannot receive secrets (it does not declare owner-secret/v1; '
          + 'Windows runners never do, others need a newer runner)',
      });
    }
    return runnerId;
  }

  // ─── The owner's doors ──────────────────────────────────────────────────────────────────────

  /**
   * The owner enters the value (§4.2 step 1). In one transaction holding the request's row lock: it is a PENDING
   * SECRET request, its session is still on the runner the card names, that runner works for it (a member may have closed
   * or taken back their own since the card was filed), and no grant of it was delivered yet. A grant
   * waiting for delivery is replaced (a typo fix) by one with a new id, so a runner that fetched the old one is told
   * 404 when it acknowledges and drops it.
   *
   * A request asking for several keys (board docs/mocks/owner-request-multi-secret) takes them all in one submit,
   * `keys`, one entry per key it asks for, and makes one grant per key in the same transaction: all of them or, on any
   * refusal, none.
   */
  async submit(ownerId: string, requestId: string, given: SecretSubmission, actorId = ownerId): Promise<void> {
    if (!ownerSecretStoreAvailable()) {
      throw new ConflictException({ code: SECRET_STORE_UNAVAILABLE, message: 'this Orbit server cannot keep a secret' });
    }
    const multi = given.keys !== undefined;
    if (multi && (given.value !== undefined || given.saveAs !== undefined || given.savedSecretId !== undefined)) {
      throw new BadRequestException('send keys, one entry per key; value, saveAs and savedSecretId are for a single-key request');
    }
    const entries: SecretKeySubmission[] = multi ? given.keys! : [given];
    if (entries.length === 0) throw new BadRequestException('keys needs an entry for each key the request asks for');
    const labels = entries.map((entry) => entry.saveAs?.trim()).filter((label): label is string => Boolean(label));
    if (new Set(labels).size !== labels.length) {
      throw new BadRequestException('each key is saved under a label of its own');
    }
    // Each value, checked or read from the saved secret, before anything is locked. A message never quotes a value.
    const resolved = await Promise.all(entries.map(async (entry) => {
      const named = multi && entry.name ? `${entry.name}: ` : '';
      try {
        return await this.submittedValue(ownerId, entry);
      } catch (error) {
        if (named && error instanceof BadRequestException) throw new BadRequestException(`${named}${error.message}`);
        throw error;
      }
    }));

    let runnerId = '';
    let serviceSessionId: string | null = null;
    await withTransactionRetry(this.prisma, async (tx) => {
      const [request] = await tx.$queryRaw<Array<{ kind: string; state: string; expires_at: Date | null; asked_by_session_id: string; secret_spec: unknown }>>`
        SELECT "kind", "state", "expires_at", "asked_by_session_id", "secret_spec"
          FROM "owner_request" WHERE "id" = ${requestId}::uuid AND "owner_id" = ${ownerId}::uuid FOR UPDATE`;
      if (!request) throw new NotFoundException('owner request not found');
      if (request.kind !== 'SECRET') throw new BadRequestException('only a SECRET request takes a key');
      if (request.state !== 'PENDING' || (request.expires_at && request.expires_at.getTime() <= Date.now())) {
        throw new ConflictException({
          code: OWNER_REQUEST_NOT_PENDING,
          state: request.state,
          message: `this request is ${request.state === 'PENDING' ? 'past its deadline' : request.state}; nothing was stored`,
        });
      }
      const spec = (request.secret_spec ?? {}) as Partial<StoredOwnerRequestSecretSpec>;
      const keys = secretKeysOf(request.secret_spec);
      // Which key each entry is: a single-key request's one entry is its one key, by name or not.
      const order = keysInOrder(keys, entries, multi);

      if (spec.serviceId && !spec.runnerId) {
        if (!serviceSecretStoreAvailable()) {
          throw new ConflictException({ code: SECRET_STORE_UNAVAILABLE, message: 'this Orbit server cannot keep a service secret' });
        }
        const service = await tx.managedService.findFirst({
          where: { id: spec.serviceId, accountId: ownerId, deletedAt: null, state: { not: 'DELETED' } },
        });
        if (!service) {
          throw new NotFoundException('hosted service not found');
        }
        const now = new Date();
        const component = spec.component ?? WEB_COMPONENT;
        const components = componentsOf(await targetRelease(tx, service), service);
        const receiver = components.find(({ name }) => name === component);
        const storedNames: string[] = [];
        for (const [keyIndex, key] of keys.entries()) {
          const at = order[keyIndex];
          const secretName = key.envVar ?? key.name;
          if (!isValidServiceSecretName(secretName)) {
            throw new BadRequestException('a requested service secret name is invalid');
          }
          // The app may have changed since the card was filed.
          if (receiver) refuseNameClash(receiver, components, [secretName]);
          const { value, savedSecretId } = resolved[at];
          const saveAs = entries[at].saveAs?.trim();
          if (savedSecretId) {
            const used = await tx.accountSecret.updateMany({ where: { id: savedSecretId, ownerId }, data: { lastUsedAt: now } });
            if (used.count === 0) throw new NotFoundException('saved secret not found');
          }
          const existingSecret = await tx.managedServiceSecret.findUnique({
            where: { serviceId_component_name: { serviceId: service.id, component, name: secretName } },
            select: { id: true },
          });
          const others = await tx.managedServiceSecret.findMany({
            where: { serviceId: service.id, NOT: { component, name: secretName } }, select: { valueEnc: true },
          });
          refuseTooManySecrets(others, value);
          const secretId = existingSecret?.id ?? randomUUID();
          const valueEnc = sealServiceSecret(value, serviceSecretAad(secretId, service.id, ownerId));
          if (existingSecret) {
            await tx.managedServiceSecret.update({ where: { id: secretId }, data: { valueEnc, ownerId }, select: { id: true } });
          } else {
            await tx.managedServiceSecret.create({
              data: { id: secretId, serviceId: service.id, ownerId, component, name: secretName, valueEnc },
              select: { id: true },
            });
          }
          if (saveAs) await this.saveInTx(tx, ownerId, saveAs, value, actorId);
          storedNames.push(secretName);
        }
        await tx.ownerRequest.update({
          where: { id: requestId },
          data: {
            state: 'DONE',
            resolvedAt: now,
            resolvedByUserId: actorId,
            answer: { serviceId: service.id, component, names: storedNames } as Prisma.InputJsonValue,
          },
        });
        await enqueueResolutions(tx, [requestId]);
        serviceSessionId = request.asked_by_session_id;
        return;
      }

      if (!spec.runnerId) throw new ConflictException('this request names no runner; the agent has to file it again');
      const session = await tx.session.findFirst({
        where: { id: request.asked_by_session_id, ownerId, deletedAt: null },
        select: { assignedRunnerId: true, taskId: true, ...WORK_PEOPLE },
      });
      if (!session || session.assignedRunnerId !== spec.runnerId) {
        throw new ConflictException({
          code: 'SECRET_SESSION_MOVED',
          message: 'the session that asked is no longer on the runner this card names; nothing was stored',
        });
      }
      const refused = await runnerRefusal(tx, spec.runnerId, ownerId, onlyPersonOf(session));
      if (refused) throw refused;
      const existing = await tx.ownerRequestSecret.findMany({ where: { requestId }, select: { state: true } });
      if (existing.some((grant) => grant.state === 'REMOVING')) {
        throw new ConflictException({
          code: SECRET_ALREADY_DELIVERED,
          message: keys.length > 1
            ? 'the earlier keys are still being removed from the runner; enter them again once the runner confirms they are gone'
            : 'the earlier key is still being removed from the runner; enter one again once the runner confirms it is gone',
        });
      }
      if (existing.some((grant) => grant.state !== 'PENDING_DELIVERY' && grant.state !== 'REMOVED')) {
        throw new ConflictException({
          code: SECRET_ALREADY_DELIVERED,
          message: keys.length > 1
            ? 'the keys were already delivered for this request; revoke them on the card and let the agent ask again'
            : 'a key was already delivered for this request; revoke it on the card and let the agent ask again',
        });
      }
      if (existing.length > 0) await tx.ownerRequestSecret.deleteMany({ where: { requestId } });
      const now = new Date();
      // The runner's name now, so a copy left on a runner deleted later is still named.
      const runner = await tx.runner.findFirst({ where: { id: spec.runnerId, ...runnersIn(ownerId) }, select: { name: true } });
      // The task's epoch now: reopening the task later starts a new one, which the grant does not live into (§6.1).
      const taskEpoch = session.taskId
        ? (await tx.taskProgress.findUnique({ where: { taskId: session.taskId }, select: { lifecycleEpoch: true } }))?.lifecycleEpoch ?? 0
        : null;
      const expiresAt = new Date(now.getTime() + OWNER_SECRET_MAX_DAYS * 24 * 60 * 60 * 1000);
      for (const [keyIndex, key] of keys.entries()) {
        const at = order[keyIndex];
        const { value, savedSecretId } = resolved[at];
        const saveAs = entries[at].saveAs?.trim();
        if (savedSecretId) {
          // Under the saved secret's row lock, as its delete takes it: a saved secret deleted since it was read makes no
          // grant, and one deleted after this commits sees this grant among its live copies.
          const used = await tx.accountSecret.updateMany({ where: { id: savedSecretId, ownerId }, data: { lastUsedAt: now } });
          if (used.count === 0) throw new NotFoundException('saved secret not found');
        }
        const [{ id }] = await tx.$queryRaw<Array<{ id: string }>>`SELECT gen_random_uuid()::text AS id`;
        await tx.ownerRequestSecret.create({
          data: {
            id,
            ownerId,
            requestId,
            keyIndex,
            runnerId: spec.runnerId,
            sessionId: request.asked_by_session_id,
            taskId: session.taskId,
            taskEpoch,
            name: key.envVar ?? null,
            exposure: key.envVar ? 'ENV' : 'FILE',
            filePath: key.envVar ? null : (key.filePath ?? null),
            valueEnc: sealOwnerSecret(value, grantAad(id, ownerId, spec.runnerId)),
            state: 'PENDING_DELIVERY',
            expiresAt,
            savedSecretId: savedSecretId ?? null,
            enteredById: actorId,
            runnerName: runner?.name ?? null,
          },
          select: { id: true },
        });
        if (saveAs) await this.saveInTx(tx, ownerId, saveAs, value, actorId);
      }
      await recordForTeam(tx, ownerId, actorId, 'team.card_allowed', {
        card: 'SECRET', cardId: requestId, name: runner?.name, keys: keys.map((key) => key.envVar ?? 'a file'),
      });
      runnerId = spec.runnerId;
    }, loggedRetry(this.logger, 'ownerSecrets.submit'));
    if (serviceSessionId) {
      this.delivery?.kick();
      this.realtime?.publishOwnerSignalChanged(ownerId, [serviceSessionId]);
    } else if (runnerId) {
      this.realtime?.markRunnerChanged(runnerId);
    }
  }

  /** One entry's value: as typed (checked), or read from the saved secret it names. Never quoted in a refusal. */
  private async submittedValue(ownerId: string, given: SecretSubmission): Promise<{ value: string; savedSecretId?: string }> {
    const usesSaved = given.savedSecretId !== undefined;
    if (usesSaved && (given.value !== undefined || given.saveAs !== undefined)) {
      throw new BadRequestException('send either a value (optionally with saveAs) or savedSecretId, not both');
    }
    if (usesSaved) {
      const saved = await this.prisma.accountSecret.findFirst({
        where: { id: given.savedSecretId, ownerId },
        select: { id: true, valueEnc: true },
      });
      if (!saved) throw new NotFoundException('saved secret not found');
      try {
        return { value: openOwnerSecret(saved.valueEnc, savedSecretAad(saved.id, ownerId)), savedSecretId: saved.id };
      } catch {
        throw new ConflictException({
          code: 'KEY_UNREADABLE',
          message: 'this saved secret can no longer be read (the server key changed); replace or delete it',
        });
      }
    }
    const invalid = ownerSecretValueError(given.value);
    if (invalid) throw new BadRequestException(invalid);
    const saveAs = given.saveAs?.trim();
    if (given.saveAs !== undefined && (!saveAs || saveAs.length > 100)) {
      throw new BadRequestException('saveAs is a label of 1 to 100 characters');
    }
    return { value: given.value as string };
  }

  /** The owner takes back a key that has not been delivered yet: the ciphertext goes, the card returns to its input. */
  async cancel(ownerId: string, requestId: string, actorId = ownerId): Promise<void> {
    // Fetched but not acknowledged: the runner may hold a copy, so REMOVING until it confirms (§2); else REMOVED.
    const ended = await withTransactionRetry(this.prisma, async (tx) => {
      const fetched = await tx.ownerRequestSecret.updateManyAndReturn({
        where: { requestId, ownerId, state: 'PENDING_DELIVERY', fetchedAt: { not: null } },
        data: { state: 'REMOVING', endReason: 'REVOKED', valueEnc: null },
        select: REVOKED_GRANT,
      });
      const unfetched = await tx.ownerRequestSecret.updateManyAndReturn({
        where: { requestId, ownerId, state: 'PENDING_DELIVERY', fetchedAt: null },
        data: { state: 'REMOVED', endReason: 'REVOKED', valueEnc: null, removedAt: new Date() },
        select: REVOKED_GRANT,
      });
      const grants = [...fetched, ...unfetched];
      await recordRevoked(tx, ownerId, actorId, requestId, grants);
      return grants;
    }, loggedRetry(this.logger, 'ownerSecrets.cancel'));
    if (ended.length === 0) await this.requireRequest(ownerId, requestId, 'no key is waiting for delivery on this request');
    // A runner that fetched it before the cancel is told by its next reconcile, and by a 404 on its ack.
    if (ended[0]?.runnerId) this.realtime?.markRunnerChanged(ended[0].runnerId);
  }

  /** The owner's Revoke on a delivered key (§6.1): REMOVING at once, the runner removes it on its next heartbeat. */
  async revoke(ownerId: string, requestId: string, actorId = ownerId): Promise<void> {
    // Every key of the request together: they were delivered together and are removed together.
    const grants = await this.prisma.ownerRequestSecret.findMany({
      where: { requestId, ownerId },
      select: { state: true, runnerId: true },
    });
    const grant = grants[0];
    if (!grant) await this.requireRequest(ownerId, requestId, 'no key was delivered on this request');
    if (grants.some((g) => g.state === 'PENDING_DELIVERY')) return this.cancel(ownerId, requestId, actorId);
    const ended = await withTransactionRetry(this.prisma, async (tx) => {
      const taken = await tx.ownerRequestSecret.updateManyAndReturn({
        where: { requestId, ownerId, state: 'ACTIVE' },
        data: { state: 'REMOVING', endReason: 'REVOKED', valueEnc: null },
        select: REVOKED_GRANT,
      });
      await recordRevoked(tx, ownerId, actorId, requestId, taken);
      return taken;
    }, loggedRetry(this.logger, 'ownerSecrets.revoke'));
    if (ended.length === 0) throw new ConflictException('this key is already being removed or was removed');
    if (grant?.runnerId) this.realtime?.markRunnerChanged(grant.runnerId);
  }

  private async requireRequest(ownerId: string, requestId: string, conflict: string): Promise<never> {
    const request = await this.prisma.ownerRequest.count({ where: { id: requestId, ownerId } });
    if (request === 0) throw new NotFoundException('owner request not found');
    throw new ConflictException(conflict);
  }

  /**
   * The card's view of each request's grant, by request id. A request asking for several keys has a grant per key, and
   * they move together; its view is the one that says the most about what the card can do next — a key still being
   * removed, then one on its way, then the delivered ones, then the ended ones, the key whose delivery failed first.
   */
  async grantViews(ownerId: string, requestIds: string[]): Promise<Map<string, OwnerSecretGrantView>> {
    const views = new Map<string, OwnerSecretGrantView>();
    if (requestIds.length === 0) return views;
    const grants = await this.prisma.ownerRequestSecret.findMany({
      where: { ownerId, requestId: { in: requestIds } },
      orderBy: [{ requestId: 'asc' }, { keyIndex: 'asc' }],
      select: {
        requestId: true, runnerId: true, state: true, endReason: true, exposure: true, expiresAt: true,
        deliveredAt: true, removedAt: true, removalNote: true, taskId: true, name: true, filePath: true,
      },
    });
    const runnerIds = [...new Set(grants.map((g) => g.runnerId).filter((id): id is string => Boolean(id)))];
    const runners = runnerIds.length === 0 ? [] : await this.prisma.runner.findMany({
      where: { id: { in: runnerIds }, ...runnersIn(ownerId) },
      select: { id: true, status: true, lastHeartbeatAt: true },
    });
    const byId = new Map(runners.map((r) => [r.id, r]));
    const byRequest = new Map<string, typeof grants>();
    for (const g of grants) byRequest.set(g.requestId, [...(byRequest.get(g.requestId) ?? []), g]);
    const failedOwn = (g: (typeof grants)[number]) =>
      g.endReason === 'DELIVERY_FAILED' && g.removalNote !== SIBLING_NOT_DELIVERED_NOTE;
    const rank = (g: (typeof grants)[number]): number =>
      ({ REMOVING: 0, PENDING_DELIVERY: 1, ACTIVE: 2 } as Record<string, number>)[g.state] ?? (failedOwn(g) ? 3 : 4);
    for (const [requestId, mine] of byRequest) {
      const g = [...mine].sort((x, y) => rank(x) - rank(y))[0];
      const runner = g.runnerId ? byId.get(g.runnerId) : undefined;
      const failed = mine.length > 1 ? mine.find(failedOwn) : undefined;
      views.set(requestId, {
        state: g.state,
        endReason: g.endReason,
        exposure: g.exposure,
        expiresAt: g.expiresAt,
        deliveredAt: g.deliveredAt,
        removedAt: g.removedAt,
        // A sibling's own note says only that another key failed: the card reads the failed key's reason.
        removalNote: failed && g.removalNote === SIBLING_NOT_DELIVERED_NOTE ? failed.removalNote : g.removalNote,
        runnerOnline: runner?.status === 'ONLINE',
        runnerLastSeenAt: runner?.lastHeartbeatAt ?? null,
        taskScoped: g.taskId !== null,
        keyCount: mine.length,
        failedKey: failed ? secretKeyTarget({ envVar: failed.name ?? undefined, filePath: failed.filePath ?? undefined }) : null,
      });
    }
    return views;
  }

  // ─── Saved account secrets (§3.4): write-only ───────────────────────────────────────────────

  /**
   * Each saved secret's label, dates, and its live copies: grants made from it by "Use saved" that may still be on a
   * machine (PENDING_DELIVERY, ACTIVE or REMOVING), with the names of the runners they are on.
   */
  async listSaved(ownerId: string) {
    const saved = await this.prisma.accountSecret.findMany({
      where: { ownerId },
      orderBy: { label: 'asc' },
      select: { id: true, label: true, createdAt: true, updatedAt: true, lastUsedAt: true },
    });
    const copies = saved.length === 0 ? [] : await this.prisma.ownerRequestSecret.findMany({
      where: { ownerId, savedSecretId: { in: saved.map((s) => s.id) }, state: { in: [...LIVE_COPY_STATES] } },
      select: { savedSecretId: true, runnerName: true },
    });
    const secrets = saved.map((s) => {
      const mine = copies.filter((c) => c.savedSecretId === s.id);
      const runnerNames = [...new Set(mine.map((c) => c.runnerName).filter((n): n is string => Boolean(n)))].sort();
      return { ...s, liveCopies: { count: mine.length, runnerNames } };
    });
    return { secrets };
  }

  /** The owner's Add on the Secrets page: a saved secret made without a card. A label already taken is 409. */
  async createSaved(ownerId: string, label: unknown, value: unknown, actorId = ownerId) {
    const invalid = ownerSecretValueError(value);
    if (invalid) throw new BadRequestException(invalid);
    const trimmed = typeof label === 'string' ? label.trim() : '';
    if (!trimmed || trimmed.length > 100) throw new BadRequestException('label is 1 to 100 characters');
    if (!ownerSecretStoreAvailable()) {
      throw new ConflictException({ code: SECRET_STORE_UNAVAILABLE, message: 'this Orbit server cannot keep a secret' });
    }
    const [{ id }] = await this.prisma.$queryRaw<Array<{ id: string }>>`SELECT gen_random_uuid()::text AS id`;
    try {
      return await withTransactionRetry(this.prisma, async (tx) => {
        const saved = await tx.accountSecret.create({
          data: { id, ownerId, label: trimmed, valueEnc: sealOwnerSecret(value as string, savedSecretAad(id, ownerId)) },
          select: { id: true, label: true, createdAt: true, updatedAt: true, lastUsedAt: true },
        });
        await recordForTeam(tx, ownerId, actorId, 'team.secret_saved', { secretId: id, name: trimmed });
        return saved;
      }, loggedRetry(this.logger, 'ownerSecrets.createSaved'));
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new ConflictException({ code: 'SAVED_SECRET_LABEL_TAKEN', message: 'a saved secret with this label already exists' });
      }
      throw e;
    }
  }

  async replaceSaved(ownerId: string, id: string, value: unknown, actorId = ownerId): Promise<void> {
    const invalid = ownerSecretValueError(value);
    if (invalid) throw new BadRequestException(invalid);
    if (!ownerSecretStoreAvailable()) {
      throw new ConflictException({ code: SECRET_STORE_UNAVAILABLE, message: 'this Orbit server cannot keep a secret' });
    }
    await withTransactionRetry(this.prisma, async (tx) => {
      const [written] = await tx.accountSecret.updateManyAndReturn({
        where: { id, ownerId },
        data: { valueEnc: sealOwnerSecret(value as string, savedSecretAad(id, ownerId)) },
        select: { label: true },
      });
      if (!written) throw new NotFoundException('saved secret not found');
      await recordForTeam(tx, ownerId, actorId, 'team.secret_replaced', { secretId: id, name: written.label });
    }, loggedRetry(this.logger, 'ownerSecrets.replaceSaved'));
  }

  /**
   * Deleting a saved secret leaves the grants already made from it alone, unless `revokeCopies`: then each of them still
   * PENDING_DELIVERY or ACTIVE is ended REVOKED through `revoke`, as its card's Revoke would (one already REMOVING is
   * on its way out). The grants are read under the saved secret's row lock, which "Use saved" also takes, so none made
   * from it is missed and none is made from it after.
   */
  async deleteSaved(ownerId: string, id: string, revokeCopies = false, actorId = ownerId): Promise<void> {
    const live = await withTransactionRetry(this.prisma, async (tx) => {
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id"::text AS id FROM "account_secret" WHERE "id" = ${id}::uuid AND "owner_id" = ${ownerId}::uuid FOR UPDATE`;
      if (locked.length === 0) throw new NotFoundException('saved secret not found');
      const grants = revokeCopies
        ? await tx.ownerRequestSecret.findMany({
          where: { ownerId, savedSecretId: id, state: { in: ['PENDING_DELIVERY', 'ACTIVE'] } },
          select: { requestId: true },
        })
        : [];
      const { label } = await tx.accountSecret.delete({ where: { id }, select: { label: true } });
      await recordForTeam(tx, ownerId, actorId, 'team.secret_deleted', { secretId: id, name: label });
      return grants;
    }, loggedRetry(this.logger, 'ownerSecrets.deleteSaved'));
    for (const grant of live) {
      try {
        await this.revoke(ownerId, grant.requestId, actorId);
      } catch (e) {
        // Ended by something else since it was read: nothing left to revoke.
        if (!(e instanceof ConflictException)) throw e;
      }
    }
  }

  private async saveInTx(tx: Prisma.TransactionClient, ownerId: string, label: string, value: string, actorId: string): Promise<void> {
    const existing = await tx.accountSecret.findUnique({
      where: { ownerId_label: { ownerId, label } },
      select: { id: true },
    });
    if (existing) {
      await tx.accountSecret.update({
        where: { id: existing.id },
        data: { valueEnc: sealOwnerSecret(value, savedSecretAad(existing.id, ownerId)) },
      });
      await recordForTeam(tx, ownerId, actorId, 'team.secret_replaced', { secretId: existing.id, name: label });
      return;
    }
    const [{ id }] = await tx.$queryRaw<Array<{ id: string }>>`SELECT gen_random_uuid()::text AS id`;
    await tx.accountSecret.create({
      data: { id, ownerId, label, valueEnc: sealOwnerSecret(value, savedSecretAad(id, ownerId)) },
    });
    await recordForTeam(tx, ownerId, actorId, 'team.secret_saved', { secretId: id, name: label });
  }

  // ─── The asking session ─────────────────────────────────────────────────────────────────────

  /** The agent releases a delivered key it no longer needs (§6.1 WITHDRAWN). False when there was none to release. */
  async release(ownerId: string, sessionId: string, requestId: string): Promise<boolean> {
    const grant = await this.prisma.ownerRequestSecret.findFirst({
      where: { requestId, ownerId, state: 'ACTIVE' },
      select: { runnerId: true },
    });
    if (!grant) return false;
    const ended = await this.prisma.ownerRequestSecret.updateMany({
      where: { requestId, ownerId, state: 'ACTIVE', request: { askedBySessionId: sessionId } },
      data: { state: 'REMOVING', endReason: 'WITHDRAWN', valueEnc: null },
    });
    if (ended.count > 0 && grant.runnerId) this.realtime?.markRunnerChanged(grant.runnerId);
    return ended.count > 0;
  }

  // ─── The runner ─────────────────────────────────────────────────────────────────────────────

  /** The heartbeat's `secretGrants` and `secretGrantsRemoving` for this runner (§6.3). */
  async reconcileFor(runnerId: string): Promise<{
    secretGrants: Array<{ id: string; expiresAt: string }>;
    secretGrantsRemoving: string[];
  }> {
    const live = await this.prisma.$queryRaw<Array<{ id: string; expires_at: Date }>>`
      SELECT g."id"::text AS id, g."expires_at"
        FROM "owner_request_secret" g
       WHERE g."runner_id" = ${runnerId}::uuid AND g."state" IN ('PENDING_DELIVERY', 'ACTIVE') AND ${LIVE}
       ORDER BY g."id"`;
    const removing = await this.prisma.ownerRequestSecret.findMany({
      where: { runnerId, state: 'REMOVING' },
      select: { id: true },
      orderBy: { id: 'asc' },
    });
    return {
      secretGrants: live.map((g) => ({ id: g.id, expiresAt: g.expires_at.toISOString() })),
      secretGrantsRemoving: removing.map((g) => g.id),
    };
  }

  /**
   * §4.2 step 3: the one door a value leaves through. Only the authenticated runner the grant names, only while the
   * grant may be held and its scope is live; everything else is the same 404 as an id that does not exist.
   */
  async fetch(runner: { id: string; ownerId: string }, grantId: string) {
    const [grant] = await this.prisma.$queryRaw<Array<{
      id: string; request_id: string; owner_id: string; runner_id: string; session_id: string; task_id: string | null;
      name: string | null; exposure: string; file_path: string | null; value_enc: string; expires_at: Date;
      previously_fetched: boolean; fetched_at: Date;
    }>>`
      -- One statement, under the row's lock: the fetch is stamped (fetched_at) as it reads, so an ending of the grant
      -- either comes first, and nothing is handed out, or sees the fetch and waits for the runner (§2).
      UPDATE "owner_request_secret" g SET "fetched_at" = COALESCE(g."fetched_at", now())
       WHERE ${onRunner(runner, grantId)} AND g."state" IN ('PENDING_DELIVERY', 'ACTIVE') AND ${LIVE}
      RETURNING g."id"::text AS id, g."request_id"::text AS request_id, g."owner_id"::text AS owner_id,
             g."runner_id"::text AS runner_id, g."session_id"::text AS session_id, g."task_id"::text AS task_id,
             g."name", g."exposure", g."file_path", g."value_enc", g."expires_at",
             -- A subquery here reads the row as it stood before this statement: whether an earlier fetch handed it out.
             (SELECT o."fetched_at" IS NOT NULL FROM "owner_request_secret" o WHERE o."id" = g."id") AS previously_fetched,
             g."fetched_at"`;
    if (!grant) throw new NotFoundException('secret grant not found');
    let value: string;
    try {
      value = openOwnerSecret(grant.value_enc, grantAad(grant.id, grant.owner_id, grant.runner_id));
    } catch {
      // This fetch handed nothing out: if no earlier one did either, the grant was never fetched.
      if (!grant.previously_fetched) {
        // Only the stamp this fetch wrote: a racing fetch that did hand the value out keeps its own.
        await this.prisma.ownerRequestSecret.updateMany({ where: { id: grant.id, fetchedAt: grant.fetched_at }, data: { fetchedAt: null } });
      }
      await this.endUnreadable(grant.id, runner.id);
      throw new NotFoundException('secret grant not found');
    }
    return {
      id: grant.id,
      requestId: grant.request_id,
      exposure: grant.exposure,
      name: grant.name,
      filePath: grant.file_path,
      value,
      expiresAt: grant.expires_at.toISOString(),
      sessionId: grant.session_id,
      taskId: grant.task_id,
    };
  }

  /**
   * §4.2 step 5. DELIVERED: in one transaction the grant becomes ACTIVE, the request DONE and its resolution turn is
   * queued; a repeat is a no-op. FAILED: the ciphertext goes and the request stays PENDING, its card back at input.
   */
  async ack(
    runner: { id: string; ownerId: string },
    grantId: string,
    outcome: 'DELIVERED' | 'FAILED',
    code: string | undefined,
    message: string | undefined,
  ): Promise<{ state: string }> {
    const result = await withTransactionRetry(this.prisma, async (tx) => {
      const [grant] = await tx.$queryRaw<Array<{ request_id: string; state: string; entered_by_id: string | null }>>`
        SELECT g."request_id"::text AS request_id, g."state", g."entered_by_id" FROM "owner_request_secret" g
         WHERE ${onRunner(runner, grantId)}`;
      if (!grant || grant.state === 'REMOVING' || grant.state === 'REMOVED') return null;
      if (grant.state === 'ACTIVE' && outcome === 'DELIVERED') return { state: 'ACTIVE', resolved: false };
      if (grant.state === 'ACTIVE') {
        // A delivered key the runner can no longer hold (its ledger was lost and the path is now taken, say): the grant
        // ends rather than being fetched and failing on every heartbeat, and the card says why.
        const note = [code, message].filter(Boolean).join(': ').slice(0, 500) || 'the runner could not hold the key';
        const ended = await tx.ownerRequestSecret.updateMany({
          where: { id: grantId, state: 'ACTIVE' },
          data: { state: 'REMOVING', endReason: 'DELIVERY_FAILED', valueEnc: null, removalNote: note },
        });
        return ended.count === 1 ? { state: 'REMOVING', resolved: false, ended: true } : null;
      }
      // Lock order: the request, then the grant — as submit takes them. Every key of a multi-key request is
      // acknowledged under this one lock, so two keys' acks never decide the request at once.
      await tx.$queryRaw`SELECT 1 FROM "owner_request" WHERE "id" = ${grant.request_id}::uuid FOR UPDATE`;
      const now = new Date();
      if (outcome === 'FAILED') {
        const note = [code, message].filter(Boolean).join(': ').slice(0, 500) || 'delivery failed';
        const failed = await tx.ownerRequestSecret.updateMany({
          where: { id: grantId, state: 'PENDING_DELIVERY' },
          data: { state: 'REMOVED', endReason: 'DELIVERY_FAILED', valueEnc: null, removedAt: now, removalNote: note },
        });
        if (failed.count !== 1) return null;
        // All or none: the request's other keys go with it, a fetched one REMOVING until its runner confirms it is gone
        // (§2). None of them was ACTIVE: a multi-key request's keys become ACTIVE only together.
        const fetched = await tx.ownerRequestSecret.updateMany({
          where: { requestId: grant.request_id, id: { not: grantId }, state: 'PENDING_DELIVERY', fetchedAt: { not: null } },
          data: { state: 'REMOVING', endReason: 'DELIVERY_FAILED', valueEnc: null, removalNote: SIBLING_NOT_DELIVERED_NOTE },
        });
        await tx.ownerRequestSecret.updateMany({
          where: { requestId: grant.request_id, id: { not: grantId }, state: 'PENDING_DELIVERY', fetchedAt: null },
          data: { state: 'REMOVED', endReason: 'DELIVERY_FAILED', valueEnc: null, removedAt: now, removalNote: SIBLING_NOT_DELIVERED_NOTE },
        });
        return { state: 'REMOVED', resolved: false, ended: fetched.count > 0 };
      }
      const live = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT g."id" FROM "owner_request_secret" g
         WHERE g."id" = ${grantId}::uuid AND g."state" = 'PENDING_DELIVERY' AND ${LIVE} FOR UPDATE OF g`;
      if (live.length === 0) return null;
      await tx.ownerRequestSecret.updateMany({ where: { id: grantId, ackedAt: null }, data: { ackedAt: now } });
      const pending = await tx.ownerRequestSecret.findMany({
        where: { requestId: grant.request_id, state: 'PENDING_DELIVERY' },
        select: { id: true, ackedAt: true },
      });
      // Another key of this request is not on the runner yet: this one waits, held but unusable, so that a failure of
      // that one delivers neither.
      if (pending.some((g) => g.id !== grantId && g.ackedAt === null)) return { state: 'PENDING_DELIVERY', waiting: true };
      await tx.ownerRequestSecret.updateMany({
        where: { requestId: grant.request_id, state: 'PENDING_DELIVERY' },
        data: { state: 'ACTIVE', deliveredAt: now },
      });
      const done = await tx.ownerRequest.updateMany({
        where: { id: grant.request_id, state: 'PENDING' },
        data: { state: 'DONE', resolvedAt: now, resolvedByUserId: grant.entered_by_id ?? runner.ownerId },
      });
      if (done.count === 1) await enqueueResolutions(tx, [grant.request_id]);
      // The keys that waited are acknowledged again on the runner's next full reconcile: bring it forward.
      return { state: 'ACTIVE', resolved: done.count === 1, requestId: grant.request_id as string, ended: pending.length > 1 };
    }, loggedRetry(this.logger, 'ownerSecrets.ack'));
    if (!result) throw new NotFoundException('secret grant not found');
    if ('waiting' in result) {
      throw new ConflictException({
        code: SECRET_GRANT_WAITING,
        message: 'held: this key becomes usable once the runner has acknowledged every key of its request',
      });
    }
    if (result.resolved) {
      this.delivery?.kick();
      // The asking session's row stops counting the request the moment its key is delivered.
      if ('requestId' in result) {
        const request = await this.prisma.ownerRequest.findUnique({
          where: { id: result.requestId },
          select: { ownerId: true, askedBySessionId: true },
        });
        if (request && filedBySession(request)) this.realtime?.publishOwnerSignalChanged(request.ownerId, [request.askedBySessionId]);
      }
    }
    if ('ended' in result && result.ended) this.realtime?.markRunnerChanged(runner.id);
    return { state: result.state };
  }

  /** §6.3: the runner removed its copy. REMOVING → REMOVED, idempotent; anything else this runner does not hold is 404. */
  async removed(runner: { id: string; ownerId: string }, grantId: string, note: string | undefined): Promise<{ state: string }> {
    const [grant] = await this.prisma.$queryRaw<Array<{ state: string }>>`
      SELECT g."state" FROM "owner_request_secret" g WHERE ${onRunner(runner, grantId)}`;
    if (!grant) throw new NotFoundException('secret grant not found');
    if (grant.state === 'REMOVED') return { state: 'REMOVED' };
    if (grant.state !== 'REMOVING') {
      throw new ConflictException({ code: 'SECRET_GRANT_LIVE', message: 'this grant is still live; keep it' });
    }
    await this.prisma.ownerRequestSecret.updateMany({
      where: { id: grantId, state: 'REMOVING' },
      // The runner's own note when it sent one; otherwise the note already there (a delivery failure's reason) stays.
      data: { state: 'REMOVED', removedAt: new Date(), ...(note?.trim() ? { removalNote: note.trim().slice(0, 500) } : {}) },
    });
    return { state: 'REMOVED' };
  }

  /**
   * The values a runner may be holding right now, for the write-door check (§7.2). One indexed read; decrypts only on a
   * runner with a grant in hand. A value that cannot be decrypted is skipped — the fetch ends that grant.
   */
  async valuesHeldBy(runner: { id: string; ownerId: string }): Promise<{
    values: Array<{ name: string; value: string }>;
    /** A grant this runner may hold whose value could not be read here, so the check is incomplete. */
    unreadable: boolean;
  }> {
    const grants = await this.prisma.ownerRequestSecret.findMany({
      where: { runnerId: runner.id, state: { in: ['PENDING_DELIVERY', 'ACTIVE'] } },
      select: { id: true, ownerId: true, name: true, filePath: true, valueEnc: true },
    });
    const values: Array<{ name: string; value: string }> = [];
    if (grants.length === 0) return { values, unreadable: false };
    // A replica without the key cannot read any value: that says nothing about the grants, so it ends none of them
    // and answers that it could not check.
    if (!ownerSecretStoreAvailable()) return { values, unreadable: true };
    let unreadable = false;
    for (const g of grants) {
      if (!g.valueEnc) continue;
      try {
        values.push({
          name: g.name ?? g.filePath ?? 'secret',
          value: openOwnerSecret(g.valueEnc, grantAad(g.id, g.ownerId, runner.id)),
        });
      } catch {
        // The key changed, or the row was tampered with (§3.3): the grant ends KEY_UNREADABLE here, as at fetch, and
        // the runner removes its copy on its next heartbeat. This check is incomplete for it meanwhile.
        unreadable = true;
        await this.endUnreadable(g.id, runner.id);
      }
    }
    return { values, unreadable };
  }

  /** §3.3: a grant whose ciphertext cannot be read ends KEY_UNREADABLE. Fetched copies wait for the runner. */
  private async endUnreadable(grantId: string, runnerId: string): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE "owner_request_secret"
         SET "state" = CASE WHEN "state" = 'ACTIVE' OR "fetched_at" IS NOT NULL THEN 'REMOVING' ELSE 'REMOVED' END,
             "removed_at" = CASE WHEN "state" = 'ACTIVE' OR "fetched_at" IS NOT NULL THEN NULL ELSE now() END,
             "end_reason" = 'KEY_UNREADABLE', "value_enc" = NULL, "updated_at" = now()
       WHERE "id" = ${grantId}::uuid AND "state" IN ('PENDING_DELIVERY', 'ACTIVE')`;
    this.logger.warn(`secret grant ${grantId} could not be decrypted and was ended KEY_UNREADABLE`);
    this.realtime?.markRunnerChanged(runnerId);
  }


  // ─── Ending ─────────────────────────────────────────────────────────────────────────────────

  /**
   * §6.2's sweep: every grant whose scope is no longer live leaves PENDING_DELIVERY or ACTIVE, and its ciphertext goes
   * with it. A delivered one becomes REMOVING until its runner confirms; one never delivered, or whose runner is gone,
   * is REMOVED at once. Its own compare-and-set: two replicas sweeping at once end each grant once.
   */
  async sweep(): Promise<number> {
    const ended = await this.prisma.$queryRaw<Array<{ runner_id: string | null }>>`
      UPDATE "owner_request_secret" g
         SET "state" = CASE WHEN (g."state" = 'ACTIVE' OR g."fetched_at" IS NOT NULL) AND g."runner_id" IS NOT NULL
                            THEN 'REMOVING' ELSE 'REMOVED' END,
             "removed_at" = CASE WHEN (g."state" = 'ACTIVE' OR g."fetched_at" IS NOT NULL) AND g."runner_id" IS NOT NULL
                                 THEN NULL ELSE now() END,
             "removal_note" = CASE WHEN (g."state" = 'ACTIVE' OR g."fetched_at" IS NOT NULL) AND g."runner_id" IS NULL
                                   THEN ${RUNNER_DELETED_NOTE}
                                   ELSE g."removal_note" END,
             "end_reason" = ${END_REASON},
             "value_enc" = NULL,
             "updated_at" = now()
       WHERE g."state" IN ('PENDING_DELIVERY', 'ACTIVE') AND NOT (${LIVE})
      RETURNING g."runner_id"::text AS runner_id`;
    // A REMOVING grant whose runner was deleted has nobody left to confirm it.
    const orphaned = await this.prisma.ownerRequestSecret.updateMany({
      where: { state: 'REMOVING', runnerId: null },
      data: { state: 'REMOVED', removedAt: new Date(), removalNote: RUNNER_DELETED_NOTE },
    });
    const touched = ended.map((row) => row.runner_id).filter((id): id is string => Boolean(id));
    if (touched.length > 0) this.realtime?.markRunnerChanged(touched);
    return ended.length + orphaned.count;
  }

  // ─── The Secrets page's copies ──────────────────────────────────────────────────────────────

  /**
   * Every copy of a secret the owner handed to a machine: each grant PENDING_DELIVERY, ACTIVE or REMOVING, and with
   * `withRemoved` those REMOVED in the last 30 days. Names, places and dates only: never the value or anything
   * derived from it. A grant still PENDING_DELIVERY or ACTIVE whose scope `LIVE` says has ended is read with the
   * `END_REASON` the sweep will give it; a live one waiting for delivery says why (`deliveryHint`).
   */
  async listGrants(reader: WorkReader, withRemoved: boolean): Promise<{ grants: OwnerSecretGrantRow[] }> {
    const { ownerId } = viewerFrom(reader);
    const rows = await this.prisma.$queryRaw<Array<{
      id: string; request_id: string; title: string; translation: unknown; exposure: string; name: string | null;
      file_path: string | null; runner_id: string | null; runner_name: string | null; runner_status: string | null;
      runner_last_beat_at: Date | null; session_id: string; session_title: string | null; task_id: string | null;
      task_title: string | null; state: string; end_reason: string | null; removal_note: string | null;
      created_at: Date; fetched_at: Date | null; delivered_at: Date | null; expires_at: Date; removed_at: Date | null;
      saved_secret_id: string | null; live: boolean;
    }>>`
      SELECT g."id"::text AS id, g."request_id"::text AS request_id, r."title", r."translation", g."exposure", g."name",
             g."file_path", g."runner_id"::text AS runner_id,
             COALESCE(runner."display_name", runner."name", g."runner_name") AS runner_name,
             runner."status"::text AS runner_status,
             CASE WHEN runner."id" IS NULL THEN NULL ELSE ${runnerPresenceSql('runner')} END AS runner_last_beat_at,
             g."session_id"::text AS session_id, s."title" AS session_title,
             g."task_id"::text AS task_id, t."title" AS task_title,
             g."state",
             CASE WHEN g."state" IN ('PENDING_DELIVERY', 'ACTIVE') AND NOT (${LIVE}) THEN ${END_REASON}
                  ELSE g."end_reason" END AS end_reason,
             g."removal_note", g."created_at", g."fetched_at", g."delivered_at", g."expires_at", g."removed_at",
             g."saved_secret_id"::text AS saved_secret_id,
             (${LIVE}) AS live
        FROM "owner_request_secret" g
        JOIN "owner_request" r ON r."id" = g."request_id" AND r."owner_id" = g."owner_id"
        LEFT JOIN "runner" runner ON runner."id" = g."runner_id" AND g."owner_id" IN ${runnerAccountsSql(Prisma.sql`g."runner_id"`)}
        LEFT JOIN "session" s ON s."id" = g."session_id" AND s."owner_id" = g."owner_id"
        LEFT JOIN "task" t ON t."id" = g."task_id" AND t."owner_id" = g."owner_id"
       WHERE g."owner_id" = ${ownerId}::uuid
         AND ${visibleUnderSql(reader, 'owner_request_secret', 'g')}
         AND (g."state" IN ('PENDING_DELIVERY', 'ACTIVE', 'REMOVING')
              OR (${withRemoved} AND g."state" = 'REMOVED' AND g."removed_at" > now() - interval '30 days'))
       ORDER BY g."created_at" DESC, g."id" DESC`;
    const langs = rows.some((row) => row.translation) ? await translationLanguages(this.prisma, readerOf(viewerFrom(reader))) : null;
    const now = Date.now();
    return {
      grants: rows.map((row) => {
        const runnerOnline = row.runner_id !== null && runnerIsOnline({ status: row.runner_status ?? 'OFFLINE', lastHeartbeatAt: row.runner_last_beat_at }, now);
        return {
          id: row.id,
          requestId: row.request_id,
          label: ownerFacingTitle(row.title, row.translation, langs),
          exposure: row.exposure,
          envName: row.name,
          filePath: row.file_path,
          runner: { id: row.runner_id, name: row.runner_name, online: runnerOnline, lastHeartbeatAt: row.runner_last_beat_at },
          sessionId: row.session_id,
          sessionTitle: row.session_title,
          taskId: row.task_id,
          taskTitle: row.task_title,
          taskScoped: row.task_id !== null,
          state: row.state,
          endReason: row.end_reason,
          removalNote: row.removal_note,
          createdAt: row.created_at,
          fetchedAt: row.fetched_at,
          deliveredAt: row.delivered_at,
          expiresAt: row.expires_at,
          removedAt: row.removed_at,
          savedSecretId: row.saved_secret_id,
          deliveryHint: row.state === 'PENDING_DELIVERY' && row.live
            ? deliveryHintOf(runnerOnline, row.runner_last_beat_at, row.fetched_at, row.created_at)
            : null,
        };
      }),
    };
  }

  /** The Secrets page's Revoke on one copy: its card's own `revoke`, which cancels a copy not delivered yet. */
  async revokeGrant(ownerId: string, grantId: string, actorId = ownerId): Promise<void> {
    const grant = await this.prisma.ownerRequestSecret.findFirst({ where: { id: grantId, ownerId }, select: { requestId: true } });
    if (!grant) throw new NotFoundException('secret grant not found');
    await this.revoke(ownerId, grant.requestId, actorId);
  }
}

/** Why a live copy is still waiting for delivery, and since when (the Secrets page's "Waiting for delivery"). */
export interface OwnerSecretDeliveryHint {
  /** RUNNER_OFFLINE: its runner is not online; FETCHED_NOT_ACKED: fetched, not acknowledged; NOT_FETCHED: neither. */
  reason: 'RUNNER_OFFLINE' | 'FETCHED_NOT_ACKED' | 'NOT_FETCHED';
  /** Offline: the runner's last beat (the copy's creation when it was never heard from); fetched: the fetch;
   *  not fetched: the copy's creation. */
  since: Date;
}

/** One row of the Secrets page's copies list. Never the value, its length, or anything derived from it. */
export interface OwnerSecretGrantRow {
  id: string;
  requestId: string;
  /** The request's title as the owner's card reads it: its translation in the owner's language, else as filed. */
  label: string;
  exposure: string;
  envName: string | null;
  filePath: string | null;
  /** `name` is the runner's name now, or the one recorded on the grant once the runner is deleted (`id` null). */
  runner: { id: string | null; name: string | null; online: boolean; lastHeartbeatAt: Date | null };
  sessionId: string;
  sessionTitle: string | null;
  taskId: string | null;
  taskTitle: string | null;
  taskScoped: boolean;
  state: string;
  endReason: string | null;
  removalNote: string | null;
  createdAt: Date;
  fetchedAt: Date | null;
  deliveredAt: Date | null;
  expiresAt: Date;
  removedAt: Date | null;
  savedSecretId: string | null;
  deliveryHint: OwnerSecretDeliveryHint | null;
}

export function deliveryHintOf(
  runnerOnline: boolean,
  runnerLastBeatAt: Date | null,
  fetchedAt: Date | null,
  createdAt: Date,
): OwnerSecretDeliveryHint {
  if (!runnerOnline) return { reason: 'RUNNER_OFFLINE', since: runnerLastBeatAt ?? createdAt };
  if (fetchedAt) return { reason: 'FETCHED_NOT_ACKED', since: fetchedAt };
  return { reason: 'NOT_FETCHED', since: createdAt };
}

/**
 * An owner request's title as its card shows it to the owner (web OwnerRequestCard `shownRequest`, read with
 * `useOwnerLanguageTranslation`): the stored translation's title while translation is on, in the owner's current
 * language and not failed; the title as filed otherwise.
 */
export function ownerFacingTitle(title: string, translation: unknown, langs: TranslationLanguages | null): string {
  const t = translationInto(translation, langs?.owner) as { lang?: unknown; failed?: unknown; title?: unknown } | null | undefined;
  if (!langs || !t || t.failed || t.lang !== langs.owner) return title;
  return typeof t.title === 'string' && t.title.trim() !== '' ? t.title : title;
}

/** The owner's doors refuse a request made on an agent's behalf: entering a secret is the owner's own act (§8.1). */
export function refuseActingSession(headers: Record<string, string | string[] | undefined>): void {
  const named = headers['x-orbit-session-id'];
  if (named !== undefined && String(named).trim() !== '') {
    throw new ForbiddenException({
      code: SECRET_OWNER_CHANNEL_ONLY,
      message: 'secrets are entered by the account owner, signed in; a request on a session\'s behalf cannot',
    });
  }
}
