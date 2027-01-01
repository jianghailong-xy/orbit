/**
 * What a scheduled run's access level becomes on its engine (schedule-access.ts, design §6.2): the mode, and the
 * tools the claim hands the runner. CHECK_ONLY on Claude Code runs in Default with its own allow and deny lists,
 * because Claude Code's headless Plan never permission-checks Bash, and a shell command it does not judge read-only
 * asks (docs/scheduled-tasks-engine-modes.md §7, §9).
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { PermissionMode } from '@orbit/shared';

import {
  CHECK_ONLY_CLAUDE_ALLOWED_TOOLS,
  CHECK_ONLY_CLAUDE_DENIED_ORBIT_TOOLS,
  CHECK_ONLY_CLAUDE_DISALLOWED_TOOLS,
  checkOnlyRuleRefusal,
  checkOnlyCommandRules,
  checkOnlyRuleCoversApproval,
  CHECK_ONLY_CLAUDE_DENIED_BUILTINS,
  OPEN_PR_DISALLOWED_TOOLS,
  conditionRunAllowedTools,
  CONDITION_RUN_HELD_CAPABILITY,
  conditionRunApproval,
  conditionRunHeld,
  conditionRunRunnerRefusal,
  conditionRunShellCommand,
  conditionRunUnenforceable,
  runTrigger,
  scheduleRunAllowedTools,
  scheduleRunDisallowedTools,
  checkOnlyRefusesApproval,
  runAccessLevel,
  scheduleRunMode,
  scheduleRunPermissionMode,
} from './schedule-access';
import { heldClause, heldCopy } from './schedule-attention';

const WORKSPACE_ALLOWED = ['mcp__orbit__*', 'Bash(npm install:*)', 'Edit'];

test('CHECK_ONLY on Claude Code runs in Default; every other engine and level keeps its mode', () => {
  assert.equal(scheduleRunMode('CHECK_ONLY', 'claude'), PermissionMode.DEFAULT);
  assert.equal(scheduleRunMode('CHECK_ONLY', null), PermissionMode.DEFAULT, 'no engine named is Claude Code');
  assert.equal(scheduleRunMode('OPEN_PR', 'claude'), PermissionMode.ACCEPT_EDITS);
  assert.equal(scheduleRunMode('CHECK_ONLY', 'codex'), PermissionMode.PLAN);
  assert.equal(scheduleRunMode('CHECK_ONLY', 'kimi'), PermissionMode.PLAN);
  assert.equal(scheduleRunMode('CHECK_ONLY', 'opencode'), PermissionMode.PLAN);
});

test('a CHECK_ONLY run on Claude Code is allowed what a check needs and nothing a person\'s sessions allowed', () => {
  const allowed = scheduleRunAllowedTools(WORKSPACE_ALLOWED, 'CHECK_ONLY', 'claude', [
    { toolName: 'Bash', ruleContent: 'npm install:*' },
    { toolName: 'Edit', ruleContent: '' },
  ]);
  assert.deepEqual(allowed, [
    'mcp__orbit__schedule_run_report',
    'mcp__orbit__schedule_get',
    'mcp__orbit__schedule_list',
    'mcp__orbit__condition_get',
    'mcp__orbit__schedule_update',
    'mcp__orbit__schedule_end',
    'mcp__orbit__notify',
    'mcp__orbit__model_tier_list',
    'mcp__orbit__model_tier_add',
    'mcp__orbit__task_get',
    'mcp__orbit__task_list',
    'mcp__orbit__session_get',
    'mcp__orbit__session_list',
    'mcp__orbit__session_search',
    'mcp__orbit__session_turns',
    'mcp__orbit__project_get',
    'mcp__orbit__wiki_search',
    'mcp__orbit__wiki_get',
    'mcp__orbit__wiki_read',
    'mcp__orbit__file_fetch',
    'mcp__orbit__file_list',
    'mcp__orbit__browser_status',
    'mcp__orbit__guide',
    'WebFetch',
    'WebSearch',
  ]);
  assert.deepEqual(allowed, [...CHECK_ONLY_CLAUDE_ALLOWED_TOOLS], 'Bash(npm install:*) came from an interactive session');
  assert.ok(!allowed.includes('mcp__orbit__*'), 'no wildcard over Orbit\'s tools');
  for (const tool of [
    'bg_run', 'session_merge', 'task_start', 'task_update', 'task_reopen', 'session_send', 'project_send',
    'task_create', 'task_create_batch', 'project_create', 'session_create', 'task_comment', 'file_upload',
    'integration_request_promotion', 'provider_update', 'agent_update', 'runner_delete',
  ]) {
    assert.ok(!allowed.includes(`mcp__orbit__${tool}`), tool);
  }
  // Every listed Orbit tool is one the runner offers (S4's schedule_* tools included), so none is a dead rule.
  const catalogue = readFileSync(join(__dirname, '..', '..', '..', 'runner-go', 'operation_catalog.go'), 'utf8');
  for (const tool of allowed.filter((t) => t.startsWith('mcp__orbit__'))) {
    const name = tool.slice('mcp__orbit__'.length);
    assert.ok(catalogue.includes(`"${name}"`), `${name} is in runner-go's operation catalogue`);
  }
  for (const tool of ['schedule_create', 'schedule_pause', 'schedule_resume', 'schedule_run_now', 'schedule_run_stop', 'schedule_delete', 'schedule_wakeup']) {
    assert.ok(catalogue.includes(`"${tool}"`), tool);
    assert.ok(!allowed.includes(`mcp__orbit__${tool}`), `${tool} is not a CHECK_ONLY run's`);
  }
  // Only Orbit tools that read, report the run, or touch the run's own schedule, and the one write of a check that
  // edits no code: a newly found model's row (model_tier_add).
  for (const tool of allowed.filter((t) => t.startsWith('mcp__orbit__'))) {
    assert.match(tool, /^mcp__orbit__(schedule_(run_report|get|list|update|end)|notify|model_tier_list|model_tier_add|guide|browser_status|[a-z]+_(get|list|search|fetch)|wiki_read|session_turns)$/, tool);
  }
  // A rule for a file edit is not carried: Edit is denied anyway, and no rule but a shell command's is the run's.
  assert.ok(!allowed.includes('Edit'));
});

test('a CHECK_ONLY run on Claude Code can list the owner\'s sessions by status, and gained no write with it', () => {
  // The daily harness-failure check lists FAILED sessions (session_list status FAILED, newest turn first, each row
  // carrying lastTurnAt and completedAt for the window). session_list was denied by name though it only reads.
  const allowed = scheduleRunAllowedTools(WORKSPACE_ALLOWED, 'CHECK_ONLY', 'claude', []);
  const denied = scheduleRunDisallowedTools([], 'CHECK_ONLY', 'claude');
  assert.ok(allowed.includes('mcp__orbit__session_list'), 'session_list is offered');
  assert.ok(!denied.includes('mcp__orbit__session_list'), 'session_list is not denied');
  assert.ok(!CHECK_ONLY_CLAUDE_DENIED_ORBIT_TOOLS.includes('mcp__orbit__session_list'));
  // The operation catalogue says it writes nothing and Plan runs it unasked, as it says of session_search.
  const doc = readFileSync(join(__dirname, '..', '..', '..', '..', 'docs', 'operation-catalog.md'), 'utf8');
  for (const tool of ['session_list', 'session_search']) {
    const row = doc.split('\n').find((line) => line.startsWith(`| \`${tool}\` |`));
    const cells = row?.split('|').map((cell) => cell.trim()) ?? [];
    assert.equal(cells[4], 'no', `${tool} writes nothing`);
    assert.equal(cells[8], 'runs', `${tool} runs in Plan`);
  }
  // Every other Orbit tool the list allows is the one the list allowed before: no write came with it.
  assert.deepEqual(
    allowed.filter((t) => t.startsWith('mcp__orbit__')),
    [
      'mcp__orbit__schedule_run_report', 'mcp__orbit__schedule_get', 'mcp__orbit__schedule_list',
      'mcp__orbit__condition_get', 'mcp__orbit__schedule_update', 'mcp__orbit__schedule_end', 'mcp__orbit__notify',
      'mcp__orbit__model_tier_list', 'mcp__orbit__model_tier_add', 'mcp__orbit__task_get', 'mcp__orbit__task_list',
      'mcp__orbit__session_get', 'mcp__orbit__session_list', 'mcp__orbit__session_search', 'mcp__orbit__session_turns',
      'mcp__orbit__project_get', 'mcp__orbit__wiki_search', 'mcp__orbit__wiki_get', 'mcp__orbit__wiki_read',
      'mcp__orbit__file_fetch', 'mcp__orbit__file_list', 'mcp__orbit__browser_status', 'mcp__orbit__guide',
    ],
  );
  for (const tool of ['session_send', 'session_create', 'session_end', 'session_merge', 'session_move', 'session_delete',
    'session_complete', 'session_interrupt', 'session_reply', 'session_await', 'task_update', 'task_create', 'bg_run']) {
    assert.ok(!allowed.includes(`mcp__orbit__${tool}`), `${tool} is not allowed`);
    assert.ok(denied.includes(`mcp__orbit__${tool}`), `${tool} is still denied`);
  }
  for (const rule of ['Edit', 'Write', 'NotebookEdit', 'Bash(*/orbit *)']) assert.ok(denied.includes(rule), rule);
});

