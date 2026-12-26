import { describe, expect, it } from 'vitest';
import { englishTranslator } from './localeState';
import { inMemoryCopy, uploadFailureReason } from './uploadFailure';

const { t } = englishTranslator;

describe('inMemoryCopy', () => {
  it('keeps the bytes, name and type in a file of its own', async () => {
    const file = new File(['video'], 'clip.mp4', { type: 'video/mp4' });
    const copy = await inMemoryCopy(file, t);
    expect(copy).not.toBe(file);
    expect([copy.name, copy.type, await copy.text()]).toEqual(['clip.mp4', 'video/mp4', 'video']);
  });

  it('says so when the file cannot be read', async () => {
    const gone = { arrayBuffer: () => Promise.reject(new DOMException('gone', 'NotReadableError')) } as unknown as File;
    await expect(inMemoryCopy(gone, t)).rejects.toThrow("This file can't be read any more. Save a copy and attach that.");
  });
});

describe('uploadFailureReason', () => {
  it('says Orbit cannot be reached when fetch got no answer', () => {
    expect(uploadFailureReason(new TypeError('Failed to fetch'), t)).toBe(
      "Can't reach Orbit. Check your connection and try again.",
    );
  });

  it("keeps the server's own words", () => {
    expect(uploadFailureReason(new Error('empty file'), t)).toBe('empty file');
  });
});
