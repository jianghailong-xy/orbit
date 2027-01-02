import {
  Controller,
  ForbiddenException,
  Get,
  Headers,
  Injectable,
  NestMiddleware,
  NotFoundException,
  Param,
  UseGuards,
} from '@nestjs/common';
import { Prisma, type Runner } from '@prisma/client';
import { HELP_ASK_READS, RUN_FAILURE_SCOPES, runFailureKind, uuidToBase62, type HelpAskRead } from '@orbit/shared';
import type { NextFunction, Request, Response } from 'express';
import { roleCovers } from '../auth/team-role';
import { usedRunnerEngines } from '../common/runner-engines';
import { PrismaService } from '../prisma/prisma.service';
import { usableProviderScope } from '../providers/custom-provider';
import { orbitModelsEnabled } from '../providers/orbit-models';
import { hasOrbitModelsCredit } from '../providers/orbit-models-credit';
import { COMPATIBILITY_GUARD_SLUGS } from '../providers/providers.service';
import { loginsFor, type LoginWork, RUNNER_LOGINS } from '../providers/runner-logins';
import { usablePoolScope } from '../providers/usable-pools';
import { CurrentRunner } from '../runner-api/current-runner.decorator';
import { RUNNER_CALLER_HEADER } from '../runner-api/runner-link-required';
import { RunnerAuthGuard } from '../runner-api/runner-auth.guard';
import { RUNNER_BEATS, runnerIsOnline, runnerPresentAt } from '../runners/runner-presence';
import { legacySessionStatus, LEGACY_STATUS_SELECT, readLandingSettlements } from '../sessions/session-legacy-words';
import { turnStateOf } from '../sessions/session-turn-state';
import { AgentViewer } from '../auth/agent-viewer';
import { ReadsNeither } from '../auth/owner-actor-reads.decorator';
import { NOBODY, seenWhere, type WorkReader } from '../auth/work-visibility';
import { VISIBLE_WORKSPACE } from '../workspaces/visible-workspace';

/**
 * What an Ask may read of the account (docs/mocks/help-center board 02 ②: "machine status and heartbeat, session
 * status, task status, account quota"), and the fence that holds it to that.
 *
 * The four reads are GET /runner/help-ask/<read>, each answered only to an Ask session (`x-orbit-session-id` names a
 * session with `help_ask` set) of the runner's owner, on the runner that asked: an ordinary session reads the account
 * through its own tools, and these doors are for nobody else. Each answers the fewest fields that say the state —
 * names, statuses, times, quota windows — and never a prompt, a transcript, a file, a repository or a key.
 *
 * The fence (`HelpAskRunnerFence`): a call made with the runner credential by a process that is not the runner daemon —
 * `orbit mcp` or the CLI, which name themselves in `x-orbit-runner-caller` — on behalf of an Ask session reaches no
 * runner door but these four. The runner already starts an Ask with nothing else to call (runner-go help_ask.go);
 * this is the server's own refusal, so a runner that got that wrong still could not write.
 */

/** The doors an Ask's tools may call, method and path: the four reads, and nothing else. */
export const HELP_ASK_ALLOWED_RUNNER_ROUTES: ReadonlyArray<{ method: 'GET'; path: string }> = HELP_ASK_READS.map(
  (read) => ({ method: 'GET' as const, path: `/runner/help-ask/${read}` }),
);

/** How many sessions and tasks a read lists, newest first. */
const READ_ROWS = 30;

/** The refusal an Ask's tool gets at any other door. */
export function helpAskReadOnlyRefusal(method: string, path: string): ForbiddenException {
  return new ForbiddenException({
    code: 'HELP_ASK_READ_ONLY',
    message: `An Ask is read-only: it may read machine, session and task status and the account's quota, and nothing else (${method} ${path} refused).`,
  });
}

/** The path a request names below the API prefix: `/api/runner/x` and `/runner/x` are both `/runner/x`. */
export function runnerPathOf(url: string): string | null {
  const path = url.split('?')[0];
  const match = path.match(/^(?:\/api)?(\/runner(?:\/.*)?)$/u);
  return match ? match[1].replace(/\/+$/u, '') || '/runner' : null;
}

/** Whether an Ask may make this call. */
export function helpAskMayCall(method: string, path: string): boolean {
  return HELP_ASK_ALLOWED_RUNNER_ROUTES.some((route) => route.method === method.toUpperCase() && route.path === path);
}

