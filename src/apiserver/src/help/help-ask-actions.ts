import { ConflictException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  ENGINE_CLI_NAMES,
  GUIDE_COMMANDS,
  isEngine,
  isTieredSettingKey,
  RunEventType,
  SETTING_ROWS,
  settingLink,
  toUuid,
  type GuideActionCard,
  type GuideActionState,
  type GuideApprovedActionKind,
  type GuideCard,
  type GuideCommand,
} from '@orbit/shared';
import { assertInCharge } from '../auth/work-decisions';
import { seenWhere, viewerFrom, type WorkReader } from '../auth/work-visibility';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { SandboxControl } from '../managed-runners/sandbox-control';
import { SETTINGS_CHANGE, SETTINGS_STALE } from '../owner-requests/owner-request';
import { applySettingsChanges } from '../owner-requests/settings-apply';
import {
  sameSettingsChanges,
  settingsChangeEntries,
  SettingsProposalInvalid,
  validateSettingsChanges,
  wideningKeys,
  type SettingsChangePayload,
} from '../owner-requests/settings-change';
import { PrismaService } from '../prisma/prisma.service';
import { normalizeDefaultModels } from '../providers/engine-provider';
import { answerersOf } from '../push/work-recipient';
import { RealtimeService } from '../realtime/realtime.service';
import { AutoRetryService } from '../sessions/auto-retry.service';
import { LOGIN_COMMANDS } from '../sessions/engine-signin-preflight';
import { proposalReason, type GuideProposal } from './help-ask-proposals';

/**
 * The guide's action cards (docs/guide-in-ask-design.md §4.3, board docs/mocks/guide-in-ask 02 ①; migration 2330).
 *
 * The guide's model names an action and the object it is about; `propose` checks both and writes the card. A card that
 * changes something is an owner request filed by the Ask itself (`asked_by_help_ask_id`, no session started for it),
 * PENDING until the owner decides. Nothing here is carried out by proposing: a setting is written, and a message
 * re-sent, only by `approve`, whose one door is the owner's own press (help-ask.controller.ts: no access token, no
 * acting session). The session cards' doors do not read these rows (owner-requests/owner-request-origin.ts), so
 * `POST /owner-requests/:id/apply-settings` answers 404 for one.
 *
 * A card is the person's, as its Ask is (help-ask.ts), and its `owner_id` is theirs. What it is about is the account's
 * the request acts in: a session of that account the person is in charge of (docs/team-design.md §5), or a machine of
 * it. The settings are kept with the person, so they are their own account's, and a card made in a team changes none.
 *
 * An Ask has one PENDING card: a newer proposal withdraws it. What the person dismissed in an Ask is not proposed in
 * it again.
 */

/** The card is no longer waiting (approved, dismissed, or replaced): 409, and nothing is written. */
export const GUIDE_ACTION_NOT_PENDING = 'GUIDE_ACTION_NOT_PENDING';
/** What the card would change moved before it was approved: 409, nothing is written, and the card reads `stale`. */
export const GUIDE_ACTION_STALE = 'GUIDE_ACTION_STALE';

/** The card is about another of the person's accounts than the request acts in: 409, and it goes on waiting. */
export const GUIDE_ACTION_OTHER_ACCOUNT = 'GUIDE_ACTION_OTHER_ACCOUNT';

/** The owner request a re-send card is. Only the guide files it (`owner_request_ask_origin_kind_chk`). */
export const GUIDE_RESEND = 'GUIDE_RESEND';

/** How much of the message a re-send card shows, and holds a later approval to. */
const RESEND_TEXT_CHARS = 2_000;

/** A GUIDE_RESEND request's payload column. */
interface ResendPayload {
  sessionId: string;
  sessionTitle: string;
  text: string;
}

const TITLES: Readonly<Record<GuideApprovedActionKind, string>> = {
  'change-setting': 'Change a setting',
  'resend-message': 'Re-send the last message',
};

