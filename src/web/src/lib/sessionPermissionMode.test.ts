import { describe, expect, it } from 'vitest';
import { modeChange } from '../test/permissionModeFixtures';
import {
  autoMenuNote,
  liveRecordedMode,
  MODE_SWITCH_WINDOW_MS,
  modeCapsule,
  modeChangeLines,
  modeCorrectionRefusals,
  type ModeFacts,
  pickBecomesAccountDefault,
  standingRefusal,
} from './sessionPermissionMode';

/**
 * The Mode capsule and the transcript's mode-change lines, state by state as the approved board draws
 * them (docs/mocks/permission-mode-actual; the owner's A1, B1 and C1 of 2026-11-19).
 */

const NOW = Date.parse('2026-11-27T09:00:30.000Z');
const OPUS: ModeFacts = { intent: 'auto', engine: 'claude', modelHasAuto: true, modelLabel: 'Opus 5.5' };
const HAIKU: ModeFacts = { intent: 'auto', engine: 'claude', modelHasAuto: false, modelLabel: 'Haiku 4.5' };

/** A change as the server records it (test/permissionModeFixtures.ts). */
const change = (
  cause: Parameters<typeof modeChange>[0],
  toMode: string,
  fromMode: string | null = null,
  at = '2026-11-27T09:00:00.000Z',
  client?: string | null,
) => modeChange(cause, toMode, fromMode, at, client);

/** A line as the reader sees it: the mode in brackets where it is bold. */
const said = (lines: ReturnType<typeof modeChangeLines>) => lines.map((l) => `${l.before}[${l.mode}]${l.after}${l.gap ? ' (gap)' : ''}`);

