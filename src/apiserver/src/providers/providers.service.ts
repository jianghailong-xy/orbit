import { makeTrialDue } from './account-health.service';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  AgentProvider,
  credentialEngines,
  CURSOR_KEY_CHECK_STATES,
  ENGINE_CLI_NAMES,
  isEngine,
  keyDialect,
  providerPreset,
  RunEventType,
  type CursorKeyCheckAnswer,
  type CursorKeyCheckOutcome,
  type CursorKeyCheckState,
  type CursorKeyRecheckAnswer,
  type PlanUsageSnapshot,
  type ProviderKeyUsage,
  type ProviderPreset,
  type ProviderPresetModel,
} from '@orbit/shared';
import { CLAUDE_EFFORT_ORDER } from '../common/runtime-provider';
import { GENERATING_SESSION_FILTER } from '../common/session-generating';
import { accountPauseUntil } from '../common/account-pause';
import { PublicIdPipe } from '../common/public-id';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeService } from '../realtime/realtime.service';
import { codexLoginView, codexPoolUnavailableReason, maskedAccount, POOL_LOGIN_SELECT } from './codex-login';
import { engineTableOptions, gatewayKeyDialect, revokeKeyGatewayTokens } from './key-gateway';
import { claudeCodexLoginEnabled, poolTableOptions } from './codex-login-claude';
import { CreateModelProviderDto, CreateProviderPoolDto, UpdateModelProviderDto } from './dto';
import { decryptSecret, encryptSecret } from './provider-crypto';
import { catalogDefaultModel, catalogModels, presetCatalog } from './model-catalog';
import { ProviderPlanUsageService } from './plan-usage.service';
import {
  isPoolCandidate,
  POOL_MEMBER_REFUSALS,
  poolMemberRefusal,
  type PoolAdmissionRow,
  type PoolMemberRefusal,
} from './pool-admission';
import { readLastUsed } from './provider-last-used';
import { selectPoolMember, spentUntil } from './pool-select';
import { ownsNoModels, withPreset } from './preset-overlay';
import { keyCredential, keyRowEngine, usableProviderScope } from './custom-provider';
import { cursorKeyCheckers, cursorKeyCheckRelay } from './cursor-key-check-relay';
import { RUNNER_BEATS } from '../runners/runner-presence';
import { openCodeKeyModel, ORBIT_MODELS, regionSiblings } from '@orbit/shared';
import { storedCredential } from './engine-provider';
import { geminiApiModel, isInternalHost } from './held-key';
import { keyFingerprint } from './provider-engine-resolution';
import { LANDING_PROVIDER_SLUG, pickFreeSlug, slugBase } from './provider-slug';
import { ORBIT_MODELS_PROVIDER_SLUG, orbitModelsEnabled } from './orbit-models';
import { hasOrbitModels } from './orbit-models-credit';
import { ownerModels } from '../free-model-trial/free-model-trial';
import { wakeTeamCloudMachine } from './team-cloud-key';
import { ACCOUNT_MODELS_SELECT, keyCanRun, offeredModelsField, poolOfferedModels } from './codex-pool-models';
import { assertEngineSession } from '../sessions/engine-session';
import { usablePoolScope } from './usable-pools';
import { type By, changedFields, NO_ONE, recordForTeam } from '../accounts/team-audit';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';

/** The refusal everybody gets who asks to read a team's key back. */
export const TEAM_KEY_WRITE_ONLY = 'TEAM_KEY_WRITE_ONLY';

/**
 * The slugs whose `model_provider` row is a compatibility guard, not a provider: migrations 0080, 0367
 * and 0426 parked one on `opencode`, `antigravity` and `cursor` when each became a built-in runtime, to
 * fence an older control plane through a rolling deploy (and to keep it from creating a provider
 * under the name). The built-in runtime is what answers to the slug, so no list, lookup or write
 * here ever treats any of those rows as a provider.
 */
export const COMPATIBILITY_GUARD_SLUGS: string[] = [
  AgentProvider.OPENCODE,
  AgentProvider.ANTIGRAVITY,
  AgentProvider.CURSOR,
  AgentProvider.GROK,
  AgentProvider.PI,
  // 0436: the LANDING session's provider, reserved like a built-in engine's name.
  LANDING_PROVIDER_SLUG,
];

/** The DeepSeek preset, and the retired one an older client still connects DeepSeek Harness with. */
const DEEPSEEK_PRESET = 'deepseek';
const HARNESS_PRESET = 'deepseek-harness';
/** The label that retired preset's form fills in, which names an engine rather than the key. */
const HARNESS_LABEL = 'DeepSeek Harness';

/**
 * One entry of ProvidersService.listUsable. The last three are absent on a built-in engine
 * rather than empty: what a built-in offers is whatever the CLI installed on the runner reports
 * (see the runner's claude_models.go / codex_models.go), which this side does not know — and
 * saying `models: []` would read as "this provider has no models", which is a different claim.
 */
export interface UsableProvider {
  slug: string;
  /** A built-in engine's own name; a configured key's protocol (its row's `runtime`, the engine it runs
   *  on by default); a pool's engine. Kept for older readers — `engines` is what runs it. */
  runtime: string;
  /** Every engine this credential can run on, the one a caller naming only the slug gets first
   *  (docs/provider-engine-contract.md §6.3): a built-in engine's sign-in on itself, the built-in
   *  `dsh` on DeepSeek Harness (over the default DeepSeek key), a key by the compatibility table, a
   *  pool on its engine. */
  engines: AgentProvider[];
  builtin: boolean;
  label?: string;
  models?: unknown;
  defaultModel?: string | null;
  /** A Codex pool's: the only models of the runner's Codex catalogue its accounts' plans allow, when that is
   *  known (codex-pool-models.ts). Absent: the whole catalogue. */
  offeredModels?: string[];
  /** Orbit's own models': whether the owner accepted their free credit. Until then every door refuses them, and only the
   *  owner can accept it, in the app. Absent on every other entry. */
  accepted?: boolean;
}

/** Orbit's own models (docs/orbit-models-design.md) as the provider lists name them. */
function orbitModelsEntry() {
  return {
    slug: ORBIT_MODELS_PROVIDER_SLUG,
    label: 'Orbit',
    runtime: AgentProvider.OPENCODE as string,
    engines: [AgentProvider.OPENCODE],
    builtin: false,
    models: ORBIT_MODELS.map((model) => ({ ...model })),
    defaultModel: ORBIT_MODELS[0].value,
  };
}

/** Why a Cursor key check came to NO_RUNNER: no runner of the caller's can check one, those that can are
 *  all busy checking other keys, or the one asked did not answer in time. */
type CursorKeyCheckMiss = 'none' | 'busy' | 'silent';

/** What a Cursor key check came to, in words a client may show as they stand: for a key being connected,
 *  or for a saved one checked again. Never the key. */
function cursorKeyCheckAnswer(outcome: CursorKeyCheckOutcome, why: CursorKeyCheckMiss | undefined, saved: boolean): CursorKeyCheckAnswer {
  const message = (() => {
    switch (outcome) {
      case 'VALID':
        return 'Cursor accepted this key.';
      case 'INVALID':
        return saved
          ? 'Cursor rejected this key: “The provided API key is invalid.” Save a new key for it, then check it again.'
          : 'Cursor rejected this key: “The provided API key is invalid.” Check it on cursor.com and paste it again.';
      case 'UNREACHABLE':
        return 'Couldn’t reach Cursor from the runner that checks keys. The key itself may be fine.';
      case 'NO_RUNNER':
        if (why === 'busy') return 'Your runners are already checking other Cursor keys. Try again in a moment.';
        if (why === 'silent') {
          return saved
            ? 'The runner asked to check this key didn’t answer in time. Try again.'
            : 'The runner asked to check this key didn’t answer in time. Save the key anyway, or try again.';
        }
        return 'No runner of yours can check Cursor keys right now: that takes one that is online, with Cursor CLI '
          + 'installed and an Orbit runner new enough to check keys. '
          + (saved ? 'The key is checked before a session starts on it.' : 'Save the key anyway, and it is checked before a session starts on it.');
    }
  })();
  return { ok: outcome === 'VALID', keyCheck: outcome, message };
}

/** The engines a key's row runs on (shared providerEngines.ts): its protocol, its preset and endpoint,
 *  and whether its key is a Claude subscription token — which only this side can say, holding the key. */
function keyEngines(row: { runtime: string; presetSlug: string | null; baseUrl: string; apiKeyEnc: string }): AgentProvider[] {
  return credentialEngines(keyCredential(row), engineTableOptions(row.baseUrl));
}

/** What uses a key, per engine (docs/provider-engine-contract.md §3.6): the open sessions spending it and
 *  the task pins naming it. One read serves the key-usage door and the refusal to change a key in use. */
export type KeyUsage = Omit<ProviderKeyUsage, 'providerId'>;

/**
 * How a key is used right now, per engine: the open sessions on it (`completed_at` and `deleted_at`
 * both NULL) and the tasks still to run (not DONE or CANCELLED) whose pin names it — by its slug, or by
 * an OpenCode model naming it in the old form (`provider: opencode`, `orbit-<slug>/<model>`). A row
 * with no engine recorded (an older replica's) counts as the engine the old rules give it: the key's
 * own, or OpenCode for the old OpenCode form. A personal key counts its owner's rows; a shared one,
 * everyone's that names it.
 */
export async function readKeyUsage(
  db: Pick<Prisma.TransactionClient, '$queryRaw'>,
  row: { slug: string; runtime: string; ownerId: string | null },
): Promise<KeyUsage> {
  const fallback = keyRowEngine(row.runtime);
  const prefix = openCodeKeyModel(row.slug, '');
  const owner = row.ownerId;
  const ownerScope = (alias: string) => owner
    ? Prisma.sql`${Prisma.raw(alias)}."owner_id" = ${owner}::uuid`
    : Prisma.sql`TRUE`;
  const names = (alias: string) => Prisma.sql`(
    ${Prisma.raw(alias)}."provider" = ${row.slug}
    OR (${Prisma.raw(alias)}."provider" = 'opencode'
        AND left(${Prisma.raw(alias)}."model", ${prefix.length}::int) = ${prefix}))`;
  const engineOf = (alias: string) => Prisma.sql`COALESCE(
    ${Prisma.raw(alias)}."engine",
    CASE WHEN ${Prisma.raw(alias)}."provider" = 'opencode' THEN 'opencode' ELSE ${fallback} END)`;
  const sessions = await db.$queryRaw<Array<{ engine: string | null; n: number }>>(Prisma.sql`
    SELECT ${engineOf('s')} AS "engine", count(*)::int AS "n"
      FROM "session" s
     WHERE s."completed_at" IS NULL AND s."deleted_at" IS NULL
       AND ${ownerScope('s')}
       AND ${names('s')}
       AND NOT (s."provider" = ${row.slug} AND s."provider_builtin")
     GROUP BY 1`);
  const tasks = await db.$queryRaw<Array<{ engine: string | null; n: number }>>(Prisma.sql`
    SELECT ${engineOf('t')} AS "engine", count(*)::int AS "n"
      FROM "task" t
     WHERE t."status"::text NOT IN ('DONE', 'CANCELLED')
       AND ${ownerScope('t')}
       AND ${names('t')}
     GROUP BY 1`);
  const byEngine = new Map<AgentProvider, { engine: AgentProvider; sessions: number; tasks: number }>();
  const entry = (engine: AgentProvider) => {
    if (!byEngine.has(engine)) byEngine.set(engine, { engine, sessions: 0, tasks: 0 });
    return byEngine.get(engine)!;
  };
  for (const r of sessions) if (isEngine(r.engine)) entry(r.engine).sessions += Number(r.n);
  for (const r of tasks) if (isEngine(r.engine)) entry(r.engine).tasks += Number(r.n);
  const engines = [...byEngine.values()].sort((a, b) => a.engine.localeCompare(b.engine));
  return {
    engines,
    sessions: engines.reduce((sum, e) => sum + e.sessions, 0),
    tasks: engines.reduce((sum, e) => sum + e.tasks, 0),
  };
}

