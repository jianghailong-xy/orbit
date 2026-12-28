import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { t as zhT } from '@orbit/shared/i18n/zh-Hans';
import { emptyOutput, endedFoot, foldRuns, liveFoot } from './jobOutput';

const drawn = (lines: string[], opened: string[] = [], counts?: number[]) =>
  foldRuns(lines, new Set(opened), counts).map((l) => (l.hidden ? `${l.text} +${l.hidden}` : l.text));

/** The cases the runner's folding is held to as well (background_owner_tail_test.go). */
const fixturePath = ['../shared/src/job-output-fold.fixture.json', 'src/shared/src/job-output-fold.fixture.json']
  .map((each) => resolve(process.cwd(), each))
  .find(existsSync)!;
const { cases } = JSON.parse(readFileSync(fixturePath, 'utf8')) as {
  cases: Array<{ name: string; lines: string[]; folded: Array<[string, number]> }>;
};

describe('foldRuns', () => {
  it('folds three or more lines in a row that differ only in their numbers to the newest', () => {
    expect(drawn(['a', '1%', '2%', '10%', 'b'])).toEqual(['a', '10% +2', 'b']);
    expect(drawn(['layer 1/3 1.5 MB', 'layer 2/3 12 MB', 'layer 3/3 1,024 MB'])).toEqual(['layer 3/3 1,024 MB +2']);
  });
  it('leaves two alike, blank lines and lines that differ in a word', () => {
    expect(drawn(['1%', '2%', 'x'])).toEqual(['1%', '2%', 'x']);
    expect(drawn(['', '', '', ''])).toEqual(['', '', '', '']);
    expect(drawn(['config.json: OK', 'disk.img: OK', 'nvram.bin: OK'])).toEqual(['config.json: OK', 'disk.img: OK', 'nvram.bin: OK']);
  });
  it('draws an opened run whole', () => {
    expect(drawn(['1%', '2%', '3%'], ['#%'])).toEqual(['1%', '2%', '3%']);
  });

  describe('by job-output-fold.fixture.json', () => {
    it.each(cases.map((c) => [c.name, c] as const))('%s', (_name, c) => {
      const stand = (lines: string[], counts?: number[]) =>
        foldRuns(lines, new Set(), counts).map((l) => [l.text, l.hidden + 1]);
      expect(stand(c.lines)).toEqual(c.folded);
      // The runner's answer, already folded, draws the same.
      expect(stand(c.folded.map(([text]) => text), c.folded.map(([, count]) => count))).toEqual(c.folded);
    });
  });

  describe("with the runner's counts", () => {
    it('counts the lines that were not sent among those a run hides', () => {
      expect(drawn(['pushing', '98%', '99%'], [], [1, 99, 1])).toEqual(['pushing', '99% +99']);
      // Too few sent to fold by themselves: the count says there were more.
      expect(drawn(['99%'], [], [100])).toEqual(['99% +99']);
    });
    it('opens a run on the lines sent, and says how many before them were not', () => {
      const lines = foldRuns(['pushing', '98%', '99%'], new Set(['#%']), [1, 99, 1]);
      expect(lines.map((l) => [l.text, l.unsent, l.foldable])).toEqual([['pushing', 0, false], ['98%', 98, false], ['99%', 0, true]]);
    });
    it('has nothing to open in a run sent as its newest line alone, even one opened before', () => {
      for (const opened of [new Set<string>(), new Set(['#%'])]) {
        expect(foldRuns(['99%'], opened, [100])).toMatchObject([{ text: '99%', hidden: 99, openable: false, foldable: false }]);
      }
      expect(foldRuns(['98%', '99%'], new Set(), [99, 1])).toMatchObject([{ openable: true }]);
    });
  });
});

describe('endedFoot', () => {
  const at = (phase: 'done' | 'killed', reason: string | null = null) =>
    endedFoot({ phase, reason, exitCode: phase === 'done' ? 0 : null, startedAt: 0, endedAt: 842_000 });
  it('says when it ended, how and how long it ran, and who stopped it', () => {
    expect(at('done')).toMatch(/^Ended .+ · exit 0 · ran 14m 02s$/);
    expect(at('killed', 'stopped_by_owner')).toMatch(/^Stopped from the app at .+ · ran 14m 02s$/);
    expect(at('killed', 'requested')).toMatch(/^Stopped by the agent at /);
    expect(at('killed', 'runner_shutdown')).toMatch(/^Stopped at /);
  });
});

describe('in the interface language', () => {
  it('words the foot and the empty block in Chinese', () => {
    const t = zhT;
    const at = '2026-12-25T00:00:00.000Z';
    expect(liveFoot({ read: at, failure: null, quietMs: 0 }, t)?.text).toBe('实时 · 每 5 秒检查一次');
    expect(emptyOutput({ reading: false, failure: null, running: true }, t)).toBe('尚无输出。');
    expect(endedFoot({ phase: 'done', exitCode: 1, startedAt: null, endedAt: null }, t)).toBe('已结束 · 退出码 1');
  });
});
