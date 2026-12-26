import { t as englishT, type createTranslator, type SessionMessageCard } from '@orbit/shared';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/**
 * Another Orbit session's message, as the control plane recorded who sent it beside the turn's echo
 * (`sessionMessage`, apiserver sessions/session-message.ts) — the reading `SessionMessageCard` is
 * drawn from.
 *
 * `session_send` and `project_send` write a turn into this conversation that the account owner did
 * not type, and without this the turn was drawn as the owner's own bubble. The sender is the
 * server's to record, from the caller's own identity; a payload that is not a card parses as NOTHING
 * rather than as half a card, so every turn the owner typed — and every turn stored before the
 * payload existed — keeps the reading it has always had. Nothing is read out of the text.
 */
export function parseSessionMessage(payload: unknown): SessionMessageCard | null {
  const raw = (payload as { sessionMessage?: unknown } | null)?.sessionMessage;
  if (!raw || typeof raw !== 'object') return null;
  const card = raw as Record<string, unknown>;
  // A card names the session that sent it: that is what makes it one.
  if (typeof card.fromSessionId !== 'string' || card.fromSessionId === '') return null;
  return {
    fromSessionId: card.fromSessionId,
    fromTitle: typeof card.fromTitle === 'string' ? card.fromTitle : '',
    fromAgentName: typeof card.fromAgentName === 'string' ? card.fromAgentName : '',
    ...(typeof card.fromTaskId === 'string' && card.fromTaskId !== '' ? { fromTaskId: card.fromTaskId } : {}),
    ...(typeof card.requestId === 'string' && card.requestId !== '' ? { requestId: card.requestId } : {}),
  };
}

/** What a session with no title is called where its title would be. */
export const SESSION_MESSAGE_UNTITLED = englishT('sessions.listUntitled');

/** The sending session as the card names it: its title, or what an untitled one is called. */
export function sessionMessageTitle(card: Pick<SessionMessageCard, 'fromTitle'>, t: TranslateFn = englishT): string {
  return card.fromTitle.trim() || t('sessions.listUntitled');
}

/** The block delivery appends after another session's message (apiserver `sessionMessageBlock`). */
const SESSION_MESSAGE_BLOCK = /<orbit-session-message\b[^>]*>[\s\S]*?<\/orbit-session-message>/g;
/** The block's sentence for a sender that may do less than this session (apiserver `narrowerSenderNote`). */
const NARROWER_SENDER = /The sender runs in (\S+), which is narrower than this session's (\S+)\./;

const MODE_KEYS = {
  default: 'sessions.pickerModeDefault',
  plan: 'sessions.pickerModePlan',
  acceptEdits: 'sessions.pickerModeAcceptEdits',
  auto: 'sessions.pickerModeAuto',
  dontAsk: 'sessions.pickerModeDontAsk',
  bypassPermissions: 'sessions.pickerModeBypass',
} as const;

/** A permission mode as the mode picker names it; a mode this client does not know, as sent. */
function modeLabel(mode: string, t: TranslateFn): string {
  const key: (typeof MODE_KEYS)[keyof typeof MODE_KEYS] | undefined = MODE_KEYS[mode as keyof typeof MODE_KEYS];
  return key ? t(key) : mode;
}

/** The card's line for a sender that runs narrower than this session (board session-message-attached-line ③). */
export function sessionMessageNarrower(from: string, to: string, t: TranslateFn = englishT): string {
  return t('sessions.messageNarrower', { from: modeLabel(from, t), to: modeLabel(to, t) });
}

/** The sender's narrower permission mode, read only from the recorded session-message block. */
export function parseSessionMessageNarrower(note: string | null | undefined, t: TranslateFn = englishT): string | null {
  if (!note) return null;
  const blocks = note.match(SESSION_MESSAGE_BLOCK) ?? [];
  const narrower = blocks.map((block) => NARROWER_SENDER.exec(block)).find((m) => m != null);
  return narrower ? sessionMessageNarrower(narrower[1], narrower[2], t) : null;
}