/** PATCH that would move a key onto the retired `dsh` runtime (§3.7). */
function dshRuntimeRetired(): BadRequestException {
  return new BadRequestException({
    code: 'PROVIDER_RUNTIME_DSH_RETIRED',
    message:
      'DeepSeek Harness is an engine now, not a kind of provider: keep the key as DeepSeek, then pick ' +
      'DeepSeek Harness as the engine',
  });
}

/** An edit that would leave a key's open sessions or task pins on an engine it no longer runs (§3.6). */
function dialectInUse(
  label: string,
  stranded: KeyUsage['engines'],
  what: 'protocol' | 'endpoint' | 'key',
): ConflictException {
  const sessions = stranded.reduce((sum, e) => sum + e.sessions, 0);
  const tasks = stranded.reduce((sum, e) => sum + e.tasks, 0);
  return new ConflictException({
    code: 'PROVIDER_DIALECT_IN_USE',
    message:
      `provider "${label}" is in use on ${stranded.map((e) => ENGINE_CLI_NAMES[e.engine]).join(', ')} by ` +
      `${sessions} open sessions and ${tasks} task pins; its ${what} can't change while they use it`,
    engines: stranded.map((e) => e.engine),
    sessions,
    tasks,
  });
}

/** The refusal every write that puts a provider in a pool, or keeps it there, answers with: the same
 *  reason, in the same words, whether it was joining the pool or an edit to one already in it. */
function poolMemberRefused(row: { id: string; label: string }, reason: PoolMemberRefusal) {
  return new BadRequestException({
    code: 'PROVIDER_POOL_MEMBER_REFUSED',
    kind: 'REFUSAL',
    reason,
    providerId: row.id,
    message: `${row.label}: ${POOL_MEMBER_REFUSALS[reason]}`,
  });
}

/**
 * Refuse a model list whose `reasoningLevels` dispatch could not honour: a level Claude Code has no
 * name for, or a declaration on any runtime but Claude's. Dispatch maps an effort onto a declared list
 * only for the Claude runtime (declaredReasoningLevels), so on another one it would be stored, shown
 * back, and never read.
 */
function assertReasoningLevels(runtime: string, models: unknown): void {
  if (!Array.isArray(models)) return;
  for (const entry of models) {
    if (!entry || typeof entry !== 'object') continue;
    const { value, reasoningLevels } = entry as { value?: unknown; reasoningLevels?: unknown };
    if (reasoningLevels === undefined) continue;
    if (runtime !== AgentProvider.CLAUDE) {
      throw new BadRequestException(`model "${value}": reasoningLevels is only honoured on the claude runtime`);
    }
    if (
      !Array.isArray(reasoningLevels) ||
      reasoningLevels.some((level) => !CLAUDE_EFFORT_ORDER.includes(level as string))
    ) {
      throw new BadRequestException(
        `model "${value}": reasoningLevels must list only ${CLAUDE_EFFORT_ORDER.join(', ')}`,
      );
    }
  }
}

/** A provider row as refusing an edit to a pool member reads it, before and after the edit. */
type PoolEditRow = PoolAdmissionRow & { id: string; label: string };

/** A pool as its owner reads it: the providers in it, keyless and endpointless, in the order the
 *  provider lists use — and, for a Codex pool of the caller's own, the ChatGPT accounts it holds
 *  (migration 0323). Only the columns `codexLoginView` reads are selected, and no token is among them:
 *  the encrypted pair is never selected on any path that builds a response. */
/** A pool's ChatGPT logins, read beside the pool itself: a login belongs to a person of the pool
 *  (migration 0371), so it is no relation of the pool row. Each by its email and `…AB12`, oldest first. */

type PoolLoginRow = Prisma.PoolCodexLoginGetPayload<{ select: typeof POOL_LOGIN_SELECT }>;

const POOL_SELECT = {
  id: true,
  slug: true,
  label: true,
  createdAt: true,
  updatedAt: true,
  engine: true,
  members: {
    orderBy: [
      { provider: { position: { sort: 'asc', nulls: 'last' } } },
      { provider: { createdAt: 'asc' } },
      { providerId: 'asc' },
    ],
    select: { pausedUntil: true, provider: { select: { id: true, slug: true, label: true } } },
  },
} satisfies Prisma.ProviderPoolSelect;

function poolView(
  { members, ...pool }: Prisma.ProviderPoolGetPayload<{ select: typeof POOL_SELECT }>,
  logins: PoolLoginRow[],
) {
  return { ...pool, members: members.map((member) => ({ ...member.provider, pausedUntil: member.pausedUntil && member.pausedUntil > new Date() ? member.pausedUntil : null })), ...loginsOf(logins) };
}

/** A pool's accounts as every read of it carries them, each by its email and `…AB12`: `logins`, every
 *  ChatGPT account a Codex pool holds — whoever in the pool signed it in (migration 0371) — oldest first,
 *  none for every Claude pool and for a Codex one nobody has signed into yet — and `login`, the first of
 *  them or null, which is the one its sessions run on. Built by `codexLoginView`, which cannot see a
 *  token: none is selected. */
function loginsOf(rows: PoolLoginRow[]) {
  const logins = rows.map((row) => codexLoginView(row, row.usage as PlanUsageSnapshot | null)!);
  return { login: logins[0] ?? null, logins };
}

/** The ChatGPT logins of each pool given, oldest first, read beside the pools themselves — a login is a
 *  person of the pool's (migration 0371), so it hangs off no relation of the pool's row. */
async function loginsByPool(
  db: Prisma.TransactionClient | PrismaService,
  poolIds: string[],
): Promise<Map<string, PoolLoginRow[]>> {
  const rows = poolIds.length
    ? await db.poolCodexLogin.findMany({
        where: { poolId: { in: poolIds } },
        orderBy: [{ createdAt: 'asc' }, { accountId: 'asc' }],
        select: POOL_LOGIN_SELECT,
      })
    : [];
  const byPool = new Map<string, PoolLoginRow[]>();
  for (const row of rows) byPool.set(row.poolId, [...(byPool.get(row.poolId) ?? []), row]);
  return byPool;
}

/** The same pools, read with what asking each member's credential for its quota takes (poolViews). The key
 *  and the endpoint are selected for that and nothing else: no view built from this carries them. Only the
 *  list reads it — a write answers with the membership it wrote, and never asks after a quota. */
const POOL_QUOTA_SELECT = {
  ...POOL_SELECT,
  members: {
    ...POOL_SELECT.members,
    select: {
      pausedUntil: true,
      provider: {
        select: {
          ...POOL_SELECT.members.select.provider.select,
          presetSlug: true,
          enabled: true,
          ownerId: true,
          runtime: true,
          baseUrl: true,
          apiKeyEnc: true,
        },
      },
    },
  },
} satisfies Prisma.ProviderPoolSelect;

type PoolRow = Prisma.ProviderPoolGetPayload<{ select: typeof POOL_QUOTA_SELECT }>;

/**
 * Where one member of a pool stands, in the order the claim reads a member: a key the endpoint refused
 * and a disabled row are no candidates at all, a spent one waits for its reset, one whose quota could
 * not be read is a candidate only after every member with a reading, and of the rest one with no 5-hour
 * reading is last in line — not idle at 0%.
 *
 * REFUSED and USAGE_UNKNOWN are the two ways the usage endpoint turns a credential away, and they are
 * not the same thing (plan-usage.ts usageFailureKind): REFUSED is the endpoint refusing to
 * authenticate the token (401), while USAGE_UNKNOWN is it refusing to *report on* a token that works —
 * a Claude Code setup token carrying no `user:profile` scope. A pool whose members are all
 * USAGE_UNKNOWN still runs, on one of them.
 */
export type PoolMemberState =
  | 'REFUSED'
  | 'DISABLED'
  | 'SPENT'
  | 'RUNNING'
  | 'AVAILABLE'
  | 'NO_QUOTA'
  | 'USAGE_UNKNOWN';

@Injectable()
export class ProvidersService {
  private readonly log = new Logger('Providers');

  constructor(
    private readonly prisma: PrismaService,
    // @Global RealtimeModule. Providers back every client's model picker, so a change pushes to
    // the owner (a personal BYOK row) or to everyone (a shared, admin-owned one).
    private readonly realtime: RealtimeService,
    private readonly planUsage: ProviderPlanUsageService,
  ) {}

