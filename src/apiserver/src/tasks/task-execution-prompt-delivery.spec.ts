import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildTaskExecutionPrompt, taskRunDelivery } from './task-execution-prompt';

/**
 * Contract §10.5 O-L3: a task's brief tells its run how the project's work reaches the line, in the
 * contract's own words — one sentence for AGENT_PUSH, another for PLATFORM once the project has
 * started integrating — and says nothing where neither holds, leaving the brief byte for byte what
 * it was before the setting existed.
 *
 * Which run the sentence is for is `taskRunDelivery`'s answer: not a foreman's, a verifier's or an Agent
 * check's, and not one whose workspace is off the project's codebase.
 */

const STARTED = new Date('2026-10-28T15:53:49.865Z');

function binding(overrides: Partial<{
  deliveryMode: string;
  integrationStartedAt: Date | null;
  integrationRef: string;
  remoteName: string;
  canonicalRepoUrl: string;
}> = {}) {
  return {
    deliveryMode: 'PLATFORM',
    integrationStartedAt: STARTED,
    integrationRef: 'refs/heads/main',
    remoteName: 'origin',
    canonicalRepoUrl: 'https://github.com/acme/widgets',
    ...overrides,
  };
}

const TASK = {
  id: 'b6c1d6c0-0000-7000-8000-000000000009',
  assigneeId: 'b6c1d6c0-0000-7000-8000-00000000000a',
  pinnedRevision: null,
  title: 'Fold the release notes into the changelog',
  description: 'Move every entry under its version heading.',
  acceptanceCriteria: 'The changelog lists every release.',
  completionCriterion: 'EVIDENCE_JUDGMENT' as const,
  isForeman: false,
  verifiesTaskId: null,
  list: null,
};

type Folder = { source: string; repoUrl: string | null; machines: Array<{ workDirIsGit: boolean | null }> };
const CHECKOUT: Folder = { source: 'LOCAL', repoUrl: 'git@github.com:acme/widgets.git', machines: [{ workDirIsGit: true }] };

/** The brief a run of `task` is handed on a workspace like `folder`; `check`: the task is a criterion's Agent check. */
async function brief(task: object, { folder = CHECKOUT, check = false }: { folder?: Folder | null; check?: boolean } = {}) {
  const db = {
    workspace: { findUnique: async () => folder },
    projectCriterionConfirmation: { findFirst: async () => (check ? { id: 'confirmation' } : null) },
  };
  return buildTaskExecutionPrompt(
    task as Parameters<typeof buildTaskExecutionPrompt>[0],
    await taskRunDelivery(db as never, { project: null, ...task } as Parameters<typeof taskRunDelivery>[1]),
  );
}

/** The sentence as its own paragraph, right before the steps — where the brief puts it. */
const said = (sentence: string) => `\n\n${sentence}\n\nFollow these steps:\n`;

const BARE = buildTaskExecutionPrompt(TASK);

test('O-L3: an AGENT_PUSH project tells the run to push to the upstream, in the contract\'s words', async () => {
  const pushing = await brief({
    ...TASK,
    project: { codebases: [binding({ deliveryMode: 'AGENT_PUSH', integrationRef: 'refs/heads/feature/v1.1.1' })] },
  });
  assert.ok(pushing.includes(said('This project delivers by pushing to feature/v1.1.1. If you make commits, push them to '
    + 'origin/feature/v1.1.1 before you finish — Orbit checks that they are there.')), pushing);
  assert.equal(pushing.replace(said('This project delivers by pushing to feature/v1.1.1. If you make commits, push them to '
    + 'origin/feature/v1.1.1 before you finish — Orbit checks that they are there.'), '\n\nFollow these steps:\n'),
  BARE, 'the sentence is the only thing it adds');

  // Before the line has started too: the agents push from the first task on.
  const unstarted = await brief({
    ...TASK,
    project: { codebases: [binding({ deliveryMode: 'AGENT_PUSH', integrationStartedAt: null })] },
  });
  assert.ok(unstarted.includes(said('This project delivers by pushing to main. If you make commits, push them to origin/main '
    + 'before you finish — Orbit checks that they are there.')), unstarted);

  // The remote is the binding's, not a guess.
  const remote = await brief({
    ...TASK,
    project: { codebases: [binding({ deliveryMode: 'AGENT_PUSH', remoteName: 'upstream' })] },
  });
  assert.ok(remote.includes(said('This project delivers by pushing to main. If you make commits, push them to upstream/main '
    + 'before you finish — Orbit checks that they are there.')), remote);
});

