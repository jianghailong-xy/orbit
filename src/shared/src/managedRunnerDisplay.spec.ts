import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
// Through the package's own entry: what the clients import is the thing under test.
import { messages } from './i18n/generated/zh-Hans';
import {
  createTranslator,
  MANAGED_RUNNER_COPY,
  MANAGED_RUNNER_COPY_KEYS,
  MANAGED_RUNNER_HOME,
  MANAGED_RUNNER_ROW_TONE,
  MANAGED_RUNNER_UNAVAILABLE,
  firstSessionProvider,
  managedSetupState,
  managedRunnerDisplay,
  managedRunnerNextTry,
  managedRunnerRow,
  managedRunnersOffered,
  type ManagedRunnerDisplay,
  type ManagedRunnerStatus,
} from './index';

/**
 * `managed-runner-states.fixture.json` is the server state the web and the native clients are both
 * rendered from (the apiserver proves every `status` in it is its own answer). This proves the
 * shared reading of it — the one the web renders, and the one OrbitKit mirrors — case by case.
 */
const fixture = JSON.parse(
  readFileSync(path.join(__dirname, 'managed-runner-states.fixture.json'), 'utf8'),
) as {
  copy: Record<string, string>;
  short: Record<string, string>;
  rowTone: Record<string, string>;
  entry: Record<string, string>;
  confirm: Record<string, string>;
  asleep: Record<string, string>;
  setup: Record<string, unknown> & { reposRoot: string };
  capabilities: { name: string; httpStatus: number; body: unknown; offered: boolean }[];
  states: { name: string; status: ManagedRunnerStatus; display: ManagedRunnerDisplay | null; setupState: string | null }[];
  newer: { name: string; status: ManagedRunnerStatus; display: null }[];
};

