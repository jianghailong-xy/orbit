import { ConflictException, HttpException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  toUuid,
  WIKI_CHAT_RULES,
  WIKI_LIMITS,
  wikiChatDraftUndoable,
  type WikiChatDraftKind,
  type WikiChatDraftOpOutcome,
  type WikiChatDraftState,
  type WikiChatDraftToolAnswer,
  type WikiChatDraftView,
  type WikiChatProposeAnswer,
  type WikiChatRewriteHeld,
  type WikiChatSectionRef,
  type WikiEntryChanges,
  type WikiFieldError,
  type WikiOpOutcome,
  type WikiRefusal,
  type WikiRefusalCode,
  type WikiSimilar,
  type WikiTrust,
} from '@orbit/shared';
import { assertInCharge } from '../auth/work-decisions';
import type { WorkReader } from '../auth/work-visibility';
import { sha256 } from '../common/crypto.util';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeService } from '../realtime/realtime.service';
import {
  chatDraftRewrites,
  chatWaitingOfSpaces,
  confirmedPlanOf,
  DRAFT_SELECT,
  draftFacts,
  draftRewrites,
  draftStateOf,
  draftViews,
  planCardSectionViews,
  pressedSections,
  sectionViews,
  storedOps,
  storedPlanChange,
  storedSections,
  type DraftRow,
  type StoredDraftOp,
} from './wiki-chat-cards';
import { WikiDocs } from './wiki-docs';
import { followWikiDocsPress, wikiDocsFollowDayStart, wikiDocsFollowFactsOf } from './wiki-docs-follow';
import { wikiPlanCardBase, wikiPlanCardChangeKept, wikiPlanCardChangeOf, wikiPlanCardSections, WikiPlans } from './wiki-plan';
import { assertWikiSpaceInUse } from './wiki-trash';
import { WikiRefusalError, WikiService, type CheckedChatOps, type WikiPrincipal, type WikiProposeInput } from './wiki.service';

/**
 * A wiki chat's cards and the owner's presses (contracts/wiki.contract.json `chat.drafts`, `chat.presses`,
 * `agentSurface.chat`; docs/wiki-contract.md §11 and §28.5–§28.6; design docs/wiki-chat-design.md §7).
 *
 * THE AGENT DRAFTS, THE OWNER WRITES. In a chat (`session.wiki_chat_space_id` set), `wiki_propose` and the `corrects` of a
 * `wiki_note` make a card instead of a changeset — every op checked as ever (`WikiService.draftChatOps`) and nothing of
 * the wiki written — and `wiki_draft` makes a rewrite card. A card is a row of its own (`wiki_chat_draft`): it takes no
 * place in Review, its quotas or the queue, and no review mode touches it.
 *
 * THE PRESSES ARE THE OWNER'S DOOR'S ALONE. Every route here refuses a request with a session header
 * WIKI_OWNER_CHANNEL_ONLY before it reads anything, whatever the session, and takes only the owner's interactive
 * credential for a write (the controller's guard). Apply accepts a card's ops as Review's Accept does, confirmed — a
 * principle the owner's — with no verification, in one transaction with the card's Rewrites queued (`docs_follow`); Undo
 * takes it back through revert's own writes and restores the sections its rewrite wrote. A plan card's press is the
 * plan's own edit, confirmation and build in one go (`WikiPlans.applyCardChangeIn`), all or nothing (C12), however many
 * documents it changes; its Undo puts the version it was drafted on back as a new confirmed one and restores the sections
 * the press's builds wrote (`WikiPlans.undoCardChangeIn`, `undoPlanRebuild`; C17).
 *
 * LOCKS, in one order everywhere: the card's row FOR UPDATE first; then the entries a press writes (`WikiService`); then
 * the documents (`followWikiDocsPress`, `WikiDocs.restoreIn`); then the space's row and its follow job — or, for a plan
 * card, its plan versions. A follow job's write takes the cards that asked for a section FOR SHARE before its entries and
 * documents (`WikiDocs.store`); a plan card's press asks for no follow job, so no follow job holds its card. A plan card's
 * Undo takes the space row and its plan versions before the documents it restores — a restore writes into the version it
 * has just confirmed — and every document write holds its plan version FOR SHARE before the document (`WikiDocs.store`),
 * so a build of the version the Undo supersedes either writes before the Undo reads what to restore, or writes nothing.
 * The one cycle this leaves — an entry press holding an entry the Undo's restore reads — is a deadlock PostgreSQL breaks,
 * and the press that loses it is tried again (`withTransactionRetry`).
 */

/** What a press answers: the card as it stands after it, and whether this was the same press again. */
export interface WikiChatPressAnswer {
  replayed: boolean;
  draft: WikiChatDraftView;
  [extra: string]: unknown;
}

const PRESS_TRANSACTION = { timeout: 20_000, maxWait: 5_000 };

function refusal(code: WikiRefusalCode, message: string, errors?: WikiFieldError[]): WikiRefusalError {
  return new WikiRefusalError(errors ? { code, message, errors } : { code, message });
}

/** A request with a session header is never the owner's press (contract `chat.door`). */
function refuseActingSession(actingSessionId: string | null, what: string): void {
  if (!actingSessionId) return;
  throw refusal(
    'WIKI_OWNER_CHANNEL_ONLY',
    `${what} is the account owner's, through an owner channel with no acting session: an agent drafts a card, and only `
      + 'the owner reads it here and presses it.',
  );
}

/** An id a body names, as its UUID: a public id or a UUID, or WIKI_SCHEMA at its path. */
function idAt(value: unknown, path: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw refusal('WIKI_SCHEMA', `${path} names a card by its id`, [{ path, message: 'must be an id' }]);
  try {
    return toUuid(value.trim());
  } catch {
    throw refusal('WIKI_SCHEMA', `${path} names no card`, [{ path, message: 'is not an id' }]);
  }
}

/** The 409 a press on a card that is not open answers (contract `chat.presses.oneCardOnePress`): no code, its state named. */
function notOpen(state: WikiChatDraftState, press: string): ConflictException {
  const why: Record<WikiChatDraftState, string> = {
    draft: 'it is still a draft',
    replaced: 'a newer card of the chat replaced it',
    changed: 'what it changes changed since it was drafted',
    applied: 'it is applied already',
    rewritten: 'it was written from main without a press',
    discarded: 'it was discarded',
    not_applied: 'its chat ended with it unpressed',
    undone: 'it was undone',
  };
  return new ConflictException(`this card is ${state} (${why[state]}), so ${press} does nothing to it: nothing was written`);
}

const sectionKey = (doc: string, key: string): string => `${doc}\u0000${key}`;

/** An Apply's or a check's `{ dropped }` (contract `chat.presses.apply`): the ids of a plan card's changes to leave out, none when absent. */
function droppedOf(body: unknown): string[] {
  const raw = body !== null && typeof body === 'object' ? (body as { dropped?: unknown }).dropped : undefined;
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.some((one) => typeof one !== 'string')) {
    throw refusal('WIKI_SCHEMA', 'dropped lists the ids of the changes to leave out', [{ path: 'dropped', message: 'must be an array of change ids' }]);
  }
  if (new Set(raw).size !== raw.length) throw refusal('WIKI_SCHEMA', 'a change is dropped once', [{ path: 'dropped', message: 'names a change twice' }]);
  return raw as string[];
}

@Injectable()
export class WikiChatDrafts {
  private readonly logger = new Logger(WikiChatDrafts.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly wiki: WikiService,
    private readonly docs: WikiDocs,
    // The plan's own doors, which a plan card's press goes through (C12).
    private readonly planDoors: WikiPlans,
    // `wiki.changed` after a card is made, replaced or pressed (contract `chat.realtime`). Global; defaulted for specs
    // that build this by hand.
    @Optional() private readonly realtime?: RealtimeService,
  ) {}

  private plans(): WikiPlans {
    return this.planDoors;
  }

  /** The space a session is a chat of (contract `chat.binding.is`), or null for a session that is no chat. */
  async chatOf(ownerId: string, sessionId: string | null): Promise<{ spaceId: string } | null> {
    if (!sessionId) return null;
    const session = await this.prisma.session.findFirst({ where: { id: sessionId, ownerId }, select: { wikiChatSpaceId: true } });
    return session?.wikiChatSpaceId ? { spaceId: session.wikiChatSpaceId } : null;
  }

