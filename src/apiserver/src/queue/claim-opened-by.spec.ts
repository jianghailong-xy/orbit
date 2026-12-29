import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AgentProvider, PermissionMode, type ClaimedSession } from '@orbit/shared';
import type { PrismaService } from '../prisma/prisma.service';
import { QueueService } from './queue.service';

const OWNER = '22222222-2222-4222-8222-222222222222';

async function claimWithOpenedBy(openedBy: string | null): Promise<ClaimedSession> {
  const session = {
    id: '11111111-1111-4111-8111-111111111111',
    ownerId: OWNER,
    provider: AgentProvider.CODEX,
    providerBuiltin: true,
    model: 'gpt-5-codex',
    permissionMode: PermissionMode.AUTO,
    usesRuntimeDefaultModel: false,
    numTurns: 0,
    title: 'Landing gate session',
    titleManagedByProject: true,
    prompt: 'Verify candidate',
    runtimeSessionId: null,
    inboxLeaseOwner: null,
    branch: null,
    mergeTarget: null,
    workspaceId: '33333333-3333-4333-8333-333333333333',
    taskId: null,
    openedBy,
    assignedRunner: { runtimeDefaultModels: {}, modelCatalog: {} },
    owner: { user: { preferences: {} } },
    workspace: {
      provider: AgentProvider.CODEX,
      model: null,
      env: null,
      workDir: null,
      autoInitGit: false,
      defaultMergeTarget: null,
      appendSystemPrompt: null,
      systemPrompt: null,
      allowedTools: [],
      disallowedTools: [],
      permissionMode: 'dontAsk',
      effort: null,
      maxTurns: null,
      maxBudgetUsd: null,
      mcpConfig: null,
    },
  };
  const tx = {
    $queryRaw: async () => [],
    conversationTurn: { findUnique: async () => ({ id: 'seed-turn' }), findFirst: async () => null, count: async () => 0 },
  };
  const prisma = {
    session: { findUniqueOrThrow: async () => session, findFirst: async () => null, update: async () => session, updateMany: async () => ({ count: 1 }) },
    $executeRaw: async () => 1,
    $transaction: async (fn: (client: typeof tx) => unknown) => fn(tx),
    $queryRaw: async () => [{ max: 0 }],
    user: { findUnique: async () => ({ role: 'MEMBER' }) },
    modelProvider: { findFirst: async () => null },
  } as unknown as PrismaService;
  const queue = new QueueService(prisma, { publishSessionUpdated() {} } as never);
  return (queue as unknown as { buildSession(id: string): Promise<ClaimedSession> }).buildSession(session.id);
}

test('claim emits openedBy for POLICY_GATE and LANDING_VERIFIER sessions and omits it for ordinary sessions', async () => {
  for (const role of ['POLICY_GATE', 'LANDING_VERIFIER'] as const) {
    const claimed = await claimWithOpenedBy(role);
    assert.equal(claimed.openedBy, role);
  }

  for (const ordinary of ['PERSON', 'COORDINATOR', 'DRIVE_CHAT', null]) {
    const claimed = await claimWithOpenedBy(ordinary);
    assert.equal('openedBy' in claimed, false, `ordinary openedBy=${String(ordinary)} must be omitted`);
  }
});