describe('managed-runner-states.fixture.json', () => {
  it('every state is displayed exactly as the fixture says', () => {
    expect(fixture.states.length).toBeGreaterThan(0);
    for (const { name, status, display } of fixture.states) {
      expect(managedRunnerDisplay(status), name).toEqual(display);
    }
  });

  it('holds the states the clients were asked to show, Retry on a failure the server allows it for', () => {
    const kinds = new Set(fixture.states.flatMap(({ display }) => (display ? [display.kind] : [])));
    for (const kind of ['preparing', 'waitingCapacity', 'available', 'sleeping', 'waking', 'failed', 'removed'] as const) {
      expect(kinds.has(kind), kind).toBe(true);
    }
    const failed = fixture.states.filter(({ display }) => display?.kind === 'failed');
    expect(failed.some(({ display }) => display!.retry)).toBe(true);
    expect(failed.some(({ display }) => !display!.retry)).toBe(true);
    for (const { status, display } of failed) expect(display!.retry).toBe(status.actions.canRetry);
  });

  it('shows any reason by its sentence, a code it has never heard of included', () => {
    const unknown = fixture.states.filter(({ status }) =>
      ['REASON_FROM_A_NEWER_SERVER', 'ACCOUNT_DISABLED'].includes(status.reason?.code ?? ''));
    expect(unknown.length).toBeGreaterThan(2);
    for (const { status, display } of unknown) expect(display?.detail).toBe(status.reason!.message);
  });

  it("shows no managed UI, and does not fail, for a newer server's state or contract", () => {
    expect(fixture.newer.length).toBeGreaterThan(0);
    for (const { name, status } of fixture.newer) expect(managedRunnerDisplay(status), name).toBeNull();
  });

  it('shows no managed UI for a status that says the switch is off', () => {
    const off = fixture.states.filter(({ status }) => !status.enabled);
    expect(off.length).toBeGreaterThan(0);
    for (const { display } of off) expect(display).toBeNull();
  });

  it('offers managed UI only for a switched-on capability of this contract', () => {
    for (const { name, httpStatus, body, offered } of fixture.capabilities) {
      // A refused read is no capability, whatever its body says.
      expect(managedRunnersOffered(httpStatus === 200 ? body : null), name).toBe(offered);
    }
    expect(fixture.capabilities.filter(({ offered }) => offered)).toHaveLength(1);
    expect(managedRunnersOffered(undefined)).toBe(false);
  });

  it('accepts work exactly where the server queues it, and a first session only where the server names what it starts on', () => {
    for (const { name, status, display } of fixture.states) {
      if (!display) continue;
      expect(display.startsNewSession, name).toBe(display.acceptsWork && !!status.firstSessionProvider);
      // FAILED takes work only with its slow retry scheduled, as the server's demand answers it coming back.
      const slowRetry = status.managementState === 'FAILED' && !!status.nextAttemptAt && status.reason?.retryable === true;
      if (['FAILED', 'FENCING', 'DELETING', 'DELETED', 'NOT_PROVISIONED'].includes(status.managementState)) {
        expect(display.acceptsWork, name).toBe(slowRetry && status.reason?.code !== MANAGED_RUNNER_UNAVAILABLE);
      }
      // Asleep, a runner the server offers no wake for takes no work: a disabled account's.
      if (['SLEEPING', 'DRAINING'].includes(status.managementState) && !status.actions.canWake) {
        expect(display.acceptsWork, name).toBe(false);
      }
    }
  });

  it('offers a first session before READY when the server names the owner\'s key, and reads an older server by initialProvider', () => {
    const waiting = fixture.states.filter(({ status }) => !status.initialProvider && status.firstSessionProvider);
    expect(waiting.map(({ status }) => status.managementState).sort()).toEqual(['STARTING', 'STARTING', 'WAITING_CAPACITY']);
    for (const { name, display } of waiting) expect(display?.startsNewSession, name).toBe(true);
    // A server from before `firstSessionProvider` sends no such field: the first session waits for READY, as it did.
    for (const { name, status, display } of fixture.states) {
      if (!display) continue;
      const { firstSessionProvider: _named, ...older } = status;
      expect(managedRunnerDisplay(older as ManagedRunnerStatus)?.startsNewSession, name).toBe(display.acceptsWork && !!status.initialProvider);
      expect(firstSessionProvider(older as ManagedRunnerStatus), name).toBe(status.initialProvider);
    }
  });

  it('has one set of action words: the copy the clients render is the copy in the fixture', () => {
    const { title: _title, detail: _detail, short, entry, confirm, asleep, setup, ...actions } = MANAGED_RUNNER_COPY;
    expect(fixture.copy).toEqual(actions);
    expect(fixture.short).toEqual(short);
    expect(fixture.rowTone).toEqual(MANAGED_RUNNER_ROW_TONE);
    expect(fixture.entry).toEqual(entry);
    expect(fixture.confirm).toEqual(confirm);
    expect(fixture.asleep).toEqual(asleep);
    const { home, ...setupCopy } = fixture.setup;
    expect(setupCopy).toEqual(setup);
    expect(home).toBe(MANAGED_RUNNER_HOME);
  });

  it("tells a setup card how to treat the managed runner: preparing or asleep while it isn't up, as any machine otherwise", () => {
    const seen = new Set<string | null>();
    for (const { name, status, setupState } of fixture.states) {
      expect(managedSetupState(status.runnerId, status), name).toBe(setupState);
      // Any other runner is never the managed one.
      expect(managedSetupState('another-runner', status), name).toBeNull();
      seen.add(setupState);
    }
    expect([...seen].sort()).toEqual(['asleep', 'preparing', null].sort());
  });

  it('gives every display kind but notOffered a short row label, and none reads Offline', () => {
    const kinds = Object.keys(MANAGED_RUNNER_COPY.title).filter((kind) => kind !== 'notOffered').sort();
    expect(Object.keys(MANAGED_RUNNER_COPY.short).sort()).toEqual(kinds);
    expect(Object.keys(MANAGED_RUNNER_ROW_TONE).sort()).toEqual(kinds);
    for (const label of Object.values(MANAGED_RUNNER_COPY.short)) expect(label).not.toMatch(/offline/i);
    expect(MANAGED_RUNNER_COPY.short.sleeping).toBe('Asleep');
    expect(MANAGED_RUNNER_ROW_TONE.sleeping).toBe('idle');
  });

  it("reads the managed runner's machine row by its state, and any other runner as before", () => {
    let asleep = 0;
    for (const { name, status, display } of fixture.states) {
      const runnerId = status.runnerId;
      // Not the managed runner, or no runner at all: shown by its heartbeat.
      expect(managedRunnerRow('another-runner', status), name).toBeNull();
      expect(managedRunnerRow(null, status), name).toBeNull();
      const row = managedRunnerRow(runnerId, status);
      if (!runnerId || !display || display.kind === 'notOffered') {
        expect(row, name).toBeNull();
        continue;
      }
      const kind = display.kind as keyof typeof MANAGED_RUNNER_COPY.short;
      const tone = MANAGED_RUNNER_ROW_TONE[kind];
      expect(row, name).toEqual({
        kind,
        label: fixture.short[kind],
        tone: tone === 'progress' && !display.moving ? 'idle' : tone,
        detail: kind === 'sleeping' && display.acceptsWork ? fixture.asleep.row : null,
        acceptsWork: display.acceptsWork,
        asleep: (kind === 'sleeping' || kind === 'stopping') && display.acceptsWork,
      });
      expect(row!.label, name).not.toMatch(/offline/i);
      if (kind === 'sleeping') {
        expect(row!.tone, name).toBe('idle');
        if (row!.asleep) asleep += 1;
      }
    }
    // A sleeping runner a message wakes is in the fixture, read as asleep and not as a fault.
    expect(asleep).toBeGreaterThan(0);
  });

  it('reads FAILED with its next automatic try as taking work, and FAILED without one as not', () => {
    const byName = (name: string) => fixture.states.find((state) => state.name === name)!;
    const scheduled = byName('failed: kept running out of memory, its slow retry scheduled');
    const due = byName('failed: kept filling its temporary storage, its slow retry due');
    const none = byName('failed: kept running out of memory');
    expect(scheduled.status.nextAttemptAt).toBeTruthy();
    expect(managedRunnerDisplay(scheduled.status)).toMatchObject({ kind: 'failed', acceptsWork: true, retry: true });
    expect(managedRunnerDisplay(due.status)).toMatchObject({ kind: 'failed', acceptsWork: true, retry: true });
    expect(none.status.nextAttemptAt).toBeNull();
    expect(managedRunnerDisplay(none.status)).toMatchObject({ kind: 'failed', acceptsWork: false });
    // Not a setup card's asleep or preparing: it failed.
    expect(managedSetupState(scheduled.status.runnerId, scheduled.status)).toBeNull();
    // A next try recorded on a reason that needs an operator is no slow retry.
    const operator = { ...scheduled.status, reason: { code: 'PVC_MISSING', message: 'x', retryable: false } };
    expect(managedRunnerDisplay(operator)!.acceptsWork).toBe(false);
  });

  it('gives the attempt and the next automatic try of a runner restarting or failed with one, and nothing otherwise', () => {
    const now = new Date(fixture.now);
    const byName = (name: string) => fixture.states.find((state) => state.name === name)!.status;
    expect(managedRunnerNextTry(byName('failed: kept running out of memory, its slow retry scheduled'), now))
      .toEqual({ attempt: 6, at: new Date('2026-10-09T08:30:00.000Z') });
    expect(managedRunnerNextTry(byName('failed: kept filling its temporary storage, its slow retry due'), now))
      .toEqual({ attempt: 7, at: null });
    expect(managedRunnerNextTry(byName('waking: restarting after it filled its temporary storage, its next try scheduled'), now))
      .toEqual({ attempt: 2, at: new Date('2026-10-09T08:00:20.000Z') });
    expect(managedRunnerNextTry(byName('failed: kept running out of memory'), now)).toBeNull();
    expect(managedRunnerNextTry(byName('sleeping'), now)).toBeNull();
    expect(managedRunnerNextTry(byName('preparing: provisioning, retrying a transient error'), now)).toBeNull();
  });
});