test('a scheduled check never exports stored grants as engine patterns, including old prefixes', () => {
  const rules = [
    { toolName: 'Bash', ruleContent: 'python3:*', fromScheduleRun: true },
    { toolName: 'Bash', ruleContent: 'python3 -c "print(1)"', fromScheduleRun: true },
    { toolName: 'Bash', ruleContent: 'git:*', fromScheduleRun: false },
    { toolName: 'Edit', ruleContent: '', fromScheduleRun: true },
  ];
  const base = ['mcp__orbit__*', ...rules.map((r) => `Bash(${r.ruleContent})`)];
  assert.deepEqual(scheduleRunAllowedTools(base, 'CHECK_ONLY', 'claude', rules), [...CHECK_ONLY_CLAUDE_ALLOWED_TOOLS]);
});

test('Always allow on a scheduled check stores the exact command; old client prefixes convey intent only', () => {
  const command = 'cd db && python3 -c "print(open(\'watched.txt\').read())"';
  const card = { toolName: 'Bash', input: { command } };
  assert.deepEqual(checkOnlyCommandRules(card), [{ toolName: 'Bash', ruleContent: command }]);
  assert.equal(checkOnlyRuleRefusal(card, [{ toolName: 'Bash', ruleContent: command }]), null);
  assert.equal(checkOnlyRuleRefusal(card, [{ toolName: 'Bash', ruleContent: 'python3:*' }]), null);
  for (const rule of [
    { toolName: 'Bash', ruleContent: '' },
    { toolName: 'Bash', ruleContent: '*' },
    { toolName: 'Bash', ruleContent: 'psql:*' },
    { toolName: 'Edit', ruleContent: '' },
  ]) assert.match(checkOnlyRuleRefusal(card, [rule]) ?? '', /only this exact command/);
});

