/**
 * Separating what a person typed from what Orbit appended to it.
 *
 * Orbit can add context to a message at delivery — `#`-reference expansion, a task list's
 * condition board, the background work a returning engine is told about, the standing role of
 * a conversation promoted to project coordinator, and the wiki's confirmed notes for the
 * codebase (`<orbit_wiki_context>`). These deliberately leave
 * `conversation_turn.content` alone, so the durable record of what was sent is the person's own
 * words. But the runner echoes what it *received* into the transcript, which is what the UI
 * renders: the result was a one-line question followed by a block of generated context, inside the
 * user's own bubble, looking for all the world like they typed it.
 *
 * Stripping it outright would trade that for a worse problem — the agent answering about a quota
 * outage nobody appears to have mentioned. So the appended part comes out of the bubble body and is
 * shown as Orbit's instead. The record is untouched; only the reading of it changes.
 *
 * Where the person's words end is what the apiserver recorded when it stored the event
 * (`controlPlaneNote`, see splitRecordedNote), never what the text happens to look like: someone
 * who types a `<referenced-task>` or `<background-jobs>` block into the composer sees it in their
 * bubble exactly as typed. An event with no note is shown as it was echoed. Events stored before
 * notes were recorded had theirs backfilled by the apiserver's own rule (2026-09-11), so there is no
 * older reading of the text to fall back on.
 */

import {
  type ExternalMessageFrom,
  isAuthErrorText,
  isRetryableApiErrorText,
  isUsageLimitErrorText,
  parseWikiChatNoteTag,
  WIKI_CHAT_NOTE_TAGS,
  wikiChatNoteLabel,
  type SessionMessageCard,
} from '@orbit/shared';
import { parseExternalSender } from './externalSender';
import { parseSessionMessage } from './sessionMessage';
import { turnTranslationOf } from './translation';

/**
 * A `user` event's text split where the apiserver recorded that the person's words end.
 *
 * `controlPlaneNote` is exactly what delivery appended, stored beside an echo that is left whole,
 * so the split is a slice rather than a reading of the text. `note` comes back trimmed, as the block
 * the model read. Null when the event carries no such note.
 */
export function splitRecordedNote(payload: unknown): { text: string; note: string } | null {
  const { text, controlPlaneNote: note } = (payload ?? {}) as {
    text?: unknown;
    controlPlaneNote?: unknown;
  };
  if (typeof text !== 'string' || typeof note !== 'string' || !note.trim() || !text.endsWith(note)) {
    return null;
  }
  return { text: text.slice(0, text.length - note.length), note: note.trim() };
}

/** The attachment refs a `user` event echoes, whichever of the two shapes it uses. */
function echoedAttachmentRefs(payload: unknown): { id: string; mime?: string; name?: string }[] {
  // New events echo `attachments` (id + mime + name, any type); older ones echo `images` (id only).
  // Same reading as the transcript's (see Transcript.tsx), so a retry sends exactly what the bubble
  // above it shows.
  const { attachments, images } = (payload ?? {}) as { attachments?: unknown; images?: unknown };
  const refs = Array.isArray(attachments) ? attachments : Array.isArray(images) ? images : [];
  const out: { id: string; mime?: string; name?: string }[] = [];
  for (const raw of refs) {
    const ref = raw as { id?: unknown; mime?: unknown; name?: unknown } | null;
    if (typeof ref?.id !== 'string') continue;
    out.push({
      id: ref.id,
      ...(typeof ref.mime === 'string' && ref.mime ? { mime: ref.mime } : {}),
      ...(typeof ref.name === 'string' && ref.name ? { name: ref.name } : {}),
    });
  }
  return out;
}

/** The attachment ids a `user` event echoes, whichever of the two shapes it uses. */
function echoedAttachmentIds(payload: unknown): string[] {
  return echoedAttachmentRefs(payload).map((ref) => ref.id);
}

/**
 * The latest message a person authored, as a re-send would carry it: their words, and the ids of
 * the attachments that went out with them.
 *
 * Both halves come off the same event, deliberately. The bytes of an attachment are uploaded once
 * and referenced by id for the life of the turn, so a re-send needs nothing from the person to take
 * the files with it — but it has to take THAT message's files. Two separate walks back through the
 * transcript could stop at different events and send one message's words under another's images.
 *
 * The first-turn prompt fallback carries no ids: it is the text the session was opened with, read
 * off the session row rather than off an echoed turn, so there is no event to read refs from.
 *
 * `sessionMessage` is the card the same event carries when the words are another Orbit session's
 * (`parseSessionMessage`): then they are not the reader's to send again, and the Retry asks the
 * server to re-send them as that session's (docs/session-request-reply-contract.md §2.1).
 * `repliedTo` is the message they answer, when they are a Feishu reply: the server re-sends those too,
 * since a send of ours would leave the quote behind.
 * `externalSender` is who outside Orbit wrote them (`parseExternalSender`): the server re-sends those as
 * that person's, where a send of ours would make them the owner's.
 */
