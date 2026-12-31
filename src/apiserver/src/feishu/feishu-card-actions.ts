import { ForbiddenException, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { FeishuTransport } from '../push/feishu-transport';
import { hiddenWork } from '../auth/work-visibility';
import { PrismaService } from '../prisma/prisma.service';
import { SessionsService } from '../sessions/sessions.service';
import type { QuestionAnswers, UiLanguage } from '@orbit/shared';
import { uiTranslator } from '../common/ui-language';
import { approvalClass, FEISHU_CARD_ACTIONS, parseQuestionField, questionsOf, type FeishuCard } from './cards/feishu-cards';
import { resolveFeishuLocale } from './feishu-locale';
import { FeishuOutbound } from './feishu-outbound';
import { feishuMemberOf, feishuViewerOf } from './feishu-member';
import { classify, FeishuRouter, type FeishuActor, type InboundEvent } from './feishu-router';

/** What a click is answered with in Feishu (§7.4), localized for `locale`. */
export function feishuCardReplies(locale: UiLanguage = 'en') {
  const { t } = uiTranslator(locale);
  return {
    allowed: t('server.feishuCardAllowed'),
    denied: t('server.feishuCardDenied'),
    /** The owner's answers to the agent's question went to it (§7.2). */
    answered: t('server.feishuCardAnswered'),
    /** A submitted question form that leaves a question with neither a pick nor typed text. */
    incomplete: t('server.feishuCardIncomplete'),
    /** Answering a question needs the question on the card, which only FULL draws (§6.4, §7.2). */
    questionHidden: t('server.feishuCardQuestionHidden'),
    /** The approval was answered elsewhere, its turn ended, or it is no longer there (§7.4). */
    stale: t('server.feishuCardStale'),
    /** `approvalsInFeishu` is off (§7.2): the card is answered in Orbit. */
    off: t('server.feishuCardOff'),
    /** "Always allow" widens a standing grant, which stays in the app (§7.2, decision 1). */
    remember: t('server.feishuCardRemember'),
    /** In a team, a click on a card sent to another member (docs/team-design.md §8.2): forwarded, or in a group. */
    notYours: 'This card was sent to someone else, so it was not answered.',
    /** In a team, a click by the member the card was sent to, once it waits for another (docs/team-design.md §5). */
    handedOver: 'Someone else is in charge of this now, so it was not answered.',
    /** Anything else on a card: Orbit's own confirmation cards, owner items (§7.2). */
    openInOrbit: t('server.feishuCardOpenInOrbit'),
  };
}

/** A card callback's synchronous answer, as Feishu takes it: a toast, and the card to draw in place of the clicked one. */
export interface FeishuCardAnswer {
  toast: { type: 'success' | 'info' | 'warning' | 'error'; content: string };
  card?: { type: 'raw'; data: FeishuCard };
}

/** How long after a click its update token may still be used (§7.1: 30 minutes). */
const DELAYED_UPDATE_WINDOW_MS = 30 * 60_000;

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

/** A click as the handler reads it: the button's value, any form values, and the callback's update token. */
export function clickOf(payload: unknown): { value: Json; formValue: Json; token?: string } {
  const event = obj(obj(payload).event);
  const action = obj(event.action);
  return { value: obj(action.value), formValue: obj(action.form_value), token: str(event.token) };
}

/**
 * The answers a submitted question form gives, in the web app's shape (`QuestionAnswers`: question text → the labels
 * chosen), read against the approval's own input: each option's value on the card is its place in the agent's list,
 * so the labels are the agent's own and a value that names no option is no answer. As in the web app's form, a typed
 * answer joins a multi-select question's picks, and on a single-select question takes the place of the pick (the
 * web form lets only one of them stand; a card cannot tell which came last, so the one typed by hand wins). Null when
 * a question is left with neither, or the input holds no question: nothing is sent.
 */
export function answersFromForm(input: unknown, formValue: Record<string, unknown>): QuestionAnswers | null {
  const questions = questionsOf(input);
  if (questions.length === 0) return null;
  const picked = new Map<number, string[]>();
  const typed = new Map<number, string>();
  for (const [name, value] of Object.entries(formValue)) {
    const field = parseQuestionField(name);
    if (!field) continue;
    if (field.other) {
      if (typeof value === 'string' && value.trim() !== '') typed.set(field.question, value.trim());
      continue;
    }
    const values = Array.isArray(value) ? value : [value];
    picked.set(field.question, values.filter((v): v is string => typeof v === 'string'));
  }
  const answers: QuestionAnswers = {};
  for (const [index, q] of questions.entries()) {
    const labels: string[] = [];
    for (const v of picked.get(index) ?? []) {
      const label = /^\d+$/.test(v) ? q.options[Number(v)]?.label : undefined;
      if (label !== undefined && !labels.includes(label)) labels.push(label);
    }
    const own = typed.get(index);
    const chosen = own === undefined ? labels : q.multiSelect ? [...labels, own] : [own];
    if (chosen.length === 0) return null;
    answers[q.question] = chosen;
  }
  return answers;
}

/** Whether a click asks for more than a plain allow or deny: any trace of "always allow" in what it sends. */
function asksToRemember(click: { value: Json; formValue: Json }): boolean {
  return ['rememberRules', 'rememberRule', 'remember'].some((key) => key in click.value || key in click.formValue);
}

/**
 * The owner's clicks on alert cards (docs/feishu-bot-design.md §7.2, §7.4; decision 1). FeishuRouter has already
 * checked that the clicker is the app's owner, or in a team a member of it, who is then the actor; this answers Allow once and Deny on a tool-permission approval, and the
 * answer form of the agent's question (AskUserQuestion, F2-2), with `SessionsService.decideApproval`, acting as the
 * app's account with the FEISHU credential (who clicked, on which card), and nothing else:
 *
 *   - in a team, a card that was not sent to the member clicking it: refused, nothing written;
 *   - `approvalsInFeishu` off: refused, nothing written; the card is answered in Orbit;
 *   - a click that carries "always allow" (`rememberRules`): refused, nothing written — a standing grant stays in the app;
 *   - Orbit's own confirmation cards and owner items: no button for them is drawn (cards/feishu-cards.ts), and a click
 *     naming one is refused all the same; Allow once or Deny naming a question, or the form naming a tool, likewise;
 *   - the question's form outside FULL (the default card does not show the question, §6.4): refused, nothing written;
 *     a form leaving a question unanswered: refused, nothing written. Otherwise its answers (`answersFromForm`, the
 *     web app's `QuestionAnswers`) go with an allow, as the web app's question form sends them;
 *   - an approval answered elsewhere, whose turn ended, or that is not this account's: `Already answered in Orbit.`,
 *     and the card is drawn as it stands — the same answer whether the approval exists or not;
 *   - in a team, a session the member no longer sees: the same words, and the card is drawn closed with nothing of the
 *     session on it;
 *   - otherwise the decision, exactly what the web app's decision route writes, recorded as FEISHU with the clicker's
 *     open_id and the card's message_id; the toast says what was decided and the card is drawn in place.
 *
 * The card is answered synchronously (FeishuTransport.answerCard); a click whose answer is not ready within Feishu's
 * budget is answered `Working…` by the inbox, and the card follows through the callback's update token (`deliverLate`).
 * The same event handled twice decides once: `decideApproval` applies only to a still-PENDING row, and the second
 * handling finds its own decision and answers as the first did.
 */
@Injectable()
export class FeishuCardActions implements OnModuleInit {
  private readonly logger = new Logger(FeishuCardActions.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly router: FeishuRouter,
    private readonly sessions: SessionsService,
    private readonly transport: FeishuTransport,
    private readonly outbound: FeishuOutbound,
  ) {}

  onModuleInit(): void {
    this.router.useCardActions(this);
  }

  /** The owner's click on a card, answered. */
  async answer(event: InboundEvent, actor: FeishuActor, locale?: UiLanguage): Promise<FeishuCardAnswer> {
    const click = clickOf(event.payload);
    const action = str(click.value.action);
    const approvalId = str(click.value.approvalId);
    const messageId = actor.credential.messageId;
    const app = await this.prisma.feishuApp.findUnique({
      where: { appId: event.appId },
      select: { approvalsInFeishu: true, messageDetail: true, platform: true },
    });
    const resolvedLocale = locale ?? (await resolveFeishuLocale(this.prisma, actor.actorId, app?.platform));
    const replies = feishuCardReplies(resolvedLocale);
    if (asksToRemember(click)) {
      this.logger.log(`feishu event ${event.eventId} of app ${event.appId}: a click asking to always allow, refused`);
      return { toast: { type: 'error', content: replies.remember } };
    }
    const answering = action === FEISHU_CARD_ACTIONS.answer;
    if ((action !== FEISHU_CARD_ACTIONS.allow && action !== FEISHU_CARD_ACTIONS.deny && !answering) || !approvalId) {
      return { toast: { type: 'info', content: replies.openInOrbit } };
    }
    if (!app?.approvalsInFeishu) return { toast: { type: 'info', content: replies.off } };
    if (actor.actorId !== actor.ownerId) {
      const sent = await this.prisma.feishuMessage.count({
        where: { appId: event.appId, ownerId: actor.ownerId, messageId: messageId ?? '', receiveId: actor.credential.openId },
      });
      if (sent === 0) return { toast: { type: 'error', content: replies.notYours } };
    }
    // The question is on the card only in FULL (§6.4), so only there is it answered on the card (§7.2).
    if (answering && app.messageDetail !== 'FULL') return { toast: { type: 'info', content: replies.questionHidden } };

    // Only this account's approval: another account's is answered exactly as one that does not exist.
    const approval = await this.prisma.approval.findFirst({
      where: { id: approvalId, session: { ownerId: actor.ownerId } },
      select: { id: true, sessionId: true, toolName: true, input: true },
    });
    // In a team, so is one whose session the member no longer sees, and its card is drawn with nothing of the session on it.
    if (approval && (await hiddenWork(this.prisma, feishuViewerOf(actor), [approval.sessionId])).size > 0) {
      const target = messageId ? await this.transport.target(actor.ownerId, actor.actorId) : null;
      const card = target && messageId ? await this.transport.withholdCard(target, messageId) : null;
      return { toast: { type: 'info', content: replies.stale }, ...(card ? { card: { type: 'raw', data: card } } : {}) };
    }
    // Allow once and Deny answer a tool permission; the form answers the agent's question; nothing answers the rest.
    if (approval && approvalClass(approval.toolName) !== (answering ? 'question' : 'tool')) {
      return { toast: { type: 'info', content: replies.openInOrbit } };
    }
    const answers = answering && approval ? answersFromForm(approval.input, click.formValue) : null;
    if (answering && approval && !answers) return { toast: { type: 'error', content: replies.incomplete } };
    const behavior = answering || action === FEISHU_CARD_ACTIONS.allow ? 'allow' : 'deny';
    let decided = false;
    if (approval) {
      const answerable = await this.sessions.listApprovals(actor.ownerId, approval.sessionId, 'PENDING');
      if (answerable.some((a) => a.id === approval.id)) {
        try {
          await this.sessions.decideApproval(
            actor.ownerId, approval.sessionId, approval.id, answers ? { behavior, answers } : { behavior }, actor.credential, actor.actorId,
          );
        } catch (error) {
          if (!(error instanceof ForbiddenException)) throw error;
          return { toast: { type: 'error', content: replies.handedOver } };
        }
      }
      // Whether the decision on the row is this click's: it landed now, or when this same event was handled before.
      const row = await this.prisma.approval.findUnique({
        where: { id: approval.id },
        select: { status: true, decidedCredentialKind: true, decidedFeishuOpenId: true, decidedFeishuMessageId: true },
      });
      decided = row?.status === (behavior === 'allow' ? 'ALLOWED' : 'DENIED')
        && row.decidedCredentialKind === 'FEISHU'
        && row.decidedFeishuOpenId === actor.credential.openId
        && row.decidedFeishuMessageId === (messageId ?? null);
    }
    const what = answering ? 'answer' : behavior;
    this.logger.log(
      `feishu event ${event.eventId} of app ${event.appId}: the owner's ${what} ${decided ? 'was recorded' : 'found the approval already answered'}`,
    );
    const done = answering ? replies.answered : behavior === 'allow' ? replies.allowed : replies.denied;
    const toast: FeishuCardAnswer['toast'] = decided
      ? { type: 'success', content: done }
      : { type: 'info', content: replies.stale };
    const card = messageId ? await this.drawCard(actor, messageId, approval?.sessionId ?? null) : null;
    return card ? { toast, card: { type: 'raw', data: card } } : { toast };
  }

  /** The clicked card as it stands now: what is still pending on it, or its outcome. Null when it is not ours to draw. */
  private async drawCard({ ownerId, actorId }: FeishuActor, messageId: string, sessionId: string | null): Promise<FeishuCard | null> {
    const target = await this.transport.target(ownerId, actorId);
    if (!target) return null;
    const row = await this.prisma.feishuMessage.findFirst({
      where: { appId: target.appId, ownerId, messageId, kind: 'approval' },
      select: { sessionId: true },
    });
    const of = row?.sessionId ?? sessionId;
    const answerable = of ? await this.sessions.listApprovals(ownerId, of, 'PENDING').catch(() => []) : [];
    const drawn = await this.transport.answerCard(target, messageId, new Set(answerable.map((a) => a.id)));
    return drawn?.card ?? null;
  }

  /**
   * A click's answer that came after the inbox had answered `Working…` (§7.1): its card goes to Feishu with the
   * callback's update token, once, within the token's 30 minutes. The toast cannot follow; the card says it all.
   */
  async deliverLate(event: InboundEvent, answer: unknown, clickedAt: number): Promise<void> {
    const card = (answer as FeishuCardAnswer | undefined)?.card?.data;
    const { token } = clickOf(event.payload);
    if (!card || !token || Date.now() - clickedAt > DELAYED_UPDATE_WINDOW_MS) return;
    const app = await this.prisma.feishuApp.findUnique({ where: { appId: event.appId }, select: { ownerId: true, appId: true } });
    const member = app ? await feishuMemberOf(this.prisma, app, classify(event.eventType, event.payload).openId) : null;
    const target = app ? await this.transport.target(app.ownerId, member?.userId) : null;
    if (!target) return;
    const result = await this.outbound.delayedUpdateCard(target.credentials, token, card);
    if (!result.ok) {
      this.logger.warn(`feishu event ${event.eventId} of app ${event.appId}: the late card was not taken (code ${result.feishuCode ?? result.status})`);
    }
  }
}
