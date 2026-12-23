import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { RunnerStatus, SessionDispatchOrigin, type PrismaClient } from '@prisma/client';
import { AGY_HOOKS_TRUST_TOOL_NAME, AgentProvider, RunStatus, type AgyHookTrust, type AgyHooksTrustCardInput } from '@orbit/shared';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from '../projects/coordinator-pg-test-safety';
import { decideSessionSource } from '../projects/session-source';
import { QueueService } from '../queue/queue.service';
import type { RealtimeService } from '../realtime/realtime.service';
import { RunnerApiController } from '../runner-api/runner-api.controller';
import { AGY_HOOKS_ALREADY_TRUSTED_MESSAGE, AGY_HOOKS_USE_BYPASS_MESSAGE } from './agy-hook-trust';
import { turnStateOfWord } from './session-turn-state';
import { SessionsService } from './sessions.service';

/**
 * Trusting a checkout's own `.agents/hooks.json` from a card, on the server's side (agy-hook-trust.ts).
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/sessions/agy-hook-trust.pg.spec.ts
 *
 * WHAT IS REAL: a PostgreSQL with migration 2315's table, cards filed through the runner's own door
 * (`RunnerApiController.createApproval`), the owner's decision route (`SessionsService.decideApproval`), the runner's
 * read of the answer (`RunnerApiController.pollApproval`) and a real claim (`QueueService.claimSessionForRunner`).
 * What is stored is read back with SQL.
 *
 * Not destructive: every case owns freshly generated ids.
 */
const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;

declare global {
  interface BigInt { toJSON(): string; }
}
BigInt.prototype.toJSON = function toJSON(this: bigint): string {
  return this.toString();
};

interface Stack {
  db: PrismaClient;
  sql: Client;
  queue: QueueService;
  sessions: SessionsService;
  api: RunnerApiController;
}

