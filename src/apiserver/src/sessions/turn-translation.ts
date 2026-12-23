import {
  DEFAULT_AGENT_LANGUAGE,
  DEFAULT_TRANSLATION_LANGUAGE,
  isTranslationFailureReason,
  isTranslationLanguage,
  type TranslationLanguage,
  type TurnTranslation,
  type TurnTranslationState,
} from '@orbit/shared';
import { BadRequestException, Logger } from '@nestjs/common';
import type { PrismaService } from '../prisma/prisma.service';
import { answerersOf, type WorkRef } from '../push/work-recipient';
import { AsyncWorkQueue } from '../common/async-work-queue';
import { TranslationFailed, translationAvailable } from './translation';

/**
 * The owner's messages under Settings › Translation (@orbit/shared translation.ts, migration 0532).
 *
 * A message sent while the owner has translation on is written HELD: `content` and `display_prompt`
 * both hold what they typed, `translation_state` is TRANSLATING, and status 'HELD' keeps it out of
 * every claim, inbox lease and queue count, which all read PENDING / IN_FLIGHT. The translation runs
 * after the send has answered (SessionsService.translateHeldTurn); success RELEASES the turn — the
 * translation into the account's agent language becomes `content`, status PENDING, and the session is
 * woken exactly as a send would have woken it — and failure or the 20 s timeout leaves it HELD and FAILED, delivered to nobody (1A),
 * until the owner presses Retry or Send as written. A new session's opening message, and a revived
 * session's, are held the same way; the claim does not hand out a PENDING session whose only work is
 * held (queue.service trySessionClaim).
 */

/**
 * A slash command (`/compact`, `/review the login fix`) goes to the engine as written and is never held for
 * translation: the engine runs it by name, so translating it can only delay it or reword its arguments. The rule
 * is web's `slashCommandName` (lib/slashCommands.ts): a single bare word after the slash, so text that merely
 * starts with one, such as an absolute path (`/tmp/foo 删掉吧`) or a comment (`// TODO`), is prose and is translated.
 */
const SLASH_COMMAND = /^\/[A-Za-z0-9][A-Za-z0-9_.:-]*(?:\s|$)/;

export function isSlashCommand(content: string): boolean {
  return SLASH_COMMAND.test(content.trim());
}

/** The status of a turn that must not be delivered: being translated, or its translation failed. */
export const HELD_TURN_STATUS = 'HELD';

/**
 * What a drain that answers every turn of an ending session leaves alone: the answered turns, and a turn HELD for its
 * translation. A held turn is never leased, so "nothing can be leased after the session ends" holds without it, and
 * conversation_turn_translation_chk refuses ANSWERED beside TRANSLATING or FAILED: answering it failed the whole
 * transaction, and the runner re-posted it every 2 s (production, 2026-11-15 from 22:57Z, a message whose translation
 * had failed). Left HELD, it keeps Retry, Send as written and withdraw.
 */
export const DRAIN_SKIPS_HELD: string[] = ['ANSWERED', HELD_TURN_STATUS];

type PreferencesDb = {
  user: { findUnique(args: { where: { id: string }; select: { preferences: true } }): PromiseLike<{ preferences: unknown } | null> };
};

type TranslationPreferenceKeys = { translationEnabled?: unknown; translationLanguage?: unknown; translationAgentLanguage?: unknown };

/** The two sides of a translation: the owner's language ("Your language") and the agent's ("Agents work in"). */
export interface TranslationLanguages {
  owner: TranslationLanguage;
  agent: TranslationLanguage;
}

async function preferencesOf(db: PreferencesDb, ownerId: string): Promise<TranslationPreferenceKeys | null> {
  const user = await db.user.findUnique({ where: { id: ownerId }, select: { preferences: true } });
  return (user?.preferences ?? null) as TranslationPreferenceKeys | null;
}

function agentLanguageOf(preferences: TranslationPreferenceKeys | null): TranslationLanguage {
  return isTranslationLanguage(preferences?.translationAgentLanguage)
    ? preferences.translationAgentLanguage
    : DEFAULT_AGENT_LANGUAGE;
}

