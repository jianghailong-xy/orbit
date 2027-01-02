import { Prisma, type ManagedRunner } from '@prisma/client';
import { AgentProvider, OPENCODE_FREE_DEFAULT_MODEL } from '@orbit/shared';
import { managedFirstSessionKey, managedInitialProvider, managedUnreadyTrialDefault } from '../managed-runners/managed-runner-supply';
import { ORBIT_MODELS_PROVIDER_SLUG, orbitModelsEnabled } from '../providers/orbit-models';
import { hasOrbitModels, hasOrbitModelsCredit } from '../providers/orbit-models-credit';
import { ORBIT_MODELS_SEED, orbitModelsByDefault } from '../providers/orbit-models-offer';
import { legacySessionEngine, recordedEngine } from '../providers/session-engine';
import { applyTrialDefault, consentedWorkspaces } from './trial-default';

/**
 * Which provider a workspace's next session starts on.
 *
 * A workspace no longer *holds* a provider. It names a machine and a project directory; the provider
 * is a per-session binding (Session.provider, fixed for that session's lifetime because the
 * runtime thread belongs to whichever runtime opened it). Storing one on the workspace made a
 * one-session choice re-point every later run — including the headless ones nobody is watching —
 * and pushed people into keeping one workspace per provider for the same directory.
 *
 * What remains is a *default*, and it is derived rather than configured: the provider the last
 * interactive session in this project ran on. It needs no write path, so it cannot drift from what
 * actually happened, and every surface — web, native, MCP, task auto-run — answers the question
 * the same way.
 *
 * A session has two axes now (docs/provider-engine-contract.md §3.4): the engine that ran it and the
 * credential it ran on, so the default is the pair. A new session re-checks it (engine-provider.ts):
 * a credential that is gone is refused as it always was, and one its engine no longer runs gives way to
 * the credential's own default engine.
 */
/**
 * Who opened a conversation (Session.openedBy, migration 0670): PERSON, or the Orbit door that opened
 * it on its own. ORBIT is only ever a backfilled row whose door left no marker; no door writes it.
 */
export type SessionOpenedBy =
  | 'PERSON'
  | 'COORDINATOR'
  | 'COORDINATOR_JUDGMENT'
  | 'TASK_LIST_CONSOLE'
  | 'WIKI_CHAT'
  /** A chat opened from Drive (drive/drive-chat.ts, migration 1680). */
  | 'DRIVE_CHAT'
  | 'FEISHU'
  /** The owner's direct message to their DingTalk bot (dingtalk/dingtalk-direct.service.ts, migration 2441). */
  | 'DINGTALK'
  | 'SERVICE_TOKEN'
  | 'MENTION_REPLY'
  /** A scheduled task's run (schedules/schedule-run-sessions.ts, migration 0830). */
  | 'SCHEDULE'
  /** Independent Policy Agent gate session for a landing candidate (agent-first-landing.md §6.1, migration 2230). */
  | 'POLICY_GATE'
  /** Runtime agentic verifier session for a landing plan step (agent-first-landing.md §6.4, migration 2230). */
  | 'LANDING_VERIFIER'
  | 'ORBIT';

export const SESSION_OPENED_BY_PERSON: SessionOpenedBy = 'PERSON';

/** Internal Agent-First Landing sessions (`kind = 'CONVERSATION'`) excluded from flat session lists and Wiki ingestion. */
export const LANDING_INTERNAL_OPENED_BY: readonly SessionOpenedBy[] = ['POLICY_GATE', 'LANDING_VERIFIER'];

export interface SeedMachine {
  runnerId: string;
  /** The workspace environment with this attachment's overrides. */
  env: Record<string, string>;
}

export interface AgentProviderSeed {
  /** The engine that session ran on: its recorded one, else derived by the old rules (§5.4). Null when
   *  nobody can tell — its key is gone — which a new session started from it is refused on anyway. */
  engine: AgentProvider | null;
  provider: string;
  providerBuiltin: boolean;
  /** The model that same session runs on (Session.model): null until its first claim settles one, and
   *  null for a seed no session gave (the floor, a managed runner's first). Absent = null. */
  model?: string | null;
  /** The seed is a free-model trial's: a session started from it unnamed is one too. Absent = it is none. */
  freeTrial?: boolean;
}

