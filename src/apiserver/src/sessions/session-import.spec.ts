import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { SessionsService } from './sessions.service';
import { importForkSessionId } from './import-fork';
import { writtenWord } from '../test-support/session-word';

/**
 * `SessionsService.importSession` — the control-plane half of `orbit session import`.
 *
 * The row it writes is PENDING with `runtimeSessionId` = the Claude session id and a non-null
 * `importSourceCwd`; the runner then copies the transcript into the session's
 * `~/.claude/projects/<slug>/` directory, replays it as run events and clears the marker. This
 * spec pins the CREATE and the four refusals that must answer at create time, before a runner
 * is ever involved — the transcript's cwd must belong to the workspace it will run in, and the
 * same Claude transcript can only be imported once. The "transcript does not exist / holds no
 * real conversation" refusal is the runner's, from its own disk, and lives in its test suite.
 */

const OWNER = '00000000-0000-7000-8000-000000000001';
const WORKSPACE_A = '00000000-0000-7000-8000-0000000000d1';
const WORKSPACE_B = '00000000-0000-7000-8000-0000000000d2';
const WORKSPACE_HOME = '00000000-0000-7000-8000-0000000000d3';
const CLAUDE_ID = '4e453ab7-f37c-494d-8017-bb4e9beffeef';

type TestWorkspace = {
  id: string;
  name: string;
  workDir: string;
  runnerId: string | null;
  enableWorktree: boolean;
  enabled: boolean;
};

function makeService(
  opts: {
    claimed?: { id: string; title: string };
    /** Answers the already-imported check only for these Claude ids, when given. */
    claimedFor?: string[];
    extraWorkspaces?: TestWorkspace[];
  } = {},
) {
  const creates: Array<Record<string, unknown>> = [];
  const workspaces: TestWorkspace[] = [
    {
      id: WORKSPACE_A,
      name: 'outer',
      workDir: '/srv/work',
      runnerId: 'runner-1',
      enableWorktree: false,
      enabled: true,
    },
    {
      id: WORKSPACE_B,
      name: 'nested',
      workDir: '/srv/work/project',
      runnerId: 'runner-1',
      enableWorktree: false,
      enabled: true,
    },
    {
      // Stored as the user typed it, which is what almost every real workspace looks like.
      id: WORKSPACE_HOME,
      name: 'home-relative',
      workDir: '~/orbit',
      runnerId: 'runner-1',
      enableWorktree: false,
      enabled: true,
    },
    ...(opts.extraWorkspaces ?? []),
  ];
  const withMachine = (ws: TestWorkspace, runnerId?: string) => ({
    ...ws,
    machines: ws.runnerId && (!runnerId || ws.runnerId === runnerId)
      ? [{ id: ws.id, runnerId: ws.runnerId, workDir: ws.workDir }]
      : [],
  });
  const tx = {
    // The import-claim serializer's advisory lock — a template tag on the real client.
    $executeRaw: async () => undefined,
    // The machine row a new session is stamped with (workspace-machine.ts machineIdFor): none here.
    workspaceMachine: { findFirst: async () => null },
    session: {
      findFirst: async ({ where }: { where: { runtimeSessionId?: { in?: string[] } } }) => {
        if (!opts.claimedFor) return opts.claimed ?? null;
        const asked = where.runtimeSessionId?.in ?? [];
        return asked.some((id) => opts.claimedFor!.includes(id)) ? opts.claimed ?? null : null;
      },
      create: async ({ data }: { data: Record<string, unknown> }) => {
        creates.push(data);
        return {
          id: 'session-1',
          ...data,
          endReason: null,
          completedAt: null,
          archivedAt: null,
          deletedAt: null,
        };
      },
    },
  };
  const prisma = {
    $transaction: async (fn: (client: typeof tx) => unknown) => fn(tx),
    workspace: {
      // Two different reads land here: the import's own (runner/workDir/enabled) and
      // `resolveDefaultEffort`'s. Answered from the same row, distinguished by the select.
      findFirst: async ({ where, select }: { where: { id: string }; select?: { effort?: boolean; machines?: { where: { runnerId?: string } } } }) => {
        if (select?.effort) return { effort: null };
        const ws = workspaces.find((w) => w.id === where.id);
        return ws ? withMachine(ws, select?.machines?.where.runnerId) : null;
      },
      findMany: async ({ select }: { select: { machines: { where: { runnerId?: string } } } }) =>
        workspaces.map((ws) => withMachine(ws, select.machines.where.runnerId)),
    },
    user: { findUnique: async () => ({ preferences: {} }) },
  };
  const queue = { notifySessionQueued: () => undefined } as never;
  const realtime = {
    publishSessionCreated: () => undefined,
  } as never;
  const service = new SessionsService(prisma as never, queue, realtime);
  return { service, creates, tx };
}

