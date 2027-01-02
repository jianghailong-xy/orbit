import { HttpException, HttpStatus, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, Optional, ServiceUnavailableException, BadRequestException } from '@nestjs/common';
import { CreatorType, Prisma } from '@prisma/client';
import {
  guideObjectLabel, runFailureKind, toUuid,
  uuidToBase62,
  type GuideCard,
  type HelpAskAdminResult,
  type HelpAskConversation,
  type HelpAskList,
  type HelpAskMessage,
  type HelpAskPage,
  type HelpAskRow,
  type HelpAskStatus,
  type HelpAskStuck,
  type UiLanguage,
} from '@orbit/shared';
import { roleCovers } from '../auth/team-role';
import { seenWhere, viewerFrom, type WorkReader } from '../auth/work-visibility';
import { humanErrorBody, withErrorKey } from '../common/human-error';
import { resolveUserUiLanguage, uiTranslator } from '../common/ui-language';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { settingsView } from '../owner-requests/settings-change';
import { FilesService } from '../files/files.service';
import { PrismaService } from '../prisma/prisma.service';
import type { CreateTaskDto } from '../tasks/dto';
import { TasksService } from '../tasks/tasks.service';
import {
  askDeepSeek,
  HELP_ASK_ANSWER_TIMEOUT_MS,
  HelpAskAnswerFailed,
  helpAskCanAnswer,
  helpAskContextPrompt,
  helpAskLibraryPrompt,
} from './help-ask-answer';
import { HelpAskActions } from './help-ask-actions';
import { HelpAskFeedbacks, helpAdminFor } from './help-ask-feedback';
import { HelpAskProbes } from './help-ask-probes';
import { draftText, feedbackTooEarly, proposalRules, splitProposal, type GuideProposal } from './help-ask-proposals';
import { readAccountOverview, readMachines, readQuota, readSessions, readTasks } from './help-ask-reads';
import { questionImages, readConversationImages } from './help-ask-images';
import { helpAskTitle, readGuideOrNull, readHelpAskGuide, readHelpAskPage, readPageOrNull } from './help-ask-marker';
import { fixedFailureAnswer, isFailureOrigin, readGuideFailure } from './help-failure-answer';
import { HelpLibrary } from './help-library';

/**
 * The help center's Ask (docs/mocks/help-center board 02 §1–§4): a conversation answered by the server on its own
 * DeepSeek key, kept in `help_ask_conversation` (migration 1668). The person only sends questions; nothing runs on
 * their machines and nothing is changed.
 *
 * A question is written with the Ask `working`, and answered off the request: the server reads the account (the four
 * reads of help-ask-reads.ts), asks DeepSeek with every article the person may read and the conversation so far, and
 * appends the answer — or the reason there is none — setting the Ask `answered` or `failed`. The clients read the Ask
 * again until it is not working. An answer the process did not live to write reads as failed once
 * HELP_ASK_STALE_MS has passed, and the person can ask again.
 *
 * An answer may propose one action (docs/guide-in-ask-design.md §4.3, help-ask-proposals.ts): the model names a kind
 * and an object, and the server checks both and writes the card onto the answer. A question asked with an access
 * token, or on a session's behalf, gets no card. A card that changes something is carried out only by the owner's
 * approval (help-ask-actions.ts). Machine checks (§4.4, help-ask-probes.ts) reach the model only once the person has
 * read them and pressed Send (`sendCheck`).
 *
 * Asks made before 1668 are sessions (`session.help_ask`); they are not listed here.
 *
 * An Ask is the person's own (`owner_id` is their personal account), whichever account they ask it in: nobody else in a
 * team reads it, because its answer is made from the work that person sees there. Its checks and its cards are kept under
 * the same owner; the machines, sessions and settings they are about are those of the account the request acts in.
 */

/** How many questions Your questions lists. */
export const HELP_ASK_LIST_LIMIT = 100;
/** The longest question, and the most messages an Ask holds (twenty questions and their answers). */
export const HELP_ASK_QUESTION_CHARS = 4_000;
export const HELP_ASK_MAX_MESSAGES = 40;
/** A working Ask not written to for this long lost its answer: the process that was waiting on it ended. */
export const HELP_ASK_STALE_MS = HELP_ASK_ANSWER_TIMEOUT_MS + 30_000;

/** How often the answer being written is saved for the person to read. */
export const HELP_ASK_DRAFT_MS = 300;