describe('the Mode capsule (A1)', () => {
  it('① shows the mode running, with no mark, when it is the one asked for', () => {
    const capsule = modeCapsule({ ...OPUS, actual: 'auto', now: NOW });
    expect(capsule).toMatchObject({ mode: 'auto', gap: 'none', label: 'Auto', to: null, reason: null });
  });

  it('① shows what the engine runs in, not the stored mode', () => {
    expect(modeCapsule({ ...OPUS, intent: 'plan', actual: 'plan', now: NOW }).label).toBe('Plan');
    expect(modeCapsule({ ...OPUS, intent: 'acceptEdits', actual: 'acceptEdits', now: NOW }).label).toBe('Accept Edits');
  });

  it('② short gap: Claude started in Default and the runner is switching it — "Default → Auto" with its reason', () => {
    const latest = change('ENGINE_REPORT', 'default', 'auto', '2026-11-27T09:00:20.000Z');
    const capsule = modeCapsule({ ...OPUS, actual: 'default', latest, now: NOW });
    expect(capsule).toMatchObject({ mode: 'default', gap: 'switching', label: 'Default → Auto', to: 'Auto' });
    expect(capsule.reason).toEqual({
      lead: 'Running in Default.',
      rest: 'Claude started below the Auto you asked for; the runner is switching it to Auto now.',
    });
    expect(capsule.switchingUntil).toBe(Date.parse('2026-11-27T09:00:20.000Z') + MODE_SWITCH_WINDOW_MS);
  });

  it('② a re-spawn that came back below Auto is switched back the same way', () => {
    const latest = change('RESPAWN', 'default', 'auto', '2026-11-27T09:00:20.000Z');
    expect(modeCapsule({ ...OPUS, actual: 'default', latest, now: NOW }).gap).toBe('switching');
  });

  it('② a switch that has not happened in its window is not "switching now" any more: the gap lasts, amber', () => {
    const latest = change('ENGINE_REPORT', 'default', 'auto', '2026-11-27T08:59:00.000Z');
    const capsule = modeCapsule({ ...OPUS, actual: 'default', latest, now: NOW });
    expect(capsule).toMatchObject({ gap: 'lasting', label: 'Default', to: null, switchingUntil: null });
    expect(capsule.reason?.rest).toBe('Claude started below the Auto you asked for, and the runner hasn’t switched it back.');
  });

  it('② lasting gap: a model with no Auto runs Default, and the reason names the model and the way back', () => {
    const latest = change('OWNER_PICK', 'default', 'auto', '2026-11-27T08:50:00.000Z', 'web');
    const capsule = modeCapsule({ ...HAIKU, actual: 'default', latest, now: NOW });
    expect(capsule).toMatchObject({ mode: 'default', gap: 'lasting', label: 'Default' });
    expect(capsule.reason).toEqual({
      lead: 'Running in Default.',
      rest: 'You asked for Auto, but Haiku 4.5 has no Auto. Pick a model with Auto to get it back.',
    });
  });

  it('② lasting gap: Bypass on a root runner runs as Auto, and says why', () => {
    const capsule = modeCapsule({ ...OPUS, intent: 'bypassPermissions', runsAsRoot: true, actual: 'auto', now: NOW });
    expect(capsule).toMatchObject({ gap: 'lasting', label: 'Auto' });
    expect(capsule.reason).toEqual({ lead: 'Running in Auto.', rest: 'You asked for Bypass, but Bypass can’t run on a root runner.' });
  });

  it('a pick of this client on its way to the engine is no gap (01-web-07), then a gap if the engine never takes it', () => {
    const pickedAt = NOW - 2_000;
    const pending = modeCapsule({ ...OPUS, intent: 'plan', actual: 'auto', pickedAt, now: NOW });
    expect(pending).toMatchObject({ mode: 'plan', gap: 'none', label: 'Plan', to: null, reason: null });
    // Read again when the window ends.
    expect(pending.switchingUntil).toBe(pickedAt + MODE_SWITCH_WINDOW_MS);
    // Over Claude's own earlier report of the mode before it, too: the pick is what is under way, not a correction.
    const report = change('ENGINE_REPORT', 'default', 'auto', '2026-11-27T09:00:20.000Z');
    expect(modeCapsule({ ...OPUS, actual: 'default', latest: report, pickedAt, now: NOW }).gap).toBe('none');
    const late = modeCapsule({ ...OPUS, intent: 'plan', actual: 'auto', pickedAt, now: pickedAt + MODE_SWITCH_WINDOW_MS });
    expect(late).toMatchObject({ gap: 'lasting', label: 'Auto', reason: { rest: 'You asked for Plan; the engine hasn’t switched yet.' } });
  });

  it('a scheduled run on Claude runs in Auto by design: no gap', () => {
    expect(modeCapsule({ ...OPUS, intent: 'default', scheduled: true, actual: 'auto', now: NOW }).gap).toBe('none');
  });

  it('a run its condition started runs in Default by design: no gap, and not "on its way to Auto"', () => {
    expect(modeCapsule({ ...OPUS, intent: 'default', scheduled: true, actual: 'default', now: NOW })).toMatchObject({
      gap: 'none', label: 'Default', reason: null,
    });
    // One whose row asks for another mode (an earlier server's, or a pick made while it runs) says the rule.
    const latest = { ...change('CLAIM', 'default'), requestedMode: 'auto', reason: 'CONDITION_RUN' as const };
    expect(modeCapsule({ ...OPUS, intent: 'auto', scheduled: true, actual: 'default', latest, now: NOW })).toMatchObject({
      gap: 'lasting', label: 'Default', reason: { lead: 'Running in Default.', rest: 'Runs started by a condition always use Default.' },
    });
  });

  it('④ before it starts, a model with Auto shows Auto with no hint', () => {
    expect(modeCapsule({ ...OPUS, now: NOW })).toMatchObject({ gap: 'none', label: 'Auto', reason: null });
    expect(modeCapsule({ ...OPUS, actual: null, now: NOW }).label).toBe('Auto');
  });

  it('④ before it starts (C1), a model with no Auto shows the Default it will start in and keeps the pick', () => {
    const capsule = modeCapsule({ ...HAIKU, now: NOW });
    expect(capsule).toMatchObject({ mode: 'default', gap: 'lasting', label: 'Default' });
    expect(capsule.reason).toEqual({
      lead: 'Starts in Default.',
      rest: 'Haiku 4.5 has no Auto; your pick stays Auto and applies on a model that has it.',
    });
  });

  it('other engines run what they were handed: no guess about Auto', () => {
    expect(modeCapsule({ ...HAIKU, engine: 'codex', now: NOW }).gap).toBe('none');
  });
});

describe('the Auto row of the Mode menu (C1)', () => {
  it('names the model and what the session does instead, stays quiet where the model has Auto', () => {
    expect(autoMenuNote(HAIKU, true)).toBe('not on Haiku 4.5, runs as Default');
    expect(autoMenuNote(HAIKU, false)).toBe('not on Haiku 4.5, starts in Default');
    expect(autoMenuNote(OPUS, false)).toBeNull();
    expect(autoMenuNote({ ...HAIKU, engine: 'kimi' }, true)).toBeNull();
  });
});