test('O-L3: a PLATFORM project that has started integrating tells the run not to push', async () => {
  const platform = await brief({ ...TASK, project: { codebases: [binding()] } });
  assert.ok(platform.includes(said('Do not push to main. If you make commits, Orbit lands your branch after your work is accepted.')),
    platform);
  assert.equal(platform.replace(said('Do not push to main. If you make commits, Orbit lands your branch after your work is accepted.'),
    '\n\nFollow these steps:\n'), BARE, 'the sentence is the only thing it adds');

  // The line's branch, which on a project branch is the branch Orbit lands on.
  const branched = await brief({
    ...TASK,
    project: { codebases: [binding({ integrationRef: 'refs/heads/project/34noHniU4wmCRkZJkR6df' })] },
  });
  assert.ok(branched.includes(said('Do not push to project/34noHniU4wmCRkZJkR6df. If you make commits, Orbit lands your branch after '
    + 'your work is accepted.')), branched);
});

test('O-L3: no sentence, and the brief as it was, where neither mode has anything to say', async () => {
  const unsaid: Array<[string, object]> = [
    ['no project', { ...TASK, project: null }],
    ['a project with no binding', { ...TASK, project: { codebases: [] } }],
    ['PLATFORM before integration starts', { ...TASK, project: { codebases: [binding({ integrationStartedAt: null })] } }],
    ['a foreman', { ...TASK, isForeman: true, project: { codebases: [binding({ deliveryMode: 'AGENT_PUSH' })] } }],
    ['a verifier', { ...TASK, verifiesTaskId: 'b6c1d6c0-0000-7000-8000-000000000001', project: { codebases: [binding()] } }],
  ];
  for (const [label, task] of unsaid) {
    assert.equal(await brief(task), BARE, label);
  }
  // The twins that do speak, so the cases above cannot pass merely because nothing ever does.
  assert.notEqual(await brief({ ...TASK, project: { codebases: [binding()] } }), BARE);
  assert.notEqual(await brief({ ...TASK, project: { codebases: [binding({ deliveryMode: 'AGENT_PUSH' })] } }), BARE);
});

test('O-L3: no sentence for an Agent check, or for a run off the project\'s codebase; nothing on the task says so', async () => {
  const other = { ...CHECKOUT, repoUrl: 'git@github.com:acme/gadgets.git' };
  const noCheckout = { source: 'LOCAL', repoUrl: null, machines: [{ workDirIsGit: false }, { workDirIsGit: false }] };
  for (const codebase of [binding(), binding({ deliveryMode: 'AGENT_PUSH' })]) {
    const task = { ...TASK, project: { codebases: [codebase] } };
    assert.equal(await brief(task, { check: true }), BARE, 'an Agent check commits nothing');
    assert.equal(await brief(task, { folder: other }), BARE, 'a workspace that names another repository');
    assert.equal(await brief(task, { folder: noCheckout }), BARE, 'a workspace with no git checkout');
    // A task that names a commit of the codebase runs there wherever its workspace is, and a folder nobody
    // has looked at, or one checkout among others, is still on it.
    assert.notEqual(await brief({ ...task, pinnedRevision: 'a'.repeat(40) }, { folder: other }), BARE);
    for (const machines of [[], [{ workDirIsGit: null }], [{ workDirIsGit: false }, { workDirIsGit: true }]]) {
      assert.notEqual(await brief(task, { folder: { ...CHECKOUT, machines } }), BARE, JSON.stringify(machines));
    }
  }
});