/** A project that has never run anything has no history to read; start where Orbit starts. */
export const DEFAULT_AGENT_PROVIDER: AgentProviderSeed = {
  engine: AgentProvider.CLAUDE,
  provider: AgentProvider.CLAUDE,
  providerBuiltin: true,
  model: null,
};

/**
 * The last interactive session's provider for each of `workspaceIds` (absent = never ran one).
 *
 * Only sessions a *person* opened count (docs/workspace-default-model-design.md §2.2). Excluded, for
 * the same reason:
 *
 *  • Conversations Orbit opens on its own (`opened_by` other than PERSON, migration 0670): a project's
 *    coordinator, a coordinator judgment, a wiki chat, a Feishu message's session, a task list's
 *    console, a service token's bridge, an @-mention's reply. None is a person choosing an engine,
 *    and counting them let one coordinator — or one wiki question — re-point every later start.
 *  • Task-launched runs — a task that pins a provider (Task.provider) is stating what *that* job
 *    needs, and letting it move the project's default would make one pinned job silently re-point
 *    the human's next session.
 *  • Workspace-spawned children (`parent_session_id`) — a session opened through MCP `session_create`
 *    picks its provider for the job it was spawned to do (a throwaway "run this on OpenCode to
 *    reproduce the startup path" test is the common case). Counting those let one scripted probe
 *    re-point the project default, which is what put OpenCode in front of a human who had never
 *    chosen it.
 *  • LANDING rows (`kind = 'CONVERSATION'` below) — the platform-driven container a landing subject
 *    opens. It sits in a workspace with `task_id`/`parent_session_id` both NULL like an ordinary
 *    conversation, but its provider is the reserved `orbit` slug that no engine runs: counting one
 *    would make every later session created without a provider in that workspace be refused with
 *    `provider not available: "orbit"` (docs/project-integration-line-contract.md §2.9 LS6, errata
 *    E4). The same predicate guards the task dispatcher and @-mention delivery, which seed the same
 *    way.
 *
 * Written as a LATERAL per id rather than the obvious `DISTINCT ON (workspace_id) … ORDER BY
 * created_at DESC`: Postgres has no skip scan, so that form reads *every* session belonging to
 * these workspaces and sorts them, which on the workspace-list path (every client boot) is a sequential
 * scan that grows with the session table. One `LIMIT 1` per id instead walks an index and stops at the
 * first row — measured on a copy of a live database: 4.7ms and 930 rows scanned → 0.3ms and one row per
 * workspace. The index is 0670's partial session_workspace_person_opened_idx, whose predicate is this
 * WHERE: the plain (workspace_id, created_at) one would walk past every task run, child and Orbit-opened
 * conversation newer than the person's (workspace-default-opened-by.pg.spec.ts measures both).
 *
 * One kind of workspace has a default before it has history: a workspace on a managed runner, once
 * that runner became READY (`managed_runner.initial_provider`, docs/managed-runner-design.md
 * "Provisioning retry wake and sleep" 3; since 0930 any workspace on it, as it has no default one,
 * docs/managed-runner-no-default-workspace.md). Its first session starts there rather than on the
 * floor below, which that runner may not have; from then on its history decides, as everywhere. No
 * other workspace is affected — the floor stays Claude. A managed runner's `initial_provider` is either a
 * built-in engine's name — a runtime signed in on it, both the engine and the credential — or the slug
 * of one of its owner's own model keys, which runs on the engine the key's row names. Before its runner
 * was ever ready, such a workspace starts on the owner's own key that READY would record
 * (managedFirstSessionKey), a session on which waits for the runner; an owner with none gets the floor.
 *
 * The session's engine is its recorded one; a row an older API replica wrote has none, and is placed by
 * the rules dispatch followed before the split (legacySessionEngine), read here only for those rows.
 *
 * The free-model trial adds two rules for the workspaces of owners who accepted it (trial-default.ts): with no
 * real model the trial is the start; with one, a trial session never is. They are read and applied around the
 * query below, which stays 0670's; only an owner with a real model whose newest session was a trial has the
 * index walked again, past the trials, to the newest one that was none. Orbit's own models (docs/orbit-models-design.md §3)
 * follow the same two rules for the owners who accepted their free credit, and come before the trial.
 */
