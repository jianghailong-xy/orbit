import { AgentProvider, createTranslator, derivePermissionSemantics, PermissionMode, type PlanUsageSnapshot } from '@orbit/shared';
import { messages } from '@orbit/shared/i18n/zh-Hans';
import { describe, expect, it } from 'vitest';
import { effortName, permissionNote, windowName } from './modelPickerCopy';
import { planUsageRows } from './planUsage';
import { compactWindowLabel } from './sessionProviderChoices';
import {
  ANTIGRAVITY_EFFORT_OPTIONS,
  CLAUDE_EFFORT_OPTIONS,
  CODEX_EFFORT_OPTIONS,
  KIMI_EFFORT_OPTIONS,
  OPENCODE_EFFORT_OPTIONS,
} from './workspaceDefaults';

const zh = createTranslator('zh-Hans', messages).t;

/** Said unchanged in English, and in Chinese in Chinese: a word the module does not know would come back as it is. */
function expectSaid(english: string, say: (t?: typeof zh) => string | undefined) {
  expect(say()).toBe(english);
  expect(say(zh), english).toMatch(/\p{Script=Han}/u);
}

describe('modelPickerCopy', () => {
  it('names every effort the pickers offer', () => {
    const options = [
      CLAUDE_EFFORT_OPTIONS,
      CODEX_EFFORT_OPTIONS,
      KIMI_EFFORT_OPTIONS,
      OPENCODE_EFFORT_OPTIONS,
      ANTIGRAVITY_EFFORT_OPTIONS,
    ].flat();
    for (const option of options.filter(({ value, label }) => value !== 'ultra' && label !== 'On')) {
      expectSaid(option.label, (t) => effortName(option, t));
    }
    // A model's own word for a level stays its own.
    expect(effortName({ value: 'max', label: 'On' }, zh)).toBe('On');
    expect(effortName({ value: 'turbo', label: 'Turbo' }, zh)).toBe('Turbo');
  });

  it('says every short note the permission semantics write', () => {
    const notes = Object.values(AgentProvider).flatMap((provider) =>
      Object.values(PermissionMode).flatMap((mode) =>
        [undefined, true].map((root) => derivePermissionSemantics(provider, mode, 'claude-haiku-4-5', root).shortNote),
      ),
    );
    const written = [...new Set(notes.filter((note): note is string => !!note))];
    expect(written.length).toBeGreaterThan(5);
    for (const note of written) expectSaid(note, (t) => permissionNote(note, t));
    expect(permissionNote(undefined, zh)).toBeUndefined();
  });

  it('names every usage window, whole and beside an account', () => {
    const used = { utilization: 40 };
    const codex = (minutes?: number) => ({ utilization: 40, windowDurationMins: minutes });
    const snapshots = [
      { provider: 'claude', fiveHour: used, sevenDay: used, sevenDayOpus: used, sevenDaySonnet: used },
      { provider: 'kimi', fiveHour: used, sevenDay: used, month: used },
      { provider: 'cursor', includedUsage: { period: 'weekly', percentUsed: 40 } },
      { provider: 'cursor', includedUsage: { percentUsed: 40 } },
      { provider: 'codex', primary: codex(), secondary: codex() },
      ...[300, 1_440, 10_080, 43_200, 525_600].map((minutes) => ({ provider: 'codex', primary: codex(minutes) })),
      { provider: 'codex', rateLimits: [{ limitId: 'other', limitName: 'codex_other', primary: codex(300) }] },
      { provider: 'antigravity', buckets: [{ id: 'gemini-5h', window: '5h', remainingFraction: 0.5 }] },
      { provider: 'antigravity', buckets: [{ id: 'gemini-weekly', window: 'weekly', remainingFraction: 0.5 }] },
    ] as PlanUsageSnapshot[];
    const rows = snapshots.flatMap(planUsageRows);
    expect(rows.length).toBeGreaterThan(15);
    for (const { label } of rows) {
      expectSaid(label, (t) => windowName(label, t));
      expectSaid(compactWindowLabel(label), (t) => windowName(compactWindowLabel(label), t));
    }
    expect(windowName('Weekly · Opus', zh)).toBe(`${zh('sessions.composerWindowWeekly')} · Opus`);
    expect(windowName('codex_other 5h limit', zh)).toBe(`codex_other ${zh('sessions.composerWindowFiveHourLimit')}`);
    expect(windowName('gemini-5h', zh)).toBe('gemini-5h');
  });
});
