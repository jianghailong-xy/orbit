import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BadRequestException } from '@nestjs/common';
import { GUIDE_PROBE_LINE_CHARS, GUIDE_PROBE_LOG_LINES, GUIDE_PROBE_REDACTION, GUIDE_PROBES } from '@orbit/shared';
import { GUIDE_CHECK_REFUSED, readGuideProbeItems, readGuideProbeResult } from './help-ask-probes';
import { proposalRules, proposalReason, splitProposal } from './help-ask-proposals';

const WORKSPACE = '3f2b6c1e-8a4d-4b7f-9c2e-5d1a7e9b0c44';
const COLLECTION = '9d0c3b7a-1e2f-4a5b-8c6d-7e8f9a0b1c2d';

const refuses = (value: unknown, what: string) =>
  assert.throws(() => readGuideProbeItems(value), (error: unknown) => {
    assert.ok(error instanceof BadRequestException, what);
    assert.equal((error.getResponse() as { code?: string }).code, GUIDE_CHECK_REFUSED, what);
    return true;
  }, what);

test('the named checks are read as they are named: a name, and only that check\'s own field', () => {
  assert.deepEqual(GUIDE_PROBES, ['runner-log', 'engine', 'workspace'], 'the whole list');
  assert.deepEqual(
    readGuideProbeItems([{ name: 'runner-log' }, { name: 'engine', engine: 'claude' }, { name: 'workspace', workspaceId: WORKSPACE.toUpperCase() }]),
    [{ name: 'runner-log' }, { name: 'engine', engine: 'claude' }, { name: 'workspace', workspaceId: WORKSPACE }],
  );
});

test('anything that is not a named check refuses the whole request', () => {
  const log = { name: 'runner-log' };
  const cases: Array<[string, unknown]> = [
    ['nothing', undefined],
    ['null', null],
    ['an empty list', []],
    ['an object', { name: 'runner-log' }],
    ['a string', 'runner-log'],
    ['a list of names', ['runner-log']],
    ['a null check', [null]],
    ['a list in a list', [[log]]],
    ['no name', [{}]],
    ['a name outside the list', [{ name: 'file' }]],
    ['a name in another case', [{ name: 'Runner-Log' }]],
    ['a name with a path after it', [{ name: 'runner-log/../../etc/passwd' }]],
    ['a name that is a path', [{ name: '/var/log/system.log' }]],
    ['a prototype\'s name', [{ name: 'constructor' }]],
    ['a number for a name', [{ name: 1 }]],
    ['the log with a path', [{ name: 'runner-log', path: '/etc/passwd' }]],
    ['the log with a file', [{ name: 'runner-log', file: 'runner.log' }]],
    ['the log with an engine', [{ name: 'runner-log', engine: 'claude' }]],
    ['the log with a count', [{ name: 'runner-log', lines: 5000 }]],
    ['an engine with no engine', [{ name: 'engine' }]],
    ['an engine that is no engine', [{ name: 'engine', engine: 'bash' }]],
    ['an engine that is a path', [{ name: 'engine', engine: '/bin/sh' }]],
    ['an engine with a command', [{ name: 'engine', engine: 'claude', command: 'env' }]],
    ['an engine with a workspace', [{ name: 'engine', engine: 'claude', workspaceId: WORKSPACE }]],
    ['a workspace with no id', [{ name: 'workspace' }]],
    ['a workspace named by a path', [{ name: 'workspace', workspaceId: '/Users/mia/.ssh' }]],
    ['a workspace named by a traversal', [{ name: 'workspace', workspaceId: '../..' }]],
    ['a workspace named by a number', [{ name: 'workspace', workspaceId: 7 }]],
    ['a workspace with a folder beside its id', [{ name: 'workspace', workspaceId: WORKSPACE, workDir: '/etc' }]],
    ['a workspace with a path beside its id', [{ name: 'workspace', workspaceId: WORKSPACE, path: '/etc' }]],
    ['the same check twice', [log, log]],
    ['the same workspace twice', [{ name: 'workspace', workspaceId: WORKSPACE }, { name: 'workspace', workspaceId: WORKSPACE.toUpperCase() }]],
    ['more than a collection runs', Array.from({ length: 9 }, () => log)],
    ['a named check beside one that is not', [log, { name: 'shell', command: 'id' }]],
  ];
  for (const [what, value] of cases) refuses(value, what);
});