test('scheduled grants match literal command strings, with no prefix, glob or syntax normalization', () => {
  for (const command of ['python3 -c "print(open(\'watched.txt\').read())"', 'printf "%s" "*"', 'echo :*', 'echo a,b', 'echo x\necho y', ' '+ 'x'.repeat(250) + ' ']) {
    const card = { toolName: 'Bash', input: { command } };
    const rules = checkOnlyCommandRules(card).map((r) => ({ ...r, fromScheduleRun: true }));
    assert.equal(checkOnlyRuleCoversApproval(card, rules), true, command);
    assert.equal(checkOnlyRuleCoversApproval({ toolName: 'Bash', input: { command: command + ' --different' } }, rules), false);
    assert.equal(checkOnlyRuleCoversApproval(card, rules.map((r) => ({ ...r, fromScheduleRun: false }))), false);
    assert.equal(checkOnlyRuleCoversApproval(card, [{ toolName: 'Bash', ruleContent: 'python3:*', fromScheduleRun: true }]), false);
    assert.equal(checkOnlyRuleCoversApproval({ ...card, input: { command, env: { PATH: '/other' } } }, rules), false);
  }
});

test('a run is held to the level it started with; the schedule\'s only for a run started before it was recorded', () => {
  assert.equal(runAccessLevel({ accessLevel: 'CHECK_ONLY', schedule: { accessLevel: 'OPEN_PR' } }), 'CHECK_ONLY');
  assert.equal(runAccessLevel({ accessLevel: 'CHECK_ONLY', schedule: null }), 'CHECK_ONLY');
  assert.equal(runAccessLevel({ accessLevel: null, schedule: { accessLevel: 'OPEN_PR' } }), 'OPEN_PR');
  assert.equal(runAccessLevel(null), null);
  assert.equal(runAccessLevel(undefined), null);
});