export async function lastProviderByWorkspace(
  // A caller inside a transaction can hand over its own client.
  prisma: Prisma.TransactionClient,
  workspaceIds: Array<string | null | undefined>,
  machine?: SeedMachine,
): Promise<Map<string, AgentProviderSeed>> {
  const ids = [...new Set(workspaceIds.filter((id): id is string => !!id))];
  if (ids.length === 0) return new Map();
  const consented = await consentedWorkspaces(prisma, ids, machine);
  const runner = machine ? Prisma.sql`${machine.runnerId}::uuid` : Prisma.sql`w.runner_id`;
  const rows = await prisma.$queryRaw<Array<{
    workspace_id: string;
    engine: string | null;
    provider: string;
    model: string | null;
    provider_builtin: boolean;
    owner_id: string | null;
    /** The managed runner a workspace is on, while it was not found ready yet; its owner is managed_owner_id. */
    unready_runner_id?: string | null;
    managed_owner_id: string | null;
  }>>(Prisma.sql`
    WITH a(id) AS (SELECT unnest(ARRAY[${Prisma.join(ids)}]::uuid[]))
    SELECT a.id AS workspace_id, s.engine, s.provider, s.model, s.provider_builtin, s.owner_id::text AS owner_id,
           NULL::text AS unready_runner_id, NULL::text AS managed_owner_id
    FROM a
    CROSS JOIN LATERAL (
      SELECT engine, provider, model, provider_builtin, owner_id
      FROM "session"
      WHERE workspace_id = a.id AND task_id IS NULL AND parent_session_id IS NULL
        AND kind = 'CONVERSATION' AND opened_by = 'PERSON'
      ORDER BY created_at DESC
      LIMIT 1
    ) s
    UNION ALL
    SELECT a.id, m.initial_provider, m.initial_provider, NULL, true, NULL, NULL, m.owner_id::text
    FROM a
    JOIN workspace w ON w.id = a.id
    JOIN managed_runner m ON m.runner_id = ${runner} AND m.initial_provider IS NOT NULL
    WHERE NOT EXISTS (
      SELECT 1 FROM "session"
      WHERE workspace_id = a.id AND task_id IS NULL AND parent_session_id IS NULL
        AND kind = 'CONVERSATION' AND opened_by = 'PERSON'
    )
    UNION ALL
    SELECT a.id, NULL, NULL, NULL, false, NULL, m.runner_id::text, m.owner_id::text
    FROM a
    JOIN workspace w ON w.id = a.id
    JOIN managed_runner m ON m.runner_id = ${runner} AND m.initial_provider IS NULL
    WHERE NOT EXISTS (
      SELECT 1 FROM "session"
      WHERE workspace_id = a.id AND task_id IS NULL AND parent_session_id IS NULL
        AND kind = 'CONVERSATION' AND opened_by = 'PERSON'
    )
  `);
  const seeds = new Map<string, AgentProviderSeed>();
  const unavailableOrbitHistory: string[] = [];
  const orbitAccounts = new Map<string, boolean>();
  const orbitEnabled = orbitModelsEnabled();
  for (const r of rows) {
    // A managed runner not found ready yet: the owner's own key its first session waits for it on, on
    // the engine the key's row names; else the OpenCode free-model trial while the Cloud switch is on
    // and the owner has no real model; with neither, nothing here, so the floor applies.
    if (r.unready_runner_id && r.managed_owner_id) {
      const key = await managedFirstSessionKey(prisma, r.managed_owner_id, r.unready_runner_id);
      if (key) {
        const engine = await legacySessionEngine(prisma, { provider: key, providerBuiltin: false, ownerId: r.managed_owner_id });
        seeds.set(r.workspace_id, { engine, provider: key, providerBuiltin: false, model: null });
      } else if (await managedUnreadyTrialDefault(prisma, r.managed_owner_id, r.unready_runner_id)) {
        seeds.set(r.workspace_id, {
          engine: AgentProvider.OPENCODE,
          provider: AgentProvider.OPENCODE,
          providerBuiltin: true,
          model: OPENCODE_FREE_DEFAULT_MODEL,
        });
      }
      continue;
    }
    if (r.provider === ORBIT_MODELS_PROVIDER_SLUG) {
      // Model supply can make the Team Cloud Machine ready. Only the personal free offer can
      // choose Orbit models for a workspace with no history.
      if (r.managed_owner_id) {
        if (orbitEnabled && await hasOrbitModelsCredit(prisma, r.managed_owner_id)) {
          seeds.set(r.workspace_id, ORBIT_MODELS_SEED);
        }
        continue;
      }
      if (orbitEnabled && r.owner_id && !orbitAccounts.has(r.owner_id)) {
        orbitAccounts.set(r.owner_id, await hasOrbitModels(prisma, r.owner_id));
      }
      if (!r.owner_id || !orbitAccounts.get(r.owner_id)) {
        unavailableOrbitHistory.push(r.workspace_id);
        continue;
      }
    }
    // A managed runner READY on one of its owner's model keys: that key, on the engine its row names.
    if (r.managed_owner_id && !recordedEngine(r.provider)) {
      const engine = await legacySessionEngine(prisma, { provider: r.provider, providerBuiltin: false, ownerId: r.managed_owner_id });
      seeds.set(r.workspace_id, { engine, provider: r.provider, providerBuiltin: false, model: null });
      continue;
    }
    seeds.set(r.workspace_id, await historySeed(prisma, r));
  }
  if (unavailableOrbitHistory.length > 0) {
    for (const [id, seed] of await lastUntrialledByWorkspace(prisma, unavailableOrbitHistory)) seeds.set(id, seed);
  }
  if (consented.length > 0) await applyTrialDefault(prisma, consented, seeds, (past) => lastUntrialledByWorkspace(prisma, past));
  return seeds;
}