/**
 * Whether a session is an Ask. `help_ask` never changes once the row is written (0850's guard), so an answer once read
 * stays true for the life of the process; the cache holds the last ids asked about, both answers.
 */
@Injectable()
export class HelpAskSessions {
  private readonly known = new Map<string, boolean>();

  constructor(private readonly prisma: PrismaService) {}

  async isAsk(sessionId: string): Promise<boolean> {
    const cached = this.known.get(sessionId);
    if (cached !== undefined) return cached;
    if (!/^[0-9a-f-]{36}$/iu.test(sessionId)) return false;
    const rows = await this.prisma.$queryRaw<Array<{ ask: boolean }>>`
      SELECT ("help_ask" IS NOT NULL) AS "ask" FROM "session" WHERE "id" = ${sessionId}::uuid`;
    const ask = rows[0]?.ask === true;
    // A session that does not exist yet answers false, and is not remembered: it may be written a moment later.
    if (rows.length > 0) {
      if (this.known.size >= 10_000) this.known.delete(this.known.keys().next().value as string);
      this.known.set(sessionId, ask);
    }
    return ask;
  }
}

/** The fence, on every /runner route (help-ask.module.ts), after the session header is read as a uuid. */
@Injectable()
export class HelpAskRunnerFence implements NestMiddleware {
  constructor(private readonly sessions: HelpAskSessions) {}

  async use(req: Request, _res: Response, next: NextFunction): Promise<void> {
    try {
      const caller = req.headers[RUNNER_CALLER_HEADER];
      const sessionId = req.headers['x-orbit-session-id'];
      const path = runnerPathOf(req.originalUrl ?? req.url);
      if (caller && typeof sessionId === 'string' && sessionId !== '' && path
        && !helpAskMayCall(req.method, path) && (await this.sessions.isAsk(sessionId))) {
        throw helpAskReadOnlyRefusal(req.method, path);
      }
      next();
    } catch (error) {
      next(error);
    }
  }
}

/** Machine status and heartbeat: every machine of the account, online or not, and when it was last heard from. `ask`: the
 *  account and who asked, whose own sign-ins a team's machine answers with. */
export async function readMachines(prisma: PrismaService, ask: LoginWork, now = Date.now()) {
  const runners = await prisma.runner.findMany({
    where: { ownerId: ask.ownerId },
    orderBy: [{ position: 'asc' }, { name: 'asc' }],
    select: {
      id: true, name: true, displayName: true, status: true, ...RUNNER_BEATS, version: true, maxConcurrent: true,
      engines: true, defaultRemoved: true, ...RUNNER_LOGINS,
    },
  });
  return {
    machines: runners.map((runner) => {
      const beat = runnerPresentAt(runner);
      const theirs = loginsFor(runner, ask);
      const engines: unknown = theirs.noLoginFor ? usedRunnerEngines({ ...theirs, accountNames: null }) : runner.engines;
      return {
        id: runner.id,
        name: runner.displayName || runner.name,
        online: runnerIsOnline(runner, now),
        lastHeartbeatAt: beat ? beat.toISOString() : null,
        secondsSinceHeartbeat: beat ? Math.max(0, Math.round((now - beat.getTime()) / 1000)) : null,
        runnerVersion: runner.version,
        maxConcurrent: runner.maxConcurrent,
        engines: (Array.isArray(engines) ? (engines as Array<Record<string, unknown>>) : []).map((e) => ({
          engine: e.engine, installed: e.installed, signedIn: e.auth,
        })),
      };
    }),
  };
}

/** Session status: the account's newest sessions not in Trash (Asks left out), with where each runs and where it stands. */
export async function readSessions(prisma: PrismaService, reader: WorkReader) {
  const sessions = await prisma.session.findMany({
    where: { ...seenWhere(reader, 'session'), deletedAt: null, helpAsk: { equals: Prisma.DbNull } },
    orderBy: [{ updatedAt: 'desc' }],
    take: READ_ROWS,
    select: {
      id: true, title: true, ...LEGACY_STATUS_SELECT, error: true, failureKind: true, failureScope: true, retryAt: true, completedAt: true, createdAt: true, updatedAt: true,
      lastTurnAt: true, engine: true, model: true,
      assignedRunner: { select: { name: true, displayName: true } },
      workspace: { select: { name: true } },
    },
  });
  const landings = await readLandingSettlements(prisma, sessions);
  return {
    sessions: sessions.map((s) => ({
      id: s.id,
      title: s.title,
      status: legacySessionStatus(s, landings.get(s.id)),
      paused: turnStateOf(s) === 'ABANDONED',
      completed: s.completedAt !== null,
      failureKind: runFailureKind(s),
      failureScope: RUN_FAILURE_SCOPES.find(scope => scope === s.failureScope) ?? null,
      retryAt: s.retryAt?.toISOString() ?? null,
      machine: s.assignedRunner ? s.assignedRunner.displayName || s.assignedRunner.name : null,
      workspace: s.workspace?.name ?? null,
      engine: s.engine,
      model: s.model,
      lastActiveAt: (s.lastTurnAt ?? s.createdAt).toISOString(),
    })),
  };
}