/** A data volume that could not be opened: restarting on it, and failed after it kept happening. */
describe.each(['POD_RESTARTING_VOLUME_FAILED', 'POD_VOLUME_FAILED'])('the next try of a runner stopped for %s', (code) => {
  const now = new Date('2026-10-09T08:00:00.000Z');
  const later = '2026-10-09T08:30:00.000Z';
  const base = fixture.states.find(({ name }) => name === 'failed: kept running out of memory, its slow retry scheduled')!.status;
  const stopped = (change: Partial<ManagedRunnerStatus>): ManagedRunnerStatus => ({
    ...base, attempt: 3, nextAttemptAt: later, reason: { code, message: 'x', retryable: true }, ...change,
  });

  it.each(['REQUESTED', 'WAITING_CAPACITY', 'FAILED'] as const)('is given while %s, and only with a next try recorded', (managementState) => {
    expect(managedRunnerNextTry(stopped({ managementState }), now)).toEqual({ attempt: 3, at: new Date(later) });
    // Its time has passed: due, with no time to show.
    expect(managedRunnerNextTry(stopped({ managementState }), new Date(later))).toEqual({ attempt: 3, at: null });
    expect(managedRunnerNextTry(stopped({ managementState, nextAttemptAt: null }), now)).toBeNull();
  });

  it('is given in no other state', () => {
    // A record, so that a state added to the contract has to be listed here.
    const given: Record<ManagedRunnerStatus['managementState'], boolean> = {
      REQUESTED: true, WAITING_CAPACITY: true, FAILED: true,
      NOT_PROVISIONED: false, PROVISIONING: false, STARTING: false, READY: false, DRAINING: false,
      SLEEPING: false, FENCING: false, DELETING: false, DELETED: false,
    };
    const states = Object.keys(given) as (keyof typeof given)[];
    expect(Object.fromEntries(states.map((managementState) => [
      managementState, managedRunnerNextTry(stopped({ managementState }), now) !== null,
    ]))).toEqual(given);
  });

  it('is given for a failure only when its reason is retryable', () => {
    const failed = (retryable: boolean) => stopped({ managementState: 'FAILED', reason: { code, message: 'x', retryable } });
    expect(managedRunnerNextTry(failed(true), now)).not.toBeNull();
    expect(managedRunnerNextTry(failed(false), now)).toBeNull();
  });
});

