import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AgentExecConfig, AgentProvider, RECLAIM_COLD_CONFIG_ON_CLAIM_V1, RunStatus } from '@orbit/shared';

import { TurnState, turnStateFilter, turnStateOfWord } from '../sessions/session-turn-state';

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

/** The words a reclaim's `status` may name: the held ones, the only words a reclaim row reads. */
const RECLAIM_STATUS_WORDS: ReadonlySet<string> = new Set([
  RunStatus.RUNNING, RunStatus.PENDING, RunStatus.AWAITING_INPUT, RunStatus.INTERRUPTED,
]);

/**
 * The rows of GET /runner/sessions/reclaim a runner asked for by `status` (comma-separated held words), as a filter on
 * the session, or undefined for every open row: an older runner sends none. A runner restarting asks for the RUNNING and
 * PENDING rows first, which somebody may be waiting on, and opens its claim loop on them alone; the rest it reads in the
 * background (runner-go reclaimWaitedOnSessions). Its check for a claim committed after its request was given up on
 * asks for the RUNNING rows only. On 2026-11-29 a runner holding 65,535 open idle sessions read its whole snapshot in
 * four minutes, twice, before its first claim. A word that is not a held one is refused rather than read as none.
 */
export function reclaimStatusFilter(status: string | undefined): Prisma.SessionWhereInput | undefined {
  if (status === undefined) return undefined;
  const words = status.split(',').map((word) => word.trim()).filter((word) => word !== '');
  if (words.length === 0 || words.some((word) => !RECLAIM_STATUS_WORDS.has(word))) {
    throw new BadRequestException('status must name held session words: RUNNING, PENDING, AWAITING_INPUT, INTERRUPTED');
  }
  const states = [...new Set(words.map((word): TurnState | null => turnStateOfWord(word)))];
  return turnStateFilter(states);
}

/**
 * The exec config a reclaim row carries (ReclaimSession.agent). A row the runner keeps cold — any status but RUNNING or
 * blank — never starts its engine from it: the claim that wakes it brings the config the engine runs with. So a runner
 * that declares RECLAIM_COLD_CONFIG_ON_CLAIM_V1, whose cold supervisor takes its env from that claim as well, is sent
 * the scalars alone: no tools, no prompts and no env, which carries the session's provider keys. A RUNNING or blank row
 * is respawned from this config, and a runner without the capability reads its env before any claim: both keep it whole.
 */
export function reclaimExecConfig(
  config: AgentExecConfig,
  status: RunStatus | undefined,
  runnerCapabilities: readonly string[] | undefined,
): AgentExecConfig {
  if (!status || status === RunStatus.RUNNING || !runnerCapabilities?.includes(RECLAIM_COLD_CONFIG_ON_CLAIM_V1)) {
    return config;
  }
  const scalars: AgentExecConfig = { ...config, allowedTools: [], disallowedTools: [] };
  delete scalars.systemPrompt;
  delete scalars.appendSystemPrompt;
  delete scalars.env;
  return scalars;
}