/**
 * The command that installs each engine by hand, as the runner's own doctor names it (runner-go doctor.go). A card
 * shows one of these or one of LOGIN_COMMANDS, never words of the model's.
 */
const INSTALL_COMMANDS: Readonly<Record<string, string>> = {
  claude: 'npm install -g @anthropic-ai/claude-code',
  codex: 'npm install -g @openai/codex',
  kimi: 'npm install -g @moonshot-ai/kimi-code',
  opencode: 'npm install -g opencode-ai',
};

const STATE: Readonly<Record<string, GuideActionState>> = { PENDING: 'pending', DONE: 'approved', DECLINED: 'dismissed' };

const ACTION_SELECT = {
  id: true, kind: true, state: true, why: true, payload: true, resolvedAt: true,
} satisfies Prisma.OwnerRequestSelect;
type ActionRow = Prisma.OwnerRequestGetPayload<{ select: typeof ACTION_SELECT }>;

function actionOf(row: ActionRow): GuideActionCard {
  const kind: GuideApprovedActionKind = row.kind === SETTINGS_CHANGE ? 'change-setting' : 'resend-message';
  const card: GuideActionCard = {
    id: row.id,
    kind,
    state: STATE[row.state] ?? 'stale',
    title: TITLES[kind],
    reason: row.why,
    decidedAt: row.resolvedAt?.toISOString() ?? null,
  };
  if (kind === 'resend-message') return { ...card, resend: row.payload as unknown as ResendPayload };
  const [change] = (row.payload as unknown as SettingsChangePayload).changes;
  return {
    ...card,
    setting: {
      key: change.key,
      title: SETTING_ROWS[change.key].title,
      path: SETTING_ROWS[change.key].path,
      link: settingLink(change.key),
      from: change.from,
      to: change.to,
    },
  };
}

function notPending(state: string): ConflictException {
  return new ConflictException({
    code: GUIDE_ACTION_NOT_PENDING,
    state,
    message: 'This card was already decided or replaced. Nothing was written.',
  });
}

function stale(message: string): ConflictException {
  return new ConflictException({ code: GUIDE_ACTION_STALE, message });
}

function otherAccount(): ConflictException {
  return new ConflictException({
    code: GUIDE_ACTION_OTHER_ACCOUNT,
    message: 'This card is about another of your accounts. Switch to that account to approve it.',
  });
}

/** A card to file: what it is, and what a dismissed card of the same Ask is compared with. */
interface Filing {
  kind: typeof SETTINGS_CHANGE | typeof GUIDE_RESEND;
  payload: SettingsChangePayload | ResendPayload;
}

@Injectable()
export class HelpAskActions {
  private readonly logger = new Logger(HelpAskActions.name);

  constructor(
    private readonly prisma: PrismaService,
    /** Chooses and re-sends a failed session's message. Optional for a spec built by hand: no re-send card then. */
    @Optional() private readonly autoRetry?: AutoRetryService,
    /** Stops the account's sandboxes when an approved card turns them off, as the owner's own PATCH does. */
    @Optional() private readonly sandboxes?: SandboxControl,
    /** Tells the owner's other tabs and devices that a setting changed, as the owner's own PATCH does. */
    @Optional() private readonly realtime?: RealtimeService,
  ) {}

