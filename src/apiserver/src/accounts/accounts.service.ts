import { randomBytes, randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { RunEventType } from '@orbit/shared';
import { type AccountRole, type PushAsMeAnswer, type WorkVisibility, Prisma } from '@prisma/client';
import { AccountMemberships } from '../auth/account-memberships';
import { DisabledAccounts } from '../auth/disabled-accounts';
import { ACCOUNT_NOT_FOUND } from '../auth/jwt-auth.guard';
import { roleCovers, teamRoleRefusal } from '../auth/team-role';
import { notInCharge } from '../auth/work-decisions';
import { sha256 } from '../common/crypto.util';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { accountInviteLink } from '../email/account-invite-email.template';
import { enqueueAccountInvite } from '../email/email-outbox';
import { publicOrigin } from '../email/email-settings.service';
import { feishuDerivedUuid as derivedUuid } from '../feishu/feishu-derived-uuid';
import { DriveQuotaService } from '../drive/drive-quota.service';
import { githubConnected, PUSH_AS_ME_UNANSWERED } from '../github/landing-person';
import { wakeAllowanceHeldSandboxes } from '../managed-runners/managed-sandbox-capacity';
import { PrismaService } from '../prisma/prisma.service';
import { encryptSecret } from '../providers/provider-crypto';
import { PushService } from '../push/push.service';
import { RealtimeService } from '../realtime/realtime.service';
import { takeRunnersBack } from '../runners/added-runners.service';
import { giveBackMachine, TEAM_FIRST_MACHINE, type TeamFirstMachine } from '../managed-runners/team-machines';
import { signOutLeaver } from '../runners/team-logins';
import { ACCOUNT_PURGE_DAYS, endAccountCredentials, purgeByOf } from '../users/account-closure';
import { handoverMemberWork } from '../auth/work-people';
import { followsWorkSql, WORK_KINDS, type WorkKind } from '../auth/work-visibility';
import {
  computeAccountAllowances,
  effectiveTeamSeats,
  MILLICORE_MS_PER_CORE_HOUR,
  roleTakesSeat,
  seatsInUse,
  teamTerms,
} from './allowances';
import { BILLED, BILLING_ADMIN_ONLY, billingView } from './billing';
import { endBilling, extraAllowed } from './billing-ledger';
import { billingEnabled } from './billing-switch';
import { accountBilling, billingEntries } from './billing-view';
import { ClosedTeamWork } from './closed-team-work';
import { TEAM_LAST_OWNER } from './last-team-owner';
import { movePool, poolMoveCard } from './pool-move';
import { passedOn, readTeamAudit } from './team-audit';
import { putInCharge, workInCharge } from './work-handover';

type Tx = Prisma.TransactionClient;

/** How long an invitation can be accepted. */
export const INVITE_TTL_DAYS = 7;
/** Invitations one person can send in a day, over all their teams: anyone can make a team, and each one is an email. */
export const INVITES_PER_DAY = 50;
/** How long an expired invitation is still listed beside the open ones. */
export const EXPIRED_INVITE_SHOWN_DAYS = 30;
export const DAY_MS = 24 * 60 * 60 * 1000;

/** The refusals, each with its code. */
export const ACCOUNT_IS_PERSONAL = 'ACCOUNT_IS_PERSONAL';
export const TEAM_ALREADY_MADE = 'TEAM_ALREADY_MADE';
export const TEAM_MEMBER_NOT_FOUND = 'TEAM_MEMBER_NOT_FOUND';
export const TEAM_ALREADY_MEMBER = 'TEAM_ALREADY_MEMBER';
export const TEAM_INVITE_NOT_FOUND = 'TEAM_INVITE_NOT_FOUND';
export const TEAM_INVITE_EXPIRED = 'TEAM_INVITE_EXPIRED';
export const TEAM_INVITE_OTHER_EMAIL = 'TEAM_INVITE_OTHER_EMAIL';
export const TEAM_INVITE_LIMIT = 'TEAM_INVITE_LIMIT';
export const TEAM_SEATS_FULL = 'TEAM_SEATS_FULL';
export { TEAM_SEATS_IN_USE } from './allowances';
export const FREE_PLAN_NO_OVERAGE = 'FREE_PLAN_NO_OVERAGE';
export const TEAM_VIEWER_NOT_IN_CHARGE = 'TEAM_VIEWER_NOT_IN_CHARGE';
export const WORK_PART_OF_OTHER_WORK = 'WORK_PART_OF_OTHER_WORK';
export const TEAM_NAME_MISMATCH = 'TEAM_NAME_MISMATCH';

/** The Activity row that says who deleted a team, which outlives the team (docs/team-design.md §4.1). */
export const TEAM_DELETED_ACTIVITY = 'team.deleted';

/** Whether a member with `role` may make, change or remove one with `other`: only an OWNER touches an OWNER (§4). */
const manages = (role: AccountRole, other: AccountRole) => role === 'OWNER' || (role === 'ADMIN' && other !== 'OWNER');

export const LIVE = { removedAt: null } as const;
export const OPEN_INVITE = { acceptedAt: null, revokedAt: null } as const;

/**
 * Teams and who is in them (docs/team-design.md §4). JwtAuthGuard has held the caller to the route's role; every write
 * here takes the team's `account` row first and reads the members again under it, so a role that changed meanwhile is
 * the one that counts, and two owners leaving at once cannot leave a team without one. Each write is recorded in
 * Activity with who made it.
 */
@Injectable()
export class AccountsService {
  private readonly log = new Logger(AccountsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly push: PushService,
    private readonly memberships: AccountMemberships,
    private readonly realtime: RealtimeService,
    @Optional() private readonly driveQuota?: DriveQuotaService,
    /** Stops the work of a team that was deleted, and has its keys and gateways refused; optional for the specs. */
    @Optional() private readonly closedWork?: ClosedTeamWork,
    @Optional() private readonly disabledAccounts?: DisabledAccounts,
    @Optional() @Inject(TEAM_FIRST_MACHINE) private readonly firstMachine?: TeamFirstMachine,
  ) {}

  /**
   * The accounts `userId` is in, their own first. `waitingCount` is the number of conversations there that need an
   * answer of theirs, which the app's badge adds up; nothing waits on a VIEWER, who can answer none. `joinRequests` is how
   * many people ask to join a team they are an owner or admin of.
   */
  async list(userId: string) {
    const rows = await this.prisma.accountMember.findMany({
      where: { userId, ...LIVE },
      select: { role: true, account: { select: ACCOUNT_VIEW } },
    });
    const views = await Promise.all(rows.map(async ({ role, account }) => ({
      ...viewOf(account, role),
      waitingCount: role === 'VIEWER' ? 0 : (await this.push.needsYouSessions({ ownerId: account.id, people: [userId], mine: account.id !== userId ? userId : undefined })).length,
      joinRequests: account.id === userId || !roleCovers(role, 'ADMIN') ? 0 : await this.prisma.accountJoinRequest.count({ where: { accountId: account.id, state: 'PENDING' } }),
    })));
    return views.sort((a, b) => Number(b.kind === 'PERSONAL') - Number(a.kind === 'PERSONAL') || a.name.localeCompare(b.name));
  }

  /** `key` names one press of Create team: sent again after an answer that was lost, it gives the team that press made. */
  async create(userId: string, name: string, key?: string) {
    const base = slugOf(name);
    const id = key ? derivedUuid('team', userId, key) : randomUUID();
    for (let slug = base; ; slug = `${base}-${randomBytes(3).toString('hex')}`) {
      try {
        const account = await withTransactionRetry(this.prisma, async (tx) => {
          const made = await tx.account.create({
            data: { id, kind: 'TEAM', plan: 'TEAM', name, slug, members: { create: { userId, role: 'OWNER', addedById: userId } } },
            select: ACCOUNT_VIEW,
          });
          await record(tx, userId, 'team.created', { accountId: id });
          return made;
        }, loggedRetry(this.log, 'accounts.create'));
        this.memberships.changed(userId);
        await this.firstMachine?.teamMade(id, userId);
        return viewOf(account, 'OWNER');
      } catch (error) {
        if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')) throw error;
        const made = key ? await this.prisma.account.findUnique({
          where: { id },
          select: { ...ACCOUNT_VIEW, members: { where: { userId, ...LIVE }, select: { role: true } } },
        }) : null;
        if (made) {
          const { members: [mine], ...account } = made;
          if (!mine) throw new ConflictException({ code: TEAM_ALREADY_MADE, message: 'This team was made already, and you are not in it any more' });
          return viewOf(account, mine.role);
        }
        // The slug is another account's: the same name with a few characters after it.
      }
    }
  }

  async rename(accountId: string, actorId: string, name: string) {
    return withTransactionRetry(this.prisma, async (tx) => {
      const team = await this.lockTeam(tx, accountId, actorId, 'ADMIN');
      const before = await tx.account.findUniqueOrThrow({ where: { id: accountId }, select: { name: true } });
      const account = await tx.account.update({ where: { id: accountId }, data: { name }, select: ACCOUNT_VIEW });
      await record(tx, actorId, 'team.renamed', { accountId, from: before.name, to: name });
      return viewOf(account, team.role);
    }, loggedRetry(this.log, 'accounts.rename'));
  }

  /**
   * Deletes a team, as closing one's own account does (users/account-closure.ts): in one transaction it is closed for good.
   * Nobody is in it any more, which the memberships' trigger announces and which ends their open streams; its invitations,
   * credentials, share links and the guests of its sessions are gone, its services stopping and its previews off; and the runners
   * members added to it are theirs alone again. `closed_at` has its own runners refused and its Cloud Machines and sandboxes stopped by their
   * sweeps (auth/disabled-accounts.ts#accountOff). After the commit its schedules, starts and sessions are stopped
   * (closed-team-work.ts). What it owns is left, reachable by nobody, for users/account-purge.ts to erase.
   *
   * Nothing of a member's own is touched. Their logins on the team's own runners are not theirs to take along: they go with
   * a Cloud Machine's disk, and stay on the disk of a machine the team brought.
   */
  async deleteTeam(accountId: string, actorId: string, name: string) {
    const closedAt = new Date();
    const { people, back, viewers } = await withTransactionRetry(this.prisma, async (tx) => {
      const { members } = await this.lockTeam(tx, accountId, actorId, 'OWNER');
      const [team] = await tx.$queryRaw<Array<{ name: string }>>`SELECT "name" FROM "account" WHERE "id" = ${accountId}::uuid FOR UPDATE`;
      if (team.name !== name) {
        throw new ConflictException({ code: TEAM_NAME_MISMATCH, message: "That is not the team's name, so nothing was deleted" });
      }
      await endBilling(tx, accountId, new Date());
      await tx.account.update({ where: { id: accountId }, data: { closedAt } });
      const back = await takeRunnersBack(tx, null, actorId, [accountId]);
      await tx.accountMember.updateMany({
        where: { accountId, ...LIVE }, data: { removedAt: closedAt, sandboxCoreHoursCap: null, ...PUSH_AS_ME_UNANSWERED },
      });
      await tx.accountInvite.updateMany({ where: { accountId, ...OPEN_INVITE }, data: { revokedAt: closedAt } });
      await tx.accountJoinLink.updateMany({ where: { accountId, revokedAt: null }, data: { revokedAt: closedAt } });
      await tx.accountJoinRequest.deleteMany({ where: { accountId, state: 'PENDING' } });
      await tx.patDeviceLogin.deleteMany({ where: { accountId } });
      const links = await tx.shareLink.findMany({ where: { ownerId: accountId }, select: { id: true } });
      const guests = await tx.sessionGuest.findMany({ where: { ownerId: accountId, removedAt: null }, select: { sessionId: true, userId: true } });
      await tx.sessionGuest.deleteMany({ where: { ownerId: accountId } });
      await endAccountCredentials(tx, accountId, closedAt);
      await tx.managedService.updateMany({
        where: { accountId, deletedAt: null, OR: [{ stopReason: null }, { stopReason: { not: 'ACCOUNT_DELETED' } }] },
        data: { state: 'STOPPING', stopReason: 'ACCOUNT_DISABLED' },
      });
      // Not the team's row: it names no id of the team's, so the purge that erases the team leaves it.
      await record(tx, actorId, TEAM_DELETED_ACTIVITY, { name, members: members.size, purgeDays: ACCOUNT_PURGE_DAYS });
      const viewers = [...links.map(({ id }) => ({ linkId: id })), ...guests.map(({ sessionId, userId }) => ({ sessionId, guestId: userId }))];
      return { people: [...members.keys()], back, viewers };
    }, loggedRetry(this.log, 'accounts.deleteTeam'));
    for (const userId of people) this.memberships.changed(userId);
    this.realtime.markRunnerChanged(back.runners);
    for (const id of back.ended) this.realtime.publishSessionUpdated(id);
    for (const viewer of viewers) this.realtime.publishViewerRevoked(viewer);
    await this.disabledAccounts?.reload();
    await this.closedWork?.stop(accountId);
    return { id: accountId, closed: true, purgeBy: purgeByOf(closedAt).toISOString() };
  }

  auditLog(accountId: string, reader: AccountRole | undefined, before?: string) {
    return readTeamAudit(this.prisma, accountId, reader, before);
  }

  /**
   * The members, owners first and then by when they joined, and the invitations nobody accepted: one that expired stays
   * for `EXPIRED_INVITE_SHOWN_DAYS`, so that it can be sent again.
   */
  async members(accountId: string) {
    const [members, invites] = await Promise.all([
      this.prisma.accountMember.findMany({
        where: { accountId, ...LIVE },
        select: { userId: true, role: true, addedAt: true, user: { select: { name: true, email: true } } },
        orderBy: [{ role: 'asc' }, { addedAt: 'asc' }],
      }),
      this.prisma.accountInvite.findMany({
        where: { accountId, ...OPEN_INVITE, expiresAt: { gt: new Date(Date.now() - EXPIRED_INVITE_SHOWN_DAYS * DAY_MS) } },
        select: INVITE_VIEW,
        orderBy: { createdAt: 'asc' },
      }),
    ]);
    return { members: members.map(({ user, ...member }) => ({ ...member, ...user })), invites };
  }

  /**
   * Invites an address with a role, and queues the email. Inviting an address again replaces its open invitation. The
   * answer carries the link too, for a server that sends no email (`emailQueued` false).
   */
  async invite(accountId: string, actorId: string, address: string, role: AccountRole) {
    const email = address.toLowerCase();
    const token = randomBytes(32).toString('base64url');
    const now = new Date();
    return withTransactionRetry(this.prisma, async (tx) => {
      const team = await this.lockTeam(tx, accountId, actorId, 'ADMIN');
      if (!manages(team.role, role)) throw teamRoleRefusal(team.role, 'OWNER', 'Only an owner can invite an owner');
      const member = await tx.accountMember.findFirst({
        where: { accountId, ...LIVE, user: { email: { equals: email, mode: 'insensitive' } } },
        select: { userId: true },
      });
      if (member) throw new ConflictException({ code: TEAM_ALREADY_MEMBER, message: `${email} is already in this team` });
      if (roleTakesSeat(role)) {
        await assertSeatAvailable(tx, accountId, team.members, { now, excludingInviteEmail: email });
      }
      const sent = await tx.accountInvite.count({
        where: { invitedById: actorId, createdAt: { gt: new Date(now.getTime() - DAY_MS) } },
      });
      if (sent >= INVITES_PER_DAY) {
        throw new HttpException(
          { code: TEAM_INVITE_LIMIT, message: `You can send ${INVITES_PER_DAY} invitations a day; try again tomorrow` },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
      await tx.accountInvite.updateMany({ where: { accountId, email, ...OPEN_INVITE }, data: { revokedAt: now } });
      const invite = await tx.accountInvite.create({
        data: {
          accountId, email, role, invitedById: actorId, tokenHash: sha256(token), tokenEnc: encryptSecret(token),
          createdAt: now, expiresAt: new Date(now.getTime() + INVITE_TTL_DAYS * DAY_MS),
        },
        select: INVITE_VIEW,
      });
      const queued = await enqueueAccountInvite(tx, { id: invite.id, email, invitedById: actorId });
      await record(tx, actorId, 'team.invited', { accountId, inviteId: invite.id, role });
      return { ...invite, emailQueued: queued === 'PENDING', link: accountInviteLink(publicOrigin(), token) };
    }, loggedRetry(this.log, 'accounts.invite'));
  }

  async revokeInvite(accountId: string, actorId: string, id: string) {
    await withTransactionRetry(this.prisma, async (tx) => {
      const { role } = await this.lockTeam(tx, accountId, actorId, 'ADMIN', { personal: true });
      const invite = await tx.accountInvite.findFirst({ where: { id, accountId, ...OPEN_INVITE }, select: { role: true } });
      if (!invite) throw inviteNotFound();
      if (!manages(role, invite.role)) throw teamRoleRefusal(role, 'OWNER', "Only an owner can withdraw an owner's invitation");
      await tx.accountInvite.update({ where: { id }, data: { revokedAt: new Date() } });
      await record(tx, actorId, 'team.invite_revoked', { accountId, inviteId: id });
    }, loggedRetry(this.log, 'accounts.revokeInvite'));
    return { id, revoked: true };
  }

  /**
   * What the page of an invitation says before anybody signs in, to whoever holds its link: the team, who invited, the
   * role, and the invited address with most of its name hidden, since a link can be forwarded. An invitation that
   * `accept` would refuse to everybody is refused here with the same code.
   */
  async inviteView(token: string) {
    const invite = await this.prisma.accountInvite.findUnique({
      where: { tokenHash: sha256(token) },
      select: {
        accountId: true, email: true, role: true, expiresAt: true, acceptedAt: true, revokedAt: true,
        account: { select: { name: true, closedAt: true } },
        invitedBy: { select: { name: true, accountMemberships: { where: LIVE, select: { accountId: true, role: true } } } },
      },
    });
    const sender = invite?.invitedBy?.accountMemberships.find((member) => member.accountId === invite.accountId)?.role;
    if (!invite || invite.account.closedAt || invite.revokedAt) throw inviteNotFound();
    // Accepted, it still opens the team for the person who did (`accept`), so the page goes on to ask who that is.
    if (!invite.acceptedAt) {
      if (!sender || !manages(sender, invite.role)) throw inviteNotFound();
      if (invite.expiresAt <= new Date()) throw inviteExpired();
    }
    return {
      teamName: invite.account.name,
      invitedBy: invite.invitedBy?.name.trim() || null,
      role: invite.role,
      email: hiddenEmail(invite.email),
      expiresAt: invite.expiresAt,
    };
  }

  /** The invitations a person can take up: sent to the address they sign in with, by somebody whose word still counts. */
  async invitesFor(userId: string) {
    const { email } = await this.prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true } });
    const invites = await this.prisma.accountInvite.findMany({
      where: {
        email: email.toLowerCase(), ...OPEN_INVITE, expiresAt: { gt: new Date() },
        account: { closedAt: null, members: { none: { userId, ...LIVE } } },
      },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true, accountId: true, role: true, expiresAt: true, account: { select: { name: true } },
        invitedBy: { select: { name: true, accountMemberships: { where: LIVE, select: { accountId: true, role: true } } } },
      },
    });
    return invites.flatMap(({ accountId, account, invitedBy, ...invite }) => {
      const sender = invitedBy?.accountMemberships.find((member) => member.accountId === accountId)?.role;
      return sender && manages(sender, invite.role) ? [{ ...invite, teamName: account.name, invitedBy: invitedBy.name.trim() || null, email }] : [];
    });
  }

  /**
   * Takes up an invitation, named by its link's token or, from the person's own list, by its id. It is for the address it was sent to, so a forwarded link lets nobody else in; and it is
   * worth what its sender's role is worth now, so one sent by somebody since removed or demoted ends with that. A
   * second accept by the same person answers as the first did.
   */
  async accept(userId: string, by: { token: string } | { id: string }) {
    const account = await withTransactionRetry(this.prisma, async (tx) => {
      const found = await tx.accountInvite.findUnique({
        where: 'id' in by ? { id: by.id } : { tokenHash: sha256(by.token) },
        select: { id: true, accountId: true, invitedById: true },
      });
      if (!found) throw inviteNotFound();
      const members = await this.lockMembers(tx, found.accountId, [userId, ...(found.invitedById ? [found.invitedById] : [])]);
      const invite = await tx.accountInvite.findUniqueOrThrow({ where: { id: found.id } });
      const { email } = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true } });
      if (email.toLowerCase() !== invite.email) {
        // An id is no secret, so it says nothing of an invitation that is somebody else's.
        if ('id' in by) throw inviteNotFound();
        throw new ForbiddenException({
          code: TEAM_INVITE_OTHER_EMAIL,
          message: `This invitation is for ${invite.email}; sign in with that address to accept it`,
        });
      }
      const held = members.get(userId);
      if (!invite.acceptedAt || !held) {
        const sender = invite.invitedById && members.get(invite.invitedById);
        if (invite.acceptedAt || invite.revokedAt || !sender || !manages(sender, invite.role)) throw inviteNotFound();
        const now = new Date();
        if (invite.expiresAt <= now) throw inviteExpired();
        if (!held && roleTakesSeat(invite.role)) {
          await assertSeatAvailable(tx, invite.accountId, members);
        }
        await tx.accountInvite.update({ where: { id: invite.id }, data: { acceptedAt: now, acceptedById: userId } });
        // Somebody already in the team keeps the role they have.
        if (!held) {
          const joined = {
            role: invite.role,
            addedAt: now,
            addedById: invite.invitedById,
            removedAt: null,
            sandboxCoreHoursCap: null,
            ...PUSH_AS_ME_UNANSWERED,
          };
          await tx.accountMember.upsert({
            where: { accountId_userId: { accountId: invite.accountId, userId } },
            create: { accountId: invite.accountId, userId, ...joined },
            update: joined,
          });
          // They are in, so nobody has to let them in.
          await tx.accountJoinRequest.updateMany({ where: { accountId: invite.accountId, userId, state: 'PENDING' }, data: { state: 'WITHDRAWN', decidedAt: now } });
          await record(tx, userId, 'team.joined', { accountId: invite.accountId, inviteId: invite.id, role: invite.role });
        }
      }
      const view = await tx.account.findUniqueOrThrow({ where: { id: invite.accountId }, select: ACCOUNT_VIEW });
      return viewOf(view, held ?? invite.role);
    }, loggedRetry(this.log, 'accounts.accept'));
    this.memberships.changed(userId);
    return account;
  }

  async changeRole(accountId: string, actorId: string, userId: string, role: AccountRole) {
    const wake = await withTransactionRetry(this.prisma, async (tx) => {
      const team = await this.lockTeam(tx, accountId, actorId, 'ADMIN', { member: userId });
      if (!manages(team.role, team.target!) || !manages(team.role, role)) {
        throw teamRoleRefusal(team.role, 'OWNER', 'Only an owner can make or change an owner');
      }
      if (role === team.target) return [];
      if (role !== 'OWNER') assertAnOwnerStays(team.members, userId);
      if (!roleTakesSeat(team.target!) && roleTakesSeat(role)) {
        await assertSeatAvailable(tx, accountId, team.members);
      }
      await tx.accountMember.update({ where: { accountId_userId: { accountId, userId } }, data: { role } });
      await record(tx, actorId, 'team.role_changed', { accountId, userId, from: team.target!, to: role });
      // A viewer takes no seat, and a Cloud Machine is a seat's.
      return role === 'VIEWER' ? giveBackMachine(tx, userId, accountId) : [];
    }, loggedRetry(this.log, 'accounts.changeRole'));
    for (const id of wake) this.realtime.notifyRunnerWake(id);
    this.memberships.changed(userId);
    this.push.scheduleBadgeSync(accountId);
    return { userId, role };
  }

  async visibilityDefault(accountId: string, actorId: string) {
    const member = await this.prisma.accountMember.findFirst({
      where: { accountId, userId: actorId, ...LIVE },
      select: { newWorkVisibility: true },
    });
    if (!member) throw new NotFoundException('account not found');
    return { visibility: member.newWorkVisibility };
  }

  async setVisibilityDefault(accountId: string, actorId: string, userId: string, visibility: WorkVisibility) {
    if (userId !== actorId) throw new ForbiddenException('Only the member can change their visibility default');
    return withTransactionRetry(this.prisma, async (tx) => {
      await this.lockTeam(tx, accountId, actorId, 'MEMBER');
      await tx.accountMember.update({
        where: { accountId_userId: { accountId, userId } },
        data: { newWorkVisibility: visibility },
      });
      await record(tx, actorId, 'team.visibility_default_changed', { accountId, visibility });
      return { visibility };
    }, loggedRetry(this.log, 'accounts.setVisibilityDefault'));
  }

  /**
   * The caller's own answer to whether Push as me may use their GitHub connection in this team (§8.2), and whether to ask
   * them now: unanswered, with a live connection, in a team with a workspace that lands that way. A VIEWER lands nothing.
   */
  async pushAsMe(accountId: string, actorId: string) {
    const member = await this.prisma.accountMember.findFirst({
      where: { accountId, userId: actorId, ...LIVE },
      select: { role: true, pushAsMeAnswer: true, pushAsMeAnsweredAt: true },
    });
    if (!member) throw new NotFoundException({ code: ACCOUNT_NOT_FOUND, message: 'account not found' });
    const ask = accountId !== actorId && member.role !== 'VIEWER' && member.pushAsMeAnswer === null
      && (await githubConnected(this.prisma, actorId))
      && (await this.prisma.workspace.findFirst({
        where: { ownerId: accountId, deletedAt: null, githubRepoId: { not: null }, landingMode: 'PUSH_AS_ME' },
        select: { id: true },
      })) !== null;
    return { answer: member.pushAsMeAnswer, answeredAt: member.pushAsMeAnsweredAt, ask };
  }

  /** Only ever the caller's own answer. It is read at each hand-out and at each token, so it applies from the next push. */
  async answerPushAsMe(accountId: string, actorId: string, answer: PushAsMeAnswer) {
    return withTransactionRetry(this.prisma, async (tx) => {
      await this.lockTeam(tx, accountId, actorId, 'MEMBER');
      const answeredAt = new Date();
      await tx.accountMember.update({
        where: { accountId_userId: { accountId, userId: actorId } },
        data: { pushAsMeAnswer: answer, pushAsMeAnsweredAt: answeredAt },
      });
      await record(tx, actorId, 'team.push_as_me_answered', { accountId, answer });
      return { answer, answeredAt, ask: false };
    }, loggedRetry(this.log, 'accounts.answerPushAsMe'));
  }

  async setWorkVisibility(accountId: string, actorId: string, kind: WorkKind, id: string, visibility: WorkVisibility) {
    if (!WORK_KINDS.includes(kind)) throw new BadRequestException('Unknown kind of work');
    const changed = await withTransactionRetry(this.prisma, async (tx) => {
      const team = await this.lockTeam(tx, accountId, actorId, 'MEMBER');
      const [work] = await tx.$queryRaw<Array<{ responsibleId: string | null; handedOver: boolean; follows: boolean }>>(Prisma.sql`
        SELECT responsible_id AS "responsibleId", handed_over_to_owners AS "handedOver", ${followsWorkSql(kind, 'w')} AS follows
        FROM ${Prisma.raw(kind)} w WHERE id = ${id}::uuid AND owner_id = ${accountId}::uuid FOR UPDATE`);
      if (!work) throw new NotFoundException('work not found');
      if (work.responsibleId !== actorId && !(work.handedOver && team.role === 'OWNER')) throw new ForbiddenException('Only the responsible person can change visibility');
      if (work.follows) throw new ConflictException('This work follows its parent. Change visibility on the parent.');
      if (visibility === 'PRIVATE' && kind === 'project') {
        const another = await tx.task.findFirst({
          where: {
            ownerId: accountId, projectId: id, responsibleId: { not: actorId },
            ...(work.handedOver && team.role === 'OWNER' ? { handedOverToOwners: false } : {}),
          },
          select: { id: true },
        });
        if (another) throw new ConflictException('Another member is responsible for a task in this project');
      }
      await tx.$executeRaw(Prisma.sql`
        UPDATE ${Prisma.raw(kind)} SET visibility = ${visibility}::work_visibility WHERE id = ${id}::uuid`);
      await record(tx, actorId, 'team.work_visibility_changed', { accountId, kind, id, visibility });
      return { id, visibility };
    }, loggedRetry(this.log, 'accounts.setWorkVisibility'));
    this.push.scheduleBadgeSync(accountId);
    return changed;
  }

  /** A personal task can be moved into a team by its person. Moving out needs a separate admin decision. */
  async moveTaskIn(actorId: string, teamId: string, taskId: string) {
    return withTransactionRetry(this.prisma, async (tx) => {
      await this.lockTeam(tx, teamId, actorId, 'MEMBER');
      await this.moveTask(tx, actorId, teamId, actorId, taskId);
      await record(tx, actorId, 'team.work_moved_in', { accountId: teamId, kind: 'task', id: taskId });
      return { id: taskId, visibility: 'PRIVATE' };
    }, loggedRetry(this.log, 'accounts.moveTaskIn'));
  }

  /** What moving the caller's shared pool into the team changes, to confirm (accounts/pool-move.ts). */
  async poolMoveCard(accountId: string, actorId: string, poolId: string) {
    return withTransactionRetry(this.prisma, async (tx) => {
      await this.lockTeam(tx, accountId, actorId, 'ADMIN');
      return poolMoveCard(tx, actorId, accountId, poolId);
    }, loggedRetry(this.log, 'accounts.poolMoveCard'));
  }

  async movePoolIn(accountId: string, actorId: string, poolId: string, confirm: string) {
    const people = await withTransactionRetry(this.prisma, async (tx) => {
      await this.lockTeam(tx, accountId, actorId, 'ADMIN');
      const had = await movePool(tx, actorId, accountId, poolId, confirm);
      const { label } = await tx.providerPool.findUniqueOrThrow({ where: { id: poolId }, select: { label: true } });
      await record(tx, actorId, 'team.pool_moved_in', { accountId, poolId, pool: label });
      return had;
    }, loggedRetry(this.log, 'accounts.movePoolIn'));
    for (const reader of [accountId, ...people]) this.realtime.publishForUser(reader, RunEventType.PROVIDER_CHANGED, poolId);
    return { id: poolId, accountId };
  }

  async requestTaskMoveOut(accountId: string, actorId: string, taskId: string) {
    return withTransactionRetry(this.prisma, async (tx) => {
      await this.lockTeam(tx, accountId, actorId, 'MEMBER');
      await this.portableTask(tx, accountId, actorId, taskId);
      const existing = await tx.workMoveRequest.findFirst({ where: { accountId, workId: taskId, state: 'PENDING' } });
      if (existing && existing.requestedById !== actorId) throw new ConflictException('This work already has a pending move request');
      return existing ?? tx.workMoveRequest.create({
        data: { accountId, workId: taskId, kind: 'task', requestedById: actorId },
      });
    }, loggedRetry(this.log, 'accounts.requestTaskMoveOut'));
  }

  async moveRequests(accountId: string, actorId: string) {
    return withTransactionRetry(this.prisma, async (tx) => {
      await this.lockTeam(tx, accountId, actorId, 'ADMIN');
      return tx.workMoveRequest.findMany({
        where: { accountId, state: 'PENDING' }, orderBy: { createdAt: 'desc' },
        select: { id: true, kind: true, requestedById: true, createdAt: true, state: true },
      });
    }, loggedRetry(this.log, 'accounts.moveRequests'));
  }

  async decideTaskMoveOut(accountId: string, actorId: string, requestId: string, approve: boolean) {
    return withTransactionRetry(this.prisma, async (tx) => {
      const team = await this.lockTeam(tx, accountId, actorId, 'ADMIN');
      const request = await tx.workMoveRequest.findFirst({ where: { accountId, id: requestId } });
      if (!request) throw new NotFoundException('move request not found');
      if (request.state !== 'PENDING') throw new ConflictException('This move request has already been decided');
      if (approve) {
        const role = team.members.get(request.requestedById);
        if (!role || !roleCovers(role, 'MEMBER')) throw new ConflictException('The requesting member is no longer in the team');
        await this.moveTask(tx, accountId, request.requestedById, request.requestedById, request.workId);
      }
      const state = approve ? 'APPROVED' : 'DECLINED';
      await tx.workMoveRequest.update({ where: { id: requestId }, data: { state, decidedById: actorId, decidedAt: new Date() } });
      await record(tx, actorId, 'team.work_move_decided', { accountId, requestId, state, requestedById: request.requestedById });
      return { id: requestId, state };
    }, loggedRetry(this.log, 'accounts.decideTaskMoveOut'));
  }

  private async portableTask(tx: Tx, accountId: string, actorId: string, id: string) {
    const [locked] = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM task WHERE id = ${id}::uuid AND owner_id = ${accountId}::uuid FOR UPDATE`;
    if (!locked) throw new NotFoundException('task not found');
    const task = await tx.task.findUniqueOrThrow({
      where: { id },
      include: { _count: { select: {
        children: true, discovered: true, supersedes: true, verifiedBy: true, sessions: true, contextSessions: true,
        dependsOn: true, dependedOnBy: true, attachments: true, conditions: true, shareLinks: true, comments: true,
        attempts: true, completionEvidence: true, acceptanceRounds: true, routeDecisions: true, openItems: true,
        scopeRevisions: true, convergenceDecisions: true, verificationFindings: true, checkpoints: true,
      } } },
    });
    if (task.responsibleId !== actorId) throw new ForbiddenException('Only the responsible person can move work');
    if (task.status !== 'OPEN' || task.autoRunWhenReady || task.runAt || task.creatorSessionId || task.assigneeId || task.listId ||
        task.projectId || task.parentTaskId || task.sourceTaskId || task.sourceSessionId || task.discoveredFromProjectId ||
        task.verifiesTaskId || task.supersededByTaskId || task.fixesOpenItemId || task.criterionDefinitionId ||
        task.startWhenConditionId || Object.values(task._count).some((count) => count > 0)) {
      throw new ConflictException('Only a standalone task with no execution or linked work can move between accounts');
    }
  }

  private async moveTask(tx: Tx, from: string, to: string, person: string, id: string) {
    await this.portableTask(tx, from, person, id);
    await tx.task.update({ where: { id }, data: { ownerId: to, requestedById: person, responsibleId: person, visibility: 'PRIVATE', handedOverToOwners: false } });
    await tx.$executeRaw`SELECT pg_notify('orbit_work_visibility', ${from})`;
  }

  async removeMember(accountId: string, actorId: string, userId: string) {
    const { back, wake, ...passed } = await withTransactionRetry(this.prisma, async (tx) => {
      const team = await this.lockTeam(tx, accountId, actorId, 'ADMIN', { member: userId });
      if (!manages(team.role, team.target!)) throw teamRoleRefusal(team.role, 'OWNER', 'Only an owner can remove an owner');
      const ended = await this.end(tx, accountId, userId, team.members, actorId);
      await record(tx, actorId, 'team.member_removed', { accountId, userId, passedOn: passedOn(ended.received) });
      return ended;
    }, loggedRetry(this.log, 'accounts.removeMember'));
    this.realtime.markRunnerChanged(back.runners);
    for (const id of wake) this.realtime.notifyRunnerWake(id);
    for (const id of back.ended) this.realtime.publishSessionUpdated(id);
    this.memberships.changed(userId);
    this.push.scheduleBadgeSync(accountId);
    void this.push.notifyWorkPassedOn({ accountId, ...passed });
    return { userId, removed: true };
  }

  async leave(accountId: string, userId: string) {
    const { back, wake, ...passed } = await withTransactionRetry(this.prisma, async (tx) => {
      const { members } = await this.lockTeam(tx, accountId, userId, 'VIEWER');
      const ended = await this.end(tx, accountId, userId, members, userId);
      await record(tx, userId, 'team.left', { accountId, passedOn: passedOn(ended.received) });
      return ended;
    }, loggedRetry(this.log, 'accounts.leave'));
    this.realtime.markRunnerChanged(back.runners);
    for (const id of wake) this.realtime.notifyRunnerWake(id);
    for (const id of back.ended) this.realtime.publishSessionUpdated(id);
    this.memberships.changed(userId);
    this.push.scheduleBadgeSync(accountId);
    void this.push.notifyWorkPassedOn({ accountId, ...passed });
    return { accountId, left: true };
  }

  /**
   * Puts `userId` in charge of a piece of work (docs/team-design.md §5): the one in charge of it may, and an admin may
   * where it is shared with the team. They then decide in their own name. Private work is its person's alone to hand on,
   * also where an admin asked for it, unless it passed to the owners when its person left (§7.4): then any of them may.
   * What is part of other work goes with that.
   */
  async handOver(accountId: string, actorId: string, kind: WorkKind, id: string, userId: string) {
    if (!WORK_KINDS.includes(kind)) throw new BadRequestException(`kind is one of ${WORK_KINDS.join(', ')}`);
    await withTransactionRetry(this.prisma, async (tx) => {
      const { members, role } = await this.lockTeam(tx, accountId, actorId, 'MEMBER', { personal: true });
      const work = await workInCharge(tx, accountId, kind, id);
      if (!work) throw new NotFoundException(`${kind} not found`);
      if (work.follows) {
        throw new ConflictException({
          code: WORK_PART_OF_OTHER_WORK,
          message: 'This is part of a project, a task, a schedule or another conversation. Put someone in charge of that instead',
        });
      }
      if (work.personId !== actorId && !(work.shared && roleCovers(role, 'ADMIN')) && !(work.handedOver && role === 'OWNER')) {
        throw notInCharge(work.personId, work.shared
          ? 'Only the person in charge or an admin can put someone else in charge'
          : 'This work is private, so only the person in charge can put someone else in charge');
      }
      const next = members.get(userId);
      if (!next) throw memberNotFound();
      if (!roleCovers(next, 'MEMBER')) {
        throw new ConflictException({ code: TEAM_VIEWER_NOT_IN_CHARGE, message: 'A viewer decides nothing. Give them the member role first' });
      }
      if (work.personId === userId) return;
      await putInCharge(tx, accountId, kind, id, work.personId, userId, next === 'OWNER');
      await record(tx, actorId, 'team.work_handed_over', { accountId, kind, id, from: work.personId, to: userId });
    }, loggedRetry(this.log, 'accounts.handOver'));
    this.push.scheduleBadgeSync(accountId);
    return { id, responsibleId: userId };
  }

  /** Set a team's paid seats (OWNER only, docs/team-design.md §8.1). With billing on only an administrator does (users/admin.controller.ts). */
  async setSeats(accountId: string, actorId: string, seats: number) {
    const defaultPersonalDriveBytes = this.driveQuota?.defaultBytes ?? null;
    const outcome = await withTransactionRetry(this.prisma, async (tx) => {
      const team = await this.lockTeam(tx, accountId, actorId, 'OWNER');
      if (billingEnabled()) throw administratorOnly("a team's seats");
      const seatedMembers = [...team.members.values()].filter(roleTakesSeat).length;
      if (seats < seatedMembers) throw seatsInUse(seatedMembers, seats);
      const before = await tx.account.findUniqueOrThrow({
        where: { id: accountId },
        select: {
          kind: true,
          plan: true,
          seats: true,
          spendCapCents: true,
          ...BILLED,
          driveQuotaBytes: true,
          driveQuotaUnlimited: true,
        },
      });
      const beforeEffective = effectiveTeamSeats(before.seats, seatedMembers);
      if (before.seats !== seats) {
        await tx.account.update({ where: { id: accountId }, data: { seats } });
        await record(tx, actorId, 'team.seats_changed', { accountId, previousSeats: before.seats, seats });
      }
      const allowances = computeAccountAllowances({
        ...before,
        seats,
        seatedMembers,
        defaultPersonalDriveBytes,
      });
      return { seatsUsed: seatedMembers, raised: seats > beforeEffective, allowances };
    }, loggedRetry(this.log, 'accounts.setSeats'));
    this.driveQuota?.forget(accountId);
    if (outcome.raised) await wakeAllowanceHeldSandboxes(this.prisma, accountId);
    return {
      seats,
      effectiveSeats: seats,
      seatsUsed: outcome.seatsUsed,
      allowances: outcome.allowances,
    };
  }

  /**
   * Set the account's monthly overage spend cap in USD (OWNER only, docs/team-design.md §8.1). With billing on only an
   * administrator does (users/admin-billing.controller.ts), in the account's own currency.
   */
  async setSpendCap(accountId: string, actorId: string, spendCapUsd: number | null) {
    const spendCapCents = spendCapUsd === null ? null : Math.round(spendCapUsd * 100);
    const defaultPersonalDriveBytes = this.driveQuota?.defaultBytes ?? null;
    const outcome = await withTransactionRetry(this.prisma, async (tx) => {
      const team = await this.lockTeam(tx, accountId, actorId, 'OWNER', { personal: true });
      if (billingEnabled()) throw administratorOnly('the spend cap');
      const before = await tx.account.findUniqueOrThrow({
        where: { id: accountId },
        select: {
          kind: true,
          plan: true,
          seats: true,
          spendCapCents: true,
          ...BILLED,
          driveQuotaBytes: true,
          driveQuotaUnlimited: true,
        },
      });
      if (before.plan === 'FREE' && spendCapCents !== null) {
        throw new ConflictException({
          code: FREE_PLAN_NO_OVERAGE,
          message: 'Overage spend caps are available on Pro and Team plans, not on Free.',
        });
      }
      const seatedMembers = [...team.members.values()].filter(roleTakesSeat).length;
      if (before.spendCapCents !== spendCapCents) {
        await tx.account.update({ where: { id: accountId }, data: { spendCapCents } });
        if (before.kind === 'TEAM') {
          await record(tx, actorId, 'team.spend_cap_changed', { accountId, spendCapCents });
        }
      }
      const raised =
        before.kind === 'TEAM' && Math.max(0, spendCapCents ?? 0) > Math.max(0, before.spendCapCents ?? 0);
      const allowances = computeAccountAllowances({
        ...before,
        spendCapCents,
        seatedMembers,
        defaultPersonalDriveBytes,
      });
      return { raised, allowances };
    }, loggedRetry(this.log, 'accounts.setSpendCap'));
    if (outcome.raised) await wakeAllowanceHeldSandboxes(this.prisma, accountId);
    return {
      spendCapUsd: spendCapCents === null ? null : spendCapCents / 100,
      allowances: outcome.allowances,
    };
  }

  /** Set or clear an optional monthly sandbox core-hours cap for one team member (OWNER only, docs/team-design.md §8.1). */
  async setMemberCap(accountId: string, actorId: string, userId: string, sandboxCoreHoursCap: number | null) {
    const outcome = await withTransactionRetry(this.prisma, async (tx) => {
      await this.lockTeam(tx, accountId, actorId, 'OWNER', { member: userId });
      const before = await tx.accountMember.findUniqueOrThrow({
        where: { accountId_userId: { accountId, userId } },
        select: { sandboxCoreHoursCap: true },
      });
      if (before.sandboxCoreHoursCap !== sandboxCoreHoursCap) {
        await tx.accountMember.update({
          where: { accountId_userId: { accountId, userId } },
          data: { sandboxCoreHoursCap },
        });
        await record(tx, actorId, 'team.member_cap_changed', { accountId, userId, sandboxCoreHoursCap });
      }
      const loosened =
        before.sandboxCoreHoursCap !== null
        && (sandboxCoreHoursCap === null || sandboxCoreHoursCap > before.sandboxCoreHoursCap);
      return { loosened };
    }, loggedRetry(this.log, 'accounts.setMemberCap'));
    if (outcome.loosened) await wakeAllowanceHeldSandboxes(this.prisma, accountId);
    return { userId, sandboxCoreHoursCap };
  }

  /**
   * The account's billing for a member of it (docs/account-balance-design.md §6.5): with amounts of money for an OWNER, which
   * a person is in their own account, and without any for everybody else.
   */
  async billing(accountId: string, actorId: string) {
    return accountBilling(this.prisma, accountId, roleCovers(await this.roleOf(accountId, actorId), 'OWNER'));
  }

  /** The account's billing as its agents read it, on anybody's runner: never with an amount. */
  billingForAgent(accountId: string) {
    return accountBilling(this.prisma, accountId, false);
  }

  /** What changed the balance, for an OWNER. */
  async billingEntries(accountId: string, actorId: string, before?: string) {
    const role = await this.roleOf(accountId, actorId);
    if (!roleCovers(role, 'OWNER')) throw teamRoleRefusal(role, 'OWNER');
    return billingEntries(this.prisma, accountId, before);
  }

  /** The caller's role in the account as it is now, or 404 for somebody who is not in it. */
  private async roleOf(accountId: string, actorId: string): Promise<AccountRole> {
    const caller = await this.prisma.accountMember.findFirst({ where: { accountId, userId: actorId, ...LIVE }, select: { role: true } });
    if (!caller) throw new NotFoundException({ code: ACCOUNT_NOT_FOUND, message: 'account not found' });
    return caller.role;
  }

  /**
   * Computed pooled allowances and per-member usage totals for an OWNER (docs/team-design.md §8.1).
   * Counts all work of the account, shared and private alike, and returns numeric totals only — never titles, prompts,
   * filenames or session ids.
   */
  async usage(accountId: string, actorId: string, month?: string, now = new Date()) {
    const range = parseUsageMonth(month, now);
    const role = await this.roleOf(accountId, actorId);
    if (!roleCovers(role, 'OWNER')) throw teamRoleRefusal(role, 'OWNER');

    const [
      account,
      liveMembers,
      sandboxRuns,
      runningSandboxes,
      cloudMachines,
      driveVersionRows,
      driveLiveRows,
      driveUsedMap,
      llmRows,
    ] = await Promise.all([
      this.prisma.account.findUniqueOrThrow({
        where: { id: accountId },
        select: {
          id: true,
          kind: true,
          plan: true,
          seats: true,
          spendCapCents: true,
          ...BILLED,
          driveQuotaBytes: true,
          driveQuotaUnlimited: true,
        },
      }),
      this.prisma.accountMember.findMany({
        where: { accountId, ...LIVE },
        select: {
          userId: true,
          role: true,
          sandboxCoreHoursCap: true,
          user: { select: { name: true, email: true } },
        },
        orderBy: [{ role: 'asc' }, { addedAt: 'asc' }],
      }),
      this.prisma.managedSandboxRun.findMany({
        where: {
          sandbox: { accountId },
          startedAt: { lt: range.cutoff },
          OR: [{ endedAt: null }, { endedAt: { gt: range.start } }],
        },
        select: { actorId: true, cpu: true, startedAt: true, endedAt: true },
      }),
      this.prisma.managedSandbox.count({
        where: { accountId, reservedPods: { gt: 0 }, allowanceHold: null },
      }),
      this.prisma.managedRunner.count({ where: { ownerId: accountId } }),
      this.prisma.$queryRaw<Array<{ actorId: string | null; writes: number; bytes: bigint }>>`
        SELECT "actor_id" AS "actorId", count(*)::int AS "writes", COALESCE(sum("size_bytes"), 0)::bigint AS "bytes"
          FROM "drive_version"
         WHERE "owner_id" = ${accountId}::uuid AND "created_at" >= ${range.start} AND "created_at" < ${range.end}
         GROUP BY "actor_id"`,
      this.prisma.$queryRaw<Array<{ actorId: string | null; bytes: bigint }>>`
        SELECT "actor_id" AS "actorId", COALESCE(sum("size_bytes"), 0)::bigint AS "bytes"
          FROM "drive_entry"
         WHERE "owner_id" = ${accountId}::uuid AND "kind" = 'FILE' AND "trashed_at" IS NULL
         GROUP BY "actor_id"`,
      this.driveQuota ? this.driveQuota.usageByOwner(accountId) : Promise.resolve(null),
      this.prisma.$queryRaw<Array<{
        actorId: string | null;
        inputTokens: bigint;
        outputTokens: bigint;
        cacheCreationInputTokens: bigint;
        cacheReadInputTokens: bigint;
        costUsd: number;
      }>>`
        SELECT u."actor_id" AS "actorId",
               COALESCE(sum(u."input_tokens"), 0)::bigint AS "inputTokens",
               COALESCE(sum(u."output_tokens"), 0)::bigint AS "outputTokens",
               COALESCE(sum(u."cache_creation_input_tokens"), 0)::bigint AS "cacheCreationInputTokens",
               COALESCE(sum(u."cache_read_input_tokens"), 0)::bigint AS "cacheReadInputTokens",
               COALESCE(sum(u."cost_usd"), 0)::float8 AS "costUsd"
          FROM "usage" u
          JOIN "session" s ON s."id" = u."session_id"
         WHERE s."owner_id" = ${accountId}::uuid AND u."created_at" >= ${range.start} AND u."created_at" < ${range.end}
         GROUP BY u."actor_id"`,
    ]);

    const seatedMembers = liveMembers.filter((m) => roleTakesSeat(m.role)).length;
    const effectiveSeats = account.kind === 'TEAM' ? teamTerms(account, seatedMembers).seats : 1;
    const billing = billingEnabled() ? billingView(account.kind, account.billing) : null;
    const allowances = computeAccountAllowances({
      ...account,
      extraAllowed: await extraAllowed(this.prisma, accountId),
      seatedMembers,
      defaultPersonalDriveBytes: this.driveQuota?.defaultBytes ?? null,
    });

    type Bucket = {
      sandboxMillicoreMs: number;
      driveWrites: number;
      driveWrittenBytes: number;
      driveLiveBytes: number;
      llm: {
        inputTokens: number;
        outputTokens: number;
        cacheCreationInputTokens: number;
        cacheReadInputTokens: number;
        costUsd: number;
      };
    };
    const emptyBucket = (): Bucket => ({
      sandboxMillicoreMs: 0,
      driveWrites: 0,
      driveWrittenBytes: 0,
      driveLiveBytes: 0,
      llm: {
        inputTokens: 0,
        outputTokens: 0,
        cacheCreationInputTokens: 0,
        cacheReadInputTokens: 0,
        costUsd: 0,
      },
    });
    const byActor = new Map<string, Bucket>();
    for (const m of liveMembers) byActor.set(m.userId, emptyBucket());
    const unattributed = emptyBucket();
    const bucketFor = (actorId: string | null): Bucket => {
      if (!actorId) return unattributed;
      let found = byActor.get(actorId);
      if (!found) {
        found = emptyBucket();
        byActor.set(actorId, found);
      }
      return found;
    };

    let totalSandboxMillicoreMs = 0;
    for (const run of sandboxRuns) {
      const from = Math.max(run.startedAt.getTime(), range.start.getTime());
      const to = Math.min((run.endedAt ?? range.cutoff).getTime(), range.cutoff.getTime());
      if (to <= from) continue;
      const used = run.cpu * (to - from);
      totalSandboxMillicoreMs += used;
      bucketFor(run.actorId).sandboxMillicoreMs += used;
    }

    let totalDriveWrites = 0;
    let totalDriveWrittenBytes = 0;
    for (const row of driveVersionRows) {
      const bytes = Number(row.bytes);
      totalDriveWrites += row.writes;
      totalDriveWrittenBytes += bytes;
      const bucket = bucketFor(row.actorId);
      bucket.driveWrites += row.writes;
      bucket.driveWrittenBytes += bytes;
    }

    let fallbackDriveLiveBytes = 0;
    for (const row of driveLiveRows) {
      const bytes = Number(row.bytes);
      fallbackDriveLiveBytes += bytes;
      bucketFor(row.actorId).driveLiveBytes += bytes;
    }

    const totalLlm = emptyBucket().llm;
    for (const row of llmRows) {
      const bucket = bucketFor(row.actorId);
      const inputTokens = Number(row.inputTokens);
      const outputTokens = Number(row.outputTokens);
      const cacheCreationInputTokens = Number(row.cacheCreationInputTokens);
      const cacheReadInputTokens = Number(row.cacheReadInputTokens);
      bucket.llm.inputTokens += inputTokens;
      bucket.llm.outputTokens += outputTokens;
      bucket.llm.cacheCreationInputTokens += cacheCreationInputTokens;
      bucket.llm.cacheReadInputTokens += cacheReadInputTokens;
      bucket.llm.costUsd = roundUsd(bucket.llm.costUsd + row.costUsd);
      totalLlm.inputTokens += inputTokens;
      totalLlm.outputTokens += outputTokens;
      totalLlm.cacheCreationInputTokens += cacheCreationInputTokens;
      totalLlm.cacheReadInputTokens += cacheReadInputTokens;
      totalLlm.costUsd = roundUsd(totalLlm.costUsd + row.costUsd);
    }

    const liveById = new Map(liveMembers.map((m) => [m.userId, m]));
    const formerIds = [...byActor.keys()].filter((id) => !liveById.has(id));
    const formerUsers = formerIds.length === 0
      ? []
      : await this.prisma.user.findMany({
          where: { id: { in: formerIds } },
          select: { id: true, name: true, email: true },
        });
    const formerById = new Map(formerUsers.map((u) => [u.id, u]));

    const formatBucket = (bucket: Bucket) => ({
      sandboxCoreHours: roundCoreHours(bucket.sandboxMillicoreMs),
      driveWrites: bucket.driveWrites,
      driveWrittenBytes: bucket.driveWrittenBytes,
      driveLiveBytes: bucket.driveLiveBytes,
      llm: bucket.llm,
    });

    const orderedActorIds = [
      ...liveMembers.map((m) => m.userId),
      ...formerIds.sort((a, b) => a.localeCompare(b)),
    ];

    return {
      accountId: account.id,
      kind: account.kind,
      plan: billing ? billing.plan ?? account.plan : account.plan,
      month: range.month,
      seats: billing ? billing.seats : account.seats,
      effectiveSeats,
      seatsUsed: seatedMembers,
      spendCapUsd: billing ? (billing.currency === 'USD' ? billing.spendCap : null)
        : account.spendCapCents === null ? null : account.spendCapCents / 100,
      ...(billing ? { billing } : {}),
      allowances,
      totals: {
        sandboxCoreHours: roundCoreHours(totalSandboxMillicoreMs),
        runningSandboxes,
        cloudMachines,
        driveUsedBytes: driveUsedMap ? (driveUsedMap.get(accountId) ?? 0) : fallbackDriveLiveBytes,
        driveWrites: totalDriveWrites,
        driveWrittenBytes: totalDriveWrittenBytes,
        llm: totalLlm,
      },
      members: orderedActorIds.map((userId) => {
        const live = liveById.get(userId);
        const former = formerById.get(userId);
        return {
          userId,
          name: live?.user.name ?? former?.name ?? null,
          email: live?.user.email ?? former?.email ?? null,
          role: live?.role ?? null,
          takesSeat: live ? roleTakesSeat(live.role) : false,
          sandboxCoreHoursCap: live?.sandboxCoreHoursCap ?? null,
          ...formatBucket(byActor.get(userId)!),
        };
      }),
      unattributed: formatBucket(unattributed),
    };
  }

  /**
   * Ends a membership. Answers which of their own runners the team had, theirs alone again, with the sessions a merge or a
   * commit ended in there, the team's runners to be woken for what they still hold of theirs (logins to sign out, and
   * the browser of the Cloud Machine that was theirs to clear), and, for the word sent after the commit, who left and what
   * of their work passed to whom.
   */
  private async end(tx: Tx, accountId: string, userId: string, members: ReadonlyMap<string, AccountRole>, actorId: string) {
    assertAnOwnerStays(members, userId);
    const { name } = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { name: true } });
    const back = await takeRunnersBack(tx, userId, actorId, [accountId]);
    const received = await handoverMemberWork(tx, accountId, userId);
    await tx.accountMember.update({
      where: { accountId_userId: { accountId, userId } },
      data: { removedAt: new Date(), sandboxCoreHoursCap: null, ...PUSH_AS_ME_UNANSWERED },
    });
    const machine = await giveBackMachine(tx, userId, accountId);
    const wake = new Set([...machine, ...await signOutLeaver(tx, userId, accountId)]);
    return { back, wake, leaver: name, received };
  }

  /**
   * The team, locked, with its members and the caller's role in it as they are now. Refuses a caller below `needed`, a
   * `member` it does not have, and a PERSONAL account, which has no members to manage (unless `personal`). `person` is
   * somebody not in it whom the write names.
   */
  async lockTeam(
    tx: Tx, accountId: string, actorId: string, needed: AccountRole, options: { member?: string; person?: string; personal?: boolean } = {},
  ) {
    const members = await this.lockMembers(tx, accountId, [actorId, ...(options.person ? [options.person] : [])]);
    const role = members.get(actorId);
    if (!role) throw new NotFoundException({ code: ACCOUNT_NOT_FOUND, message: 'account not found' });
    if (!roleCovers(role, needed)) throw teamRoleRefusal(role, needed);
    const target = options.member === undefined ? undefined : members.get(options.member);
    if (options.member !== undefined && !target) throw memberNotFound();
    // A person's own account is the one whose id is theirs.
    if (accountId === actorId && !options.personal) {
      throw new ConflictException({ code: ACCOUNT_IS_PERSONAL, message: 'This is your personal account; switch to a team first' });
    }
    return { members, role, target };
  }

  /** The people a write names (rank 10, common/lock-order.ts), then the account (12), whose lock its members change under. */
  async lockMembers(tx: Tx, accountId: string, userIds: string[]): Promise<ReadonlyMap<string, AccountRole>> {
    await tx.$queryRaw`SELECT "id" FROM "user" WHERE "id" = ANY(${userIds}::uuid[]) ORDER BY "id" FOR KEY SHARE`;
    await tx.$queryRaw`SELECT "id" FROM "account" WHERE "id" = ${accountId}::uuid FOR NO KEY UPDATE`;
    const rows = await tx.accountMember.findMany({ where: { accountId, ...LIVE }, select: { userId: true, role: true } });
    return new Map(rows.map((row) => [row.userId, row.role]));
  }
}

export const ACCOUNT_VIEW = {
  id: true, kind: true, name: true, slug: true,
  _count: { select: { members: { where: LIVE } } },
} satisfies Prisma.AccountSelect;

const INVITE_VIEW = { id: true, email: true, role: true, createdAt: true, expiresAt: true } satisfies Prisma.AccountInviteSelect;

export function viewOf({ _count, ...account }: Prisma.AccountGetPayload<{ select: typeof ACCOUNT_VIEW }>, role: AccountRole) {
  return { ...account, role, memberCount: _count.members };
}

/** 403 for an OWNER while billing is on: `what` is set by an administrator of this server (docs/account-balance-design.md §9). */
const administratorOnly = (what: string) => new ForbiddenException({
  code: BILLING_ADMIN_ONLY,
  message: `Billing is on for this Orbit server, so only an administrator of it sets ${what}. Ask one to change it. Nothing was changed.`,
});

/** 409 TEAM_SEATS_FULL when adding a seated member or invitation would exceed the team's seats (§8.1). */
export async function assertSeatAvailable(
  tx: Tx,
  accountId: string,
  members: ReadonlyMap<string, AccountRole>,
  options: { now?: Date; excludingInviteEmail?: string } = {},
): Promise<void> {
  const team = await tx.account.findUniqueOrThrow({ where: { id: accountId }, select: { seats: true, ...BILLED } });
  const seatedMembers = [...members.values()].filter(roleTakesSeat).length;
  const { seatLimit: seats } = teamTerms(team, seatedMembers);
  if (seats === null) return;
  const openSeatedInvites = options.excludingInviteEmail === undefined
    ? 0
    : await tx.accountInvite.count({
        where: {
          accountId,
          ...OPEN_INVITE,
          expiresAt: { gt: options.now ?? new Date() },
          role: { not: 'VIEWER' },
          email: { not: options.excludingInviteEmail },
        },
      });
  if (seatedMembers + openSeatedInvites >= seats) {
    throw new ConflictException({
      code: TEAM_SEATS_FULL,
      seats,
      seatsUsed: seatedMembers,
      message: `Every seat in this team is taken. ${billingEnabled() ? 'An administrator of this Orbit server' : 'An owner'} can add a seat, or invite them as a viewer.`,
    });
  }
}

function parseUsageMonth(month: string | undefined, now: Date): { month: string; start: Date; end: Date; cutoff: Date } {
  const label = month === undefined || month === ''
    ? `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`
    : month;
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(label);
  if (!match) {
    throw new BadRequestException('month must be YYYY-MM in UTC');
  }
  const year = Number(match[1]);
  const monthIndex = Number(match[2]) - 1;
  const start = new Date(Date.UTC(year, monthIndex, 1));
  const end = new Date(Date.UTC(year, monthIndex + 1, 1));
  const cutoff = now < end ? (now > start ? now : start) : end;
  return { month: label, start, end, cutoff };
}

const roundCoreHours = (millicoreMs: number) => Math.round((millicoreMs / MILLICORE_MS_PER_CORE_HOUR) * 1000) / 1000;
const roundUsd = (usd: number) => Math.round(usd * 1_000_000) / 1_000_000;

/** 409 TEAM_LAST_OWNER when `leaving` is the only OWNER of the team. */
function assertAnOwnerStays(members: ReadonlyMap<string, AccountRole>, leaving: string): void {
  if (members.get(leaving) !== 'OWNER') return;
  if ([...members].some(([userId, role]) => userId !== leaving && role === 'OWNER')) return;
  throw new ConflictException({
    code: TEAM_LAST_OWNER,
    message: 'This is the only owner of the team. Make another member an owner first: a team keeps at least one',
  });
}

const memberNotFound = () =>
  new NotFoundException({ code: TEAM_MEMBER_NOT_FOUND, message: 'nobody with that id is in this team' });

const inviteNotFound = () =>
  new NotFoundException({ code: TEAM_INVITE_NOT_FOUND, message: 'This invitation is no longer valid; ask for a new one' });

const inviteExpired = () =>
  new GoneException({ code: TEAM_INVITE_EXPIRED, message: 'This invitation has expired; ask for a new one' });

/** `mei@acme.com` as `m•••@acme.com`: enough for its owner to know it by. */
export function hiddenEmail(email: string): string {
  const at = email.lastIndexOf('@');
  return `${[...email.slice(0, at)][0] ?? ''}•••${email.slice(at)}`;
}

export function record(tx: Tx, actorId: string, type: string, payload: Prisma.InputJsonObject) {
  return tx.activity.create({ data: { actorId, type, payload, credentialKind: 'LOGIN' } });
}

/** A team's name as its URL spells it: letters and digits, dashes between; `team` when it has none of them. */
function slugOf(name: string): string {
  const slug = name.normalize('NFKD').toLowerCase().replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-');
  return slug.slice(0, 40).replace(/^-+|-+$/g, '') || 'team';
}
