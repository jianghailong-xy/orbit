import { createHash } from 'node:crypto';

/**
 * The namespace a failed landing is handed to its task's own work session in
 * (projects/landing-fix-turn.ts `landingFixTurnId`, docs/project-integration-line-contract.md §12.5 W6):
 * `landing-fix:v1:<jobId>` (v1) or `landing-fix:v1:<candidateId>` (Agent-First Landing Phase 2).
 * The one platform prefix that may revive an ended session — one that ended
 * because its task was done (sessions/platform-turn-revival.ts).
 *
 * In a module that imports nothing from the app, so the open-item, integration-job, and session modules
 * can read it without circular dependencies (`run-question.ts` → `project-open-item.ts`).
 */
export const LANDING_FIX_TURN_KEY_PREFIX = 'landing-fix:v1:';

/**
 * Deterministic copy UUID for an attachment copied into `sessionId` for a turn (`clientTurnId`) —
 * shared by `SessionsService` (`resentAttachmentId` / `expectedTurnAttachments` / `assertLinkableAttachments`)
 * and `landing-fix-handoff.ts` so copied `LANDING_VERIFIER` evidence attachments are immutable and
 * byte-for-byte identical across G6 replays.
 */
export function deterministicTurnAttachmentCopyId(
  sessionId: string,
  clientTurnId: string,
  sourceId: string,
): string {
  const b = createHash('sha256').update(`resend:${sessionId}:${clientTurnId}:${sourceId}`).digest();
  b[6] = (b[6] & 0x0f) | 0x80; // RFC 9562 version 8, "custom"
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.subarray(0, 16).toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
