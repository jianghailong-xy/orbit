import { describe, expect, it } from 'vitest';
import { AgentProvider } from './enums';
import {
  PROVIDER_TRANSPORTS,
  SESSION_ANTIGRAVITY_STEER_V1,
  SESSION_CODEX_STEER_V1,
  SESSION_CURRENT_WORK_ROUTING_V1,
  SESSION_DSH_STEER_V1,
  SESSION_KIMI_STEER_V1,
  SESSION_PI_STEER_V1,
  runtimeTakesMidTurnSteer,
  supportsMidTurnSteer,
  supportsTargetBoundCurrentWorkSteer,
} from './providerTransport';

/**
 * Which runtimes a message may be written INTO the running turn for, and on whose word.
 *
 * The answer decides a `steer` before the turn is filed. Get it wrong upward and the message
 * is leased by a session loop with no case for it — and a steer's lease is never reclaimed,
 * so it is gone. Get it wrong downward and the message merely queues, which is what it always
 * did. Every default below therefore falls the second way.
 */

const DECLARED = [
  SESSION_CODEX_STEER_V1,
  SESSION_ANTIGRAVITY_STEER_V1,
  SESSION_KIMI_STEER_V1,
  SESSION_DSH_STEER_V1,
  SESSION_PI_STEER_V1,
];

describe('runtimeTakesMidTurnSteer', () => {
  it('offers Steer for the runtimes that can be written into mid-turn, whatever their runner said', () => {
    // A client cannot see what the runner declared; the server asks it and refuses an old one.
    expect(runtimeTakesMidTurnSteer(AgentProvider.CLAUDE)).toBe(true);
    expect(runtimeTakesMidTurnSteer(AgentProvider.CODEX)).toBe(true);
    expect(runtimeTakesMidTurnSteer(AgentProvider.ANTIGRAVITY)).toBe(true);
    expect(runtimeTakesMidTurnSteer(AgentProvider.KIMI)).toBe(true);
    expect(runtimeTakesMidTurnSteer(AgentProvider.DSH)).toBe(true);
    expect(runtimeTakesMidTurnSteer(AgentProvider.PI)).toBe(true);
  });

  it('never offers it where a mid-turn message can only queue', () => {
    for (const runtime of [AgentProvider.OPENCODE, AgentProvider.CURSOR, AgentProvider.GROK, 'gemini']) {
      expect(runtimeTakesMidTurnSteer(runtime), runtime).toBe(false);
    }
  });
});

