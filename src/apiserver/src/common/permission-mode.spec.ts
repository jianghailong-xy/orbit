import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ForbiddenException } from '@nestjs/common';
import { AgentProvider, PermissionMode } from '@orbit/shared';
import {
  isWiderThanParent,
  isWiderThanStarter,
  modeLimitsWhatItStarts,
  modesASubagentMayRunIn,
  modesItMayStart,
  PERMISSION_MODE_WIDER_THAN_SESSION,
  SESSION_WIDER_THAN_CALLER,
  subagentChildMode,
  widerModeRefusal,
  widerSessionRefusal,
} from './permission-mode';

const { PLAN, DEFAULT, ACCEPT_EDITS, AUTO, DONT_ASK, BYPASS } = PermissionMode;
const ALL = [PLAN, DEFAULT, ACCEPT_EDITS, AUTO, DONT_ASK, BYPASS];

/** The owner's table, written out rather than derived from the code under test. */
const MAY_START: Record<PermissionMode, PermissionMode[]> = {
  [PLAN]: [PLAN],
  [DEFAULT]: [PLAN, DEFAULT, ACCEPT_EDITS, DONT_ASK],
  [ACCEPT_EDITS]: [PLAN, DEFAULT, ACCEPT_EDITS, DONT_ASK],
  [DONT_ASK]: [PLAN, DEFAULT, ACCEPT_EDITS, AUTO, DONT_ASK],
  [AUTO]: ALL,
  [BYPASS]: ALL,
};

for (const parent of ALL) {
  test(`${parent} starts what the table says on an engine that keeps every mode`, () => {
    const starter = { mode: parent, engine: AgentProvider.CLAUDE };
    for (const child of ALL) {
      assert.equal(
        isWiderThanStarter(starter, child, AgentProvider.CLAUDE),
        !MAY_START[parent].includes(child),
        `${parent} starting ${child}`,
      );
    }
    assert.deepEqual(modesItMayStart(starter, AgentProvider.CLAUDE).sort(), [...MAY_START[parent]].sort());
  });
}

test('only Auto and Bypass start anything at all', () => {
  assert.deepEqual(ALL.filter((mode) => !modeLimitsWhatItStarts(mode)).sort(), [AUTO, BYPASS].sort());
});

test('Codex Don\'t Ask runs as Bypass, so it is as wide as Bypass for whoever starts it', () => {
  for (const mode of [DEFAULT, ACCEPT_EDITS, DONT_ASK]) {
    assert.equal(isWiderThanStarter({ mode, engine: AgentProvider.CLAUDE }, DONT_ASK, AgentProvider.CODEX), true, mode);
    assert.equal(isWiderThanStarter({ mode, engine: AgentProvider.CLAUDE }, DONT_ASK, AgentProvider.CLAUDE), false, mode);
  }
  for (const mode of [AUTO, BYPASS]) {
    assert.equal(isWiderThanStarter({ mode, engine: AgentProvider.CLAUDE }, DONT_ASK, AgentProvider.CODEX), false, mode);
  }
});

test('the one exception is a Codex session in Don\'t Ask starting another', () => {
  const codex = { mode: DONT_ASK, engine: AgentProvider.CODEX };
  assert.equal(isWiderThanStarter(codex, DONT_ASK, AgentProvider.CODEX), false);
  // What it may start is still its stored mode's: it runs as Bypass, and it still may not start Bypass.
  assert.equal(isWiderThanStarter(codex, BYPASS, AgentProvider.CODEX), true);
  assert.equal(isWiderThanStarter(codex, BYPASS, AgentProvider.CLAUDE), true);
  // A Default Codex session is not that exception.
  assert.equal(isWiderThanStarter({ mode: DEFAULT, engine: AgentProvider.CODEX }, DONT_ASK, AgentProvider.CODEX), true);
});