test('every Orbit tool orbit mcp serves is allowed or denied by name for a CHECK_ONLY run on Claude Code', () => {
  // The runner answers Claude Code's ask about an Orbit tool itself and allows it outside Plan, so a tool on neither
  // list would run unasked. docs/operation-catalog.md is generated from the runner's catalogue (and checked there).
  const doc = readFileSync(join(__dirname, '..', '..', '..', '..', 'docs', 'operation-catalog.md'), 'utf8');
  // The operations table only: the guide's topics, above it, are a table of their own (contract 1.10.0).
  const start = doc.indexOf('| Operation | Object |');
  assert.ok(start >= 0, 'the operations table');
  const table = doc.slice(start, doc.indexOf('## Writes Plan mode runs'));
  // Every row of the table is read, or the spec fails: a row it skipped would be a tool on neither list.
  const rows = table.split('\n').filter((line) => line.startsWith('| `'));
  const parsed = rows.map((line) => /^\| `([a-z_]+)` \|(?:[^|]*\|){7}\s*([a-z_+]+)\s*\|/.exec(line));
  rows.forEach((line, i) => assert.ok(parsed[i], `a catalogue row this spec cannot read: ${line}`));
  const served = parsed
    .map((m) => [m![1], m![2]] as const)
    .filter(([, mcp]) => mcp !== 'absent' && mcp !== 'engine')
    .map(([tool]) => `mcp__orbit__${tool}`);
  assert.ok(served.length > 100, `read ${served.length} tools off the catalogue`);
  // Served beside the catalogue (runner-go subagent.go); runner-go TestEveryServedOrbitToolIsOnACheckOnlyList checks
  // every tool `orbit mcp` lists, these included, against this file.
  served.push('mcp__orbit__delegate', 'mcp__orbit__workflow', 'mcp__orbit__subagent_send');
  const denied = scheduleRunDisallowedTools([], 'CHECK_ONLY', 'claude');
  for (const tool of served) {
    assert.ok(CHECK_ONLY_CLAUDE_ALLOWED_TOOLS.includes(tool) !== denied.includes(tool), `${tool}: allowed xor denied`);
  }
  // The task-list tools left the catalogue with Agent Contract 1.18.0. An older runner still serves them, and would
  // run one unasked, so they stay denied until no such runner is left (docs/task-list-removal-design.md §6).
  const olderRunners = ['list', 'create', 'get', 'update', 'propose_dag', 'delete'].map((verb) => `mcp__orbit__tasklist_${verb}`);
  for (const tool of olderRunners) assert.ok(denied.includes(tool) && !served.includes(tool), tool);
  for (const tool of CHECK_ONLY_CLAUDE_DENIED_ORBIT_TOOLS) {
    assert.ok(served.includes(tool) || olderRunners.includes(tool), `${tool} is served`);
  }
  for (const tool of ['bg_run', 'bg_kill', 'task_update', 'session_merge', 'task_start', 'session_send', 'ask_owner', 'delegate', 'workflow', 'subagent_send']) {
    assert.ok(denied.includes(`mcp__orbit__${tool}`), tool);
  }
  // permission_prompt is the engine's door for every ask, a shell command's included: never denied.
  assert.ok(!denied.includes('mcp__orbit__permission_prompt'));
});

test('the server answers DENY at once for anything but a shell command a CHECK_ONLY run on Claude Code asks about', () => {
  for (const tool of ['Edit', 'Write', 'NotebookEdit', 'mcp__orbit__bg_run', 'mcp__orbit__task_update', 'mcp__docs__write',
    'AskUserQuestion', 'WebFetch', 'Skill', 'bash', 'BASH', 'BashOutput', 'Bash ', ' Bash', 'Task', 'Agent',
    'mcp__docs__Bash', 'mcp__Bash__run', 'KillShell', '']) {
    assert.equal(checkOnlyRefusesApproval('CHECK_ONLY', 'claude', tool, null), true, tool);
    assert.equal(checkOnlyRefusesApproval('CHECK_ONLY', null, tool, ''), true, `${tool}, no engine named`);
  }
  assert.equal(checkOnlyRefusesApproval('CHECK_ONLY', 'claude', 'Bash', null), false, 'a shell command is a card');
  assert.equal(checkOnlyRefusesApproval('CHECK_ONLY', 'claude', 'Bash', 'bgj_1'), true, 'a runner-hosted job\'s shell');
  // Every other run and engine asks as before.
  assert.equal(checkOnlyRefusesApproval('OPEN_PR', 'claude', 'Edit', null), false);
  assert.equal(checkOnlyRefusesApproval(null, 'claude', 'mcp__orbit__bg_run', null), false);
  for (const engine of ['codex', 'kimi', 'opencode', 'antigravity', 'cursor', 'dsh']) {
    assert.equal(checkOnlyRefusesApproval('CHECK_ONLY', engine, 'Shell', null), false, engine);
  }
});

test('a CHECK_ONLY run on Claude Code may not use the file tools, the Orbit CLI or other Orbit tools, whatever allows them', () => {
  const denied = scheduleRunDisallowedTools(['X'], 'CHECK_ONLY', 'claude');
  assert.deepEqual(denied, ['X', ...CHECK_ONLY_CLAUDE_DISALLOWED_TOOLS]);
  for (const tool of ['Edit', 'Write', 'NotebookEdit']) assert.ok(denied.includes(tool), tool);
  // The runner allows `Bash(<orbit> <command> *)` for every CLI command, quoted and unquoted; these win over it.
  assert.ok(denied.includes('Bash(*/orbit *)'));
  assert.ok(denied.includes("Bash('*/orbit' *)"));
  assert.deepEqual(scheduleRunDisallowedTools(['X', 'Edit'], 'CHECK_ONLY', 'claude').filter((t) => t === 'Edit'), ['Edit']);
});

