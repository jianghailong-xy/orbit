// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearStoredSessionDraft,
  formatSessionDraftPreview,
  loadStoredSessionDrafts,
  saveStoredSessionDraft,
  syncSessionDraftMap,
} from './composerDrafts';

describe('composerDrafts', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('ignores empty or whitespace-only drafts with no attachments', () => {
    expect(formatSessionDraftPreview('')).toBeNull();
    expect(formatSessionDraftPreview('   \n\t  ')).toBeNull();
    expect(formatSessionDraftPreview(undefined, [])).toBeNull();
  });

  it('flattens multiline text drafts into a single line', () => {
    expect(formatSessionDraftPreview('  Merge into main\n  to   upgrade  ')).toEqual({
      text: 'Merge into main to upgrade',
      attachmentOnly: false,
      hint: 'Draft: Merge into main to upgrade',
    });
  });

  it('prefers text over attachment count when both are present', () => {
    expect(
      formatSessionDraftPreview('Look at this', [{ mime: 'image/png' }]),
    ).toEqual({
      text: 'Look at this',
      attachmentOnly: false,
      hint: 'Draft: Look at this',
    });
  });

  it('formats image-only, file-only, and mixed attachment-only drafts', () => {
    expect(formatSessionDraftPreview('', [{ mime: 'image/jpeg' }])).toEqual({
      text: '1 image',
      attachmentOnly: true,
      hint: 'Draft: 1 image',
    });
    expect(
      formatSessionDraftPreview('  ', [{ mime: 'image/png' }, { mime: 'image/webp' }]),
    ).toEqual({
      text: '2 images',
      attachmentOnly: true,
      hint: 'Draft: 2 images',
    });
    expect(formatSessionDraftPreview('', [{ mime: 'application/pdf' }])).toEqual({
      text: '1 file',
      attachmentOnly: true,
      hint: 'Draft: 1 file',
    });
    expect(
      formatSessionDraftPreview('', [{ mime: 'text/plain' }, { mime: 'application/json' }]),
    ).toEqual({
      text: '2 files',
      attachmentOnly: true,
      hint: 'Draft: 2 files',
    });
    expect(
      formatSessionDraftPreview('', [{ mime: 'image/png' }, { mime: 'application/pdf' }]),
    ).toEqual({
      text: '2 attachments',
      attachmentOnly: true,
      hint: 'Draft: 2 attachments',
    });
  });

  it('persists non-empty session drafts and clears empty or removed ones', () => {
    saveStoredSessionDraft('sess-1', 'Merge into main\nto upgrade');
    saveStoredSessionDraft('new', 'Should not persist');
    expect(loadStoredSessionDrafts()).toEqual({ 'sess-1': 'Merge into main\nto upgrade' });

    saveStoredSessionDraft('sess-1', '   ');
    expect(loadStoredSessionDrafts()).toEqual({});

    saveStoredSessionDraft('sess-2', 'Follow up');
    clearStoredSessionDraft('sess-2');
    expect(loadStoredSessionDrafts()).toEqual({});
  });

  it('syncSessionDraftMap preserves reference identity on no-ops', () => {
    const empty: Record<string, string> = {};
    expect(syncSessionDraftMap(empty, 's1', '   ')).toBe(empty);

    const added = syncSessionDraftMap(empty, 's1', 'Hello');
    expect(added).toEqual({ s1: 'Hello' });
    expect(syncSessionDraftMap(added, 's1', 'Hello')).toBe(added);

    const cleared = syncSessionDraftMap(added, 's1', '');
    expect(cleared).toEqual({});
  });
});