describe('the transcript line for a mode change (B1), one per cause', () => {
  it('the owner, with the app they were on', () => {
    const lines = modeChangeLines(
      [
        change('OWNER_PICK', 'auto', 'plan', '2026-11-27T14:02:00.000Z', 'web'),
        change('OWNER_PICK', 'acceptEdits', 'auto', '2026-11-27T14:06:00.000Z', 'ios'),
        change('OWNER_PICK', 'plan', 'acceptEdits', '2026-11-27T14:07:00.000Z', 'macos'),
        change('OWNER_PICK', 'auto', 'plan', '2026-11-27T14:09:00.000Z', 'android'),
        change('OWNER_PICK', 'plan', 'auto', '2026-11-27T14:10:00.000Z', 'terminal'),
        change('OWNER_PICK', 'auto', 'plan', '2026-11-27T14:11:00.000Z', null),
      ],
      { ...OPUS, actual: 'auto' },
    );
    expect(said(lines)).toEqual([
      'Mode set to [Auto] by you, on the web',
      'Mode set to [Accept Edits] by you, on iPhone',
      'Mode set to [Plan] by you, on Mac',
      'Mode set to [Auto] by you, on Android',
      'Mode set to [Plan] by you, in the terminal',
      'Mode set to [Auto] by you',
    ]);
  });

  it('a runner correction says what Claude had started in, in one line with the report it corrected', () => {
    const lines = modeChangeLines(
      [
        change('CLAIM', 'auto', null, '2026-11-19T03:04:52.000Z'),
        change('ENGINE_REPORT', 'default', 'auto', '2026-11-19T03:04:53.000Z'),
        change('RUNNER_CORRECTION', 'auto', 'default', '2026-11-19T03:04:55.000Z'),
      ],
      { ...OPUS, actual: 'auto' },
    );
    // The first claim in the mode asked for is how every session starts: no line.
    expect(said(lines)).toEqual(['Mode set back to [Auto] by the runner — Claude had started in Default']);
  });

  it('Claude starting below Auto, before the runner has corrected it, is the gap’s line', () => {
    const lines = modeChangeLines([change('CLAIM', 'auto'), change('ENGINE_REPORT', 'default', 'auto')], { ...OPUS, actual: 'default' });
    expect(said(lines)).toEqual(['Claude started in [Default], not Auto (gap)']);
  });

  it('a re-spawn', () => {
    const lines = modeChangeLines([change('RESPAWN', 'auto', 'default', '2026-11-27T14:21:00.000Z')], { ...OPUS, actual: 'auto' });
    expect(said(lines)).toEqual(['Claude restarted; mode [Auto] re-applied']);
  });

  it('a re-spawn that came back below Auto, then the runner’s correction of it', () => {
    const changes = [change('RESPAWN', 'default', 'auto', '2026-11-27T14:21:00.000Z'), change('RUNNER_CORRECTION', 'auto', 'default', '2026-11-27T14:21:02.000Z')];
    expect(said(modeChangeLines(changes, { ...OPUS, actual: 'auto' }))).toEqual([
      'Claude restarted in [Default]',
      'Mode set back to [Auto] by the runner — Claude had restarted in Default',
    ]);
    // Before the correction, the re-spawn is the gap's line.
    expect(said(modeChangeLines(changes.slice(0, 1), { ...OPUS, actual: 'default' }))).toEqual(['Claude restarted in [Default], not Auto (gap)']);
  });

  it('claim-time substitutions: Bypass on a root runner, a scheduled run, a resume', () => {
    expect(
      said(modeChangeLines([change('CLAIM', 'auto')], { ...OPUS, intent: 'bypassPermissions', runsAsRoot: true, actual: 'auto' })),
    ).toEqual(['Started in [Auto], not Bypass — Bypass can’t run on a root runner (gap)']);
    expect(said(modeChangeLines([change('CLAIM', 'auto')], { ...OPUS, intent: 'default', scheduled: true, actual: 'auto' }))).toEqual([
      'Started in [Auto] — scheduled runs always use Auto',
    ]);
    expect(said(modeChangeLines([change('CLAIM', 'plan', 'auto')], { ...OPUS, intent: 'plan', actual: 'plan' }))).toEqual(['Resumed in [Plan]']);
  });

  it('a pick of a model with no Auto says so, amber while the gap stands', () => {
    const lines = modeChangeLines(
      [change('OWNER_PICK', 'auto', null, '2026-11-27T14:02:00.000Z', 'web'), change('OWNER_PICK', 'default', 'auto', '2026-11-27T14:30:00.000Z', 'web')],
      { ...HAIKU, actual: 'default' },
    );
    expect(said(lines)).toEqual(['Mode set to [Auto] by you, on the web', 'Mode now [Default] — you picked Haiku 4.5, which has no Auto (gap)']);
  });

  it('a change Orbit made', () => {
    expect(said(modeChangeLines([change('ORBIT_CHANGE', 'auto', 'plan')], { ...OPUS, actual: 'auto' }))).toEqual(['Mode set to [Auto] by Orbit']);
  });

  it('only the change behind a gap still open is amber, and no line of a session not running is', () => {
    const changes = [change('ENGINE_REPORT', 'default', 'auto', '2026-11-27T09:00:00.000Z'), change('OWNER_PICK', 'plan', 'default', '2026-11-27T09:05:00.000Z', 'web')];
    expect(modeChangeLines(changes, { ...OPUS, intent: 'auto', actual: 'plan' }).map((l) => l.gap)).toEqual([false, true]);
    expect(modeChangeLines(changes, { ...OPUS, intent: 'auto', actual: null }).map((l) => l.gap)).toEqual([false, false]);
  });
});