test('a run held because the account default is narrower says what to change, inside the item\'s length', () => {
  const clause = heldClause('MODE_WIDER_THAN_ACCOUNT_DEFAULT');
  assert.match(clause, /\(set it to Default in Settings > General\)$/);
  const { why } = heldCopy({
    title: 'Codex stable check',
    reason: 'MODE_WIDER_THAN_ACCOUNT_DEFAULT',
    plannedAt: new Date('2026-11-13T02:00:00Z'),
    agentName: null,
    workspaceName: 'apiserver',
    now: new Date('2026-11-13T03:00:00Z'),
    timezone: 'Asia/Shanghai',
  });
  assert.equal(
    why,
    `It could not start on Friday 10:00: ${clause}. Nothing runs until your default mode allows it and you resume.`,
    'the item is not cut short by the push\'s 180-character body',
  );
});

test('every other run keeps the claim\'s tools: CHECK_ONLY elsewhere, OPEN_PR, and a session that is no run', () => {
  for (const provider of ['codex', 'kimi', 'opencode', 'dsh', 'cursor', 'antigravity']) {
    assert.deepEqual(scheduleRunAllowedTools(WORKSPACE_ALLOWED, 'CHECK_ONLY', provider), WORKSPACE_ALLOWED, provider);
    assert.deepEqual(scheduleRunDisallowedTools(['X'], 'CHECK_ONLY', provider), ['X'], provider);
  }
  assert.deepEqual(scheduleRunAllowedTools(WORKSPACE_ALLOWED, 'OPEN_PR', 'claude'), WORKSPACE_ALLOWED);
  assert.deepEqual(scheduleRunDisallowedTools(['X'], 'OPEN_PR', 'claude'), ['X', ...OPEN_PR_DISALLOWED_TOOLS]);
  assert.deepEqual(scheduleRunAllowedTools(WORKSPACE_ALLOWED, null, 'claude'), WORKSPACE_ALLOWED);
  assert.deepEqual(scheduleRunDisallowedTools(['X'], undefined, 'claude'), ['X']);
});

test('both claim paths hand the runner the run\'s allow and deny lists, by the session\'s level and provider', () => {
  const root = join(__dirname, '..', '..', 'src');
  for (const [file, session, caps] of [
    ['queue/queue.service.ts', 'session', 'session.assignedRunner?.capabilities'],
    ['runner-api/runner-api.controller.ts', 's', 'runner.capabilities'],
  ] as const) {
    const source = readFileSync(join(root, file), 'utf8');
    // The mode is claimPermissionMode's, which applies scheduleRunPermissionMode to the level handed here
    // (queue/claim-permission-mode.spec.ts holds it to the rule).
    assert.ok(
      source.includes(`claimPermissionMode(provider, permissionMode, runAccessLevel(${session}.scheduleRun), `),
      `${file}: the mode by the run's level`,
    );
    const level = `runAccessLevel(${session}.scheduleRun),`;
    assert.ok(
      source.includes(`allowedTools: scheduleRunAllowedTools(\n          dispatchAllowedTools(provider, ALWAYS_ALLOWED_TOOLS, workspace?.permissionRules ?? []),\n          ${level}\n          provider,\n          workspace?.permissionRules ?? [],\n          ${caps},\n          runTrigger(${session}.scheduleRun),\n        ),`),
      `${file}: allowedTools`,
    );
    assert.ok(
      source.includes('scheduleRun: { select: { accessLevel: true, trigger: true, schedule: { select: { accessLevel: true } } } }'),
      `${file}: reads the run's own level`,
    );
    assert.ok(
      source.includes(`disallowedTools: scheduleRunDisallowedTools(\n          (workspace?.disallowedTools as string[] | null) ?? [],\n          ${level}\n          provider,\n        ),`),
      `${file}: disallowedTools`,
    );
  }
});

