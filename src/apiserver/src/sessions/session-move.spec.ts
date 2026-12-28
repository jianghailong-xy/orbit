import assert from 'node:assert/strict';
import { test } from 'node:test';

import { AgentProvider } from '@orbit/shared';

import {
  MOVE_REFUSAL,
  SESSION_MOVE_V1,
  type SessionMoveFacts,
  accountsAfterMove,
  handoffAfterMove,
  mergeTargetOf,
  moveConversation,
  moveIsHandoff,
  moveNeedsRunnerOnline,
  moveTargetRefusal,
  sessionHandoffSeedOf,
  sessionMoveVerdict,
} from './session-move';

const session = (over: Partial<{ mergeTarget: string | null; mergeTargets: string[] }> = {}) => ({
  mergeTarget: null,
  mergeTargets: ['main', 'master'],
  ...over,
});

test('project code tasks default their merge target to the integration branch', () => {
  assert.equal(mergeTargetOf(session(), 'workspace-default', 'refs/heads/project/alpha'), 'project/alpha');
});

test('an explicit session merge target still overrides the project line', () => {
  assert.equal(
    mergeTargetOf(session({ mergeTarget: 'release' }), 'workspace-default', 'refs/heads/project/alpha'),
    'release',
  );
});

test('sessions without a project line retain workspace and runner fallbacks', () => {
  assert.equal(mergeTargetOf(session(), 'workspace-default'), 'workspace-default');
  assert.equal(mergeTargetOf(session({ mergeTargets: ['master'] }), null), 'master');
});

test('P6b a workspace move keeps a Cursor CLI session on the account it runs on, and clears it on another runner', () => {
  const WORK = 'c41e0b7a';
  const engines = [{
    engine: 'cursor',
    installed: true,
    auth: 'yes',
    accounts: [
      { id: 'default', home: '/root/.orbit/cursor/default', auth: 'yes' },
      { id: WORK, name: 'Work', home: `/root/.orbit/cursor-accounts/${WORK}`, auth: 'yes' },
    ],
  }];
  const none = { claudeAccount: null, codexAccount: null, kimiAccount: null, cursorAccount: null };
  // One that follows its workspace's pick has it written onto the session: the next workspace's pick does
  // not carry its conversation to another account (D5).
  assert.deepEqual(
    accountsAfterMove({
      sameRunner: true,
      session: { provider: 'cursor', ...none },
      from: { env: null, ...none, cursorAccount: WORK },
      runnerEngines: engines,
    }),
    { cursorAccount: WORK },
  );
  // Its own pick stays its own.
  assert.deepEqual(
    accountsAfterMove({
      sameRunner: true,
      session: { provider: 'cursor', ...none, cursorAccount: 'default' },
      from: { env: null, ...none, cursorAccount: WORK },
      runnerEngines: engines,
    }),
    { cursorAccount: 'default' },
  );
  // On a Cursor key it spends no account of the runner's.
  assert.deepEqual(
    accountsAfterMove({ sameRunner: true, session: { provider: 'cursor-team', ...none }, from: { env: null, ...none }, runnerEngines: engines }),
    {},
  );
  // On another runner an account id names nothing: cleared, every engine's.
  assert.deepEqual(
    accountsAfterMove({ sameRunner: false, session: { provider: 'cursor', ...none, cursorAccount: WORK }, from: null, runnerEngines: engines }),
    {
      claudeAccount: null, claudeAccountPinned: false, codexAccount: null, codexAccountPinned: false,
      antigravityAccount: null, antigravityAccountPinned: false, kimiAccount: null, kimiAccountPinned: false,
      cursorAccount: null, cursorAccountPinned: false,
    },
  );
});

/** An idle session of a person's, still held by its runner, as the move panel judges it. */
function idleFacts(over: Partial<SessionMoveFacts> = {}): SessionMoveFacts {
  return {
    turnState: null, finishedAt: null, deletedAt: null, completedAt: null, importSourceCwd: null, taskId: null,
    dispatchOrigin: 'USER', cancelRequestedAt: null, engineTurnActive: false, runningBgShells: [], liveApprovals: 0,
    queuedTurns: 0, mergeStatus: null, commitStatus: null, mergeRecoveryOpen: false, retryAt: null,
    runtime: AgentProvider.CLAUDE, ...over,
  };
}