describe('a correction Claude refused (permission_mode_correction_failed)', () => {
  const WORDS = 'Cannot set permission mode to auto: auto mode unavailable for this model';
  const report = change('ENGINE_REPORT', 'default', 'auto', '2026-11-27T09:00:20.000Z');
  const refusedEvent = (seq: number, ts: string) => ({
    seq,
    type: 'system',
    ts,
    payload: { subtype: 'permission_mode_correction_failed', mode: 'default', requested: 'auto', reason: WORDS },
  });
  const [refusal] = modeCorrectionRefusals([
    { seq: 3, type: 'system', ts: '2026-11-27T09:00:19.000Z', payload: { subtype: 'agent_tools' } },
    refusedEvent(4, '2026-11-27T09:00:21.000Z'),
  ]);

  it('is read off the conversation’s events, with the CLI’s words', () => {
    expect(refusal).toEqual({ seq: 4, at: '2026-11-27T09:00:21.000Z', mode: 'default', requested: 'auto', reason: WORDS });
  });

  it('is a gap that lasts at once, never "switching", and says why in the CLI’s words', () => {
    const capsule = modeCapsule({ ...OPUS, actual: 'default', latest: report, refusal, now: NOW });
    expect(capsule).toMatchObject({ gap: 'lasting', label: 'Default', to: null, switchingUntil: null });
    expect(capsule.reason).toEqual({
      lead: 'Running in Default.',
      rest: `You asked for Auto, but the runner couldn’t switch Claude to it: ${WORDS}.`,
    });
  });

  it('ends with the next change: a correction that took, or the owner’s pick', () => {
    const corrected = change('RUNNER_CORRECTION', 'auto', 'default', '2026-11-27T09:05:00.000Z');
    expect(modeCapsule({ ...OPUS, actual: 'auto', latest: corrected, refusal, now: NOW }).gap).toBe('none');
    const picked = change('OWNER_PICK', 'plan', 'default', '2026-11-27T09:05:00.000Z', 'web');
    expect(modeCapsule({ ...OPUS, intent: 'plan', actual: 'plan', latest: picked, refusal, now: NOW }).gap).toBe('none');
    // A re-spawn that came back below Auto again is a new attempt: switching, not the old refusal.
    const respawn = change('RESPAWN', 'default', 'auto', '2026-11-27T09:20:00.000Z');
    expect(modeCapsule({ ...OPUS, actual: 'default', latest: respawn, refusal, now: Date.parse('2026-11-27T09:20:05.000Z') }).gap).toBe('switching');
  });

  it('draws a line saying the runner could not switch it and why, amber while it stands', () => {
    const changes = [change('CLAIM', 'auto', null, '2026-11-27T09:00:18.000Z'), report];
    expect(said(modeChangeLines(changes, { ...OPUS, actual: 'default', refusals: [refusal!] }))).toEqual([
      'Claude started in [Default]',
      `Claude stays in [Default] — the runner couldn’t switch it to Auto: ${WORDS} (gap)`,
    ]);
    expect(modeChangeLines(changes, { ...OPUS, actual: 'default', refusals: [refusal!] }).at(-1)?.seq).toBe(4);
    // Once the owner moved on, it is history: still said, no longer amber.
    const later = [...changes, change('OWNER_PICK', 'default', 'default', '2026-11-27T09:10:00.000Z', 'web')];
    expect(said(modeChangeLines(later, { ...OPUS, intent: 'default', actual: 'default', refusals: [refusal!] })).at(-1)).toBe(
      `Claude stays in [Default] — the runner couldn’t switch it to Auto: ${WORDS}`,
    );
  });

  it('stands from the session detail when its event is not among those loaded', () => {
    const detail = { mode: 'default', requestedMode: 'auto', reason: ` ${WORDS}\n`, at: '2026-11-27T09:00:20.500Z' };
    const fromDetail = standingRefusal(detail, []);
    expect(fromDetail).toEqual({ at: detail.at, mode: 'default', requested: 'auto', reason: WORDS });
    const capsule = modeCapsule({ ...OPUS, actual: 'default', latest: report, refusal: fromDetail, now: NOW });
    expect(capsule).toMatchObject({ gap: 'lasting', label: 'Default' });
    expect(capsule.reason?.rest).toBe(`You asked for Auto, but the runner couldn’t switch Claude to it: ${WORDS}.`);
    // Without it, the same moment reads as switching.
    expect(modeCapsule({ ...OPUS, actual: 'default', latest: report, refusal: standingRefusal(null, []), now: NOW }).gap).toBe('switching');
    // An older server sends none: the events loaded still say it.
    expect(standingRefusal(undefined, [refusal!])).toBe(refusal);
  });
});

