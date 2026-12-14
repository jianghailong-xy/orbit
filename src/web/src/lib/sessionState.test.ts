import { describe, expect, it } from 'vitest';
import {
  hasAuthoritativeLifecycleState,
  hasAuthoritativeRunState,
  isSessionBusy,
  isSessionLive,
  isSessionTerminal,
  sessionEndedBanner,
  sessionLifecycleLabel,
  sessionLifecycleStateOf,
  sessionHoldsRunnerSlot,
  sessionIsStarting,
  sessionRetryPending,
  sessionRunStateOf,
  sessionRunStatusOf,
  sessionStateOf,
  sessionActivityOf,
  sessionStateWord,
  isSessionWorking,
} from './sessionState';
import { waitingNoticeFor } from './runnerSlots';

describe('sessionRunStateOf', () => {
  it('treats runState as authoritative without letting lifecycle membership change the outcome', () => {
    const session = {
      runState: 'SUCCEEDED',
      lifecycleState: 'OPEN',
      sessionState: 'FAILED',
      runStatus: 'CANCELLED',
      completedAt: '2026-08-01T00:00:00Z',
    };

    expect(hasAuthoritativeRunState(session)).toBe(true);
    expect(sessionRunStateOf(session)).toBe('SUCCEEDED');
    expect(sessionLifecycleStateOf(session)).toBe('OPEN');
  });

  it('uses the legacy mixed sessionState only when both runState and raw status are absent', () => {
    expect(
      sessionRunStateOf({ sessionState: 'COMPLETED' }),
    ).toBe('SUCCEEDED');
    expect(
      sessionRunStateOf({
        sessionState: 'COMPLETED',
        runStatus: 'CANCELLED',
        endReason: 'completed',
      }),
    ).toBe('ENDED');
    expect(
      sessionRunStateOf({
        runState: 'ENDED',
        sessionState: 'COMPLETED',
        runStatus: 'SUCCEEDED',
      }),
    ).toBe('ENDED');
    expect(sessionStateOf({ runState: 'SUCCEEDED' })).toBe('COMPLETED');
  });

  it('prefers runStatus to the legacy status alias and normalizes casing', () => {
    const session = { runStatus: 'running', status: 'FAILED' };
    expect(sessionRunStatusOf(session)).toBe('RUNNING');
    expect(sessionRunStateOf(session)).toBe('RUNNING');
  });

  it('derives ordinary legacy runner statuses without consulting lifecycle timestamps', () => {
    expect(sessionRunStateOf({ status: 'PENDING' })).toBe('QUEUED');
    expect(sessionRunStateOf({ status: 'RUNNING' })).toBe('RUNNING');
    expect(sessionRunStateOf({ status: 'AWAITING_INPUT' })).toBe('AWAITING_INPUT');
    expect(sessionRunStateOf({ status: 'SUCCEEDED', completedAt: null })).toBe('SUCCEEDED');
    expect(sessionRunStateOf({ status: 'FAILED', completedAt: new Date() })).toBe('FAILED');
    expect(sessionRunStateOf({ status: 'future_state' })).toBe('ENDED');
  });

  it('collapses every ended run into one neutral terminal state', () => {
    for (const endReason of [
      undefined,
      'completed',
      'ended',
      'cancelled',
      'deleted',
      'task_cancelled',
      'task_done',
      // Retired PARKED-era reasons: no writer left, but stored rows still decode here.
      'idle',
      'orphaned',
      'future_reason',
    ]) {
      expect(sessionRunStateOf({ status: 'CANCELLED', endReason })).toBe('ENDED');
    }
  });

  it('keeps a bare INTERRUPTED live — a stopped turn is not a stopped session', () => {
    expect(sessionRunStateOf({ status: 'INTERRUPTED' })).toBe('INTERRUPTED');
    expect(sessionRunStateOf({ status: 'INTERRUPTED', endReason: 'ended' })).toBe('ENDED');
  });

  it('maps the legacy sessionState vocabulary onto the collapsed run states', () => {
    // Old payloads with no raw status still split CANCELLED/DORMANT; both mean "ended".
    expect(sessionRunStateOf({ sessionState: 'CANCELLED' })).toBe('ENDED');
    expect(sessionRunStateOf({ sessionState: 'DORMANT' })).toBe('ENDED');
    expect(sessionRunStateOf({ sessionState: 'COMPLETED' })).toBe('SUCCEEDED');
    expect(sessionRunStateOf({ sessionState: 'INTERRUPTED' })).toBe('INTERRUPTED');
  });

  it('ignores a runState an older client would not recognise, not the reverse', () => {
    // Forward compatibility both ways: an unknown value falls back to the raw pair.
    expect(sessionRunStateOf({ runState: 'DORMANT', status: 'CANCELLED', endReason: 'ended' })).toBe(
      'ENDED',
    );
  });
});

