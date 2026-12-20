import assert from 'node:assert/strict';
import test from 'node:test';

import {
  criterionLandingReason,
  type LandingReasonServingTask,
} from './criterion-landing-reason';
import { criterionLanding, workOnProjectRepository, type LandingBranches } from './project-criterion-landing';
import { deriveProjectDone } from './project-done-derived';
import { doneReadiness, type DoneState, type DoneStateCriterion } from './project-done-request';

/**
 * A repository mismatch cannot prove work has nothing to land. Work that ran without a worktree
 * branch reads NO_BRANCH when it reported changes, stays delivery in the landing fold, and an
 * unmet criterion is reported once — unsatisfied — never also unlanded.
 *
 * Since revision 42 (§12.15 P-M3) no label decides it: the `codeless` flag is not read, and work that
 * ran no branch and reported nothing delivered no commit, so it has nothing to land.
 */

const BRANCHES: LandingBranches = { upstream: ['main'], integration: ['project/p'] };

function servingTask(
  id: string,
  over: Partial<LandingReasonServingTask> = {},
): LandingReasonServingTask {
  return {
    id,
    status: 'DONE',
    mergeReceipts: [],
    integrationJobs: [],
    // A shared-isolation run: no worktree, no branch, and it reported changed files.
    sessions: [{ isolationStatus: 'shared', branch: null, changedFiles: ['notes.md'], workspace: null }],
    project: null,
    ...over,
  };
}

/** The fold's answer and the reason the projection gives it. */
function read(servingTasks: LandingReasonServingTask[]) {
  const [{ landing }] = criterionLanding([{ id: 'c', servingTasks }], BRANCHES);
  return { landing, reason: criterionLandingReason({ landing, servingTasks }, BRANCHES, []) };
}

test('committed work with a mismatched workspace repository and no delivery holds project DONE', () => {
  const work = { isolationStatus: 'worktree', branch: 'orbit/x', branchSha: 'a'.repeat(40), baseSha: 'b'.repeat(40),
    changedFiles: ['app.ts'], workspace: { repoUrl: 'git@github.com:jianghailong-xy/orbit.git' } };
  const elsewhere = servingTask('t1', {
    deliveredSha: null, deliveredBaseSha: null,
    sessions: [work],
    project: { codebases: [{ canonicalRepoUrl: 'https://github.com/jianghailong-xy/orbit' }] },
  });
  const codeTasks = Array.from({ length: 4 }, (_, index) => ({ ...elsewhere, id: `code-${index}`, codeless: false }));
  const codeless = { ...servingTask('codeless', { sessions: [] }), codeless: true };
  const criteria = [...codeTasks, codeless].map((task) => {
    const { landing, reason } = read([task]);
    return { definitionId: task.id, satisfied: true, landing, landingReason: reason,
      independence: 'INDEPENDENT' as const, conflicts: [], remedy: null };
  });
  const derived = deriveProjectDone(criteria, 'CONFIRMED');
  assert.deepEqual(derived.criteria.slice(0, 4).map(({ landing, landingReason }) => [landing, landingReason]),
    Array.from({ length: 4 }, () => ['UNKNOWN', 'NO_RECEIPT']));
  assert.equal(derived.criteria[4].landing, 'LANDED');
  assert.equal(derived.counts.onMain, 0);
  assert.equal(derived.counts.landed, 1);
  assert.equal(derived.done, false);
  assert.deepEqual(derived.withheld, ['CRITERION_UNLANDED']);
});

test('a different workspace repository alone cannot prove a branch has nothing to land', () => {
  const elsewhere = servingTask('t1', {
    sessions: [{ isolationStatus: 'worktree', branch: 'orbit/x', workspace: { repoUrl: 'https://example.com/other.git' } }],
    project: { codebases: [{ canonicalRepoUrl: 'https://example.com/this' }] },
  });
  assert.deepEqual(read([elsewhere]), { landing: 'UNKNOWN', reason: 'NO_RECEIPT' });
});

test('standard GitHub remotes identify the same repository across workspaces', () => {
  const binding = { canonicalRepoUrl: 'https://github.com/example/orbit' };
  assert.equal(workOnProjectRepository('git@github.com:Example/Orbit.git', binding), true);
  assert.equal(workOnProjectRepository('ssh://git@github.com:22/example/orbit.git', binding), true);
  assert.equal(workOnProjectRepository('https://github.com:443/example/ORBIT.git', binding), true);
  assert.equal(workOnProjectRepository('git@github.com:example/other.git', binding), false);
  assert.equal(workOnProjectRepository('ssh://git@github.com:2222/example/orbit.git', binding), false);
  assert.equal(workOnProjectRepository('git@other.example:example/orbit.git', {
    canonicalRepoUrl: 'https://other.example/example/orbit',
  }), false);
});

test('the incident workspaces and project binding identify the same GitHub repository', () => {
  const binding = { canonicalRepoUrl: 'https://github.com/jianghailong-xy/orbit' };
  assert.equal(workOnProjectRepository('https://github.com/jianghailong-xy/orbit.git', binding), true);
  assert.equal(workOnProjectRepository('git@github.com:jianghailong-xy/orbit.git', binding), true);
});

