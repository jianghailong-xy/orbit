import { createParamDecorator, type ExecutionContext, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { toUuid } from '@orbit/shared';
import { PrismaService } from '../prisma/prisma.service';
import { AccountMemberships } from './account-memberships';
import { askerOf, SESSION_ASKER } from './work-people';
import { NOBODY, readersOf, viewerFrom, type WorkViewer } from './work-visibility';

/**
 * The header a runner's process names the session it runs in with, on every call it makes (src/runner-go/transport.go,
 * callerSessionHeader). A call that acts for its session names it in X-Orbit-Session-Id, which says the same here.
 */
export const CALLER_SESSION_HEADER = 'x-orbit-caller-session';

/** The session a runner's process says it runs in, if this runner hosts it or runs a SubAgent for it (docs/subagent-design.md §10). */
export function sessionHosted(runnerId: string, caller: unknown): Prisma.SessionWhereInput | null {
  if (typeof caller !== 'string' || caller === '') return null;
  try {
    return {
      id: toUuid(caller),
      OR: [{ assignedRunnerId: runnerId }, { subagentRuns: { some: { targetRunnerId: runnerId, status: 'RUNNING' } } }],
    };
  } catch {
    return null;
  }
}

/**
 * Who an agent reads for (docs/team-design.md §7.1). An agent answers in a session, so what it may read of a team's
 * work is what the people who read that answer may:
 *
 *   - on a member's message, what that member sees: they asked;
 *   - on a turn nobody sent (a task's prompt, a wake-up, another session's message), what everybody who can read the
 *     session sees: shared work in a session the team reads, and in a private one what its own people both see.
 *     Otherwise one member could leave a request behind for a turn that reads as another;
 *   - with no session named, or one that is not on this runner, what the team shares.
 *
 * The session is the one the call says it is from. An agent on a team's runner that names another member's private
 * session there is told what that member sees, as it can read that session's files on the same disk (§7.3).
 */
@Injectable()
export class AgentViewers {
  /** Whether each account a runner is of is a team: what an account is never changes. */
  private readonly teams = new Map<string, boolean>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly memberships: AccountMemberships,
  ) {}

  async viewerFor(runner: { id: string; ownerId: string }, caller: unknown): Promise<WorkViewer> {
    const { ownerId } = runner;
    if (!(await this.isTeam(ownerId))) return viewerFrom(ownerId);
    const session = await this.sessionOn(runner, caller);
    if (!session) return { ownerId, people: [NOBODY] };
    return this.viewerIn(ownerId, session.id, session.turns.map((turn) => turn.sentById!));
  }

  /**
   * Whom the work an agent makes in this session is for (`askerOf`), who sees it whoever the agent reads for. On a turn
   * nobody sent, in a session the team reads, those are not the same, and the agent is told of what it has just made.
   */
  async makerFor(runner: { id: string; ownerId: string }, caller: unknown): Promise<WorkViewer> {
    return { ownerId: runner.ownerId, people: [askerOf(await this.sessionOn(runner, caller)) ?? NOBODY] };
  }

  /** The same as `viewerFor` for one turn, whose message is given what it refers to (tasks/reference-expansion.ts). */
  async viewerOfTurn(ownerId: string, sessionId: string, turnId: string): Promise<WorkViewer> {
    if (!(await this.isTeam(ownerId))) return viewerFrom(ownerId);
    const turn = await this.prisma.conversationTurn.findUnique({ where: { id: turnId }, select: { sentById: true } });
    return this.viewerIn(ownerId, sessionId, turn?.sentById ? [turn.sentById] : []);
  }

  private async viewerIn(ownerId: string, sessionId: string, senders: readonly string[]): Promise<WorkViewer> {
    if (senders.length === 0) return { ownerId, people: await readersOf(this.prisma, ownerId, sessionId) };
    return { ownerId, people: await Promise.all([...new Set(senders)].map((person) => this.asMember(person, ownerId))) };
  }

  private async sessionOn(runner: { id: string; ownerId: string }, caller: unknown) {
    const hosted = sessionHosted(runner.id, caller);
    return hosted && this.prisma.session.findFirst({
      where: { ...hosted, ownerId: runner.ownerId }, select: { id: true, ...SESSION_ASKER },
    });
  }

  /** The person as they are in the team now: NOBODY once they have left it, or only view it. */
  private async asMember(person: string, accountId: string): Promise<string> {
    const role = await this.memberships.role(person, accountId);
    return role && role !== 'VIEWER' ? person : NOBODY;
  }

  private async isTeam(accountId: string): Promise<boolean> {
    let team = this.teams.get(accountId);
    if (team === undefined) {
      team = (await this.prisma.account.findUnique({ where: { id: accountId }, select: { kind: true } }))?.kind === 'TEAM';
      this.teams.set(accountId, team);
    }
    return team;
  }
}

/** Who the agent behind this call reads for, as the door found (work-visibility.interceptor.ts). */
export const AgentViewer = createParamDecorator((_data: unknown, ctx: ExecutionContext): WorkViewer => {
  const { workViewer, runner } = ctx.switchToHttp().getRequest<{ workViewer?: WorkViewer; runner: { ownerId: string } }>();
  return workViewer ?? viewerFrom(runner.ownerId);
});