test('every scheduled run on Claude Code runs in Auto, a check with its full deny list on any runner', () => {
  const rules = [{ toolName: 'Bash', ruleContent: 'npm test:*', fromScheduleRun: true }];
  const base = ['mcp__orbit__*', 'Bash(npm test:*)'];
  for (const level of ['CHECK_ONLY', 'OPEN_PR', 'LAND'] as const) {
    for (const mode of [PermissionMode.DEFAULT, PermissionMode.ACCEPT_EDITS, PermissionMode.PLAN]) {
      assert.equal(scheduleRunPermissionMode(mode, level, 'claude'), PermissionMode.AUTO, `${level} ${mode}`);
      assert.equal(scheduleRunPermissionMode(mode, level, null), PermissionMode.AUTO, `${level} ${mode}, no engine named`);
    }
  }
  // Auto runs what it is not denied: a check gets every Orbit write and unused built-in by name.
  assert.deepEqual(scheduleRunAllowedTools(base, 'CHECK_ONLY', 'claude', rules), [...CHECK_ONLY_CLAUDE_ALLOWED_TOOLS],
    'no rule carried');
  assert.deepEqual(scheduleRunDisallowedTools(['X'], 'CHECK_ONLY', 'claude'), ['X', ...CHECK_ONLY_CLAUDE_DISALLOWED_TOOLS]);
  const denied = scheduleRunDisallowedTools([], 'CHECK_ONLY', 'claude');
  for (const tool of ['Edit', 'Write', 'EnterPlanMode', 'mcp__orbit__delegate', 'mcp__orbit__bg_run', 'EnterWorktree', 'CronCreate']) {
    assert.ok(denied.includes(tool), tool);
  }
  for (const tool of ['EnterWorktree', 'CronCreate', 'Monitor', 'Workflow', 'EnterPlanMode', 'Task', 'Skill']) {
    assert.ok(CHECK_ONLY_CLAUDE_DENIED_BUILTINS.includes(tool), tool);
  }
  for (const tool of ['Bash', 'Read', 'Grep', 'Glob', 'WebFetch', 'WebSearch', 'ToolSearch']) {
    assert.ok(!CHECK_ONLY_CLAUDE_DENIED_BUILTINS.includes(tool), `${tool} is a check's`);
  }
  // Claude only: no other engine's Auto has a classifier, so every other engine keeps the session's mode.
  for (const engine of ['codex', 'cursor', 'kimi', 'opencode', 'antigravity', 'dsh']) {
    assert.equal(scheduleRunPermissionMode(PermissionMode.ACCEPT_EDITS, 'LAND', engine), PermissionMode.ACCEPT_EDITS, engine);
    assert.equal(scheduleRunPermissionMode(PermissionMode.ACCEPT_EDITS, 'OPEN_PR', engine), PermissionMode.ACCEPT_EDITS, engine);
    assert.equal(scheduleRunPermissionMode(PermissionMode.PLAN, 'CHECK_ONLY', engine), PermissionMode.PLAN, engine);
  }
  // A session that is no run keeps its own mode.
  assert.equal(scheduleRunPermissionMode(PermissionMode.DEFAULT, null, 'claude'), PermissionMode.DEFAULT);
  assert.equal(scheduleRunPermissionMode(PermissionMode.DEFAULT, undefined, 'claude'), PermissionMode.DEFAULT);
});

test('a scheduled run\'s SubAgents, local and remote, get the run\'s mode and denials, never the stored mode alone', () => {
  const root = join(__dirname, '..', '..', 'src');
  for (const [file, parent] of [
    ['runner-api/runner-subagents.controller.ts', 'session'],
    ['runner-api/subagent-remote.ts', 'parent'],
  ] as const) {
    const source = readFileSync(join(root, file), 'utf8');
    assert.ok(source.includes(`const level = runAccessLevel(${parent}.scheduleRun);`), `${file}: reads the run's level`);
    // As a claim takes it (claimPermissionMode applies scheduleRunPermissionMode, and records the substitution).
    assert.ok(source.includes('claimPermissionMode(provider, childMode, level, '), `${file}: the run's mode`);
    assert.ok(source.includes('disallowedTools: scheduleRunDisallowedTools((workspace'), `${file}: the run's denials`);
    // A condition run's SubAgent is held as that run is: by its trigger too.
    assert.ok(source.includes(`const trigger = runTrigger(${parent}.scheduleRun);`), `${file}: reads the run's trigger`);
    assert.ok(source.includes(', level, ') && source.includes('runsAsRoot, trigger);'), `${file}: the mode by the trigger`);
    assert.ok(source.includes('allowedTools: conditionRunAllowedTools(\n'), `${file}: no Always-allow rule for a condition run`);
    assert.ok(source.includes('...(scheduleRunAgentFields(null, trigger)),'), `${file}: conditionRun on the child's exec`);
    assert.ok(source.includes('scheduleRun: { select: { accessLevel: true, trigger: true, '), `${file}: selects the trigger`);
  }
});

