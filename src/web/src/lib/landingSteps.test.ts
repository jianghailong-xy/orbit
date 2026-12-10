import { describe, expect, it } from 'vitest';
import type { IntegrationTimelineEntry } from '@orbit/shared';
import { landingSteps } from './landingSteps';

let seq = 0;
const line = (kind: IntegrationTimelineEntry['kind'], text: string, extra: Partial<IntegrationTimelineEntry> = {}): IntegrationTimelineEntry => {
  seq += 1;
  return {
    id: `e${seq}`, seq, kind, at: `2026-11-10T15:${String(20 + seq).padStart(2, '0')}:00.000Z`, claim: 1, round: 1,
    check: null, phase: null, step: null, actor: null, reason: null, data: null, text, ...extra,
  };
};
const merge = { name: 'MERGE_CHECK' as const, index: 1 };

describe('landingSteps', () => {
  it('gathers a landed task’s fifteen lines into Queue, Claim, Sync, Merge check and Push', () => {
    // The owner's 2026-11-11 screenshot, line for line.
    const entries = [
      line('ENQUEUED', 'Task marked done · queued to land on project/p1'),
      line('CLAIMED', 'Claimed by runner workstation-gpu · claim 1'),
      line('STEP', "Waiting for this runner's repository lock"),
      line('ROUND', 'Round 1 of 3'),
      line('STEP', 'Fetching the repository', { phase: 'FETCH' }),
      line('STEP', 'Syncing main into project/p1', { phase: 'MAIN_SYNC' }),
      line('STEP', 'Rebasing onto project/p1', { phase: 'REBASE' }),
      line('STEP', 'Running the checks', { phase: 'CHECK' }),
      line('STEP', 'Preparing the combined tree', { phase: 'MERGE' }),
      line('CHECK_STARTED', 'Merge check started · claim 1 · workstation-gpu', { check: merge }),
      line('STEP', 'Running the checks', { phase: 'CHECK' }),
      line('STEP', 'Reported starting the push to project/p1', { phase: 'PUSH' }),
      line('STEP', 'Verifying the merged tree', { phase: 'VERIFY' }),
      line('CHECK_FINISHED', 'Merge check passed · 0m 16s', { check: merge, data: { exitCode: 0, expectedExitCode: 0 } }),
      line('RESULT', 'Landed on project/p1 · 9afb7d1', { data: { state: 'LANDED' } }),
    ];
    const steps = landingSteps(entries, 'LAND_TASK');
    expect(steps.map((step) => [step.name, step.summary.text, step.entries.length])).toEqual([
      ['Queue', 'Task marked done · queued to land on project/p1', 1],
      ['Claim', 'Claimed by runner workstation-gpu · claim 1', 2],
      ['Sync', 'Preparing the combined tree', 6],
      ['Merge check', 'Merge check passed · 0m 16s', 3],
      ['Push', 'Landed on project/p1 · 9afb7d1', 3],
    ]);
    // Every line is kept, each once.
    expect(steps.flatMap((step) => step.entries.map(({ index }) => index)).sort((a, b) => a - b))
      .toEqual(entries.map((_, index) => index));
    // A step's time is its newest line's.
    expect(steps[4].at).toBe(entries[14].at);
  });

  it('leaves what queued an attempt to its trigger: the steps start at Claim, and a stop while queued stays a step', () => {
    const queued = [
      line('RETRY', 'Rerun by the coordinator · the baseline was repaired', { claim: 0 }),
      line('ENQUEUED', 'Queued again to land on project/p1', { claim: 0 }),
      line('CLAIMED', 'Claimed by runner workstation-gpu · claim 1'),
      line('RESULT', 'Landed on project/p1 · 9afb7d1', { data: { state: 'LANDED' } }),
    ];
    expect(landingSteps(queued, 'LAND_TASK', true).map((step) => step.name)).toEqual(['Claim', 'Push']);
    // Without a trigger (an older server) the Queue step still says it.
    expect(landingSteps(queued, 'LAND_TASK').map((step) => step.name)).toEqual(['Queue', 'Claim', 'Push']);
    const merged = [
      line('CONFIRMATION', 'Confirmed by Orbit', { claim: 0 }),
      line('AUTOMATIC_ATTEMPT', 'Merge 1 of 3 · if main moves again, it asks the owner', { claim: 0 }),
      line('ENQUEUED', 'Merging into main on its own', { claim: 0 }),
      line('CLAIMED', 'Claimed by runner workstation-gpu · claim 1'),
    ];
    expect(landingSteps(merged, 'LAND_PROMOTION', true).map((step) => step.name)).toEqual(['Claim']);
    const stopped = [
      line('ENQUEUED', 'Task marked done · queued to land on project/p1', { claim: 0 }),
      line('STOP_REQUESTED', 'Stopped by the owner before it ran', { claim: 0 }),
    ];
    expect(landingSteps(stopped, 'LAND_TASK', true).map((step) => [step.name, step.summary.text]))
      .toEqual([['Queue', 'Stopped by the owner before it ran']]);
  });

  it('keeps a failed check’s result in its check, so no Push row says a push failed', () => {
    const steps = landingSteps([
      line('ENQUEUED', 'Task marked done'),
      line('CLAIMED', 'Claimed by runner wikova · claim 1'),
      line('CHECK_STARTED', 'Merge check started', { check: merge }),
      line('CHECK_FINISHED', 'Merge check failed · exit 1 after 3m 52s', { check: merge, data: { exitCode: 1, expectedExitCode: 0 } }),
      line('RESULT', 'Check failed · nothing was pushed', { data: { state: 'CHECK_FAILED' } }),
    ], 'LAND_TASK');
    expect(steps.map((step) => step.name)).toEqual(['Queue', 'Claim', 'Merge check']);
    expect(steps[2].summary.text).toBe('Check failed · nothing was pushed');
  });

  it('says how a failed check ended, not the hand-off after it, and draws no step for a check that never ran', () => {
    // The owner's 2026-11-11 screenshot: task acceptance failed, the coordinator was asked, and the merge check never started.
    const acceptance = { name: 'TASK_ACCEPTANCE' as const, index: 1 };
    const steps = landingSteps([
      line('ENQUEUED', 'Task marked done'),
      line('CLAIMED', 'Claimed by runner workstation-gpu · claim 1'),
      line('STEP', 'Rebasing onto project/p1', { phase: 'REBASE' }),
      line('STEP', 'Running the checks', { phase: 'CHECK' }),
      line('STEP', 'Preparing the combined tree', { phase: 'CHECK' }),
      line('CHECK_STARTED', 'Task acceptance started', { check: acceptance }),
      line('CHECK_FINISHED', 'Task acceptance failed · exit 1', { check: acceptance, data: { exitCode: 1, expectedExitCode: 0 } }),
      line('HANDED_TO', 'Asked the coordinator to fix it'),
    ], 'LAND_TASK');
    expect(steps.map((step) => [step.name, step.summary.text])).toEqual([
      ['Queue', 'Task marked done'],
      ['Claim', 'Claimed by runner workstation-gpu · claim 1'],
      ['Sync', 'Preparing the combined tree'],
      ['Task acceptance', 'Task acceptance failed · exit 1'],
    ]);
  });

  it('names a merge round’s last step Merge, and a check round’s Result', () => {
    const ready = line('RESULT', 'Ready to merge into main', { data: { state: 'READY' } });
    expect(landingSteps([ready], 'CHECK_PROMOTION').map((step) => step.name)).toEqual(['Result']);
    const merged = line('RESULT', 'Merged into main · 8958893', { data: { state: 'LANDED' } });
    expect(landingSteps([merged], 'LAND_PROMOTION').map((step) => step.name)).toEqual(['Merge']);
  });

  it('gives task acceptance and the merge check a step each', () => {
    const acceptance = { name: 'TASK_ACCEPTANCE' as const, index: 1 };
    const steps = landingSteps([
      line('CHECK_STARTED', 'Task acceptance started', { check: acceptance }),
      line('CHECK_FINISHED', 'Task acceptance passed · 1m 02s', { check: acceptance }),
      line('CHECK_STARTED', 'Merge check started', { check: merge }),
    ], 'LAND_TASK');
    expect(steps.map((step) => step.name)).toEqual(['Task acceptance', 'Merge check']);
  });
});