describe('the claim’s line from the server’s requestedMode and reason', () => {
  const claim = (reason: 'ROOT_RUNNER' | 'SCHEDULED_RUN', requestedMode: string, fromMode: string | null = null) => ({
    ...change('CLAIM', 'auto', fromMode),
    requestedMode,
    reason,
  });

  it('ROOT_RUNNER names the mode asked for, whatever this client knows of the runner', () => {
    expect(said(modeChangeLines([claim('ROOT_RUNNER', 'bypassPermissions')], { ...OPUS, intent: 'bypassPermissions', actual: 'auto' }))).toEqual([
      'Started in [Auto], not Bypass — Bypass can’t run on a root runner (gap)',
    ]);
    expect(said(modeChangeLines([claim('ROOT_RUNNER', 'bypassPermissions', 'default')], { ...OPUS, intent: 'bypassPermissions', actual: 'auto' }))).toEqual([
      'Resumed in [Auto], not Bypass — Bypass can’t run on a root runner (gap)',
    ]);
  });

  it('a run its condition started: its first claim in Default says nothing, and CONDITION_RUN says the rule', () => {
    expect(said(modeChangeLines([change('CLAIM', 'default')], { ...OPUS, intent: 'default', scheduled: true, actual: 'default' }))).toEqual([]);
    const substituted = { ...change('CLAIM', 'default'), requestedMode: 'auto', reason: 'CONDITION_RUN' as const };
    expect(said(modeChangeLines([substituted], { ...OPUS, intent: 'auto', scheduled: true, actual: 'default' }))).toEqual([
      'Started in [Default] — runs started by a condition always use Default',
    ]);
  });

  it('SCHEDULED_RUN says scheduled runs always use Auto, even where this client does not know it is one', () => {
    expect(said(modeChangeLines([claim('SCHEDULED_RUN', 'default')], { ...OPUS, intent: 'default', actual: 'auto' }))).toEqual([
      'Started in [Auto] — scheduled runs always use Auto',
    ]);
    expect(said(modeChangeLines([claim('SCHEDULED_RUN', 'default')], { ...OPUS, intent: 'default', scheduled: true, actual: 'auto' }))).toEqual([
      'Started in [Auto] — scheduled runs always use Auto',
    ]);
  });
});