test('an id that is not a Claude session UUID is refused before anything else runs', async () => {
  const { service, creates } = makeService();
  await assert.rejects(
    service.importSession(OWNER, { claudeSessionId: 'not-a-uuid', workspaceId: WORKSPACE_A }),
    (err: unknown) =>
      err instanceof BadRequestException && /must be a UUID/.test(String((err as Error).message)),
  );
  assert.deepEqual(creates, [], 'no session row is written for a refused import');
});

test('a transcript recorded outside the workspace is refused with both paths named', async () => {
  const { service, creates } = makeService();
  await assert.rejects(
    service.importSession(OWNER, {
      claudeSessionId: CLAUDE_ID,
      workspaceId: WORKSPACE_A,
      sourceCwd: '/elsewhere/project',
    }),
    (err: unknown) => {
      if (!(err instanceof BadRequestException)) return false;
      const msg = String(err.message);
      return msg.includes('/elsewhere/project') && msg.includes('/srv/work') && msg.includes('outer');
    },
  );
  assert.deepEqual(creates, [], 'the refusal happens at create, not on the runner');
});

test('a cwd equal to the workspace root is inside it', async () => {
  const { service, creates } = makeService();
  await service.importSession(OWNER, {
    claudeSessionId: CLAUDE_ID,
    workspaceId: WORKSPACE_A,
    sourceCwd: '/srv/work',
  });
  assert.equal(creates.length, 1);
});

test('a Claude transcript already imported is refused naming the existing session', async () => {
  const claimed = { id: 'session-9', title: 'the first import' };
  const { service, creates } = makeService({ claimed });
  await assert.rejects(
    service.importSession(OWNER, { claudeSessionId: CLAUDE_ID, workspaceId: WORKSPACE_A }),
    (err: unknown) =>
      err instanceof ConflictException &&
      String(err.message).includes('session-9') &&
      String(err.message).includes('the first import'),
  );
  assert.deepEqual(creates, [], 'a claimed id never yields a second (half-created) session');
});

test('no workspaceId: the transcript cwd picks its workspace, tightest prefix wins', async () => {
  const { service, creates } = makeService();
  await service.importSession(OWNER, {
    claudeSessionId: CLAUDE_ID,
    sourceCwd: '/srv/work/project/src',
  });
  assert.equal(creates.length, 1);
  assert.equal(creates[0].workspaceId, WORKSPACE_B, '/srv/work/project beats /srv/work');
  assert.equal(creates[0].importSourceCwd, '/srv/work/project/src');
});

test('no workspaceId and no cwd match: refused saying how to pick one', async () => {
  const { service, creates } = makeService();
  await assert.rejects(
    service.importSession(OWNER, { claudeSessionId: CLAUDE_ID, sourceCwd: '/nowhere' }),
    (err: unknown) =>
      err instanceof BadRequestException && /pass --workspace/.test(String((err as Error).message)),
  );
  assert.deepEqual(creates, []);
});