  /** Each space's `chatWaiting` (contract `space.list.chatWaiting`): its applied cards whose rewrite waits on the owner. */
  async chatWaitingOf(reader: WorkReader, spaceIds: readonly string[]): Promise<Map<string, number>> {
    return chatWaitingOfSpaces(this.prisma, reader, spaceIds);
  }

  // ── The drafting tools (the runner door) ───────────────────────────────────────────────────────

  /**
   * `wiki_propose` in a chat (contract `agentSurface.chat.propose`): every op is checked as anywhere and the ones that
   * pass become one card. Answers `{ status: draft, draftId, ops, similar, rewrites }`; a request none of whose ops passed
   * makes no card and answers as a proposal would have; a dry run checks and makes nothing.
   */
  async proposeInChat(
    principal: WikiPrincipal & { sessionId: string },
    spaceId: string,
    input: WikiProposeInput & { replaces?: unknown },
  ): Promise<Record<string, unknown>> {
    const replaces = input.replaces === undefined || input.replaces === null ? null : idAt(input.replaces, 'replaces');
    const dryRun = input.dryRun === true;
    const made = await this.wiki.draftChatOps(principal, spaceId, { ...input, replaces }, {
      replay: async (tx, requestSha256) => (dryRun || !input.idempotencyKey ? null : this.replayCard(tx, principal, input.idempotencyKey, requestSha256)),
      write: async (tx, checked) => this.writeEntryCard(tx, principal, checked, {
        rationale: String(input.rationale ?? ''),
        idempotencyKey: input.idempotencyKey ?? null,
        replaces,
        dryRun,
      }),
    });
    if (made.status === 'draft' && made.replayed === false && typeof made.draftId === 'string') {
      this.realtime?.publishWikiChanged(principal.ownerId, spaceId);
    }
    return made;
  }

  /**
   * A `wiki_note`'s `corrects` in a chat (contract `agentSurface.chat.note`): the note is kept as anywhere, and the
   * challenge becomes a card. Answers `{ status: draft, draftId }`, or the refusal, as `challenged`.
   */
  async correctInChat(
    principal: WikiPrincipal & { sessionId: string },
    spaceId: string,
    input: { entryId: string; reason: string; noteId: string; replaces?: unknown },
  ): Promise<Record<string, unknown>> {
    try {
      const answer = await this.proposeInChat(principal, spaceId, {
        ops: [{ op: 'challenge', entryId: input.entryId, reason: input.reason }],
        rationale: 'A session said this entry is wrong (wiki_note, corrects).',
        idempotencyKey: `wiki-note:${input.noteId}:${input.entryId}`,
        replaces: input.replaces,
      });
      if (answer.status === 'draft' && typeof answer.draftId === 'string') {
        const [op] = (answer.ops ?? []) as WikiChatDraftOpOutcome[];
        return { status: 'draft', draftId: answer.draftId, entryId: op && op.status === 'draft' ? op.entryId : null, ...(answer.replayed ? { replayed: true } : {}) };
      }
      const [op] = (answer.ops ?? []) as Array<{ status: string; reasons?: WikiRefusal[]; currentRevision?: number }>;
      return { status: 'refused', reasons: op?.reasons ?? [{ code: 'WIKI_REVISION_CONFLICT', message: 'the entry moved' }] };
    } catch (error) {
      // An entry this session may not read is answered as one that does not exist (`refusalRules.notFound`).
      if (!(error instanceof HttpException)) throw error;
      const said = error.getResponse();
      const { code, message } = (typeof said === 'object' ? said : { message: said }) as { code?: string; message?: unknown };
      return { status: 'refused', reasons: [{ ...(code ? { code } : {}), message: String(message ?? error.message) }] };
    }
  }

  /**
   * `wiki_draft` (contract `agentSurface.chat.draft`): a rewrite of written sections of the confirmed plan from main,
   * 1 to rules.rewritesMax of them; or a plan change (`draftPlanCard`). Answers `{ status: draft, draftId, kind, rewrites }`.
   */
  async draftInChat(principal: WikiPrincipal & { sessionId: string }, spaceId: string, body: unknown): Promise<WikiChatDraftToolAnswer> {
    const input = (body !== null && typeof body === 'object' && !Array.isArray(body) ? body : {}) as Record<string, unknown>;
    if (input.kind !== 'rewrite' && input.kind !== 'plan') {
      throw refusal('WIKI_SCHEMA', 'kind is rewrite — the sections to write again from main — or plan, a change to how a document is planned (an '
        + 'entry is wiki_propose\'s)', [{ path: 'kind', message: 'must be rewrite or plan' }]);
    }
    const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
    if (reason === '' || Array.from(reason).length > WIKI_LIMITS.fieldTextMaxChars) {
      const why = input.kind === 'plan' ? 'what the plan should do' : 'why these sections lag behind main';
      throw refusal('WIKI_SCHEMA', `reason says ${why}, in at most ${WIKI_LIMITS.fieldTextMaxChars} characters`, [
        { path: 'reason', message: reason === '' ? 'is required' : `must be at most ${WIKI_LIMITS.fieldTextMaxChars} characters` },
      ]);
    }
    const key = typeof input.idempotencyKey === 'string' ? input.idempotencyKey.trim() : '';
    if (key === '' || Array.from(key).length > 200) {
      throw refusal('WIKI_SCHEMA', 'idempotencyKey is required, at most 200 characters: a retry under it is the same card', [
        { path: 'idempotencyKey', message: key === '' ? 'is required' : 'must be at most 200 characters' },
      ]);
    }
    if (input.kind === 'plan') return this.draftPlanCard(principal, spaceId, input, reason, key);
    const raw = input.sections;
    if (!Array.isArray(raw) || raw.length < 1 || raw.length > WIKI_CHAT_RULES.rewritesMax) {
      throw refusal('WIKI_SCHEMA', `sections names 1 to ${WIKI_CHAT_RULES.rewritesMax} sections, each { doc, section }`, [
        { path: 'sections', message: `must hold 1 to ${WIKI_CHAT_RULES.rewritesMax} sections` },
      ]);
    }
    const sections: WikiChatSectionRef[] = [];
    const errors: WikiFieldError[] = [];
    raw.forEach((one, i) => {
      const section = (one !== null && typeof one === 'object' ? one : {}) as { doc?: unknown; section?: unknown };
      if (typeof section.doc !== 'string' || section.doc.trim() === '') errors.push({ path: `sections[${i}].doc`, message: "is the document's slug" });
      if (typeof section.section !== 'string' || section.section.trim() === '') errors.push({ path: `sections[${i}].section`, message: "is the section's key" });
      if (typeof section.doc === 'string' && typeof section.section === 'string') {
        const ref = { doc: section.doc.trim(), key: section.section.trim() };
        if (sections.some((s) => s.doc === ref.doc && s.key === ref.key)) errors.push({ path: `sections[${i}]`, message: 'names a section twice' });
        else sections.push(ref);
      }
    });
    if (errors.length > 0) throw refusal('WIKI_SCHEMA', 'each section is { doc, section }: a document\'s slug and a section\'s key', errors);
    const replaces = input.replaces === undefined || input.replaces === null ? null : idAt(input.replaces, 'replaces');
    const requestSha256 = sha256(JSON.stringify({ kind: 'rewrite', spaceId, sections, reason, replaces }));
    const answer = await withTransactionRetry(
      this.prisma,
      async (tx) => {
        const replayed = await this.replayCard(tx, principal, key, requestSha256);
        if (replayed) {
          const card = await tx.wikiChatDraft.findFirstOrThrow({ where: { id: replayed.draftId as string, ownerId: principal.ownerId }, select: { autoQueuedAt: true, held: true } });
          return {
            status: 'draft' as const, draftId: replayed.draftId as string, kind: 'rewrite' as const, replayed: true, rewrites: replayed.rewrites as WikiChatDraftToolAnswer['rewrites'],
            state: card.autoQueuedAt !== null ? 'rewritten' as const : 'draft' as const, held: (card.held as WikiChatRewriteHeld | null) ?? null,
          };
        }
        // Each a written section of the confirmed plan (contract `agentSurface.chat.draft.params.sections`).
        const plan = await confirmedPlanOf(tx, principal.ownerId, spaceId);
        const written = new Set((await tx.wikiDocSection.findMany({
          where: { ownerId: principal.ownerId, doc: { ownerId: principal.ownerId, spaceId } },
          select: { key: true, doc: { select: { slug: true } } },
        })).map((row) => sectionKey(row.doc.slug, row.key)));
        const missing = sections.flatMap((section, i) => {
          const inPlan = plan?.docs.some((doc) => doc.slug === section.doc && doc.sections.some((one) => one.key === section.key)) ?? false;
          return inPlan && written.has(sectionKey(section.doc, section.key))
            ? []
            : [{ path: `sections[${i}]`, message: inPlan ? 'is not written yet: there is nothing to write again' : 'is not a section of the confirmed plan' }];
        });
        if (missing.length > 0) {
          throw refusal('WIKI_SCHEMA', 'a rewrite names written sections of the confirmed plan, as the documents read names them', missing);
        }
        await this.lockReplaced(tx, principal, replaces);
        // Option A's bounds (contract `chat.drafts.auto`): written when drafted, with no press, unless one fails.
        const tainted = await this.wiki.chatWasTainted(tx, principal.sessionId);
        const bounds = tainted
          ? { held: 'web' as const, heldById: null }
          : await this.autoBounds(tx, principal, spaceId, sections, replaces);
        const created = await tx.wikiChatDraft.create({
          data: {
            ownerId: principal.ownerId,
            spaceId,
            sessionId: principal.sessionId,
            kind: 'rewrite',
            rationale: reason,
            sections: sections as unknown as Prisma.InputJsonValue,
            rewrites: sections as unknown as Prisma.InputJsonValue,
            tainted,
            replacesId: replaces,
            idempotencyKey: key,
            requestSha256,
            held: bounds.held,
            heldById: bounds.heldById,
          },
          select: { id: true },
        });
        if (bounds.held === null) await this.queueAuto(tx, principal.ownerId, { id: created.id, spaceId, sessionId: principal.sessionId, rewrites: sections });
        return {
          status: 'draft' as const, draftId: created.id, kind: 'rewrite' as const, replayed: false, rewrites: sectionViews(plan, sections),
          state: bounds.held === null ? 'rewritten' as const : 'draft' as const, held: bounds.held,
        };
      },
      loggedRetry(this.logger, 'wiki.draftChatRewrite'),
    );
    if (!answer.replayed) this.realtime?.publishWikiChanged(principal.ownerId, spaceId);
    return answer;
  }

