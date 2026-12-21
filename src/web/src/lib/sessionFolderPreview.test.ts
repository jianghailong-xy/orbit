// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { folderPreview, readOpenFolders, writeOpenFolders } from './sessionFolderPreview';

const s = (id: string, waits = false) => ({ id, waits });
const waits = (x: { waits: boolean }) => x.waits;

describe('folderPreview', () => {
  it('keeps the folder page order and stops at the cap', () => {
    const rows = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'].map((id) => s(id));
    expect(folderPreview(rows, waits, null).map((r) => r.id)).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']);
  });

  it('puts the sessions waiting on you first', () => {
    const rows = [s('a'), s('b'), s('c'), s('d'), s('e'), s('f'), s('g'), s('h'), s('i', true)];
    expect(folderPreview(rows, waits, null).map((r) => r.id)).toEqual(['i', 'a', 'b', 'c', 'd', 'e', 'f', 'g']);
  });

  it('leaves the open one where it is, and gives it the last place only when it would be cut off', () => {
    const rows = [s('a'), s('b'), s('c'), s('d'), s('e'), s('f'), s('g'), s('h'), s('i'), s('j')];
    expect(folderPreview(rows, waits, 'b').map((r) => r.id)).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']);
    expect(folderPreview(rows, waits, 'j').map((r) => r.id)).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'j']);
  });

  it('takes a smaller cap', () => {
    expect(folderPreview([s('a'), s('b'), s('c', true)], waits, null, 2).map((r) => r.id)).toEqual(['c', 'a']);
  });
});

describe('open folders on this device', () => {
  beforeEach(() => localStorage.clear());

  it('starts with none open and remembers each workspace on its own', () => {
    expect(readOpenFolders('w1').size).toBe(0);
    writeOpenFolders('w1', new Set(['f1', 'f2']));
    expect([...readOpenFolders('w1')]).toEqual(['f1', 'f2']);
    expect(readOpenFolders('w2').size).toBe(0);
    writeOpenFolders('w1', new Set());
    expect(localStorage.getItem('orbit.sessionFolders.open.w1')).toBeNull();
  });

  it('reads a damaged entry as none open', () => {
    localStorage.setItem('orbit.sessionFolders.open.w1', '{nope');
    expect(readOpenFolders('w1').size).toBe(0);
  });
});
