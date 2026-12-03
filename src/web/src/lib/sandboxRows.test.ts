import { describe, expect, it } from 'vitest';
import type { AccountSandboxView, SandboxEventView } from '@orbit/shared';
import payloads from '../test/sandboxSettingsPayloads.json';
import {
  accountDiskLine,
  coreHoursLine,
  deletedLine,
  historyLine,
  monthLabel,
  stateLine,
  stoppedByTurningOff,
  turnOffQuestion,
} from './sandboxRows';

/**
 * The words Settings → Sandboxes says, over what a real apiserver answered (`src/test/sandboxSettingsPayloads.json`,
 * written by apiserver managed-runners/sandbox-settings-wire.pg.spec.ts).
 */
const captured = payloads as unknown as {
  sandboxes: AccountSandboxView[];
  sandboxesStopping: AccountSandboxView[];
  sandboxesOff: AccountSandboxView[];
  history: Record<string, SandboxEventView[]>;
  historyOff: Record<string, SandboxEventView[]>;
};
const every = [...Object.values(captured.history), ...Object.values(captured.historyOff)].flat();

describe('a sandbox\'s history, in words', () => {
  it('says every kind of line the server answered, each stop and delete with its reason', () => {
    const said = new Set(every.map(historyLine));
    for (const line of [
      'Created',
      'Woken',
      'Stopped: stopped by an agent',
      'Stopped: idle for 15 minutes',
      'Stopped: its time ran out',
      'Stopped: turned off in Settings',
      'Deleted: 30 days after its last stop',
    ]) {
      expect(said).toContain(line);
    }
    const failure = every.find((event) => event.kind === 'FAILED')!;
    expect(historyLine(failure)).toBe(`Failed: ${failure.detail}`);
    // No line is left as a raw code.
    for (const line of said) expect(line).not.toMatch(/[A-Z]{2,}_[A-Z]/);
  });

  it('says a reason a newer server added by its name rather than nothing', () => {
    const stop = every.find((event) => event.kind === 'STOPPED')!;
    expect(historyLine({ ...stop, stopReason: 'SOMETHING_NEW' as SandboxEventView['stopReason'] })).toBe('Stopped: SOMETHING_NEW');
  });
});

describe('a sandbox of the account, in words', () => {
  it('says the stop reason the account switch records', () => {
    const stopped = captured.sandboxesOff.filter((row) => row.stopReason === 'TURNED_OFF_IN_SETTINGS');
    expect(stopped).toHaveLength(2);
    for (const row of stopped) expect(stateLine(row)).toBe('Stopped: turned off in Settings');
  });

  it('says when and why a deleted one went, and its disk by its size alone', () => {
    const purged = captured.sandboxes.find((row) => row.state === 'PURGED')!;
    expect(deletedLine(purged)).toMatch(/^Deleted on [A-Z][a-z]{2} \d{1,2}, \d{4}: 30 days after its last stop$/);
    expect(accountDiskLine(purged)).toBe('10 GB disk');
    const kept = captured.sandboxes.find((row) => row.state === 'STOPPED')!;
    expect(deletedLine(kept)).toBeNull();
    expect(accountDiskLine(kept)).toBe('50 MB of 5 GB');
  });

  it('says a recycled one was deleted to make room for a new sandbox', () => {
    const purged = captured.sandboxes.find((row) => row.state === 'PURGED')!;
    expect(deletedLine({ ...purged, purgeReason: 'RECYCLED' })).toMatch(/^Deleted on [A-Z][a-z]{2} \d{1,2}, \d{4}: recycled to make room for a new sandbox$/);
    const line = every.find((event) => event.kind === 'PURGED')!;
    expect(historyLine({ ...line, purgeReason: 'RECYCLED' })).toBe('Deleted: recycled to make room for a new sandbox');
  });

  it('counts what turning the switch off would stop: what runs, not what is stopped, failed, deleted or stopping', () => {
    expect(stoppedByTurningOff(captured.sandboxes).map((row) => row.state)).toEqual(['RUNNING', 'RUNNING']);
    expect(stoppedByTurningOff(captured.sandboxesStopping)).toEqual([]);
    expect(stoppedByTurningOff(captured.sandboxesOff)).toEqual([]);
    expect(stoppedByTurningOff([{ state: 'WAKING' }, { state: 'RESOLVING' }, { state: 'SEEDING' }] as AccountSandboxView[])).toHaveLength(3);
  });
});

describe('the switch\'s question', () => {
  it('names how many running sandboxes will stop', () => {
    expect(turnOffQuestion(0).description).toBe('No sandbox is running. Agents cannot create or wake a sandbox until you turn this on again.');
    expect(turnOffQuestion(1).description).toBe(
      '1 running sandbox will stop. It keeps its disk for 30 days. Agents cannot create or wake a sandbox until you turn this on again.',
    );
    expect(turnOffQuestion(3).description).toBe(
      '3 running sandboxes will stop. Each keeps its disk for 30 days. Agents cannot create or wake a sandbox until you turn this on again.',
    );
    expect(turnOffQuestion(3).title).toBe('Turn sandboxes off?');
  });
});

describe('core-hours and months', () => {
  it('says core-hours to two decimals, singular for exactly one', () => {
    expect(coreHoursLine(0)).toBe('0 core-hours');
    expect(coreHoursLine(1)).toBe('1 core-hour');
    expect(coreHoursLine(1.669)).toBe('1.67 core-hours');
    expect(coreHoursLine(0.334)).toBe('0.33 core-hours');
    expect(coreHoursLine(2.5)).toBe('2.5 core-hours');
    expect(coreHoursLine(1234.5)).toBe('1,234.5 core-hours');
  });

  it('names a calendar month of UTC whatever the reader\'s time zone', () => {
    expect(monthLabel('2026-12')).toBe('December 2026');
    expect(monthLabel('2027-01')).toBe('January 2027');
  });
});
