import { randomBytes } from 'node:crypto';
import { ConflictException, ForbiddenException, HttpException, HttpStatus, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { AccountRole, Prisma } from '@prisma/client';
import { AccountMemberships } from '../auth/account-memberships';
import { roleCovers } from '../auth/team-role';
import { sha256 } from '../common/crypto.util';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { enqueueJoinAnswer } from '../email/email-outbox';
import { publicOrigin } from '../email/email-settings.service';
import { PUSH_AS_ME_UNANSWERED } from '../github/landing-person';
import { PrismaService } from '../prisma/prisma.service';
import { decryptSecret, encryptSecret } from '../providers/provider-crypto';
import { PushService } from '../push/push.service';
import { ACCOUNT_VIEW, AccountsService, assertSeatAvailable, DAY_MS, LIVE, OPEN_INVITE, record, TEAM_ALREADY_MEMBER, viewOf } from './accounts.service';
import { roleTakesSeat } from './allowances';

/** How often one person can ask in a day, over all teams, and how many can ask by one link: each is news to the owners and admins. */
export const JOIN_ASKS_PER_PERSON_DAY = 10;
export const JOIN_ASKS_PER_LINK_DAY = 50;

/** The refusals, each with its code. */
export const TEAM_LINK_NOT_FOUND = 'TEAM_LINK_NOT_FOUND';
export const TEAM_JOIN_DECLINED = 'TEAM_JOIN_DECLINED';
export const TEAM_JOIN_LIMIT = 'TEAM_JOIN_LIMIT';
export const TEAM_JOIN_NOT_FOUND = 'TEAM_JOIN_NOT_FOUND';
export const TEAM_JOIN_ANSWERED = 'TEAM_JOIN_ANSWERED';

/** The roles somebody can be let in with, as an invitation from the web gives them: the others are given to people already in. */
export type JoinRole = Extract<AccountRole, 'MEMBER' | 'VIEWER'>;

const LINK = {
  id: true, accountId: true, revokedAt: true, createdById: true,
  account: { select: { name: true, closedAt: true } },
  createdBy: { select: { name: true, accountMemberships: { where: LIVE, select: { accountId: true, role: true } } } },
} satisfies Prisma.AccountJoinLinkSelect;
type Link = Prisma.AccountJoinLinkGetPayload<{ select: typeof LINK }>;

/** A link works while nobody replaced it or turned it off, and its maker can still let people in. */
const works = (link: Link | null): link is Link => !!link && !link.revokedAt && !link.account.closedAt
  && (link.createdBy?.accountMemberships ?? []).some((member) => member.accountId === link.accountId && roleCovers(member.role, 'ADMIN'));

/**
 * A team's link and the people who ask to join by it (docs/team-onboarding-design.md §4). The link admits nobody: an
 * owner or admin lets each person in and picks the role. Writes take the team's locks first, as AccountsService's do.
 */
@Injectable()
export class TeamJoinService {
  private readonly log = new Logger(TeamJoinService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly accounts: AccountsService,
    private readonly memberships: AccountMemberships,
    private readonly push: PushService,
  ) {}

  // ── the link, for owners and admins ───────────────────────────────────────────────────────────

  /** The team's link, or null when there is none that works. */
  async link(accountId: string) {
    const live = await this.prisma.accountJoinLink.findFirst({ where: { accountId, revokedAt: null }, select: { ...LINK, tokenEnc: true } });
    return { link: works(live) ? joinLink(decryptSecret(live.tokenEnc)) : null };
  }

  /** The link there is, made now if there is none that works. `replace` makes a new one, which stops the old one. */
  async makeLink(accountId: string, actorId: string, replace: boolean) {
    const token = randomBytes(32).toString('base64url');
    return withTransactionRetry(this.prisma, async (tx) => {
      await this.accounts.lockTeam(tx, accountId, actorId, 'ADMIN');
      const live = await tx.accountJoinLink.findFirst({ where: { accountId, revokedAt: null }, select: { ...LINK, tokenEnc: true } });
      if (works(live) && !replace) return { link: joinLink(decryptSecret(live.tokenEnc)) };
      if (live) await tx.accountJoinLink.update({ where: { id: live.id }, data: { revokedAt: new Date() } });
      await tx.accountJoinLink.create({ data: { accountId, createdById: actorId, tokenHash: sha256(token), tokenEnc: encryptSecret(token) } });
      await record(tx, actorId, 'team.join_link_made', { accountId, replaced: !!live });
      return { link: joinLink(token) };
    }, loggedRetry(this.log, 'accounts.makeJoinLink'));
  }

  /** Turns the link off. The people who asked by it still wait for their answer. */
  async endLink(accountId: string, actorId: string) {
    await withTransactionRetry(this.prisma, async (tx) => {
      await this.accounts.lockTeam(tx, accountId, actorId, 'ADMIN');
      const { count } = await tx.accountJoinLink.updateMany({ where: { accountId, revokedAt: null }, data: { revokedAt: new Date() } });
      if (count > 0) await record(tx, actorId, 'team.join_link_ended', { accountId });
    }, loggedRetry(this.log, 'accounts.endJoinLink'));
    return { link: null };
  }

  // ── the person who opened it ──────────────────────────────────────────────────────────────────

  /** What the page of a link says before anybody signs in: the team and who invited, and nothing else of the team. */
  async view(token: string) {
    const link = await this.linkOf(this.prisma, token);
    if (!works(link)) throw linkNotFound();
    return { teamName: link.account.name, invitedBy: link.createdBy?.name.trim() || null };
  }

  /**
   * Where the caller stands with the link's team: in it (`account`), or what came of the last time they asked by this
   * link. A request outlives its link, so it is answered after the link was replaced or turned off.
   */
  async mine(userId: string, token: string) {
    const link = await this.linkOf(this.prisma, token);
    if (!link || link.account.closedAt) return { account: null, request: null };
    const [member, request] = await Promise.all([
      this.prisma.accountMember.findFirst({ where: { accountId: link.accountId, userId, ...LIVE }, select: { role: true, account: { select: ACCOUNT_VIEW } } }),
      this.prisma.accountJoinRequest.findFirst({
        where: { linkId: link.id, userId }, orderBy: { createdAt: 'desc' }, select: { id: true, state: true, createdAt: true },
      }),
    ]);
    if (member) return { account: viewOf(member.account, member.role), request: null };
    const stands = request?.state === 'PENDING' || request?.state === 'DECLINED';
    return { account: null, request: stands ? { ...request, teamName: link.account.name } : null };
  }

  /** Asks to join. Asked twice, it is the one request; declined, a person asks again only by a new link. */
  async ask(userId: string, token: string) {
    const now = new Date();
    const since = new Date(now.getTime() - DAY_MS);
    const { request, link, news } = await withTransactionRetry(this.prisma, async (tx) => {
      const found = await this.linkOf(tx, token);
      if (!works(found)) throw linkNotFound();
      const members = await this.accounts.lockMembers(tx, found.accountId, [userId]);
      const link = await this.linkOf(tx, token);
      if (!works(link)) throw linkNotFound();
      if (members.has(userId)) throw new ConflictException({ code: TEAM_ALREADY_MEMBER, message: 'You are already in this team' });
      const select = { id: true, state: true, createdAt: true } as const;
      const pending = await tx.accountJoinRequest.findFirst({ where: { accountId: link.accountId, userId, state: 'PENDING' }, select });
      if (pending) return { request: pending, link, news: false };
      const before = await tx.accountJoinRequest.findMany({ where: { linkId: link.id, userId }, select: { state: true } });
      if (before.some(({ state }) => state === 'DECLINED')) {
        throw new ForbiddenException({ code: TEAM_JOIN_DECLINED, message: 'Your request to join this team was declined; ask for a new link to try again' });
      }
      const [byPerson, byLink] = await Promise.all([
        tx.accountJoinRequest.count({ where: { userId, createdAt: { gt: since } } }),
        tx.accountJoinRequest.count({ where: { linkId: link.id, createdAt: { gt: since } } }),
      ]);
      if (byPerson >= JOIN_ASKS_PER_PERSON_DAY || byLink >= JOIN_ASKS_PER_LINK_DAY) {
        throw new HttpException(
          { code: TEAM_JOIN_LIMIT, message: byLink >= JOIN_ASKS_PER_LINK_DAY ? 'Too many people asked by this link today; try again tomorrow' : 'You asked to join too many times today; try again tomorrow' },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
      const request = await tx.accountJoinRequest.create({ data: { accountId: link.accountId, linkId: link.id, userId, createdAt: now }, select });
      // Withdrawn and asked again, it is no news.
      return { request, link, news: before.length === 0 };
    }, loggedRetry(this.log, 'accounts.askToJoin'));
    if (news) void this.push.notifyJoinAsked({ accountId: link.accountId, userId, requestId: request.id });
    return { account: null, request: { ...request, teamName: link.account.name } };
  }

  async withdraw(userId: string, id: string) {
    const { count } = await this.prisma.accountJoinRequest.updateMany({
      where: { id, userId, state: 'PENDING' }, data: { state: 'WITHDRAWN', decidedAt: new Date() },
    });
    if (count === 0) throw requestNotFound();
    return { id, state: 'WITHDRAWN' };
  }

  // ── the people who asked, for owners and admins ───────────────────────────────────────────────

  async requests(accountId: string) {
    const rows = await this.prisma.accountJoinRequest.findMany({
      where: { accountId, state: 'PENDING' }, orderBy: { createdAt: 'asc' },
      select: { id: true, userId: true, createdAt: true, user: { select: { name: true, email: true } } },
    });
    return rows.map(({ user, ...request }) => ({ ...request, ...user }));
  }

  /** Lets somebody in with `role`, or, with none, declines. The first answer counts. */
  async decide(accountId: string, actorId: string, id: string, role: JoinRole | null) {
    const state = role ? 'APPROVED' : 'DECLINED';
    const { userId } = await withTransactionRetry(this.prisma, async (tx) => {
      const asked = await tx.accountJoinRequest.findFirst({ where: { id, accountId }, select: { userId: true } });
      if (!asked) throw requestNotFound();
      const { members } = await this.accounts.lockTeam(tx, accountId, actorId, 'ADMIN', { person: asked.userId });
      const { count } = await tx.accountJoinRequest.updateMany({
        where: { id, state: 'PENDING' }, data: { state, decidedAt: new Date(), decidedById: actorId },
      });
      if (count === 0) throw new ConflictException({ code: TEAM_JOIN_ANSWERED, message: 'This request was answered or withdrawn already' });
      const { email } = await tx.user.findUniqueOrThrow({ where: { id: asked.userId }, select: { email: true } });
      if (role && !members.has(asked.userId)) {
        if (roleTakesSeat(role)) await assertSeatAvailable(tx, accountId, members, { excludingInviteEmail: email.toLowerCase() });
        const joined = { role, addedAt: new Date(), addedById: actorId, removedAt: null, sandboxCoreHoursCap: null, ...PUSH_AS_ME_UNANSWERED };
        await tx.accountMember.upsert({
          where: { accountId_userId: { accountId, userId: asked.userId } },
          create: { accountId, userId: asked.userId, ...joined },
          update: joined,
        });
        // An invitation sent to their address has nothing left to do.
        await tx.accountInvite.updateMany({ where: { accountId, email: email.toLowerCase(), ...OPEN_INVITE }, data: { revokedAt: new Date() } });
      }
      await enqueueJoinAnswer(tx, { requestId: id, userId: asked.userId, email, decidedById: actorId });
      await record(tx, actorId, 'team.join_decided', { accountId, state, requestedById: asked.userId, ...(role && { role }) });
      return asked;
    }, loggedRetry(this.log, 'accounts.decideJoin'));
    if (role) this.memberships.changed(userId);
    void this.push.notifyJoinAnswered({ accountId, userId, joined: !!role });
    return { id, state };
  }

  private linkOf(db: Pick<Prisma.TransactionClient, 'accountJoinLink'>, token: string) {
    return db.accountJoinLink.findUnique({ where: { tokenHash: sha256(token) }, select: LINK });
  }
}

/** Where somebody asks to join. Its token follows a `#`, which a browser sends to no server. */
const joinLink = (token: string) => `${publicOrigin().replace(/\/+$/, '')}/join#${token}`;

const linkNotFound = () => new NotFoundException({ code: TEAM_LINK_NOT_FOUND, message: 'This link no longer works; ask for a new one' });
const requestNotFound = () => new NotFoundException({ code: TEAM_JOIN_NOT_FOUND, message: 'There is no such request to join' });
