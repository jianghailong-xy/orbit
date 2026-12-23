import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AgentExecConfig, AgentProvider, RECLAIM_COLD_CONFIG_ON_CLAIM_V1, RunStatus, toUuid } from '@orbit/shared';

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
  // A held word is a turn state's, or the parked one's (heldSessionWord): the only words a reclaim row reads.
  const held = (word: string) => turnStateOfWord(word) !== null || word === RunStatus.AWAITING_INPUT;
  if (words.length === 0 || !words.every(held)) {
    throw new BadRequestException('status must name held session words: RUNNING, PENDING, AWAITING_INPUT, INTERRUPTED');
  }
  const states = [...new Set(words.map((word): TurnState | null => turnStateOfWord(word)))];
  return turnStateFilter(states);
}

/**
 * The `scope` of GET /runner/sessions/reclaim: `needed` reads only the open rows a supervisor is needed for
 * (sessionNeededSql, docs/design/runner-sync-at-scale.md §5.2), and the answer says `scope: "needed"` so a runner can
 * tell this server from one that ignored the word and answered every row. Without it, every row, as an older runner
 * reads them. Any other word is refused rather than read as none. It is a filter of its own: with `status` or `ids`
 * beside it the request is refused, since neither is what a runner reading by need asks.
 */
export function reclaimScope(scope: string | undefined): 'needed' | undefined {
  if (scope === undefined) return undefined;
  if (scope !== 'needed') throw new BadRequestException('scope must be needed');
  return scope;
}

/** The most sessions one `ids=` of the reclaim names. */
export const RECLAIM_IDS_MAX = 200;

/**
 * The `ids` of GET /runner/sessions/reclaim, comma-separated (public ids or UUIDs), as UUIDs: exactly these rows, if
 * they are open and assigned to the runner asking, paged as the snapshot is. What only the runner knows makes a
 * session need a host — jobs it adopted across a self-update, events in a session's spool — so it names them (design
 * §5.2). An empty list, more than RECLAIM_IDS_MAX, or an id that is none is refused.
 */
export function reclaimIds(ids: string | undefined): string[] | undefined {
  if (ids === undefined) return undefined;
  const named = ids.split(',').map((id) => id.trim()).filter((id) => id !== '');
  if (named.length === 0) throw new BadRequestException('ids must name at least one session');
  if (named.length > RECLAIM_IDS_MAX) throw new BadRequestException(`ids names at most ${RECLAIM_IDS_MAX} sessions`);
  try {
    return [...new Set(named.map((id) => toUuid(id)))];
  } catch {
    throw new BadRequestException('ids must name sessions');
  }
}

/** Whether a reclaim row carries its config whole, provider keys included (reclaimExecConfig). */
export function reclaimCarriesConfig(status: RunStatus | undefined, runnerCapabilities: readonly string[] | undefined): boolean {
  return !status || status === RunStatus.RUNNING || !runnerCapabilities?.includes(RECLAIM_COLD_CONFIG_ON_CLAIM_V1);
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
  if (reclaimCarriesConfig(status, runnerCapabilities)) return config;
  const scalars: AgentExecConfig = { ...config, allowedTools: [], disallowedTools: [] };
  delete scalars.systemPrompt;
  delete scalars.appendSystemPrompt;
  delete scalars.env;
  return scalars;
}