test('the move releases a held session itself: idle, or already being let go, it moves after its release', () => {
  // Idle and held: movable, released by the move first.
  assert.deepEqual(sessionMoveVerdict(idleFacts()), { reason: null, needsEnd: true });
  // Released: moves at once.
  assert.deepEqual(sessionMoveVerdict(idleFacts({ finishedAt: new Date() })), { reason: null, needsEnd: false });
  // Its end already asked for — even mid-turn, with a job still running — is a release under way, which the move
  // waits for rather than refusing with a word about ending.
  for (const over of [{}, { turnState: 'IN_FLIGHT' as const }, { runningBgShells: ['toolu_bg'] }]) {
    assert.deepEqual(sessionMoveVerdict(idleFacts({ cancelRequestedAt: new Date(), ...over })), { reason: null, needsEnd: true });
  }
  // Not asked to end, a running one still has to be stopped by the person first.
  assert.equal(sessionMoveVerdict(idleFacts({ turnState: 'IN_FLIGHT' })).reason, MOVE_REFUSAL.STOP);
  // No refusal of the move speaks of ending the session.
  for (const sentence of Object.values(MOVE_REFUSAL)) assert.doesNotMatch(sentence, /\bend(ed|ing)?\b/i);
  assert.equal(moveNeedsRunnerOnline({ name: 'ws04', displayName: 'Mac mini' }), 'Mac mini has to be online to move this session.');
  assert.equal(moveNeedsRunnerOnline(null), 'Its runner has to be online to move this session.');
});

test('a move hands the conversation over where its engine cannot take it: never Claude, Codex and PI only across runners', () => {
  for (const runtime of Object.values(AgentProvider)) {
    const across = moveIsHandoff(runtime, false);
    const within = moveIsHandoff(runtime, true);
    if (runtime === AgentProvider.CLAUDE) {
      assert.deepEqual([within, across], [false, false], 'Claude is carried on its runner and rebuilt on another');
    } else if (runtime === AgentProvider.CODEX || runtime === AgentProvider.PI) {
      assert.deepEqual([within, across], [false, true], `${runtime} continues on its own runner`);
    } else {
      assert.deepEqual([within, across], [true, true], `${runtime} is handed over wherever it goes`);
    }
  }
});

test('the panel says how each engine\'s conversation comes along, on the same runner and on another', () => {
  const said = Object.fromEntries(
    Object.values(AgentProvider).map((runtime) => [runtime, [moveConversation(runtime, true), moveConversation(runtime, false)]]),
  );
  assert.deepEqual(said, {
    [AgentProvider.CLAUDE]: ['continues', 'rebuilt'],
    [AgentProvider.CODEX]: ['continues', 'handedOver'],
    [AgentProvider.PI]: ['continues', 'handedOver'],
    [AgentProvider.KIMI]: ['handedOver', 'handedOver'],
    [AgentProvider.GROK]: ['handedOver', 'handedOver'],
    [AgentProvider.ANTIGRAVITY]: ['handedOver', 'handedOver'],
    [AgentProvider.DSH]: ['handedOver', 'handedOver'],
    [AgentProvider.CURSOR]: ['handedOver', 'handedOver'],
    [AgentProvider.OPENCODE]: ['handedOver', 'handedOver'],
  });
});

test('a PI session moves: natively to its own runner, by handoff to another that reads the seed', () => {
  assert.deepEqual(sessionMoveVerdict(idleFacts({ runtime: AgentProvider.PI, finishedAt: new Date() })), { reason: null, needsEnd: false });
  const target = {
    enabled: true, runnerId: 'wikova',
    runner: { name: 'wikova', displayName: null, capabilities: [SESSION_MOVE_V1], engines: [{ engine: 'pi', installed: true }] },
  };
  const pi = { runtime: AgentProvider.PI, assignedRunnerId: 'wikova', runnerName: 'wikova' };
  assert.equal(moveIsHandoff(AgentProvider.PI, true), false);
  assert.equal(moveTargetRefusal(pi, target), null, 'a same-runner target is offered');
  const elsewhere = { ...pi, assignedRunnerId: 'laptop', runnerName: 'Laptop' };
  assert.equal(moveTargetRefusal(elsewhere, target), 'Update wikova to move sessions here');
  const handoff = { ...target, runner: { ...target.runner, capabilities: [SESSION_MOVE_V1, 'session-handoff/v1'] } };
  assert.equal(moveTargetRefusal(elsewhere, handoff), null);
  const noPi = { ...handoff, runner: { ...handoff.runner, engines: [{ engine: 'pi', installed: false }] } };
  assert.equal(moveTargetRefusal(pi, noPi), "wikova can't run Pi");
});

