import { describe, expect, it } from 'vitest';
import type { AccountSandboxView, SandboxEventView, SandboxView } from '@orbit/shared';
import androidPayloads from '../test/sandboxAndroidPayloads.json';
import macosPayloads from '../test/sandboxMacosPayloads.json';
import windowsPayloads from '../test/sandboxWindowsPayloads.json';
import linuxPayloads from '../test/sandboxPayloads.json';
import payloads from '../test/sandboxSettingsPayloads.json';
import {
  chartNumber,
  chartTop,
  dayLabel,
  daysInMonth,
  shiftMonth,
  accountDiskLine,
  billName,
  coreHoursLine,
  coreHoursNumber,
  deletedLine,
  failureLine,
  queuedPlaceLine,
  ephemeralStopCopy,
  groupRank,
  historyLine,
  machineLabel,
  monthLabel,
  orderSandboxes,
  queuedCountLine,
  queuedLine,
  historyResources,
  runWhen,
  runningNowLine,
  sandboxResourceStrip,
  sandboxSizeLine,
  stateLine,
  stoppedByTurningOff,
  timeLine,
  turnOffQuestion,
  waitLine,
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

  it('says the billing limit and unstarted plan stop reasons on kept and ephemeral sandboxes', () => {
    const kept = captured.sandboxes.find((row) => row.state === 'STOPPED')!;
    const stop = every.find((event) => event.kind === 'STOPPED')!;
    expect(stateLine({ ...kept, stopReason: 'PLAN_LIMIT' })).toBe('Stopped: no core-hours left');
    expect(stateLine({ ...kept, stopReason: 'PLAN_NOT_STARTED' })).toBe('Stopped: the plan has not started');
    expect(stateLine({ ...kept, kind: 'WINDOWS', state: 'PURGED', stopReason: 'PLAN_LIMIT' })).toBe(
      'Stopped: no core-hours left · Files deleted',
    );
    expect(stateLine({ ...kept, kind: 'MACOS', state: 'PURGED', stopReason: 'PLAN_NOT_STARTED' })).toBe(
      'Stopped: the plan has not started · Files deleted',
    );
    expect(stateLine({ ...kept, kind: 'ANDROID', state: 'PURGED', stopReason: 'PLAN_LIMIT' })).toBe(
      'Stopped: no core-hours left · Device discarded',
    );
    expect(historyLine({ ...stop, stopReason: 'PLAN_LIMIT' })).toBe('Stopped: no core-hours left');
    expect(historyLine({ ...stop, stopReason: 'PLAN_NOT_STARTED' })).toBe('Stopped: the plan has not started');
    expect(stateLine({ ...kept, stopReason: 'PLAN_NOT_STARTED', planEnded: true })).toBe('Stopped: the plan has ended');
    expect(historyLine({ ...stop, stopReason: 'PLAN_NOT_STARTED', planEnded: true })).toBe('Stopped: the plan has ended');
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
    expect(stoppedByTurningOff([{ state: 'CANCELLED' }] as AccountSandboxView[])).toEqual([]);
    expect(queuedCountLine([{ state: 'QUEUED' }, { state: 'CANCELLED' }])).toBe('1 queued');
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
    expect(billName({ ...kept, purpose: null })).toBe(`Linux · ubuntu:24.04, made ${day}`);
    expect(billName({ ...kept, purpose: '   ' })).toBe(`Linux · ubuntu:24.04, made ${day}`);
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

describe('All sandboxes\' order and failures', () => {
  it('puts running ones first, then every ended one, keeping the list\'s order within each', () => {
    const ordered = captured.sandboxes
      .map((row, index) => ({ row, index }))
      .sort((a, b) => groupRank(a.row) - groupRank(b.row) || a.index - b.index)
      .map(({ row }) => row.state);
    expect(ordered).toEqual(['RUNNING', 'RUNNING', 'CANCELLED', 'FAILED', 'STOPPED', 'PURGED']);
    expect(groupRank({ state: 'CANCELLED' })).toBe(groupRank({ state: 'STOPPED' }));
    expect(groupRank({ state: 'CANCELLED' })).toBe(groupRank({ state: 'FAILED' }));
    expect(groupRank({ state: 'CANCELLED' })).toBe(groupRank({ state: 'PURGED' }));
    expect(groupRank({ state: 'STOPPING' })).toBe(groupRank({ state: 'RUNNING' }));
    expect(groupRank({ state: 'WAKING' })).toBe(groupRank({ state: 'RUNNING' }));
    const panelOrder = orderSandboxes(captured.sandboxes).map((row) => row.state);
    expect(panelOrder.slice(0, 2)).toEqual(['RUNNING', 'RUNNING']);
    expect(panelOrder[5]).toBe('PURGED');
  });

  it('shows cancelled sandboxes with their stop reason, and failures in the server\'s words', () => {
    const cancelled = captured.sandboxes.find((row) => row.state === 'CANCELLED')!;
    expect(stateLine(cancelled)).toBe('Cancelled: stopped by an agent');
    expect(stateLine({ ...cancelled, stopReason: 'SESSION_ENDED' })).toBe('Cancelled: its session ended');
    expect(timeLine(cancelled, Date.now())).toBeNull();

    const failed = captured.sandboxes.find((row) => row.state === 'FAILED')!;
    expect(failed.failure).toMatch(/^UNPACKING: /);
    expect(failureLine(failed)).toBe("Failed: the unpack Pod ended (exit 1, Error). The sandbox's disk is 10 GiB");
    expect(failureLine({ ...failed, failure: 'SANDBOX_NO_CAPACITY: Orbit Cloud has no room for this sandbox right now.' })).toBe(
      'Failed: Orbit Cloud has no room for this sandbox right now',
    );
    expect(failureLine({ ...failed, failure: null, seedFailure: 'The checkout could not be copied in.' })).toBe('Failed: The checkout could not be copied in');
    expect(failureLine({ ...failed, failure: null })).toBe('Failed');
  });
});

describe('the usage charts\' scale and labels', () => {
  it('tops a chart at a round number at or above its largest value', () => {
    expect([0, 0.69, 1, 4, 5.67, 7.2, 32.51, 35.4, 120].map(chartTop)).toEqual([1, 0.8, 1, 4, 6, 8, 40, 40, 150]);
  });

  it('prints a chart value short: whole from 10, one decimal from 1, two below', () => {
    expect([0, 0.69, 0.5, 1, 4.04, 5.67, 12.4, 35.4].map(chartNumber)).toEqual(['0', '0.69', '0.5', '1', '4', '5.7', '12', '35']);
  });

  it('names a UTC day and counts a month\'s days', () => {
    expect(dayLabel('2026-12', 14)).toBe('Dec 14');
    expect([daysInMonth('2026-12'), daysInMonth('2026-11'), daysInMonth('2028-02')]).toEqual([31, 30, 29]);
  });

  it('shifts calendar months across year boundaries', () => {
    expect(shiftMonth('2026-12', 0)).toBe('2026-12');
    expect(shiftMonth('2026-12', -1)).toBe('2026-11');
    expect(shiftMonth('2026-01', -1)).toBe('2025-12');
    expect(shiftMonth('2026-02', -14)).toBe('2024-12');
    expect(shiftMonth('2026-12', 1)).toBe('2027-01');
  });
});

describe('requested resources and persisted disk strip', () => {
  const GIB = 1024 ** 3;

  it('formats a sandbox\'s requested size', () => {
    expect(sandboxSizeLine({ cpuMillis: 1000, memoryMiB: 4096, diskGiB: 10 })).toBe('1 core · 4 GB · 10 GB disk');
    expect(sandboxSizeLine({ cpuMillis: 2000, memoryMiB: 8192, diskGiB: 20 })).toBe('2 cores · 8 GB · 20 GB disk');
    expect(sandboxSizeLine({ cpuMillis: 500, memoryMiB: 2048, diskGiB: 5 })).toBe('0.5 cores · 2 GB · 5 GB disk');
  });

  it('shows requested CPU and memory alongside disk used of volume size, turning amber at >= 90%', () => {
    expect(
      sandboxResourceStrip({ cpuMillis: 4000, memoryMiB: 16384, diskGiB: 40, diskUsedBytes: String(Math.round(18.6 * GIB)) }),
    ).toEqual({
      cpu: '4 cores',
      memory: '16 GB',
      disk: { detail: '18.6 / 40 GB', percent: 46, warn: false },
    });

    expect(
      sandboxResourceStrip({ cpuMillis: 2000, memoryMiB: 8192, diskGiB: 20, diskUsedBytes: String(Math.round(18.4 * GIB)) }),
    ).toEqual({
      cpu: '2 cores',
      memory: '8 GB',
      disk: { detail: '18.4 / 20 GB', percent: 92, warn: true },
    });
  });

  it('shows disk size alone before the sweep has measured usage', () => {
    expect(
      sandboxResourceStrip({ cpuMillis: 1000, memoryMiB: 4096, diskGiB: 10, diskUsedBytes: null }),
    ).toEqual({
      cpu: '1 core',
      memory: '4 GB',
      disk: { detail: '10 GB', percent: null, warn: false },
    });
  });
});

describe('a running sandbox: when its run started and how long it has left', () => {
  const runStartedAt = '2026-12-05T12:40:00.000Z';
  const hhmm = new Date(runStartedAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  const row = { state: 'RUNNING', runStartedAt, stopsAt: '2026-12-05T14:40:00.000Z' } as unknown as SandboxView;

  it('says its start before its time left', () => {
    expect(timeLine(row, Date.parse('2026-12-05T13:22:30.000Z'))).toBe(`started ${hhmm} · 1h 18m left`);
    expect(timeLine(row, Date.parse('2026-12-05T14:40:00.000Z'))).toBe(`started ${hhmm} · stops now`);
  });

  it('says only its time left from an apiserver that does not send its start', () => {
    const old = { ...row, runStartedAt: undefined } as unknown as SandboxView;
    expect(timeLine(old, Date.parse('2026-12-05T14:30:00.000Z'))).toBe('10m left');
    expect(timeLine(old, Date.parse('2026-12-05T14:40:00.000Z'))).toBe('Stops now');
  });
});

describe('a History row\'s strip: when it ran, and what it holds', () => {
  const at = (day: number, h: number, m: number) => new Date(2026, 11, day, h, m).toISOString();
  const now = Date.parse(at(17, 15, 0));
  const of = (state: string, more: Partial<SandboxView>) =>
    ({ state, createdAt: at(17, 11, 30), requestedAt: at(17, 14, 3), runStartedAt: null, stoppedAt: null,
      cpuMillis: 4000, memoryMiB: 16384, diskGiB: 40, diskUsedBytes: null, ...more }) as unknown as SandboxView;

  it('says when it started, or since when one starting was asked for', () => {
    expect(runWhen(of('RUNNING', { runStartedAt: at(17, 12, 40) }), now)).toEqual({ label: 'Started', value: '12:40' });
    expect(runWhen(of('STARTING', {}), now)).toEqual({ label: 'Since', value: '14:03' });
    expect(runWhen(of('WAKING', { runStartedAt: at(16, 9, 0) }), now)).toEqual({ label: 'Since', value: '14:03' });
  });

  it('says when its last run started, with the day when it was not today, whether it stopped or was deleted', () => {
    expect(runWhen(of('STOPPED', { runStartedAt: at(17, 9, 12), stoppedAt: at(17, 9, 59) }), now)).toEqual({ label: 'Started', value: '09:12' });
    expect(runWhen(of('STOPPED', { runStartedAt: at(16, 22, 40), stoppedAt: at(17, 1, 10) }), now)).toEqual({ label: 'Started', value: 'Dec 16, 22:40' });
    expect(runWhen(of('PURGED', { runStartedAt: new Date(2025, 9, 15, 10, 2).toISOString(), stoppedAt: new Date(2025, 9, 15, 10, 44).toISOString() }), now))
      .toEqual({ label: 'Started', value: 'Oct 15, 2025, 10:02' });
  });

  it('says when one that never ran was made', () => {
    expect(runWhen(of('FAILED', {}), now)).toEqual({ label: 'Made', value: '11:30' });
    expect(runWhen(of('CANCELLED', {}), now)).toEqual({ label: 'Made', value: '11:30' });
  });

  it('says nothing while it waits or stops, nor from an apiserver that does not send the times', () => {
    expect(runWhen(of('QUEUED', {}), now)).toBeNull();
    expect(runWhen(of('STOPPING', { runStartedAt: at(17, 12, 40) }), now)).toBeNull();
    expect(runWhen({ state: 'FAILED', createdAt: at(17, 11, 30) } as unknown as SandboxView, now)).toBeNull();
    expect(runWhen({ state: 'RUNNING', createdAt: at(17, 11, 30) } as unknown as SandboxView, now)).toBeNull();
  });

  it('holds its cores, memory and disk: used of size once measured, its size once deleted, none for Windows', () => {
    const measured = historyResources(of('STOPPED', { diskUsedBytes: String(6 * 1024 ** 3) }));
    expect([measured.cpu, measured.memory, measured.disk?.detail, measured.disk?.percent]).toEqual(['4 cores', '16 GB', '6 / 40 GB', 15]);
    expect(historyResources(of('PURGED', { diskUsedBytes: String(1024 ** 3) })).disk).toEqual({ detail: '40 GB', percent: null, warn: false });
    expect(historyResources(of('STOPPED', { kind: 'WINDOWS' })).disk).toBeNull();
  });

  it('leaves the start off the first line, which keeps the time left', () => {
    const running = of('RUNNING', { runStartedAt: at(17, 12, 40), stopsAt: at(17, 16, 17) });
    expect(timeLine(running, now, false)).toBe('1h 17m left');
    expect(timeLine(running, now)).toBe(`started 12:40 · 1h 17m left`);
  });
});

describe('a queued sandbox since S35 (docs/sandbox-design.md §16.8): since when, never until', () => {
  const queuedAt = '2026-12-05T14:02:00.000Z';
  const hhmm = new Date(queuedAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  const row = { state: 'QUEUED', queuePosition: 2, queuedAt } as unknown as AccountSandboxView;

  it('says what holds one that waits for no room, in the server’s words', () => {
    const message = 'Sandbox sbx-1 is held, and waits for no room: its plan includes too few core-hours.';
    const held = { ...row, queuePosition: null, hold: 'CORE_HOURS', message } as AccountSandboxView;
    expect([timeLine(held, Date.parse(queuedAt)), queuedLine(held)]).toEqual([message, message]);
  });

  it('says why its account’s plan holds one on the bill, and counts it apart from those waiting for room', () => {
    const held = (hold: AccountSandboxView['hold']) => queuedPlaceLine({ ...row, queuePosition: null, hold } as AccountSandboxView);
    expect(held('PLAN_NOT_STARTED')).toBe('Held: the plan has not started');
    expect(held('BALANCE_EMPTY')).toBe('Held: the balance is too low for extra usage');
    expect(held('RUNNING')).toBe('Held: the plan runs no more at once');
    expect(runningNowLine(0, 0, 0, undefined, 'en', 2)).toBe('Nothing running now · 2 held');
    expect(runningNowLine(1, 1, 1, undefined, 'en', 1)).toBe('1 running now · 1 core · adds 1 core-hour an hour · 1 waiting for room · 1 held');
  });

  it('says since when it waits in the panel and in All sandboxes, and no time it stops waiting', () => {
    expect(timeLine(row, Date.parse(queuedAt))).toBe(`Waiting for room · position 2 · since ${hhmm}`);
    expect(queuedLine(row)).toBe(`Queued: waiting for room since ${hhmm}`);
    // A server from before S35 still sends queueEndsAt: it is not shown.
    const old = { ...row, queueEndsAt: '2026-12-05T14:32:00.000Z' } as unknown as AccountSandboxView;
    expect(`${timeLine(old, Date.parse(queuedAt))} ${queuedLine(old)}`).not.toMatch(/until/);
  });

  it('counts hours where a wait took hours', () => {
    expect([waitLine(45_000), waitLine(12 * 60_000), waitLine(12 * 60_000 + 5_000), waitLine(2 * 3_600_000), waitLine(130 * 60_000 + 9_000)])
      .toEqual(['45 s', '12 min', '12 min 5 s', '2 h', '2 h 10 min']);
  });
});

describe('Android sandbox rows from the apiserver', () => {
  it('uses the Android profile and never promises disk retention for a discarded device', () => {
    const rows = androidPayloads.purged.account.items as AccountSandboxView[];
    const expired = rows.find((row) => row.stopReason === 'TTL')!;
    expect(machineLabel(expired)).toBe('Android · api36-phone');
    expect(accountDiskLine(expired)).toBeNull();
    expect(timeLine(expired, Date.parse(expired.purgedAt!))).toBeNull();
    expect(deletedLine(expired)).toMatch(/^Stopped: its time ran out · Device discarded on /);
    expect((androidPayloads.history as SandboxEventView[]).slice(-2).map(historyLine)).toEqual([
      'Stopped: its time ran out', 'Deleted',
    ]);
  });

  it('separates the stop behavior of Android and Linux when turning sandboxes off', () => {
    const copy = turnOffQuestion(2, 1).description;
    expect(copy).toContain('Android devices are discarded. Linux disks are kept for 30 days.');
  });
});

describe('Windows sandbox rows from the apiserver', () => {
  const all = [...windowsPayloads.runningAndQueued.all.items, ...windowsPayloads.resettingAndStopping.all.items] as AccountSandboxView[];
  const of = (state: string, stopReason: string | null = null) => all.find((row) => row.state === state && row.stopReason === stopReason)!;

  it('names the profile, with no image, disk or retention', () => {
    expect(new Set(all.map(machineLabel))).toEqual(new Set(['Windows · win11-dev']));
    for (const row of all) {
      expect(accountDiskLine(row)).toBeNull();
      expect(sandboxSizeLine(row)).toBe('2 cores · 8 GB');
      expect(billName({ ...row, purpose: null })).toMatch(/^Windows · win11-dev, made /);
    }
  });

  it('says each state: queued, running, resetting, stopping, and discarded with its stop reason', () => {
    expect(stateLine(of('QUEUED'))).toBe('Queued');
    expect(stateLine(of('RUNNING'))).toBe('Running');
    expect(stateLine(of('STOPPING'))).toBe('Resetting');
    expect(stateLine(of('STOPPING', 'AGENT'))).toBe('Stopping');
    expect(stateLine(of('PURGED', 'TTL'))).toBe('Stopped: its time ran out · Files deleted');
    expect(stateLine(of('PURGED', 'OWNER'))).toBe('Stopped: stopped by you · Files deleted');
    expect(stateLine({ ...of('PURGED', 'TTL'), stopReason: null })).toBe('Stopped · Files deleted');
    expect(deletedLine(of('PURGED', 'TTL'))).toMatch(/^Stopped: its time ran out · Files deleted on [A-Z][a-z]{2} \d+, \d{4}$/);
    expect(timeLine(of('PURGED', 'TTL'), Date.parse(of('PURGED', 'TTL').purgedAt!))).toBeNull();
  });

  it('says an Android reset is Resetting too (owner, 2026-12-09)', () => {
    const device = androidPayloads.running.session[0] as SandboxView;
    expect(stateLine({ ...device, state: 'STOPPING', stopReason: null })).toBe('Resetting');
    expect(stateLine({ ...device, state: 'STOPPING', stopReason: 'AGENT' })).toBe('Stopping');
  });

  it('separates Windows, Android and Linux when turning sandboxes off', () => {
    expect(turnOffQuestion(1, 0, 1).description).toBe(
      '1 sandbox will stop. Windows sandboxes are discarded with their files and installed programs. '
      + 'Agents cannot create a sandbox or wake a Linux sandbox until you turn this on again.',
    );
    expect(turnOffQuestion(3, 1, 1).description).toContain(
      'Android devices are discarded. Windows sandboxes are discarded with their files and installed programs. Linux disks are kept for 30 days.',
    );
  });
});

describe('macOS sandbox rows from the apiserver (docs/mocks/macos-sandbox)', () => {
  const all = [macosPayloads.runningAndQueued, macosPayloads.resettingAndStopping, macosPayloads.locked].flatMap((scene) => [...scene.active.items, ...scene.all.items]) as AccountSandboxView[];
  const of = (state: string, stopReason: string | null = null) => all.find((row) => row.state === state && row.stopReason === stopReason)!;

  it('names the profile, with no image, disk or retention', () => {
    expect(new Set(all.map(machineLabel))).toEqual(new Set(['macOS · macos26-dev']));
    for (const row of all) {
      expect(accountDiskLine(row)).toBeNull();
      expect(sandboxSizeLine(row)).toBe('4 cores · 6 GB');
      expect(historyResources(row).disk).toBeNull();
    }
  });

  it('says each state in the board\'s words', () => {
    expect(queuedPlaceLine(of('QUEUED'))).toBe('Queued · position 2');
    expect(stateLine(of('RUNNING'))).toBe('Running');
    expect(stateLine(of('STOPPING'))).toBe('Resetting');
    expect(stateLine(of('STOPPING', 'AGENT'))).toBe('Stopping');
    expect(stateLine(of('PURGED', 'TTL'))).toBe('Stopped: its time ran out · Files deleted');
    expect(stateLine(of('PURGED', 'OWNER'))).toBe('Stopped: stopped by you · Files deleted');
    expect(stateLine(of('PURGED'))).toBe('Stopped · Files deleted');
    expect(ephemeralStopCopy(of('RUNNING'))).toBe('Stopping this macOS sandbox deletes its files and installed programs.');
  });

  it('says why one failed without its codes, and leaves the other kinds\' failures as they were', () => {
    const failed = of('FAILED');
    expect(failed.failure).toMatch(/^STARTING: [A-Z_]+: /);
    expect(failureLine(failed)).toBe('Failed: The Mac that runs macOS sandboxes is locked. Unlock it, then create the sandbox again');
    expect(failureLine({ ...failed, kind: 'WINDOWS', failure: 'STARTING: BOOT_TIMEOUT: The guest did not answer.' })).toBe('Failed: BOOT_TIMEOUT: The guest did not answer');
  });

  it('joins Windows and macOS in one sentence when turning sandboxes off', () => {
    expect(turnOffQuestion(2, 0, 0, 2).description).toBe(
      '2 sandboxes will stop. macOS sandboxes are discarded with their files and installed programs. '
      + 'Agents cannot create a sandbox or wake a Linux sandbox until you turn this on again.',
    );
    expect(turnOffQuestion(4, 1, 1, 1).description).toContain(
      'Android devices are discarded. Windows and macOS sandboxes are discarded with their files and installed programs. Linux disks are kept for 30 days.',
    );
  });
});

describe('a Linux row from an apiserver before kinds', () => {
  it('reads as Linux: its image under that name, its disk, and Stopping for any stop', () => {
    const rows = (linuxPayloads.list as SandboxView[]).map(({ kind: _kind, profile: _profile, ...row }) => row as SandboxView);
    for (const row of rows) {
      expect(machineLabel(row)).toMatch(/^Linux · [a-z-]+(:[\d.]+)?$/);
      expect(accountDiskLine(row)).toMatch(/GB/);
      expect(stateLine({ ...row, state: 'STOPPING', stopReason: null })).toBe('Stopping');
    }
    const stopped = rows.find((row) => row.state === 'STOPPED')!;
    expect(timeLine(stopped, Date.parse(stopped.createdAt))).toMatch(/^Disk kept until /);
  });

  it('names no system for a kind this build does not know, rather than calling it Linux', () => {
    const row = { ...(linuxPayloads.list as SandboxView[])[0], kind: 'PLAN9' } as unknown as SandboxView;
    expect(machineLabel(row)).toBe('postgres:17');
  });
});
