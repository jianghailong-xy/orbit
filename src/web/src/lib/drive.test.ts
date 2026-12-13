import { describe, expect, it } from 'vitest';
import { driveItemCount, previewText, sortDriveEntries, type DriveEntry } from './drive';

const entry = (id: string, name: string, kind: 'FILE' | 'FOLDER' = 'FOLDER') => ({ id, name, kind }) as DriveEntry;

describe('sortDriveEntries', () => {
  it('puts folders first, then orders by name as Finder does: case aside, numbers by value', () => {
    const sorted = sortDriveEntries([
      entry('1', 'Video'),
      entry('2', 'notes.md', 'FILE'),
      entry('3', 'bench'),
      entry('4', 'Books'),
      entry('5', 'App Store'),
      entry('6', 'file10', 'FILE'),
      entry('7', 'file2', 'FILE'),
      entry('8', 'd3-bench'),
    ]);
    expect(sorted.map((e) => e.name)).toEqual([
      'App Store', 'bench', 'Books', 'd3-bench', 'Video', 'file2', 'file10', 'notes.md',
    ]);
  });

  it('keeps names that differ only in case in a stable order', () => {
    expect(sortDriveEntries([entry('b', 'scratch'), entry('a', 'Scratch')]).map((e) => e.id)).toEqual(['a', 'b']);
  });
});

describe('driveItemCount', () => {
  it('says one item, or the count of items', () => {
    expect(driveItemCount(0)).toBe('0 items');
    expect(driveItemCount(1)).toBe('1 item');
    expect(driveItemCount(1234)).toBe('1,234 items');
  });
});

describe('previewText', () => {
  it('indents a whole JSON file, keeping its key order and its values as written', () => {
    const minified =
      '{"events":[{"seq":161,"type":"tool_result","payload":{"text":"a, b: {c}","ok":true,"n":null}}],"empty":{},"none":[ ],"esc":"q\\"x"}';
    expect(previewText('guest-tail.JSON', minified)).toBe(
      [
        '{',
        '  "events": [',
        '    {',
        '      "seq": 161,',
        '      "type": "tool_result",',
        '      "payload": {',
        '        "text": "a, b: {c}",',
        '        "ok": true,',
        '        "n": null',
        '      }',
        '    }',
        '  ],',
        '  "empty": {},',
        '  "none": [],',
        '  "esc": "q\\"x"',
        '}',
      ].join('\n'),
    );
  });

  it('leaves JSON cut at the preview limit, and any other text, as written', () => {
    expect(previewText('big.json', '{"events":[{"seq":161')).toBe('{"events":[{"seq":161');
    expect(previewText('a.jsonl', '{"a":1}')).toBe('{"a":1}');
    expect(previewText('notes.txt', '{"a":1}')).toBe('{"a":1}');
  });
});