const moveTarget = (capabilities: string[]) => ({
  enabled: true, runnerId: 'destination',
  runner: { name: 'ws04', displayName: 'Mac mini', capabilities, engines: null },
});

test('a handoff target needs both move and handoff support', () => {
  const pi = { runtime: AgentProvider.PI, assignedRunnerId: 'source' };
  const kimi = { runtime: AgentProvider.KIMI, assignedRunnerId: 'destination' };
  const update = 'Update Mac mini to move sessions here';
  for (const session of [pi, kimi]) {
    assert.equal(moveTargetRefusal(session, moveTarget([SESSION_MOVE_V1])), update);
    assert.equal(moveTargetRefusal(session, moveTarget(['session-handoff/v1'])), update);
    assert.equal(moveTargetRefusal(session, moveTarget([SESSION_MOVE_V1, 'session-handoff/v1'])), null);
  }
});

test('native moves still work on a runner with only move support', () => {
  const target = moveTarget([SESSION_MOVE_V1]);
  const pi = { runtime: AgentProvider.PI, assignedRunnerId: target.runnerId };
  const claude = { runtime: AgentProvider.CLAUDE, assignedRunnerId: 'source' };
  assert.equal(moveTargetRefusal(pi, target), null);
  assert.equal(moveTargetRefusal(claude, target), null);
});

test('a Kimi session can leave its workspace when idle or released', () => {
  const kimi = { runtime: AgentProvider.KIMI };
  assert.deepEqual(sessionMoveVerdict(idleFacts(kimi)), { reason: null, needsEnd: true });
  assert.deepEqual(sessionMoveVerdict(idleFacts({ ...kimi, finishedAt: new Date() })), { reason: null, needsEnd: false });
  assert.equal(sessionMoveVerdict(idleFacts({ ...kimi, turnState: 'IN_FLIGHT' })).reason, MOVE_REFUSAL.STOP);
});

test('a Grok session can leave its workspace when idle or released, and is handed over wherever it goes', () => {
  const grok = { runtime: AgentProvider.GROK };
  assert.deepEqual(sessionMoveVerdict(idleFacts(grok)), { reason: null, needsEnd: true });
  assert.deepEqual(sessionMoveVerdict(idleFacts({ ...grok, finishedAt: new Date() })), { reason: null, needsEnd: false });
  assert.equal(sessionMoveVerdict(idleFacts({ ...grok, turnState: 'IN_FLIGHT' })).reason, MOVE_REFUSAL.STOP);
  // Its conversation is in a home of the session's own on the old runner, or that machine's ~/.grok: a move to the
  // same runner hands it over too, so the target has to read the seed.
  const moved = { ...grok, assignedRunnerId: 'destination' };
  assert.equal(moveIsHandoff(AgentProvider.GROK, true), true);
  assert.equal(moveTargetRefusal(moved, moveTarget([SESSION_MOVE_V1])), 'Update Mac mini to move sessions here');
  assert.equal(moveTargetRefusal(moved, moveTarget([SESSION_MOVE_V1, 'session-handoff/v1'])), null);
});

test('an Antigravity session can leave its workspace when idle or released, and is handed over wherever it goes', () => {
  const agy = { runtime: AgentProvider.ANTIGRAVITY };
  assert.deepEqual(sessionMoveVerdict(idleFacts(agy)), { reason: null, needsEnd: true });
  assert.deepEqual(sessionMoveVerdict(idleFacts({ ...agy, finishedAt: new Date() })), { reason: null, needsEnd: false });
  assert.equal(sessionMoveVerdict(idleFacts({ ...agy, turnState: 'IN_FLIGHT' })).reason, MOVE_REFUSAL.STOP);
  const moved = { ...agy, assignedRunnerId: 'destination' };
  assert.equal(moveIsHandoff(AgentProvider.ANTIGRAVITY, true), true);
  assert.equal(moveTargetRefusal(moved, moveTarget([SESSION_MOVE_V1])), 'Update Mac mini to move sessions here');
  assert.equal(moveTargetRefusal(moved, moveTarget([SESSION_MOVE_V1, 'session-handoff/v1'])), null);
});

