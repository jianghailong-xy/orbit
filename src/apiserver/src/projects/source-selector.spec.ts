import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import {
  SourceResolutionInput,
  SourceResolutionRefusal,
  candidateCommitSelector,
  candidateHoldingRef,
  classifyPinnedRevision,
  forkReason,
  resolveSource,
} from './source-selector';

/**
 * §4's priority table, as behaviour.
 *
 * This unit (`docs/project-source-contract.md` §12.2, S2) owns the PROTOCOL — freeze at create, pin
 * at first claim, refuse an incapable runner — and the resolver is the thing the protocol freezes.
 * So what is asserted here is what the protocol needs to be true of it: that WHERE cannot reach it,
 * that a selector is one shape or the other and never both, and that an ordering the contract wrote
 * down is the ordering the code has.
 *
 * The exhaustive matrix — all five kinds, D1–D4's four both-predicates-true constructions, the
 * negative case per refusal code, the admission gate's full ordering — belongs to the selector unit
 * (`34D2Ag6etI5BbQiXFAMTb`, cases S3.01–S3.08). These are its foundation, not its replacement.
 */

// Resolved against the package root, not `__dirname`: this runs from `build/projects`, and the
// subject of the source-level assertion below is the TypeScript a reviewer reads.
const SRC = path.resolve(__dirname, '../../src');
const SHA = (c: string) => c.repeat(40);

const CODEBASE = {
  id: '00000000-0000-4000-8000-0000000000c1',
  canonicalRepoUrl: 'https://github.com/acme/widgets',
  rootCommitSha: SHA('a'),
  upstreamRef: 'refs/heads/main',
  integrationRef: 'refs/heads/release/next',
  refAuthority: 'REMOTE' as const,
  remoteName: 'origin',
  authorityRunnerId: null,
  configRevision: 7n,
};

function input(overrides: {
  task?: Partial<SourceResolutionInput['task']>;
  codebase?: SourceResolutionInput['codebase'];
  onProjectCodebase?: boolean;
  integrationLineHasLanding?: boolean;
  subjectCandidate?: SourceResolutionInput['subjectCandidate'];
  prerequisiteCheckpoints?: SourceResolutionInput['prerequisiteCheckpoints'];
} = {}): SourceResolutionInput {
  return {
    task: {
      id: '00000000-0000-4000-8000-0000000000t1',
      projectId: '00000000-0000-4000-8000-0000000000p1',
      verifiesTaskId: null,
      pinnedRevision: null,
      codeless: false,
      attemptGeneration: 0n,
      inheritedKnownGoodSha: null,
      dependsOnTaskIds: [],
      fork: null,
      ...overrides.task,
    },
    codebase: overrides.codebase === undefined ? CODEBASE : overrides.codebase,
    onProjectCodebase: overrides.onProjectCodebase ?? true,
    integrationLineHasLanding: overrides.integrationLineHasLanding ?? false,
    subjectCandidate: overrides.subjectCandidate ?? null,
    prerequisiteCheckpoints: overrides.prerequisiteCheckpoints ?? [],
  };
}

test("P0': no binding and codeless both resolve UNBOUND, and neither refuses", () => {
  // SR5. A project with no code line is not a misconfigured one — its tasks take no Git
  // requirement at all, and a `codeless` task inside a project that HAS one is the escape hatch
  // for the research/documentation work filed alongside the code.
  const unbound = resolveSource(input({ codebase: null }));
  assert.equal(unbound.state, 'UNBOUND');
  assert.equal(unbound.reason.rank, "P0'");

  const optedOut = resolveSource(input({ task: { codeless: true } }));
  assert.equal(optedOut.state, 'UNBOUND');
  assert.equal(optedOut.reason.rank, "P0'");
});

