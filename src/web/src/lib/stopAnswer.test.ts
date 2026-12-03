import { describe, expect, it } from 'vitest';
import { stopAnswered } from './stopAnswer';

describe('stopAnswered', () => {
  const ev = (seq: number, type: string) => ({ seq, type });
  it('is settled only by an interrupt, error or turn_end after the press', () => {
    expect(stopAnswered([ev(1, 'interrupt'), ev(2, 'assistant')], 2)).toBe(false);
    expect(stopAnswered([ev(3, 'tool_use'), ev(4, 'assistant')], 2)).toBe(false);
    expect(stopAnswered([ev(3, 'interrupt')], 2)).toBe(true);
    expect(stopAnswered([ev(3, 'error'), ev(4, 'assistant')], 2)).toBe(true);
    expect(stopAnswered([ev(3, 'turn_end')], 2)).toBe(true);
    expect(stopAnswered([], -1)).toBe(false);
  });
});
