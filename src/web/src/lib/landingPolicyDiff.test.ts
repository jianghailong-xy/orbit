import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { LCS_CELL_LIMIT, landingPolicyDiff, type PolicyDiff } from './landingPolicyDiff';

const RELATIVE = 'src/shared/src/landing-policy-diff.fixture.json';

/** The repo root, found by walking up from this file until the shared fixture is under foot. */
function fixturePath(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let up = 0; up < 12; up += 1) {
    const candidate = join(dir, RELATIVE);
    if (existsSync(candidate)) return candidate;
    dir = dirname(dir);
  }
  throw new Error(`${RELATIVE} was not found above this test file.`);
}

interface Case { name: string; previous: string; proposed: string; expected: PolicyDiff }
const fixture = JSON.parse(readFileSync(fixturePath(), 'utf8')) as { cases: Case[] };

describe('landingPolicyDiff (shared fixture, same cases as OrbitKit and Android)', () => {
  it('has cases', () => expect(fixture.cases.length).toBeGreaterThan(5));
  for (const item of fixture.cases) {
    it(item.name, () => expect(landingPolicyDiff(item.previous, item.proposed)).toEqual(item.expected));
  }

  it('counts a middle too large to compare as removed whole and inserted whole', () => {
    const size = Math.ceil(Math.sqrt(LCS_CELL_LIMIT)) + 1;
    const words = (prefix: string) => Array.from({ length: size }, (_, k) => `${prefix}${k}`).join(' ');
    const diff = landingPolicyDiff(`Keep ${words('a')} end.`, `Keep ${words('b')} end.`);
    expect(diff.state).toBe('changed');
    if (diff.state !== 'changed') return;
    expect(diff.summary).toBe('1 replacement');
    expect(diff.clauses[0].runs.map((run) => run.op)).toEqual(['=', '-', '+', '=']);
  });
});
