import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { UNTITLED_FILE, fileKind } from './fileKind';

interface Fixture {
  cases: { name: string | null; mime: string | null; badge: string; kind: string; tone: string }[];
  untitled: string;
}

const RELATIVE = 'src/shared/src/file-kind.fixture.json';

/** The repo root, found by walking up from this file until the shared fixture is under foot. */
function load(): Fixture {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let up = 0; up < 12; up += 1) {
    const candidate = join(dir, RELATIVE);
    if (existsSync(candidate)) return JSON.parse(readFileSync(candidate, 'utf8')) as Fixture;
    dir = dirname(dir);
  }
  throw new Error(`${RELATIVE} was not found above this test file.`);
}

const fixture = load();

describe('how a sent file is labelled (shared fixture)', () => {
  it.each(fixture.cases)('$name ($mime) → $badge · $kind · $tone', ({ name, mime, badge, kind, tone }) => {
    expect(fileKind(name, mime)).toEqual({ badge, kind, tone });
  });

  it('names a nameless file the way every client does', () => {
    expect(UNTITLED_FILE).toBe(fixture.untitled);
  });
});
