import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ConflictException } from '@nestjs/common';
import {
  assessMachineReadiness, machineManualOnly, selectWorkspaceMachine, workspaceMachineCandidates,
  type MachineAssessment, type MachinePlacement, type MachineReadiness,
} from './machine-selection';

const ready: MachineReadiness = {
  online: true, wakeable: false, cloneState: 'READY', workDirFreeBytes: null, minFreeDiskMb: 1,
  noLogin: null, accountDeferred: false, modelMissing: false,
};
function machine(id: string, position: number, facts: Partial<MachineReadiness> = {}, refusal?: ConflictException) {
  return {
    id, runnerId: 'runner-' + id, position, createdAt: new Date(0), schedulingMode: 'AUTO' as 'AUTO' | 'MANUAL',
    runner: { name: id, displayName: null }, facts: { ...ready, ...facts }, refusal,
  };
}
function select(rows: ReturnType<typeof machine>[], placement: MachinePlacement = { ownerPick: false }) {
  const candidates = workspaceMachineCandidates(rows, placement);
  return selectWorkspaceMachine(candidates.map((m): MachineAssessment<string> => m.refusal
    ? { machine: m, refusal: m.refusal }
    : { machine: m, pass: assessMachineReadiness(m.facts).pass, start: m.id }),
    placement.machineId || placement.assignedRunnerId || placement.forkRunnerId || placement.subjectRunner ? [] : rows.filter(m => m.schedulingMode === 'MANUAL')
      .map(m => ({ machine: m, refusal: machineManualOnly(m.runner.name) })));
}

const later = machine('B', 1);
const region = new ConflictException({ code: 'CLAUDE_REGION_UNSUPPORTED', message: 'Region blocked' });
const signedOut = new ConflictException({ code: 'ENGINE_SIGNED_OUT', message: 'Sign in', requiredAction: 'AWAIT_USER_FIX' });
for (const [what, facts, refusal] of [
  ['offline', { online: false }], ['region-blocked', {}, region], ['signed out', {}, signedOut],
  ['pending', { cloneState: 'PENDING' }], ['cloning', { cloneState: 'CLONING' }], ['clone failed', { cloneState: 'FAILED' }],
  ['below disk floor', { workDirFreeBytes: 1048575n }], ['account paused or exhausted', { accountDeferred: true }],
  ['pinned model missing', { modelMissing: true }],
] as const) {
  test(`a ready machine follows the first machine when it is ${what}`, () => {
    const first = machine('A', 0, facts, refusal);
    assert.equal(select([later, first]), 'B');
    if (!refusal) assert.equal(select([first]), 'A');
  });
}

test('first ready wins, including asleep Cloud and a disk exactly at the floor', () => {
  assert.equal(select([later, machine('A', 0, { online: false, wakeable: true, workDirFreeBytes: 1048576n })]), 'A');
  assert.equal(select([later, machine('A', 0, { cloneState: null })]), 'A');
});

test('cloning alone wins pass 2, offline plus cloning waits for pass 3, and all offline queues on the first', () => {
  const offline = machine('A', 0, { online: false });
  assert.equal(select([offline, machine('B', 1, { cloneState: 'PENDING' })]), 'B');
  assert.equal(select([offline, machine('B', 1, { cloneState: 'CLONING', online: false })]), 'A');
  assert.equal(select([machine('B', 1, { online: false }), offline]), 'A');
});

test('position ties are broken by creation time then id, independently of input order', () => {
  const newer = { ...machine('A', 0), createdAt: new Date(100) };
  assert.equal(select([machine('D', 0), newer, machine('C', 0)]), 'C');
  assert.equal(selectWorkspaceMachine([
    { machine: later, pass: 1, start: 'later' }, { machine: newer, pass: 1, start: 'first' },
  ]), 'first');
});

test('a multi-machine refusal includes manual rows, with the first eligible machine’s recovery at the top', () => {
  const manual = { ...machine('A', 0), schedulingMode: 'MANUAL' as const };
  assert.throws(() => select([manual, machine('B', 1, {}, signedOut)]), (e: ConflictException) => {
    const body = e.getResponse() as { code: string; action: string; machines: { code: string }[] };
    assert.equal(body.code, 'ENGINE_SIGNED_OUT');
    assert.equal(body.action, 'AWAIT_USER_FIX');
    assert.deepEqual(body.machines.map(m => m.code), ['MACHINE_MANUAL_ONLY', 'ENGINE_SIGNED_OUT']);
    return true;
  });
});