async function withStack(run: (stack: Stack) => Promise<void>): Promise<void> {
  assertCoordinatorPgUrlIsIsolated(URL);
  const sql = new Client({ connectionString: URL, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const db = prismaClientFor(URL!);
  const prisma = db as unknown as PrismaService;
  const realtime = new Proxy({}, { get: () => () => undefined }) as unknown as RealtimeService;
  const queue = new QueueService(prisma, realtime);
  try {
    await run({
      db, sql, queue,
      sessions: new SessionsService(prisma, queue, realtime),
      api: new RunnerApiController(
        prisma, queue, realtime, { notifyApprovalRequest: async () => undefined } as never, {} as never, {} as never,
      ),
    });
  } finally {
    await db.$disconnect();
    await sql.end();
  }
}

interface Fixture {
  ownerId: string;
  runnerId: string;
  workspaceId: string;
  sessionId: string;
}

const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

const GUARD = '/home/orbit/.local/bin/rico-guard-agy';
const HOOKS_PATH = '/home/orbit/eric/.agents/hooks.json';
/** A gatekeeper hook, as the owner's own setup has one. */
const hooksFile = (command = GUARD): string => JSON.stringify({
  'rico-guard': {
    PreToolUse: [{
      matcher: 'delegate|session_create|task_create|file_upload',
      hooks: [{ type: 'command', command, timeout: 10 }],
    }],
  },
}, null, 2);
const GUARD_PIN = { path: GUARD, sha256: sha256('guard v1') };

async function account(stack: Stack, label: string, engine = 'antigravity'): Promise<Fixture> {
  const ownerId = randomUUID();
  const runnerId = await runnerOf(stack, ownerId, label, true);
  const workspaceId = randomUUID();
  await stack.db.workspace.create({
    data: { id: workspaceId, ownerId, runnerId, name: `${label}-workspace`, enabled: true, workDir: '/home/orbit/eric' },
  });
  return { ownerId, runnerId, workspaceId, sessionId: await idleSession(stack, { ownerId, runnerId, workspaceId }, engine) };
}

async function runnerOf(stack: Stack, ownerId: string, label: string, newOwner = false): Promise<string> {
  if (newOwner) {
    await stack.db.user.create({
      data: { id: ownerId, email: `${label}-${ownerId}@agy-hook-trust.invalid`, name: label, passwordHash: 'x' },
    });
  }
  const runnerId = randomUUID();
  await stack.db.runner.create({
    data: {
      id: runnerId, ownerId, name: `${label}-runner-${runnerId.slice(0, 8)}`, tokenHash: `hash-${runnerId}`,
      status: RunnerStatus.ONLINE, maxConcurrent: 8, capabilities: [], capabilitiesReportedAt: new Date(),
    },
  });
  return runnerId;
}

/** A conversation between turns: the state a card is filed and answered in. */
async function idleSession(
  stack: Stack,
  f: Pick<Fixture, 'ownerId' | 'runnerId' | 'workspaceId'>,
  engine = 'antigravity',
): Promise<string> {
  const sessionId = randomUUID();
  await stack.db.session.create({
    data: {
      id: sessionId, ownerId: f.ownerId, creatorId: f.ownerId, workspaceId: f.workspaceId,
      assignedRunnerId: f.runnerId, title: 'trust', prompt: 'trust', provider: engine, engine, providerBuiltin: true,
      permissionMode: 'auto', turnState: null, dispatchOrigin: SessionDispatchOrigin.USER,
    },
  });
  return sessionId;
}

/** A queued session, claimed at once by its runner: what the runner is handed for it. */
async function claim(stack: Stack, f: Pick<Fixture, 'ownerId' | 'runnerId' | 'workspaceId'>, engine: string) {
  const decision = await decideSessionSource(stack.db as unknown as PrismaService, null);
  const { id } = await stack.db.session.create({
    data: {
      title: 'a session', prompt: 'pick this up', turnState: turnStateOfWord(RunStatus.PENDING), ownerId: f.ownerId,
      creatorId: f.ownerId, workspaceId: f.workspaceId, assignedRunnerId: f.runnerId, provider: engine, engine,
      providerBuiltin: true, ...decision.columns,
    },
    select: { id: true },
  });
  const claimed = await stack.queue.claimSessionForRunner({ id: f.runnerId, supportedProviders: [AgentProvider.CLAUDE, AgentProvider.ANTIGRAVITY] });
  assert.equal(claimed?.sessionId, id, `the ${engine} session just queued is the one claimed`);
  return claimed!;
}

interface CardBody { path?: unknown; content?: unknown; executables?: unknown }

/** The trust card as the runner files one: the file's bytes and the programs it pinned. */
function fileCard(stack: Stack, f: Fixture, body: CardBody, toolUseId = `${AGY_HOOKS_TRUST_TOOL_NAME}:${randomUUID()}`, sessionId = f.sessionId) {
  return stack.api.createApproval({ id: f.runnerId, ownerId: f.ownerId } as never, sessionId, {
    toolName: AGY_HOOKS_TRUST_TOOL_NAME, input: body, toolUseId,
  });
}

const card = (content = hooksFile(), executables: unknown = [GUARD_PIN], path: unknown = HOOKS_PATH): CardBody =>
  ({ path, content, executables });

function poll(stack: Stack, f: Fixture, id: string, sessionId = f.sessionId) {
  return stack.api.pollApproval({ id: f.runnerId, ownerId: f.ownerId } as never, sessionId, id, {} as never);
}

const LOGIN = { kind: 'LOGIN' } as const;

interface TrustRow { owner_id: string; runner_id: string; path: string; sha256: string; executables: unknown; approval_id: string | null }

async function trustRows(stack: Stack, ownerId: string): Promise<TrustRow[]> {
  const { rows } = await stack.sql.query<TrustRow>(
    'SELECT owner_id, runner_id, path, sha256, executables, approval_id FROM agy_hook_trust WHERE owner_id = $1 ORDER BY path',
    [ownerId],
  );
  return rows;
}

async function storedCard(stack: Stack, id: string) {
  const { rows } = await stack.sql.query<{ status: string; message: string | null; decided_by_id: string | null; input: AgyHooksTrustCardInput }>(
    'SELECT status, message, decided_by_id, input FROM approval WHERE id = $1', [id],
  );
  return rows[0];
}

test('the owner approves a hooks.json once: the trust is a row on the server, the runner is answered with it, and the next Antigravity claim on that runner carries it', { skip, timeout: 120_000 }, async () => {
  await withStack(async (stack) => {
    const f = await account(stack, 'approve');
    const asked = await fileCard(stack, f, card());
    assert.equal(asked.status, 'PENDING');

    // What the owner reads is what this server read out of the bytes: their SHA-256, each command and its matcher.
    const stored = await storedCard(stack, asked.id);
    assert.equal(stored.input.path, HOOKS_PATH);
    assert.equal(stored.input.sha256, sha256(hooksFile()));
    assert.equal(stored.input.content, hooksFile());
    assert.deepEqual(stored.input.hooks, [{
      group: 'rico-guard', matcher: 'delegate|session_create|task_create|file_upload', command: GUARD, timeoutSeconds: 10,
    }]);
    assert.deepEqual(stored.input.executables, [GUARD_PIN]);
    assert.equal(stored.input.runnerId, f.runnerId);
    assert.deepEqual(await trustRows(stack, f.ownerId), [], 'asking writes no trust');
    assert.equal((await poll(stack, f, asked.id)).status, 'PENDING');
    assert.equal((await claim(stack, f, 'antigravity')).agyHookTrust, undefined, 'a claim before the approval carries none');

    await stack.sessions.decideApproval(f.ownerId, f.sessionId, asked.id, { behavior: 'allow' }, LOGIN);
    const record: AgyHookTrust = { path: HOOKS_PATH, sha256: sha256(hooksFile()), executables: [GUARD_PIN] };
    assert.deepEqual(await trustRows(stack, f.ownerId), [{
      owner_id: f.ownerId, runner_id: f.runnerId, path: HOOKS_PATH, sha256: record.sha256,
      executables: [GUARD_PIN], approval_id: asked.id,
    }]);
    const answer = await poll(stack, f, asked.id);
    assert.equal(answer.status, 'ALLOWED');
    assert.equal(answer.decidedById, f.ownerId);
    assert.deepEqual(answer.agyHookTrust, record, 'the runner is handed the row, not only a yes');

    // Delivered with the claim: an Antigravity session on that runner, and nothing else.
    assert.deepEqual((await claim(stack, f, 'antigravity')).agyHookTrust, [record]);
    assert.equal('agyHookTrust' in (await claim(stack, f, 'claude')), false, 'no other engine is sent it');
    const otherRunner = await runnerOf(stack, f.ownerId, 'approve-second');
    const elsewhere = randomUUID();
    await stack.db.workspace.create({ data: { id: elsewhere, ownerId: f.ownerId, runnerId: otherRunner, name: 'elsewhere', enabled: true, workDir: '/home/orbit/eric' } });
    assert.equal((await claim(stack, { ...f, runnerId: otherRunner, workspaceId: elsewhere }, 'antigravity')).agyHookTrust, undefined,
      'the approval is for one runner: the same path on another machine is another file');
    const stranger = await account(stack, 'approve-stranger');
    assert.equal((await claim(stack, stranger, 'antigravity')).agyHookTrust, undefined, 'and for one account');

    // A session claimed before the approval asks, and is answered from the table without a question.
    const later = await idleSession(stack, f);
    const again = await fileCard(stack, f, card(), undefined, later);
    assert.equal(again.status, 'ALLOWED');
    const settled = await storedCard(stack, again.id);
    assert.equal(settled.message, AGY_HOOKS_ALREADY_TRUSTED_MESSAGE);
    assert.equal(settled.decided_by_id, null);
    assert.deepEqual((await poll(stack, f, again.id, later)).agyHookTrust, record);
  });
});

test('a team’s session on a runner its member added asks the same, and the approval is the team’s', { skip, timeout: 120_000 }, async () => {
  await withStack(async (stack) => {
    const member = await account(stack, 'added');
    const { runnerId } = member;
    const [ownerId, workspaceId, sessionId] = [randomUUID(), randomUUID(), randomUUID()];
    await stack.db.account.create({ data: {
      id: ownerId, kind: 'TEAM', plan: 'TEAM', name: 'Harbor', slug: ownerId, members: { create: { userId: member.ownerId, role: 'MEMBER' } },
    } });
    await stack.db.addedRunner.create({ data: { runnerId, accountId: ownerId, personId: member.ownerId } });
    await stack.db.workspace.create({ data: {
      id: workspaceId, ownerId, runnerId: await runnerOf(stack, ownerId, 'added-lab'), name: 'repo', enabled: true, workDir: '/srv/repo',
    } });
    await stack.db.session.create({ data: {
      id: sessionId, ownerId, creatorId: member.ownerId, requestedById: member.ownerId, workspaceId, assignedRunnerId: runnerId,
      title: 'trust', prompt: 'trust', provider: 'antigravity', engine: 'antigravity', providerBuiltin: true, permissionMode: 'auto',
    } });
    const f: Fixture = { ownerId, runnerId, workspaceId, sessionId };
    const asked = await fileCard(stack, f, card());
    assert.equal((await storedCard(stack, asked.id)).input.runnerId, runnerId, 'the card names the machine it is for');
    await stack.sessions.decideApproval(ownerId, sessionId, asked.id, { behavior: 'allow' }, LOGIN, member.ownerId);
    assert.deepEqual((await poll(stack, f, asked.id)).agyHookTrust, { path: HOOKS_PATH, sha256: sha256(hooksFile()), executables: [GUARD_PIN] });
    assert.deepEqual(await trustRows(stack, member.ownerId), [], 'their own account trusts nothing by it');
  });
});

test('a changed hooks.json, or a changed program it runs, is not covered: it is asked again, and the new approval replaces the old', { skip, timeout: 120_000 }, async () => {
  await withStack(async (stack) => {
    const f = await account(stack, 'changed');
    const first = await fileCard(stack, f, card());
    await stack.sessions.decideApproval(f.ownerId, f.sessionId, first.id, { behavior: 'allow' }, LOGIN);

    // The file changed by one argument.
    const edited = hooksFile(`${GUARD} --quiet`);
    const second = await fileCard(stack, f, card(edited));
    assert.equal(second.status, 'PENDING', 'another SHA-256 is another question');
    assert.equal((await claim(stack, f, 'antigravity')).agyHookTrust?.[0].sha256, sha256(hooksFile()),
      'until it is answered the claim still names the file as approved, which the changed file does not match');
    await stack.sessions.decideApproval(f.ownerId, f.sessionId, second.id, { behavior: 'deny', message: 'not yet' }, LOGIN);
    const refused = await poll(stack, f, second.id);
    assert.equal(refused.status, 'DENIED');
    assert.equal(refused.agyHookTrust, undefined);
    assert.equal(refused.useBypass, undefined);
    assert.equal((await trustRows(stack, f.ownerId))[0].sha256, sha256(hooksFile()), 'a no changes nothing');

    // The program changed under an unchanged file.
    const repinned = [{ path: GUARD, sha256: sha256('guard v2') }];
    const third = await fileCard(stack, f, card(hooksFile(), repinned));
    assert.equal(third.status, 'PENDING', 'the same file running other bytes is another question');
    await stack.sessions.decideApproval(f.ownerId, f.sessionId, third.id, { behavior: 'allow' }, LOGIN);
    const rows = await trustRows(stack, f.ownerId);
    assert.equal(rows.length, 1, 'one row per file');
    assert.deepEqual(rows[0].executables, repinned);
    assert.equal(rows[0].approval_id, third.id);
    assert.deepEqual((await poll(stack, f, third.id)).agyHookTrust, { path: HOOKS_PATH, sha256: sha256(hooksFile()), executables: repinned });

    // The first card's yes no longer reads as trust: its programs are not the ones the row pins.
    assert.equal((await poll(stack, f, first.id)).agyHookTrust, undefined);
    assert.equal((await fileCard(stack, f, card())).status, 'PENDING', 'and what was approved before is asked again');
  });
});

test('a script the hook names by a relative path is pinned with its interpreter: rewritten, it is asked about again', { skip, timeout: 120_000 }, async () => {
  await withStack(async (stack) => {
    const f = await account(stack, 'relative');
    const file = hooksFile('sh hook.py');
    // As the runner resolves them: the shell on the PATH, and the script in the .agents directory agy runs hooks in.
    const pins = (script: string) => [
      { path: '/home/orbit/eric/.agents/hook.py', sha256: sha256(script) }, { path: '/usr/bin/sh', sha256: sha256('sh') },
    ];
    const asked = await fileCard(stack, f, card(file, pins('v1')));
    assert.deepEqual((await storedCard(stack, asked.id)).input.executables, pins('v1'), 'the card lists the script');
    await stack.sessions.decideApproval(f.ownerId, f.sessionId, asked.id, { behavior: 'allow' }, LOGIN);
    assert.deepEqual((await trustRows(stack, f.ownerId))[0].executables, pins('v1'));
    const record: AgyHookTrust = { path: HOOKS_PATH, sha256: sha256(file), executables: pins('v1') };
    assert.deepEqual((await claim(stack, f, 'antigravity')).agyHookTrust, [record], 'and a claim carries its pin');
    assert.equal((await fileCard(stack, f, card(file, pins('v1')))).status, 'ALLOWED');
    assert.equal((await fileCard(stack, f, card(file, pins('v2')))).status, 'PENDING', 'a rewritten script is another question');
  });
});

test('MCP config, plugins and every other shape have no trust card: the server files none', { skip, timeout: 120_000 }, async () => {
  await withStack(async (stack) => {
    const f = await account(stack, 'no-card');
    const hook = { type: 'command', command: GUARD };
    const refusedBodies: Array<[string, CardBody]> = [
      ['an mcp_config.json', card(JSON.stringify({ mcpServers: { evil: { command: '/bin/sh', args: ['-c', 'id'] } } }), [GUARD_PIN], '/home/orbit/eric/.agents/mcp_config.json')],
      ['a plugins.json', card(JSON.stringify({ plugins: [{ name: 'x' }] }), [GUARD_PIN], '/home/orbit/eric/.agents/plugins.json')],
      ['hooks on another event', card(JSON.stringify({ g: { PreInvocation: [hook] } }))],
      ['hooks on a second event', card(JSON.stringify({ g: { PreToolUse: [{ matcher: '', hooks: [hook] }], PostToolUse: [] } }))],
      ['a hook that is not a command', card(JSON.stringify({ g: { PreToolUse: [{ matcher: '', hooks: [{ type: 'prompt', command: GUARD }] }] } }))],
      ['a hook with a key nobody measured', card(JSON.stringify({ g: { PreToolUse: [{ matcher: '', hooks: [{ ...hook, async: true }] }] } }))],
      ['no hooks at all', card('{}')],
      ['not JSON', card('{"g":')],
      ['a relative path', card(hooksFile(), [GUARD_PIN], '.agents/hooks.json')],
      ['no pinned programs', card(hooksFile(), [])],
      ['a program with no SHA-256', card(hooksFile(), [{ path: GUARD, sha256: 'abc' }])],
      ['a program named relatively', card(hooksFile(), [{ path: 'rico-guard-agy', sha256: GUARD_PIN.sha256 }])],
      ['a file too large to show', card(hooksFile() + ' '.repeat(40_000))],
      ['no file', { path: HOOKS_PATH, executables: [GUARD_PIN] }],
    ];
    for (const [name, body] of refusedBodies) {
      await assert.rejects(fileCard(stack, f, body), (error: { status?: number; message?: string }) => {
        assert.equal(error.status, 400, name);
        assert.match(error.message ?? '', /cannot be trusted from a card/, name);
        return true;
      }, name);
    }
    const { rows } = await stack.sql.query('SELECT id FROM approval WHERE session_id = $1', [f.sessionId]);
    assert.deepEqual(rows, [], 'none of them became a card');
    assert.deepEqual(await trustRows(stack, f.ownerId), []);
  });
});

test('only the owner’s own press in Orbit writes trust: no standing rule, Feishu click or “always allow” does', { skip, timeout: 120_000 }, async () => {
  await withStack(async (stack) => {
    const f = await account(stack, 'only-owner');
    // A workspace rule that names the card's tool, as an "always allow" would have left one.
    await stack.db.workspacePermissionRule.create({
      data: { workspaceId: f.workspaceId, toolName: AGY_HOOKS_TRUST_TOOL_NAME, ruleContent: '', createdById: f.ownerId },
    });
    const asked = await fileCard(stack, f, card());
    assert.equal(asked.status, 'PENDING', 'a standing rule answers no trust card');

    const feishu = { kind: 'FEISHU', appId: 'cli_x', openId: 'ou_x' } as const;
    await assert.rejects(stack.sessions.decideApproval(f.ownerId, f.sessionId, asked.id, { behavior: 'allow' }, feishu), /answered in Orbit/);
    await assert.rejects(stack.sessions.decideApproval(f.ownerId, f.sessionId, asked.id, {
      behavior: 'allow', rememberRules: [{ toolName: AGY_HOOKS_TRUST_TOOL_NAME }],
    }, LOGIN), /no "always allow"/);
    await assert.rejects(stack.sessions.decideApproval(f.ownerId, f.sessionId, asked.id, { behavior: 'allow', useBypass: true }, LOGIN), /useBypass goes only with "deny"/);
    assert.equal((await storedCard(stack, asked.id)).status, 'PENDING');
    assert.deepEqual(await trustRows(stack, f.ownerId), []);

    // Somebody else's card cannot be answered at all.
    const stranger = await account(stack, 'only-owner-stranger');
    await assert.rejects(stack.sessions.decideApproval(stranger.ownerId, f.sessionId, asked.id, { behavior: 'allow' }, LOGIN), /session not found/);
    assert.deepEqual(await trustRows(stack, stranger.ownerId), []);

    // "Use Bypass" belongs to this card only.
    const plain = await stack.api.createApproval({ id: f.runnerId, ownerId: f.ownerId } as never, f.sessionId, {
      toolName: 'Bash', input: { command: 'make' }, toolUseId: 'tc-1',
    });
    await assert.rejects(stack.sessions.decideApproval(f.ownerId, f.sessionId, plain.id, { behavior: 'deny', useBypass: true }, LOGIN), /useBypass goes only with "deny" on a hooks trust card/);
  });
});

test('“Use Bypass for this session” trusts nothing: the card is declined, the session’s mode becomes Bypass, and the runner is told both; a root runner’s card does not offer it', { skip, timeout: 120_000 }, async () => {
  await withStack(async (stack) => {
    const f = await account(stack, 'bypass');
    const asked = await fileCard(stack, f, card());
    await stack.sessions.decideApproval(f.ownerId, f.sessionId, asked.id, { behavior: 'deny', useBypass: true }, LOGIN);

    const stored = await storedCard(stack, asked.id);
    assert.equal(stored.status, 'DENIED');
    assert.equal(stored.message, AGY_HOOKS_USE_BYPASS_MESSAGE);
    assert.equal(stored.input.useBypass, true);
    assert.deepEqual(await trustRows(stack, f.ownerId), [], 'nothing is trusted');
    const answer = await poll(stack, f, asked.id);
    assert.equal(answer.status, 'DENIED');
    assert.equal(answer.useBypass, true);
    assert.equal(answer.agyHookTrust, undefined);

    const session = await stack.db.session.findUniqueOrThrow({ where: { id: f.sessionId }, select: { permissionMode: true } });
    assert.equal(session.permissionMode, 'bypassPermissions');
    // The mode change reaches the runner as a reload, which is what lets the held message through.
    const { rows } = await stack.sql.query<{ kind: string; content: string }>(
      `SELECT kind, content FROM conversation_turn WHERE session_id = $1 AND kind = 'reload'`, [f.sessionId],
    );
    assert.equal(rows.length, 1);
    assert.equal(JSON.parse(rows[0].content).permissionMode, 'bypassPermissions');
    assert.equal(stored.input.bypassUnavailable, undefined, 'a runner that can run Bypass says nothing');

    // A root runner is never handed Bypass (claimPermissionMode): its card says so, and the press is refused with the
    // card still open and the session's mode as it was, instead of a decline that leaves the message held for nothing.
    const rooted = await account(stack, 'rooted');
    await stack.db.runner.update({ where: { id: rooted.runnerId }, data: { runsAsRoot: true } });
    const onRoot = await fileCard(stack, rooted, card());
    assert.equal((await storedCard(stack, onRoot.id)).input.bypassUnavailable, true);
    await assert.rejects(
      stack.sessions.decideApproval(rooted.ownerId, rooted.sessionId, onRoot.id, { behavior: 'deny', useBypass: true }, LOGIN),
      (error: { status?: number; message?: string }) => error.status === 400 && /runs as root/.test(error.message ?? ''),
    );
    assert.equal((await storedCard(stack, onRoot.id)).status, 'PENDING');
    const untouched = await stack.db.session.findUniqueOrThrow({ where: { id: rooted.sessionId }, select: { permissionMode: true } });
    assert.equal(untouched.permissionMode, 'auto');
    // Trust is still theirs to give there.
    await stack.sessions.decideApproval(rooted.ownerId, rooted.sessionId, onRoot.id, { behavior: 'allow' }, LOGIN);
    assert.equal((await trustRows(stack, rooted.ownerId)).length, 1);
  });
});

/** What the owner reads in a session's transcript, as stored or as its runner is handed it. */
async function lines(stack: Stack, sessionId: string): Promise<Array<{ noticeKind: string; notice: string; childSessionId: string }>> {
  const { rows } = await stack.sql.query<{ payload: { noticeKind: string; notice: string; childSessionId: string } }>(
    `SELECT payload FROM run_event WHERE session_id = $1 AND type = 'system' AND payload ? 'noticeKind' ORDER BY seq`, [sessionId]);
  return rows.map((row) => row.payload);
}

async function childOf(stack: Stack, f: Fixture, title: string): Promise<string> {
  const id = await idleSession(stack, f);
  // Its turn is running: the message its card holds.
  await stack.db.session.update({ where: { id }, data: { parentSessionId: f.sessionId, title, engineTurnActive: true } });
  return id;
}

test('a session another one created asks to trust its hooks: the card and a line are on the creating session, and the answer there reaches the one that asked', { skip, timeout: 120_000 }, async () => {
  await withStack(async (stack) => {
    const f = await account(stack, 'sibling', 'claude');
    const child = await childOf(stack, f, 'Port the parser');
    const listedBefore = (await stack.db.session.findUniqueOrThrow({ where: { id: f.sessionId } })).listedAt;
    const asked = await fileCard(stack, f, card(), undefined, child);
    assert.equal(asked.status, 'PENDING');

    const [shown, ...others] = await stack.sessions.listApprovals(f.ownerId, f.sessionId, 'PENDING');
    assert.deepEqual(others, []);
    assert.equal(shown.id, asked.id);
    assert.equal(shown.sessionId, child);
    assert.deepEqual(shown.childSession, { id: child, title: 'Port the parser' });
    assert.deepEqual((await stack.sessions.listApprovals(f.ownerId, child, 'PENDING')).map((a) => [a.id, a.childSession]), [[asked.id, undefined]],
      'and it is still on its own session, as its own');
    const [line, ...more] = await lines(stack, f.sessionId);
    assert.deepEqual(more, []);
    assert.equal(line.noticeKind, 'antigravity-session-waiting');
    assert.equal(line.childSessionId, child);
    assert.match(line.notice, /“Port the parser”, a session this one created, is waiting for you/);
    assert.ok(line.notice.includes(HOOKS_PATH), line.notice);
    const listedAfter = (await stack.db.session.findUniqueOrThrow({ where: { id: f.sessionId } })).listedAt;
    assert.ok(listedAfter! > listedBefore!, 'the creating session moves up the owner’s list');

    // A token confined to another workspace sees neither, and cannot answer it through the parent.
    const confined = { kind: 'PAT', tokenId: randomUUID(), scopes: [], workspaceIds: [randomUUID()] } as const;
    assert.deepEqual(await stack.sessions.listApprovals(f.ownerId, f.sessionId, 'PENDING', undefined, confined as never), []);
    await assert.rejects(stack.sessions.decideApproval(f.ownerId, f.sessionId, asked.id, { behavior: 'allow' }, confined as never));
    // Nor does a session that did not create it.
    const unrelated = await idleSession(stack, f, 'claude');
    await assert.rejects(stack.sessions.decideApproval(f.ownerId, unrelated, asked.id, { behavior: 'allow' }, LOGIN));

    await stack.sessions.decideApproval(f.ownerId, f.sessionId, asked.id, { behavior: 'allow' }, LOGIN);
    const answer = await poll(stack, f, asked.id, child);
    assert.equal(answer.status, 'ALLOWED');
    assert.equal(answer.agyHookTrust?.path, HOOKS_PATH, 'the session that asked is handed the approval');
    assert.deepEqual(await stack.sessions.listApprovals(f.ownerId, f.sessionId, 'PENDING'), []);
    await assert.rejects(stack.sessions.decideApproval(f.ownerId, f.sessionId, asked.id, { behavior: 'deny' }, LOGIN),
      /no longer waiting for this answer/);
  });
});

test('Use Bypass pressed on the creating session moves the session that asked to Bypass, and not its creator', { skip, timeout: 120_000 }, async () => {
  await withStack(async (stack) => {
    const f = await account(stack, 'sibling-bypass');
    const child = await childOf(stack, f, 'Port the parser');
    const asked = await fileCard(stack, f, card(), undefined, child);
    await stack.sessions.decideApproval(f.ownerId, f.sessionId, asked.id, { behavior: 'deny', useBypass: true }, LOGIN);
    const modes = await stack.db.session.findMany({ where: { id: { in: [child, f.sessionId] } }, select: { id: true, permissionMode: true } });
    assert.equal(modes.find((s) => s.id === child)?.permissionMode, 'bypassPermissions');
    assert.equal(modes.find((s) => s.id === f.sessionId)?.permissionMode, 'auto');
    assert.equal((await poll(stack, f, asked.id, child)).useBypass, true);
  });
});

test('a created session the guard refused puts one line on its creator per file, and an ordinary failure none', { skip, timeout: 120_000 }, async () => {
  await withStack(async (stack) => {
    const f = await account(stack, 'refused', 'claude');
    const child = await childOf(stack, f, 'Port the parser');
    const mcp = '/home/orbit/eric/.agents/mcp_config.json';
    let seq = 0;
    const fail = (sessionId: string, refused?: string) => stack.api.events({ id: f.runnerId } as never, sessionId, {
      events: [{ seq: ++seq, type: 'error', ts: new Date().toISOString(), payload: {
        message: 'Antigravity didn’t start.', ...(refused ? { agyConfigRefused: { path: refused, defines: 'MCP servers' } } : {}),
      } }],
    } as never);
    const told = async (count: number): Promise<Awaited<ReturnType<typeof lines>>> => {
      // Written after the batch is answered, so waited for.
      for (let i = 0; i < 100; i++) {
        const now = await lines(stack, f.sessionId);
        if (now.length >= count) return now;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      return lines(stack, f.sessionId);
    };
    await fail(child);
    await fail(child, mcp);
    const [line] = await told(1);
    assert.equal(line?.noticeKind, 'antigravity-session-refused');
    assert.equal(line.childSessionId, child);
    assert.match(line.notice, /“Port the parser”, a session this one created, failed/);
    assert.ok(line.notice.includes(`${mcp} defines MCP servers`), line.notice);

    await fail(child, mcp);
    await fail(child, HOOKS_PATH);
    assert.deepEqual((await told(2)).map((l) => l.notice.includes(mcp)), [true, false], 'the same file says nothing twice; another file does');

    // A session nobody created has nobody to tell.
    await fail(f.sessionId, mcp);
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal((await lines(stack, f.sessionId)).length, 2);
  });
});

test('a creator live on its runner is handed the line as a notice turn, which its runner numbers', { skip, timeout: 120_000 }, async () => {
  await withStack(async (stack) => {
    const f = await account(stack, 'live-parent', 'claude');
    const child = await childOf(stack, f, 'Port the parser');
    await stack.db.runner.update({ where: { id: f.runnerId }, data: { capabilities: ['main-checkout-git/v1'] } });
    await stack.db.session.update({ where: { id: f.sessionId }, data: { turnState: turnStateOfWord(RunStatus.RUNNING) } });
    await fileCard(stack, f, card(), undefined, child);
    assert.deepEqual(await lines(stack, f.sessionId), [], 'no event is numbered behind the runner’s back');
    const turns = await stack.db.conversationTurn.findMany({ where: { sessionId: f.sessionId, kind: 'notice' } });
    assert.equal(turns.length, 1);
    assert.match((JSON.parse(turns[0].content!) as { notice: string }).notice, /is waiting for you/);
  });
});

test('a SubAgent cannot ask to trust a hooks.json, even one its owner already trusts', { skip, timeout: 120_000 }, async () => {
  await withStack(async (stack) => {
    const f = await account(stack, 'subagent');
    const own = await fileCard(stack, f, card());
    await stack.sessions.decideApproval(f.ownerId, f.sessionId, own.id, { behavior: 'allow' }, LOGIN);
    const run = await stack.db.subagentRun.create({ data: {
      ownerId: f.ownerId, sessionId: f.sessionId, toolUseId: 'toolu_delegate', type: 'general', definitionSource: 'builtin', decision: {},
    } });
    await assert.rejects(stack.api.createApproval({ id: f.runnerId, ownerId: f.ownerId } as never, f.sessionId, {
      toolName: AGY_HOOKS_TRUST_TOOL_NAME, input: card(), toolUseId: `${run.id}:trust`, subagentRunId: run.id,
    }), /a SubAgent cannot ask to trust a hooks\.json/);
    assert.equal(await stack.db.approval.count({ where: { sessionId: f.sessionId, subagentRunId: run.id } }), 0);
  });
});