describe('sessionLifecycleStateOf', () => {
  it('prefers lifecycleState and falls back to canonical timestamps or list view', () => {
    const authoritative = {
      lifecycleState: 'OPEN',
      completedAt: '2026-08-01T00:00:00Z',
      deletedAt: '2026-08-02T00:00:00Z',
    };
    expect(hasAuthoritativeLifecycleState(authoritative)).toBe(true);
    expect(sessionLifecycleStateOf(authoritative)).toBe('OPEN');
    expect(sessionLifecycleStateOf({ deletedAt: new Date() })).toBe('TRASH');
    expect(sessionLifecycleStateOf({ completedAt: new Date() })).toBe('COMPLETED');
    expect(sessionLifecycleStateOf({}, { listView: 'completed' })).toBe('COMPLETED');
    expect(sessionLifecycleStateOf({}, { listView: 'trash' })).toBe('TRASH');
    expect(sessionLifecycleStateOf({})).toBe('OPEN');
  });

  it('normalizes legacy Archive payloads only at the compatibility boundary', () => {
    expect(
      sessionLifecycleStateOf({ lifecycleState: 'COMPLETED', filingState: 'ARCHIVED' }),
    ).toBe('COMPLETED');
    expect(sessionLifecycleStateOf({ filingState: 'ARCHIVED' })).toBe('COMPLETED');
    expect(sessionLifecycleStateOf({ archivedAt: new Date() })).toBe('COMPLETED');
    expect(sessionLifecycleStateOf({}, { legacyView: 'archived' })).toBe('COMPLETED');
    expect(hasAuthoritativeLifecycleState({ filingState: 'ARCHIVED' })).toBe(true);
  });

  it('labels lifecycle locations independently from the run outcome', () => {
    expect(sessionLifecycleLabel('OPEN')).toBe('Open');
    expect(sessionLifecycleLabel('COMPLETED')).toBe('Completed');
    expect(sessionLifecycleLabel('TRASH')).toBe('Trash');
    expect(
      [
        sessionRunStateOf({ runState: 'FAILED', lifecycleState: 'COMPLETED' }),
        sessionLifecycleStateOf({ runState: 'FAILED', lifecycleState: 'COMPLETED' }),
      ],
    ).toEqual(['FAILED', 'COMPLETED']);
  });
});

describe('session state predicates', () => {
  it('uses runState for liveness and busy state', () => {
    expect(isSessionLive({ runState: 'INTERRUPTED', lifecycleState: 'COMPLETED' })).toBe(true);
    expect(isSessionLive({ runState: 'ENDED', lifecycleState: 'OPEN' })).toBe(false);
    expect(isSessionTerminal({ runState: 'SUCCEEDED', lifecycleState: 'OPEN' })).toBe(true);
    expect(isSessionBusy({ runState: 'QUEUED', status: 'CANCELLED' })).toBe(true);
    expect(isSessionBusy({ runState: 'RUNNING', status: 'CANCELLED' })).toBe(true);
    expect(isSessionBusy({ runState: 'AWAITING_INPUT', status: 'RUNNING' })).toBe(false);
  });

  // The console releases its in-flight turn state on this split, so that a run which reached a
  // terminal status without ever completing a turn doesn't leave the composer queueing behind a
  // turn that will never end. QUEUED is the carve-out: nothing is running yet, but the next
  // message still has to queue behind the turn it is waiting for.
  it('counts only settled runs as terminal, keeping QUEUED and INTERRUPTED live', () => {
    for (const runState of ['FAILED', 'SUCCEEDED', 'ENDED']) {
      expect([runState, isSessionTerminal({ runState })]).toEqual([runState, true]);
    }
    for (const runState of ['QUEUED', 'RUNNING', 'AWAITING_INPUT', 'INTERRUPTED']) {
      expect([runState, isSessionTerminal({ runState })]).toEqual([runState, false]);
    }
  });

  it('uses raw runStatus for runner slot accounting', () => {
    expect(
      sessionHoldsRunnerSlot({ runState: 'SUCCEEDED', runStatus: 'RUNNING' }),
    ).toBe(true);
    expect(
      sessionHoldsRunnerSlot({ runState: 'RUNNING', runStatus: 'CANCELLED' }),
    ).toBe(false);
    expect(sessionHoldsRunnerSlot({ status: 'running' })).toBe(true);
  });
});