interface HistoryRow {
  workspace_id: string;
  engine: string | null;
  provider: string;
  model: string | null;
  provider_builtin: boolean;
  owner_id: string | null;
}

/** A person-opened session's row as a seed. */
async function historySeed(prisma: Prisma.TransactionClient, r: HistoryRow): Promise<AgentProviderSeed> {
  const engine = recordedEngine(r.engine) ?? (r.owner_id
    ? await legacySessionEngine(prisma, { provider: r.provider, providerBuiltin: r.provider_builtin, ownerId: r.owner_id })
    : null);
  return { engine, provider: r.provider, providerBuiltin: r.provider_builtin, model: r.model ?? null };
}

/**
 * The newest person-opened session of each workspace that is no free-model trial and not on Orbit's own models (absent = none). The same
 * LATERAL on the same partial index, both filtered off the rows it walks.
 */
async function lastUntrialledByWorkspace(
  prisma: Prisma.TransactionClient,
  ids: string[],
): Promise<Map<string, AgentProviderSeed>> {
  const rows = await prisma.$queryRaw<HistoryRow[]>(Prisma.sql`
    WITH a(id) AS (SELECT unnest(ARRAY[${Prisma.join(ids)}]::uuid[]))
    SELECT a.id AS workspace_id, s.engine, s.provider, s.model, s.provider_builtin, s.owner_id::text AS owner_id
    FROM a
    CROSS JOIN LATERAL (
      SELECT engine, provider, model, provider_builtin, owner_id
      FROM "session"
      WHERE workspace_id = a.id AND task_id IS NULL AND parent_session_id IS NULL
        AND kind = 'CONVERSATION' AND opened_by = 'PERSON' AND NOT free_trial AND provider <> ${ORBIT_MODELS_PROVIDER_SLUG}
      ORDER BY created_at DESC
      LIMIT 1
    ) s
  `);
  const seeds = new Map<string, AgentProviderSeed>();
  for (const r of rows) seeds.set(r.workspace_id, await historySeed(prisma, r));
  return seeds;
}

