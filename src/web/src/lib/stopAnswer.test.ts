import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, interruptSession } from '../api';
import { stopAnswer, stopSession } from './stopAnswer';

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  interruptSession: vi.fn(),
}));

describe('stopAnswer', () => {
  const ev = (seq: number, type: string) => ({ seq, type });
  it('reads nothing before the press as an answer', () => {
    expect(stopAnswer([ev(1, 'interrupt'), ev(2, 'turn_end')], 2)).toBeNull();
    expect(stopAnswer([ev(3, 'tool_use'), ev(4, 'assistant')], 2)).toBeNull();
    expect(stopAnswer([], -1)).toBeNull();
  });
  it("is answered by the engine's confirmation, and settled only by the turn's end or a failure", () => {
    expect(stopAnswer([ev(3, 'interrupt')], 2)).toBe('answered');
    expect(stopAnswer([ev(3, 'interrupt'), ev(4, 'result')], 2)).toBe('answered');
    expect(stopAnswer([ev(3, 'interrupt'), ev(4, 'turn_end')], 2)).toBe('settled');
    expect(stopAnswer([ev(3, 'error'), ev(4, 'assistant')], 2)).toBe('settled');
    expect(stopAnswer([ev(3, 'turn_end')], 2)).toBe('settled');
  });
});

describe('stopSession', () => {
  const interrupt = vi.mocked(interruptSession);
  const nextTurnStarting = () =>
    new ApiError('the next turn is already starting', 409, 'SESSION_NEXT_TURN_STARTING', {
      code: 'SESSION_NEXT_TURN_STARTING',
      retryAfterSeconds: 2,
    });
  afterEach(() => {
    interrupt.mockReset();
    vi.useRealTimers();
  });

  it('asks again, as the server says, when the stop met the next turn starting', async () => {
    vi.useFakeTimers();
    interrupt.mockRejectedValueOnce(nextTurnStarting()).mockResolvedValueOnce({ ok: true });
    const done = stopSession('s1', new AbortController().signal);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(interrupt).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await done;
    expect(interrupt).toHaveBeenCalledTimes(2);
    expect(interrupt).toHaveBeenLastCalledWith('s1', undefined, expect.objectContaining({ stopBackgroundWork: true }));
  });

  it('hands every other refusal to the caller at once', async () => {
    const refusal = new ApiError('the session is ending', 409, 'SESSION_ENDING');
    interrupt.mockRejectedValueOnce(refusal);
    await expect(stopSession('s1', new AbortController().signal)).rejects.toBe(refusal);
    expect(interrupt).toHaveBeenCalledTimes(1);
  });

  it('stops asking when the answer limit ends it, with the limit as the reason', async () => {
    vi.useFakeTimers();
    interrupt.mockRejectedValue(nextTurnStarting());
    const limit = new AbortController();
    const done = stopSession('s1', limit.signal);
    const reason = new Error('late');
    const settled = expect(done).rejects.toBe(reason);
    await vi.advanceTimersByTimeAsync(500);
    limit.abort(reason);
    await settled;
    expect(interrupt).toHaveBeenCalledTimes(1);
  });
});