test("P0': a run off the project's codebase resolves UNBOUND, unless the task pins a commit of it", () => {
  // SR5, v1.5. Ahead of every row that reads the binding: none of them has a baseline for this run.
  for (const task of [
    {}, { verifiesTaskId: 't-subject' }, { attemptGeneration: 1n, inheritedKnownGoodSha: SHA('b') }, { pinnedRevision: '  ' },
  ]) {
    const off = resolveSource(input({ onProjectCodebase: false, task }));
    assert.equal(off.state, 'UNBOUND', JSON.stringify(Object.keys(task)));
    assert.equal(off.reason.rank, "P0'");
    assert.match(off.reason.because, /does not work on the project's codebase/);
  }
  const pinned = resolveSource(input({ onProjectCodebase: false, task: { pinnedRevision: SHA('c') } }));
  assert.equal(pinned.state, 'SELECTED');
  assert.equal(pinned.selector.kind, 'PINNED_REVISION');
  // A fork in a bound project is refused wherever it would run (SR55).
  assert.throws(
    () => resolveSource(input({
      onProjectCodebase: false, task: { fork: { sessionId: 's', sessionTitle: null, sha: SHA('d'), includesUncommitted: false } },
    })),
    (error: unknown) => error instanceof SourceResolutionRefusal && error.code === 'FORK_IN_BOUND_PROJECT',
  );
});

test('P5: an ordinary project code task starts from the upstream ref until this project lands on its line', () => {
  const resolved = resolveSource(input());
  assert.equal(resolved.state, 'SELECTED');
  assert.equal(resolved.selector.kind, 'PROJECT_UPSTREAM');
  // `docs/project-integration-line-contract.md` §1.5 L10, first row: the integration line is
  // CREATED by the first landing on it, so before that there is no such ref to start from and
  // upstream is the same tree by construction.
  assert.equal(resolved.selector.ref, 'refs/heads/main');
  assert.equal(resolved.selector.revisionSha, null);
  assert.deepEqual(resolved.selector.requiredContains, []);
});

test('P5: once this project has landed on its line, an ordinary task starts from the line', () => {
  const resolved = resolveSource(input({ integrationLineHasLanding: true }));
  assert.equal(resolved.state, 'SELECTED');
  // Still P5 — the same row of the table, reading the same one line. What changed is that the line
  // now exists AND upstream is missing every task this project has finished, so starting there
  // would hand the run a baseline its own siblings have already moved past.
  assert.equal(resolved.reason.rank, 'P5');
  assert.equal(resolved.selector.kind, 'PROJECT_UPSTREAM');
  assert.equal(resolved.selector.ref, 'refs/heads/release/next');
  assert.equal(resolved.selector.revisionSha, null);
  // Still no containment requirement: P4 is what states one, and this task waits on nothing.
  assert.deepEqual(resolved.selector.requiredContains, []);
});

test('P4: prerequisites pin the baseline to the line and record what it must contain', () => {
  const resolved = resolveSource(
    input({
      task: { dependsOnTaskIds: ['t-a'] },
      prerequisiteCheckpoints: [
        { taskId: 't-a', commitSha: SHA('b'), kind: 'ACCEPTED' },
        // SR25: red work may not become anybody's baseline, so it never enters the closure. The
        // same rule the merge-receipt trigger enforces one table over.
        { taskId: 't-a', commitSha: SHA('c'), kind: 'WIP_RED' },
      ],
    }),
  );
  assert.equal(resolved.state, 'SELECTED');
  assert.equal(resolved.selector.kind, 'DEPENDENCY_CLOSURE');
  // Nothing has landed on this project's own line yet, so that line still bears upstream's name
  // (v1.2) — the same two spellings P5 has, read off the same one line.
  assert.equal(resolved.selector.ref, 'refs/heads/main');
  assert.deepEqual(resolved.selector.requiredContains, [SHA('b')]);
});

test('P4/v1.2: the baseline follows the line, and the containment requirement is the same either way', () => {
  // A task with prerequisites is dispatched exactly when its prerequisite has just landed — and
  // this project's own line usually has no landing yet at that moment. Naming `integrationRef`
  // unconditionally pinned a ref nobody had created (the runner's fetch answered
  // BASE_REF_NOT_FOUND, project 34bZ3i4AvgJaaoaw5E9tH, 2026-10-07). The two spellings are the same
  // tree; only the name differs, and what the baseline must CONTAIN does not differ at all.
  const prerequisite = {
    task: { dependsOnTaskIds: ['t-a'] },
    prerequisiteCheckpoints: [{ taskId: 't-a', commitSha: SHA('b'), kind: 'ACCEPTED' }],
  };

  const before = resolveSource(input({ ...prerequisite, integrationLineHasLanding: false }));
  assert.equal(before.state, 'SELECTED');
  assert.equal(before.reason.rank, 'P4');
  assert.equal(before.selector.kind, 'DEPENDENCY_CLOSURE');
  assert.equal(before.selector.ref, 'refs/heads/main');
  assert.deepEqual(before.selector.requiredContains, [SHA('b')]);

  const after = resolveSource(input({ ...prerequisite, integrationLineHasLanding: true }));
  assert.equal(after.state, 'SELECTED');
  assert.equal(after.reason.rank, 'P4');
  assert.equal(after.selector.kind, 'DEPENDENCY_CLOSURE');
  assert.equal(after.selector.ref, 'refs/heads/release/next');
  assert.deepEqual(after.selector.requiredContains, [SHA('b')]);
});

test('P2 beats P3, and P1 beats both (D1–D3, on inputs where both predicates are true)', () => {
  // A pinned task that is ALSO a retry carrying a known-good commit. Both predicates hold; the
  // contract says the pin wins, because what a person wrote down outranks what the machine
  // remembered.
  const pinnedRetry = resolveSource(
    input({
      task: {
        pinnedRevision: SHA('d'),
        attemptGeneration: 3n,
        inheritedKnownGoodSha: SHA('e'),
      },
    }),
  );
  assert.equal(pinnedRetry.reason.rank, 'P2');
  assert.equal(pinnedRetry.state === 'SELECTED' && pinnedRetry.selector.revisionSha, SHA('d'));

  // A verification that is also a retry. P1 wins: re-running a verification must re-check the SAME
  // candidate, or the code that failed last round escapes the re-check by the tip having moved.
  const verificationRetry = resolveSource(
    input({
      task: {
        verifiesTaskId: 't-subject',
        attemptGeneration: 2n,
        inheritedKnownGoodSha: SHA('e'),
      },
      subjectCandidate: { kind: 'COMMIT', taskId: 't-subject', commitSha: SHA('f'), refAuthority: 'REMOTE' },
    }),
  );
  assert.equal(verificationRetry.reason.rank, 'P1');
  assert.equal(
    verificationRetry.state === 'SELECTED' && verificationRetry.selector.revisionSha,
    SHA('f'),
  );
});

test('SR19: a matched row with no usable input refuses instead of falling to the next row', () => {
  // The whole failure mode this contract exists for is the fall-through: a run that should have
  // stopped gets a baseline that merely looks runnable. A verification with no candidate must not
  // quietly become "start from main and check whatever is there".
  assert.throws(
    () => resolveSource(input({ task: { verifiesTaskId: 't-subject' } })),
    (error: unknown) =>
      error instanceof SourceResolutionRefusal && error.code === 'BASE_SHA_UNAVAILABLE',
  );
});

test("P1: a verification pins its subject's commit, with the authority that commit can be had from", () => {
  for (const refAuthority of ['REMOTE', 'RUNNER_LOCAL'] as const) {
    const resolved = resolveSource(input({
      task: { verifiesTaskId: 't-subject' },
      integrationLineHasLanding: true,
      subjectCandidate: { kind: 'COMMIT', taskId: 't-subject', commitSha: SHA('f'), refAuthority },
    }));
    assert.equal(resolved.state, 'SELECTED');
    assert.equal(resolved.reason.rank, 'P1');
    assert.equal(resolved.selector.kind, 'VERIFICATION_SUBJECT');
    assert.equal(resolved.selector.revisionSha, SHA('f'));
    assert.equal(resolved.selector.ref, null);
    assert.equal(resolved.selector.refAuthority, refAuthority);
  }
});

test('P1: a subject with no commit of its own leaves the baseline to the rows below', () => {
  // Not SR19's fall-through: that the subject committed nothing is a known fact, not a missing input.
  const none = (task: Partial<SourceResolutionInput['task']>, more: Parameters<typeof input>[0] = {}) => resolveSource(input({
    ...more, task: { verifiesTaskId: 't-subject', ...task }, subjectCandidate: { kind: 'NO_COMMIT', taskId: 't-subject' },
  }));
  assert.equal(none({}).reason.rank, 'P5');
  assert.equal(none({}, { prerequisiteCheckpoints: [{ taskId: 't-a', commitSha: SHA('b'), kind: 'ACCEPTED' }] }).reason.rank, 'P4');
  assert.equal(none({ attemptGeneration: 1n, inheritedKnownGoodSha: SHA('e') }).reason.rank, 'P3');
  assert.equal(none({ pinnedRevision: SHA('d') }).reason.rank, 'P2');
});

test('SR15: a pinned revision is a full SHA or a full-name ref; an abbreviation is refused', () => {
  assert.deepEqual(classifyPinnedRevision(SHA('a').toUpperCase()), { kind: 'sha', sha: SHA('a') });
  assert.deepEqual(classifyPinnedRevision('refs/tags/v1'), { kind: 'ref', ref: 'refs/tags/v1' });
  for (const ambiguous of ['a1b2c3d', 'main', 'HEAD', 'origin/main']) {
    assert.throws(
      () => classifyPinnedRevision(ambiguous),
      (error: unknown) =>
        error instanceof SourceResolutionRefusal && error.code === 'CODEBASE_AUTHORITY_INVALID',
      `"${ambiguous}" names a set of commits, not one, and a baseline has to be checkable afterwards`,
    );
  }
});

test('every selector is exactly one of ref-valued or SHA-valued', () => {
  // Migration 0231 states this as a CHECK (`session_source_snapshot_chk`), so a resolver that
  // produced both or neither would not fail here — it would fail at the INSERT, at dispatch time,
  // as a constraint violation with no explanation attached.
  const cases = [
    input(),
    input({ task: { pinnedRevision: 'refs/heads/topic' } }),
    input({ task: { pinnedRevision: SHA('9') } }),
    input({ task: { attemptGeneration: 1n, inheritedKnownGoodSha: SHA('8') } }),
    input({
      task: { dependsOnTaskIds: ['t-a'] },
      prerequisiteCheckpoints: [{ taskId: 't-a', commitSha: SHA('7'), kind: 'ACCEPTED' }],
    }),
  ];
  for (const one of cases) {
    const resolved = resolveSource(one);
    assert.equal(resolved.state, 'SELECTED');
    assert.equal(
      (resolved.selector.ref === null) !== (resolved.selector.revisionSha === null),
      true,
      `${resolved.selector.kind} produced both or neither`,
    );
    // SR18: a baseline that cannot say why it was chosen leaves the UI with nothing to answer
    // "why did this run start here" with.
    assert.match(resolved.reason.rank, /^P[1-5]$/);
    assert.ok(resolved.reason.because.length > 0);
  }
});

test('SR1/SR17: the resolver cannot read WHERE, because its input has nowhere to put it', () => {
  // A source-level assertion on purpose. The type already makes the leak unrepresentable, but a
  // type is erased at runtime and a `(input as any).workspace` would compile — this is what makes
  // "WHERE decides SOURCE" fail as a test rather than as a review comment somebody forgot to make.
  const source = readFileSync(path.join(SRC, 'projects/source-selector.ts'), 'utf8');
  // Comments AND string literals are blanked. Prose may name a workspace — the sentence this
  // resolver hands the UI for a Legacy task says the run starts wherever the workspace already is,
  // and that is the true and useful thing to tell a person. What must not exist is a place the code
  // READS one, so what is scanned is identifiers.
  const code = source
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .split('\n')
    .filter((line) => !/^\s*\/\//.test(line))
    .join('\n')
    .replace(/'(?:[^'\\]|\\.)*'/g, "''")
    .replace(/`(?:[^`\\]|\\.)*`/g, '``');
  for (const forbidden of ['workspace', 'workDir', 'defaultMergeTarget', 'assignedRunner', 'HEAD']) {
    assert.equal(
      new RegExp(`\\b${forbidden}\\b`, 'i').test(code),
      false,
      `the resolver names ${forbidden} — the one input SOURCE may never have is where it runs`,
    );
  }
});

test('the same task resolves identically however many times it is asked', () => {
  // The selector is frozen into one INSERT and never rewritten, so a resolver that depended on
  // anything outside its input would make "what did this session freeze" unanswerable after the
  // fact. Includes ordering: `requiredContains` is a set the database stores as an array.
  const one = input({
    task: { dependsOnTaskIds: ['t-a', 't-b'] },
    prerequisiteCheckpoints: [
      { taskId: 't-b', commitSha: SHA('2'), kind: 'ACCEPTED' },
      { taskId: 't-a', commitSha: SHA('1'), kind: 'ACCEPTED' },
      { taskId: 't-a', commitSha: SHA('1'), kind: 'ACCEPTED' },
    ],
  });
  const first = resolveSource(one);
  const second = resolveSource(one);
  assert.deepEqual(first, second);
  assert.deepEqual(
    first.state === 'SELECTED' ? first.selector.requiredContains : null,
    [SHA('1'), SHA('2')],
  );
});

// SR55 — row PF: a task forked from the session that created it.

const FORK = {
  sessionId: '00000000-0000-4000-8000-0000000000f5',
  sessionTitle: 'Refactor the claim path',
  sha: SHA('5'),
  includesUncommitted: true,
};

test('PF: a forked task outside any project starts from the snapshot, SHA-valued and RUNNER_LOCAL', () => {
  const resolved = resolveSource(input({ codebase: null, task: { projectId: null, fork: FORK } }));
  assert.equal(resolved.state, 'SELECTED');
  assert.deepEqual(resolved.state === 'SELECTED' && resolved.selector, {
    kind: 'SESSION_FORK',
    codebaseId: null,
    repoUrl: null,
    rootCommitSha: null,
    ref: null,
    revisionSha: SHA('5'),
    configRevision: null,
    refAuthority: 'RUNNER_LOCAL',
    requiredContains: [],
  });
  assert.equal(resolved.reason.rank, 'PF');
  assert.equal(
    resolved.reason.because,
    'Forked from session «Refactor the claim path» at 5555555 (includes uncommitted changes)',
  );
});

test("D7 PF ∩ P0': a fork beats Legacy, for a non-project task and for a codeless one alike", () => {
  // Both predicates hold: no binding, and a fork. P0' winning would start the run from whatever the
  // workspace's checkout has checked out — the one starting point the fork was filed to replace.
  for (const task of [{ projectId: null, fork: FORK }, { codeless: true, fork: FORK }]) {
    const resolved = resolveSource(input({ codebase: null, task }));
    assert.equal(resolved.state === 'SELECTED' && resolved.selector.kind, 'SESSION_FORK');
    assert.equal(resolved.reason.rank, 'PF');
  }
});

test('SR55/SR12: every retry of a forked task resolves the same snapshot, whatever the attempt carries', () => {
  // PF reads the task's own create-time columns, so a retry with a known-good commit of its own still
  // starts from S: there is no row underneath PF for a moved tip to win.
  const first = resolveSource(input({ codebase: null, task: { fork: FORK } }));
  const retry = resolveSource(input({
    codebase: null,
    task: { fork: FORK, attemptGeneration: 3n, inheritedKnownGoodSha: SHA('e') },
  }));
  assert.deepEqual(retry, first);
});

test('D8: a fork in a project with a code binding is refused, never resolved by P1–P5', () => {
  // SR19's shape: P5 would be a baseline that merely looks runnable, and it would silently drop the fork.
  for (const task of [{ fork: FORK }, { fork: FORK, codeless: true }, { fork: FORK, pinnedRevision: SHA('9') }]) {
    assert.throws(
      () => resolveSource(input({ task })),
      (error: unknown) =>
        error instanceof SourceResolutionRefusal && error.code === 'FORK_IN_BOUND_PROJECT'
        && (error.detail as { forkSessionId?: string }).forkSessionId === FORK.sessionId,
    );
  }
});

test('PF refuses a snapshot that is not a full commit rather than starting elsewhere', () => {
  assert.throws(
    () => resolveSource(input({ codebase: null, task: { fork: { ...FORK, sha: 'abc1234' } } })),
    (error: unknown) => error instanceof SourceResolutionRefusal && error.code === 'BASE_SHA_UNAVAILABLE',
  );
});

test("SR18: the fork's reason names the session, the short commit, and uncommitted edits only when there were some", () => {
  assert.equal(forkReason('Fix login', SHA('a'), false), 'Forked from session «Fix login» at aaaaaaa');
  assert.equal(forkReason('  ', SHA('b'), true), 'Forked from a session at bbbbbbb (includes uncommitted changes)');
  assert.equal(forkReason(null, SHA('c'), false), 'Forked from a session at ccccccc');
});

test('Agent-First Landing §10.2: CANDIDATE_COMMIT pins both the holding ref and exact candidateCommitSha', () => {
  const candidateId = '01950000-0000-7000-8000-0000000000aa';
  const selector = candidateCommitSelector({
    codebase: CODEBASE,
    candidateId,
    candidateCommitSha: SHA('F'),
  });
  assert.deepEqual(selector, {
    kind: 'CANDIDATE_COMMIT',
    codebaseId: CODEBASE.id,
    repoUrl: CODEBASE.canonicalRepoUrl,
    rootCommitSha: CODEBASE.rootCommitSha,
    ref: candidateHoldingRef(candidateId),
    revisionSha: SHA('f'),
    configRevision: CODEBASE.configRevision,
    refAuthority: CODEBASE.refAuthority,
    requiredContains: [],
  });
  assert.equal(selector.ref, `refs/heads/orbit/candidate/${candidateId}`);
  assert.throws(
    () => candidateCommitSelector({ codebase: CODEBASE, candidateId, candidateCommitSha: 'deadbeef' }),
    (error: unknown) => error instanceof SourceResolutionRefusal && error.code === 'BASE_SHA_UNAVAILABLE',
  );
});