/**
 * The seed of a workspace with no history on a managed runner, as `lastProviderByWorkspace` answers it for
 * one, read from the mapping alone, so it holds before any such workspace exists: the runner's `initialProvider` once
 * it was READY (a built-in engine, or one of the owner's keys on the engine its row names), else the owner's key READY
 * would record (managedFirstSessionKey), else the floor. The Drive chat's composer starts from it
 * (docs/drive-chat-runs-on-cloud.md S4): the owner's Drive-chat workspace takes only Drive chats, which no seed counts.
 */
export async function managedRunnerSeed(
  prisma: Prisma.TransactionClient,
  mapping: Pick<ManagedRunner, 'ownerId' | 'runnerId' | 'initialProvider'>,
): Promise<AgentProviderSeed> {
  const { ownerId, runnerId } = mapping;
  if (await orbitModelsByDefault(prisma, mapping)) return ORBIT_MODELS_SEED;
  const initialProvider = await managedInitialProvider(prisma, mapping);
  if (initialProvider) {
    const engine = recordedEngine(initialProvider);
    if (engine) return { engine, provider: initialProvider, providerBuiltin: true, model: null };
    return {
      engine: await legacySessionEngine(prisma, { provider: initialProvider, providerBuiltin: false, ownerId }),
      provider: initialProvider,
      providerBuiltin: false,
      model: null,
    };
  }
  const key = await managedFirstSessionKey(prisma, ownerId, runnerId);
  if (!key) {
    if (await managedUnreadyTrialDefault(prisma, ownerId, runnerId)) {
      return {
        engine: AgentProvider.OPENCODE,
        provider: AgentProvider.OPENCODE,
        providerBuiltin: true,
        model: OPENCODE_FREE_DEFAULT_MODEL,
      };
    }
    return DEFAULT_AGENT_PROVIDER;
  }
  return {
    engine: await legacySessionEngine(prisma, { provider: key, providerBuiltin: false, ownerId }),
    provider: key,
    providerBuiltin: false,
    model: null,
  };
}

/** The seed for one workspace, with the floor applied. */
export async function agentProviderSeed(
  prisma: Prisma.TransactionClient,
  workspaceId: string,
  machine?: SeedMachine,
): Promise<AgentProviderSeed> {
  const seeds = await lastProviderByWorkspace(prisma, [workspaceId], machine);
  return seeds.get(workspaceId) ?? DEFAULT_AGENT_PROVIDER;
}

/**
 * Attach the derived default to workspace payloads.
 *
 * `lastProvider` is the honest name and what clients read, with `lastEngine` beside it: the engine that
 * session ran on (null when nobody can tell), and `lastModel`: the model it runs on, which a new-session
 * draft preselects (null before its first claim, and for a workspace with no such session). `provider` is kept as a read-only alias for one release:
 * iOS and macOS builds already in the field read it for a workspace's badge and avatar, and dropping it
 * would render every workspace as Claude until those ship. None is stored — the column is gone
 * (migration 0088).
 */
export function withProviderSeed<T extends { id: string }>(
  workspaces: T[],
  seeds: Map<string, AgentProviderSeed>,
): Array<T & {
  lastEngine: AgentProvider | null;
  lastProvider: string;
  lastModel: string | null;
  provider: string;
  providerBuiltin: boolean;
}> {
  return workspaces.map((workspace) => {
    const seed = seeds.get(workspace.id) ?? DEFAULT_AGENT_PROVIDER;
    return {
      ...workspace,
      lastEngine: seed.engine,
      lastProvider: seed.provider,
      lastModel: seed.model ?? null,
      provider: seed.provider,
      providerBuiltin: seed.providerBuiltin,
    };
  });
}
