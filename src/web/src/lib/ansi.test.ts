import { describe, expect, it } from 'vitest';
import { ansiSpans, stripAnsi } from './ansi';

const ESC = String.fromCharCode(27);

describe('stripAnsi', () => {
  it('strips SGR colour codes (the tsc "not the tsc command" banner)', () => {
    const banner = `${ESC}[41m${ESC}[37m   This is not the tsc command   ${ESC}[0m`;
    expect(stripAnsi(banner)).toBe('   This is not the tsc command   ');
  });

  it('strips inline colour spans, keeping the words', () => {
    const line = `- Use ${ESC}[1mnpm install typescript${ESC}[0m before using npx`;
    expect(stripAnsi(line)).toBe('- Use npm install typescript before using npx');
  });

  it('leaves plain text untouched', () => {
    expect(stripAnsi('all good\nno codes here')).toBe('all good\nno codes here');
  });

  it('does not touch literal brackets a user typed (no ESC byte)', () => {
    const literal = 'arr[0] = x; price [41m looks like a code but is not';
    expect(stripAnsi(literal)).toBe(literal);
  });

  it('strips cursor/erase CSI sequences too, not just colours', () => {
    expect(stripAnsi(`loading${ESC}[2K${ESC}[Gdone`)).toBe('loadingdone');
  });
});

describe('ansiSpans', () => {
  it('splits a line by its colours, drops other codes, and ends a cut one', () => {
    expect(ansiSpans('a \x1b[33m\x1b[2m✓\x1b[22m\x1b[39m b\x1b[2K\x1b[3')).toEqual([
      { text: 'a ', className: '' }, { text: '✓', className: 'ansi-fg-3 ansi-dim' }, { text: ' b', className: '' },
    ]);
  });
  it('draws an inverse colour behind the text, and reads past colours it does not draw', () => {
    expect(ansiSpans('\x1b[1;7;31m FAIL \x1b[0m x \x1b[38;5;196my\x1b[90mz')).toEqual([
      { text: ' FAIL ', className: 'ansi-bg-1 ansi-bold' }, { text: ' x ', className: '' },
      { text: 'y', className: '' }, { text: 'z', className: 'ansi-fg-8' },
    ]);
  });
});
