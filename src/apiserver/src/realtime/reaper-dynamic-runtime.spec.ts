import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RunStatus } from '@orbit/shared';
import { AgentProvider } from '@orbit/shared';
import { ReaperService } from './reaper.service';

test('reaper keeps the short runtime-initialization watchdog for Kimi', async () => {
  const sessionId = '11111111-1111-4111-8111-111111111111';
  const runnerId = '22222222-2222-4222-8222-222222222222';
  const prisma = {
    session: {
      findMany: async () => [
        {
          id: sessionId,
          taskId: null,
          assignedRunnerId: runnerId,
          turnState: 'IN_FLIGHT', status: RunStatus.RUNNING,
          provider: AgentProvider.KIMI,
          providerBuiltin: true,
          // The watchdog asks the session's recorded engine (migration 0414), as every row carries it.
          engine: AgentProvider.KIMI,
          runtimeSessionId: null,
          lastTurnAt: new Date(Date.now() - 3 * 60_000),
          cancelRequestedAt: null,
          endReason: null,
          task: null,
          workspace: { provider: AgentProvider.KIMI },
          assignedRunner: { status: 'ONLINE', lastHeartbeatAt: new Date() },
        },
      ],
    },
    // No runner restart cut any of these turns (runtime-startup-clock.ts).
    runEvent: { findMany: async () => [] },
    // No turn of work on record: the watchdog counts from lastTurnAt, as before the checkout clock.
    conversationTurn: { findFirst: async () => null },
  } as never;
  const service = new ReaperService(prisma, {} as never);
  let failure: { id: string; reason: string } | undefined;
  (
    service as unknown as {
      forceFinalize(id: string, runnerId: string | null, taskId: string | null, reason: string): Promise<void>;
    }
  ).forceFinalize = async (id, _runnerId, _taskId, reason) => {
    failure = { id, reason };
  };

  await (service as unknown as { sweep(): Promise<void> }).sweep();

  assert.deepEqual(failure, { id: sessionId, reason: 'kimi runtime not initialized' });
});

test('reaper leaves a slow dynamic runtime inside the shared-state initialization window', async () => {
  const sessionId = '11111111-1111-4111-8111-111111111111';
  const runnerId = '22222222-2222-4222-8222-222222222222';
  const prisma = {
    session: {
      findMany: async () => [
        {
          id: sessionId,
          taskId: null,
          assignedRunnerId: runnerId,
          turnState: 'IN_FLIGHT', status: RunStatus.RUNNING,
          provider: AgentProvider.CODEX,
          runtimeSessionId: null,
          lastTurnAt: new Date(Date.now() - 3 * 60_000),
          cancelRequestedAt: null,
          endReason: null,
          task: null,
          workspace: { provider: AgentProvider.CODEX },
          assignedRunner: { status: 'ONLINE', lastHeartbeatAt: new Date() },
        },
      ],
    },
    // No runner restart cut any of these turns (runtime-startup-clock.ts).
    runEvent: { findMany: async () => [] },
    // No turn of work on record: the watchdog counts from lastTurnAt, as before the checkout clock.
    conversationTurn: { findFirst: async () => null },
  } as never;
  const service = new ReaperService(prisma, {} as never);
  let finalized = false;
  (
    service as unknown as {
      forceFinalize(): Promise<void>;
    }
  ).forceFinalize = async () => {
    finalized = true;
  };

  await (service as unknown as { sweep(): Promise<void> }).sweep();

  assert.equal(finalized, false);
});

test('reaper still finalizes Codex after the shared-state backstop expires', async () => {
  const sessionId = '11111111-1111-4111-8111-111111111111';
  const runnerId = '22222222-2222-4222-8222-222222222222';
  const prisma = {
    session: {
      findMany: async () => [
        {
          id: sessionId,
          taskId: null,
          assignedRunnerId: runnerId,
          turnState: 'IN_FLIGHT', status: RunStatus.RUNNING,
          provider: AgentProvider.CODEX,
          runtimeSessionId: null,
          lastTurnAt: new Date(Date.now() - 26 * 60_000),
          cancelRequestedAt: null,
          endReason: null,
          task: null,
          workspace: { provider: AgentProvider.CODEX },
          assignedRunner: { status: 'ONLINE', lastHeartbeatAt: new Date() },
        },
      ],
    },
    // No runner restart cut any of these turns (runtime-startup-clock.ts).
    runEvent: { findMany: async () => [] },
    // No turn of work on record: the watchdog counts from lastTurnAt, as before the checkout clock.
    conversationTurn: { findFirst: async () => null },
  } as never;
  const service = new ReaperService(prisma, {} as never);
  let failure: { id: string; reason: string } | undefined;
  (
    service as unknown as {
      forceFinalize(id: string, runnerId: string | null, taskId: string | null, reason: string): Promise<void>;
    }
  ).forceFinalize = async (id, _runnerId, _taskId, reason) => {
    failure = { id, reason };
  };

  await (service as unknown as { sweep(): Promise<void> }).sweep();

  assert.deepEqual(failure, { id: sessionId, reason: 'codex runtime not initialized' });
});