const CONVERSATION_SELECT = {
  id: true,
  title: true,
  origin: true,
  page: true,
  messages: true,
  draft: true,
  status: true,
  createdAt: true,
  updatedAt: true,
  sentToAdminAt: true,
  adminTaskId: true,
  admin: { select: { name: true } },
} satisfies Prisma.HelpAskConversationSelect;

type ConversationRow = Prisma.HelpAskConversationGetPayload<{ select: typeof CONVERSATION_SELECT }>;

export function messagesOf(value: Prisma.JsonValue): HelpAskMessage[] {
  return Array.isArray(value) ? (value as unknown as HelpAskMessage[]) : [];
}

/** Where an Ask stands, with a working one the process stopped waiting on read as failed. */
export function statusOf(row: Pick<ConversationRow, 'status' | 'updatedAt'>, now: number): HelpAskStatus {
  if (row.status === 'working' && now - row.updatedAt.getTime() > HELP_ASK_STALE_MS) return 'failed';
  return row.status as HelpAskStatus;
}

function readQuestion(body: unknown): string {
  const content = body !== null && typeof body === 'object' && !Array.isArray(body) ? (body as { content?: unknown }).content : undefined;
  if (typeof content !== 'string' || content.trim() === '') {
    throw new BadRequestException(
      humanErrorBody('content is the question, and it has to say something', 'server.errHelpAskContentEmpty'),
    );
  }
  if (content.length > HELP_ASK_QUESTION_CHARS) {
    throw new BadRequestException(
      humanErrorBody(
        `content must be at most ${HELP_ASK_QUESTION_CHARS} characters`,
        'server.errHelpAskContentTooLong',
        { max: String(HELP_ASK_QUESTION_CHARS) },
      ),
    );
  }
  return content.trim();
}

