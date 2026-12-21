import { describe, expect, it } from 'vitest';
import {
  capacityHeldMessageText,
  capacityHeldPop,
  capacityHeldTag,
  capacityHeldTitle,
  capacityHeldWaited,
  heldByFullRunner,
  isCapacityHeld,
  waitingChipHint,
  waitingChipLines,
  waitingChipText,
  waitingMarkHint,
  waitingTotal,
  type CapacityGate,
} from './queuedCapacity';

/** Board queued-card-runner-full ③: HPC on 11-15, 10 turns and 6 slots held by bg_run jobs, of 16. */
const hpc: CapacityGate = {
  queuedReason: 'runner_at_capacity',
  queuedActive: 16,
  queuedLimit: 16,
  queuedHeldByJobs: 6,
  lastTurnAt: '2026-11-14T17:14:54.436Z',
};

describe('a queued message a full runner, run or batch holds', () => {
  it('is held by the three capacity gates and no other', () => {
    expect(isCapacityHeld(hpc)).toBe(true);
    expect(isCapacityHeld({ queuedReason: 'tree_at_capacity' })).toBe(true);
    expect(isCapacityHeld({ queuedReason: 'batch_at_capacity' })).toBe(true);
    for (const queuedReason of ['runner_updating', 'runner_offline', 'worktree_op_pending', null, undefined]) {
      expect(isCapacityHeld({ queuedReason })).toBe(false);
    }
    expect(isCapacityHeld(null)).toBe(false);
  });

  it('names what is full in its tag and title', () => {
    expect([capacityHeldTag(hpc), capacityHeldTitle(hpc)]).toEqual(['runner full', 'Runner full']);
    const run = { queuedReason: 'tree_at_capacity' };
    expect([capacityHeldTag(run), capacityHeldTitle(run)]).toEqual(['run full', 'Run full']);
    const batch = { queuedReason: 'batch_at_capacity' };
    expect([capacityHeldTag(batch), capacityHeldTitle(batch)]).toEqual(['batch full', 'Batch full']);
  });

  it('counts turns and slots held by background jobs apart (board ③)', () => {
    expect(capacityHeldMessageText(hpc, 'HPC')).toBe(
      'HPC is using all 16 slots: 10 sessions are running a turn and 6 hold a slot with a background job. This message is sent as soon as one frees up.',
    );
    expect(capacityHeldMessageText({ ...hpc, queuedActive: 2, queuedLimit: 2, queuedHeldByJobs: 1 }, 'HPC')).toBe(
      'HPC is using all 2 slots: 1 session is running a turn and 1 holds a slot with a background job. This message is sent as soon as one frees up.',
    );
    // Over the limit after a Run now, the headline counts the sessions (docs/mocks/queued-run-now ③).
    expect(capacityHeldMessageText({ ...hpc, queuedActive: 18 }, 'HPC')).toBe(
      'HPC is running 18 of 16 sessions: 12 sessions are running a turn and 6 hold a slot with a background job. This message is sent as soon as one frees up.',
    );
  });

  it('counts turns alone where no job holds a slot, or from a runner too old to say (board ⑤)', () => {
    expect(capacityHeldMessageText({ ...hpc, queuedHeldByJobs: 0 }, 'HPC')).toBe(
      'HPC is running 16 of 16 sessions. This message is sent as soon as one finishes.',
    );
    expect(capacityHeldMessageText({ ...hpc, queuedHeldByJobs: undefined }, '  ')).toBe(
      'The runner is running 16 of 16 sessions. This message is sent as soon as one finishes.',
    );
    expect(capacityHeldMessageText({ queuedReason: 'runner_at_capacity' }, 'HPC')).toBe(
      'HPC is using all its slots. This message is sent as soon as one frees up.',
    );
  });

  it('says a run or a batch is full in its own words', () => {
    expect(capacityHeldMessageText({ queuedReason: 'tree_at_capacity', queuedActive: 13, queuedLimit: 13 }, 'HPC')).toBe(
      'This run is already using all its slots (13/13). This message is sent as soon as one of its sessions finishes.',
    );
    expect(capacityHeldMessageText({ queuedReason: 'batch_at_capacity', queuedActive: 4, queuedLimit: 4 })).toBe(
      'This batch is running its maximum (4/4). This message is sent as soon as one of its sessions finishes.',
    );
  });

  // docs/mocks/runner-full-popover ④, the owner's pick: the count, a meter with its legend, when it is sent.
  it('lays the popover out as a headline, a slot meter with its legend and when it is sent', () => {
    expect(capacityHeldPop({ ...hpc, queuedActive: 12, queuedLimit: 12, queuedHeldByJobs: 4 }, 'HPC')).toEqual({
      headline: 'HPC is using all 12 slots',
      meter: { turns: 8, jobs: 4, limit: 12 },
      legend: ['8 running a turn', '4 background jobs'],
      when: 'Sent as soon as one frees up.',
    });
    expect(capacityHeldPop({ ...hpc, queuedActive: 2, queuedLimit: 2, queuedHeldByJobs: 1 }, 'HPC')).toEqual({
      headline: 'HPC is using all 2 slots',
      meter: { turns: 1, jobs: 1, limit: 2 },
      legend: ['1 running a turn', '1 background job'],
      when: 'Sent as soon as one frees up.',
    });
    // No job holds a slot: one colour, no legend; the headline counts the sessions.
    expect(capacityHeldPop({ ...hpc, queuedHeldByJobs: 0 }, 'Mr. X')).toEqual({
      headline: 'Mr. X is running 16 of 16 sessions',
      meter: { turns: 16, jobs: 0, limit: 16 },
      legend: [],
      when: 'Sent as soon as one finishes.',
    });
    // Over the limit after a Run now: the meter carries the extra turn past the limit.
    expect(capacityHeldPop({ ...hpc, queuedActive: 17, queuedHeldByJobs: 0 }, 'HPC')).toEqual({
      headline: 'HPC is running 17 of 16 sessions',
      meter: { turns: 17, jobs: 0, limit: 16 },
      legend: [],
      when: 'Sent as soon as one finishes.',
    });
    // Over the limit while jobs hold slots: the count leads, the legend still splits turns from jobs.
    expect(capacityHeldPop({ ...hpc, queuedActive: 18 }, 'HPC')).toEqual({
      headline: 'HPC is running 18 of 16 sessions',
      meter: { turns: 12, jobs: 6, limit: 16 },
      legend: ['12 running a turn', '6 background jobs'],
      when: 'Sent as soon as one frees up.',
    });
    // No counts from the server: no meter.
    expect(capacityHeldPop({ queuedReason: 'runner_at_capacity' }, 'HPC')).toEqual({
      headline: 'HPC is using all its slots',
      meter: null,
      legend: [],
      when: 'Sent as soon as one frees up.',
    });
    expect(capacityHeldPop({ queuedReason: 'tree_at_capacity', queuedActive: 3, queuedLimit: 3, queuedHeldByJobs: 2 }, 'HPC')).toEqual({
      headline: 'This run is already using all its slots (3/3)',
      meter: { turns: 3, jobs: 0, limit: 3 },
      legend: [],
      when: 'Sent as soon as one of its sessions finishes.',
    });
    // SubAgents queued ahead in FIFO on a full runner appear in the popover legend.
    expect(capacityHeldPop({ ...hpc, queuedActive: 2, queuedLimit: 2, queuedHeldByJobs: 0, queuedSubagents: 2 }, 'orbit-ws05')).toEqual({
      headline: 'orbit-ws05 is running 2 of 2 sessions',
      meter: { turns: 2, jobs: 0, limit: 2 },
      legend: ['2 agents waiting ahead in FIFO'],
      when: 'Sent as soon as one finishes.',
    });
  });

  it('counts the wait from when the session went PENDING', () => {
    const at = Date.parse(hpc.lastTurnAt!);
    expect(capacityHeldWaited(hpc, at + 15 * 60_000 + 30_000)).toBe('Waiting 15 min');
    expect(capacityHeldWaited(hpc, at + 20_000)).toBe('Waiting less than a minute');
    expect(capacityHeldWaited(hpc, at + 75 * 60_000)).toBe('Waiting 1 h 15 min');
    expect(capacityHeldWaited({ ...hpc, lastTurnAt: null }, at)).toBeNull();
    expect(capacityHeldWaited(hpc, at - 1)).toBeNull();
  });
});