/** Task status: the account's newest tasks that have not ended, and the newest that failed. */
export async function readTasks(prisma: PrismaService, reader: WorkReader) {
  const tasks = await prisma.task.findMany({
    where: { ...seenWhere(reader, 'task'), status: { in: ['OPEN', 'IN_PROGRESS', 'FAILED'] } },
    orderBy: [{ updatedAt: 'desc' }],
    take: READ_ROWS,
    select: { id: true, title: true, status: true, updatedAt: true, dispatchHold: true, project: { select: { title: true } } },
  });
  return {
    tasks: tasks.map((t) => ({
      id: t.id,
      title: t.title,
      status: t.status,
      held: t.dispatchHold,
      project: t.project?.title ?? null,
      updatedAt: t.updatedAt.toISOString(),
    })),
  };
}

function quotaFacts(value: Prisma.JsonValue): Prisma.JsonValue {
  if (!value || typeof value !== 'object') return null;
  if (Array.isArray(value)) return value.map(quotaFacts);
  const facts: Prisma.JsonObject = {};
  for (const [key, item] of Object.entries(value)) {
    if (item === undefined) continue;
    if (key === 'accounts' && item && typeof item === 'object' && !Array.isArray(item)) {
      facts[key] = Object.fromEntries(Object.entries(item).map(([id, account]) => [id, quotaFacts(account ?? null)]));
    } else if (['claude', 'codex', 'antigravity', 'cursor', 'kimi', 'primary', 'secondary', 'rateLimits', 'buckets',
      'fiveHour', 'sevenDay', 'sevenDayOpus', 'sevenDaySonnet', 'month', 'monthCode', 'includedUsage'].includes(key)) {
      facts[key] = quotaFacts(item);
    } else if (typeof item === 'number' && ['utilization', 'remainingFraction', 'percentUsed', 'windowDurationMins'].includes(key)) {
      facts[key] = item;
    } else if (typeof item === 'string' && ['resetsAt', 'resetTime'].includes(key) && Number.isFinite(Date.parse(item))) {
      facts[key] = new Date(item).toISOString();
    }
  }
  return facts;
}

/** Account quota: each machine's engine quota windows as its last heartbeat reported them, on a team's machine those of the
 *  asker's own accounts. */
export async function readQuota(prisma: PrismaService, ask: LoginWork) {
  const runners = await prisma.runner.findMany({
    where: { ownerId: ask.ownerId },
    orderBy: [{ position: 'asc' }, { name: 'asc' }],
    select: { name: true, displayName: true, engines: true, defaultRemoved: true, planUsage: true, accountPauses: true, ...RUNNER_LOGINS },
  });
  return {
    machines: runners.map((row) => loginsFor(row, ask)).map((runner) => ({
      machine: runner.displayName || runner.name,
      planUsage: quotaFacts(runner.planUsage),
      accountPauses: runner.accountPauses ?? null,
    })),
  };
}