test('a repair code embedded in a legacy runner message is available on the aggregate refusal', () => {
  const install = new ConflictException('DSH_NOT_INSTALLED: install the runtime');
  assert.throws(() => select([machine('A', 0, {}, install), machine('B', 1, {}, signedOut)]), code('DSH_NOT_INSTALLED'));
});

const code = (want: string) => (e: unknown) =>
  e instanceof ConflictException && (e.getResponse() as { code: string }).code === want;

test('automatic and runner-authenticated picks respect manual-only, even when explicitly pinned', () => {
  const manual = { ...machine('A', 0), schedulingMode: 'MANUAL' as const };
  assert.equal(select([manual, later]), 'B');
  assert.throws(() => select([manual]), code('WORKSPACE_NO_MACHINE'));
  assert.throws(() => select([]), code('WORKSPACE_NO_MACHINE'));
  for (const pin of [{ machineId: 'A' }, { assignedRunnerId: 'runner-A' }]) {
    assert.throws(() => select([manual, later], { ...pin, ownerPick: false }), code('MACHINE_MANUAL_ONLY'));
    assert.equal(select([manual, later], { ...pin, ownerPick: true }), 'A');
  }
});

test('explicit machine and runner must name the same attachment, and a fork never moves', () => {
  const rows = [machine('A', 0), machine('B', 1, { online: false })];
  for (const pin of [{ machineId: 'C' }, { assignedRunnerId: 'runner-C' }, { machineId: 'A', assignedRunnerId: 'runner-B' }]) {
    assert.throws(() => select(rows, { ...pin, ownerPick: true }), code('RUNNER_NOT_ATTACHED'));
  }
  assert.equal(select(rows, { forkRunnerId: 'runner-B', ownerPick: false }), 'B');
  assert.throws(() => select(rows, { forkRunnerId: 'runner-C', ownerPick: false }), code('FORK_RUNNER_NOT_ATTACHED'));
  assert.throws(() => select(rows, { forkRunnerId: 'runner-B', machineId: 'A', ownerPick: true }), code('FORK_SOURCE_NOT_REACHABLE'));
});

test('a verification of an unlanded commit runs only on the machine that has it, and the refusal names it', () => {
  const rows = [machine('A', 0), machine('B', 1, { online: false })];
  const on = (id: string) => ({ subjectRunner: { id: 'runner-' + id, name: 'build ' + id }, ownerPick: false });
  assert.equal(select(rows, on('B')), 'B', 'not A, though A is first and online');
  for (const placement of [on('C'), { ...on('B'), machineId: 'A', ownerPick: true }, { ...on('B'), assignedRunnerId: 'runner-A' }]) {
    assert.throws(() => select(rows, placement), (e: unknown) => {
      assert.ok(code('SUBJECT_RUNNER_REQUIRED')(e));
      assert.match((e as ConflictException).message, new RegExp(`only on ${placement.subjectRunner.name},`));
      return true;
    });
  }
});

test('one refusal preserves the exception itself and all hard refusals retain the first recovery action', () => {
  const first = machine('A', 0, {}, signedOut);
  assert.throws(() => select([first]), e => e === signedOut);
  assert.throws(() => select([machine('B', 1, {}, region), first]), (e: unknown) => {
    assert.ok(e instanceof ConflictException);
    assert.deepEqual(e.getResponse(), {
      code: 'ENGINE_SIGNED_OUT', message: 'Sign in', requiredAction: 'AWAIT_USER_FIX',
      statusCode: 409, error: 'NO_MATCHING_MACHINE', action: 'AWAIT_USER_FIX',
      machines: [
        { machineId: 'A', runnerId: 'runner-A', name: 'A', code: 'ENGINE_SIGNED_OUT', reason: 'Sign in', action: 'AWAIT_USER_FIX' },
        { machineId: 'B', runnerId: 'runner-B', name: 'B', code: 'CLAUDE_REGION_UNSUPPORTED', reason: 'Region blocked' },
      ],
    });
    return true;
  });
});
