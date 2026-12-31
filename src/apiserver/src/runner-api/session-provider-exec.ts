import { BadRequestException } from '@nestjs/common';
import { AgentProvider, openCodeKeyOf, type PlanUsageSnapshot, type SubagentAttempt } from '@orbit/shared';
import type { ModelProvider, Prisma } from '@prisma/client';
import type { UsageProviderRow } from '../providers/plan-usage.service';
import {
  accountPoolRuntime,
  adminOnlyProviderRefusal,
  credentialHoldMessage,
  isBuiltinProvider,
  openCodeKeyRows,
  resolveProviderExec,
  type ModelProviderRow,
} from '../providers/custom-provider';
import { accountOnRunner, DEFAULT_ACCOUNT } from '../providers/account';
import { dispatchKeyRow } from '../providers/engine-provider';
import { loginsFor, RUNNER_LOGINS } from '../providers/runner-logins';
import { withKeyGatewayToken } from '../providers/key-gateway';
import { ORBIT_MODELS_PROVIDER_SLUG } from '../providers/orbit-models';
import { continuesOnOrbitModels } from '../providers/orbit-models-credit';
import { codexPoolUnavailableReason } from '../providers/codex-login';
import { keyCanRun as poolKeyCanRun, poolOfferedModels } from '../providers/codex-pool-models';
import { loginCanRun } from '../providers/pool-login-select';
import { choosePoolCredential } from '../providers/pool-credential-select';
import { isPoolCandidate, poolUnavailableReason } from '../providers/pool-admission';
import { choosePoolMember } from '../providers/pool-select';
import { modelWindowRefusal } from '../tasks/model-routing';
import { quotaTiming } from '../tasks/task-route-decision';
import { mintSubagentPoolLoginToken, sharedPoolExecRow, sharedPoolKeyCandidates } from '../providers/shared-pool';
import { sessionEngine } from '../providers/session-engine';
import { sharedPoolScope } from '../providers/usable-pools';
import { WORK_PEOPLE } from '../auth/work-people';
import type { QueueService } from '../queue/queue.service';
import { ADMIN_ONLY_PROVIDER_ERROR, PROVIDER_UNAVAILABLE_ERROR } from './runner-provider-support';

/**
 * The session's credential as dispatch would resolve it now (resolveProviderExec): the key its slug names,
 * or the member of its account pool the claim would choose, recorded as the claim records it. Read by a
 * provider-switch reload (RunnerApiController.reloadProviderEnv) and by a SubAgent run on the parent's own
 * engine and credential (RunnerSubagentsController). Empty when the session is gone; `refusal` when nothing
 * can run its credential, in the claim's words. The engine env lays the session's own env over the workspace's
 * (engineBaseEnv), as on the claim; `envChangedAt` is the session's as read, for a reload to stamp envAppliedAt by.
 *
 * With `target`, the same read for another engine, provider and model on this session's runner: a SubAgent's
 * routed pick, or its next candidate after its account hit a limit (docs/subagent-design.md §4.2, §4.3). A
 * built-in engine's sign-in, a key the owner configured, or an account pool of the owner's own, whose
 * member is chosen for the SubAgent alone (subagentPoolMember) and handed back as `poolMember` for its
 * `subagent_run` row — nothing is written onto the session, which is the parent's. On a Codex pool that member
 * is one of its ChatGPT accounts or API keys, named by a gateway token minted for the child alone
 * (mintSubagentPoolLoginToken), which the gateway sends on in place of the session's own account.
 */
