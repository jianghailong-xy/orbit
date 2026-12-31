import type {
  createTranslator,
  LandingHoldDto,
  LandingHoldLineDto,
  LandingHoldMergeFirstCost,
  MergeFirstBody,
  MergeFirstResponse,
  QueuedMergeSkip,
} from '@orbit/shared';
import type { QueryClient } from '@tanstack/react-query';
import { api } from '../api';

/**
 * Hold main (docs/landing-hold-design.md §6): one landing keeps its target branch to itself while it is checked, and
 * other merges wait in line. The names read here are docs/design/parallel-landing-queue.md §3.12.6. While the switch is
 * off the server sends none of them, and nothing is drawn.
 */

type TranslateFn = ReturnType<typeof createTranslator>['t'];

export const landingHoldLineQuery = (holdId: string) => ({
  queryKey: ['landing-hold', holdId] as const,
  meta: { entities: ['project', 'session'] },
  queryFn: () => api<LandingHoldLineDto>(`/landing-holds/${encodeURIComponent(holdId)}`),
});

const post = <T,>(path: string, body?: unknown) => api<T>(path, { method: 'POST', ...(body ? { body } : {}) });
const at = (holdId: string) => `/landing-holds/${encodeURIComponent(holdId)}`;

export const startLandingHold = (projectId: string, candidateId: string, limitMinutes: number) =>
  post<LandingHoldDto>(`/projects/${encodeURIComponent(projectId)}/landings/${encodeURIComponent(candidateId)}/hold`, { limitMinutes });
export const approveLandingHold = (holdId: string, limitMinutes: number) => post<LandingHoldDto>(`${at(holdId)}/approve`, { limitMinutes });
export const declineLandingHold = (holdId: string) => post<LandingHoldDto>(`${at(holdId)}/decline`);
export const extendLandingHold = (holdId: string, minutes: number) => post<LandingHoldDto>(`${at(holdId)}/extend`, { minutes });
export const releaseLandingHold = (holdId: string) => post<LandingHoldDto>(`${at(holdId)}/release`);
export const mergeFirst = (holdId: string, body: MergeFirstBody) => post<MergeFirstResponse>(`${at(holdId)}/merge-first`, body);
export const cancelQueuedMerge = (sessionId: string) => post(`/sessions/${encodeURIComponent(sessionId)}/queued-merge/cancel`);
export const includeNewerCommits = (sessionId: string) => post(`/sessions/${encodeURIComponent(sessionId)}/queued-merge/include-newer`);

/** Everything on screen that says something about a hold. */
export const refreshHolds = (qc: QueryClient) => Promise.all(
  [['landing-hold'], ['project-landings'], ['session']].map((queryKey) => qc.invalidateQueries({ queryKey })),
);

/** “Title”, "another member's work" or "another landing"; `lead` when a sentence starts with it. */
export function heldWork(work: { title: string | null; private: boolean }, t: TranslateFn, lead = false): string {
  if (work.private) return t(lead ? 'projects.holdWorkPrivate' : 'projects.checkoutHeldPrivate');
  if (work.title) return t('projects.checkoutHeldWork', { title: work.title });
  return t(lead ? 'projects.holdWorkAnother' : 'projects.checkoutHeldAnother');
}

/** "16:36" on the reader's clock, as the main checkout's own line writes it. */
export const holdTime = (at: string | number): string =>
  new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' }).format(new Date(at));

export function minutesLabel(minutes: number, t: TranslateFn): string {
  if (minutes < 60) return t('projects.holdMinutes', { minutes: String(minutes) });
  if (minutes % 60 === 0) return t('projects.holdHours', { count: minutes / 60 });
  return t('projects.holdHoursMinutes', { hours: String(Math.floor(minutes / 60)), minutes: String(minutes % 60) });
}

/** Every half hour up to `max`, with the proposed limit among them. */
export function limitChoices(proposed: number, max: number): number[] {
  const steps = Array.from({ length: Math.floor(max / 30) }, (_, n) => (n + 1) * 30);
  return [...new Set([...steps, Math.min(proposed, max)])].sort((a, b) => a - b);
}

/** How much to add for one more round: whole half hours, within the 180 minutes the server takes. */
export const minutesForARound = (cost: LandingHoldMergeFirstCost): number =>
  Math.min(180, Math.max(30, Math.ceil(((cost.checkMinutes ?? 0) - cost.minutesLeft) / 30) * 30));

const SKIP_WORDS = {
  RUNNER_OFFLINE: 'projects.holdSkipOffline',
  NOT_CLAIMED: 'projects.holdSkipNotClaimed',
  TURN_RUNNING: 'projects.holdSkipTurn',
  BUSY: 'projects.holdSkipBusy',
} as const satisfies Record<QueuedMergeSkip, string>;
export const skipWords = (reason: QueuedMergeSkip | null, t: TranslateFn): string => t(SKIP_WORDS[reason ?? 'NOT_CLAIMED']);

/** How a hold ended: what happened to the landing, then what the branch does now. Null for one that has not ended. */
export function holdResult(hold: LandingHoldDto, landingOver: boolean, t: TranslateFn): { title: string; body: string } | null {
  if (hold.state !== 'DRAINING' && hold.state !== 'FREE') return null;
  const [work, branch] = [heldWork(hold.heldFor, t, true), hold.branch];
  const title = hold.reason === 'SWITCHED_OFF' ? t('projects.holdResultSwitchedOff')
    : hold.reason === 'OWNER_NO_ANSWER' ? t('projects.holdResultNoAnswer', { work })
      : hold.reason === 'CONFLICT' ? t('projects.holdResultConflict', { work, branch })
        : hold.outcome === 'LANDED' ? t('projects.holdResultLanded', { work })
          : hold.outcome === 'FAILED' ? t('projects.holdResultFailed', { work })
            : hold.outcome === 'EXPIRED' ? t('projects.holdResultExpired', { work })
              : hold.outcome === 'PULL_REQUEST' ? t('projects.holdResultPullRequest', { work })
                : hold.outcome === 'RELEASED' ? t('projects.holdResultReleased', { work, branch })
                  : t('projects.holdResultCancelled', { work });
  const landed = hold.outcome === 'LANDED';
  const next = hold.waitingCount > 0 ? t('projects.holdResultNext', { count: hold.waitingCount }) : null;
  return {
    title,
    body: [
      landed && next ? null : t('projects.holdFree', { branch }),
      landingOver || hold.outcome === 'PULL_REQUEST' ? null : t('projects.holdResultGoesOn'),
      next,
    ].filter(Boolean).join(' '),
  };
}

// "Don't extend" writes nothing on the server: this browser stops asking until the end time changes.
const DECLINED_KEY = 'orbit.landing-hold.not-extended';
export function extensionDeclined(hold: LandingHoldDto): boolean {
  try { return localStorage.getItem(DECLINED_KEY) === `${hold.id} ${hold.heldUntil}`; } catch { return false; }
}
export function declineExtension(hold: LandingHoldDto): void {
  try { localStorage.setItem(DECLINED_KEY, `${hold.id} ${hold.heldUntil}`); } catch { /* asked again on the next visit */ }
}