// One Plan session made Plan the account's default (2026-12-01), and an agent's session_create then opened a session
// that refused every command. A pick of Plan or Default stays on its session.
describe('pickBecomesAccountDefault', () => {
  it('keeps Plan and Default on the session they were picked for', () => {
    expect(pickBecomesAccountDefault('plan')).toBe(false);
    expect(pickBecomesAccountDefault('default')).toBe(false);
  });

  it('writes back every other mode', () => {
    for (const mode of ['auto', 'acceptEdits', 'dontAsk', 'bypassPermissions']) {
      expect(pickBecomesAccountDefault(mode)).toBe(true);
    }
  });
});

describe('an owner pick on its way to the engine (01-web-07: recorded only as "Mode set to … by you")', () => {
  const claim = change('CLAIM', 'auto', null, '2026-11-27T09:00:00.000Z');

  it('draws no claim line and no "not …" while the engine still runs in the mode before it', () => {
    expect(said(modeChangeLines([claim], { ...OPUS, intent: 'default', actual: 'auto', pickPending: true }))).toEqual([]);
    const picked = change('OWNER_PICK', 'default', 'auto', '2026-11-27T09:00:10.000Z', 'web');
    expect(said(modeChangeLines([claim, picked], { ...OPUS, intent: 'auto', actual: 'default', pickPending: true }))).toEqual([
      'Mode set to [Default] by you, on the web',
    ]);
    // Without a pick on its way, the same facts are the gap they were.
    expect(said(modeChangeLines([claim], { ...OPUS, intent: 'default', actual: 'auto' }))).toEqual(['Started in [Auto], not Default (gap)']);
  });

  it('draws Claude’s report of the mode picked as the pick, before the server puts it down to the pick', () => {
    const picked = change('OWNER_PICK', 'default', 'auto', '2026-11-27T09:00:10.000Z', 'web');
    const report = change('ENGINE_REPORT', 'auto', 'default', '2026-11-27T09:00:20.000Z');
    expect(said(modeChangeLines([claim, picked, report], { ...OPUS, actual: 'auto', pickPending: true }))).toEqual([
      'Mode set to [Default] by you, on the web',
      'Mode set to [Auto] by you, on the web',
    ]);
    // Once no pick is on its way, Claude's report is its own.
    expect(said(modeChangeLines([claim, picked, report], { ...OPUS, actual: 'auto' })).at(-1)).toBe('Claude started in [Auto]');
  });
});

describe('the mode running, from the runner’s event that says it live', () => {
  const claim = change('CLAIM', 'auto', null, '2026-11-27T09:00:00.000Z');
  const refusedEvent = {
    seq: 3, type: 'system', ts: '2026-11-27T09:00:03.000Z',
    payload: { subtype: 'permission_mode_correction_failed', mode: 'default', requested: 'auto', reason: 'auto mode disabled by settings' },
  };

  it('reads the newest correction event loaded, made or refused, in the shape the row records', () => {
    expect(liveRecordedMode([refusedEvent])).toEqual({ actualPermissionMode: 'default', actualPermissionModeAt: '2026-11-27T09:00:03.000Z' });
    const corrected = { seq: 4, type: 'system', ts: '2026-11-27T09:00:04.000Z', payload: { subtype: 'permission_mode_corrected', mode: 'auto' } };
    expect(liveRecordedMode([refusedEvent, corrected])?.actualPermissionMode).toBe('auto');
    expect(liveRecordedMode([{ seq: 1, type: 'assistant', ts: '2026-11-27T09:00:01.000Z', payload: {} }])).toBeNull();
  });

  it('a refusal newer than every change read stands: the report it answers is not read yet', () => {
    const refusal = standingRefusal(null, modeCorrectionRefusals([refusedEvent]));
    const capsule = modeCapsule({ ...OPUS, actual: 'default', latest: claim, refusal, now: NOW });
    expect(capsule).toMatchObject({ gap: 'lasting', label: 'Default', reason: { lead: 'Running in Default.' } });
    expect(said(modeChangeLines([claim], { ...OPUS, actual: 'default', refusals: modeCorrectionRefusals([refusedEvent]) }))).toEqual([
      'Claude stays in [Default] — the runner couldn’t switch it to Auto: auto mode disabled by settings (gap)',
    ]);
    // One older than the change read answers something before it.
    const later = change('CLAIM', 'auto', null, '2026-11-27T09:00:05.000Z');
    expect(modeCapsule({ ...OPUS, actual: 'default', latest: later, refusal, now: NOW }).reason?.rest).toBe(
      'You asked for Auto; the engine hasn’t switched yet.',
    );
  });
});
