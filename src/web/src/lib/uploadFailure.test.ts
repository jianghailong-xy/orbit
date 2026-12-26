import { describe, expect, it } from 'vitest';
import { englishTranslator } from './localeState';
import { uploadFailureReason } from './uploadFailure';

const { t } = englishTranslator;
const readable = new File(['video'], 'clip.mp4', { type: 'video/mp4' });
/** What a browser hands back for a file that was moved, deleted or rewritten after it was picked. */
const gone = {
  slice: () => ({ arrayBuffer: () => Promise.reject(new DOMException('gone', 'NotReadableError')) }),
} as unknown as File;

describe('uploadFailureReason', () => {
  it('says the file cannot be read when fetch got no answer and the file is gone', async () => {
    expect(await uploadFailureReason(new TypeError('Failed to fetch'), gone, t)).toBe(
      "This file can't be read any more. Save a copy and attach that.",
    );
  });

  it('says Orbit cannot be reached when fetch got no answer and the file still reads', async () => {
    expect(await uploadFailureReason(new TypeError('Failed to fetch'), readable, t)).toBe(
      "Can't reach Orbit. Check your connection and try again.",
    );
  });

  it("keeps the server's own words", async () => {
    expect(await uploadFailureReason(new Error('empty file'), gone, t)).toBe('empty file');
  });
});