test('work that ran no branch and reported nothing has nothing to land (P-M3)', () => {
  const quiet = { isolationStatus: 'shared', branch: null, changedFiles: null, workspace: null };
  assert.deepEqual(read([servingTask('t1', { sessions: [quiet] })]), { landing: 'LANDED', reason: 'NOTHING_TO_LAND' });
  assert.deepEqual(read([servingTask('t1', { sessions: [] })]), { landing: 'LANDED', reason: 'NOTHING_TO_LAND' },
    'no work session at all delivered nothing either');
  assert.deepEqual(
    read([servingTask('t1', { sessions: [{ ...quiet, isolationStatus: 'worktree' }] })]),
    { landing: 'LANDED', reason: 'NOTHING_TO_LAND' },
    'a detached checkout that never made a branch (a codeless run that changed nothing) is the same');
  assert.deepEqual(
    read([servingTask('t1', { sessions: [quiet], mergeReceipts: [{ result: 'MERGED', targetBranch: 'x', sourceSha: null, createdAt: new Date(0), detail: null, targetShaAfter: null }] as never })]),
    { landing: 'UNKNOWN', reason: 'NO_RECEIPT' },
    'a receipt against it keeps it in');
  assert.deepEqual(read([servingTask('t1', { sessions: [], status: 'IN_PROGRESS' })]), { landing: 'UNKNOWN', reason: 'NO_BRANCH' },
    'a task that is not DONE has not delivered yet: it is not let out');
});

test('work that ran without a branch but reported changes stays delivery and reads NO_BRANCH', () => {
  assert.deepEqual(read([servingTask('t1')]), { landing: 'UNKNOWN', reason: 'NO_BRANCH' });
  assert.deepEqual(
    read([servingTask('t1', { sessions: [{ isolationStatus: 'worktree', branch: null, changedFiles: ['a'], workspace: null }] })]),
    { landing: 'UNKNOWN', reason: 'NO_BRANCH' },
    'a worktree that names no branch is no branch');
  // A worktree branch with no receipt is still NO_RECEIPT.
  assert.deepEqual(
    read([servingTask('t1', {
      sessions: [{ isolationStatus: 'worktree', branch: 'orbit/x', workspace: null }],
    })]),
    { landing: 'UNKNOWN', reason: 'NO_RECEIPT' });
  // Beside work with nothing to land, the branchless work that reported changes still holds it.
  assert.deepEqual(read([servingTask('t1', { sessions: [] }), servingTask('t2')]),
    { landing: 'UNKNOWN', reason: 'NO_BRANCH' });
});

test('NO_BRANCH ranks next to NO_RECEIPT: after real work on a branch, before CODELESS', () => {
  const withBranch = servingTask('t1', {
    sessions: [{ isolationStatus: 'worktree', branch: 'orbit/x', workspace: null }],
  });
  assert.equal(read([servingTask('t2'), withBranch]).reason, 'NO_RECEIPT');
});

test('the CBAI shape: one finding for the unmet criterion, NO_BRANCH warnings for the met ones', () => {
  const definitions = [1, 2, 3, 4].map((ordinal) => ({
    id: `def-${ordinal}`,
    servingTasks: [servingTask(`task-${ordinal}`)],
  }));
  const landing = new Map(criterionLanding(definitions, BRANCHES).map((row) => [row.definitionId, row.landing]));
  const criteria = definitions.map((definition, index): DoneStateCriterion => {
    const ordinal = index + 1;
    const landed = landing.get(definition.id)!;
    return {
      stated: {
        ordinal,
        key: `key-${ordinal}`,
        text: `criterion ${ordinal}`,
        definitionId: definition.id,
        definitionRevision: 1,
        verificationMethod: null,
        completionCriterionOverrideReason: null,
        contentHash: 'h',
      },
      satisfied: ordinal !== 4,
      heldUpBy: ordinal === 4 ? [{ taskId: 'task-4', title: 'the open task' }] : [],
      landing: landed,
      reason: landed === 'LANDED'
        ? null
        : criterionLandingReason({ landing: landed, servingTasks: definition.servingTasks }, BRANCHES, []),
      heldOffLanded: [{ taskId: definition.servingTasks[0].id, title: `work ${ordinal}` }],
    };
  });
  const state: DoneState = {
    criteria,
    tasks: [1, 2, 3, 4].map((ordinal) => ({
      id: `task-${ordinal}`,
      title: `work ${ordinal}`,
      status: ordinal === 4 ? 'OPEN' : 'DONE',
      criterionDefinitionId: `def-${ordinal}`,
      run: null,
    })),
    ownerItems: [],
    jobs: [],
    criteriaDigest: 'd',
    stateDigest: 's',
  };

  const findings = doneReadiness(state, []);
  const about4 = findings.filter((finding) => finding.criterion?.ordinal === 4);
  assert.deepEqual(about4.map((finding) => `${finding.severity} ${finding.code}`),
    ['REFUSE DONE_CRITERION_UNSATISFIED'], 'criterion 4 is reported once: not met, never also unlanded');
  assert.deepEqual(about4[0].tasks, [{ taskId: 'task-4', title: 'the open task' }]);

  assert.deepEqual(
    findings.map((finding) => `${finding.criterion?.ordinal} ${finding.code} ${finding.reason}`),
    [
      '4 DONE_CRITERION_UNSATISFIED null',
      '1 DONE_CRITERION_UNLANDED NO_BRANCH',
      '2 DONE_CRITERION_UNLANDED NO_BRANCH',
      '3 DONE_CRITERION_UNLANDED NO_BRANCH',
    ]);
  const warning = findings.find((finding) => finding.criterion?.ordinal === 1)!;
  assert.match(warning.message, /criterion 1's work ran without a branch, so Orbit can't see whether its changes reached main/);
  assert.match(warning.requiredAction, /Check main/);
  assert.match(warning.requiredAction, /gap/);
});