describe('supportsMidTurnSteer', () => {
  it('lets claude steer on any runner that speaks the kind at all', () => {
    // Claude's mid-turn delivery shipped WITH the steer kind, so every runner in the field
    // already does this. Requiring a new declaration would withdraw a working feature from
    // the entire installed fleet on the day the control plane deployed.
    expect(supportsMidTurnSteer(AgentProvider.CLAUDE)).toBe(true);
    expect(supportsMidTurnSteer(AgentProvider.CLAUDE, [])).toBe(true);
  });

  it('lets codex steer only on a runner that has declared it', () => {
    expect(supportsMidTurnSteer(AgentProvider.CODEX, DECLARED)).toBe(true);
    // A runner that predates `turn/steer` refuses every steer handed to it, loudly. Filing one
    // for it would turn today's quiet queueing into a visible failure on every mid-turn message.
    expect(supportsMidTurnSteer(AgentProvider.CODEX, [])).toBe(false);
    expect(supportsMidTurnSteer(AgentProvider.CODEX, ['session-worktree-ops-v1'])).toBe(false);
  });

  it('treats an unknown capability set as not declared, never as permission', () => {
    // Nothing to consult — no runner assigned yet, or a caller that cannot see one. The
    // message queues, exactly as it does today.
    expect(supportsMidTurnSteer(AgentProvider.CODEX)).toBe(false);
  });

  it('keeps cursor and opencode queueing however capable the runner claims to be', () => {
    // The bug this closes was deriving the answer from the transport. Codex and cursor are both
    // json-rpc; only runtimes with a mid-turn delivery call steer.
    expect(PROVIDER_TRANSPORTS[AgentProvider.CURSOR]).toBe(PROVIDER_TRANSPORTS[AgentProvider.CODEX]);
    expect(supportsMidTurnSteer(AgentProvider.CURSOR, DECLARED)).toBe(false);
    expect(supportsMidTurnSteer(AgentProvider.OPENCODE, DECLARED)).toBe(false);
  });

  it('lets dsh steer only on a runner that has declared session-dsh-steer-v1', () => {
    expect(PROVIDER_TRANSPORTS[AgentProvider.DSH]).toBe('json-rpc');
    expect(supportsMidTurnSteer(AgentProvider.DSH)).toBe(false);
    expect(supportsMidTurnSteer(AgentProvider.DSH, [])).toBe(false);
    expect(supportsMidTurnSteer(AgentProvider.DSH, [SESSION_CODEX_STEER_V1])).toBe(false);
    expect(supportsMidTurnSteer(AgentProvider.DSH, [SESSION_DSH_STEER_V1])).toBe(true);
    expect(supportsMidTurnSteer(AgentProvider.DSH, [` ${SESSION_DSH_STEER_V1.toUpperCase()} `])).toBe(true);
  });

  it('lets kimi steer only on a runner that has declared session-kimi-steer-v1', () => {
    expect(PROVIDER_TRANSPORTS[AgentProvider.KIMI]).toBe('json-rpc');
    expect(supportsMidTurnSteer(AgentProvider.KIMI)).toBe(false);
    expect(supportsMidTurnSteer(AgentProvider.KIMI, [])).toBe(false);
    expect(supportsMidTurnSteer(AgentProvider.KIMI, [SESSION_CODEX_STEER_V1])).toBe(false);
    expect(supportsMidTurnSteer(AgentProvider.KIMI, [SESSION_KIMI_STEER_V1])).toBe(true);
    expect(supportsMidTurnSteer(AgentProvider.KIMI, [` ${SESSION_KIMI_STEER_V1.toUpperCase()} `])).toBe(true);
  });

  it('lets antigravity steer only on a runner that has declared session-antigravity-steer-v1', () => {
    expect(PROVIDER_TRANSPORTS[AgentProvider.ANTIGRAVITY]).toBe('json-rpc');
    expect(supportsMidTurnSteer(AgentProvider.ANTIGRAVITY)).toBe(false);
    expect(supportsMidTurnSteer(AgentProvider.ANTIGRAVITY, [])).toBe(false);
    expect(supportsMidTurnSteer(AgentProvider.ANTIGRAVITY, [SESSION_CODEX_STEER_V1])).toBe(false);
    expect(supportsMidTurnSteer(AgentProvider.ANTIGRAVITY, [SESSION_ANTIGRAVITY_STEER_V1])).toBe(true);
    expect(supportsMidTurnSteer(AgentProvider.ANTIGRAVITY, [` ${SESSION_ANTIGRAVITY_STEER_V1.toUpperCase()} `])).toBe(true);
  });

  it('lets pi steer only on a runner that has declared session-pi-steer-v1', () => {
    expect(PROVIDER_TRANSPORTS[AgentProvider.PI]).toBe('json-rpc');
    expect(supportsMidTurnSteer(AgentProvider.PI)).toBe(false);
    expect(supportsMidTurnSteer(AgentProvider.PI, [])).toBe(false);
    expect(supportsMidTurnSteer(AgentProvider.PI, [SESSION_CODEX_STEER_V1])).toBe(false);
    expect(supportsMidTurnSteer(AgentProvider.PI, [SESSION_PI_STEER_V1])).toBe(true);
    expect(supportsMidTurnSteer(AgentProvider.PI, [` ${SESSION_PI_STEER_V1.toUpperCase()} `])).toBe(true);
  });

  it('says no to a runtime it has never heard of', () => {
    // A configured (BYOK) slug reaches here only through execRuntime; anything else is a
    // runtime this build does not know, and an unknown engine cannot be written to mid-turn.
    expect(supportsMidTurnSteer('some-openai-endpoint', DECLARED)).toBe(false);
  });

  it('reads a declaration the way the runner header is parsed', () => {
    // Runner.capabilities is stored lowercased and trimmed (parseRunnerCapabilities); matching
    // the same way keeps a header read and a stored read from disagreeing about one runner.
    expect(supportsMidTurnSteer(AgentProvider.CODEX, [` ${SESSION_CODEX_STEER_V1.toUpperCase()} `])).toBe(true);
  });
});