  /** De-sensitized picker catalog (no key, no baseUrl): the caller's own personal providers, and
   *  for an admin the shared ones too (usableProviderScope). Enabled only. */
  async listPublic(userId: string) {
    const rows = await this.prisma.modelProvider.findMany({
      where: {
        slug: { notIn: COMPATIBILITY_GUARD_SLUGS },
        enabled: true,
        ...(await usableProviderScope(this.prisma, userId)),
      },
      // Position, then age, then id: the order the default DeepSeek key is picked in (§3.3).
      orderBy: [{ position: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        ownerId: true,
        baseUrl: true,
        apiKeyEnc: true,
        slug: true,
        label: true,
        runtime: true,
        models: true,
        defaultModel: true,
        presetSlug: true,
        followsPreset: true,
      },
    });
    // Every client — web, iOS, macOS — reads its model list from here, so resolving the preset
    // once on this side is what keeps a catalogue update from needing a client release.
    //
    // The quota rides along because it belongs to the credential this row holds, not to the
    // machine running the session: a runner reports the account its own CLI is logged into, which
    // is a different account from a BYOK key. id/ownerId/baseUrl/apiKeyEnc are selected only to
    // ask that credential and are dropped here — this payload stays keyless and endpointless.
    const pickers = rows.map(({ id, ownerId, baseUrl, apiKeyEnc, ...picker }) => {
      // Every engine this key runs on, its default first (docs/provider-engine-contract.md §6.3):
      // whether it holds a Claude subscription token is this side's to say, holding the key.
      const engines = keyEngines({ ...picker, baseUrl, apiKeyEnc });
      return {
        ...withPreset(picker),
        planUsage: this.planUsage.snapshot({ id, ownerId, runtime: picker.runtime, baseUrl, apiKeyEnc }),
        engines,
        // Whether an OpenCode session may spend this key as well as its own engine: kept for clients
        // that read it rather than `engines`, and the same answer.
        runsOnOpenCode: engines.includes(AgentProvider.OPENCODE),
      };
    });
    // Orbit's own models, after the person's own, once they accepted the free credit or the balance pays; the offer is GET /api/free-model-trial's.
    if (!orbitModelsEnabled() || !(await hasOrbitModels(this.prisma, userId))) return pickers;
    const { builtin: _builtin, ...orbit } = orbitModelsEntry();
    return [...pickers, { ...orbit, presetSlug: null, followsPreset: false, planUsage: null, runsOnOpenCode: true }];
  }

  /**
   * The provider slugs this caller may actually dispatch with — what `provider` accepts on a
   * session, a task, or the `--provider` flag of either. Mirrors the check both write paths run
   * (TasksService.assertUsableProvider, SessionsService.create), so a slug listed here is a slug
   * those two accept and one that is absent is one they refuse with `provider not available` — or,
   * for a shared provider a member names, with who may use it (adminOnlyProviderRefusal).
   *
   * It exists because a configured provider's slug is derived and never shown (provider-slug.ts):
   * a browser picks providers by clicking a row, but an agent has to type the string, and until
   * this list there was no way to learn it other than guessing and being refused. Keyless and
   * endpointless, like listPublic.
   *
   * The caller's own account pools are listed too, by name alone: which members a pool holds, and
   * their keys, are nothing a caller needs to dispatch with it. A pool none of whose accounts can run
   * is still listed, and the doors refuse it with the reason (QueueService.accountPoolRefusal). So are
   * the Codex pools the caller is one of the people of: a shared pool (migration 0321), or somebody
   * else's own pool its owner added them to (migration 0358), which runs them on its API keys; one they
   * are not in is not named.
   */
  async listUsable(ownerId: string): Promise<UsableProvider[]> {
    const rows = await this.prisma.modelProvider.findMany({
      where: {
        // The built-in entries below already name `opencode`, `antigravity` and `cursor`; the
        // compatibility guard rows that hold those slugs are not second providers to choose between.
        slug: { notIn: COMPATIBILITY_GUARD_SLUGS },
        AND: [{ OR: [{ enabled: true }, { slug: AgentProvider.DSH }] }],
        ...(await usableProviderScope(this.prisma, ownerId)),
      },
      orderBy: [{ position: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }, { id: 'asc' }],
      select: {
        slug: true,
        label: true,
        runtime: true,
        models: true,
        defaultModel: true,
        presetSlug: true,
        followsPreset: true,
        enabled: true,
        // Read only to say which engines the key runs on; never part of the answer.
        baseUrl: true,
        apiKeyEnc: true,
      },
    });
    const pools = await this.prisma.providerPool.findMany({
      where: usablePoolScope(ownerId),
      orderBy: { createdAt: 'asc' },
      select: { id: true, slug: true, label: true, shared: true, engine: true, ownerId: true },
    });
    const codexIds = pools.filter((pool) => pool.engine === AgentProvider.CODEX).map((pool) => pool.id);
    const [accountModelRows, poolKeys] = codexIds.length
      ? await Promise.all([
          this.prisma.poolCodexLogin.findMany({ where: { poolId: { in: codexIds } }, select: { poolId: true, ...ACCOUNT_MODELS_SELECT } }),
          this.prisma.poolApiKey.findMany({ where: { poolId: { in: codexIds } }, select: { poolId: true, enabled: true, state: true } }),
        ])
      : [[], []];
    return [
      // A built-in engine carries no label: the slug is the engine's name, and it runs on itself.
      // The built-in `dsh` is DeepSeek Harness on the caller's default DeepSeek key (§3.3).
      ...Object.values(AgentProvider)
        .filter((slug) => slug !== AgentProvider.DSH || ![...rows, ...pools].some((row) => row.slug === slug))
        .map((slug) => ({ slug, runtime: slug, engines: [slug], builtin: true })),
      // Same preset resolution the pickers get, so the models named here are the ones the
      // provider currently offers rather than the copy stored when it was connected. Which
      // preset backs the row is the picker's business, not the caller's: dropped here, with the
      // endpoint and the key, which were read only to say which engines run it.
      // A key with no model of its own is not one to dispatch with (ownsNoModels): every door refuses it.
      // The pickers still list it, from listPublic, and say so.
      ...rows.filter((row) => row.enabled !== false && !ownsNoModels(row)).map((row) => {
        const { presetSlug, followsPreset, enabled, baseUrl, apiKeyEnc, ...view } = withPreset(row);
        return { ...view, engines: keyEngines({ ...row }), builtin: false };
      }),
      // A pool runs on its members' Claude subscriptions, whose models are the Claude CLI's own —
      // so, like a built-in engine, it names no model list of its own. A shared pool runs Codex on
      // OpenAI's own endpoint, whose models are the Codex CLI's; so does a pool of one's own that holds
      // a ChatGPT login the server signed in (migration 0323) — it is Codex throughout, and its account
      // is what a session on it spends.
      // With ORBIT_CLAUDE_CODEX_LOGIN_GATEWAY on, a Codex pool of the caller's own also runs Claude Code, after
      // Codex (codex-login-claude.ts); a shared pool, or one somebody else made, never does.
      ...pools.map(({ id, shared, engine, ownerId: poolOwnerId, ...pool }) => {
        const runtime = shared || engine === AgentProvider.CODEX ? AgentProvider.CODEX : AgentProvider.CLAUDE;
        const ownLogin = runtime === AgentProvider.CODEX && !shared && poolOwnerId === ownerId;
        const offered = engine === AgentProvider.CODEX
          ? poolOfferedModels(
              accountModelRows.filter((row) => row.poolId === id),
              keyCanRun(poolKeys.filter((key) => key.poolId === id)),
            )
          : null;
        return {
          ...pool, runtime, engines: credentialEngines({ kind: 'pool', engine: runtime, ownLogin }, poolTableOptions()), builtin: false,
          ...offeredModelsField(offered),
        };
      }),
      ...await this.orbitModelsUsable(ownerId),
    ];
  }

  /**
   * Orbit's own models in listUsable: for an account that accepted their free credit or pays for them, and for a person they are offered to,
   * saying that nobody has. An agent reads that here and tells its owner; it cannot accept the credit itself.
   */
  private async orbitModelsUsable(ownerId: string): Promise<UsableProvider[]> {
    if (!orbitModelsEnabled()) return [];
    if (await hasOrbitModels(this.prisma, ownerId)) return [{ ...orbitModelsEntry(), accepted: true }];
    const person = await this.prisma.user.findUnique({ where: { id: ownerId }, select: { id: true } });
    return person && !(await ownerModels(this.prisma, ownerId)).real ? [{ ...orbitModelsEntry(), accepted: false }] : [];
  }

  /** Admin management list: the SHARED (ownerId null) providers only — never another
   *  user's personal rows. Every field except the encrypted key (→ hasApiKey). */
  async listShared() {
    const rows = await this.prisma.modelProvider.findMany({
      where: { ownerId: null, slug: { notIn: COMPATIBILITY_GUARD_SLUGS } },
      orderBy: [{ position: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map((r) => this.desensitize(r));
  }

  /** What each vendor preset offers *right now*, by slug — its models and the default they resolve
   *  to, with the last models.dev refresh folded in. The connect form reads this instead of the
   *  catalogue compiled into the bundle, so what it shows a user about to connect Kimi (and probes
   *  their key with) is what their sessions will actually get. */
  presetModels() {
    return presetCatalog();
  }

  /** The caller's personal (BYOK) providers, disabled ones included — each with why it may not join an
   *  account pool (`poolRefusal`, null when it may). The browser never sees a key, so this verdict is
   *  the only way the pool form can say which rows it will turn away, and why, before anyone asks.
   *  Each row also carries `lastUsedAt`: when a session last ran on that key, or null for never
   *  (provider-last-used.ts states exactly what counts). */
  async listMine(ownerId: string) {
    const rows = await this.prisma.modelProvider.findMany({
      where: { ownerId, slug: { notIn: COMPATIBILITY_GUARD_SLUGS } },
      orderBy: [{ position: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }, { id: 'asc' }],
    });
    const lastUsed = await readLastUsed(this.prisma, ownerId, rows.map((row) => ({ id: row.id, slug: row.slug })));
    return rows.map((r) => {
      const reason = poolMemberRefusal(r);
      return {
        ...this.desensitize(r),
        poolRefusal: reason && { reason, message: POOL_MEMBER_REFUSALS[reason] },
        lastUsedAt: lastUsed.get(r.id) ?? null,
      };
    });
  }

  /** The stored key itself, decrypted — the one payload here that carries a key back to a browser,
   *  and only ever the caller's own. Nothing else can tell you which key a provider holds, so the
   *  alternative to showing it is re-pasting from the vendor to find out. Scoped like every write:
   *  a shared row, or another user's, reads as not-found. A team's is shown to nobody, the admin who
   *  typed it included: whoever could read it would keep it after leaving. */
  async revealKey(ownerId: string, id: string, actorId = ownerId) {
    const row = await this.getScoped(ownerId, id);
    if (ownerId !== actorId) {
      throw new ForbiddenException({
        code: TEAM_KEY_WRITE_ONLY,
        message: "A team's key can't be read back. Save a new one to replace it.",
      });
    }
    if (!row.apiKeyEnc) throw new NotFoundException('provider has no API key');
    return { apiKey: decryptSecret(row.apiKeyEnc) };
  }

  /** Create a provider. ownerId null = shared (admin area); set = the caller's personal one. */
  async create(ownerId: string | null, dto: CreateModelProviderDto, by: By = ownerId ?? NO_ONE) {
    // DeepSeek Harness is an engine now, not a kind of key (docs/provider-engine-contract.md §3.6): an
    // older client connecting one — the `deepseek-harness` preset, or the `dsh` runtime — is connecting
    // a DeepSeek key, and gets one. It runs on Claude Code, OpenCode and DeepSeek Harness alike, so the
    // models are DeepSeek's own list and the ones the request named (a Harness form names none) go.
    const harness = dto.runtime === AgentProvider.DSH || dto.presetSlug === HARNESS_PRESET;
    if (harness) {
      dto = {
        ...dto,
        presetSlug: DEEPSEEK_PRESET,
        runtime: AgentProvider.CLAUDE,
        followsPreset: true,
        models: undefined,
        defaultModel: undefined,
        slug: undefined,
        label: dto.label.trim() === HARNESS_LABEL ? await this.freeDeepSeekLabel(ownerId) : dto.label,
      };
    }
    const preset = this.assertPreset(dto.presetSlug);
    const runtime = dto.runtime ?? preset?.runtime ?? AgentProvider.CLAUDE;
    // Following means the catalogue supplies the models — a list sent alongside it would only be a
    // stale copy of the same thing. What's stored is then a snapshot: reads serve the preset, so it
    // only ever surfaces if we stop shipping that preset.
    const follows = !!preset && dto.followsPreset !== false;
    const models = follows
      ? catalogModels(preset!).map((m) => ({
          value: m.value,
          label: m.label,
          ...(m.contextWindow != null ? { contextWindow: m.contextWindow } : {}),
        }))
      : (dto.models ?? []);
    const base = slugBase(dto.slug ?? preset?.slug ?? dto.label);
    const data = {
      label: dto.label,
      runtime,
      baseUrl: dto.baseUrl,
      apiKeyEnc: encryptSecret(dto.apiKey),
      models: models as Prisma.InputJsonValue,
      defaultModel: (follows ? catalogDefaultModel(preset!) : dto.defaultModel) ?? dto.models?.[0]?.value ?? null,
      // Identity outlives ownership: a row that maintains its own list is still an Anthropic one.
      presetSlug: preset?.slug ?? null,
      followsPreset: follows,
      enabled: dto.enabled ?? true,
      ownerId,
    };
    assertReasoningLevels(data.runtime, models);
    const row = await this.withFreeSlug(base, (slug) =>
      withTransactionRetry(this.prisma, async (tx) => {
        const made = await tx.modelProvider.create({ data: { ...data, slug } });
        await recordForTeam(tx, ownerId, by, 'team.provider_added', { providerId: made.id, name: made.label });
        return made;
      }, loggedRetry(this.log, 'providers.create')),
    );
    this.publishChanged(ownerId, row.id);
    if (row.enabled) await wakeTeamCloudMachine(this.prisma, this.realtime, ownerId);
    return this.desensitize(row);
  }

  /**
   * Write a row under the first free slug for this base. Two people connecting the same vendor at once
   * would pick the same free slug, so a lost race just re-picks against what's now taken rather than
   * surfacing as an error about an identifier nobody chose. A pool and a provider racing for one slug
   * end the same way: migration 0265's guard refuses the loser with the same unique violation. Shared
   * pools take their slugs here too (SharedPoolsService.create).
   */
  async withFreeSlug<T>(base: string, write: (slug: string) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await write(await this.freeSlug(base));
      } catch (e) {
        const raced = e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
        if (!raced || attempt >= 4) throw e;
      }
    }
  }

  /** An unused slug for this base — see pickFreeSlug for why a collision is routine. A pool dispatches
   *  under the same field a provider does, and a retired provider name (migration 0415) still resolves
   *  to the key it was folded into, so what's taken is all three tables' slugs. */
  private async freeSlug(base: string) {
    const where = { slug: { startsWith: base } };
    const [providers, pools, aliases] = await Promise.all([
      this.prisma.modelProvider.findMany({ where, select: { slug: true } }),
      this.prisma.providerPool.findMany({ where, select: { slug: true } }),
      this.prisma.providerSlugAlias.findMany({ where, select: { slug: true } }),
    ]);
    return pickFreeSlug(
      base,
      [...providers, ...pools, ...aliases].map((r) => r.slug),
    );
  }

  /**
   * The label a DeepSeek key connected under the retired "DeepSeek Harness" name gets (§3.6, §7.2): the
   * vendor's own name, `DeepSeek`, or — when one of the same owner's DeepSeek keys already carries it —
   * `DeepSeek 2`, `DeepSeek 3`…, the first one free. Compared without case or surrounding spaces, among
   * the rows of the same vendor, as the connect page's own suggestion is (suggestProviderName).
   */
  private async freeDeepSeekLabel(ownerId: string | null): Promise<string> {
    const siblings = await this.prisma.modelProvider.findMany({
      where: { ownerId, presetSlug: DEEPSEEK_PRESET },
      select: { label: true },
    });
    const taken = new Set(siblings.map((row) => row.label.trim().toLowerCase()));
    if (!taken.has('deepseek')) return 'DeepSeek';
    for (let n = 2; ; n++) if (!taken.has(`deepseek ${n}`)) return `DeepSeek ${n}`;
  }

  /** Update a provider within one ownership scope: admins pass null (shared rows),
   *  users pass their id (their personal rows). Cross-scope ids read as not-found. */
  async update(ownerId: string | null, id: string, dto: UpdateModelProviderDto, by: By = ownerId ?? NO_ONE) {
    const current = await this.getScoped(ownerId, id);
    const runtime = dto.runtime ?? current.runtime;
    // DeepSeek Harness is an engine, not a protocol: a key does not become one (§3.6, §3.7).
    if (dto.runtime === AgentProvider.DSH && current.runtime !== AgentProvider.DSH) throw dshRuntimeRetired();
    if (runtime !== AgentProvider.DSH) assertReasoningLevels(runtime, dto.models ?? current.models);
    const data: Prisma.ModelProviderUpdateInput = {
      label: dto.label,
      runtime: dto.runtime,
      baseUrl: dto.baseUrl,
      defaultModel: dto.defaultModel,
      enabled: dto.enabled,
    };
    if (dto.models) data.models = dto.models as Prisma.InputJsonValue;
    // False hands the model list back to the row (the caller edited it); true takes the preset's
    // again. The vendor identity isn't editable — it's what the provider was created from.
    if (dto.followsPreset !== undefined) data.followsPreset = dto.followsPreset;
    // Only re-encrypt when a new key is supplied; an omitted key keeps the stored one.
    const apiKeyEnc = dto.apiKey ? encryptSecret(dto.apiKey) : undefined;
    if (apiKeyEnc) data.apiKeyEnc = apiKeyEnc;
    // A Cursor key's last check was of the key it held then (recordCursorKeyCheck): a new key, or a row
    // moved off Cursor's dialect, has not been checked.
    if (apiKeyEnc || (dto.runtime && dto.runtime !== current.runtime)) {
      data.keyCheckState = null;
      data.keyCheckedAt = null;
    }
    // So is a budget OpenAI said was spent (the /api/gw/anthropic gateway's, migration 0612): a new key's.
    if (apiKeyEnc) data.spentUntil = null;
    await this.assertPoolMemberEdit(current, {
      ...current,
      runtime: dto.runtime ?? current.runtime,
      baseUrl: dto.baseUrl ?? current.baseUrl,
      apiKeyEnc: apiKeyEnc ?? current.apiKeyEnc,
    });
    const protocolMoves = !!dto.runtime && dto.runtime !== current.runtime;
    const endpointMoves = !!dto.baseUrl && dto.baseUrl !== current.baseUrl;
    if (protocolMoves || endpointMoves || apiKeyEnc) {
      // An edit that would leave a session or a task pin on an engine this key no longer runs is
      // refused while they use it (§3.6): what runs a session is its engine, so a key may not change
      // its protocol, its endpoint (one that stops being DeepSeek's strands DeepSeek Harness) or its
      // secret (a Claude subscription token runs nowhere but Claude Code) out from under them.
      const runs = credentialEngines(keyCredential(
        { runtime, presetSlug: current.presetSlug, baseUrl: dto.baseUrl ?? current.baseUrl, apiKeyEnc: apiKeyEnc ?? current.apiKeyEnc },
        dto.apiKey,
      ), engineTableOptions(dto.baseUrl ?? current.baseUrl));
      const stranded = (await readKeyUsage(this.prisma, current)).engines.filter((e) => !runs.includes(e.engine));
      if (stranded.length > 0) {
        throw dialectInUse(current.label, stranded, protocolMoves ? 'protocol' : endpointMoves ? 'endpoint' : 'key');
      }
      await this.recordSessionEngines(current);
    }
    const row = await withTransactionRetry(this.prisma, async (tx) => {
      const written = await tx.modelProvider.update({ where: { id }, data });
      const fields = changedFields(dto, {
        label: 'name', runtime: 'protocol', baseUrl: 'endpoint', apiKey: 'key', models: 'models', followsPreset: 'models',
        defaultModel: 'default model', enabled: dto.enabled ? 'turned on' : 'turned off',
      }, { ...current, apiKey: undefined });
      if (fields.length > 0) await recordForTeam(tx, ownerId, by, 'team.provider_updated', { providerId: id, name: written.label, fields });
      return written;
    }, loggedRetry(this.log, 'providers.update'));
    // A key saved again may be the fix for a block on it (docs/routing-account-health-design.md §6.3): its trial is due
    // now; the ladder is kept. A key's health is its owner's, so a shared key has none to make due.
    if (apiKeyEnc && row.ownerId) await makeTrialDue(this.prisma, row.ownerId, { providerId: row.id });
    // A key switched off, given a new secret or moved to another endpoint or protocol: the tokens Claude Code
    // sessions on it run with through the gateway stop at once (docs/claude-engine-openai-gateway-design.md
    // §4.2). The session's next claim mints a token on the key as it now is.
    // Only an OpenAI or OpenAI-compatible key ever has such tokens.
    if (gatewayKeyDialect(current.runtime) && (dto.enabled === false || apiKeyEnc || protocolMoves || endpointMoves)) {
      await revokeKeyGatewayTokens(this.prisma, row.id);
    }
    this.publishChanged(ownerId, row.id);
    if (row.enabled) await wakeTeamCloudMachine(this.prisma, this.realtime, ownerId);
    return this.desensitize(row);
  }

  /**
   * Set or clear (null) the owner's SubAgent tier for one model of one of their own keys (docs/subagent-design.md
   * §4.2, §7). Only a model the key lists and the catalogue gives no tier: the catalogue's tier stands, and a
   * tier for a model the key does not offer would route nothing. Until one is set the model is not routed onto.
   */
  async setModelTier(ownerId: string, id: string, model: string, tier: 'S' | 'M' | 'L' | 'XL' | null, by: By = ownerId) {
    const current = await this.getScoped(ownerId, id);
    const listed = (withPreset(current).models as unknown as ProviderPresetModel[] | null) ?? [];
    if (!Array.isArray(listed) || !listed.some((entry) => entry?.value === model)) {
      throw new BadRequestException({ code: 'MODEL_NOT_LISTED', message: `${current.label} does not list ${model}` });
    }
    const preset = providerPreset(current.presetSlug);
    if (preset && catalogModels(preset).some((entry) => entry.value === model && entry.tier)) {
      throw new BadRequestException({ code: 'TIER_FROM_CATALOGUE', message: `${model} takes its tier from the catalogue` });
    }
    // The model's own key of the map, set or removed inside the statement: two tiers set at once on one key's
    // models cannot overwrite each other the way reading the map and writing it back would.
    await withTransactionRetry(this.prisma, async (tx) => {
      await tx.$executeRaw`
        UPDATE "model_provider"
           SET "model_tiers" = CASE WHEN ${tier}::text IS NULL
                                 THEN "model_tiers" - ${model}::text
                               ELSE "model_tiers" || jsonb_build_object(${model}::text, ${tier}::text)
                               END
         WHERE "id" = ${current.id}::uuid`;
      await recordForTeam(tx, ownerId, by, 'team.provider_updated', { providerId: current.id, name: current.label, fields: [`tier of ${model}`] });
    }, loggedRetry(this.log, 'providers.setModelTier'));
    this.publishChanged(ownerId, current.id);
    return this.desensitize(await this.prisma.modelProvider.findUniqueOrThrow({ where: { id: current.id } }));
  }

  /**
   * Set or clear (null) the owner's SubAgent tier for one model of a built-in engine's catalogue
   * (docs/subagent-design.md §4.2, §7): `UserPreferences.builtinModelTiers[engine][model]`, which overrides the
   * model tier table for that model on that engine. A tier is set only for a model one
   * of the owner's runners reports for that engine; a clear is always taken.
   */
  async setBuiltinModelTier(ownerId: string, engine: string, model: string, tier: 'S' | 'M' | 'L' | 'XL' | null) {
    if (!isEngine(engine)) throw new NotFoundException('engine not found');
    if (tier !== null) {
      const runners = await this.prisma.runner.findMany({
        where: { ownerId, modelCatalog: { not: Prisma.DbNull } },
        select: { modelCatalog: true },
      });
      const reported = runners.some(({ modelCatalog }) => {
        const rows = (modelCatalog as Record<string, unknown> | null)?.[engine];
        return Array.isArray(rows) && rows.some((row) => (row as { value?: unknown } | null)?.value === model);
      });
      if (!reported) {
        throw new BadRequestException({ code: 'MODEL_NOT_LISTED', message: `${ENGINE_CLI_NAMES[engine]} does not list ${model}` });
      }
    }
    // The model's own key, set or removed inside the statement, as setModelTier does: two tiers set at once
    // cannot overwrite each other. A map that is not an object is replaced.
    await this.prisma.$executeRaw`
      UPDATE "user"
         SET "preferences" = jsonb_set(
               CASE WHEN jsonb_typeof("preferences") = 'object' THEN "preferences" ELSE '{}'::jsonb END,
               '{builtinModelTiers}',
               CASE WHEN ${tier}::text IS NULL
                 THEN CASE WHEN jsonb_typeof("preferences"->'builtinModelTiers') = 'object'
                        THEN "preferences"->'builtinModelTiers' #- ARRAY[${engine}::text, ${model}::text]
                        ELSE '{}'::jsonb END
               ELSE (CASE WHEN jsonb_typeof("preferences"->'builtinModelTiers') = 'object'
                       THEN "preferences"->'builtinModelTiers' ELSE '{}'::jsonb END)
                    || jsonb_build_object(${engine}::text,
                         (CASE WHEN jsonb_typeof("preferences"->'builtinModelTiers'->${engine}::text) = 'object'
                            THEN "preferences"->'builtinModelTiers'->${engine}::text ELSE '{}'::jsonb END)
                         || jsonb_build_object(${model}::text, ${tier}::text))
               END)
       WHERE "id" = ${ownerId}::uuid`;
    this.publishChanged(ownerId, engine);
    return { engine, model, tier };
  }

  /** The id of one of the caller's own providers, found by the slug `orbit provider list` shows — the
   *  handle the runner's write doors take, since that list carries no id. Scoped like every write: a
   *  shared row, or another user's, reads as not-found. */
  async idOfMine(ownerId: string, slug: string): Promise<string> {
    const row = await this.prisma.modelProvider.findFirst({
      where: { ownerId, slug: { equals: slug, notIn: COMPATIBILITY_GUARD_SLUGS } },
      select: { id: true },
    });
    if (!row) throw new NotFoundException('provider not found');
    return row.id;
  }

  /**
   * How one of the caller's own keys is in use, per engine: its open sessions and the task pins naming it
   * (readKeyUsage) — what a client asks before disabling or deleting the key, which every one of them
   * on every engine then waits on. The same read the refusal to change a key in use asks. Scoped like
   * every write: a shared row, or another user's, reads as not-found.
   */
  async usage(ownerId: string, id: string): Promise<ProviderKeyUsage> {
    const row = await this.getScoped(ownerId, id);
    return { providerId: row.id, ...(await readKeyUsage(this.prisma, row)) };
  }

  /**
   * What Cursor CLI on a runner answered `agent models` with, asked with the Cursor key one of that
   * runner's sessions is dispatched on (docs/cursor-runtime-contract.md §9): kept on the key as its last
   * check, which is what tells a key Cursor refuses apart from a Cursor API that could not be reached —
   * the CLI's own handshake succeeds either way, and `session/new` refuses both with one -32603 (§12).
   *
   * Only from the runner the session is assigned to, and only about a Cursor key the session runs Cursor
   * CLI on. The runner names the key it checked by its fingerprint (keyFingerprint), and the answer is
   * kept only while the row still holds that key: one about a key replaced since is about nothing here.
   * Anything else changes nothing and says so (`recorded: false`).
   */
  async recordCursorKeyCheck(
    runnerId: string,
    sessionId: string,
    report: { state?: unknown; keyFingerprint?: unknown },
    /** The runner's account, so another account's landing id is not answered as one. */
    ownerId?: string,
  ): Promise<{ recorded: boolean }> {
    const state = report?.state as CursorKeyCheckState;
    if (!CURSOR_KEY_CHECK_STATES.includes(state)) throw new BadRequestException('Unknown Cursor key check state');
    const fingerprint = report.keyFingerprint;
    if (typeof fingerprint !== 'string' || !/^[0-9a-f]{16}$/.test(fingerprint)) {
      throw new BadRequestException('keyFingerprint must be the 16 hex digits of the checked key\'s fingerprint');
    }
    const session = await this.prisma.session.findUnique({
      where: { id: sessionId },
      select: { assignedRunnerId: true, ownerId: true, provider: true, providerBuiltin: true, engine: true, sessionKind: true },
    });
    // Before the ownership answer, but only for a row of this runner's own account: another
    // account's landing id is answered exactly as any other id of theirs (§2.9 LS6 + tenant scope).
    if (session && (ownerId === undefined || session.ownerId === ownerId)) assertEngineSession(session);
    if (!session || session.assignedRunnerId !== runnerId) {
      throw new ForbiddenException('session does not belong to this runner');
    }
    if (session.engine !== AgentProvider.CURSOR) return { recorded: false };
    const credential = await storedCredential(this.prisma, session);
    if (credential?.kind !== 'key' || keyDialect(credential.row.runtime) !== 'cursor') return { recorded: false };
    const row = credential.row;
    let key: string;
    try {
      key = decryptSecret(row.apiKeyEnc);
    } catch {
      return { recorded: false };
    }
    if (keyFingerprint(key) !== fingerprint) return { recorded: false };
    // Compare-and-set on the key read: one saved since the runner checked this one is not what it checked.
    const { count } = await this.prisma.modelProvider.updateMany({
      where: { id: row.id, apiKeyEnc: row.apiKeyEnc, runtime: AgentProvider.CURSOR },
      data: { keyCheckState: state, keyCheckedAt: new Date() },
    });
    if (count > 0) this.publishChanged(row.ownerId, row.id);
    return { recorded: count > 0 };
  }

  /**
   * Check one of the caller's own Cursor keys again ("Check Again"): asked of a runner of theirs as a key
   * being connected is (checkCursorKey), and what Cursor answered kept on the key as its last check, by
   * recordCursorKeyCheck's rule — a compare-and-set on the ciphertext read before asking, so an answer
   * about a key replaced while it was being checked is kept on nothing. NO_RUNNER keeps nothing: no check
   * was made. Scoped like every write: a shared row, or another user's, reads as not-found.
   */
  async recheckCursorKey(ownerId: string, id: string): Promise<CursorKeyRecheckAnswer> {
    const row = await this.getScoped(ownerId, id);
    if (keyDialect(row.runtime) !== 'cursor') {
      throw new BadRequestException({ code: 'NOT_A_CURSOR_KEY', message: 'Only a Cursor API key is checked on a runner' });
    }
    let key: string;
    try {
      key = decryptSecret(row.apiKeyEnc).trim();
    } catch {
      throw new ConflictException('This key cannot be read here any more; save it again');
    }
    const { outcome, why } = await this.checkCursorKey(ownerId, key);
    let recorded = false;
    if (outcome !== 'NO_RUNNER') {
      const { count } = await this.prisma.modelProvider.updateMany({
        where: { id: row.id, apiKeyEnc: row.apiKeyEnc, runtime: AgentProvider.CURSOR },
        data: { keyCheckState: outcome, keyCheckedAt: new Date() },
      });
      recorded = count > 0;
      if (recorded) this.publishChanged(row.ownerId, row.id);
    }
    const now = await this.prisma.modelProvider.findUnique({
      where: { id: row.id },
      select: { keyCheckState: true, keyCheckedAt: true },
    });
    return {
      ...cursorKeyCheckAnswer(outcome, why, true),
      recorded,
      keyCheckState: (now?.keyCheckState as CursorKeyCheckState | null | undefined) ?? null,
      keyCheckedAt: now?.keyCheckedAt?.toISOString() ?? null,
    };
  }

  /** A runner's answer to a Cursor key it was handed to check (POST /runner/cursor-key-check-result):
   *  settles the check somebody is waiting on, when it is that runner's and about that key — here, or in the
   *  apiserver process that waits on it when the gateway forwarded the answer to another (answerAnywhere). */
  async answerCursorKeyCheck(
    runnerId: string,
    result: { checkId: string; state: string; keyFingerprint: string },
  ): Promise<{ accepted: boolean }> {
    return { accepted: await cursorKeyCheckRelay.answerAnywhere(runnerId, result) };
  }

  /**
   * Whether Cursor accepts `apiKey`, asked of a runner of `ownerId`'s by Cursor CLI's `agent models`
   * (cursor-key-check-relay.ts): the most recently heard from of those that can ask, woken to take it on a
   * heartbeat now. NO_RUNNER, and why, when none can, when they are all busy checking other keys, or when
   * the one asked did not answer in time.
   */
  private async checkCursorKey(
    ownerId: string,
    apiKey: string,
  ): Promise<{ outcome: CursorKeyCheckOutcome; why?: CursorKeyCheckMiss }> {
    const runners = await this.prisma.runner.findMany({
      where: { ownerId },
      select: { id: true, status: true, ...RUNNER_BEATS, capabilities: true, capabilitiesReportedAt: true, engines: true },
    });
    const checkers = cursorKeyCheckers(runners);
    if (checkers.length === 0) return { outcome: 'NO_RUNNER', why: 'none' };
    const runner = checkers.find((r) => cursorKeyCheckRelay.hasRoom(r.id));
    if (!runner) return { outcome: 'NO_RUNNER', why: 'busy' };
    const answer = cursorKeyCheckRelay.ask(runner.id, apiKey);
    this.realtime.notifyRunnerWake(runner.id);
    const state = await answer;
    return state ? { outcome: state } : { outcome: 'NO_RUNNER', why: 'silent' };
  }

  /**
   * Delete a key. Allowed whatever used it (§3.6): a session keeps the engine it runs on — recorded
   * first for one an older replica wrote — and waits, as on a disabled key, until it is moved onto
   * another credential that engine runs; it never falls back to the runner's own sign-in. The retired
   * names that resolved to the key go with it (provider_slug_alias, ON DELETE CASCADE).
   */
  async remove(ownerId: string | null, id: string, by: By = ownerId ?? NO_ONE) {
    const current = await this.getScoped(ownerId, id);
    await this.recordSessionEngines(current);
    await withTransactionRetry(this.prisma, async (tx) => {
      await tx.modelProvider.delete({ where: { id } });
      await recordForTeam(tx, ownerId, by, 'team.provider_removed', { providerId: id, name: current.label });
    }, loggedRetry(this.log, 'providers.remove'));
    this.publishChanged(ownerId, id);
    return { ok: true };
  }

  /** The caller's account pools, each with the providers in it and where each of them stands — the one
   *  pool read that asks after quota (poolViews). */
  async listPools(ownerId: string) {
    const rows = await this.prisma.providerPool.findMany({
      // A shared pool is its people's, read on its own page (SharedPoolsService).
      where: { ownerId, shared: false },
      orderBy: { createdAt: 'asc' },
      select: POOL_QUOTA_SELECT,
    });
    return this.poolViews(ownerId, rows);
  }

  /** An account pool of the caller's own providers: one more slug to dispatch with, taken from the
   *  namespace the providers' slugs come from. Its members keep theirs.
   *
   *  A pool may instead be created on Codex (migration 0323): a pool of the caller's own that holds the
   *  ChatGPT logins this server signs in and keeps, and starts with no members at all — each account is
   *  added by the sign-in (CodexLoginService), never as a provider, so one that names providers is
   *  refused rather than quietly emptied of them. It starts with its owner among its people, as its ADMIN
   *  (migration 0358): the row the pool page's doors find them by when they add people and API keys to it
   *  (SharedPoolsService). One made in a team is the team's pool, a shared one, whose people are the team's
   *  members (docs/team-design.md §6.2, migration 2401). */
  async createPool(ownerId: string, dto: CreateProviderPoolDto, actorId = ownerId, by: By = actorId) {
    const providerIds = [...new Set(dto.providerIds ?? [])];
    const engine = dto.engine ?? AgentProvider.CLAUDE;
    if (engine === AgentProvider.CODEX && providerIds.length) {
      throw new BadRequestException({
        code: 'POOL_ENGINE_MEMBERS',
        message: 'a Codex pool of your own runs on a ChatGPT login, not on providers — leave providerIds empty',
      });
    }
    await this.assertPoolMembers(ownerId, providerIds);
    const pool = await this.withFreeSlug(slugBase(dto.label), (slug) =>
      withTransactionRetry(this.prisma, async (tx) => {
        const made = await tx.providerPool.create({
          data: {
            slug,
            label: dto.label,
            ownerId,
            engine,
            members: { createMany: { data: providerIds.map((providerId) => ({ providerId })) } },
            ...(engine !== AgentProvider.CODEX ? {}
              : actorId === ownerId ? { people: { create: { userId: ownerId, role: 'ADMIN' } } } : { shared: true }),
          },
          select: POOL_SELECT,
        });
        await recordForTeam(tx, ownerId, by, 'team.pool_added', { poolId: made.id, pool: made.label });
        return made;
      }, loggedRetry(this.log, 'providers.createPool')),
    );
    this.publishChanged(ownerId, pool.id);
    if (providerIds.length > 0) await wakeTeamCloudMachine(this.prisma, this.realtime, ownerId);
    // A pool is made with no ChatGPT login in it: every one is signed in afterwards (CodexLoginService).
    return poolView(pool, []);
  }

  /** One of the caller's pools, as its page reads it — the members it holds and where each of them
   *  stands, or the ChatGPT account a Codex pool of theirs runs on. Another owner's is not found, and
   *  neither is a shared pool's, which is read on its own page (SharedPoolsService). */
  async getPool(ownerId: string, id: string) {
    const pool = await this.prisma.providerPool.findFirst({
      where: { id, ownerId, shared: false },
      select: POOL_QUOTA_SELECT,
    });
    if (!pool) throw new NotFoundException('pool not found');
    return (await this.poolViews(ownerId, [pool]))[0];
  }

  /** Put one of the caller's providers into one of their pools. Adding a member again changes nothing. */
  async addPoolMember(ownerId: string, poolId: string, providerId: string, by: By = ownerId) {
    const { label } = await this.getScopedPool(ownerId, poolId);
    await this.assertPoolMembers(ownerId, [providerId]);
    await withTransactionRetry(this.prisma, async (tx) => {
      const { count } = await tx.providerPoolMember.createMany({
        data: [{ poolId, providerId, ownerId }],
        skipDuplicates: true,
      });
      if (count > 0) await recordForTeam(tx, ownerId, by, 'team.pool_member_added', () => this.memberNamed(tx, label, poolId, providerId));
    }, loggedRetry(this.log, 'providers.addPoolMember'));
    this.publishChanged(ownerId, poolId);
    await wakeTeamCloudMachine(this.prisma, this.realtime, ownerId);
    return this.getScopedPool(ownerId, poolId);
  }

  /** Take a provider out of a pool; the provider itself is untouched. */
  async removePoolMember(ownerId: string, poolId: string, providerId: string, by: By = ownerId) {
    const { label } = await this.getScopedPool(ownerId, poolId);
    await withTransactionRetry(this.prisma, async (tx) => {
      const { count } = await tx.providerPoolMember.deleteMany({ where: { poolId, providerId, ownerId } });
      if (count > 0) await recordForTeam(tx, ownerId, by, 'team.pool_member_removed', () => this.memberNamed(tx, label, poolId, providerId));
    }, loggedRetry(this.log, 'providers.removePoolMember'));
    this.publishChanged(ownerId, poolId);
    await wakeTeamCloudMachine(this.prisma, this.realtime, ownerId);
    return this.getScopedPool(ownerId, poolId);
  }

  /** A pool's member as the team's audit log names it. */
  private async memberNamed(tx: Prisma.TransactionClient, pool: string, poolId: string, providerId: string) {
    const member = await tx.modelProvider.findUnique({ where: { id: providerId }, select: { label: true } });
    return { poolId, pool, providerId, name: member?.label };
  }

  /** Pause just this pool membership; signing in and quota are independent of this control. */
  async pausePoolMember(userId: string, poolId: string, memberId: string, durationMinutes: number | null, by: By = userId) {
    accountPauseUntil(durationMinutes); // Validate before looking up any account.
    const result = await this.prisma.$transaction(async (tx) => {
      const pool = await tx.providerPool.findFirst({
        where: { id: poolId, ...usablePoolScope(userId) },
        select: { ownerId: true, label: true, engine: true, people: { select: { userId: true, role: true } } },
      });
      if (!pool) throw new NotFoundException('pool not found');
      const admin = pool.ownerId === userId || pool.people.some((person) => person.userId === userId && person.role === 'ADMIN');
      type PauseRow = { pausedAt: Date | null; pausedUntil: Date | null };
      // Set the cutoff only AFTER acquiring the row lock: a turn delivered while this write waited
      // belongs to the active turn, and must still finish. Extending a live pause keeps its cutoff.
      const dataFor = (rows: PauseRow[]) => {
        const row = rows[0];
        if (!row) throw new NotFoundException('account not found');
        const now = new Date();
        const pausedUntil = accountPauseUntil(durationMinutes, now);
        return {
          pausedAt: pausedUntil ? (row.pausedUntil && row.pausedUntil > now ? row.pausedAt ?? now : now) : null,
          pausedUntil,
        };
      };
      let data: PauseRow;
      if (memberId.startsWith('login:')) {
        const rows = await tx.poolCodexLogin.findMany({ where: { poolId }, select: { accountId: true, userId: true } });
        const named = rows.filter((row) => maskedAccount(row.accountId) === memberId.slice(6));
        if (named.length > 1) throw new ConflictException('More than one account has this fingerprint');
        if (!named.length) throw new NotFoundException('account not found');
        if (!admin && named[0].userId !== userId) throw new ForbiddenException('Only the contributor or a pool admin can pause this account');
        data = dataFor(await tx.$queryRaw<PauseRow[]>`
          SELECT "paused_at" AS "pausedAt", "paused_until" AS "pausedUntil" FROM "pool_codex_login"
          WHERE "pool_id" = ${poolId}::uuid AND "account_id" = ${named[0].accountId} FOR UPDATE`);
        await tx.poolCodexLogin.update({ where: { poolId_accountId: { poolId, accountId: named[0].accountId } }, data });
      } else {
        const id = new PublicIdPipe().transform(memberId, { type: 'param', data: 'memberId' }) as string;
        if (pool.engine === AgentProvider.CLAUDE) {
          if (pool.ownerId !== userId) throw new NotFoundException('pool not found');
          data = dataFor(await tx.$queryRaw<PauseRow[]>`
            SELECT "paused_at" AS "pausedAt", "paused_until" AS "pausedUntil" FROM "provider_pool_member"
            WHERE "pool_id" = ${poolId}::uuid AND "provider_id" = ${id}::uuid AND "owner_id" = ${userId}::uuid FOR UPDATE`);
          await tx.providerPoolMember.update({ where: { poolId_providerId: { poolId, providerId: id } }, data });
        } else {
          const key = await tx.poolApiKey.findFirst({ where: { id, poolId }, select: { contributorId: true } });
          if (!key) throw new NotFoundException('account not found');
          if (!admin && key.contributorId !== userId) throw new ForbiddenException('Only the contributor or a pool admin can pause this account');
          data = dataFor(await tx.$queryRaw<PauseRow[]>`
            SELECT "paused_at" AS "pausedAt", "paused_until" AS "pausedUntil" FROM "pool_api_key"
            WHERE "pool_id" = ${poolId}::uuid AND "id" = ${id}::uuid FOR UPDATE`);
          await tx.poolApiKey.update({ where: { id }, data });
        }
      }
      await recordForTeam(tx, pool.ownerId === userId ? userId : null, by, 'team.pool_member_updated', {
        poolId, pool: pool.label, fields: [data.pausedUntil ? 'paused' : 'resumed'],
      });
      return { pausedUntil: data.pausedUntil?.toISOString() ?? null, people: [pool.ownerId, ...pool.people.map((person) => person.userId)] };
    });
    for (const id of new Set(result.people)) this.publishChanged(id, poolId);
    return { pausedUntil: result.pausedUntil };
  }

  /** Delete a pool. Its members are providers in their own right and stay as they are. */
  async removePool(ownerId: string, id: string, by: By = ownerId) {
    const { label } = await this.getScopedPool(ownerId, id);
    await withTransactionRetry(this.prisma, async (tx) => {
      await tx.providerPool.delete({ where: { id } });
      await recordForTeam(tx, ownerId, by, 'team.pool_removed', { poolId: id, pool: label });
    }, loggedRetry(this.log, 'providers.removePool'));
    this.publishChanged(ownerId, id);
    return { ok: true };
  }

  /** Push a provider change to the clients whose picker it affects: just the owner for a personal
   *  row, everyone for a shared one (ownerId null = the admin-managed catalog). */
  /**
   * Record the engine of every session on this key that has none recorded yet — one an older API
   * replica wrote — before the key's protocol, endpoint or secret changes, or the key goes. Such a
   * session's engine is derived from the key's runtime (providers/session-engine.ts), so after the
   * change it would be derived from the new protocol, or from nothing: no edit of a key may move a
   * session onto another CLI (docs/provider-engine-contract.md §1.1, §3.6). Ahead of the edit and
   * not atomic with it: a session it records keeps the engine it already ran on whether or not the
   * edit then lands. Every session of the key's owner names it by slug; a shared key's, anyone's.
   */
  private async recordSessionEngines(row: { slug: string; runtime: string; ownerId: string | null }): Promise<void> {
    const engine = keyRowEngine(row.runtime);
    if (!engine) return;
    await this.prisma.$executeRaw`
      UPDATE "session" SET "engine" = ${engine}
      WHERE "engine" IS NULL AND "provider" = ${row.slug} AND NOT "provider_builtin"
        AND (${row.ownerId}::uuid IS NULL OR "owner_id" = ${row.ownerId}::uuid)
    `;
  }

  private publishChanged(ownerId: string | null, id: string): void {
    if (ownerId) this.realtime.publishForUser(ownerId, RunEventType.PROVIDER_CHANGED, id);
    else this.realtime.publishForAllUsers(RunEventType.PROVIDER_CHANGED, id);
  }

  /**
   * Test one of the owner's own saved keys with the key it holds — turned off or not — on the model a
   * session would get (or `model`), exactly as testConnection tests a typed one
   * (docs/mocks/provider-connect-fix-with-agent). The web's Test and enable asks it before turning a
   * key back on; an agent fixing a key asks it, by slug, after its change is confirmed. It changes
   * nothing on the key, and the key never leaves this side: what the endpoint answered is handed back
   * with every copy of it taken out, since an error body can echo the credential it was sent.
   */
  async testStored(ownerId: string, id: string, model?: string) {
    const row = await this.getScoped(ownerId, id);
    const view = withPreset(row);
    const listed = Array.isArray(view.models) ? (view.models as Array<{ value?: unknown }>) : [];
    const probeModel =
      model?.trim() ||
      view.defaultModel ||
      listed.map((m) => (typeof m?.value === 'string' ? m.value.trim() : '')).find(Boolean) ||
      '';
    if (!probeModel && row.runtime !== AgentProvider.CURSOR) {
      return { ok: false, message: 'this key has no models configured: add one before testing it', enabled: row.enabled };
    }
    const apiKey = decryptSecret(row.apiKeyEnc);
    const scrub = (text: string | undefined) => (text && apiKey ? text.split(apiKey).join('[redacted]') : text);
    const answer = await this.testConnection({ baseUrl: row.baseUrl, apiKey, model: probeModel, runtime: row.runtime }, ownerId);
    return {
      ...answer,
      message: scrub(answer.message) ?? '',
      ...(answer.note ? { note: scrub(answer.note) } : {}),
      ...(probeModel ? { model: probeModel } : {}),
      enabled: row.enabled,
    };
  }

  /**
   * Probe a provider before it's saved: one minimal request on the endpoint the borrowed runtime
   * will actually call, with the same auth that runtime injects — POST {baseUrl}/v1/messages for
   * claude, POST {baseUrl}/responses for codex, POST {baseUrl}/chat/completions for kimi, each with
   * a `Bearer` key, and POST {baseUrl}/v1beta/models/{model}:generateContent with `x-goog-api-key`
   * for antigravity: the Gemini API's own method, whose streaming twin is what agy calls.
   * Stateless — the browser passes the freshly-typed key, nothing is persisted. Never throws on a
   * network/HTTP failure; returns a structured verdict the picker renders inline.
   *
   * The probe is the key's protocol's, whichever engine it will run on: a DeepSeek key speaks
   * Anthropic's on Claude Code, OpenCode and DeepSeek Harness alike, so one sent as the retired `dsh`
   * runtime is probed exactly as one sent as `claude` (docs/provider-engine-contract.md §3.7).
   */
  async testConnection(
    dto: {
      baseUrl: string;
      apiKey: string;
      model?: string;
      runtime?: string;
    },
    ownerId?: string,
  ): Promise<{
    ok: boolean;
    status?: number;
    message: string;
    keyCheck?: CursorKeyCheckOutcome;
    /** Set when the key works but the model could not answer: why, shown beside "Key accepted" before it is saved. */
    note?: string;
    /** The vendor's other platform, when the key this one refused works there. */
    region?: { id: string; label: string; baseUrl: string };
  }> {
    // A Cursor key is no model API this side can probe, and is never sent anywhere from here: a runner of
    // the caller's asks Cursor CLI's `agent models` with it (checkCursorKey).
    if (dto.runtime === AgentProvider.CURSOR) {
      const key = dto.apiKey.trim();
      if (!key) throw new BadRequestException('Paste the Cursor API key to check');
      // Checked on a runner of the caller's own: asked on nobody's behalf, there is none to ask.
      const { outcome, why } = ownerId
        ? await this.checkCursorKey(ownerId, key)
        : { outcome: 'NO_RUNNER' as const, why: 'none' as const };
      return cursorKeyCheckAnswer(outcome, why, false);
    }
    const base = this.assertTestableUrl(dto.baseUrl).replace(/\/+$/, '');
    const model = (dto.model ?? '').trim();
    if (!model) throw new BadRequestException('add a model before testing');
    // The path the runtime's CLI will call, not merely the vendor's family: codex and kimi both
    // point at an OpenAI-compatible base URL, but only kimi still speaks Chat Completions. Codex
    // has nothing but the Responses API (it removed Chat Completions in February 2026, and the
    // runner configures it with wire_api="responses"), so a codex probe that asked /chat/completions
    // would pass an endpoint — Gemini's OpenAI-compatible one is exactly this — that every session
    // on it then fails against.
    const isGemini = dto.runtime === 'antigravity';
    const isResponses = dto.runtime === 'codex' || dto.runtime === 'grok';
    const isOpenAIDialect = isResponses || dto.runtime === 'kimi';
    const isAnthropic = !isGemini && !isOpenAIDialect;
    const endpointOf = (root: string) =>
      isGemini
        ? `${root}/v1beta/models/${encodeURIComponent(geminiApiModel(model))}:generateContent`
        : isResponses
          ? `${root}/responses`
          : isOpenAIDialect
            ? `${root}/chat/completions`
            : `${root}/v1/messages`;
    // The Gemini API takes its key in a header of its own, which is the one agy sends.
    const headers: Record<string, string> = isGemini
      ? { 'Content-Type': 'application/json', 'x-goog-api-key': dto.apiKey }
      : { 'Content-Type': 'application/json', Authorization: `Bearer ${dto.apiKey}` };
    if (isAnthropic) headers['anthropic-version'] = '2023-06-01';
    // A subscription OAuth token (sk-ant-oat…, what `claude` stores after a browser login) is only
    // served for requests that identify as Claude Code, which the CLI does through its system
    // prompt. Without it Anthropic turns such a token away with a 429 whose message is the literal
    // string "Error" — so a key that drives sessions perfectly well failed the probe. Send what the
    // runtime sends, so the probe is no stricter than the session it is standing in for.
    // The Responses API spells it differently and refuses a cap under 16 output tokens; Gemini
    // names the model in the path rather than the body.
    const body: Record<string, unknown> = isGemini
      ? { contents: [{ role: 'user', parts: [{ text: 'ping' }] }], generationConfig: { maxOutputTokens: 1 } }
      : isResponses
        ? { model, input: 'ping', max_output_tokens: 16 }
        : { model, max_tokens: 1, messages: [{ role: 'user', content: 'ping' }] };
    if (isAnthropic) body.system = "You are Claude Code, Anthropic's official CLI for Claude.";
    const send = (root: string) =>
      fetch(endpointOf(root), {
        method: 'POST',
        redirect: 'manual',
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(8000),
      });
    // The probe's answer otherwise reaches only the form, so a failure an owner reports (Google's
    // 503 "high demand") left nothing on the server to look up. Never the key.
    const failed = <T extends { ok: false; status?: number; message: string }>(r: T): T => {
      this.log.warn(
        `connection test failed: owner=${ownerId ?? '-'} runtime=${dto.runtime ?? '-'} host=${new URL(base).host} ` +
          `model=${model} status=${r.status ?? '-'} — ${r.message}`,
      );
      return r;
    };
    try {
      const resp = await send(base);
      if (resp.ok) return { ok: true, status: resp.status, message: 'Connected' };
      // Google answers 503 when a model is overloaded and 429 when its requests run out, and both say
      // nothing about the key — a refused key is a 400 (API_KEY_INVALID). Ask about the key alone:
      // listing models spends nothing, and works even on an account whose credits are used up.
      if (isGemini && (resp.status === 429 || resp.status >= 500)) {
        const keyOk = await fetch(`${base}/v1beta/models?pageSize=1`, {
          method: 'GET',
          redirect: 'manual',
          headers: { 'x-goog-api-key': dto.apiKey },
          signal: AbortSignal.timeout(8000),
        })
          .then((r) => r.ok)
          .catch(() => false);
        if (keyOk) {
          const why = resp.status === 503 ? 'is busy' : resp.status === 429 ? 'has no requests left' : "isn't answering";
          return {
            ok: true,
            status: resp.status,
            message: 'Connected',
            note: `Google says ${model} ${why} right now (HTTP ${resp.status}), so the test got no answer. Sessions on it may need to retry or use another model.`,
          };
        }
      }
      if (resp.status === 401 || resp.status === 403) {
        return failed({ ok: false, status: resp.status, ...(await this.refusedKeyElsewhere(base, send)) });
      }
      if (resp.status === 404) {
        // For codex a 404 on /responses is usually not a typo in the URL: it is an OpenAI-compatible
        // endpoint that only serves Chat Completions, which no current Codex can use. "Check the Base
        // URL" would send the owner looking for a mistake they did not make. Gemini's path names the
        // model, so a 404 that comes back as Google's own error is about the model, and says which;
        // only a bare one is a path that doesn't exist.
        const detail = isGemini ? this.extractErr(await resp.text().catch(() => '')) : '';
        return failed({
          ok: false,
          status: resp.status,
          message: isResponses
            ? "Endpoint doesn't serve the OpenAI Responses API — Codex needs it, so a Chat Completions-only endpoint can't run on Codex"
            : detail
              ? `HTTP ${resp.status} — ${detail}`
              : 'Endpoint not found — check the Base URL',
        });
      }
      // Keep the status next to the vendor's own words: a body can carry a message as unhelpful as
      // "Error", and alone it reads like the form itself broke rather than the endpoint answering.
      const detail = this.extractErr(await resp.text().catch(() => ''));
      return failed({
        ok: false,
        status: resp.status,
        message: detail ? `HTTP ${resp.status} — ${detail}` : `Endpoint returned HTTP ${resp.status}`,
      });
    } catch (e) {
      const timedOut = e instanceof Error && e.name === 'TimeoutError';
      return failed({ ok: false, message: timedOut ? 'Timed out reaching the endpoint' : 'Could not reach the endpoint' });
    }
  }

  /**
   * A vendor with separate international and China platforms (MiniMax, Z.AI/Zhipu, Moonshot) refuses
   * a key from the other one with the same 401 as a wrong key. Before calling the key invalid, try it
   * on the vendor's other platform — the same vendor, so the key goes nowhere it doesn't belong — and
   * say which one it is from when it works there.
   */
  private async refusedKeyElsewhere(
    base: string,
    send: (root: string) => Promise<Response>,
  ): Promise<{ message: string; region?: { id: string; label: string; baseUrl: string } }> {
    const siblings = regionSiblings(base);
    if (!siblings) return { message: 'Invalid API key' };
    const platform = (r: { id: string }) => (r.id === 'cn' ? 'China platform' : 'international platform');
    for (const other of siblings.others) {
      const resp = await send(other.baseUrl.replace(/\/+$/, '')).catch(() => null);
      if (resp?.ok) {
        return {
          message: `This key is from the ${platform(other)} (${other.site}), not the ${platform(siblings.region)}`,
          region: { id: other.id, label: other.label, baseUrl: other.baseUrl },
        };
      }
    }
    const sites = [siblings.region, ...siblings.others].map((r) => r.site).join(' and ');
    return { message: `Invalid API key — refused on both ${sites}` };
  }

  private async getScoped(ownerId: string | null, id: string) {
    const row = await this.prisma.modelProvider.findFirst({
      where: { id, ownerId, slug: { notIn: COMPATIBILITY_GUARD_SLUGS } },
    });
    if (!row) throw new NotFoundException('provider not found');
    return row;
  }

  private async getScopedPool(ownerId: string, id: string) {
    const pool = await this.prisma.providerPool.findFirst({
      where: { id, ownerId, shared: false },
      select: POOL_SELECT,
    });
    if (!pool) throw new NotFoundException('pool not found');
    return poolView(pool, (await loginsByPool(this.prisma, [pool.id])).get(pool.id) ?? []);
  }

  /**
   * Pools as their owner reads them: each member keyless and endpointless, with its own quota and where
   * it stands (PoolMemberState), and the pool's answer to "what would a session starting now run on".
   *
   * That answer is `selectPoolMember`'s, asked exactly as a claim asks it — the members it may choose
   * (isPoolCandidate), their quota and refusals as the cache has them, no session to stay on — so the
   * member marked `next` is the one the next claim picks, not an average of the members, which would read
   * 50% for one spent account beside one untouched. `resetsAt` on the pool is set only when every member
   * that can run is spent, and is the EARLIEST of their resets: one account freeing up is enough for work
   * to continue. A spent member's own `resetsAt` is the latest of its windows, as for any single account.
   * `unavailable` is set only when no member can run at all, no reset included — the pool every door that
   * takes a provider refuses (QueueService.accountPoolRefusal), in the words a picker has room for. A
   * member whose quota the endpoint would not report is not one of those: it is state USAGE_UNKNOWN, it
   * ranks behind every member with a reading, and a pool of nothing else runs on one of them.
   */
  private async poolViews(ownerId: string, pools: PoolRow[]) {
    const now = new Date();
    const running = await this.runningMemberIds(
      ownerId,
      pools.flatMap((pool) => pool.members.map((member) => member.provider)),
    );
    // A Codex pool's API keys (migration 0358), as far as whether one can take a session: never a secret.
    const codexIds = pools.filter((pool) => pool.engine === AgentProvider.CODEX).map((pool) => pool.id);
    const keys = codexIds.length
      ? await this.prisma.poolApiKey.findMany({
          where: { poolId: { in: codexIds } },
          select: { poolId: true, enabled: true, state: true },
        })
      : [];
    const accountsByPool = await loginsByPool(this.prisma, codexIds);
    // What each account may run, as the backend listed it under its plan (migration 2297).
    const accountModelRows = codexIds.length
      ? await this.prisma.poolCodexLogin.findMany({
          where: { poolId: { in: codexIds } },
          select: { poolId: true, ...ACCOUNT_MODELS_SELECT },
        })
      : [];
    return pools.map(({ members, ...pool }) => {
      const { login, logins } = loginsOf(accountsByPool.get(pool.id) ?? []);
      // A Codex pool of the owner's own runs on its ChatGPT accounts, not on member providers: it holds
      // none, and what decides whether it can take a session is whether one of its accounts is ACTIVE,
      // which the claim can put the session on — or, with none, whether one of its API keys can run
      // (QueueService.accountPoolRefusal). A quota that has not been read does not decide it — that is
      // `login.usage` being null, and the account runs.
      if (pool.engine === AgentProvider.CODEX) {
        const account = logins.find((view) => view.state === 'ACTIVE') ?? login;
        return {
          ...pool,
          login,
          logins,
          resetsAt: null,
          // The owner reads this: the sentence says "sign in again" only for an account they signed in
          // themselves — one of the pool's may be a member's (migration 0371).
          unavailable: codexPoolUnavailableReason(
            pool.label,
            account,
            keys.filter((key) => key.poolId === pool.id),
            account?.userId === ownerId,
          ),
          members: [],
          // The models its accounts' plans allow (codex-pool-models.ts): absent while that is not known — no
          // account's list read for its plan yet, or one of its API keys can run — and the pickers then
          // offer the runner's Codex catalogue, as before.
          ...offeredModelsField(poolOfferedModels(
            accountModelRows.filter((row) => row.poolId === pool.id),
            keyCanRun(keys.filter((key) => key.poolId === pool.id)),
          )),
          // With ORBIT_CLAUDE_CODEX_LOGIN_GATEWAY on, the engines this pool of the owner's own runs, Codex first
          // (codex-login-claude.ts): what the pickers offer Claude Code on. Absent with it off, as before.
          ...(claudeCodexLoginEnabled()
            ? { engines: credentialEngines({ kind: 'pool', engine: AgentProvider.CODEX, ownLogin: true }, poolTableOptions()) }
            : {}),
        };
      }
      const quota = members.map(({ provider: row, pausedUntil }) => {
        const standing = this.planUsage.usageStanding(row);
        return {
          row,
          pausedUntil,
          usage: this.planUsage.snapshot(row),
          refused: standing === 'KEY_REFUSED',
          usageUnreadable: standing === 'USAGE_UNKNOWN',
        };
      });
      const selection = selectPoolMember(
        quota.filter((member) => isPoolCandidate(member.row)),
        null,
        now,
      );
      return {
        ...pool,
        login,
        logins,
        resetsAt: selection.kind === 'EXHAUSTED' ? (selection.resetsAt?.toISOString() ?? null) : null,
        unavailable:
          selection.kind !== 'UNAVAILABLE' ? null : members.length > 0 ? 'No account can run' : 'No accounts',
        members: quota.map(({ row, usage, refused, usageUnreadable, pausedUntil }) => {
          const spent = spentUntil(usage, now);
          const state: PoolMemberState = refused
            ? 'REFUSED'
            : !row.enabled
              ? 'DISABLED'
              : spent !== undefined
                ? 'SPENT'
                : usageUnreadable
                  ? 'USAGE_UNKNOWN'
                  : running.has(row.id)
                    ? 'RUNNING'
                    : usage?.fiveHour
                      ? 'AVAILABLE'
                      : 'NO_QUOTA';
          // Named field by field: the row also holds the key and the endpoint, and neither leaves here.
          return {
            id: row.id,
            slug: row.slug,
            label: row.label,
            presetSlug: row.presetSlug,
            enabled: row.enabled,
            planUsage: usage,
            pausedUntil: pausedUntil && pausedUntil > now ? pausedUntil.toISOString() : null,
            state,
            resetsAt: state === 'SPENT' ? (spent?.toISOString() ?? null) : null,
            next: selection.kind === 'SELECTED' && selection.row.id === row.id,
          };
        }),
      };
    });
  }

  /**
   * The members some session of this owner is generating on right now: through a pool, the member its
   * last claim chose, and pinned to a member's own slug, that member. A session's recorded member counts
   * only while its provider is still a pool — one switched to a single provider keeps the stale column.
   */
  private async runningMemberIds(ownerId: string, members: { id: string; slug: string }[]): Promise<Set<string>> {
    if (members.length === 0) return new Set();
    const pools = await this.prisma.providerPool.findMany({
      where: { ownerId, shared: false },
      select: { slug: true },
    });
    const sessions = await this.prisma.session.findMany({
      where: {
        ownerId,
        deletedAt: null,
        AND: [
          GENERATING_SESSION_FILTER,
          {
            OR: [
              {
                provider: { in: pools.map((pool) => pool.slug) },
                poolMemberProviderId: { in: members.map((member) => member.id) },
              },
              { provider: { in: members.map((member) => member.slug) } },
            ],
          },
        ],
      },
      select: { provider: true, poolMemberProviderId: true },
    });
    const bySlug = new Map(members.map((member) => [member.slug, member.id]));
    return new Set(
      sessions.flatMap((session) => {
        const id = bySlug.get(session.provider) ?? session.poolMemberProviderId;
        return id ? [id] : [];
      }),
    );
  }

  /**
   * Refuse, with the reason, a provider that could never be chosen from a pool. Another owner's reads
   * as not-found, as it does on every owner-scoped write here. A shared one is refused outright: a
   * pool spends its owner's own quota, and nothing could show whose a shared key's was. One whose
   * credential has no 5-hour window is refused by the very test the usage probe skips it with
   * (subscriptionUsageRefusal) — accepted, it would sit in the pool and never be picked. The member
   * row's foreign keys refuse the first two again in the database.
   */
  private async assertPoolMembers(ownerId: string, providerIds: string[]): Promise<void> {
    if (!providerIds.length) return;
    const rows = await this.prisma.modelProvider.findMany({
      where: {
        id: { in: providerIds },
        slug: { notIn: COMPATIBILITY_GUARD_SLUGS },
        OR: [{ ownerId: null }, { ownerId }],
      },
      select: { id: true, label: true, ownerId: true, runtime: true, baseUrl: true, apiKeyEnc: true },
    });
    for (const providerId of providerIds) {
      const row = rows.find((candidate) => candidate.id === providerId);
      if (!row) throw new NotFoundException('provider not found');
      const reason = poolMemberRefusal(row);
      if (reason) throw poolMemberRefused(row, reason);
    }
  }

  /**
   * Refuse an edit that would turn a member of an account pool into one the pool would not admit: its
   * key made a metered one, its endpoint moved off Anthropic's, its runtime off Claude — the same test,
   * and the same answer, joining the pool gets (assertPoolMembers). Checked before the write, so a
   * refused edit leaves the row exactly as it was, still in its pool. Rotating to another subscription
   * token passes, and the next claim decrypts that one.
   *
   * `next` is the row as the edit would leave it. A provider in no pool, or a shared one (which none can
   * hold), edits as it always has — and so does a member the pool would already turn away, which no
   * claim chooses either way (isPoolCandidate): renaming or disabling it is not what made it so.
   */
  private async assertPoolMemberEdit(current: PoolEditRow, next: PoolEditRow): Promise<void> {
    if (next.ownerId === null) return;
    const reason = poolMemberRefusal(next);
    if (!reason || poolMemberRefusal(current) !== null) return;
    const pooled = await this.prisma.providerPoolMember.findFirst({
      where: { providerId: next.id },
      select: { poolId: true },
    });
    if (pooled) throw poolMemberRefused(next, reason);
  }

  /** The preset a write asks to follow — undefined for none, a 400 for one we don't ship. */
  private assertPreset(slug?: string | null): ProviderPreset | undefined {
    if (!slug) return undefined;
    const preset = providerPreset(slug);
    if (!preset) throw new BadRequestException(`unknown provider preset "${slug}"`);
    return preset;
  }

  // Reject anything but an http(s) URL to a non-internal host, so the test probe can't be aimed
  // at loopback/link-local/private addresses (a basic SSRF guard; DNS is not re-resolved).
  private assertTestableUrl(raw: string): string {
    let u: URL;
    try {
      u = new URL(raw);
    } catch {
      throw new BadRequestException('invalid Base URL');
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      throw new BadRequestException('Base URL must be http(s)');
    }
    if (isInternalHost(u.hostname)) throw new BadRequestException('Base URL host is not allowed');
    return raw;
  }

  // Pull a short human-readable message out of a vendor's JSON error body, if present.
  private extractErr(body: string): string {
    try {
      const j = JSON.parse(body) as { error?: { message?: string } | string; message?: string };
      const m = (typeof j.error === 'object' ? j.error?.message : j.error) ?? j.message;
      if (typeof m === 'string' && m.trim()) return m.trim().slice(0, 200);
    } catch {
      /* non-JSON body → no detail */
    }
    return '';
  }

  // Drop the encrypted key from any browser-facing payload; expose only whether one is set. The
  // management surfaces read the same preset-resolved catalogue the pickers do, so the form shows
  // what a session would actually get.
  private desensitize({ apiKeyEnc, ...rest }: Prisma.ModelProviderGetPayload<object>) {
    // `engines`: which engines the key runs on (§6.3), decided with the key, which stays here.
    return { ...withPreset(rest), engines: keyEngines({ ...rest, apiKeyEnc }), hasApiKey: !!apiKeyEnc };
  }
}