test('a run its condition started, on Claude Code, Codex, Antigravity and DeepSeek Harness, is held in Default and carries none of the workspace\'s rules', () => {
  const base = ['mcp__orbit__*', 'Bash(touch:*)', 'Bash(ceph:*)'];
  for (const level of ['CHECK_ONLY', 'OPEN_PR', 'LAND'] as const) {
    for (const mode of Object.values(PermissionMode)) {
      assert.equal(scheduleRunPermissionMode(mode, level, 'claude', 'CONDITION'), PermissionMode.DEFAULT, `${level} ${mode}`);
      assert.equal(scheduleRunPermissionMode(mode, level, null, 'CONDITION'), PermissionMode.DEFAULT, `${level} ${mode}, no engine named`);
    }
    // Every other trigger is as before: Auto.
    for (const trigger of ['SCHEDULED', 'CATCH_UP', 'MANUAL', null, undefined]) {
      assert.equal(scheduleRunPermissionMode(PermissionMode.DEFAULT, level, 'claude', trigger), PermissionMode.AUTO, `${level} ${String(trigger)}`);
    }
  }
  // Even with no level on record (a run older than 0860 whose schedule is gone), a condition's run is not in Auto.
  assert.equal(scheduleRunPermissionMode(PermissionMode.AUTO, null, 'claude', 'CONDITION'), PermissionMode.DEFAULT);
  // The allow list: Orbit's own tools; a check keeps its own list.
  assert.deepEqual(scheduleRunAllowedTools(base, 'OPEN_PR', 'claude', [], [], 'CONDITION'), ['mcp__orbit__*']);
  assert.deepEqual(scheduleRunAllowedTools(base, 'LAND', null, [], [], 'CONDITION'), ['mcp__orbit__*']);
  assert.deepEqual(scheduleRunAllowedTools(base, 'CHECK_ONLY', 'claude', [], [], 'CONDITION'), [...CHECK_ONLY_CLAUDE_ALLOWED_TOOLS]);
  assert.deepEqual(conditionRunAllowedTools(base, 'CONDITION', 'claude'), ['mcp__orbit__*']);
  for (const trigger of ['SCHEDULED', 'CATCH_UP', 'MANUAL', null, undefined]) {
    assert.deepEqual(scheduleRunAllowedTools(base, 'OPEN_PR', 'claude', [], [], trigger), base, String(trigger));
    assert.deepEqual(conditionRunAllowedTools(base, trigger, 'claude'), base, String(trigger));
  }
  // Codex, Antigravity and DeepSeek Harness the same since G6, at every level and whatever mode was asked for; their
  // timed, catch-up and run-now runs keep the mode their level gives and the workspace's rules.
  for (const engine of ['codex', 'antigravity', 'dsh']) {
    for (const level of ['CHECK_ONLY', 'OPEN_PR', 'LAND'] as const) {
      for (const mode of Object.values(PermissionMode)) {
        assert.equal(scheduleRunPermissionMode(mode, level, engine, 'CONDITION'), PermissionMode.DEFAULT, `${engine} ${level} ${mode}`);
      }
      for (const trigger of ['SCHEDULED', 'CATCH_UP', 'MANUAL', null, undefined]) {
        assert.equal(scheduleRunPermissionMode(PermissionMode.ACCEPT_EDITS, level, engine, trigger), PermissionMode.ACCEPT_EDITS, `${engine} ${String(trigger)}`);
        assert.deepEqual(conditionRunAllowedTools(base, trigger, engine), base, `${engine} ${String(trigger)}`);
      }
    }
    assert.deepEqual(conditionRunAllowedTools(base, 'CONDITION', engine), ['mcp__orbit__*'], engine);
    assert.equal(conditionRunHeld('CONDITION', engine), true, engine);
  }
  // Kimi, OpenCode and Cursor CLI keep the session's mode and the lists they had (owner, 2026-12-03 and 2026-12-04).
  for (const engine of ['cursor', 'kimi', 'opencode']) {
    assert.equal(scheduleRunPermissionMode(PermissionMode.ACCEPT_EDITS, 'OPEN_PR', engine, 'CONDITION'), PermissionMode.ACCEPT_EDITS, engine);
    assert.equal(scheduleRunPermissionMode(PermissionMode.PLAN, 'CHECK_ONLY', engine, 'CONDITION'), PermissionMode.PLAN, engine);
    assert.deepEqual(conditionRunAllowedTools(base, 'CONDITION', engine), base, engine);
    assert.equal(conditionRunHeld('CONDITION', engine), false, engine);
  }
  assert.equal(runTrigger({ trigger: 'CONDITION' }), 'CONDITION');
  assert.equal(runTrigger(null), null);
  assert.equal(runTrigger(undefined), null);
});