/**
 * The languages the owner's next message is translated between, read on every send, or null when nothing
 * is translated: the server holds no DeepSeek key, the owner's account-wide switch is off (absent = off), or
 * the owner's language is the agent's — there is nothing to translate then, exactly as with the switch off.
 * An absent agent language is English (DEFAULT_AGENT_LANGUAGE), as every account had before it could be chosen.
 */
export async function translationLanguages(db: PreferencesDb, ownerId: string): Promise<TranslationLanguages | null> {
  if (!translationAvailable()) return null;
  const preferences = await preferencesOf(db, ownerId);
  if (preferences?.translationEnabled !== true) return null;
  const owner = isTranslationLanguage(preferences.translationLanguage)
    ? preferences.translationLanguage
    : DEFAULT_TRANSLATION_LANGUAGE;
  const agent = agentLanguageOf(preferences);
  return owner === agent ? null : { owner, agent };
}

/** A reply follows the turn it answers, even after a different member has started another turn. */
export async function replyLanguages(
  db: PrismaService,
  session: { ownerId: string; requestedById: string | null },
  sessionId: string,
  turnId?: string | null,
) {
  if (!translationAvailable()) return null;
  const { ownerId, requestedById } = session;
  if (requestedById === undefined || requestedById === ownerId) return workTranslation(db, ownerId, { sessionId }, ownerId);
  const turn = turnId && await db.conversationTurn.findFirst({
    where: { sessionId, id: turnId },
    select: { sentById: true, targetTurn: { select: { sentById: true } } },
  });
  const sender = turn ? turn.sentById ?? turn.targetTurn?.sentById : undefined;
  return workTranslation(db, ownerId, { sessionId }, sender ?? undefined);
}

/** With no reader, prepare the text for the member who answers for this work (§5). */
export async function workTranslation(db: PrismaService, ownerId: string, work: WorkRef, readerId?: string) {
  if (!translationAvailable()) return null;
  const person = readerId ?? (await answerersOf(db, ownerId, [work]))[0];
  if (!person) return null;
  const langs = await translationLanguages(db, person);
  return langs && { langs, inTeam: person !== ownerId };
}

/**
 * The languages a guest's ✦ Optimize writes (project 3504qZwKVUy7ccEQYo3HR, D2): with the session OWNER's
 * Translation on (a key, and the owner's switch), the owner's agent language, glossed in the guest's own language
 * (the guest's `translationLanguage`, absent = DEFAULT_TRANSLATION_LANGUAGE) — `languages` null and `writeIn` the
 * agent language when the two are equal. With it off, neither: the draft's own language.
 */
export async function guestOptimizerLanguages(
  db: PreferencesDb,
  ownerId: string,
  guestId: string,
): Promise<{ languages: TranslationLanguages | null; writeIn?: TranslationLanguage }> {
  if (!translationAvailable()) return { languages: null };
  const owner = await preferencesOf(db, ownerId);
  if (owner?.translationEnabled !== true) return { languages: null };
  const agent = agentLanguageOf(owner);
  const guest = await preferencesOf(db, guestId);
  const own = isTranslationLanguage(guest?.translationLanguage) ? guest.translationLanguage : DEFAULT_TRANSLATION_LANGUAGE;
  return own === agent ? { languages: null, writeIn: agent } : { languages: { owner: own, agent } };
}

/** The account's agent language alone, whatever the switch says: what a held message is translated into
 *  when its translation runs (a held turn records only the language it was written in). */
export async function accountAgentLanguage(db: PreferencesDb, ownerId: string): Promise<TranslationLanguage> {
  return agentLanguageOf(await preferencesOf(db, ownerId));
}

/** The longest `optimizedTranslation` a send may carry. */
export const OPTIMIZED_TRANSLATION_MAX_CHARS = 64_000;