describe('the waiting clock and chip (board queue-on-folder-and-workspace)', () => {
  it('counts only a full runner: a run or batch limit is the project\'s to show', () => {
    expect(heldByFullRunner({ queuedReason: 'runner_at_capacity' })).toBe(true);
    expect(heldByFullRunner({ queuedReason: 'tree_at_capacity' })).toBe(false);
    expect(heldByFullRunner({ queuedReason: 'batch_at_capacity' })).toBe(false);
    expect(heldByFullRunner(null)).toBe(false);
  });

  it('says how many wait and which machine is full', () => {
    expect(waitingMarkHint(2, 'orbit-ws01')).toBe('2 sessions waiting for a free slot · orbit-ws01 is full');
    expect(waitingMarkHint(1, ' ')).toBe('1 session waiting for a free slot');
    expect(waitingChipText(2)).toBe('2 waiting');
  });
});

describe('the list header chip counts every row drawn with the waiting clock', () => {
  // The owner's screenshot: one row held by a full runner, one plain Queued, one parked on a sandbox waiting for room.
  const tally = { queued: 2, capacityHeld: 1, sandboxQueued: 1 };

  it('adds queued turns of any reason to the sandboxes waiting for room', () => {
    expect(waitingTotal(tally)).toBe(3);
    expect(waitingTotal({ queued: 0, capacityHeld: 0, sandboxQueued: 0 })).toBe(0);
  });

  it('says one line a reason, leaving out a reason with none', () => {
    expect(waitingChipLines(tally)).toEqual(['1 waiting for a free slot', '1 queued', '1 sandbox waiting for room']);
    expect(waitingChipLines({ queued: 2, capacityHeld: 0, sandboxQueued: 0 })).toEqual(['2 queued']);
    expect(waitingChipHint(tally)).toBe('3 sessions waiting: 1 waiting for a free slot, 1 queued, 1 sandbox waiting for room');
  });
});
