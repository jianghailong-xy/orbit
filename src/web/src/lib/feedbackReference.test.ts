import { describe, expect, it } from 'vitest';
import { readFeedbackReference, withFeedbackReference } from './feedbackReference';

describe('a report on a message', () => {
  it.each(['Pasting does nothing', '[iOS] a \\ and ] in it'])('is read back as it was written: %s', (title) => {
    expect(readFeedbackReference(withFeedbackReference('Fix it.\n\nToday.', { id: 'f1', title }))).toEqual({ text: 'Fix it.\n\nToday.', id: 'f1', title });
    expect(readFeedbackReference(withFeedbackReference('', { id: 'f1', title }))).toEqual({ text: '', id: 'f1', title });
  });

  it('is not read out of the middle of a message', () => {
    expect(readFeedbackReference('See [x](orbit-feedback:f1) and fix it')).toBeNull();
    expect(readFeedbackReference('Fix it')).toBeNull();
  });
});
