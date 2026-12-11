import { describe, expect, it } from 'vitest';
import { wikiDirectoryMax } from './wikiDirectoryWidth';

describe('the wiki directory column width', () => {
  it('stops where the page beside it would drop under 560, and never below where the drag started', () => {
    expect(wikiDirectoryMax(248, 1200)).toBe(480);
    expect(wikiDirectoryMax(248, 700)).toBe(388);
    expect(wikiDirectoryMax(248, 400)).toBe(248);
    expect(wikiDirectoryMax(200, 300)).toBe(200);
  });
});
