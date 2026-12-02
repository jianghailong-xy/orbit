/**
 * `session.owner_last_sent_at` (migration 2097): when the account owner last sent this session a message of their
 * own. The share sheet orders a workspace's sessions by it; `updated_at`, `last_turn_at` and `listed_at` all move on
 * agent activity too, so a busy task run or coordinator sat above the conversations the person works in.
 *
 * It moves when:
 *  - a person's message arrives at the owner's own doors (`createTurn` / `resume` / `interrupt` with `listed`, which
 *    marks the turn `by_person`) with no outside sender — a guest's or a Feishu sender's is a person's but not the
 *    owner's — and no sender session: to that turn's `created_at`;
 *  - the owner opens a conversation at POST /sessions with no task (`create` with `ownerSent`): to its creation.
 *
 * Another session's message (session_send, project_send, a coordinator's), a SubAgent's or a background job's wake,
 * a watch's, a schedule's or a task's dispatch and the platform's own messages leave it alone.
 */
export function ownerSentColumns(
  turn: { createdAt: Date },
  sender: { listed?: boolean; externalSender?: unknown; senderSessionId?: string | null },
): { ownerLastSentAt?: Date } {
  return sender.listed === true && !sender.externalSender && !sender.senderSessionId
    ? { ownerLastSentAt: turn.createdAt }
    : {};
}