test('migration 0860 marks no existing rule: only a CHECK_ONLY card\'s server-computed rules are ever carried', () => {
  const sql = readFileSync(
    join(__dirname, '..', '..', 'prisma', 'migrations', '0860_schedule_check_only_asks', 'migration.sql'), 'utf8',
  );
  const statements = sql.split('\n').filter((l) => !l.trimStart().startsWith('--')).join('\n');
  assert.match(statements, /ADD COLUMN "from_schedule_run" BOOLEAN NOT NULL DEFAULT false/);
  assert.doesNotMatch(statements, /UPDATE\s+"workspace_permission_rule"/i, 'no backfill marks a rule');
  assert.match(statements, /UPDATE "schedule_run" r\s+SET "access_level"/);
});


test('LAND has OPEN_PR modes on every engine and the same denied tools, including main pushes and release skills', () => {
  for (const engine of ['claude', 'codex', 'kimi', 'dsh', 'opencode', 'antigravity', null]) {
    assert.equal(scheduleRunMode('LAND', engine), scheduleRunMode('OPEN_PR', engine));
    assert.deepEqual(scheduleRunDisallowedTools(['X'], 'LAND', engine), ['X', ...OPEN_PR_DISALLOWED_TOOLS]);
  }
  assert.equal(scheduleRunMode('LAND', 'claude'), PermissionMode.ACCEPT_EDITS);
  for (const tool of ['mcp__orbit__session_merge', 'Bash(gh pr merge:*)', 'Skill(release)', 'Skill(upgrade)', 'Bash(git push * *:main)']) {
    assert.ok(OPEN_PR_DISALLOWED_TOOLS.includes(tool));
  }
});

test('a condition run\'s SubAgent on Codex or DeepSeek Harness needs a runner that holds it', () => {
  const held = ['os:linux', CONDITION_RUN_HELD_CAPABILITY];
  for (const engine of ['codex', 'dsh']) {
    const refusal = conditionRunRunnerRefusal('CONDITION', engine, ['os:linux']);
    assert.match(refusal ?? '', new RegExp(`cannot hold a run started by its schedule's condition to its diagnostic commands on ${engine}: update the runner`));
    assert.equal(conditionRunRunnerRefusal('CONDITION', engine, null) !== null, true, engine);
    assert.equal(conditionRunRunnerRefusal('CONDITION', engine, held), null, engine);
    for (const trigger of ['SCHEDULED', 'CATCH_UP', 'MANUAL', null, undefined]) {
      assert.equal(conditionRunRunnerRefusal(trigger, engine, []), null, `${engine} ${String(trigger)}`);
    }
  }
  // Claude Code and Antigravity are held by the claim alone; the others are not held at all.
  for (const engine of ['claude', 'antigravity', 'cursor', 'kimi', 'opencode']) {
    assert.equal(conditionRunRunnerRefusal('CONDITION', engine, []), null, engine);
  }
});

test('a condition run on DeepSeek Harness cannot be held at OPEN_PR or LAND, whose deny list it cannot enforce', () => {
  assert.equal(conditionRunUnenforceable('CHECK_ONLY', 'dsh'), false);
  for (const level of ['OPEN_PR', 'LAND'] as const) {
    assert.equal(conditionRunUnenforceable(level, 'dsh'), true, level);
    assert.ok(scheduleRunDisallowedTools([], level, 'dsh').length > 0, `${level} carries a deny list`);
    for (const engine of ['claude', 'codex', 'antigravity', 'cursor', 'kimi', 'opencode', null]) {
      assert.equal(conditionRunUnenforceable(level, engine), false, `${level} ${String(engine)}`);
    }
  }
});

test('the door reads a shell command as written, under Bash or DeepSeek Harness\'s bash, and nothing else', () => {
  assert.equal(conditionRunShellCommand('Bash', { command: '  ceph df  ' }), 'ceph df');
  assert.equal(conditionRunShellCommand('bash', { command: 'ceph df', timeout: 30 }), 'ceph df');
  // Not unwrapped here: a runner that holds a Codex condition run sends the command Codex's wrapper runs.
  assert.equal(conditionRunShellCommand('Bash', { command: "/bin/bash -lc 'ceph df'" }), "/bin/bash -lc 'ceph df'");
  assert.equal(conditionRunShellCommand('pwsh', { command: 'ceph df' }), null);
  assert.equal(conditionRunShellCommand('Write', { command: 'ceph df' }), null);
  assert.equal(conditionRunShellCommand('Bash', { command: ['ceph', 'df'] }), null);
  assert.equal(conditionRunApproval(['ceph df'], 'bash', { command: 'ceph df' }, null).status, 'ALLOWED');
  assert.equal(conditionRunApproval(['ceph df'], 'Bash', { command: "/bin/bash -lc 'ceph df'" }, null).status, 'DENIED');
  assert.equal(conditionRunApproval(['ceph df'], 'bash', { command: 'ceph df; touch x' }, null).status, 'DENIED');
});