describe('supportsTargetBoundCurrentWorkSteer', () => {
  const ROUTING = [SESSION_CURRENT_WORK_ROUTING_V1];

  it('requires routing-v1 for Claude while leaving its legacy steer capability unchanged', () => {
    expect(supportsTargetBoundCurrentWorkSteer(AgentProvider.CLAUDE, [])).toBe(false);
    expect(supportsTargetBoundCurrentWorkSteer(AgentProvider.CLAUDE, ROUTING)).toBe(true);
    expect(supportsMidTurnSteer(AgentProvider.CLAUDE, [])).toBe(true);
  });

  it('requires both routing-v1 and native turn/steer for Codex', () => {
    expect(supportsTargetBoundCurrentWorkSteer(AgentProvider.CODEX, ROUTING)).toBe(false);
    expect(supportsTargetBoundCurrentWorkSteer(
      AgentProvider.CODEX,
      [...ROUTING, SESSION_CODEX_STEER_V1],
    )).toBe(true);
  });

  it('requires both routing-v1 and session-antigravity-steer-v1 for Antigravity', () => {
    expect(supportsTargetBoundCurrentWorkSteer(AgentProvider.ANTIGRAVITY, ROUTING)).toBe(false);
    expect(supportsTargetBoundCurrentWorkSteer(
      AgentProvider.ANTIGRAVITY,
      [...ROUTING, SESSION_ANTIGRAVITY_STEER_V1],
    )).toBe(true);
  });

  it('requires both routing-v1 and session-kimi-steer-v1 for Kimi', () => {
    expect(supportsTargetBoundCurrentWorkSteer(AgentProvider.KIMI, ROUTING)).toBe(false);
    expect(supportsTargetBoundCurrentWorkSteer(
      AgentProvider.KIMI,
      [...ROUTING, SESSION_KIMI_STEER_V1],
    )).toBe(true);
  });

  it('requires both routing-v1 and session-dsh-steer-v1 for DSH', () => {
    expect(supportsTargetBoundCurrentWorkSteer(AgentProvider.DSH, ROUTING)).toBe(false);
    expect(supportsTargetBoundCurrentWorkSteer(
      AgentProvider.DSH,
      [...ROUTING, SESSION_DSH_STEER_V1],
    )).toBe(true);
  });

  it('requires both routing-v1 and session-pi-steer-v1 for PI', () => {
    expect(supportsTargetBoundCurrentWorkSteer(AgentProvider.PI, ROUTING)).toBe(false);
    expect(supportsTargetBoundCurrentWorkSteer(
      AgentProvider.PI,
      [...ROUTING, SESSION_PI_STEER_V1],
    )).toBe(true);
  });

  it('rejects runtimes without a target fence', () => {
    const all = [
      ...ROUTING,
      SESSION_CODEX_STEER_V1,
      SESSION_ANTIGRAVITY_STEER_V1,
      SESSION_KIMI_STEER_V1,
      SESSION_DSH_STEER_V1,
    ];
    expect(supportsTargetBoundCurrentWorkSteer(AgentProvider.OPENCODE, all)).toBe(false);
    expect(supportsTargetBoundCurrentWorkSteer(AgentProvider.CURSOR, all)).toBe(false);
  });
});