  /**
   * `wiki_draft`'s plan kind (contract `agentSurface.chat.draft.plan`, C12): a change shaped as a proposal's, gated
   * against the version in force as a maintenance run's proposal is (`WikiPlans.checkCardChange`), its errors going back
   * to the agent that wrote it. The card keeps the change as gated, with the version it was drafted on, and as its
   * sections the ones the change adds or changes: what its rebuild writes. Nothing of the plan is written. The same call
   * under its key answers with the card it made, however the plan moved since.
   */
  private async draftPlanCard(
    principal: WikiPrincipal & { sessionId: string },
    spaceId: string,
    input: Record<string, unknown>,
    reason: string,
    key: string,
  ): Promise<WikiChatDraftToolAnswer> {
    if (input.sections !== undefined && input.sections !== null) {
      throw refusal('WIKI_SCHEMA', 'a plan card names no sections: its sections are the ones its change adds or changes', [
        { path: 'sections', message: 'is a rewrite\'s' },
      ]);
    }
    const replaces = input.replaces === undefined || input.replaces === null ? null : idAt(input.replaces, 'replaces');
    const requestSha256 = sha256(sortedJson({ kind: 'plan', spaceId, change: input.change ?? null, reason, replaces }));
    const replayedAnswer = (replayed: Record<string, unknown>): WikiChatDraftToolAnswer => ({
      status: 'draft', draftId: replayed.draftId as string, kind: 'plan', replayed: true, rewrites: replayed.rewrites as WikiChatDraftToolAnswer['rewrites'], state: 'draft', held: null,
    });
    const earlier = await this.replayCard(this.prisma as unknown as Prisma.TransactionClient, principal, key, requestSha256);
    if (earlier) return replayedAnswer(earlier);
    const change = await this.plans().checkCardChange(principal.ownerId, spaceId, input.change);
    const view = wikiPlanCardChangeOf(await wikiPlanCardBase(this.prisma, principal.ownerId, spaceId, change.baseVersion), change);
    // What its rebuild writes, in every document of it: the sections it adds, changes or moves in (C17).
    const sections = wikiPlanCardSections(view);
    const answer = await withTransactionRetry(
      this.prisma,
      async (tx) => {
        const replayed = await this.replayCard(tx, principal, key, requestSha256);
        if (replayed) return replayedAnswer(replayed);
        await this.lockReplaced(tx, principal, replaces);
        const created = await tx.wikiChatDraft.create({
          data: {
            ownerId: principal.ownerId,
            spaceId,
            sessionId: principal.sessionId,
            kind: 'plan',
            rationale: reason,
            sections: sections as unknown as Prisma.InputJsonValue,
            change: change as unknown as Prisma.InputJsonValue,
            tainted: await this.wiki.chatWasTainted(tx, principal.sessionId),
            replacesId: replaces,
            idempotencyKey: key,
            requestSha256,
          },
          select: { id: true },
        });
        const plan = await confirmedPlanOf(tx, principal.ownerId, spaceId);
        return { status: 'draft' as const, draftId: created.id, kind: 'plan' as const, replayed: false, rewrites: planCardSectionViews(plan, view, sections), state: 'draft' as const, held: null };
      },
      loggedRetry(this.logger, 'wiki.draftChatPlan'),
    );
    if (!answer.replayed) this.realtime?.publishWikiChanged(principal.ownerId, spaceId);
    return answer;
  }

