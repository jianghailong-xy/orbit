import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { limitMinutesFor, readLandingHoldSwitch } from './landing-hold';

test('the limit is the estimate times 1.5, to the nearest half hour, from 30 minutes to 3 hours', () => {
  const cases: Array<[number | null, number]> = [
    [1, 30], [20, 30], [29, 30], [30, 60], [40, 60], [49, 60], [50, 90], [60, 90], [70, 120], [110, 180], [120, 180], [500, 180], [null, 180],
  ];
  for (const [estimate, limit] of cases) assert.equal(limitMinutesFor(estimate), limit, `${estimate} minutes`);
});

test('the switch is a list of repositories, and unset or empty means none', () => {
  for (const off of [undefined, '', ' , ']) assert.deepEqual(readLandingHoldSwitch(off), { repoKeys: new Set(), unreadable: [] });
  const { repoKeys, unreadable } = readLandingHoldSwitch('git@github.com:Acme/App.git, https://git.example.com/a/b/ , all, *');
  assert.deepEqual([...repoKeys], ['https://github.com/acme/app', 'https://git.example.com/a/b']);
  assert.deepEqual(unreadable, ['all', '*']);
});

// A hold ends in the transaction that ends its landing, so every one of those writes has to bring the hold along.
test('every write that ends a landing candidate, or moves it in or out of the owner\'s hands, takes its hold with it', () => {
  const src = join(process.cwd(), 'src');
  const moves = /state: '(LANDED|FAILED|CONFLICT|CANCELLED|DECLINED|SUPERSEDED|PULL_REQUEST|AWAITING_OWNER)'|state: input\.(to|targetState)|ownerReviewHolder: 'OWNER'|queuedBy: 'OWNER'/;
  const missing: string[] = [];
  let found = 0;
  for (const file of readdirSync(src, { recursive: true, encoding: 'utf8' })) {
    if (!file.endsWith('.ts') || file.endsWith('.spec.ts') || file.startsWith('test-support')) continue;
    const text = readFileSync(join(src, file), 'utf8');
    for (const write of text.matchAll(/projectLandingCandidate\.update(Many|ManyAndReturn)?\(\{/g)) {
      const statement = text.slice(write.index, text.indexOf('});', write.index));
      const data = statement.slice(statement.indexOf('data: {'));
      if (!moves.test(data)) continue;
      found += 1;
      // Up to the end of the transaction, or the next write of a candidate.
      const rest = text.slice(write.index + statement.length);
      const until = rest.search(/projectLandingCandidate\.update(Many|ManyAndReturn)?\(|loggedRetry\(|\n}\n/);
      if (!rest.slice(0, until).includes('followCandidateInTx(')) missing.push(`${file}:${text.slice(0, write.index).split('\n').length}`);
    }
  }
  assert.deepEqual(missing, []);
  assert.ok(found >= 20, `only ${found} such writes were found, so this check no longer reads them`);
});