export function lastTypedUserMessage(
  events: readonly { type: string; payload?: unknown }[],
  openingPrompt?: string | null,
  numTurns?: number,
): { text: string; attachmentIds: string[]; sessionMessage?: SessionMessageCard; repliedTo?: string; externalSender?: ExternalMessageFrom } {
  // Split each candidate before deciding whether it carries text. A promoted coordinator's
  // image-only turn has a non-empty echo made solely of delivery context; choosing first and
  // splitting second would stop there and hide the older message that can actually be retried.
  for (let i = events.length - 1; i >= 0; i--) {
    const typed = typedText(events[i]);
    if (typed) {
      const sessionMessage = parseSessionMessage(events[i].payload);
      const { repliedTo, externalSender: sender } = events[i].payload as { repliedTo?: unknown; externalSender?: unknown };
      const externalSender = parseExternalSender(sender);
      return {
        text: typed,
        attachmentIds: echoedAttachmentIds(events[i].payload),
        ...(sessionMessage ? { sessionMessage } : {}),
        ...(typeof repliedTo === 'string' && repliedTo.trim() ? { repliedTo } : {}),
        ...(externalSender ? { externalSender } : {}),
      };
    }
  }
  return {
    text: numTurns === 0 && openingPrompt?.trim() ? openingPrompt : '',
    attachmentIds: [],
  };
}

/** Whether the loaded event window holds an echoed user turn with authored words (as opposed to
 *  `lastTypedUserMessage` falling back to `session.prompt` on a 0-turn run that never echoed,
 *  where only `GET /sessions/:id/retry-message` knows the seeded turn's attachments and original
 *  `displayPrompt`). */
export function hasTypedUserMessageInWindow(
  events: readonly { type: string; payload?: unknown }[],
): boolean {
  for (let i = events.length - 1; i >= 0; i--) {
    if (typedText(events[i])) return true;
  }
  return false;
}

/** What a person typed into a `user` event, without the note delivery appended; null when the
 *  event is not one, or carries no words of theirs. When the turn was translated for the engine,
 *  `translation.original` holds what the person wrote while `text` holds the delivered English. */
function typedText(event: { type: string; payload?: unknown }): string | null {
  if (event.type !== 'user') return null;
  const translated = turnTranslationOf((event.payload as { translation?: unknown } | undefined)?.translation);
  if (translated?.original.trim()) return translated.original;
  const echoed = (event.payload as { text?: unknown } | undefined)?.text;
  if (typeof echoed !== 'string') return null;
  const typed = splitRecordedNote(event.payload)?.text ?? echoed;
  return typed.trim() ? typed : null;
}

/** A failure the transcript's cards offer Retry on: a refused sign-in, a spent quota, or a provider
 *  that could not answer, said in a workspace's own reply or in an `error` event. */
function retryableFailure(event: { type: string; payload?: unknown }): boolean {
  const payload = (event.payload ?? {}) as { text?: unknown; message?: unknown; parentToolUseId?: unknown };
  if (payload.parentToolUseId) return false;
  const text = event.type === 'assistant' ? payload.text : event.type === 'error' ? payload.message : undefined;
  return typeof text === 'string' && (isAuthErrorText(text) || isUsageLimitErrorText(text) || isRetryableApiErrorText(text));
}

/**
 * Whether one of those failures came after the latest typed message had finished its turn — a
 * `turn_end` lies between them. Then the failure is about a message the window does not hold, and
 * its latest words are not what a retry would re-send. The message may be one the runner took and
 * lost before it could echo it: its sign-in check ends the run before any engine starts, and on
 * 2026-10-31 the card quoted the answered Watch notice above it instead. Or the turn may be one
 * nobody sent. Only the server knows which message a retry re-sends then (`getSessionRetryMessage`).
 */
export function failureFollowsAnsweredMessage(events: readonly { type: string; payload?: unknown }[]): boolean {
  let typed = events.length - 1;
  while (typed >= 0 && !typedText(events[typed])) typed--;
  let ended = false;
  for (let i = typed + 1; i < events.length; i++) {
    if (events[i].type === 'turn_end') ended = true;
    else if (ended && retryableFailure(events[i])) return true;
  }
  return false;
}

/** The attachment refs of the latest echoed user event with typed words in `events`. */
export function lastEchoedUserAttachmentRefs(
  events: readonly { type: string; payload?: unknown }[],
): { id: string; mime?: string; name?: string }[] {
  for (let i = events.length - 1; i >= 0; i--) {
    if (typedText(events[i])) return echoedAttachmentRefs(events[i].payload);
  }
  return [];
}