describe('a resize in the display', () => {
  const available = fixture.states.find(({ display }: { display: { kind: string } | null }) => display?.kind === 'available')!.status;
  it('says what a resize waits for while ready, and that it restarts while it drains', () => {
    const waiting = { ...available, resize: {
      size: { cpuMillis: 4000, memoryMiB: 8192 }, phase: 'waiting', runningSessions: 0, queuedSessions: 0, backgroundJobs: 2,
      message: 'Restarting at 4 cores / 8 GiB after 2 background jobs finish.',
    } };
    expect(managedRunnerDisplay(waiting)?.detail).toBe('Restarting at 4 cores / 8 GiB after 2 background jobs finish.');
    expect(managedRunnerDisplay(waiting)?.kind).toBe('available');
    const restarting = { ...waiting, managementState: 'DRAINING', desiredState: 'SLEEPING', resize: {
      ...waiting.resize, phase: 'restarting', backgroundJobs: 0, message: 'Restarting at 4 cores / 8 GiB.',
    } };
    expect(managedRunnerDisplay(restarting)?.detail).toBe('Restarting at 4 cores / 8 GiB.');
    // No resize: the state's own sentence.
    expect(managedRunnerDisplay(available)?.detail).toBe(MANAGED_RUNNER_COPY.detail.available);
  });
});

describe('in Chinese', () => {
  const zh = createTranslator('zh-Hans', messages).t;
  it('draws every state in the words of the catalog, and a server sentence as it was sent', () => {
    for (const { status, display } of fixture.states) {
      const drawn = managedRunnerDisplay(status, zh);
      expect(drawn?.kind).toBe(display?.kind);
      if (!drawn || !display) continue;
      expect(drawn.title, display.title).not.toBe(display.title);
      expect(drawn.title).toMatch(/\p{Script=Han}/u);
      // A detail the server sent is kept verbatim, whatever it says.
      if (drawn.detail !== status.reason?.message && display.detail === MANAGED_RUNNER_COPY.detail[drawn.kind]) expect(drawn.detail).toMatch(/\p{Script=Han}/u);
    }
    expect(zh(MANAGED_RUNNER_COPY_KEYS.entry.register)).not.toBe(MANAGED_RUNNER_COPY.entry.register);
  });
});
