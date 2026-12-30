import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import type { LandingHold } from '@prisma/client';
import { toUuid, type LandingHoldDto, type LandingHoldLineDto, type LandingHoldsResponse, type MergeFirstBody, type MergeFirstResponse } from '@orbit/shared';

import type { AuthUser } from '../common/current-user.decorator';
import { assertAdmin, assertInCharge, notInCharge } from '../auth/work-decisions';
import { hiddenWork, viewerOf, type WorkViewer } from '../auth/work-visibility';
import { PrismaService } from '../prisma/prisma.service';
import { PushService } from '../push/push.service';
import { answerersOf } from '../push/work-recipient';
import { approveHold, declineHold, extendHold, releaseHold, requestHold, startHold } from './landing-hold';
import { LandingHoldLineService } from './landing-hold-line.service';
import { landingHoldLineDto } from './landing-hold-line-view';
import { holdSubjects, landingHoldDtos, personReading, sessionReading, type HoldReader } from './landing-hold-view';

/** A route only a person may take, reached by a request that acts for a session. */
export const LANDING_HOLD_OWNER_CHANNEL_ONLY = 'LANDING_HOLD_OWNER_CHANNEL_ONLY';
/** An agent's route, reached by a session that does not coordinate the project. */
export const LANDING_HOLD_COORDINATOR_ONLY = 'LANDING_HOLD_COORDINATOR_ONLY';

const STATES = ['REQUESTED', 'TAKING', 'HELD', 'DRAINING', 'FREE', 'CLOSED'];
const LISTED = 50;

type Person = Pick<AuthUser, 'ownerId' | 'actorId' | 'role'>;
/** An agent, as the runner's door found it: the session it says it runs in, and what that one may see. */
export interface HoldAgent { ownerId: string; sessionId: string | undefined; viewer: WorkViewer }

/** Refuses a request that names an acting session, before anything is read. */
function refuseSession(actingSessionId: string | undefined): void {
  if (actingSessionId?.trim()) {
    throw new ForbiddenException({
      code: LANDING_HOLD_OWNER_CHANNEL_ONLY,
      message: 'Only a person signed in to Orbit may do this. An agent asks with landing_hold_request.',
    });
  }
}

/**
 * Who may ask for a hold, start, approve, extend and release one (docs/landing-hold-design.md §5). It keeps every other
 * member of a team out of the branch, so in a team starting, approving and extending are an ADMIN's or OWNER's: the
 * routes refuse everybody else (@TeamRole), and this asks again. Asking is the coordinator's or the responsible
 * person's; releasing is either's. `landing-hold.ts` is what a hold then does.
 */
