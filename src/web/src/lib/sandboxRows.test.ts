import { describe, expect, it } from 'vitest';
import type { AccountSandboxView, SandboxEventView } from '@orbit/shared';
import payloads from '../test/sandboxSettingsPayloads.json';
import {
  accountDiskLine,
  billName,
  coreHoursLine,
  coreHoursNumber,
  deletedLine,
  failureLine,
  groupRank,
  historyLine,
  monthLabel,
  runningNowLine,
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

describe('the bill\'s words', () => {
  it('names a sandbox by its purpose, and one from before purposes by its image and the day it was made', () => {
    const kept = captured.sandboxes.find((row) => row.state === 'STOPPED')!;
    expect(billName(kept)).toBe('Try the release build on Ubuntu 24.04');
    const day = new Date(kept.createdAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    expect(billName({ ...kept, purpose: null })).toBe(`ubuntu:24.04, made ${day}`);
    expect(billName({ ...kept, purpose: '   ' })).toBe(`ubuntu:24.04, made ${day}`);
  });

  it('says what is adding to the month: how many run, their cores, and the core-hours an hour', () => {
    const running = captured.sandboxes.filter((row) => row.state === 'RUNNING');
    const cores = running.reduce((sum, row) => sum + row.cpuMillis / 1000, 0);
    expect(runningNowLine(running.length, cores)).toBe('2 running now · 3 cores · adds 3 core-hours an hour');
    expect(runningNowLine(1, 1)).toBe('1 running now · 1 core · adds 1 core-hour an hour');
    expect(runningNowLine(1, 0.5)).toBe('1 running now · 0.5 cores · adds 0.5 core-hours an hour');
  });

  it('gives the large figure as coreHoursLine\'s number without its unit', () => {
    for (const hours of [0, 1, 2.002, 7.234, 1234.5]) expect(`${coreHoursNumber(hours)} core-hour${coreHoursNumber(hours) === '1' ? '' : 's'}`).toBe(coreHoursLine(hours));
  });
});

describe('Troubleshooting\'s order and failures', () => {
  it('puts running ones first, then stopped, then failed, deleted last, keeping the list\'s order within each', () => {
    const ordered = captured.sandboxes
      .map((row, index) => ({ row, index }))
      .sort((a, b) => groupRank(a.row) - groupRank(b.row) || a.index - b.index)
      .map(({ row }) => row.state);
    expect(ordered).toEqual(['RUNNING', 'RUNNING', 'STOPPED', 'FAILED', 'PURGED']);
    expect(groupRank({ state: 'STOPPING' })).toBe(groupRank({ state: 'RUNNING' }));
    expect(groupRank({ state: 'WAKING' })).toBe(groupRank({ state: 'RUNNING' }));
  });

  it('says a failure in the server\'s words, without the state or code it starts with', () => {
    const failed = captured.sandboxes.find((row) => row.state === 'FAILED')!;
    expect(failed.failure).toMatch(/^RESOLVING: /);
    expect(failureLine(failed)).toBe('Failed: stopped (AGENT) before it first ran');
    expect(failureLine({ ...failed, failure: 'SANDBOX_NO_CAPACITY: Orbit Cloud has no room for this sandbox right now.' })).toBe(
      'Failed: Orbit Cloud has no room for this sandbox right now',
    );
    expect(failureLine({ ...failed, failure: null, seedFailure: 'The checkout could not be copied in.' })).toBe('Failed: The checkout could not be copied in');
    expect(failureLine({ ...failed, failure: null })).toBe('Failed');
  });
});