test('no workspaceId and no cwd at all: refused', async () => {
  const { service, creates } = makeService();
  await assert.rejects(
    service.importSession(OWNER, { claudeSessionId: CLAUDE_ID }),
    (err: unknown) => err instanceof BadRequestException,
  );
  assert.deepEqual(creates, []);
});

test('a disabled workspace refuses the import', async () => {
  const { service } = makeService();
  const prisma = (service as unknown as { prisma: { workspace: { findFirst: unknown } } }).prisma;
  const realFindFirst = prisma.workspace.findFirst as (args: {
    where: { id: string };
    select?: { effort?: boolean; machines?: { where: { runnerId?: string } } };
  }) => Promise<Record<string, unknown> | null>;
  prisma.workspace.findFirst = async (args: {
    where: { id: string };
    select?: { effort?: boolean; machines?: { where: { runnerId?: string } } };
  }) => {
    const ws = await realFindFirst(args);
    if (ws && !args.select?.effort) return { ...ws, enabled: false };
    return ws;
  };
  await assert.rejects(
    service.importSession(OWNER, { claudeSessionId: CLAUDE_ID, workspaceId: WORKSPACE_A }),
    (err: unknown) =>
      err instanceof ForbiddenException && /disabled/.test(String((err as Error).message)),
  );
});

test('the created row is PENDING, resume-shaped, and marked for import', async () => {
  const { service, creates } = makeService();
  await service.importSession(OWNER, {
    claudeSessionId: CLAUDE_ID,
    workspaceId: WORKSPACE_A,
    sourceCwd: '/srv/work',
    title: 'Imported design session',
  });
  const row = creates[0];
  assert.equal(row.runtimeSessionId, CLAUDE_ID, 'the Claude id is what the runner resumes');
  assert.equal(row.importSourceCwd, '/srv/work');
  assert.equal(row.prompt, '');
  assert.equal(writtenWord(row), 'PENDING');
  assert.equal(row.provider, 'claude');
  assert.equal(row.providerBuiltin, true);
  // No turn has run here and none can until the first message, so the count stays honest; the
  // `--resume` the spawn needs is carried by `importedAt` (queue.buildSession), which records
  // durably what this row is: a conversation that already exists on the caller's disk.
  assert.equal(row.numTurns, 0);
  assert.ok(row.importedAt instanceof Date, 'the durable provenance the resume decision reads');
  assert.equal(row.title, 'Imported design session');
  assert.equal(row.assignedRunnerId, 'runner-1');
  assert.equal(row.ownerId, OWNER);
});

test('without a caller title the row carries a placeholder naming the Claude id', async () => {
  const { service, creates } = makeService();
  await service.importSession(OWNER, { claudeSessionId: CLAUDE_ID, workspaceId: WORKSPACE_A });
  assert.equal(creates[0].title, `Imported session ${CLAUDE_ID.slice(0, 8)}`);
});

test('the web path (no cwd known) records the workspace workDir as the import marker', async () => {
  // The web caller cannot read the caller's disk; the runner locates the transcript from the
  // workspace workDir and reports the recorded cwd back with the title.
  const { service, creates } = makeService();
  await service.importSession(OWNER, { claudeSessionId: CLAUDE_ID, workspaceId: WORKSPACE_A });
  assert.equal(creates[0].importSourceCwd, '/srv/work');
});

/**
 * A `~/…` workDir names a path under the RUNNER's home, and the control plane has no idea where
 * that is — this one account spans `/root` and `/home/husong`. So the tail is what is compared,
 * and a transcript recorded under some home's `orbit` belongs to it. Comparing the stored string
 * literally is what made `orbit session import` refuse 100% of this account's workspaces.
 */
test('a tilde workDir accepts a transcript recorded under the runner home', async () => {
  const { service, creates } = makeService();
  await service.importSession(OWNER, {
    claudeSessionId: CLAUDE_ID,
    workspaceId: WORKSPACE_HOME,
    sourceCwd: '/root/orbit',
  });
  assert.equal(creates.length, 1);
  assert.equal(creates[0].importSourceCwd, '/root/orbit', 'the transcript cwd is recorded as-is');
});