test('Auto on an engine whose Auto reviews nothing is as wide as Bypass', () => {
  const starter = { mode: DONT_ASK, engine: AgentProvider.CLAUDE };
  for (const engine of [AgentProvider.KIMI, AgentProvider.OPENCODE]) {
    assert.equal(isWiderThanStarter(starter, AUTO, engine), true, engine);
  }
  for (const engine of [
    AgentProvider.CLAUDE, AgentProvider.CODEX, AgentProvider.DSH, AgentProvider.CURSOR, AgentProvider.ANTIGRAVITY,
  ]) {
    assert.equal(isWiderThanStarter(starter, AUTO, engine), false, engine);
  }
});

test('Antigravity Auto counts as Auto for sessions and for SubAgents, and a Don\'t Ask parent still may not start it', () => {
  const agy = AgentProvider.ANTIGRAVITY;
  // Don't Ask starts it, as it starts Auto on Claude Code; the narrower modes still may not.
  assert.deepEqual(modesItMayStart({ mode: DONT_ASK, engine: AgentProvider.CLAUDE }, agy).sort(), [...MAY_START[DONT_ASK]].sort());
  for (const mode of [PLAN, DEFAULT, ACCEPT_EDITS]) {
    assert.equal(isWiderThanStarter({ mode, engine: AgentProvider.CLAUDE }, AUTO, agy), true, mode);
  }
  for (const mode of [DONT_ASK, AUTO]) {
    assert.equal(isWiderThanStarter({ mode, engine: agy }, AUTO, agy), false, mode);
  }
  // A SubAgent: its Auto starts every command unasked, so a Don't Ask parent may not start it...
  const dontAsk = { mode: DONT_ASK, engine: agy };
  assert.equal(isWiderThanParent(dontAsk, AUTO, agy), true);
  assert.equal(modesASubagentMayRunIn(dontAsk, agy).includes(AUTO), false);
  const refusal = (widerModeRefusal(DONT_ASK, AUTO, agy, 'Ask the owner.', 'subagent').getResponse() as { message: string }).message;
  assert.match(refusal, /On Antigravity CLI that mode starts every shell command and background job without asking\./);
  assert.doesNotMatch(refusal, /runs as bypassPermissions/);
  // ...and an Auto parent may, on Antigravity or from another engine.
  for (const engine of [agy, AgentProvider.CLAUDE]) {
    const autoParent = { mode: AUTO, engine };
    assert.equal(isWiderThanParent(autoParent, AUTO, agy), false, engine);
    assert.deepEqual(modesASubagentMayRunIn(autoParent, agy).sort(), [PLAN, DEFAULT, ACCEPT_EDITS, AUTO, DONT_ASK].sort(), engine);
  }
  assert.equal(isWiderThanParent({ mode: BYPASS, engine: agy }, AUTO, agy), false);
  const autoParent = { mode: AUTO, engine: AgentProvider.CLAUDE };
  // Kimi and OpenCode keep counting as Bypass under an Auto parent.
  for (const engine of [AgentProvider.KIMI, AgentProvider.OPENCODE]) {
    assert.equal(isWiderThanParent(autoParent, AUTO, engine), true, engine);
    assert.deepEqual(modesASubagentMayRunIn(autoParent, engine).sort(), [PLAN, DEFAULT, ACCEPT_EDITS, DONT_ASK].sort(), engine);
  }
  // A session refusal describes the requested Auto mode.
  const onSession = widerModeRefusal(DEFAULT, AUTO, agy, 'Ask the owner.');
  assert.doesNotMatch((onSession.getResponse() as { message: string }).message, /runs as|bypassPermissions|without asking/);
  const onOpenCode = widerModeRefusal(DONT_ASK, AUTO, AgentProvider.OPENCODE, 'Ask the owner.');
  assert.match((onOpenCode.getResponse() as { message: string }).message, /that mode runs as bypassPermissions/);
});

/**
 * The project's criterion, written out: a SubAgent never runs wider than its parent. On the four engines whose Auto
 * starts every shell command unasked, a parent in Default, Accept Edits, Plan or Don't Ask may not start one that
 * runs commands unasked (Auto or Bypass); an Auto parent may start one in Auto; a Bypass parent anything.
 */
