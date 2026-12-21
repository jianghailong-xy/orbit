import type { UiLanguage } from '@orbit/shared';
import { serverTranslator } from '../common/server-locale';

/** What an agent's own notification says on a lock screen, or null for "there is nothing to say". */
export interface AgentAlert {
  /** Alert body. The session's title is the alert *title*, so this carries only the agent's line. */
  body: string;
  /** Whether the agent's message was longer than a notification can carry and was cut. */
  truncated: boolean;
}

/**
 * Longest agent line worth pushing. A notification is a glance, not a transcript — the full text
 * stays in the session either way, and this is the one alert whose body is written by a model,
 * which will happily produce a paragraph. Wider than `settleAlert`'s 120-char error excerpt
 * because here the line IS the message rather than a hint at one.
 */
const MAX_BODY_CHARS = 200;

/**
 * Turn an agent's raw `notify` message into an alert body.
 *
 * Pure, so the edge cases are testable without Prisma or APNs, and separate from the delivery
 * decision (registered devices, the account's opt-out, the rate limit) which PushService owns.
 *
 * Whitespace is collapsed because a model writes for a transcript: a message with newlines and
 * indentation renders as one run-together line on a lock screen anyway, and collapsing it first is
 * what makes the truncation point mean something. Truncating rather than rejecting keeps a
 * too-long message from being silently worth nothing — the agent is told it was cut, and the
 * user still gets the first sentence, which is the part that decides whether they come look.
 */
export function agentAlert(message: string, options?: { coordinatorFallback?: boolean; locale?: UiLanguage }): AgentAlert | null {
  const collapsed = message.replace(/\s+/g, ' ').trim();
  if (!collapsed) return null;
  const full = options?.coordinatorFallback
    ? serverTranslator(options.locale ?? 'en').t('server.pushAgentMessageFallback', { body: collapsed })
    : collapsed;
  if (full.length <= MAX_BODY_CHARS) return { body: full, truncated: false };
  return { body: `${full.slice(0, MAX_BODY_CHARS - 1).trimEnd()}…`, truncated: true };
}
