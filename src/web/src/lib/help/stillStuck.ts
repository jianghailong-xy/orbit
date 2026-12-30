import { queryOptions } from '@tanstack/react-query';
import type { HelpAskAdminResult, HelpAskStuck } from '@orbit/shared';
import { api } from '../../api';

// Still stuck (docs/mocks/help-center board 02 ② right frame, side note 5): what the card reads, and Ask your admin.

/** GET /api/help/ask/:id/stuck. */
export const helpAskStuckQuery = (askId: string) =>
  queryOptions({
    queryKey: ['help', 'ask', 'stuck', askId] as const,
    meta: { entities: ['workspace'] },
    queryFn: () => api<HelpAskStuck>(`/help/ask/${askId}/stuck`),
  });

// Telemetry must never block the composer.
export function recordStuck(askId: string, choice: 'retry'): void {
  void api(`/help/ask/${askId}/stuck`, { method: 'POST', body: { choice } }).catch(() => undefined);
}

/** POST /api/help/ask/:id/admin: the conversation, as the server holds it, as a task in an admin's own list. */
export const askYourAdmin = (askId: string) =>
  api<HelpAskAdminResult>(`/help/ask/${askId}/admin`, { method: 'POST' });