const SUBAGENT_MAY_RUN_IN: Record<PermissionMode, PermissionMode[]> = {
  [PLAN]: [PLAN],
  [DEFAULT]: [PLAN, DEFAULT, ACCEPT_EDITS, DONT_ASK],
  [ACCEPT_EDITS]: [PLAN, DEFAULT, ACCEPT_EDITS, DONT_ASK],
  [DONT_ASK]: [PLAN, DEFAULT, ACCEPT_EDITS, DONT_ASK],
  [AUTO]: [PLAN, DEFAULT, ACCEPT_EDITS, AUTO, DONT_ASK],
  [BYPASS]: ALL,
};
const RUNS_COMMANDS_UNASKED = [AUTO, BYPASS];
const UNASKED_AUTO_ENGINES = [AgentProvider.ANTIGRAVITY, AgentProvider.CURSOR, AgentProvider.GROK, AgentProvider.DSH];

for (const parentMode of ALL) {
  for (const engine of UNASKED_AUTO_ENGINES) {
    test(`a ${parentMode} parent's SubAgent on ${engine} runs in what the criterion says`, () => {
      // The parent on the child's own engine (a local SubAgent) and on another (a remote one).
      for (const parent of [{ mode: parentMode, engine }, { mode: parentMode, engine: AgentProvider.CLAUDE }]) {
        const label = `${parentMode} parent on ${parent.engine}`;
        for (const child of ALL) {
          assert.equal(
            isWiderThanParent(parent, child, engine),
            !SUBAGENT_MAY_RUN_IN[parentMode].includes(child),
            `${label} starting ${child} on ${engine}`,
          );
        }
        assert.deepEqual(modesASubagentMayRunIn(parent, engine).sort(), [...SUBAGENT_MAY_RUN_IN[parentMode]].sort(), label);

        // What it really runs in, after the nearest-mode mapping (SUBAGENT_NEAREST_MODE), for every definition the
        // door lets through: under a narrower parent never a mode that runs commands unasked.
        const narrower = parentMode !== AUTO && parentMode !== BYPASS;
        const asks = [undefined, ...ALL.filter((child) => !isWiderThanParent(parent, child, engine))];
        for (const asked of asks) {
          for (const readonly of [false, true]) {
            const runs = subagentChildMode(parentMode, { readonly, asked }, engine);
            if (narrower) {
              assert.equal(RUNS_COMMANDS_UNASKED.includes(runs), false,
                `${label}: ${asked ?? 'no mode'}${readonly ? ' (read-only)' : ''} may not run commands unasked, ran ${runs}`);
            }
          }
        }
        if (narrower) {
          for (const child of RUNS_COMMANDS_UNASKED) {
            const message = (widerModeRefusal(parentMode, child, engine, 'Ask.', 'subagent').getResponse() as { message: string }).message;
            assert.match(message, new RegExp(`runs in "${parentMode}", so a session it starts may not run in "${child}"`), label);
          }
        }
        if (parentMode === AUTO) {
          assert.equal(subagentChildMode(AUTO, { asked: AUTO }, engine), AUTO, `${label}: an Auto child runs in Auto`);
          assert.equal(subagentChildMode(AUTO, {}, engine), AUTO, `${label}: a child naming no mode runs in Auto`);
        }
      }
    });
  }
}

test('an engine nobody has named yet is judged by the mode\'s name', () => {
  assert.equal(isWiderThanStarter({ mode: DONT_ASK, engine: null }, DONT_ASK, null), false);
  assert.equal(isWiderThanStarter({ mode: DONT_ASK, engine: null }, AUTO, null), false);
  assert.equal(isWiderThanStarter({ mode: DONT_ASK, engine: null }, BYPASS, null), true);
  assert.equal(isWiderThanStarter({ mode: DEFAULT, engine: null }, AUTO, null), true);
});

