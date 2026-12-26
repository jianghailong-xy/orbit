import { describe, expect, it } from 'vitest';
import { createTranslator } from './i18n/generated/keys';
import { messages } from './i18n/generated/zh-Hans';
import { dispatchRefusalNextStep } from './source-refusal';
import { TASK_STATUS_REASON_COPY, taskFailureReason, taskStatusReasonText, type TaskStatusReason } from './taskStatusReason';

const said = (run: Parameters<typeof taskFailureReason>[0]): string | null => {
  const reason = taskFailureReason(run);
  return reason ? taskStatusReasonText(reason) : null;
};

describe('task status reason', () => {
  it('names the newest acceptance round that disagreed, with its code', () => {
    expect(said({ acceptanceRounds: [{ exitCode: 1, expectedExitCode: 0 }, { exitCode: 0, expectedExitCode: 0 }] }))
      .toBe('check exited 1');
    expect(said({ acceptanceRounds: [{ exitCode: null, expectedExitCode: 0 }] })).toBe('check exited -1');
  });

  it('reads the apiserver sentence when no round is listed', () => {
    expect(said({ error: 'acceptance command exited 2; expected 0' })).toBe('check exited 2');
  });

  it('names a lost runner, a budget, a stop and an interruption', () => {
    expect(said({ error: 'runner offline' })).toBe('runner lost');
    expect(said({ error: 'the run went over budget' })).toBe('over budget');
    expect(said({ endReason: 'cancelled' })).toBe('run stopped');
    expect(said({ lastTurnOutcome: 'CANCELLED' })).toBe('run stopped');
    expect(said({ lastTurnOutcome: 'INTERRUPTED' })).toBe('run interrupted');
  });

  it('falls back to "run failed" for an engine error, and says nothing without a cause', () => {
    expect(said({ error: 'engine crashed' })).toBe('run failed');
    expect(said({ lastTurnOutcome: 'FAILED' })).toBe('run failed');
    expect(said({ acceptanceRounds: [{ exitCode: 0, expectedExitCode: 0 }], lastTurnOutcome: 'ANSWERED' })).toBeNull();
    expect(said(null)).toBeNull();
  });

  it('says every cause in Chinese, reading the same English facts', () => {
    const zh = createTranslator('zh-Hans', messages).t;
    const reason = taskFailureReason({ error: 'acceptance command exited 2; expected 0' })!;
    expect(taskStatusReasonText(reason, zh)).toBe('检查退出码 2');
    for (const key of Object.keys(TASK_STATUS_REASON_COPY) as (keyof typeof TASK_STATUS_REASON_COPY)[]) {
      expect(taskStatusReasonText({ key, exitCode: 1 } as TaskStatusReason, zh)).toMatch(/\p{Script=Han}/u);
    }
  });

  it('gives the next step after a refused start in Chinese, and the same English to the server', () => {
    const zh = createTranslator('zh-Hans', messages).t;
    const refusal = { fixAction: 'SYNC_INTEGRATION_LINE', ref: 'refs/heads/project/x' };
    expect(dispatchRefusalNextStep(refusal)).toContain('its landed commit on the integration line project/x:');
    expect(dispatchRefusalNextStep(refusal, zh)).toContain('集成分支 project/x');
    expect(dispatchRefusalNextStep({ fixAction: 'FIX_REF', ref: null }, zh)).toBe(zh('projects.taskRefusalFixRefUnnamed'));
  });
});