export async function sessionProviderExec(
  tx: Prisma.TransactionClient,
  queue: Pick<QueueService, 'resolveLoginPool' | 'resolvePoolMember' | 'resolveSharedPool'>,
  sessionId: string,
  target?: { engine: string; provider: string; model: string; account?: string },
  planUsage?: PoolMemberUsageReader | null,
): Promise<{
  exec?: ReturnType<typeof resolveProviderExec>;
  customRow?: ModelProviderRow | null;
  refusal?: string;
  poolMember?: SubagentPoolMemberChoice;
  envChangedAt?: Date | null;
  /** The Claude account the child runs on (the target's, else the session's, else the workspace's; 'default' for the runner's own). Only for a
   *  built-in Claude run. */
  account?: string;
}> {
  const read = await tx.session.findUnique({
    where: { id: sessionId },
    select: {
      id: true,
      envChangedAt: true,
      ownerId: true,
      ...WORK_PEOPLE,
      model: true,
      provider: true,
      providerBuiltin: true,
      engine: true,
      poolMemberProviderId: true,
      poolKeyId: true,
      poolCodexAccountId: true,
      usesRuntimeDefaultModel: true,
      env: true,
      codexAccount: true,
      claudeAccount: true,
      antigravityAccount: true,
      kimiAccount: true,
      cursorAccount: true,
      workspace: {
        select: {
          model: true, env: true, codexAccount: true, claudeAccount: true, antigravityAccount: true, kimiAccount: true,
          cursorAccount: true,
        },
      },
      assignedRunner: {
        select: {
          runtimeDefaultModels: true, modelCatalog: true, engines: true, defaultRemoved: true, accountPauses: true,
          planUsage: true, ...RUNNER_LOGINS,
        },
      },
    },
  });
  if (!read) return {};
  // The gateway serves Orbit models to a session on them, so no other session's SubAgent is put there, unless an owner lets
  // work go on there once the account's own quota has run out (continuedOnOrbitModels).
  if (target?.provider === ORBIT_MODELS_PROVIDER_SLUG && read.provider !== ORBIT_MODELS_PROVIDER_SLUG
    && !(await continuesOnOrbitModels(tx, read.ownerId))) {
    return { refusal: PROVIDER_UNAVAILABLE_ERROR };
  }
  // With the logins of the one who asked for the session, a SubAgent's among it (runner-logins.ts).
  const runner = read.assignedRunner && loginsFor(read.assignedRunner, read);
  const session = target
    ? {
      ...read,
      provider: target.provider,
      providerBuiltin: (Object.values(AgentProvider) as string[]).includes(target.provider),
      engine: target.engine,
      model: target.model,
      usesRuntimeDefaultModel: false,
      poolMemberProviderId: null,
      poolKeyId: null,
      poolCodexAccountId: null,
    }
    : read;
  // The claim's words for a credential nothing holds: a member's session on a shared provider is told
  // only an admin can run it, any other to check the configuration — asked of the slug the credential
  // names, which on OpenCode is the key its model names.
  const unavailable = async (customRow: unknown): Promise<string> => {
    const slug = !isBuiltinProvider(session.provider, session.providerBuiltin)
      ? session.provider
      : session.provider === AgentProvider.OPENCODE ? openCodeKeyOf(session.model)?.slug : undefined;
    return !customRow && slug && (await adminOnlyProviderRefusal(tx, session.ownerId, slug))
      ? ADMIN_ONLY_PROVIDER_ERROR
      : PROVIDER_UNAVAILABLE_ERROR;
  };
  // The environment is built for the engine the session runs on — the one it was spawned with and
  // is re-spawned with now — from wherever its credential now comes from: a switch moves the
  // credential, never the engine.
  const engine = await sessionEngine(tx, session);
  if (!engine) return { refusal: await unavailable(null) };
  // As on the claim: the key the slug names or a retired name of one, and a legacy built-in dsh
  // session's default DeepSeek key when its workspace holds no key itself.
  // Claude Code on an OpenAI key re-spawns on a token minted for this reload, as the claim mints one.
  const keyRow = await withKeyGatewayToken(tx, session, engine, await dispatchKeyRow(tx, session, session.workspace?.env));
  let poolMember: SubagentPoolMemberChoice | undefined;
  let memberRow: ModelProviderRow | null = null;
  if (target && !keyRow && !isBuiltinProvider(session.provider, session.providerBuiltin)) {
    const chosen = await subagentPoolMember(tx, session.ownerId, target.provider, planUsage ?? null, engine, target.model);
    if ('refusal' in chosen) return { refusal: chosen.refusal };
    if ('row' in chosen) {
      memberRow = chosen.row;
      poolMember = { providerId: chosen.row.id, label: chosen.row.label };
    } else {
      const { poolId, credential, label, offeredModels } = chosen.codex;
      const token = await mintSubagentPoolLoginToken(
        tx, { poolId, userId: session.ownerId, sessionId: session.id }, credential, new Date(),
      );
      memberRow = sharedPoolExecRow(token, offeredModels);
      poolMember = credential.accountId !== null ? { accountId: credential.accountId, label } : { keyId: credential.keyId, label };
    }
  }
  const poolModelContext = {
    runtimeDefaultModels: session.assignedRunner?.runtimeDefaultModels,
    modelCatalog: session.assignedRunner?.modelCatalog,
  };
  const customRow = isBuiltinProvider(session.provider, session.providerBuiltin)
    ? keyRow
    : (keyRow ?? memberRow ??
      (await queue.resolveLoginPool(tx, session, session.provider!, false, engine, poolModelContext)) ??
      (await queue.resolvePoolMember(tx, session, session.provider!)) ??
      (await queue.resolveSharedPool(tx, session, session.provider!, false, poolModelContext)));
  // As on the claim: a Claude pool of the owner's own that none of its members can run re-spawns on
  // the Claude default, as the line resolvePoolMember owed says; any other slug nothing holds is refused.
  const poolFallback = !customRow && !isBuiltinProvider(session.provider, session.providerBuiltin)
    && (await accountPoolRuntime(tx, session.ownerId, session.provider!)) === AgentProvider.CLAUDE;
  // A target's own account overrides the session's and the workspace's (a SubAgent attempt's account).
  const claudeAccount = target?.account ?? session.claudeAccount ?? session.workspace?.claudeAccount;
  let exec: ReturnType<typeof resolveProviderExec>;
  try {
    exec = resolveProviderExec({
      engine,
      declaredProvider: poolFallback ? AgentProvider.CLAUDE : session.provider,
      declaredProviderBuiltin: poolFallback || session.providerBuiltin,
      customRow,
      openCodeKeys:
        session.provider === AgentProvider.OPENCODE && openCodeKeyOf(session.model)
          ? await openCodeKeyRows(tx, session.ownerId)
          : undefined,
      sessionModel: session.model,
      usesRuntimeDefaultModel: session.usesRuntimeDefaultModel,
      runtimeDefaultModels: session.assignedRunner?.runtimeDefaultModels,
      workspaceModel: session.workspace?.model,
      modelCatalog: session.assignedRunner?.modelCatalog,
      workspaceEnv: session.workspace?.env as Record<string, string> | null,
      sessionEnv: session.env,
      codexAccount: session.codexAccount ?? session.workspace?.codexAccount,
      claudeAccount,
      antigravityAccount: session.antigravityAccount ?? session.workspace?.antigravityAccount,
      kimiAccount: session.kimiAccount ?? session.workspace?.kimiAccount,
      cursorAccount: session.cursorAccount ?? session.workspace?.cursorAccount,
      runner,
    });
  } catch (error) {
    // Every refusal it makes is of the credential: gone, disabled, on a runtime no engine speaks,
    // one this session's engine cannot run, with no models, or no login of its requester's — which last three the
    // claim and the reclaim say in their own words.
    if (!(error instanceof BadRequestException)) throw error;
    const refusal = error.getResponse() as { code?: string; message?: string };
    return {
      refusal: credentialHoldMessage(refusal) ?? await unavailable(customRow),
    };
  }
  // The account the child runs on, as the exec resolved it: the runner's own sign-in is 'default', which an id the
  // runner does not report falls back to as well.
  const account = engine === AgentProvider.CLAUDE && isBuiltinProvider(session.provider, session.providerBuiltin)
    ? (accountOnRunner(engine, claudeAccount, runner, session.workspace?.env)?.id ?? DEFAULT_ACCOUNT)
    : undefined;
  return { exec, customRow, envChangedAt: read.envChangedAt, ...(poolMember ? { poolMember } : {}), ...(account ? { account } : {}) };
}