/** Account kind, visible workspaces, model readiness, and (for a team) role and Get started progress. */
export async function readAccountOverview(
  prisma: PrismaService,
  ask: LoginWork,
  machines: ReadonlyArray<{ engines: ReadonlyArray<{ signedIn: unknown }> }>,
  now = Date.now(),
) {
  const [account, workspaces, key, pool] = await Promise.all([
    prisma.account.findUnique({ where: { id: ask.ownerId }, select: { kind: true, name: true } }),
    prisma.workspace.findMany({
      where: { ownerId: ask.ownerId, ...VISIBLE_WORKSPACE },
      orderBy: [{ position: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }],
      take: READ_ROWS,
      select: { id: true, name: true },
    }),
    prisma.modelProvider.findFirst({
      where: { AND: [await usableProviderScope(prisma, ask.ownerId), { enabled: true, slug: { notIn: COMPATIBILITY_GUARD_SLUGS } }] },
      select: { id: true },
    }),
    prisma.providerPool.findFirst({ where: usablePoolScope(ask.ownerId), select: { id: true } }),
  ]);
  const hasSignedInEngine = machines.some((m) => m.engines.some((e) => e.signedIn === 'yes'));
  const sharedModelConnected = Boolean(key || pool);
  const modelConnected = sharedModelConnected || hasSignedInEngine;
  const workspaceRows = workspaces.map((w) => ({ id: uuidToBase62(w.id), name: w.name }));
  if (account?.kind !== 'TEAM') {
    // Someone on Orbit's own model has none connected, and can send all the same (docs/orbit-models-design.md §3).
    const orbitModel = orbitModelsEnabled() && !modelConnected
      ? (await hasOrbitModelsCredit(prisma, ask.ownerId)
          ? 'accepted: new sessions start on Orbit’s own model, on a free credit, until a model is connected'
          : 'not accepted: where setup offers it, Start free starts on Orbit’s own model, on a free credit, with no model connected')
      : null;
    return {
      account: { kind: 'PERSONAL' as const },
      modelConnected,
      ...(orbitModel ? { orbitModel } : {}),
      workspaces: workspaceRows,
    };
  }
  const teamViewer = { ownerId: ask.ownerId, people: [NOBODY] };
  const [member, memberCount, sharedSession, sharedTask, sharedProject] = await Promise.all([
    ask.requestedById
      ? prisma.accountMember.findFirst({
          where: { accountId: ask.ownerId, userId: ask.requestedById, removedAt: null },
          select: { role: true },
        })
      : Promise.resolve(null),
    prisma.accountMember.count({ where: { accountId: ask.ownerId, removedAt: null } }),
    prisma.session.findFirst({
      where: { ...seenWhere(teamViewer, 'session'), deletedAt: null, helpAsk: { equals: Prisma.DbNull } },
      select: { id: true },
    }),
    prisma.task.findFirst({ where: seenWhere(teamViewer, 'task'), select: { id: true } }),
    prisma.project.findFirst({ where: seenWhere(teamViewer, 'project'), select: { id: true } }),
  ]);
  const role = member?.role ?? null;
  const isAdminRole = Boolean(role && roleCovers(role, 'ADMIN'));
  const [pendingInvites, pendingJoinRequests] = isAdminRole
    ? await Promise.all([
        prisma.accountInvite.count({
          where: { accountId: ask.ownerId, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date(now) } },
        }),
        prisma.accountJoinRequest.count({ where: { accountId: ask.ownerId, state: 'PENDING' } }),
      ])
    : [0, 0];
  return {
    account: {
      kind: 'TEAM' as const,
      name: account.name,
      role,
      setup: {
        sharedModelConnected,
        hasWorkspace: workspaceRows.length > 0,
        memberCount,
        ...(isAdminRole ? { pendingInvites, pendingJoinRequests } : {}),
        hasSharedWork: Boolean(sharedSession || sharedTask || sharedProject),
      },
    },
    modelConnected,
    workspaces: workspaceRows,
  };
}

/**
 * GET /runner/help-ask/:read — the four reads, to an Ask session of the runner's owner on this runner alone. Any
 * other caller is the 404 of a door that is not there for it.
 */
@UseGuards(RunnerAuthGuard)
@Controller('runner/help-ask')
@ReadsNeither()
export class RunnerHelpAskController {
  constructor(private readonly prisma: PrismaService) {}

  @Get(':read')
  async read(
    @CurrentRunner() runner: Runner,
    @Param('read') read: string,
    @Headers('x-orbit-session-id') sessionId?: string,
    @AgentViewer() viewer: WorkReader = runner.ownerId,
  ) {
    if (!(HELP_ASK_READS as readonly string[]).includes(read)) throw new NotFoundException('no such help read');
    if (!sessionId || !/^[0-9a-f-]{36}$/iu.test(sessionId)) throw new NotFoundException('these reads answer an Ask session');
    const session = await this.prisma.session.findFirst({
      where: { id: sessionId, ownerId: runner.ownerId, assignedRunnerId: runner.id, helpAsk: { not: Prisma.DbNull } },
      select: { id: true, ownerId: true, requestedById: true },
    });
    if (!session) throw new NotFoundException('these reads answer an Ask session');
    switch (read as HelpAskRead) {
      case 'machines': return readMachines(this.prisma, session);
      case 'sessions': return readSessions(this.prisma, viewer);
      case 'tasks': return readTasks(this.prisma, viewer);
      case 'quota': return readQuota(this.prisma, session);
    }
  }
}