  /**
   * The card a proposal becomes, or null when it names nothing the person has, or an action that does not apply: the
   * answer then stands without a card. `check-machine` is not made here (help-ask-probes.ts). `account` is the account
   * the Ask was asked in, as the person sees it.
   */
  async propose(ownerId: string, askId: string, proposal: GuideProposal, account: WorkReader): Promise<GuideCard | null> {
    if (proposal.kind === 'copy-command') return this.command(viewerFrom(account).ownerId, proposal.fields);
    if (proposal.kind !== 'change-setting' && proposal.kind !== 'resend-message') return null;
    const filing = proposal.kind === 'change-setting'
      ? viewerFrom(account).ownerId === ownerId ? await this.settingFiling(ownerId, proposal.fields) : null
      : await this.resendFiling(account, proposal.fields);
    if (!filing) return null;
    const dismissed = await this.prisma.ownerRequest.findMany({
      where: { ownerId, askedByHelpAskId: askId, kind: filing.kind, state: 'DECLINED' },
      select: { payload: true },
    });
    const again = dismissed.some((row) => (filing.kind === SETTINGS_CHANGE
      ? sameSettingsChanges(row.payload, (filing.payload as SettingsChangePayload).changes)
      : (row.payload as unknown as ResendPayload | null)?.sessionId === (filing.payload as ResendPayload).sessionId));
    if (again) return null;
    const row = await withTransactionRetry(this.prisma, async (tx) => {
      await tx.ownerRequest.updateMany({
        where: { ownerId, askedByHelpAskId: askId, state: 'PENDING' },
        data: { state: 'WITHDRAWN', resolvedAt: new Date(), resolutionNote: 'Replaced by a newer proposal in the same Ask.' },
      });
      return tx.ownerRequest.create({
        data: {
          ownerId,
          askedByHelpAskId: askId,
          kind: filing.kind,
          state: 'PENDING',
          title: TITLES[proposal.kind as GuideApprovedActionKind],
          why: proposalReason(proposal.fields),
          payload: filing.payload as unknown as Prisma.InputJsonValue,
        },
        select: { id: true },
      });
    }, loggedRetry(this.logger, 'helpAskActions.propose'));
    return { kind: proposal.kind, actionId: row.id };
  }

  /**
   * One setting and its new value, held to what the owner's own PATCH would take and to what a conversation may
   * propose (owner-requests/settings-change.ts): a value already in force, or a change that widens what agents may
   * do, makes no card.
   */
  private async settingFiling(ownerId: string, fields: Readonly<Record<string, unknown>>): Promise<Filing | null> {
    const key = fields.setting;
    if (typeof key !== 'string' || !isTieredSettingKey(key)) return null;
    let proposed: Awaited<ReturnType<typeof validateSettingsChanges>>;
    try {
      proposed = await validateSettingsChanges({ [key]: fields.value });
    } catch (error) {
      if (error instanceof SettingsProposalInvalid) return null;
      throw error;
    }
    if (proposed.defaultModels !== undefined) {
      proposed.defaultModels = await normalizeDefaultModels(this.prisma, ownerId, proposed.defaultModels as Record<string, string>);
    }
    const user = await this.prisma.user.findUnique({ where: { id: ownerId }, select: { preferences: true } });
    const changes = settingsChangeEntries((user?.preferences ?? {}) as Record<string, unknown>, proposed);
    if (changes.length !== 1 || wideningKeys(changes).length > 0) return null;
    return { kind: SETTINGS_CHANGE, payload: { changes } };
  }

  /**
   * One of the sessions the person is in charge of that stopped on a failure and has a message of theirs to send again,
   * as the session's own Retry would choose it (AutoRetryService.retryMessage). Another session's message is not theirs
   * to re-send from here, and in a team neither is another member's session.
   */
  private async resendFiling(account: WorkReader, fields: Readonly<Record<string, unknown>>): Promise<Filing | null> {
    if (!this.autoRetry || typeof fields.sessionId !== 'string') return null;
    let id: string;
    try {
      id = toUuid(fields.sessionId);
    } catch {
      return null;
    }
    const session = await this.prisma.session.findFirst({
      where: { ...seenWhere(account, 'session'), id, deletedAt: null },
      select: { title: true, error: true, failureKind: true },
    });
    if (!session || (session.error === null && session.failureKind === null)) return null;
    const { ownerId: accountId, people: [personId] } = viewerFrom(account);
    if (personId !== accountId && (await answerersOf(this.prisma, accountId, [{ sessionId: id }]))[0] !== personId) return null;
    const message = await this.autoRetry.retryMessage(accountId, id);
    if (!message.text || message.sessionMessage) return null;
    return {
      kind: GUIDE_RESEND,
      payload: { sessionId: id, sessionTitle: session.title || 'Untitled conversation', text: message.text.slice(0, RESEND_TEXT_CHARS) },
    };
  }