test('the refusal carries its code, the two modes and the door\'s way forward', () => {
  const refusal = widerModeRefusal(DONT_ASK, DONT_ASK, AgentProvider.CODEX, 'Ask the owner.');
  assert.ok(refusal instanceof ForbiddenException);
  const body = refusal.getResponse() as { code: string; message: string };
  assert.equal(body.code, PERMISSION_MODE_WIDER_THAN_SESSION);
  assert.match(body.message, /This session runs in "dontAsk"/);
  assert.match(body.message, /On Codex that mode runs as bypassPermissions/);
  assert.match(body.message, /Ask the owner\.$/);
  const plain = widerModeRefusal(PLAN, AUTO, AgentProvider.CLAUDE, 'Ask the owner.');
  assert.doesNotMatch((plain.getResponse() as { message: string }).message, /runs as/);
});

test('the refusal for a session that already exists names both modes, the act, and what to do next', () => {
  const refusal = widerSessionRefusal(DEFAULT, 'target-id', AUTO, AgentProvider.CLAUDE, 'end it', 'Ask your coordinator.');
  assert.ok(refusal instanceof ForbiddenException);
  const body = refusal.getResponse() as { statusCode: number; code: string; message: string };
  assert.equal(body.statusCode, 403);
  assert.equal(body.code, SESSION_WIDER_THAN_CALLER);
  assert.equal(
    body.message,
    `This session runs in "${DEFAULT}", and session target-id runs in "${AUTO}", which is wider, so this session may not end it. Nothing was changed. Ask your coordinator.`,
  );
  const onKimi = widerSessionRefusal(DONT_ASK, 'target-id', AUTO, AgentProvider.KIMI, 'end it', 'Ask.');
  assert.match((onKimi.getResponse() as { message: string }).message, /On Kimi[^.]* that mode runs as bypassPermissions/);
});

test("a SubAgent runs in its parent's mode on every engine, read-only or not, and never in Plan for being read-only", () => {
  const engines = [
    AgentProvider.CLAUDE, AgentProvider.CODEX, AgentProvider.KIMI, AgentProvider.OPENCODE, AgentProvider.ANTIGRAVITY,
  ];
  for (const engine of engines) {
    for (const parent of ALL) {
      assert.equal(subagentChildMode(parent, { readonly: true }, engine), parent, `read-only on ${engine} under ${parent}`);
      assert.equal(subagentChildMode(parent, {}, engine), parent, `writable on ${engine} under ${parent}`);
    }
    // A read-only definition's own mode is not taken: the runner keeps it read-only, the parent's mode answers it.
    assert.equal(subagentChildMode(AUTO, { readonly: true, asked: PLAN }, engine), AUTO);
    // A writable one runs in the mode it named (the caller has already refused or dropped a wider one).
    assert.equal(subagentChildMode(AUTO, { asked: DEFAULT }, engine), DEFAULT);
  }
});

test('an engine that cannot hold the mode gets the nearest one it holds that is not wider, never a refusal', () => {
  const dsh = AgentProvider.DSH;
  const want: Record<PermissionMode, PermissionMode> = {
    [PLAN]: DONT_ASK, [DEFAULT]: DEFAULT, [ACCEPT_EDITS]: DEFAULT, [AUTO]: AUTO, [DONT_ASK]: DONT_ASK, [BYPASS]: AUTO,
  };
  for (const parent of ALL) {
    assert.equal(subagentChildMode(parent, { readonly: true }, dsh), want[parent], `DeepSeek Harness under ${parent}`);
  }
  const cursor = AgentProvider.CURSOR;
  assert.equal(subagentChildMode(DEFAULT, { readonly: true }, cursor), PLAN);
  assert.equal(subagentChildMode(DEFAULT, {}, cursor), PLAN);
  for (const parent of [PLAN, ACCEPT_EDITS, AUTO, DONT_ASK, BYPASS]) {
    assert.equal(subagentChildMode(parent, {}, cursor), parent, `Cursor CLI under ${parent}`);
  }
});