/** Whether a `turn_end` follows the latest echoed user event with typed words in `events`. */
export function lastTypedMessageEnded(events: readonly { type: string; payload?: unknown }[]): boolean {
  let typed = events.length - 1;
  while (typed >= 0 && !typedText(events[typed])) typed--;
  if (typed < 0) return false;
  for (let i = typed + 1; i < events.length; i++) {
    if (events[i].type === 'turn_end') return true;
  }
  return false;
}

/** The latest authored user text in echoed events, with the first-turn prompt fallback. */
export function lastTypedUserMessageText(
  events: readonly { type: string; payload?: unknown }[],
  openingPrompt?: string | null,
  numTurns?: number,
): string {
  return lastTypedUserMessage(events, openingPrompt, numTurns).text;
}

/** What each of Orbit's blocks is called where a recorded note shows it (describeNote). */
const TAG_LABEL: Record<string, string> = {
  'list-conditions': 'list conditions',
  'orbit-session-message': 'session message',
  'orbit-session-reply': 'session reply',
  orbit_schedules: 'Scheduled view',
};

/** Routine blocks describeNote leaves unnamed when naming a generic Orbit event. */
const UNNAMED_TAGS: ReadonlySet<string> = new Set([
  'orbit_project_coordinator_context',
  'orbit-external-sender',
  'referenced-task',
  'referenced-list',
  'background-jobs',
]);

/** The wiki context block, named with the count recorded in its opening tag. */
const WIKI_CONTEXT_TAG = 'orbit_wiki_context';

/** The wiki chat's blocks (wiki contract `chat.notes`), whose line is read off their opening tag's attributes. */
const WIKI_CHAT_TAGS: ReadonlySet<string> = new Set(Object.values(WIKI_CHAT_NOTE_TAGS));

/** Each name once, in the order first seen, counted where it repeats. */
function countNames(names: string[]): string {
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  return [...counts].map(([name, n]) => (n > 1 ? `${name} ×${n}` : name)).join(', ');
}

/**
 * "list conditions ×2, session message" — what a recorded note holds, counted where it repeats.
 *
 * Named rather than merely counted: "2 blocks attached" tells the reader nothing about why the
 * reply mentions something they never asked about, which is the entire reason this line exists.
 *
 * Only a name. The note was told apart from the person's words by where the apiserver recorded it
 * ends (splitRecordedNote), so nothing here decides what is shown as theirs. Delivery can append
 * several blocks to one message, so each is named by its opening tag and skipped past its closing
 * one; an opening that is not one of Orbit's blocks is still named, generically.
 *
 * The wiki context says how many notes rode along, off the count the block itself carries
 * (`<orbit_wiki_context entries="3">`, wiki-push.ts) — "Wiki context · 3 entries". Counted here
 * rather than by reading the block's lines, so the event can be named without parsing its entries.
 *
 * A wiki chat's blocks are named the same way, off their opening tag's attributes
 * (`wikiChatNoteLabel`, wiki contract `chat.notes`): "Wiki selection · 3.1 §3 · 1 sentence · 2 sources".
 * One whose tag lacks what its line needs is named generically, as any block this does not know. The
 * chat's own words to its agent (`<orbit_wiki_chat>`, on its first message) are not named: they are
 * not something the owner attached, so the line lists the page and the selection the composer showed
 * and a first message sent with neither names nothing.
 */
export function describeNote(note: string): string {
  const names: string[] = [];
  let rest = note.trim();
  while (rest) {
    const tag = /^<([\w-]+)[\s>]/.exec(rest)?.[1];
    if (tag === WIKI_CONTEXT_TAG) {
      const count = /^<orbit_wiki_context\s+entries="(\d+)"/.exec(rest)?.[1];
      names.push(count ? `Wiki context · ${count} entries` : 'Wiki context');
    } else if (tag === WIKI_CHAT_NOTE_TAGS.chat || (tag && UNNAMED_TAGS.has(tag))) {
      // Skipped past below, unnamed.
    } else if (tag && WIKI_CHAT_TAGS.has(tag)) {
      const chatNote = parseWikiChatNoteTag(rest);
      names.push(chatNote ? wikiChatNoteLabel(chatNote) : 'context');
    } else {
      names.push(tag && Object.hasOwn(TAG_LABEL, tag) ? TAG_LABEL[tag] : 'context');
    }
    const close = tag ? rest.indexOf(`\n</${tag}>`) : -1;
    if (close < 0) break;
    rest = rest.slice(close + `\n</${tag}>`.length).trim();
  }
  return countNames(names);
}