/**
 * The member of an account pool a SubAgent runs on, recorded on its `subagent_run` attempt: a Claude pool's
 * provider row, or a Codex pool's ChatGPT account or API key.
 */
export type SubagentPoolMemberChoice = NonNullable<SubagentAttempt['poolMember']>;

/** A Codex pool's credential chosen for a SubAgent: its account, else its key, with the label it is named by. */
interface SubagentCodexCredential {
  poolId: string;
  label: string;
  credential: { accountId: string; keyId: null } | { accountId: null; keyId: string };
  offeredModels?: string[] | null;
}

/** What choosing a member reads of ProviderPlanUsageService: each member's cached quota and its standing. */
export interface PoolMemberUsageReader {
  snapshot(row: UsageProviderRow): PlanUsageSnapshot | null;
  usageStanding(row: UsageProviderRow): string | null;
}

/**
 * The member of the owner's own account pool `slug` a SubAgent runs on, with no member to stay on and nothing
 * written: a SubAgent's choice is its own, not its parent session's. A Claude pool's is chosen as a claim would
 * (choosePoolMember: the member with room whose window resets soonest, else the one spent the least); a Codex
 * pool's as a claim chooses a session's credential (choosePoolCredential: an account that can run, else one of
 * its API keys), and only for `engine` codex. Refused, with why, for a slug that names no pool of the owner's own
 * — a shared Codex pool, and a team's, included — or a pool none of whose members can run.
 */
