import { describe, expect, it } from 'vitest';
import { stopAnswer } from './stopAnswer';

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