@Injectable()
export class LandingHoldService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly push?: PushService,
    @Optional() private readonly line?: LandingHoldLineService,
  ) {}

  // ── A person ───────────────────────────────────────────────────────────────────────────────────

  async request(user: Person, input: { projectId: string; candidateId: string; actingSessionId?: string }): Promise<LandingHoldDto> {
    refuseSession(input.actingSessionId);
    await assertInCharge(this.prisma, user.ownerId, user.actorId, { projectId: input.projectId });
    return this.asked(user.ownerId, { ...input, requestedById: user.actorId }, await this.personReading(user));
  }

  async start(user: Person, input: {
    projectId: string; candidateId: string; limitMinutes?: number; actingSessionId?: string;
  }): Promise<LandingHoldDto> {
    await this.assertApprover(user, input.actingSessionId);
    return this.taken(user, () => startHold(this.prisma, {
      ownerId: user.ownerId, projectId: input.projectId, candidateId: input.candidateId,
      approvedById: user.actorId, limitMinutes: input.limitMinutes,
    }));
  }

  async approve(user: Person, input: { holdId: string; limitMinutes?: number; actingSessionId?: string }): Promise<LandingHoldDto> {
    await this.assertApprover(user, input.actingSessionId);
    return this.taken(user, () => approveHold(this.prisma, {
      ownerId: user.ownerId, holdId: input.holdId, approvedById: user.actorId, limitMinutes: input.limitMinutes,
    }));
  }

  async decline(user: Person, input: { holdId: string; actingSessionId?: string }): Promise<LandingHoldDto> {
    await this.assertApprover(user, input.actingSessionId);
    return this.shown(await declineHold(this.prisma, { ownerId: user.ownerId, holdId: input.holdId }), await this.personReading(user));
  }

  async extend(user: Person, input: { holdId: string; minutes?: number; actingSessionId?: string }): Promise<LandingHoldDto> {
    await this.assertApprover(user, input.actingSessionId);
    return this.shown(
      await extendHold(this.prisma, { ownerId: user.ownerId, holdId: input.holdId, minutes: input.minutes }), await this.personReading(user),
    );
  }

  /** Merge now: one ready item goes in past the hold, which goes on. The answer's `hold.mergeFirst` is what that costs. */
  async mergeFirst(user: Person, input: Partial<MergeFirstBody> & { holdId: string; actingSessionId?: string }): Promise<MergeFirstResponse> {
    await this.assertApprover(user, input.actingSessionId);
    const { kind, id, holdId, extendMinutes } = input;
    const others: unknown[] = ['PULL_REQUEST', 'LAND_PROMOTION'];
    if (others.includes(kind)) {
      throw new BadRequestException('Merge now lets in a session merge or a project landing. A pull request or a promotion waits in line and goes in on its turn.');
    }
    if (kind !== 'SESSION_MERGE' && kind !== 'PROJECT_LANDING') throw new BadRequestException('kind must be SESSION_MERGE or PROJECT_LANDING');
    if (!id) throw new BadRequestException('id is required');
    await this.hold(user.ownerId, holdId);
    // The work it is part of. Another member's private work is named to nobody else, so it is answered as if it were not there.
    const workId = kind === 'SESSION_MERGE'
      ? (await this.prisma.session.findFirst({ where: { id, ownerId: user.ownerId }, select: { id: true } }))?.id
      : (await this.prisma.projectLandingCandidate.findFirst({ where: { id, ownerId: user.ownerId }, select: { projectId: true } }))?.projectId;
    if (!workId || (await hiddenWork(this.prisma, viewerOf(user), [workId])).has(workId)) {
      throw new NotFoundException(kind === 'SESSION_MERGE' ? 'session not found' : 'landing candidate not found');
    }
    const went = await this.line!.letFirst({ ownerId: user.ownerId, holdId, kind, id, extendMinutes, allowedById: user.actorId });
    return { ...went, hold: await this.shown(await this.hold(user.ownerId, holdId), await this.personReading(user)) };
  }

  async release(user: Person, input: { holdId: string; actingSessionId?: string }): Promise<LandingHoldDto> {
    refuseSession(input.actingSessionId);
    const reader = await this.personReading(user);
    if (!reader.approver) {
      const { projectId } = await this.hold(user.ownerId, input.holdId);
      const [personId] = await answerersOf(this.prisma, user.ownerId, [{ projectId }]);
      if (personId !== user.actorId) {
        throw notInCharge(personId, 'Only an admin of the team or the person in charge of this project may release the branch.');
      }
    }
    return this.shown(
      await releaseHold(this.prisma, { ownerId: user.ownerId, holdId: input.holdId, releasedById: user.actorId }), reader,
    );
  }

  /**
   * The account's requests and holds, newest first. Asking for a hold that would keep the whole team out is an admin's to
   * answer, so they see each request; another member's private request or closed one is nobody else's to know of.
   */
  async list(user: Person, input: { projectId?: string; state?: string }): Promise<LandingHoldsResponse> {
    const state = input.state?.trim() || undefined;
    if (state && !STATES.includes(state)) throw new BadRequestException(`state must be one of ${STATES.join(', ')}`);
    const reader = await this.personReading(user);
    const where = { ownerId: user.ownerId, projectId: input.projectId, state };
    const held = await this.prisma.landingHold.groupBy({ by: ['projectId'], where, _count: true });
    const hidden = await hiddenWork(this.prisma, viewerOf(user), held.map((row) => row.projectId));
    const holds = await this.prisma.landingHold.findMany({
      where: {
        ...where,
        ...(reader.approver || hidden.size === 0 ? {} : { NOT: { projectId: { in: [...hidden] }, state: { in: ['REQUESTED', 'CLOSED'] } } }),
      },
      orderBy: [{ requestedAt: 'desc' }, { id: 'desc' }],
      take: LISTED,
    });
    return { holds: await landingHoldDtos(this.prisma, user.ownerId, holds, reader) };
  }

  /** One hold with its line. Who may not be told of a request (see `list`) is answered as if it were not there. */
  async read(user: Person, holdId: string): Promise<LandingHoldLineDto> {
    const hold = await this.hold(user.ownerId, holdId);
    const reader = await this.personReading(user);
    if (!reader.approver && ['REQUESTED', 'CLOSED'].includes(hold.state)
        && (await hiddenWork(this.prisma, reader.viewer, [hold.projectId])).has(hold.projectId)) {
      throw new NotFoundException('landing hold not found');
    }
    return landingHoldLineDto(this.prisma, hold, reader);
  }

  // ── The project's coordinator ──────────────────────────────────────────────────────────────────

  async requestAsAgent(agent: HoldAgent, input: { projectId: string; candidateId: string }): Promise<LandingHoldDto> {
    const sessionId = await this.assertCoordinates(agent, input.projectId);
    return this.asked(agent.ownerId, { ...input, requestedBySessionId: sessionId }, sessionReading(agent.viewer, sessionId));
  }

  async releaseAsAgent(agent: HoldAgent, holdId: string): Promise<LandingHoldDto> {
    const { projectId } = await this.hold(agent.ownerId, holdId);
    const sessionId = await this.assertCoordinates(agent, projectId);
    return this.shown(await releaseHold(this.prisma, { ownerId: agent.ownerId, holdId }), sessionReading(agent.viewer, sessionId));
  }

  /** The session, once it is this project's coordinator and has not finished. */
  private async assertCoordinates(agent: HoldAgent, projectId: string): Promise<string> {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, ownerId: agent.ownerId }, select: { coordinatorSessionId: true },
    });
    if (!project) throw new NotFoundException('project not found');
    let sessionId: string | null = null;
    try {
      sessionId = agent.sessionId?.trim() ? toUuid(agent.sessionId.trim()) : null;
    } catch { /* not an id: refused below */ }
    const live = sessionId !== null && sessionId === project.coordinatorSessionId && await this.prisma.session.findFirst({
      where: { id: sessionId, ownerId: agent.ownerId, deletedAt: null, finishedAt: null }, select: { id: true },
    });
    if (!live) {
      throw new ForbiddenException({
        code: LANDING_HOLD_COORDINATOR_ONLY,
        message: 'Only this project’s active coordinator session may ask for a hold or release one.',
      });
    }
    return live.id;
  }

  // ── Shared ─────────────────────────────────────────────────────────────────────────────────────

  private async assertApprover(user: Person, actingSessionId: string | undefined): Promise<void> {
    refuseSession(actingSessionId);
    await assertAdmin(this.prisma, user.ownerId, user.actorId, 'Holding a branch keeps the whole team from merging into it, so an admin decides.');
  }

  private personReading(user: Person): Promise<HoldReader> {
    return personReading(this.prisma, user.ownerId, user.actorId);
  }

  private async hold(ownerId: string, holdId: string): Promise<LandingHold> {
    const hold = await this.prisma.landingHold.findFirst({ where: { id: holdId, ownerId } });
    if (!hold) throw new NotFoundException('landing hold not found');
    return hold;
  }

  private async asked(
    ownerId: string,
    input: { projectId: string; candidateId: string; requestedById?: string; requestedBySessionId?: string },
    reader: HoldReader,
  ): Promise<LandingHoldDto> {
    const now = new Date();
    const hold = await requestHold(this.prisma, { ...input, ownerId, now });
    // Asked again, a landing gets the request it has, whose approver has been told already.
    if (hold.state === 'REQUESTED' && hold.requestedAt.getTime() === now.getTime()) void this.push?.notifyLandingHold('REQUEST', hold);
    return this.shown(hold, reader);
  }

  /** What a start or an approval answers. Refused because the branch is taken, it says for whom, as far as this person may know. */
  private async taken(user: Person, take: () => Promise<LandingHold>): Promise<LandingHoldDto> {
    const reader = await this.personReading(user);
    try {
      return await this.shown(await take(), reader);
    } catch (error) {
      const body = error instanceof ConflictException ? error.getResponse() as Record<string, unknown> : null;
      if (body?.code !== 'LANDING_HOLD_TAKEN') throw error;
      const { projectId, candidateId } = body.takenBy as { projectId: string; candidateId: string };
      const subjects = await holdSubjects(this.prisma, reader.viewer, [{ ownerId: user.ownerId, projectId, candidateId }]);
      throw new ConflictException({ ...body, takenBy: subjects.get(candidateId) });
    }
  }

  private async shown(hold: LandingHold, reader: HoldReader): Promise<LandingHoldDto> {
    return (await landingHoldDtos(this.prisma, hold.ownerId, [hold], reader))[0]!;
  }
}