// The page is optional. A removed chip must leave no object id or failure behind.
function askOrigin(surface: unknown, page: HelpAskPage | null) {
  if (surface !== undefined && surface !== 'drawer' && surface !== 'article' && surface !== 'help-center') {
    throw new BadRequestException(humanErrorBody('Unknown Ask surface.', 'server.errHelpAskSurface'));
  }
  const path = page?.route.split(/[?#]/)[0] ?? '';
  const object = /^\/(?:settings\/)?(machine|session|task|project|workspace)s\/([a-zA-Z0-9_-]+)(?:\/|$)/.exec(path);
  const article = /^\/help\/[^/]+\/([a-z0-9-]+)$/.exec(path);
  const identified = object && object[2] !== 'new';
  return {
    surface: surface ?? (article ? 'article' : page ? 'page' : 'api'),
    objectKind: identified ? object[1] : article ? 'article' : null,
    objectId: identified ? object[2] : article?.[1] ?? null,
    failureKind: page?.errors.find((error) => /^[a-z]+\.[a-z-]+$/.test(error)) ?? null,
  };
}

export const HELP_ASK_PER_HOUR = 30;

function noKey(): ServiceUnavailableException {
  return new ServiceUnavailableException(
    withErrorKey(
      {
        code: 'HELP_ASK_NO_KEY',
        message: 'Ask is not available: this Orbit server has no DeepSeek key. An admin sets DEEPSEEK_API_KEY on the server.',
      },
      'server.errHelpAskNoKey',
    ),
  );
}

@Injectable()
export class HelpAsk {
  private readonly logger = new Logger(HelpAsk.name);
  /** Answers being waited on, for a spec or a shutdown to wait for. */
  private readonly pending = new Set<Promise<void>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly tasks: TasksService,
    private readonly library: HelpLibrary,
    /** Optional so the specs that build an Ask by hand need not build what collects machine checks: it then has none. */
    @Optional() private readonly probes?: HelpAskProbes,
    /** Optional for the same reason: an Ask built without it proposes and lists no action card. */
    @Optional() private readonly actions?: HelpAskActions,
    /** Optional for the same reason: an Ask built without it offers no Send feedback card. */
    @Optional() private readonly feedback?: HelpAskFeedbacks,
    /** Optional for the same reason: an Ask built without it gives the model no images. */
    @Optional() private readonly files?: FilesService,
  ) {}

  // Serialize admission and the question write across replicas. Only user messages consume
  // budget, including failed attempts. A refused write spends nothing. Never wait for the model here.
  private async checkLimit(tx: Prisma.TransactionClient, ownerId: string): Promise<void> {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'help-ask:' + ownerId}, 0))::text`;
    const since = new Date(Date.now() - 3_600_000);
    const [usage] = await tx.$queryRaw<{ count: number }[]>`
      SELECT count(*)::int AS count
        FROM "help_ask_conversation" c, jsonb_array_elements(c.messages) m
       WHERE c.owner_id = ${ownerId}::uuid AND c.updated_at >= ${since}
         AND m->>'role' = 'user' AND m->>'fixed' IS DISTINCT FROM 'true' AND m->>'at' >= ${since.toISOString()}`;
    if (usage.count >= HELP_ASK_PER_HOUR) {
      throw new HttpException(withErrorKey({
        code: 'HELP_ASK_RATE_LIMITED',
        message: `Ask allows ${HELP_ASK_PER_HOUR} questions per account per hour, including follow-ups. Please try again later.`,
      }, 'server.errHelpAskRateLimit', { count: String(HELP_ASK_PER_HOUR) }), HttpStatus.TOO_MANY_REQUESTS);
    }
  }

  /**
   * POST /api/help/ask: `{ content, page? }`. Writes the Ask working, starts its answer, and returns its id.
   * `account` is the account it is asked in, as the person sees it: what the answer is made from. `cards` is false for a
   * question asked with an access token or on a session's behalf: its answer proposes nothing.
   */
  async create(ownerId: string, body: unknown, account: WorkReader = ownerId, cards = true, locale?: UiLanguage): Promise<{ id: string }> {
    const input = body as { surface?: unknown; failure?: unknown; page?: unknown; guide?: unknown } | null;
    const failure = input?.surface === 'failure-card' ? readGuideFailure(input.failure) : null;
    let retryAt: Date | null = null;
    if (failure?.objectKind === 'session' && failure.objectId && !failure.failureKind) {
      let id: string;
      try { id = toUuid(failure.objectId); }
      catch { throw new BadRequestException(humanErrorBody('Invalid session id.', 'server.errHelpAskSessionId')); }
      const session = await this.prisma.session.findFirst({
        where: { ...seenWhere(account, 'session'), id, deletedAt: null }, select: { failureKind: true, error: true, retryAt: true },
      });
      failure.failureKind = session && runFailureKind(session);
      retryAt = session?.retryAt ?? null;
    }
    const language = failure ? locale ?? await resolveUserUiLanguage(this.prisma, ownerId) : locale;
    const content = failure ? uiTranslator(language ?? 'en').t('server.helpAskFailureQuestion', { kind: language === 'zh-Hans' ? guideObjectLabel({ ...failure, objectId: null }, uiTranslator(language).t) : failure.objectKind }) : readQuestion(body);
    const page = failure ? null : readHelpAskPage(input?.page);
    const guide = failure ? null : readHelpAskGuide(input?.guide);
    const origin = failure ? { surface: 'failure-card', ...failure } : askOrigin(input?.surface, page);
    const attachmentIds = failure ? [] : await questionImages(this.prisma, ownerId, body);
    const at = new Date().toISOString();
    const messages: (HelpAskMessage & { fixed?: true })[] = [
      { role: 'user', text: content, at, ...(attachmentIds.length > 0 ? { attachmentIds } : {}), ...(guide ? { guide } : {}), ...(failure ? { fixed: true } : {}), ...(cards ? {} : { noCards: true }) },
    ];
    if (failure) {
      const text = fixedFailureAnswer(this.library, failure.failureKind, retryAt, language);
      messages.push({ role: 'assistant', text, at, classifiedContext: true });
    } else if (!helpAskCanAnswer()) {
      throw noKey();
    }
    const row = await withTransactionRetry(this.prisma, async (tx) => {
      if (!failure) await this.checkLimit(tx, ownerId);
      return tx.helpAskConversation.create({
        data: {
          ownerId,
          origin,
          title: helpAskTitle(content),
          page: page ? (page as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
          messages: messages as unknown as Prisma.InputJsonValue,
          status: failure ? 'answered' : 'working',
        },
        select: { id: true },
      });
    }, loggedRetry(this.logger, 'helpAsk.create'));
    if (!failure) this.answerLater(row.id, ownerId, account, locale);
    return { id: row.id };
  }

  /**
   * POST /api/help/ask/:id/messages: a follow-up. Appended in one statement that also sets the Ask working, and only
   * while it is not already waiting on an answer (or the wait went stale) and has room.
   */
  async followUp(ownerId: string, id: string, body: unknown, account: WorkReader = ownerId, cards = true, locale?: UiLanguage): Promise<HelpAskConversation> {
    const content = readQuestion(body);
    const guide = readHelpAskGuide((body as { guide?: unknown } | null)?.guide);
    if (!helpAskCanAnswer()) throw noKey();
    const attachmentIds = await questionImages(this.prisma, ownerId, body);
    const message: HelpAskMessage = { role: 'user', text: content, at: new Date().toISOString(), ...(attachmentIds.length > 0 ? { attachmentIds } : {}), ...(guide ? { guide } : {}), ...(cards ? {} : { noCards: true }) };
    const written = await withTransactionRetry(this.prisma, async (tx) => {
      await this.checkLimit(tx, ownerId);
      return this.appendQuestion(tx, ownerId, id, message);
    }, loggedRetry(this.logger, 'helpAsk.followUp'));
    if (written === 0) throw await this.notTaken(ownerId, id);
    this.answerLater(id, ownerId, account, locale);
    return this.get(ownerId, id, locale);
  }

  /**
   * POST /api/help/ask/:id/checks/:checkId/send: the person read what their machine collected and sends it to the
   * guide (docs/guide-in-ask-design.md §4.4, §6). The collection becomes SENT and the question that carries it is
   * written in one transaction, so a collection is never sent without being asked about, nor asked about unsent. From
   * here on the model reads it, in this answer and in every follow-up of this Ask.
   */
  async sendCheck(ownerId: string, id: string, checkId: string, account: WorkReader = ownerId, locale?: UiLanguage): Promise<HelpAskConversation> {
    await this.own(ownerId, id);
    const language = locale ?? await resolveUserUiLanguage(this.prisma, ownerId);
    const probes = this.probes;
    if (!probes) throw new NotFoundException(humanErrorBody('no such collection', 'server.errHelpAskCollection'));
    if (!helpAskCanAnswer()) throw noKey();
    await withTransactionRetry(this.prisma, async (tx) => {
      await this.checkLimit(tx, ownerId);
      const machine = await probes.markSent(tx, ownerId, id, checkId);
      const message: HelpAskMessage = { role: 'user', text: uiTranslator(language).t('server.helpAskChecksQuestion', { machine }), at: new Date().toISOString() };
      // Thrown inside the transaction, so the collection stays unsent with the question that was not taken.
      if ((await this.appendQuestion(tx, ownerId, id, message)) === 0) throw await this.notTaken(ownerId, id);
    }, loggedRetry(this.logger, 'helpAsk.sendCheck'));
    this.answerLater(id, ownerId, account, locale);
    return this.get(ownerId, id, locale);
  }

  /**
   * The next question of an Ask, appended in one statement that also sets it working: only while it is not already
   * waiting on an answer (or the wait went stale) and has room. Answers how many rows it wrote, 1 or 0.
   */
  private appendQuestion(tx: Prisma.TransactionClient, ownerId: string, id: string, message: HelpAskMessage): Promise<number> {
    const stale = new Date(Date.now() - HELP_ASK_STALE_MS);
    return tx.$executeRaw`
      UPDATE "help_ask_conversation"
         SET "messages" = "messages" || jsonb_build_array(${JSON.stringify(message)}::jsonb),
             "draft" = NULL,
             "status" = 'working',
             "updated_at" = CURRENT_TIMESTAMP
       WHERE "id" = ${id}::uuid AND "owner_id" = ${ownerId}::uuid
         AND ("status" <> 'working' OR "updated_at" < ${stale})
         AND jsonb_array_length("messages") < ${HELP_ASK_MAX_MESSAGES - 1}`;
  }

  /** Why an Ask took no question: it is not the caller's (404), it is full, or it is still answering the last one. */
  private async notTaken(ownerId: string, id: string): Promise<ConflictException> {
    const row = await this.own(ownerId, id);
    if (messagesOf(row.messages).length >= HELP_ASK_MAX_MESSAGES - 1) {
      return new ConflictException(withErrorKey({ code: 'HELP_ASK_FULL', message: 'This Ask is as long as one can be. Start a new question.' }, 'server.errHelpAskFull'));
    }
    return new ConflictException(withErrorKey({ code: 'HELP_ASK_WORKING', message: 'The last question is still being answered.' }, 'server.errHelpAskWorking'));
  }

  /** GET /api/help/ask/:id: one of the caller's Asks. */
  async get(ownerId: string, id: string, locale?: UiLanguage): Promise<HelpAskConversation> {
    const row = await this.own(ownerId, id);
    const status = statusOf(row, Date.now());
    const messages = messagesOf(row.messages);
    // The wait went stale with the question last: say so where the answer would be.
    if (status === 'failed' && row.status === 'working') {
      const language = locale ?? (await resolveUserUiLanguage(this.prisma, ownerId));
      messages.push({ role: 'assistant', text: '', at: row.updatedAt.toISOString(), error: uiTranslator(language).t('server.helpAskStaleError') });
    }
    return {
      id: row.id,
      title: row.title,
      ...(isFailureOrigin(row.origin) ? { failure: readGuideFailure(row.origin) } : {}),
      page: readPageOrNull(row.page),
      status,
      messages,
      ...(status === 'working' && row.draft ? { draft: row.draft } : {}),
      createdAt: row.createdAt.toISOString(),
      checks: (await this.probes?.list(row.id)) ?? [],
      actions: (await this.actions?.list(row.id)) ?? [],
      feedback: (await this.feedback?.list(ownerId, row.id, messages)) ?? [],
      replies: (await this.feedback?.listReplies(ownerId, messages)) ?? [],
    };
  }

  /** GET /api/help/ask/conversations (board 02 ④): the person's Asks, newest first. */
  async list(ownerId: string, locale?: UiLanguage): Promise<HelpAskList> {
    const rows = await this.prisma.helpAskConversation.findMany({
      where: { ownerId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: HELP_ASK_LIST_LIMIT,
      select: CONVERSATION_SELECT,
    });
    const now = Date.now();
    const language = locale ?? await resolveUserUiLanguage(this.prisma, ownerId);
    return {
      questions: rows.map((row): HelpAskRow => {
        const status = statusOf(row, now);
        return {
          id: row.id,
          title: row.title,
          origin: isFailureOrigin(row.origin) ? guideObjectLabel(readGuideFailure(row.origin), uiTranslator(language).t) : readPageOrNull(row.page)?.label ?? null,
          // Sent to an admin, it is with them — unless a follow-up is being answered right now.
          outcome: row.sentToAdminAt && status !== 'working' ? 'with-admin' : status,
          sentTo: row.sentToAdminAt ? row.admin?.name ?? null : null,
          createdAt: row.createdAt.toISOString(),
        };
      }),
    };
  }

  /** Waits for every answer started so far. */
  async settled(): Promise<void> {
    while (this.pending.size > 0) await Promise.allSettled([...this.pending]);
  }

  private answerLater(id: string, ownerId: string, account: WorkReader, locale?: UiLanguage): void {
    const run = this.answer(id, ownerId, account, locale).catch((error: unknown) => {
      this.logger.error(`Ask ${id}: the answer could not be written: ${(error as Error).message}`);
    });
    this.pending.add(run);
    void run.finally(() => this.pending.delete(run));
  }

  /** Answer the Ask's last question, and append the answer or why there is none. */
  private async answer(id: string, ownerId: string, account: WorkReader, locale?: UiLanguage): Promise<void> {
    const [row, user, language] = await Promise.all([
      this.prisma.helpAskConversation.findFirst({ where: { id, ownerId }, select: { page: true, messages: true, origin: true } }),
      this.prisma.user.findUnique({ where: { id: ownerId }, select: { role: true, preferences: true } }),
      locale ? Promise.resolve(locale) : resolveUserUiLanguage(this.prisma, ownerId),
    ]);
    if (!row) return;
    let reply: HelpAskMessage;
    const draft = this.draftWriter(id);
    try {
      const admin = user?.role === 'ADMIN';
      const articles = this.library
        .index(admin, language)
        .articles.map((meta) => this.library.article(meta.slug, admin, language))
        .filter((a): a is NonNullable<typeof a> => a !== null);
      const ask = { ownerId: viewerFrom(account).ownerId, requestedById: ownerId };
      // The question being answered says whether its answer may carry a card (Q3: never for an access token).
      const asked = messagesOf(row.messages).filter((m) => m.role === 'user').pop();
      const cards = !asked?.noCards;
      const [machines, sessions, tasks, quota, checks, feedback] = await Promise.all([
        readMachines(this.prisma, ask),
        readSessions(this.prisma, account),
        readTasks(this.prisma, account),
        readQuota(this.prisma, ask),
        this.probes?.sent(id) ?? [],
        // Not for an access token or a session: one that may only ask may not read these cards.
        cards ? this.feedback?.reported(ownerId) : undefined,
      ]);
      const overview = await readAccountOverview(this.prisma, ask, machines.machines);
      const rawGuide = readGuideOrNull(asked?.guide);
      const activeGuide = rawGuide?.flow === 'team'
        ? overview.account.kind === 'TEAM' && overview.account.role && roleCovers(overview.account.role, 'ADMIN')
          ? rawGuide
          : null
        : rawGuide?.flow === 'personal'
          ? overview.account.kind === 'PERSONAL'
            ? rawGuide
            : null
          : null;
      // The settings are the person's own account's: asked in a team, there is none a card could change.
      const settings = ask.ownerId === ownerId
        ? settingsView((user?.preferences ?? {}) as Record<string, unknown>).map(({ key, title, value }) => ({ key, title, value }))
        : [];
      const earlier = messagesOf(row.messages);
      const offered = cards ? (await this.feedback?.list(ownerId, id, earlier)) ?? [] : [];
      const replies = cards ? (await this.feedback?.listReplies(ownerId, earlier)) ?? [] : [];
      const receiver = cards && !!this.feedback && (await helpAdminFor(this.prisma, ownerId)) !== null;
      const answered = await askDeepSeek({
        library: helpAskLibraryPrompt(articles, language),
        context: helpAskContextPrompt({
          account: {
            ...(isFailureOrigin(row.origin) ? { failedObject: readGuideFailure(row.origin) } : {}),
            account: overview.account,
            modelConnected: overview.modelConnected,
            ...('orbitModel' in overview ? { orbitModel: overview.orbitModel } : {}),
            workspaces: overview.workspaces,
            machines: machines.machines,
            sessions: sessions.sessions,
            tasks: tasks.tasks,
            quota: quota.machines,
          },
          page: readPageOrNull(row.page),
          guide: activeGuide,
          now: new Date(),
          checks,
          feedback,
          ...(cards ? { proposals: proposalRules(settings, {
            feedback: offered.map(({ feedback, title, state }) => ({ feedback, title, sent: state === 'sent' })),
            replies: replies.map(({ note, state }) => ({ note, sent: state === 'sent' })),
            receiver,
            // After this answer, a question is taken while appendQuestion finds room for it and its own answer.
            questionsLeft: Math.max(0, Math.floor((HELP_ASK_MAX_MESSAGES - 1 - earlier.length) / 2)),
          }) } : {}),
        }),
        messages: earlier,
        ...(this.files ? { images: await readConversationImages(this.files, ownerId, earlier) } : {}),
        language,
      }, process.env, draft.write);
      // A proposal line is taken out of every answer; it becomes a card only where cards are allowed.
      const { text: said, proposal, brokenFeedback, brokenReply } = splitProposal(answered);
      // A card offered beside the question it still needs answered waits for the answer.
      const early = !!proposal && feedbackTooEarly(proposal, said, earlier.filter((m) => m.role === 'assistant').map((m) => m.text));
      const card = cards && proposal && !early ? await this.cardFor(ownerId, id, proposal, language, account) : null;
      // The person answered questions for a report: one that could not be drafted says so.
      const lost = cards && !card && !early && (brokenFeedback || proposal?.kind === 'send-feedback');
      const lostReply = cards && !card && (brokenReply || proposal?.kind === 'reply-feedback');
      const text = lost || lostReply
        ? `${said}\n\n${uiTranslator(language).t(lostReply ? 'server.helpAskReplyDraftFailed' : 'server.helpAskFeedbackDraftFailed')}`.trim()
        : said;
      reply = { role: 'assistant', text, classifiedContext: true, at: new Date().toISOString(), ...(card ? { card } : {}) };
    } catch (error) {
      if (!(error instanceof HelpAskAnswerFailed)) this.logger.error(`Ask ${id}: ${(error as Error).message}`);
      const words = error instanceof HelpAskAnswerFailed ? error.message : uiTranslator(language).t('server.helpAskGenericFailed');
      reply = { role: 'assistant', text: '', at: new Date().toISOString(), error: words };
    }
    await draft.stop();
    await this.prisma.$executeRaw`
      UPDATE "help_ask_conversation"
         SET "messages" = "messages" || jsonb_build_array(${JSON.stringify(reply)}::jsonb),
             "draft" = NULL,
             "status" = ${reply.error ? 'failed' : 'answered'},
             "updated_at" = CURRENT_TIMESTAMP
       WHERE "id" = ${id}::uuid AND "status" = 'working'`;
  }

  /**
   * Saves an answer as it is written, at most once every HELP_ASK_DRAFT_MS and one save at a time. A save that fails is
   * left to the next one: the whole answer is written either way. After `stop`, none is running and none will start.
   */
  private draftWriter(id: string): { write: (answer: string) => void; stop: () => Promise<void> } {
    let latest = '';
    let saved = '';
    let timer: NodeJS.Timeout | null = null;
    let stopped = false;
    let saving: Promise<void> = Promise.resolve();
    const save = async () => {
      const text = draftText(latest);
      if (text !== saved) {
        saved = text;
        await this.saveDraft(id, text).catch((error: unknown) => {
          this.logger.warn(`Ask ${id}: its draft could not be saved: ${(error as Error).message}`);
        });
      }
      timer = null;
      if (!stopped && draftText(latest) !== saved) schedule();
    };
    const schedule = () => {
      timer = setTimeout(() => { saving = save(); }, HELP_ASK_DRAFT_MS);
    };
    return {
      write: (answer) => {
        latest = answer;
        if (!timer && !stopped) schedule();
      },
      stop: async () => {
        stopped = true;
        if (timer) clearTimeout(timer);
        await saving;
      },
    };
  }

  /** The answer so far. `updated_at` stays: it is when the wait for this answer began (HELP_ASK_STALE_MS). */
  private async saveDraft(id: string, text: string): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE "help_ask_conversation" SET "draft" = ${text}
       WHERE "id" = ${id}::uuid AND "status" = 'working'`;
  }

  /**
   * The card a proposal becomes, written by the server from the object it names, or null when the object is not the
   * person's or the action does not apply: the answer then stands without a card. A failure here never costs the answer.
   */
  private async cardFor(ownerId: string, askId: string, proposal: GuideProposal, language: UiLanguage, account: WorkReader): Promise<GuideCard | null> {
    try {
      if (proposal.kind === 'check-machine') {
        const offer = typeof proposal.fields.machineId === 'string' ? await this.probes?.offer(viewerFrom(account).ownerId, proposal.fields.machineId) : null;
        return offer ? { kind: 'check-machine', offer } : null;
      }
      if (proposal.kind === 'send-feedback') return (await this.feedback?.offer(ownerId, proposal.fields, language)) ?? null;
      if (proposal.kind === 'reply-feedback') return (await this.feedback?.offerReply(ownerId, proposal.fields)) ?? null;
      return (await this.actions?.propose(ownerId, askId, proposal, account)) ?? null;
    } catch (error) {
      this.logger.warn(`a ${proposal.kind} proposal made no card: ${(error as Error).message}`);
      return null;
    }
  }

  // ── Still stuck (board 02 ② right frame, side note 5) ─────────────────────────────────────────────────────────

  /** One of the caller's Asks, or the 404 of an Ask that is not there. */
  private async own(ownerId: string, id: string): Promise<ConversationRow> {
    const row = await this.prisma.helpAskConversation.findFirst({ where: { id, ownerId }, select: CONVERSATION_SELECT });
    if (!row) throw new NotFoundException(humanErrorBody('no such question', 'server.errHelpAskNotFound'));
    return row;
  }

  /**
   * The admin Ask your admin sends to: the instance's longest-standing enabled administrator other than the caller —
   * none when the caller is an administrator (they are who a question goes to), or when there is no other.
   */
  private async adminFor(ownerId: string): Promise<{ id: string; name: string } | null> {
    const admin = await helpAdminFor(this.prisma, ownerId);
    return admin && !admin.self ? { id: admin.id, name: admin.name } : null;
  }

  /** Count choices, never reads of the Still stuck panel. Leave updated_at (the answer clock) alone. */
  async recordStuck(ownerId: string, id: string, choice: 'retry' | 'admin'): Promise<void> {
    const written = await this.prisma.$executeRaw`
      UPDATE help_ask_conversation
         SET stuck_retry = stuck_retry + (${choice} = 'retry')::int,
             stuck_admin = stuck_admin + (${choice} = 'admin')::int
       WHERE id = ${id}::uuid AND owner_id = ${ownerId}::uuid`;
    if (!written) throw new NotFoundException(humanErrorBody('no such question', 'server.errHelpAskNotFound'));
  }

  /** GET /api/help/ask/:id/stuck: who Ask your admin sends to, and whether it was sent. */
  async stuck(ownerId: string, id: string): Promise<HelpAskStuck> {
    const [row, admin] = await Promise.all([
      this.own(ownerId, id),
      this.adminFor(ownerId),
    ]);
    return {
      admin: admin ? { name: admin.name } : null,
      sentToAdmin: row.sentToAdminAt ? { adminName: row.admin?.name ?? 'your admin', at: row.sentToAdminAt.toISOString() } : null,
    };
  }

  /**
   * POST /api/help/ask/:id/admin: Still stuck → Ask your admin. An ordinary task in the admin's own task list — theirs,
   * in no workspace, held until they start it — carrying the conversation and a link to the Ask; made through
   * TasksService.create, so it is announced to the admin as every new task is. Once per Ask: asked again, it answers
   * with the task already sent. Refused to an administrator, and when the instance has no other.
   */
  async askAdmin(ownerId: string, id: string): Promise<HelpAskAdminResult> {
    await this.recordStuck(ownerId, id, 'admin');
    const row = await this.own(ownerId, id);
    if (row.sentToAdminAt) {
      return { taskId: row.adminTaskId ?? '', adminName: row.admin?.name ?? 'your admin', at: row.sentToAdminAt.toISOString() };
    }
    const admin = await this.adminFor(ownerId);
    if (!admin) {
      throw new ForbiddenException(
        withErrorKey(
          {
            code: 'HELP_ASK_NO_ADMIN',
            message: 'There is no other admin on this Orbit to send the question to.',
          },
          'server.errHelpAskNoAdmin',
        ),
      );
    }
    const asker = await this.prisma.user.findUniqueOrThrow({ where: { id: ownerId }, select: { name: true, email: true } });
    const dto = {
      title: helpAskTitle(`Help: ${row.title}`),
      description: adminTaskDescription({
        asker,
        link: `${publicOrigin()}/help/questions/${uuidToBase62(row.id)}`,
        exchanges: exchangesOf(messagesOf(row.messages)),
      }),
      completionCriterion: 'OWNER_CONFIRMED',
      acceptanceCriteria: `${asker.name} has an answer, or knows what to do next.`,
      autoRunWhenReady: false,
      idempotencyKey: `help-ask-admin:${row.id}`,
    } as CreateTaskDto;
    const task = (await this.tasks.create(admin.id, dto, { type: CreatorType.USER, id: ownerId })) as { id: string };
    // Once: a second press that raced this one finds the Ask already sent and writes nothing.
    await this.prisma.helpAskConversation.updateMany({
      where: { id: row.id, ownerId, sentToAdminAt: null },
      data: { adminId: admin.id, adminTaskId: task.id, sentToAdminAt: new Date() },
    });
    const sent = await this.own(ownerId, id);
    return { taskId: sent.adminTaskId ?? '', adminName: sent.admin?.name ?? admin.name, at: (sent.sentToAdminAt ?? new Date()).toISOString() };
  }
}

