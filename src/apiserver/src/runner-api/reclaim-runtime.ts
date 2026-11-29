import { BadRequestException } from '@nestjs/common';
import { AgentExecConfig, AgentProvider, RECLAIM_COLD_CONFIG_ON_CLAIM_V1, RunStatus } from '@orbit/shared';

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