  /**
   * A command to copy, from a fixed table: the engine's own sign-in or install, for one of the account's machines.
   * Nothing is written and nothing runs; the person pastes it into a terminal themselves.
   */
  private async command(accountId: string, fields: Readonly<Record<string, unknown>>): Promise<GuideCard | null> {
    const { command: which, machineId, engine } = fields;
    if (!(GUIDE_COMMANDS as readonly unknown[]).includes(which) || typeof machineId !== 'string' || !isEngine(engine)) return null;
    let id: string;
    try {
      id = toUuid(machineId);
    } catch {
      return null;
    }
    const runner = await this.prisma.runner.findFirst({ where: { id, ownerId: accountId }, select: { name: true, displayName: true } });
    if (!runner) return null;
    const machine = runner.displayName || runner.name;
    const signIn = (which as GuideCommand) === 'engine-sign-in';
    const command = (signIn ? LOGIN_COMMANDS as Readonly<Record<string, string>> : INSTALL_COMMANDS)[engine];
    if (!command) return null;
    return {
      kind: 'copy-command',
      title: signIn ? `Sign ${ENGINE_CLI_NAMES[engine]} in again on ${machine}` : `Install ${ENGINE_CLI_NAMES[engine]} on ${machine}`,
      command,
      note: `Run it in a terminal on ${machine}. Nothing is changed from here.`,
    };
  }