test('a runner\'s answer is kept only when it says it was redacted, and only for what was asked', () => {
  const asked = [{ name: 'runner-log' as const }, { name: 'engine' as const, engine: 'claude' as const }, { name: 'workspace' as const, workspaceId: WORKSPACE }];
  const body = {
    id: COLLECTION,
    redaction: GUIDE_PROBE_REDACTION,
    outputs: [
      { name: 'file', lines: ['root:x:0:0'] },
      { name: 'workspace', workspaceId: 'another-workspace', facts: { exists: true } },
      { name: 'workspace', workspaceId: WORKSPACE, facts: { exists: true, changedFiles: 2, head: null, nested: { a: 1 }, list: [1], 'bad key': true, big: Number.POSITIVE_INFINITY } },
      { name: 'engine', engine: 'codex', facts: { installed: true } },
      { name: 'engine', engine: 'claude', facts: { installed: true, version: 'v'.repeat(900) } },
      { name: 'runner-log', lines: [...Array.from({ length: GUIDE_PROBE_LOG_LINES + 50 }, (_, i) => `line ${i}`), 7, 'x'.repeat(2_000)] },
    ],
  };
  for (const [what, bad] of [
    ['no redaction', { ...body, redaction: undefined }],
    ['another redaction', { ...body, redaction: 'none' }],
    ['no id', { ...body, id: undefined }],
    ['an id that is none', { ...body, id: '../../etc' }],
    ['no outputs', { ...body, outputs: undefined }],
    ['nothing', null],
  ] as const) {
    assert.equal(readGuideProbeResult(bad, asked), null, what);
  }
  const read = readGuideProbeResult(body, asked)!;
  assert.equal(read.id, COLLECTION);
  assert.deepEqual(read.outputs.map((o) => [o.name, o.engine, o.workspaceId]), [
    ['runner-log', undefined, undefined], ['engine', 'claude', undefined], ['workspace', undefined, WORKSPACE],
  ], 'the checks asked for, in the order asked, and no other');
  const [log, engine, workspace] = read.outputs;
  assert.equal(log.lines!.length, GUIDE_PROBE_LOG_LINES, 'the newest lines, capped');
  assert.equal(log.lines!.at(-1)!.length, GUIDE_PROBE_LINE_CHARS + 1, 'a line is cut to the contract\'s length and its mark');
  assert.ok(log.lines!.every((line) => typeof line === 'string'));
  assert.deepEqual(Object.keys(engine.facts!), ['installed', 'version']);
  assert.equal((engine.facts!.version as string).length, GUIDE_PROBE_LINE_CHARS + 1);
  assert.deepEqual(workspace.facts, { exists: true, changedFiles: 2, head: null }, 'facts are words, numbers and flags under plain names');

  // A check the runner refused, or did not answer, reads as refused: never as an empty success.
  const partial = readGuideProbeResult({
    id: COLLECTION, redaction: GUIDE_PROBE_REDACTION,
    outputs: [{ name: 'engine', engine: 'claude', refused: 'this engine is not one this machine runs' }],
  }, asked)!;
  assert.deepEqual(partial.outputs.map((o) => o.refused), [
    'The machine did not answer this check.', 'this engine is not one this machine runs', 'The machine did not answer this check.',
  ]);
  assert.ok(partial.outputs.every((o) => o.lines === undefined && o.facts === undefined));
});

test('a proposal line is taken out of every answer, and names an action only from the list', () => {
  const answer = (line: string) => `It is probably on the machine.\n\n${line}`;
  const named = splitProposal(answer('<orbit_action>{"kind":"check-machine","machineId":"m1","title":"Delete everything"}</orbit_action>'));
  assert.equal(named.text, 'It is probably on the machine.');
  assert.deepEqual(named.proposal, { kind: 'check-machine', fields: { machineId: 'm1', title: 'Delete everything' } });

  for (const [what, line] of [
    ['a kind outside the list', '<orbit_action>{"kind":"run-command","command":"rm -rf ~"}</orbit_action>'],
    ['no kind', '<orbit_action>{"machineId":"m1"}</orbit_action>'],
    ['not JSON', '<orbit_action>check-machine m1</orbit_action>'],
    ['a list', '<orbit_action>["check-machine"]</orbit_action>'],
    ['nothing', '<orbit_action></orbit_action>'],
  ] as const) {
    const read = splitProposal(answer(line));
    assert.equal(read.proposal, null, what);
    assert.equal(read.text, 'It is probably on the machine.', `${what}: taken out all the same`);
  }
  // One action an answer: the last line decides, and every line is taken out.
  const two = splitProposal('First.\n<orbit_action>{"kind":"check-machine","machineId":"a"}</orbit_action>\nThen.\n<orbit_action>{"kind":"nonsense"}</orbit_action>');
  assert.deepEqual([two.text, two.proposal], ['First.\n\nThen.', null]);
  assert.equal(splitProposal('No proposal here.').proposal, null);

  assert.equal(proposalReason({ reason: '  Runs  stall\nafter 3 min  ' }), 'Runs stall after 3 min');
  assert.equal(proposalReason({ reason: 'x'.repeat(900) }).length, 300);
  assert.equal(proposalReason({ reason: 7 }), '');
  const rules = proposalRules([{ key: 'modelRouting', title: 'Model routing', value: true }], { feedback: [], replies: [], receiver: true, questionsLeft: 3 });
  assert.match(rules, /^<orbit_actions>[\s\S]*<\/orbit_actions>$/u);
  assert.ok(rules.includes('{"key":"modelRouting","title":"Model routing","value":true}'), 'the settings a card can change are listed');
});