/**
 * A send's `optimizedTranslation` (prompt optimizer D2, @orbit/shared prompt-optimizer.ts): the optimizer's prompt
 * in the agent language, sent beside the owner-language text Use put in the box. The message is held as any
 * translated message is, and released with this text instead of a translator call. Null when absent or blank;
 * anything but a string, or a longer one than OPTIMIZED_TRANSLATION_MAX_CHARS, is a 400.
 */
export function readOptimizedTranslation(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new BadRequestException('optimizedTranslation must be a string');
  if (value.length > OPTIMIZED_TRANSLATION_MAX_CHARS) {
    throw new BadRequestException(`optimizedTranslation must be at most ${OPTIMIZED_TRANSLATION_MAX_CHARS} characters`);
  }
  return value.trim() ? value : null;
}

/** The columns a held message is written with. */
export function heldTurnColumns(content: string, from: TranslationLanguage) {
  return {
    status: HELD_TURN_STATUS,
    displayPrompt: content,
    translationState: 'TRANSLATING' as TurnTranslationState,
    translationLang: from,
  };
}

/** A turn row's `translation` as the wire carries it, or undefined when translation was not involved. A FAILED
 *  turn carries why (`failureReason`, and `httpStatus` beside HTTP) when it was stored. */
export function turnTranslationOf(turn: {
  displayPrompt?: string | null;
  translationState?: string | null;
  translationLang?: string | null;
  translationFailureReason?: string | null;
  translationHttpStatus?: number | null;
}): TurnTranslation | undefined {
  if (turn.displayPrompt == null || !turn.translationState || !isTranslationLanguage(turn.translationLang)) return undefined;
  const translation: TurnTranslation = {
    state: turn.translationState as TurnTranslationState,
    from: turn.translationLang,
    original: turn.displayPrompt,
  };
  if (turn.translationState === 'FAILED' && isTranslationFailureReason(turn.translationFailureReason)) {
    translation.failureReason = turn.translationFailureReason;
    if (turn.translationFailureReason === 'HTTP' && turn.translationHttpStatus != null) {
      translation.httpStatus = turn.translationHttpStatus;
    }
  }
  return translation;
}

/** The columns a held turn whose translation failed is written with: FAILED and why, when the error says. */
export function failedTurnColumns(error: unknown) {
  const failed = error instanceof TranslationFailed ? error : null;
  return {
    translationState: 'FAILED' as TurnTranslationState,
    translationFailureReason: failed?.reason ?? null,
    translationHttpStatus: failed?.reason === 'HTTP' ? (failed.httpStatus ?? null) : null,
  };
}

/** What every write that moves a turn out of FAILED (Retry, a translation, Send as written) clears. */
export const CLEARED_FAILURE_COLUMNS = { translationFailureReason: null, translationHttpStatus: null } as const;

const translationLogger = new Logger('OwnerTranslation');

/**
 * The one log line of an owner → agent translation that failed: the reason, the translator's HTTP status, how long it
 * took and where (`door`, the session and turn when there is one). Never the owner's words, nor the translator's
 * answer. Called once per failure, by whoever decided the failure's outcome (held turn or 422 answer).
 */
export function logOwnerTranslationFailure(
  error: unknown,
  where: { door: string; sessionId?: string | null; turnId?: string | null },
): void {
  const failed = error instanceof TranslationFailed ? error : null;
  const fields = [
    `door=${where.door}`,
    `reason=${failed?.reason ?? 'UNKNOWN'}`,
    `httpStatus=${failed?.httpStatus ?? '-'}`,
    `durationMs=${failed?.durationMs ?? '-'}`,
    `sessionId=${where.sessionId ?? '-'}`,
  ];
  if (where.turnId) fields.push(`turnId=${where.turnId}`);
  if (!failed) fields.push(`error=${error instanceof Error ? error.name : typeof error}`);
  translationLogger.warn(`owner translation failed: ${fields.join(' ')}`);
}

/** How many translations run at once on one apiserver; the rest wait their turn in memory. */
export const TURN_TRANSLATION_CONCURRENCY = 4;
export const turnTranslationQueue = new AsyncWorkQueue(TURN_TRANSLATION_CONCURRENCY);