describe('sessionRetryPending', () => {
  const now = Date.parse('2026-08-14T12:00:00Z');
  const at = (offsetMs: number) => new Date(now + offsetMs).toISOString();

  it('holds a FAILED run open while the server still means to re-send it', () => {
    expect(sessionRetryPending({ runState: 'FAILED', retryAt: at(30_000) }, now)).toBe(true);
    // Armed for right now — what the reaper does for a runner that vanished mid-turn. The sweep
    // that fires it is seconds away, so this is the middle of a retry, not the end of one.
    expect(sessionRetryPending({ runState: 'FAILED', retryAt: at(0) }, now)).toBe(true);
    expect(sessionRetryPending({ runState: 'FAILED', retryAt: at(-30_000) }, now)).toBe(true);
  });

  it('falls back to the failure when nothing is armed, or nothing came for it', () => {
    expect(sessionRetryPending({ runState: 'FAILED', retryAt: null }, now)).toBe(false);
    expect(sessionRetryPending({ runState: 'FAILED' }, now)).toBe(false);
    expect(sessionRetryPending({ runState: 'FAILED', retryAt: 'not a date' }, now)).toBe(false);
    // Long past due with the row untouched: the single-replica sweeper never came, and saying
    // "Retrying" forever would be a worse lie than the one this rule exists to fix.
    expect(sessionRetryPending({ runState: 'FAILED', retryAt: at(-10 * 60_000) }, now)).toBe(false);
  });

  it('leaves every other run state alone', () => {
    // The quota case can park here instead. Nothing claims that session is over, and a window
    // that resets in four hours would read absurdly as "Retrying".
    expect(sessionRetryPending({ runState: 'AWAITING_INPUT', retryAt: at(4 * 3600_000) }, now)).toBe(
      false,
    );
    expect(sessionRetryPending({ runState: 'RUNNING', retryAt: at(30_000) }, now)).toBe(false);
  });
});

describe('sessionEndedBanner', () => {
  it('uses the run outcome while separately explaining a Completed resume', () => {
    expect(
      sessionEndedBanner(
        { runState: 'SUCCEEDED', lifecycleState: 'COMPLETED' },
        true,
        true,
      ),
    ).toBe('Session finished. Sending a message will resume this session in Open.');
    expect(
      sessionEndedBanner(
        { runState: 'ENDED', lifecycleState: 'OPEN', endReason: 'task_cancelled' },
        false,
        true,
      ),
    ).toBe('Session cancelled. Sending a message starts a new session.');
  });

  it('calls a filed session completed rather than cancelled', () => {
    expect(
      sessionEndedBanner(
        { runState: 'ENDED', lifecycleState: 'COMPLETED', endReason: 'completed' },
        true,
        true,
      ),
    ).toBe('Session completed. Sending a message will resume this session in Open.');
  });

  it('keeps the end reason as prose after the glyph stopped distinguishing it', () => {
    // The whole point of the collapse: one neutral state, but copy may still explain why.
    expect(
      sessionEndedBanner({ runState: 'ENDED', endReason: 'idle' }, false, false),
    ).toBe(
      'Session ended automatically after a long idle period. Runner offline — bring it online to resume.',
    );
    expect(
      sessionEndedBanner({ runState: 'ENDED', endReason: 'orphaned' }, false, true),
    ).toBe('The linked task is done, so the session ended. Sending a message starts a new session.');
    expect(
      sessionEndedBanner({ runState: 'ENDED', endReason: 'future_reason' }, false, true),
    ).toBe('Session ended. Sending a message starts a new session.');
  });

  it('never tells the reader to bring Orbit Cloud online', () => {
    // Orbit Cloud mid-wake with its environment unusable: the card above the composer reads "Waking", and takes no work.
    expect(
      sessionEndedBanner({ runState: 'ENDED', endReason: 'idle' }, false, false, null, true),
    ).toBe("Session ended automatically after a long idle period. Orbit Cloud can't take messages right now.");
    expect(
      sessionEndedBanner({ runState: 'ENDED', endReason: 'idle' }, false, true, null, true),
    ).toBe('Session ended automatically after a long idle period. Sending a message starts a new session.');
  });

  it('does not call a session failed while the server is about to re-send it', () => {
    const armed = new Date(Date.now() + 30_000).toISOString();
    expect(
      sessionEndedBanner({ runState: 'FAILED', error: 'API Error: 529', retryAt: armed }, true, true),
    ).toBe('Retrying automatically. Send a message to resume this session.');
    // Once the retries are spent the server clears retryAt, and the failure is the outcome.
    expect(
      sessionEndedBanner({ runState: 'FAILED', error: 'API Error: 529', retryAt: null }, true, true),
    ).toBe('Session failed. Send a message to resume this session.');
  });

  it('includes a server-provided resume blocker before explaining the fresh-session fallback', () => {
    expect(
      sessionEndedBanner(
        { runState: 'SUCCEEDED', lifecycleState: 'OPEN' },
        false,
        true,
        'The previous session context is no longer available.',
      ),
    ).toBe(
      'Session finished. The previous session context is no longer available. Sending a message starts a new session.',
    );
  });
});