test('a tilde workDir does not assume the home is /root', async () => {
  const { service, creates } = makeService();
  await service.importSession(OWNER, {
    claudeSessionId: CLAUDE_ID,
    workspaceId: WORKSPACE_HOME,
    sourceCwd: '/home/husong/orbit/src/apiserver',
  });
  assert.equal(creates.length, 1);
});

test('a tilde workDir still refuses a cwd that is outside it under any home', async () => {
  const { service, creates } = makeService();
  await assert.rejects(
    service.importSession(OWNER, {
      claudeSessionId: CLAUDE_ID,
      workspaceId: WORKSPACE_HOME,
      sourceCwd: '/root/wikova',
    }),
    (err: unknown) => {
      if (!(err instanceof BadRequestException)) return false;
      const msg = String(err.message);
      return msg.includes('/root/wikova') && msg.includes('~/orbit') && msg.includes('home-relative');
    },
  );
  assert.deepEqual(creates, [], 'the relaxed comparison is still a comparison');
});

test('the tilde tail is matched on directory boundaries, not as a substring', async () => {
  const { service, creates } = makeService();
  await assert.rejects(
    service.importSession(OWNER, {
      claudeSessionId: CLAUDE_ID,
      workspaceId: WORKSPACE_HOME,
      sourceCwd: '/root/orbital',
    }),
    (err: unknown) => err instanceof BadRequestException,
  );
  assert.deepEqual(creates, []);
});

test('no workspaceId: a tilde workspace is a candidate like any other', async () => {
  const { service, creates } = makeService();
  await service.importSession(OWNER, {
    claudeSessionId: CLAUDE_ID,
    sourceCwd: '/root/orbit/src',
  });
  assert.equal(creates.length, 1);
  assert.equal(creates[0].workspaceId, WORKSPACE_HOME);
});

test('a workspace bound to no runner is refused at create', async () => {
  const { service } = makeService();
  const prisma = (service as unknown as { prisma: { workspace: { findFirst: unknown } } }).prisma;
  const realFindFirst = prisma.workspace.findFirst as (args: {
    where: { id: string };
    select?: { effort?: boolean; machines?: { where: { runnerId?: string } } };
  }) => Promise<Record<string, unknown> | null>;
  prisma.workspace.findFirst = async (args: {
    where: { id: string };
    select?: { effort?: boolean; machines?: { where: { runnerId?: string } } };
  }) => {
    const ws = await realFindFirst(args);
    if (ws && !args.select?.effort) return { ...ws, runnerId: null };
    return ws;
  };
  await assert.rejects(
    service.importSession(OWNER, { claudeSessionId: CLAUDE_ID, workspaceId: WORKSPACE_A }),
    (err: unknown) =>
      err instanceof BadRequestException && /runner/.test(String((err as Error).message)),
  );
});

// ── The machine the transcript is on ─────────────────────────────────────────────────────────────
// On 2026-11-06 `orbit session import` on the production host matched the transcript's cwd,
// /root/orbit, against the account's workspaces on every machine. Four had that path; the one the
// rows happened to come back with first was on another machine, and the session ran on the
// production host under that workspace's settings.

const OTHER_MACHINE = '00000000-0000-7000-8000-0000000000e1';
const TWIN = '00000000-0000-7000-8000-0000000000e2';

test('from a runner, only that machine\'s workspaces hold the cwd', async () => {
  // Tighter than anything on runner-1, so it would win if it were a candidate at all.
  const { service, creates } = makeService({
    extraWorkspaces: [
      { id: OTHER_MACHINE, name: 'elsewhere', workDir: '/srv/work/project/src', runnerId: 'runner-2', enableWorktree: false, enabled: true },
    ],
  });
  await service.importSession(
    OWNER,
    { claudeSessionId: CLAUDE_ID, sourceCwd: '/srv/work/project/src' },
    { assignedRunnerId: 'runner-1' },
  );
  assert.equal(creates.length, 1);
  assert.equal(creates[0].workspaceId, WORKSPACE_B, 'the same path on runner-2 is another directory');
  assert.equal(creates[0].assignedRunnerId, 'runner-1');
});