test('a DeepSeek Harness session can leave its workspace when idle or released, and is handed over wherever it goes', () => {
  const dsh = { runtime: AgentProvider.DSH };
  assert.deepEqual(sessionMoveVerdict(idleFacts(dsh)), { reason: null, needsEnd: true });
  assert.deepEqual(sessionMoveVerdict(idleFacts({ ...dsh, finishedAt: new Date() })), { reason: null, needsEnd: false });
  assert.equal(sessionMoveVerdict(idleFacts({ ...dsh, turnState: 'IN_FLIGHT' })).reason, MOVE_REFUSAL.STOP);
  const moved = { ...dsh, assignedRunnerId: 'destination' };
  assert.equal(moveIsHandoff(AgentProvider.DSH, true), true);
  assert.equal(moveIsHandoff(AgentProvider.DSH, false), true);
  assert.equal(moveTargetRefusal(moved, moveTarget([SESSION_MOVE_V1])), 'Update Mac mini to move sessions here');
  const handoff = moveTarget([SESSION_MOVE_V1, 'session-handoff/v1']);
  assert.equal(moveTargetRefusal(moved, handoff), null);
  const noDsh = { ...handoff, runner: { ...handoff.runner, engines: [{ engine: AgentProvider.DSH, installed: false }] } };
  assert.equal(moveTargetRefusal(moved, noDsh), "Mac mini can't run DeepSeek Harness");
});

test('a Cursor CLI session can move by handoff when idle or released', () => {
  const cursor = { runtime: AgentProvider.CURSOR };
  assert.deepEqual(sessionMoveVerdict(idleFacts(cursor)), { reason: null, needsEnd: true });
  assert.deepEqual(sessionMoveVerdict(idleFacts({ ...cursor, finishedAt: new Date() })), { reason: null, needsEnd: false });
  assert.equal(sessionMoveVerdict(idleFacts({ ...cursor, turnState: 'IN_FLIGHT' })).reason, MOVE_REFUSAL.STOP);
  for (const sameRunner of [true, false]) {
    assert.equal(moveIsHandoff(AgentProvider.CURSOR, sameRunner), true);
    const moved = { ...cursor, assignedRunnerId: sameRunner ? 'destination' : 'source' };
    assert.equal(moveTargetRefusal(moved, moveTarget([SESSION_MOVE_V1])), 'Update Mac mini to move sessions here');
    assert.equal(moveTargetRefusal(moved, moveTarget([SESSION_MOVE_V1, 'session-handoff/v1'])), null);
  }
});

test('an OpenCode session can leave its workspace when idle or released, and is handed over wherever it goes', () => {
  const opencode = { runtime: AgentProvider.OPENCODE };
  assert.deepEqual(sessionMoveVerdict(idleFacts(opencode)), { reason: null, needsEnd: true });
  assert.deepEqual(sessionMoveVerdict(idleFacts({ ...opencode, finishedAt: new Date() })), { reason: null, needsEnd: false });
  assert.equal(sessionMoveVerdict(idleFacts({ ...opencode, turnState: 'IN_FLIGHT' })).reason, MOVE_REFUSAL.STOP);
  for (const sameRunner of [true, false]) {
    assert.equal(moveIsHandoff(AgentProvider.OPENCODE, sameRunner), true);
    const moved = { ...opencode, assignedRunnerId: sameRunner ? 'destination' : 'source' };
    assert.equal(moveTargetRefusal(moved, moveTarget([SESSION_MOVE_V1])), 'Update Mac mini to move sessions here');
    assert.equal(moveTargetRefusal(moved, moveTarget([SESSION_MOVE_V1, 'session-handoff/v1'])), null);
  }
});