it.each([
  ['Landing check passed · 14m', { exitCode: 0, expectedExitCode: 0 }],
  ['Landing check failed · exit 1 · 14m', { exitCode: 1, expectedExitCode: 0 }],
  ['Landing check skipped · only exempt paths changed', { skipped: 'PATHS_EXEMPT' }],
])('keeps the landing verdict separate from baseline attribution: %s', (text, data) => {
  const entries = [line('CHECK_FINISHED', text, { check: { name: 'LANDING_CHECK', index: 1 }, data }),
    line('CHECK_FINISHED', 'Checked the project branch with main, without this task · also fails', {
      check: { name: 'LANDING_CHECK', index: 2 }, data: { scope: 'BASELINE', exitCode: 1, expectedExitCode: 0 },
    })];
  expect(landingSteps(entries, 'LAND_TASK').map((step) => [step.key, step.summary.text])).toEqual([
    ['check:LANDING_CHECK', text], ['check:BASELINE', entries[1]!.text],
  ]);
});

it('groups Agent-First Landing candidate sections (PREPARE_CANDIDATE, LANDING_STEP_SHELL, LAND_CANDIDATE)', () => {
  const prep = landingSteps([
    line('CLAIMED', 'Claimed by runner ws-1 · claim 1'),
    line('STEP', 'Fetching the repository', { phase: 'FETCH' }),
    line('RESULT', 'Ready to merge into main', { data: { state: 'READY' } }),
  ], 'PREPARE_CANDIDATE', true);
  expect(prep.map((step) => [step.name, step.summary.text])).toEqual([
    ['Claim', 'Claimed by runner ws-1 · claim 1'],
    ['Sync', 'Fetching the repository'],
    ['Result', 'Ready to merge into main'],
  ]);

  const shell = landingSteps([
    line('CLAIMED', 'Claimed by runner ws-1 · claim 1'),
    line('CHECK_STARTED', 'Landing check started', { check: { name: 'LANDING_CHECK', index: 1 } }),
    line('CHECK_FINISHED', 'Landing check passed · 0m 10s', {
      check: { name: 'LANDING_CHECK', index: 1 },
      data: { exitCode: 0, expectedExitCode: 0, timedOut: false },
    }),
    line('RESULT', 'Ready to merge into main', { data: { state: 'READY' } }),
  ], 'LANDING_STEP_SHELL', true);
  expect(shell.map((step) => [step.name, step.summary.text])).toEqual([
    ['Claim', 'Claimed by runner ws-1 · claim 1'],
    ['Landing check', 'Landing check passed · 0m 10s'],
    ['Result', 'Ready to merge into main'],
  ]);

  const land = landingSteps([
    line('CLAIMED', 'Claimed by runner ws-1 · claim 1'),
    line('STEP', 'Reported starting the push to main', { phase: 'PUSH' }),
    line('RESULT', 'Landed on main · 8958893', { data: { state: 'LANDED' } }),
  ], 'LAND_CANDIDATE', true);
  expect(land.map((step) => [step.name, step.summary.text])).toEqual([
    ['Claim', 'Claimed by runner ws-1 · claim 1'],
    ['Result', 'Landed on main · 8958893'],
  ]);
});