/** How many exchanges, and how many characters of each, an admin's task carries. */
const ADMIN_EXCHANGES = 20;
const ADMIN_ANSWER_CHARS = 8_000;

/** The conversation as question-and-answer pairs, the newest ADMIN_EXCHANGES of them. */
export function exchangesOf(messages: readonly HelpAskMessage[]): { question: string; answer: string }[] {
  const out: { question: string; answer: string }[] = [];
  for (const m of messages) {
    if (m.role === 'user') out.push({ question: m.text, answer: '' });
    else if (out.length > 0 && !m.error) out[out.length - 1].answer = m.text.slice(0, ADMIN_ANSWER_CHARS);
  }
  return out.slice(-ADMIN_EXCHANGES);
}

/** The admin's task, in their words: who is stuck, where the Ask is, and the conversation. */
export function adminTaskDescription(input: {
  asker: { name: string; email: string };
  link: string;
  exchanges: { question: string; answer: string }[];
}): string {
  const lines = [
    `${input.asker.name} (${input.asker.email}) asked Orbit's help, is still stuck, and sent you the conversation.`,
    '',
    `Ask: ${input.link} (it opens in ${input.asker.name}'s account)`,
  ];
  input.exchanges.forEach((ex, i) => {
    const n = input.exchanges.length > 1 ? ` ${i + 1}` : '';
    lines.push('', `## Question${n}`, '', ex.question, '', `## Answer${n}`, '', ex.answer || '(no answer)');
  });
  return lines.join('\n');
}

function publicOrigin(): string {
  return (process.env.PUBLIC_ORIGIN?.trim() || 'http://localhost:2086').replace(/\/+$/u, '');
}
