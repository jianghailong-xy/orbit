/**
 * Continuing a stopped session on another engine (docs/limit-engine-switch-design.md): which sessions may, and what the
 * switch leaves for the runner. The session stays the same one, in the same checkout; its next engine starts a new
 * conversation from Orbit's record of the old one, as a session moved by handoff does (session-move.ts).
 */
import { ConflictException } from '@nestjs/common';
import { type AgentProvider, ENGINE_CLI_NAMES, type SessionHandoffSeed } from '@orbit/shared';
import type { Session } from '@prisma/client';

import { isReleased } from '../common/session-release';
import { sessionHandoffSeedOf } from './session-move';

/** The runner tells the new engine the session was switched, and rebuilds another engine's tool calls for Claude
 *  (runner session_handoff.go). */
export const SESSION_ENGINE_SWITCH_V1 = 'session-engine-switch/v1';

export type EngineSwitchRefusalCode =
  | 'ENGINE_SWITCH_NOT_OFFERED'
  | 'ENGINE_SWITCH_SESSION_BUSY'
  | 'ENGINE_SWITCH_RUNNER_TOO_OLD'
  | 'ENGINE_SWITCH_TARGET_UNAVAILABLE'
  | 'ENGINE_SWITCH_CHANGED';

export function engineSwitchRefused(code: EngineSwitchRefusalCode, message: string): ConflictException {
  return new ConflictException({ code, message });
}

/** Refuses a session that may not continue on another engine now. Asked before the switch and again under its lock. */
export function assertMaySwitchEngine(
  session: Pick<Session, 'openedBy' | 'taskId' | 'scheduleRunId' | 'scheduleChatAt' | 'wikiChatSpaceId' | 'helpAsk' | 'finishedAt'>,
  coordinates: boolean,
  runner: { name: string; displayName: string | null; capabilities: string[] } | null,
): void {
  // Each of these has its engine chosen by what opened it, not by the person in it.
  if (
    coordinates || session.openedBy !== 'PERSON' || session.taskId || session.scheduleRunId || session.scheduleChatAt
    || session.wikiChatSpaceId || session.helpAsk != null
  ) {
    throw engineSwitchRefused('ENGINE_SWITCH_NOT_OFFERED', "This kind of session can't continue on another engine.");
  }
  if (!isReleased(session)) {
    throw engineSwitchRefused('ENGINE_SWITCH_SESSION_BUSY', 'Stop the session first, then continue it on another engine.');
  }
  if (!runner?.capabilities.includes(SESSION_ENGINE_SWITCH_V1)) {
    const name = runner ? runner.displayName?.trim() || runner.name : 'the runner';
    throw engineSwitchRefused('ENGINE_SWITCH_RUNNER_TOO_OLD', `Update ${name} to continue this session on another engine.`);
  }
}

/** Whether the session's detail offers it (`canSwitchEngine`): assertMaySwitchEngine's own conditions, as an answer. */
export function maySwitchEngine(...args: Parameters<typeof assertMaySwitchEngine>): boolean {
  try {
    assertMaySwitchEngine(...args);
    return true;
  } catch {
    return false;
  }
}

/** The seed-from-record flag a switch writes. One still waiting from a move keeps where the code was left, and one from
 *  an earlier switch the engine whose conversation the record is of. */
export function seedAfterEngineSwitch(stored: unknown, from: AgentProvider): SessionHandoffSeed {
  const waiting = sessionHandoffSeedOf(stored);
  return { ...waiting, engine: waiting.engine ?? ENGINE_CLI_NAMES[from] };
}

/** The line the conversation shows where it changed engines. */
export function engineSwitchNotice(from: AgentProvider, to: AgentProvider, model: string | null | undefined): string {
  const on = model ? `${ENGINE_CLI_NAMES[to]} (${model})` : ENGINE_CLI_NAMES[to];
  return `Continued on ${on}. It ran on ${ENGINE_CLI_NAMES[from]} before.`;
}