test('Codex moves to another runner by handoff, and keeps its thread on its own', () => {
  const update = 'Update Mac mini to move sessions here';
  // Its thread stays in the old machine's account directory: another runner hands the conversation over, so it needs
  // a runner that seeds from the record — and nothing else stops it now.
  const across = { runtime: AgentProvider.CODEX, assignedRunnerId: 'source' };
  assert.equal(moveTargetRefusal(across, moveTarget([SESSION_MOVE_V1])), update);
  assert.equal(moveTargetRefusal(across, moveTarget([SESSION_MOVE_V1, 'session-handoff/v1'])), null);
  // Its own runner resumes the thread: move support alone will do.
  const within = { runtime: AgentProvider.CODEX, assignedRunnerId: 'destination' };
  assert.equal(moveTargetRefusal(within, moveTarget([SESSION_MOVE_V1])), null);
  // A runner that says it has no Codex still can't take it.
  const target = moveTarget([SESSION_MOVE_V1, 'session-handoff/v1']);
  const noCodex = { ...target, runner: { ...target.runner, engines: [{ engine: AgentProvider.CODEX, installed: false }] } };
  assert.equal(moveTargetRefusal(across, noCodex), "Mac mini can't run Codex");
});

test('a handoff move clears the runtime session id and sets the flag to where the session came from', () => {
  assert.deepEqual(
    handoffAfterMove({ seedFromRecord: null, branch: 'orbit/ledger-a1b2c3', workspace: { name: 'wikova home' } }),
    { runtimeSessionId: null, seedFromRecord: { workspace: 'wikova home', branch: 'orbit/ledger-a1b2c3' } },
  );
  // One that ran in its workspace's own directory left its work there, on no branch of its own.
  assert.deepEqual(
    handoffAfterMove({ seedFromRecord: null, branch: null, workspace: { name: 'notes' } }),
    { runtimeSessionId: null, seedFromRecord: { workspace: 'notes' } },
  );
  // Moved again before the handoff was taken: the conversation is still where the first move found it.
  assert.deepEqual(
    handoffAfterMove({ seedFromRecord: { workspace: 'wikova home' }, branch: 'orbit/ledger-a1b2c3', workspace: { name: 'site' } }),
    { runtimeSessionId: null },
  );
});

test('a machine switch names the machine it left, until a move to another workspace leaves the code there after all', () => {
  const home = { branch: 'orbit/ledger-a1b2c3', workspace: { name: 'wikova home' } };
  const switched = { machine: 'wikova', branch: 'orbit/ledger-a1b2c3' };
  assert.deepEqual(handoffAfterMove({ ...home, seedFromRecord: null }, 'wikova'), { runtimeSessionId: null, seedFromRecord: switched });
  // Switched again before the handoff was taken: the branch came along both times.
  assert.deepEqual(handoffAfterMove({ ...home, seedFromRecord: switched }, 'mac-mini'), { runtimeSessionId: null });
  // After a workspace move the code is where that move left it, and a switch does not bring it.
  assert.deepEqual(handoffAfterMove({ ...home, seedFromRecord: { workspace: 'notes' } }, 'wikova'), { runtimeSessionId: null });
  assert.deepEqual(
    handoffAfterMove({ ...home, seedFromRecord: switched }),
    { runtimeSessionId: null, seedFromRecord: { workspace: 'wikova home', branch: 'orbit/ledger-a1b2c3' } },
  );
  assert.deepEqual(sessionHandoffSeedOf(switched), switched, 'the claim hands the machine on');
});

test('a machine switch needs a runner that reads the seed for every engine but Claude', () => {
  const facts = { online: true, git: true };
  const update = 'Update Mac mini to move sessions here';
  for (const runtime of Object.values(AgentProvider)) {
    const session = { runtime, assignedRunnerId: 'source' };
    assert.equal(
      moveTargetRefusal(session, moveTarget(['session-machine-move/v1']), facts),
      runtime === AgentProvider.CLAUDE ? null : update,
      runtime,
    );
    assert.equal(moveTargetRefusal(session, moveTarget(['session-machine-move/v1', 'session-handoff/v1']), facts), null, runtime);
    assert.equal(moveTargetRefusal(session, moveTarget([SESSION_MOVE_V1, 'session-handoff/v1']), facts), update, runtime);
  }
});

test('the claim hands on what a stored flag says of where the session came from, and nothing else', () => {
  assert.deepEqual(sessionHandoffSeedOf({ workspace: 'wikova home', branch: 'orbit/ledger' }), { workspace: 'wikova home', branch: 'orbit/ledger' });
  assert.deepEqual(sessionHandoffSeedOf({ workspace: '', branch: 7, extra: 'x' }), {});
  assert.deepEqual(sessionHandoffSeedOf('not an object'), {});
});