describe('sessionIsStarting', () => {
  it('is the gap between holding a slot and the engine being up', () => {
    expect(sessionIsStarting({ runState: 'RUNNING', engineStartedAt: null })).toBe(true);
    expect(
      sessionIsStarting({ runState: 'RUNNING', engineStartedAt: '2026-08-24T00:00:00.000Z' }),
    ).toBe(false);
  });

  // The rolling-upgrade hazard, and the reason the check is strict. A control plane that never
  // sends the field would otherwise park every running session under a startup label forever —
  // a permanent lie in place of a five-second one.
  it('treats an absent field as "keep the old two-state behaviour"', () => {
    expect(sessionIsStarting({ runState: 'RUNNING' })).toBe(false);
  });

  // An unreachable runner's turn is running on its machine; the server just cannot hear it.
  it('is not said of a session whose runner is unreachable, and still is of a reachable one', () => {
    const unheard = { runState: 'RUNNING', engineStartedAt: null };
    expect(sessionIsStarting({ ...unheard, runnerUnreachable: true })).toBe(false);
    expect(waitingNoticeFor({ ...unheard, runnerUnreachable: true })).toBeNull();
    expect(sessionIsStarting({ ...unheard, runnerUnreachable: false })).toBe(true);
    expect(waitingNoticeFor({ ...unheard, runnerUnreachable: false })?.kind).toBe('starting');
  });

  // Starting is a refinement of RUNNING, not a state of its own: a queued session has no engine
  // to be starting, and a parked one already had its handshake.
  it('is only ever true of a RUNNING session', () => {
    expect(sessionIsStarting({ runState: 'QUEUED', engineStartedAt: null })).toBe(false);
    expect(sessionIsStarting({ runState: 'AWAITING_INPUT', engineStartedAt: null })).toBe(false);
    expect(sessionIsStarting({ runState: 'ENDED', engineStartedAt: null })).toBe(false);
  });
});

describe('a parked session still working (activity)', () => {
  const parked = { runState: 'AWAITING_INPUT', lifecycleState: 'OPEN' };

  it('reads activity only off a parked session, and only a known value', () => {
    expect(sessionActivityOf({ ...parked, activity: 'BACKGROUND_JOB' })).toBe('BACKGROUND_JOB');
    expect(sessionActivityOf({ ...parked, activity: 'SOMETHING_NEW' })).toBeNull();
    expect(sessionActivityOf({ ...parked })).toBeNull();
    expect(sessionActivityOf({ runState: 'RUNNING', activity: 'TURN' })).toBeNull();
  });

  it('says what it is doing instead of asking for a reply', () => {
    expect(sessionStateWord({ ...parked, activity: 'TURN' })).toBe('Running');
    expect(sessionStateWord({ ...parked, activity: 'BACKGROUND_JOB' })).toBe('Running in background');
    expect(sessionStateWord({ ...parked, activity: 'WAITING' })).toBe('Waiting to resume');
    expect(sessionStateWord({ ...parked, activity: null })).toBe('Awaiting reply');
    expect(sessionStateWord({ ...parked, activity: null }, { canReply: false })).toBe('Waiting for owner');
    expect(sessionStateWord({ runState: 'AWAITING_INPUT', lifecycleState: 'COMPLETED', activity: 'TURN' })).toBe('Completed');
  });

  it('counts a self-driven turn as working, and nothing else it is parked on', () => {
    expect(isSessionWorking({ ...parked, activity: 'TURN' })).toBe(true);
    expect(isSessionWorking({ ...parked, activity: 'BACKGROUND_JOB' })).toBe(false);
    expect(isSessionWorking({ runState: 'RUNNING' })).toBe(true);
  });
});