  /** An Ask's cards, oldest first, as its conversation carries them. */
  async list(askId: string): Promise<GuideActionCard[]> {
    const rows = await this.prisma.ownerRequest.findMany({
      where: { askedByHelpAskId: askId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: ACTION_SELECT,
    });
    return rows.map(actionOf);
  }

  /** One of the caller's cards on one of their Asks, or the 404 of a card that is not there. */
  private async own(ownerId: string, askId: string, actionId: string): Promise<ActionRow> {
    const row = await this.prisma.ownerRequest.findFirst({
      where: { id: actionId, ownerId, askedByHelpAskId: askId },
      select: ACTION_SELECT,
    });
    if (!row) throw new NotFoundException('no such card');
    return row;
  }

  /**
   * POST /api/help/ask/:id/actions/:actionId/approve: the owner's approval, and the only thing that carries a card
   * out. The card is taken PENDING → DONE once, so a second press, or two at once, writes nothing more (409
   * GUIDE_ACTION_NOT_PENDING).
   *
   * A setting is written in the transaction that takes the card, as a session's settings card is
   * (`applySettingsChanges`): when its value is no longer the one the card showed, nothing is written and the card
   * reads `stale`. A message is re-sent through the session's own Retry (`resendRetryMessage`, which sends a failed
   * message at most once however often it is asked), and only while it is still the message the card showed and the
   * person still sees the session. A card about another account than `account`, which the request acts in, is refused
   * and goes on waiting (409 GUIDE_ACTION_OTHER_ACCOUNT), and so is one about a session put in somebody else's charge
   * since (403 NOT_IN_CHARGE).
   */
  async approve(ownerId: string, askId: string, actionId: string, client: string | null, account: WorkReader): Promise<void> {
    const row = await this.own(ownerId, askId, actionId);
    if (row.state !== 'PENDING') throw notPending(row.state);
    const pending = { id: actionId, ownerId, askedByHelpAskId: askId, state: 'PENDING' };
    const decided = (now: Date) => ({ state: 'DONE', resolvedAt: now, resolvedByUserId: ownerId, resolvedClient: client });
    const accountId = viewerFrom(account).ownerId;
    if (row.kind === SETTINGS_CHANGE) {
      if (accountId !== ownerId) throw otherAccount();
      const { changes } = row.payload as unknown as SettingsChangePayload;
      try {
        await withTransactionRetry(this.prisma, async (tx) => {
          const now = new Date();
          const taken = await tx.ownerRequest.updateMany({ where: pending, data: decided(now) });
          if (taken.count !== 1) throw notPending('decided');
          await applySettingsChanges(tx, { ownerId, requestId: actionId, askedBySessionId: null, askedByHelpAskId: askId, changes }, now, client);
        }, loggedRetry(this.logger, 'helpAskActions.approve'));
      } catch (error) {
        const body = error instanceof ConflictException ? (error.getResponse() as { code?: string }) : null;
        if (body?.code !== SETTINGS_STALE) throw error;
        await this.expire(actionId, 'PENDING', 'The setting changed before the card was approved.');
        throw stale('This setting changed since the assistant proposed it. Nothing was written.');
      }
      // Committed off, as the owner's own PATCH does it (users.controller.ts): what runs stops now, its storage kept.
      if (changes.some((change) => change.key === 'sandboxesEnabled' && change.to === false)) await this.sandboxes?.accountTurnedOff(ownerId);
      this.realtime?.publishForUser(ownerId, RunEventType.PREFERENCES_CHANGED, ownerId);
      return;
    }
    const { sessionId, text } = row.payload as unknown as ResendPayload;
    const session = await this.prisma.session.findUnique({ where: { id: sessionId }, select: { ownerId: true } });
    if (session && session.ownerId !== accountId) throw otherAccount();
    const seen = await this.prisma.session.findFirst({ where: { ...seenWhere(account, 'session'), id: sessionId }, select: { id: true } });
    if (seen) await assertInCharge(this.prisma, accountId, ownerId, { sessionId });
    const taken = await this.prisma.ownerRequest.updateMany({ where: pending, data: decided(new Date()) });
    if (taken.count !== 1) throw notPending('decided');
    try {
      if (!seen) throw new NotFoundException('session not found');
      const now = await this.autoRetry?.retryMessage(accountId, sessionId);
      if (!now || now.text.slice(0, RESEND_TEXT_CHARS) !== text) throw new ConflictException('the session moved on');
      await this.autoRetry?.resendRetryMessage(accountId, sessionId);
    } catch (error) {
      this.logger.warn(`re-send card ${actionId} was not carried out: ${(error as Error).message}`);
      await this.expire(actionId, 'DONE', 'The message could not be re-sent.');
      if (!(error instanceof ConflictException) && !(error instanceof NotFoundException)) throw error;
      throw stale('This session is no longer waiting on that message. Nothing was re-sent.');
    }
  }

  /** A card that can no longer be carried out reads `stale` from here on. */
  private async expire(actionId: string, from: 'PENDING' | 'DONE', note: string): Promise<void> {
    await this.prisma.ownerRequest.updateMany({
      where: { id: actionId, state: from, askedByHelpAskId: { not: null } },
      data: { state: 'WITHDRAWN', resolvedAt: new Date(), resolutionNote: note },
    });
  }

  /** POST /api/help/ask/:id/actions/:actionId/dismiss: the owner's no. Nothing is carried out, then or later. */
  async dismiss(ownerId: string, askId: string, actionId: string, client: string | null): Promise<void> {
    const row = await this.own(ownerId, askId, actionId);
    const written = await this.prisma.ownerRequest.updateMany({
      where: { id: actionId, ownerId, askedByHelpAskId: askId, state: 'PENDING' },
      // A declined request says why (`owner_request_declined_reason_chk`); a Dismiss has one reason.
      data: { state: 'DECLINED', resolvedAt: new Date(), resolvedByUserId: ownerId, resolvedClient: client, resolutionNote: 'Dismissed in the assistant.' },
    });
    if (written.count !== 1) throw notPending(row.state);
  }
}
