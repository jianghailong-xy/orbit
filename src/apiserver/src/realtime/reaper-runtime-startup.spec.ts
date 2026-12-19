import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RunStatus } from '@orbit/shared';
import { AgentProvider } from '@orbit/shared';
import { ReaperService } from './reaper.service';

function runningSession(overrides: Record<string, unknown> = {}) {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    taskId: null,
    assignedRunnerId: '22222222-2222-4222-8222-222222222222',
    turnState: 'IN_FLIGHT', status: RunStatus.RUNNING,
    provider: AgentProvider.OPENCODE,
    runtimeSessionId: null,
    claudeSessionId: null,
    // Past OpenCode's 6 minutes, and so past every other dynamic engine's 2.
    lastTurnAt: new Date(Date.now() - 7 * 60_000),
    cancelRequestedAt: null,
    endReason: null,
    task: null,
    workspace: { provider: AgentProvider.CLAUDE },
    assignedRunner: { status: 'ONLINE', lastHeartbeatAt: new Date() },
    ...overrides,
  };
}

test('reaper applies the startup watchdog to OpenCode sessions', async () => {
  const prisma = {
    session: { findMany: async () => [runningSession()] },
    // No runner restart cut any of these turns (runtime-startup-clock.ts).
    runEvent: { findMany: async () => [] },
    // No turn of work on record: the watchdog counts from lastTurnAt, as before the checkout clock.
    conversationTurn: { findFirst: async () => null },
  } as never;
  const service = new ReaperService(prisma, {} as never);
  const finalized: unknown[][] = [];
  const sweepable = service as unknown as {
    sweep(): Promise<void>;
    forceFinalize(...args: unknown[]): Promise<void>;
  };
  sweepable.forceFinalize = async (...args: unknown[]) => {
    finalized.push(args);
  };

  await sweepable.sweep();

  assert.deepEqual(finalized, [
    [
      '11111111-1111-4111-8111-111111111111',
      '22222222-2222-4222-8222-222222222222',
      null,
      'opencode runtime not initialized',
      {
        expectedTurnStates: ['IN_FLIGHT'],
        onlyIfNotCancelling: true,
        // The attempt was lost rather than judged, and that is what the project's item records.
        taskFailure: 'ATTEMPT_LOST_RUNTIME_NOT_INITIALIZED',
        // Released for a runtime that never came up.
        // The turn the runtime never came up for carries the failure (design §12.1 W3), with its code (migration 2316).
        carryingTurn: { outcome: 'FAILED', orLatest: false, failureCode: 'RUNTIME_NOT_INITIALIZED' },
        // Orbit's own fault: sent once more when nothing had run under the turn (sessions/harness-retry.ts).
        harnessRetry: true,
      },
    ],
  ]);
});

test('reaper leaves initialized OpenCode and uninitialized Claude sessions alone', async () => {
  const prisma = {
    session: {
      findMany: async () => [
        runningSession({ runtimeSessionId: 'opencode-runtime-1' }),
        runningSession({
          id: '33333333-3333-4333-8333-333333333333',
          provider: AgentProvider.CLAUDE,
        }),
      ],
    },
    // No runner restart cut any of these turns (runtime-startup-clock.ts).
    runEvent: { findMany: async () => [] },
    // No turn of work on record: the watchdog counts from lastTurnAt, as before the checkout clock.
    conversationTurn: { findFirst: async () => null },
  } as never;
  const service = new ReaperService(prisma, {} as never);
  const finalized: unknown[][] = [];
  const sweepable = service as unknown as {
    sweep(): Promise<void>;
    forceFinalize(...args: unknown[]): Promise<void>;
  };
  sweepable.forceFinalize = async (...args: unknown[]) => {
    finalized.push(args);
  };

  await sweepable.sweep();

  assert.deepEqual(finalized, []);
});

test('reaper applies the startup watchdog to Antigravity sessions that never reported init', async () => {
  // agy reports its conversation id in its init event (contract §2.2); a running session that has
  // still not received one long after its claim is a process that never came up.
  const prisma = {
    session: {
      findMany: async () => [
        runningSession({ provider: AgentProvider.ANTIGRAVITY }),
        runningSession({
          id: '33333333-3333-4333-8333-333333333333',
          provider: AgentProvider.ANTIGRAVITY,
          runtimeSessionId: 'agy-conversation-1',
        }),
      ],
    },
    // No runner restart cut any of these turns (runtime-startup-clock.ts).
    runEvent: { findMany: async () => [] },
    // No turn of work on record: the watchdog counts from lastTurnAt, as before the checkout clock.
    conversationTurn: { findFirst: async () => null },
  } as never;
  const service = new ReaperService(prisma, {} as never);
  const finalized: unknown[][] = [];
  const sweepable = service as unknown as {
    sweep(): Promise<void>;
    forceFinalize(...args: unknown[]): Promise<void>;
  };
  sweepable.forceFinalize = async (...args: unknown[]) => {
    finalized.push(args);
  };

  await sweepable.sweep();

  // Only the one without a conversation id; the other is initialized and merely slow.
  assert.deepEqual(finalized, [
    [
      '11111111-1111-4111-8111-111111111111',
      '22222222-2222-4222-8222-222222222222',
      null,
      'antigravity runtime not initialized',
      {
        expectedTurnStates: ['IN_FLIGHT'],
        onlyIfNotCancelling: true,
        taskFailure: 'ATTEMPT_LOST_RUNTIME_NOT_INITIALIZED',
        // Released for a runtime that never came up.
        // The turn the runtime never came up for carries the failure (design §12.1 W3), with its code (migration 2316).
        carryingTurn: { outcome: 'FAILED', orLatest: false, failureCode: 'RUNTIME_NOT_INITIALIZED' },
        // Orbit's own fault: sent once more when nothing had run under the turn (sessions/harness-retry.ts).
        harnessRetry: true,
      },
    ],
  ]);
});