test('two workspaces on the machine that hold the cwd equally are refused, both named', async () => {
  const { service, creates } = makeService({
    extraWorkspaces: [
      { id: TWIN, name: 'nested-twin', workDir: '/srv/work/project', runnerId: 'runner-1', enableWorktree: true, enabled: true },
    ],
  });
  await assert.rejects(
    service.importSession(
      OWNER,
      { claudeSessionId: CLAUDE_ID, sourceCwd: '/srv/work/project' },
      { assignedRunnerId: 'runner-1' },
    ),
    (err: unknown) => {
      const message = String((err as Error).message);
      return err instanceof BadRequestException
        && message.includes('nested (') && message.includes('nested-twin (')
        && /pass --workspace/.test(message);
    },
  );
  assert.deepEqual(creates, [], 'never the order the rows come back in');
});

test('a disabled twin does not make the pick ambiguous', async () => {
  const { service, creates } = makeService({
    extraWorkspaces: [
      { id: TWIN, name: 'nested-twin', workDir: '/srv/work/project', runnerId: 'runner-1', enableWorktree: true, enabled: false },
    ],
  });
  await service.importSession(
    OWNER,
    { claudeSessionId: CLAUDE_ID, sourceCwd: '/srv/work/project' },
    { assignedRunnerId: 'runner-1' },
  );
  assert.equal(creates[0].workspaceId, WORKSPACE_B);
});

test('a workspace named outright that is on another machine is refused', async () => {
  const { service, creates } = makeService({
    extraWorkspaces: [
      { id: OTHER_MACHINE, name: 'elsewhere', workDir: '/srv/work', runnerId: 'runner-2', enableWorktree: false, enabled: true },
    ],
  });
  await assert.rejects(
    service.importSession(
      OWNER,
      { claudeSessionId: CLAUDE_ID, workspaceId: OTHER_MACHINE, sourceCwd: '/srv/work' },
      { assignedRunnerId: 'runner-1' },
    ),
    (err: unknown) =>
      err instanceof BadRequestException && /elsewhere is on another machine/.test(String((err as Error).message)),
  );
  assert.deepEqual(creates, []);
});

test('a transcript already imported as a fork is refused like one imported in place', async () => {
  const claimed = { id: 'session-9', title: 'the forked import' };
  const { service, creates } = makeService({ claimed, claimedFor: [importForkSessionId(CLAUDE_ID)] });
  await assert.rejects(
    service.importSession(OWNER, { claudeSessionId: CLAUDE_ID, workspaceId: WORKSPACE_A }),
    (err: unknown) => err instanceof ConflictException && String(err.message).includes('session-9'),
  );
  assert.deepEqual(creates, []);
});

test('the answer names the workspace the import landed in', async () => {
  const { service } = makeService();
  const session = await service.importSession(OWNER, {
    claudeSessionId: CLAUDE_ID,
    sourceCwd: '/srv/work/project/src',
  });
  assert.deepEqual(session.workspace, { id: WORKSPACE_B, name: 'nested' });
});

// The runner derives the same id (transcript_import.go importForkSessionID) and pins the same
// vectors, computed with Python's uuid.uuid5, the reference both are checked against.
test('the fork id is the version-5 UUID the runner derives', () => {
  assert.equal(importForkSessionId('0d8c31b9-db03-4aa7-8e3d-11fb96358552'), '65e78295-ae77-576c-86dc-427eaeceb83e');
  assert.equal(importForkSessionId(CLAUDE_ID), '59373f01-c835-536d-9fba-7095cf012000');
  assert.equal(importForkSessionId(CLAUDE_ID.toUpperCase()), '59373f01-c835-536d-9fba-7095cf012000');
});