export async function subagentPoolMember(
  tx: Prisma.TransactionClient,
  ownerId: string,
  slug: string,
  planUsage: PoolMemberUsageReader | null,
  engine: string,
  model: string | null = null,
  now = new Date(),
): Promise<{ row: ModelProvider } | { codex: SubagentCodexCredential } | { refusal: string }> {
  const pool = await tx.providerPool.findFirst({
    where: { slug, ownerId, shared: false },
    select: {
      id: true,
      label: true,
      engine: true,
      ownKeyFirst: true,
      members: { where: { ownerId }, orderBy: { provider: { slug: 'asc' } }, select: { provider: true, pausedUntil: true } },
    },
  });
  if (!pool && (await tx.providerPool.count({ where: { slug, ...sharedPoolScope(ownerId) } })) > 0) {
    return { refusal: `${slug} is a shared Codex pool; a SubAgent runs only on a pool of one person's own` };
  }
  if (!pool) return { refusal: `${slug} names no provider or account pool this account has` };
  if (pool.engine === AgentProvider.CODEX) {
    if (engine !== AgentProvider.CODEX) return { refusal: `${slug} is a Codex account pool, which runs a SubAgent on codex only` };
    return subagentCodexCredential(tx, ownerId, pool, model, now);
  }
  const rows = pool.members.map((member) => ({ ...member.provider, pausedUntil: member.pausedUntil }));
  const candidates = rows.filter(isPoolCandidate).map((row) => {
    const standing = planUsage?.usageStanding(row) ?? null;
    return {
      row,
      pausedUntil: row.pausedUntil,
      usage: planUsage?.snapshot(row) ?? null,
      refused: standing === 'KEY_REFUSED',
      usageUnreadable: standing === 'USAGE_UNKNOWN',
    };
  });
  // A Claude pool's member is chosen per model, as the router does (rowAccount): one whose own Fable or Opus window is
  // spent does not run that model. Filtered before choosePoolMember, which claims share and which knows nothing of models.
  const fits = candidates.filter((c) => !model || !modelWindowRefusal(quotaTiming(c.usage, now), engine, model));
  const row = choosePoolMember(fits, null, now);
  if (row) return { row };
  if (fits.length < candidates.length && choosePoolMember(candidates, null, now)) {
    return { refusal: `every account in the pool "${pool.label}" that can run is at its weekly ${model} quota` };
  }
  return {
    refusal: candidates.some((c) => c.pausedUntil && c.pausedUntil > now)
      ? `every account in the pool "${pool.label}" that can run is paused`
      : poolUnavailableReason(pool.label, rows),
  };
}

/**
 * The credential of the owner's own Codex pool a SubAgent's child sends on, chosen as a claim chooses a session's
 * (choosePoolCredential) from nothing: one of its ChatGPT accounts that can run, else one of its API keys. Read
 * only; refused with the claim's words (codexPoolUnavailableReason) when nothing in the pool can run.
 */
async function subagentCodexCredential(
  tx: Prisma.TransactionClient,
  ownerId: string,
  pool: { id: string; label: string; ownKeyFirst: boolean },
  model: string | null,
  now: Date,
): Promise<{ codex: SubagentCodexCredential } | { refusal: string }> {
  const logins = (await tx.poolCodexLogin.findMany({
    where: { poolId: pool.id },
    orderBy: [{ createdAt: 'asc' }, { accountId: 'asc' }],
    select: {
      accountId: true, userId: true, email: true, state: true, spentUntil: true, throttledUntil: true, pausedUntil: true,
      usage: true, plan: true, models: true, modelsPlan: true,
    },
  })).map((login) => ({ ...login, usage: login.usage as PlanUsageSnapshot | null }));
  const keys = await sharedPoolKeyCandidates(tx, pool.id, now);
  const offeredModels = poolOfferedModels(
    logins.map((login) => ({
      state: login.state, plan: login.plan ?? null, models: login.models, modelsPlan: login.modelsPlan ?? null,
    })),
    poolKeyCanRun(keys),
  );
  const { chosen } = choosePoolCredential(
    { ownerId, accounts: logins, keys, ownKeyFirst: pool.ownKeyFirst },
    { ownerId, accountId: null, keyId: null },
    now,
    model,
  );
  if (chosen?.accountId) {
    const login = logins.find((l) => l.accountId === chosen.accountId)!;
    return {
      codex: {
        poolId: pool.id,
        label: login.email ?? login.accountId,
        credential: { accountId: login.accountId, keyId: null },
        offeredModels,
      },
    };
  }
  if (chosen?.keyId) {
    const key = keys.find((k) => k.id === chosen.keyId)!;
    return {
      codex: {
        poolId: pool.id,
        label: key.label,
        credential: { accountId: null, keyId: key.id },
        offeredModels,
      },
    };
  }
  const asked = model?.trim();
  if (asked && logins.some((login) => loginCanRun(login, now))) {
    return {
      refusal: `${asked} is not included in the plans of the available ChatGPT accounts on "${pool.label}"`,
    };
  }
  const account = logins.find((login) => login.state === 'ACTIVE') ?? logins[0] ?? null;
  return {
    refusal: codexPoolUnavailableReason(pool.label, account, keys, account?.userId === ownerId)
      ?? `every account and key in the pool "${pool.label}" that can run is spent or paused`,
  };
}