  /**
   * Option A's last two bounds for a rewrite card of an untainted chat (contract `chat.drafts.auto`, design §7.2): whether
   * another open card of the chat would rewrite one of its sections — it waits on that card, held FOR SHARE so that card's
   * press cannot decide it unseen — and whether its sections fit in what is left of the space's automatic sections today.
   * The day's count is read under the space's advisory lock, taken before any document lock and held to the commit, so two
   * drafts at once cannot both take the last of it. Answers why it is held, or null when it is written now.
   */
  private async autoBounds(
    tx: Prisma.TransactionClient,
    principal: WikiPrincipal & { sessionId: string },
    spaceId: string,
    sections: readonly WikiChatSectionRef[],
    replaces: string | null,
  ): Promise<{ held: WikiChatRewriteHeld | null; heldById: string | null }> {
    const blocker = await this.openBlocker(tx, principal.ownerId, principal.sessionId, sections, [replaces].filter((id): id is string => id !== null));
    await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`wiki_chat_auto:${spaceId}`}, 0))`);
    const [used] = await tx.$queryRaw<Array<{ n: number }>>(Prisma.sql`
      SELECT COALESCE(sum(jsonb_array_length(d."rewrites")), 0)::int AS "n" FROM "wiki_chat_draft" d
       WHERE d."owner_id" = ${principal.ownerId}::uuid AND d."space_id" = ${spaceId}::uuid AND d."kind" = 'rewrite'
         AND d."created_at" >= ${wikiDocsFollowDayStart(new Date())}
         AND (d."auto_queued_at" IS NOT NULL OR d."held" = 'draft')`);
    if ((used?.n ?? 0) + sections.length > WIKI_CHAT_RULES.chatAutoSectionsPerDay) return { held: 'budget', heldById: null };
    return blocker ? { held: 'draft', heldById: blocker } : { held: null, heldById: null };
  }

  /**
   * The open card of a chat — a draft nobody pressed, replaced or queued, whose base has not moved — that would rewrite
   * one of these sections, other than the ones named; held FOR SHARE and read again under the lock. Null when there is none.
   * `waitingToo` counts a rewrite card that is itself held waiting as one: true when a card is drafted (it waits behind it,
   * and is released with it), false when cards are released (two cards waiting on the same one are both written, in one job).
   */
  private async openBlocker(
    tx: Prisma.TransactionClient,
    ownerId: string,
    sessionId: string,
    sections: readonly WikiChatSectionRef[],
    besides: readonly string[],
    waitingToo = true,
  ): Promise<string | null> {
    const wanted = new Set(sections.map((section) => sectionKey(section.doc, section.key)));
    const shares = (row: DraftRow) => pressedSections(row).some((section) => wanted.has(sectionKey(section.doc, section.key)));
    const candidates = (await tx.wikiChatDraft.findMany({
      where: { ownerId, sessionId, decision: null, autoQueuedAt: null, ...(besides.length > 0 ? { id: { notIn: [...besides] } } : {}) },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: DRAFT_SELECT,
    })).filter((row) => shares(row) && (waitingToo || row.held !== 'draft'));
    for (const candidate of candidates) {
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "wiki_chat_draft" WHERE "id" = ${candidate.id}::uuid AND "owner_id" = ${ownerId}::uuid FOR SHARE`);
      const row = await tx.wikiChatDraft.findFirstOrThrow({ where: { id: candidate.id, ownerId }, select: DRAFT_SELECT });
      if (draftStateOf(row, await draftFacts(tx, ownerId, [row], false)) === 'draft' && shares(row)) return row.id;
    }
    return null;
  }

  /**
   * A rewrite card queued without a press (contract `chat.drafts.auto`): its sections marked stale and joined to the
   * space's follow job at the press's priority, the fact marked auto, in the caller's transaction; then auto_queued_at.
   */
  private async queueAuto(
    tx: Prisma.TransactionClient,
    ownerId: string,
    card: { id: string; spaceId: string; sessionId: string; rewrites: readonly WikiChatSectionRef[] },
  ): Promise<void> {
    await followWikiDocsPress(tx, { ownerId, spaceId: card.spaceId, draftId: card.id, chatId: card.sessionId, sections: card.rewrites, entryIds: [], auto: true });
    await tx.wikiChatDraft.updateMany({ where: { id: card.id, ownerId, decision: null, autoQueuedAt: null }, data: { autoQueuedAt: new Date() } });
  }

  /**
   * What a decided card starts (contract `chat.drafts.auto`, D6): each rewrite card of its chat held waiting on it, still a
   * draft, is queued without a press — after the card's own follow fact, so an Apply's and its join one job — unless
   * another open card of the chat still rewrites one of its sections, which it then waits on instead. A card queued here
   * releases the ones waiting on it in turn. Called only while the card was an open draft when it was decided.
   */
  private async releaseHeld(tx: Prisma.TransactionClient, ownerId: string, decidedId: string, seen = new Set<string>()): Promise<void> {
    seen.add(decidedId);
    for (const id of await this.lockWaiting(tx, ownerId, decidedId)) {
      const row = await tx.wikiChatDraft.findFirstOrThrow({ where: { id, ownerId }, select: DRAFT_SELECT });
      if (draftStateOf(row, await draftFacts(tx, ownerId, [row], false)) !== 'draft') continue;
      const other = await this.openBlocker(tx, ownerId, row.sessionId, storedSections(row.rewrites), [row.id, ...seen], false);
      if (other) {
        await tx.wikiChatDraft.updateMany({ where: { id: row.id, ownerId }, data: { heldById: other } });
        continue;
      }
      await this.queueAuto(tx, ownerId, { id: row.id, spaceId: row.spaceId, sessionId: row.sessionId, rewrites: storedSections(row.rewrites) });
      await this.releaseHeld(tx, ownerId, row.id, seen);
    }
  }

  /** The rewrite cards held waiting on a card and not yet queued or pressed, FOR UPDATE, oldest first. */
  private async lockWaiting(tx: Prisma.TransactionClient, ownerId: string, cardId: string): Promise<string[]> {
    const rows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT "id"::text AS "id" FROM "wiki_chat_draft"
       WHERE "owner_id" = ${ownerId}::uuid AND "held_by_id" = ${cardId}::uuid AND "held" = 'draft'
         AND "decision" IS NULL AND "auto_queued_at" IS NULL
       ORDER BY "created_at", "id"
       FOR UPDATE`);
    return rows.map((row) => row.id);
  }

  /** The card an earlier call made under the same key, answered again; or the refusal for a key reused. */
  private async replayCard(
    tx: Prisma.TransactionClient,
    principal: WikiPrincipal & { sessionId: string },
    idempotencyKey: string,
    requestSha256: string | null,
  ): Promise<Record<string, unknown> | null> {
    const existing = await tx.wikiChatDraft.findFirst({ where: { ownerId: principal.ownerId, idempotencyKey }, select: DRAFT_SELECT });
    if (!existing) return null;
    if (existing.requestSha256 !== requestSha256 || existing.sessionId !== principal.sessionId) {
      throw refusal('WIKI_IDEMPOTENCY_KEY_REUSED', 'this idempotency key was used for a different draft: the same request under the same key answers '
        + 'with the card it made, and another request needs another key');
    }
    const plan = await confirmedPlanOf(tx, principal.ownerId, existing.spaceId);
    const planChange = storedPlanChange(existing);
    const rewrites = planChange
      ? planCardSectionViews(plan, wikiPlanCardChangeOf(await wikiPlanCardBase(tx, principal.ownerId, existing.spaceId, planChange.baseVersion), planChange), storedSections(existing.sections))
      : sectionViews(plan, storedSections(existing.rewrites));
    return {
      status: 'draft',
      draftId: existing.id,
      replayed: true,
      ops: storedOps(existing.ops).map((op): WikiChatDraftOpOutcome => ({
        seq: op.seq, status: 'draft', entryId: op.entryId, ...(op.similar?.length ? { similar: op.similar } : {}),
      })),
      similar: similarOf(storedOps(existing.ops)),
      rewrites,
    };
  }

  /**
   * The card a chat's checked ops make (contract `chat.drafts.made`): the ops that passed, with their neighbours and
   * Rewrites; none made when none passed, which answers as a proposal would; nothing made for a dry run.
   */
  private async writeEntryCard(
    tx: Prisma.TransactionClient,
    principal: WikiPrincipal & { sessionId: string },
    checked: CheckedChatOps,
    card: { rationale: string; idempotencyKey: string | null; replaces: string | null; dryRun: boolean },
  ): Promise<Record<string, unknown>> {
    const drafted: StoredDraftOp[] = checked.ops.flatMap((one) => (one.drafted
      ? [{
          seq: one.seq,
          op: one.drafted.op,
          entryId: one.drafted.entryId,
          baseRevision: one.drafted.baseRevision,
          payload: one.drafted.payload,
          similar: one.drafted.similar,
          tainted: one.drafted.tainted,
        }]
      : []));
    const outcomes = checked.ops.map((one): WikiChatDraftOpOutcome => (one.drafted
      ? { seq: one.seq, status: 'draft', entryId: one.drafted.entryId, ...(one.drafted.similar.length > 0 ? { similar: one.drafted.similar } : {}) }
      : one.outcome as Exclude<WikiChatDraftOpOutcome, { status: 'draft' }>));
    if (drafted.length === 0) {
      // Nothing passed: no card, and the answer a proposal would have had (contract `agentSurface.chat.propose`).
      return { changesetId: null, replayed: false, ...(card.dryRun ? { dryRun: true } : {}), ops: checked.ops.map((one) => one.outcome as WikiOpOutcome) };
    }
    const rewrites = await chatDraftRewrites(tx, { ownerId: principal.ownerId, spaceId: checked.space.id, chatId: principal.sessionId, ops: drafted });
    const plan = await confirmedPlanOf(tx, principal.ownerId, checked.space.id);
    const answer: WikiChatProposeAnswer = {
      status: 'draft',
      draftId: null,
      replayed: false,
      ops: outcomes,
      similar: similarOf(drafted),
      rewrites: sectionViews(plan, rewrites),
    };
    if (card.dryRun) return { ...answer, dryRun: true };
    await this.lockReplaced(tx, principal, card.replaces);
    const created = await tx.wikiChatDraft.create({
      data: {
        ownerId: principal.ownerId,
        spaceId: checked.space.id,
        sessionId: principal.sessionId,
        kind: 'entry',
        rationale: card.rationale,
        ops: drafted as unknown as Prisma.InputJsonValue,
        rewrites: rewrites as unknown as Prisma.InputJsonValue,
        tainted: checked.sessionTainted || drafted.some((op) => op.tainted),
        replacesId: card.replaces,
        idempotencyKey: card.idempotencyKey,
        requestSha256: card.idempotencyKey ? checked.requestSha256 : null,
      },
      select: { id: true },
    });
    return { ...answer, draftId: created.id };
  }

  /**
   * The card a new one replaces (contract `chat.drafts.replace`), held FOR UPDATE: an open card — a draft, or one whose
   * base moved — of the same chat. Anything else is no card to replace, refused WIKI_SCHEMA at replaces.
   */
  private async lockReplaced(tx: Prisma.TransactionClient, principal: WikiPrincipal & { sessionId: string }, replaces: string | null): Promise<void> {
    if (!replaces) return;
    const row = await this.lockCard(tx, principal.ownerId, replaces).catch((error: unknown) => {
      if (error instanceof NotFoundException) return null;
      throw error;
    });
    const state = row && row.sessionId === principal.sessionId ? draftStateOf(row, await draftFacts(tx, principal.ownerId, [row])) : null;
    if (!row || row.sessionId !== principal.sessionId || (state !== 'draft' && state !== 'changed')) {
      throw refusal('WIKI_SCHEMA', 'replaces names an open card of this chat: a draft nobody pressed, discarded or replaced', [
        { path: 'replaces', message: !row || row.sessionId !== principal.sessionId ? 'is not a card of this chat' : `is ${state}, not open` },
      ]);
    }
  }

  /** A card's row, held FOR UPDATE: the first lock every press takes. Another owner's card is the plain 404. */
  private async lockCard(tx: Prisma.TransactionClient, ownerId: string, draftId: string): Promise<DraftRow> {
    // A card of a wiki in Trash is the plain 404, as its wiki is (contract `space.trash`).
    const locked = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT d."id"::text AS "id" FROM "wiki_chat_draft" d
        JOIN "wiki_space" s ON s."id" = d."space_id" AND s."deleted_at" IS NULL
       WHERE d."id" = ${draftId}::uuid AND d."owner_id" = ${ownerId}::uuid
       FOR UPDATE OF d`);
    if (locked.length === 0) throw new NotFoundException('no such card');
    return tx.wikiChatDraft.findFirstOrThrow({ where: { id: draftId, ownerId }, select: DRAFT_SELECT });
  }

  /** The same for a person's press: in a team, by the member the card's chat answers to (docs/team-design.md §5). */
  private async lockPressed(tx: Prisma.TransactionClient, ownerId: string, userId: string, draftId: string): Promise<DraftRow> {
    const row = await this.lockCard(tx, ownerId, draftId);
    await assertInCharge(tx, ownerId, userId, { sessionId: row.sessionId });
    return row;
  }

  // ── The owner's reads ──────────────────────────────────────────────────────────────────────────

  /** `GET /api/wiki/chat-drafts/:id` (contract `chat.drafts.read`). Reads only. */
  async read(ownerId: string, draftId: string, actingSessionId: string | null): Promise<WikiChatDraftView> {
    refuseActingSession(actingSessionId, 'reading a wiki chat\'s card');
    return this.view(ownerId, draftId);
  }

  /** `GET /api/wiki/chats/:id/drafts`: every card of one chat, oldest first. Another owner's chat, or a session that is no chat, is the 404. */
  async listOfChat(ownerId: string, chatId: string, actingSessionId: string | null): Promise<{ sessionId: string; drafts: WikiChatDraftView[] }> {
    refuseActingSession(actingSessionId, 'reading a wiki chat\'s cards');
    const chat = await this.prisma.session.findFirst({ where: { id: chatId, ownerId }, select: { id: true, wikiChatSpaceId: true } });
    if (!chat?.wikiChatSpaceId) throw new NotFoundException('no such wiki chat');
    await assertWikiSpaceInUse(this.prisma, ownerId, chat.wikiChatSpaceId, 'no such wiki chat');
    const rows = await this.prisma.wikiChatDraft.findMany({
      where: { ownerId, sessionId: chat.id },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: DRAFT_SELECT,
    });
    return { sessionId: chat.id, drafts: await draftViews(this.prisma, ownerId, rows) };
  }

  private async view(ownerId: string, draftId: string): Promise<WikiChatDraftView> {
    const row = await this.prisma.wikiChatDraft.findFirst({ where: { id: draftId, ownerId, space: { deletedAt: null } }, select: DRAFT_SELECT });
    if (!row) throw new NotFoundException('no such card');
    const [view] = await draftViews(this.prisma, ownerId, [row]);
    return view!;
  }

  // ── The presses ────────────────────────────────────────────────────────────────────────────────

  /** `POST /api/wiki/chat-drafts/:id/apply` (contract `chat.presses.apply`). */
  async apply(ownerId: string, userId: string, draftId: string, actingSessionId: string | null, body: unknown = undefined): Promise<WikiChatPressAnswer> {
    refuseActingSession(actingSessionId, 'applying a wiki chat\'s card');
    return this.press(ownerId, userId, draftId, 'applied', new Map(), droppedOf(body));
  }

  /**
   * `POST /api/wiki/chat-drafts/:id/check` (contract `chat.presses.check`): `{ dropped }`, whether a plan card's change
   * without those changes passes the plan's gate. Answers `{ ok: true }`, or the gate's refusal; writes nothing.
   */
  async check(ownerId: string, draftId: string, body: unknown, actingSessionId: string | null): Promise<{ ok: true }> {
    refuseActingSession(actingSessionId, 'checking a wiki chat\'s card');
    const dropped = droppedOf(body);
    const row = await this.prisma.wikiChatDraft.findFirst({ where: { id: draftId, ownerId }, select: { kind: true, spaceId: true, decision: true, change: true } });
    if (!row) throw new NotFoundException('no such wiki chat card');
    await assertWikiSpaceInUse(this.prisma, ownerId, row.spaceId, 'no such wiki chat card');
    if (row.kind !== 'plan') throw new ConflictException(`only a plan card's changes are kept or dropped one at a time, and this is a ${row.kind} card`);
    if (row.decision !== null) throw new ConflictException('this card was already pressed: there is nothing left to check');
    const change = storedPlanChange(row as Parameters<typeof storedPlanChange>[0]);
    if (!change) throw new ConflictException('this plan card keeps no change to check');
    await this.plans().checkCardKept(ownerId, row.spaceId, change, dropped);
    return { ok: true };
  }

  /**
   * `POST /api/wiki/chat-drafts/:id/edit` (contract `chat.presses.edit`): `{ ops: [{ seq, changes }] }`, the owner's
   * changes laid over the named ops of an entry card as an amend's changes, then the rest of an Apply.
   */
  async edit(ownerId: string, userId: string, draftId: string, body: unknown, actingSessionId: string | null): Promise<WikiChatPressAnswer> {
    refuseActingSession(actingSessionId, 'editing a wiki chat\'s card');
    const raw = (body !== null && typeof body === 'object' ? (body as { ops?: unknown }).ops : undefined);
    if (!Array.isArray(raw) || raw.length === 0) {
      throw refusal('WIKI_SCHEMA', 'an edit names the ops it changes, { ops: [{ seq, changes }] }: Apply takes the card as it is', [
        { path: 'ops', message: 'must hold at least one { seq, changes }' },
      ]);
    }
    const edits = new Map<number, WikiEntryChanges>();
    raw.forEach((one, i) => {
      const item = (one !== null && typeof one === 'object' ? one : {}) as { seq?: unknown; changes?: unknown };
      if (typeof item.seq !== 'number' || !Number.isInteger(item.seq) || item.seq < 0) {
        throw refusal('WIKI_SCHEMA', 'each edit names the op it changes by its seq', [{ path: `ops[${i}].seq`, message: 'must be an op\'s seq' }]);
      }
      if (item.changes === null || typeof item.changes !== 'object' || Array.isArray(item.changes) || Object.keys(item.changes).length === 0) {
        throw refusal('WIKI_SCHEMA', 'each edit carries the owner\'s changes, shaped as an amend\'s', [{ path: `ops[${i}].changes`, message: 'is required' }]);
      }
      if (edits.has(item.seq)) throw refusal('WIKI_SCHEMA', 'an op is edited once', [{ path: `ops[${i}].seq`, message: 'names an op twice' }]);
      edits.set(item.seq, item.changes as WikiEntryChanges);
    });
    return this.press(ownerId, userId, draftId, 'edited', edits, []);
  }

  /**
   * Apply and Edit, one press each (contract `chat.presses`): in one transaction, the card held; an entry card's ops
   * recorded and accepted (`WikiService.applyChatOps`); its Rewrites queued as forced sections (`followWikiDocsPress`); and
   * the press written on the card. The same press again answers the first, marked replayed.
   */
  private async press(
    ownerId: string,
    userId: string,
    draftId: string,
    decision: 'applied' | 'edited',
    edits: ReadonlyMap<number, WikiEntryChanges>,
    dropped: readonly string[],
  ): Promise<WikiChatPressAnswer> {
    const pressed = await withTransactionRetry(
      this.prisma,
      async (tx) => {
        const row = await this.lockPressed(tx, ownerId, userId, draftId);
        if (row.decision === decision && row.undoneAt === null) return { replayed: true, row, record: null, planVersion: null };
        const state = draftStateOf(row, await draftFacts(tx, ownerId, [row]));
        if (state === 'changed') {
          throw refusal('WIKI_REVISION_CONFLICT', 'what this card changes changed since it was drafted: nothing was applied. Ask the chat to draft it '
            + 'again from what is there now (Redo)');
        }
        if (state !== 'draft') throw notOpen(state, decision === 'applied' ? 'Apply' : 'Edit');
        if (decision === 'edited' && row.kind !== 'entry') {
          throw new ConflictException(`only an entry card is edited, and this is a ${row.kind} card: Apply it or Discard it`);
        }
        const ops = storedOps(row.ops);
        for (const seq of edits.keys()) {
          const op = ops.find((one) => one.seq === seq);
          if (!op || (op.op !== 'add' && op.op !== 'supersede' && op.op !== 'amend')) {
            throw refusal('WIKI_SCHEMA', 'an edit lays the owner\'s changes over an add, a supersede or an amend of the card', [
              { path: `ops[${[...edits.keys()].indexOf(seq)}].seq`, message: op ? `is a ${op.op}, which has nothing to edit` : 'is not an op of this card' },
            ]);
          }
        }
        // Cards first (the order above): the rewrite cards waiting on this one, held before any entry or document.
        await this.lockWaiting(tx, ownerId, row.id);
        let record: Awaited<ReturnType<WikiService['applyChatOps']>> | null = null;
        if (row.kind === 'entry') {
          record = await this.wiki.applyChatOps(tx, {
            ownerId,
            userId,
            spaceId: row.spaceId,
            chatId: row.sessionId,
            draftId: row.id,
            rationale: row.rationale,
            ops: ops.map((op) => op.payload),
            edits,
          });
        }
        // A plan card's press is the plan's own edit and confirmation in this transaction (C12): a gate it fails throws,
        // and nothing is written. Its rebuild is asked for once this commits, as a confirmation's is.
        if (dropped.length > 0 && row.kind !== 'plan') throw new ConflictException(`only a plan card's changes are dropped one at a time, and this is a ${row.kind} card`);
        const stored = storedPlanChange(row);
        // The changes the owner dropped are taken out before the gate (contract `chat.presses.apply`, dropped): what is
        // stored on the card is what the press applied.
        const planChange = stored && dropped.length > 0
          ? wikiPlanCardChangeKept(await wikiPlanCardBase(tx, ownerId, row.spaceId, stored.baseVersion), stored, dropped)
          : stored;
        let planVersion: number | null = null;
        if (row.kind === 'plan') {
          if (!planChange) throw new ConflictException('this plan card keeps no change to apply, and nothing was written');
          planVersion = (await this.plans().applyCardChangeIn(tx, { ownerId, userId, spaceId: row.spaceId, change: planChange })).version;
        } else {
          await followWikiDocsPress(tx, {
            ownerId,
            spaceId: row.spaceId,
            draftId: row.id,
            chatId: row.sessionId,
            sections: storedSections(row.rewrites),
            entryIds: record?.entryIds ?? [],
          });
        }
        // The rewrite cards of the chat waiting on this one are queued after it, into the same follow job (D6).
        await this.releaseHeld(tx, ownerId, row.id);
        await tx.wikiChatDraft.updateMany({
          where: { id: row.id, ownerId, decision: null },
          data: {
            decision,
            decidedById: userId,
            decidedAt: new Date(),
            changesetId: record?.changesetId ?? null,
            trustBefore: record ? (record.trustBefore as Prisma.InputJsonValue) : Prisma.DbNull,
            ...(planChange ? { change: { ...planChange, version: planVersion } as unknown as Prisma.InputJsonValue } : {}),
          },
        });
        return { replayed: false, row, record, planVersion };
      },
      loggedRetry(this.logger, 'wiki.pressChatDraft', { transaction: PRESS_TRANSACTION }),
    );
    if (!pressed.replayed && pressed.planVersion !== null) {
      const build = await this.plans().buildAfterCardPress(ownerId, userId, pressed.row.spaceId, pressed.planVersion);
      if (build) await this.recordCardBuild(ownerId, draftId, build, false);
    }
    if (!pressed.replayed) this.realtime?.publishWikiChanged(ownerId, pressed.row.spaceId);
    return {
      replayed: pressed.replayed,
      draft: await this.view(ownerId, draftId),
      ...(pressed.record ? { changesetId: pressed.record.changesetId, ops: pressed.record.ops } : {}),
    };
  }

  /** `POST /api/wiki/chat-drafts/:id/discard` (contract `chat.presses.discard`): the card marked, nothing else written. */
  async discard(ownerId: string, userId: string, draftId: string, actingSessionId: string | null): Promise<WikiChatPressAnswer> {
    refuseActingSession(actingSessionId, 'discarding a wiki chat\'s card');
    const pressed = await withTransactionRetry(
      this.prisma,
      async (tx) => {
        const row = await this.lockPressed(tx, ownerId, userId, draftId);
        if (row.decision === 'discarded') return { replayed: true, row };
        const state = draftStateOf(row, await draftFacts(tx, ownerId, [row]));
        if (state !== 'draft' && state !== 'changed') throw notOpen(state, 'Discard');
        // An open draft's Discard queues the rewrite cards waiting on it (D6); a changed one leaves them plain drafts.
        if (state === 'draft') await this.releaseHeld(tx, ownerId, row.id);
        await tx.wikiChatDraft.updateMany({ where: { id: row.id, ownerId, decision: null }, data: { decision: 'discarded', decidedById: userId, decidedAt: new Date() } });
        return { replayed: false, row };
      },
      loggedRetry(this.logger, 'wiki.discardChatDraft'),
    );
    if (!pressed.replayed) this.realtime?.publishWikiChanged(ownerId, pressed.row.spaceId);
    return { replayed: pressed.replayed, draft: await this.view(ownerId, draftId) };
  }

  /**
   * `POST /api/wiki/chat-drafts/:id/undo` (contract `chat.presses.undo`), in one transaction: the changeset an entry card's
   * Apply recorded reverted (`WikiService.revertChatApplyIn`); each section the card's rewrite wrote restored to the
   * version that rewrite kept — one written again since is left and named; the card's press taken off a follow job that
   * has not started (a job left with nothing is cancelled), while one that runs writes none of the card's sections it has
   * not written yet (`WikiDocs.store`); and the card marked undone. A plan card's (C17): the plan put back as it was before
   * its press, as a new version of the owner's, confirmed (`WikiPlans.undoCardChangeIn`) — refused WIKI_REVISION_CONFLICT
   * once the plan moved on — and the sections its press's builds wrote or dropped restored (`undoPlanRebuild`); once that
   * commits, the build of the version it confirmed is asked for, as a confirmation asks.
   */
  async undo(ownerId: string, userId: string, draftId: string, actingSessionId: string | null): Promise<WikiChatPressAnswer> {
    refuseActingSession(actingSessionId, 'undoing a wiki chat\'s card');
    const undone = await withTransactionRetry(
      this.prisma,
      async (tx) => {
        const row = await this.lockPressed(tx, ownerId, userId, draftId);
        if (row.undoneAt !== null) return { replayed: true, row, revert: null, sections: [] as Array<Record<string, unknown>>, planVersion: null };
        const state = draftStateOf(row, await draftFacts(tx, ownerId, [row]));
        // A rewrite card written without a press is undone as an applied one (contract `chat.presses.undo`).
        if (state !== 'applied' && state !== 'rewritten') throw notOpen(state, 'Undo');
        if (row.kind === 'plan') {
          // The plan's own doors, as its press went through them: the version it was drafted on stored again and confirmed,
          // under the space row's lock, and refused once the plan moved on from the one the press made.
          const change = storedPlanChange(row);
          if (!change || change.version === null) throw new ConflictException('this plan card keeps no version its press made, so nothing was undone');
          const { version } = await this.plans().undoCardChangeIn(tx, { ownerId, userId, spaceId: row.spaceId, change });
          const sections = await this.undoPlanRebuild(tx, ownerId, row, change.version);
          await tx.wikiChatDraft.updateMany({
            where: { id: row.id, ownerId, undoneAt: null },
            data: { undoneAt: new Date(), change: { ...(row.change as Record<string, unknown>), undoVersion: version } as Prisma.InputJsonValue },
          });
          return { replayed: false, row, revert: null, sections, planVersion: version };
        }
        if (!wikiChatDraftUndoable(row.kind as WikiChatDraftKind, state, storedOps(row.ops))) {
          throw new ConflictException('this card cannot be undone: a supersede or a retire ends a lineage nothing brings back, and a reinforce or a '
            + 'challenge is answered as any other — the challenge in Review. Nothing was written');
        }
        const revert = row.kind === 'entry' && row.changesetId
          ? await this.wiki.revertChatApplyIn(tx, {
            ownerId,
            userId,
            changesetId: row.changesetId,
            trustBefore: (row.trustBefore ?? {}) as Record<string, WikiTrust>,
          })
          : null;
        const sections = await this.undoRewrite(tx, ownerId, row);
        await tx.wikiChatDraft.updateMany({ where: { id: row.id, ownerId, undoneAt: null }, data: { undoneAt: new Date() } });
        return { replayed: false, row, revert, sections, planVersion: null as number | null };
      },
      loggedRetry(this.logger, 'wiki.undoChatDraft', { transaction: PRESS_TRANSACTION }),
    );
    // The version a plan card's Undo confirmed is built as a confirmation's is: every section it restored is unchanged by
    // its fingerprint, so the build asks no model for them.
    if (!undone.replayed && undone.planVersion !== null) await this.plans().buildAfterCardPress(ownerId, userId, undone.row.spaceId, undone.planVersion);
    if (!undone.replayed) this.realtime?.publishWikiChanged(ownerId, undone.row.spaceId);
    return {
      replayed: undone.replayed,
      draft: await this.view(ownerId, draftId),
      revert: undone.revert,
      sections: undone.sections,
      ...(undone.planVersion !== null ? { planVersion: undone.planVersion } : {}),
    };
  }

  /**
   * What a plan card's Undo does to its rebuild (contract `chat.presses.undo`; C17): every section a build of the version
   * its press made replaced or dropped — a version kept for the build of that version (`docs.versions.kept`) — goes back
   * to the first version those builds kept of it, what stood before the press, through the owner's restore
   * (`WikiDocs.restoreIn`, after the plan it is restored into is confirmed in this transaction): its sentences, its
   * footnotes and its fingerprint, with no model asked. A section anything else wrote since is left as it is and named;
   * one the plan in force no longer has is named too. A section only the card's version had — a split's new document —
   * kept nothing, and the plan the Undo confirms does not have it.
   */
  private async undoPlanRebuild(tx: Prisma.TransactionClient, ownerId: string, row: DraftRow, version: number): Promise<Array<Record<string, unknown>>> {
    const kept = await tx.wikiDocSectionVersion.findMany({
      where: { ownerId, spaceId: row.spaceId, reason: 'build', reasonPlanVersion: version },
      orderBy: { seq: 'asc' },
      select: { id: true, docSlug: true, sectionKey: true, seq: true },
    });
    const firsts = new Map<string, (typeof kept)[number]>();
    for (const one of kept) if (!firsts.has(sectionKey(one.docSlug, one.sectionKey))) firsts.set(sectionKey(one.docSlug, one.sectionKey), one);
    const out: Array<Record<string, unknown>> = [];
    for (const first of firsts.values()) {
      const at = { doc: first.docSlug, key: first.sectionKey };
      const since = await tx.wikiDocSectionVersion.findFirst({
        where: {
          ownerId,
          spaceId: row.spaceId,
          docSlug: first.docSlug,
          sectionKey: first.sectionKey,
          seq: { gt: first.seq },
          NOT: { reason: 'build', reasonPlanVersion: version },
        },
        select: { id: true },
      });
      if (since) {
        out.push({ ...at, outcome: 'skipped', reason: 'written again since' });
        continue;
      }
      try {
        const restored = await this.docs.restoreIn(tx, ownerId, first.id, { slug: first.docSlug, key: first.sectionKey });
        out.push({ ...at, outcome: restored.outcome, versionId: first.id, keptVersionId: restored.keptVersionId });
      } catch (error) {
        if (error instanceof ConflictException) {
          out.push({ ...at, outcome: 'skipped', reason: 'no longer in the plan' });
        } else if (error instanceof WikiRefusalError) {
          out.push({ ...at, outcome: 'skipped', reason: error.refusal.message });
        } else {
          throw error;
        }
      }
    }
    return out;
  }

  /**
   * The revert route given a chat Apply's changeset (contract `reviewModes.chat.revert`: one path): the card's Undo. Null
   * when no card's Apply recorded it — an ordinary changeset, reverted as ever.
   */
  async undoForChangeset(ownerId: string, userId: string, changesetId: string, actingSessionId: string | null): Promise<WikiChatPressAnswer | null> {
    const card = await this.prisma.wikiChatDraft.findFirst({ where: { ownerId, changesetId, space: { deletedAt: null } }, select: { id: true } });
    if (!card) return null;
    return this.undo(ownerId, userId, card.id, actingSessionId);
  }

  /**
   * What Undo does to a card's rewrite (contract `chat.presses.undo`): every section a follow job that carried the press
   * wrote goes back to the version the first of those writes kept — what stood before the press — unless anything else
   * wrote it since; the press is taken off each job that has not started, and a job left with no fact is cancelled.
   */
  private async undoRewrite(tx: Prisma.TransactionClient, ownerId: string, row: DraftRow): Promise<Array<Record<string, unknown>>> {
    const sections = storedSections(row.rewrites);
    if (sections.length === 0) return [];
    const jobs = await tx.$queryRaw<Array<{ id: string; state: string }>>(Prisma.sql`
      SELECT j."id"::text AS "id", j."state" FROM "wiki_job" j
       WHERE j."owner_id" = ${ownerId}::uuid AND j."space_id" = ${row.spaceId}::uuid AND j."kind" = 'docs_follow'
         AND j."input" -> 'facts' @> ${JSON.stringify([{ draftId: row.id }])}::jsonb
       ORDER BY j."created_at", j."id"`);
    const jobIds = jobs.map((job) => job.id);
    const kept = jobIds.length === 0
      ? []
      : await tx.wikiDocSectionVersion.findMany({
        where: { ownerId, spaceId: row.spaceId, reason: 'chat', jobId: { in: jobIds } },
        orderBy: { seq: 'asc' },
        select: { id: true, docSlug: true, sectionKey: true, seq: true },
      });
    const out: Array<Record<string, unknown>> = [];
    for (const section of sections) {
      const first = kept.find((version) => version.docSlug === section.doc && version.sectionKey === section.key);
      if (!first) {
        out.push({ doc: section.doc, key: section.key, outcome: 'unwritten' });
        continue;
      }
      const since = await tx.wikiDocSectionVersion.findFirst({
        where: {
          ownerId,
          spaceId: row.spaceId,
          docSlug: section.doc,
          sectionKey: section.key,
          seq: { gt: first.seq },
          OR: [{ jobId: null }, { jobId: { notIn: jobIds } }],
        },
        select: { id: true },
      });
      if (since) {
        out.push({ doc: section.doc, key: section.key, outcome: 'skipped', reason: 'written again since' });
        continue;
      }
      try {
        const restored = await this.docs.restoreIn(tx, ownerId, first.id, { slug: section.doc, key: section.key });
        out.push({ doc: section.doc, key: section.key, outcome: restored.outcome, versionId: first.id, keptVersionId: restored.keptVersionId });
      } catch (error) {
        // A section the confirmed plan no longer has is written nowhere, and a space with no confirmed plan writes no
        // document: there is nothing to restore it into, which the answer names.
        if (error instanceof ConflictException) {
          out.push({ doc: section.doc, key: section.key, outcome: 'skipped', reason: 'no longer in the plan' });
        } else if (error instanceof WikiRefusalError) {
          out.push({ doc: section.doc, key: section.key, outcome: 'skipped', reason: error.refusal.message });
        } else {
          throw error;
        }
      }
    }
    const queued = jobs.filter((job) => job.state === 'queued');
    if (queued.length > 0) {
      // The space's row first, as a fact joining its job takes it, then each job.
      await tx.$queryRaw(Prisma.sql`
        SELECT "id" FROM "wiki_space" WHERE "id" = ${row.spaceId}::uuid AND "owner_id" = ${ownerId}::uuid FOR NO KEY UPDATE`);
      for (const job of queued) {
        const [held] = await tx.$queryRaw<Array<{ input: unknown; state: string }>>(Prisma.sql`
          SELECT "input", "state" FROM "wiki_job" WHERE "id" = ${job.id}::uuid AND "owner_id" = ${ownerId}::uuid FOR UPDATE`);
        if (!held || held.state !== 'queued') continue;
        const facts = wikiDocsFollowFactsOf(held.input).filter((fact) => !(fact.kind === 'press' && fact.draftId === row.id));
        if (facts.length === 0) {
          await tx.$executeRaw(Prisma.sql`
            UPDATE "wiki_job" SET "state" = 'cancelled', "ended_at" = now(), "updated_at" = now()
             WHERE "id" = ${job.id}::uuid AND "owner_id" = ${ownerId}::uuid AND "state" = 'queued'`);
        } else {
          await tx.$executeRaw(Prisma.sql`
            UPDATE "wiki_job" SET "input" = ${JSON.stringify({ facts })}::jsonb, "updated_at" = now()
             WHERE "id" = ${job.id}::uuid AND "owner_id" = ${ownerId}::uuid AND "state" = 'queued'`);
        }
      }
    }
    return out;
  }

  /**
   * `POST /api/wiki/chat-drafts/:id/retry` (contract `chat.presses.retry`): Try again — an applied card whose rewrite
   * failed queues its sections again, forced, as its Apply did, and the result is unseen again. Any other card: a 409.
   */
  async retry(ownerId: string, userId: string, draftId: string, actingSessionId: string | null): Promise<WikiChatPressAnswer> {
    refuseActingSession(actingSessionId, 'retrying a wiki chat\'s rewrite');
    // A card of a wiki in Trash is read as none (contract `space.trash`): the lock below answers it the plain 404.
    const card = await this.prisma.wikiChatDraft.findFirst({ where: { id: draftId, ownerId, space: { deletedAt: null } }, select: DRAFT_SELECT });
    if (card?.kind === 'plan') return this.retryPlanCard(ownerId, userId, card);
    const retried = await withTransactionRetry(
      this.prisma,
      async (tx) => {
        const row = await this.lockPressed(tx, ownerId, userId, draftId);
        const state = draftStateOf(row, await draftFacts(tx, ownerId, [row]));
        if (state !== 'applied' && state !== 'rewritten') throw notOpen(state, 'Try again');
        const rewrite = (await draftRewrites(tx, ownerId, [row])).get(row.id);
        if (rewrite?.result !== 'failed') {
          throw new ConflictException(`this card's rewrite is ${rewrite?.result ?? 'not there'}, not failed: Try again queues only a failed one, and nothing was written`);
        }
        const changeset = row.changesetId
          ? await tx.wikiChangesetOp.findMany({ where: { ownerId, changesetId: row.changesetId }, select: { op: true, entryId: true, resultEntryId: true } })
          : [];
        const entryIds = [...new Set(changeset.map((op) => (op.op === 'add' || op.op === 'supersede' ? op.resultEntryId : op.entryId)).filter((id): id is string => id !== null))];
        // A card written without a press is queued again as it was: no turn of the chat for its sections (D11).
        await followWikiDocsPress(tx, { ownerId, spaceId: row.spaceId, draftId: row.id, chatId: row.sessionId, sections: storedSections(row.rewrites), entryIds, auto: row.autoQueuedAt !== null });
        await tx.wikiChatDraft.updateMany({ where: { id: row.id, ownerId }, data: { seenAt: null } });
        return { row };
      },
      loggedRetry(this.logger, 'wiki.retryChatDraft', { transaction: PRESS_TRANSACTION }),
    );
    this.realtime?.publishWikiChanged(ownerId, retried.row.spaceId);
    return { replayed: false, draft: await this.view(ownerId, draftId) };
  }

  /**
   * A plan card's Try again (contract `chat.presses.retry`): an applied plan card whose rebuild failed asks for the build of
   * the version its press confirmed again (`WikiPlans.rebuildForCard`), while that version is in force, and its result is
   * unseen again. The card is read, not held: an Undo that commits meanwhile puts another version in force, and the
   * rebuild asks for nothing then (C17).
   */
  private async retryPlanCard(ownerId: string, userId: string, row: DraftRow): Promise<WikiChatPressAnswer> {
    await assertInCharge(this.prisma, ownerId, userId, { sessionId: row.sessionId });
    const state = draftStateOf(row, await draftFacts(this.prisma, ownerId, [row]));
    if (state !== 'applied') throw notOpen(state, 'Try again');
    const rewrite = (await draftRewrites(this.prisma, ownerId, [row])).get(row.id);
    const version = storedPlanChange(row)?.version ?? null;
    if (rewrite?.result !== 'failed' || version === null) {
      throw new ConflictException(`this card's rebuild is ${rewrite?.result ?? 'not there'}, not failed: Try again asks only for a failed one, and nothing was written`);
    }
    const asked = await this.plans().rebuildForCard(ownerId, userId, row.spaceId, version);
    await this.recordCardBuild(ownerId, row.id, asked.job.id, true);
    this.realtime?.publishWikiChanged(ownerId, row.spaceId);
    return { replayed: false, draft: await this.view(ownerId, row.id) };
  }

  /**
   * The build a plan card's press or Try again asked for, named on the card (`change.build`, contract
   * `chat.drafts.results.plan`): its rewrite is that build's, whatever later builds of the version do. Try again's makes
   * the result unseen again. A wiki moved to Trash since the build was asked for has dropped it, and its card is not
   * written (contract `space.trash`).
   */
  private async recordCardBuild(ownerId: string, draftId: string, build: string, unseen: boolean): Promise<void> {
    await this.prisma.$executeRaw(Prisma.sql`
      UPDATE "wiki_chat_draft" d
         SET "change" = jsonb_set(d."change", '{build}', to_jsonb(${build}::text)),
             "seen_at" = CASE WHEN ${unseen}::boolean THEN NULL ELSE d."seen_at" END
        FROM "wiki_space" s
       WHERE d."id" = ${draftId}::uuid AND d."owner_id" = ${ownerId}::uuid AND d."kind" = 'plan' AND d."change" IS NOT NULL
         AND s."id" = d."space_id" AND s."deleted_at" IS NULL`);
  }

  /**
   * `POST /api/wiki/chat-drafts/:id/seen` (contract `chat.presses.seen`): the owner opened the card's settled rewrite. Set
   * once; a card with no settled rewrite answers without writing.
   */
  async seen(ownerId: string, userId: string, draftId: string, actingSessionId: string | null): Promise<WikiChatPressAnswer> {
    refuseActingSession(actingSessionId, 'marking a wiki chat\'s rewrite seen');
    const row = await this.prisma.wikiChatDraft.findFirst({ where: { id: draftId, ownerId, space: { deletedAt: null } }, select: DRAFT_SELECT });
    if (!row) throw new NotFoundException('no such card');
    await assertInCharge(this.prisma, ownerId, userId, { sessionId: row.sessionId });
    const rewrite = (await draftRewrites(this.prisma, ownerId, [row])).get(row.id);
    let wrote = false;
    if (row.seenAt === null && rewrite?.settledAt) {
      const written = await this.prisma.wikiChatDraft.updateMany({
        where: { id: row.id, ownerId, seenAt: null, OR: [{ decision: { in: ['applied', 'edited'] } }, { autoQueuedAt: { not: null } }] },
        data: { seenAt: new Date() },
      });
      wrote = written.count === 1;
    }
    if (wrote) this.realtime?.publishWikiChanged(ownerId, row.spaceId);
    return { replayed: !wrote && row.seenAt !== null, draft: await this.view(ownerId, draftId), seen: wrote || row.seenAt !== null };
  }
}

/** The neighbours a card's adds and supersedes resemble, each once, best first. */
function similarOf(ops: readonly StoredDraftOp[]): WikiSimilar[] {
  const out = new Map<string, WikiSimilar>();
  for (const op of ops) {
    for (const neighbour of op.similar ?? []) {
      const before = out.get(neighbour.id);
      if (!before || neighbour.score > before.score) out.set(neighbour.id, neighbour);
    }
  }
  return [...out.values()].sort((a, b) => b.score - a.score);
}

/** A value's JSON with every object's keys sorted, at every depth: the same request digests the same however it was spelled. */
function sortedJson(value: unknown): string {
  const sorted = (one: unknown): unknown => {
    if (Array.isArray(one)) return one.map(sorted);
    if (one === null || typeof one !== 'object') return one;
    return Object.fromEntries(Object.keys(one as Record<string, unknown>).sort().map((key) => [key, sorted((one as Record<string, unknown>)[key])]));
  };
  return JSON.stringify(sorted(value));
}
