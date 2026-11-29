import { BadRequestException } from '@nestjs/common';
import { AgentProvider } from '@orbit/shared';

export interface ReclaimRuntimeInput {
  provider: AgentProvider;
  sessionId: string;
  runtimeSessionId?: string | null;
}

export interface ReclaimRuntimeIds {
  sessionUuid: string;
  runtimeSessionId?: string;
}

export function reclaimRuntimeIds(input: ReclaimRuntimeInput): ReclaimRuntimeIds | null {
  const runtimeSessionId = input.runtimeSessionId ?? undefined;
  if (input.provider === AgentProvider.CLAUDE) {
    if (!runtimeSessionId) return null;
    return {
      sessionUuid: runtimeSessionId,
      runtimeSessionId,
    };
  }

  // Codex, Kimi, OpenCode, Antigravity, DeepSeek Harness and Cursor CLI create their runtime thread
  // after process initialization. If a runner restarts before that, reclaim with the Orbit session id and start
  // a fresh thread.
  return {
    sessionUuid: runtimeSessionId ?? input.sessionId,
    runtimeSessionId,
  };
}

/** The most sessions one page of the reclaim snapshot holds, whatever a runner asks for. */
export const RECLAIM_PAGE_MAX = 500;

export interface ReclaimPage {
  /** The last session id of the page before, already a UUID (PublicIdPipe); absent for the first page. */
  after?: string;
  limit: number;
}

/**
 * The page of GET /runner/sessions/reclaim a runner asked for, or null for the whole snapshot: an older runner sends no
 * `limit`. `after` without `limit` names no page, so it is refused rather than read as the whole snapshot from there.
 */
export function reclaimPage(after: string | undefined, limit: string | undefined): ReclaimPage | null {
  if (limit === undefined) {
    if (after !== undefined) throw new BadRequestException('after is only read with limit');
    return null;
  }
  if (!/^[1-9][0-9]*$/.test(limit)) throw new BadRequestException('limit must be a whole number from 1');
  return { ...(after ? { after } : {}), limit: Math.min(Number(limit), RECLAIM_PAGE_MAX) };
}
