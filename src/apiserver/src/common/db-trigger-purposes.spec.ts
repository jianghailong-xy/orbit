import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { TRIGGER_PURPOSES, type TriggerPurposeClass } from './db-trigger-purposes';
import { TRIGGER_WRITE_SOURCES } from './db-write-inventory';

/**
 * Every trigger function the generated list names has a hand-written purpose, and nothing else does.
 *
 * TRIGGER_WRITE_SOURCES is derived from the migrations and checked by db-write-inventory.spec.ts, so a
 * migration that adds or drops a trigger moves it. This file holds the purposes to the same list: a new
 * trigger function cannot land without saying what it is for, and a dropped one cannot leave its
 * sentence behind.
 */

const PURPOSES_FILE = 'src/apiserver/src/common/db-trigger-purposes.ts';
// Resolved against the package root, not `__dirname`: this runs from `build/common`.
const PURPOSES_SOURCE = path.resolve(__dirname, '../../src/common/db-trigger-purposes.ts');
const CLASSES: readonly TriggerPurposeClass[] = ['guard', 'rollout guard', 'effect', 'derived', 'event', 'serializer'];

const listed = new Map<string, string[]>();
for (const entry of TRIGGER_WRITE_SOURCES) {
  listed.set(entry.function, [...(listed.get(entry.function) ?? []), `${entry.table}.${entry.trigger}`]);
}

const HOW_TO_ADD =
  `add it to TRIGGER_PURPOSES in ${PURPOSES_FILE}, keyed by the function name, with a class ` +
  `(${CLASSES.join(', ')}) and one plain sentence saying what it does to a write and why, written ` +
  'from the function\'s current body (a guard names its refusal code, or says it drops the write without ' +
  'an error); a rollout guard also gets a removalCondition';

test('every trigger function in TRIGGER_WRITE_SOURCES has a purpose entry', () => {
  const missing = [...listed].filter(([fn]) => !Object.hasOwn(TRIGGER_PURPOSES, fn))
    .map(([fn, triggers]) => `${fn} (runs ${triggers.join(', ')})`);
  assert.deepEqual(missing, [],
    `${missing.length} trigger function(s) have no purpose: ${missing.join('; ')}. For each, ${HOW_TO_ADD}.`);
});

test('no purpose entry names a function that no trigger runs', () => {
  const leftOver = Object.keys(TRIGGER_PURPOSES).filter((fn) => !listed.has(fn));
  assert.deepEqual(leftOver, [],
    `${leftOver.length} entr(ies) in ${PURPOSES_FILE} name a function that no trigger in TRIGGER_WRITE_SOURCES ` +
    `runs: ${leftOver.join(', ')}. Delete the entry when its trigger was dropped, or correct the key to the ` +
    'function name the list shows.');
});

test('each function has exactly one entry in the source', () => {
  // An object literal keeps the last of two equal keys; the compiler refuses that today, and this
  // keeps a second sentence from silently replacing the first if the file is ever built another way.
  const keys = [...readFileSync(PURPOSES_SOURCE, 'utf8').matchAll(/^ {2}([a-z_0-9.]+): \{$/gm)].map((match) => match[1]);
  const repeated = keys.filter((key, at) => keys.indexOf(key) !== at);
  assert.deepEqual(repeated, [],
    `${PURPOSES_FILE} has more than one entry for: ${repeated.join(', ')}. Keep one entry per function.`);
  assert.equal(keys.length, Object.keys(TRIGGER_PURPOSES).length,
    `${PURPOSES_FILE}: write each entry as \`  <function>: {\` on its own line, so this check can count them.`);
});

test('every entry has a known class and a purpose; only rollout guards have a removal condition', () => {
  const problems: string[] = [];
  for (const [fn, entry] of Object.entries(TRIGGER_PURPOSES)) {
    if (!CLASSES.includes(entry.class)) {
      problems.push(`${fn}: class "${entry.class}" is not one of ${CLASSES.join(', ')}`);
    }
    if (!entry.purpose?.trim()) {
      problems.push(`${fn}: the purpose is empty; write one plain sentence saying what the function does to a write and why`);
    }
    const removal = entry.removalCondition?.trim();
    if (entry.class === 'rollout guard' && !removal) {
      problems.push(`${fn}: a rollout guard needs a removalCondition saying what must be true before it can go ` +
        '(which setting or capability the code that replaces it declares), not a version or a date');
    }
    if (entry.class !== 'rollout guard' && entry.removalCondition !== undefined) {
      problems.push(`${fn}: only a rollout guard has a removalCondition; delete it, or change the class if the ` +
        'function protects rows from an older runner or server');
    }
  }
  assert.deepEqual(problems, [], `Fix these entries in ${PURPOSES_FILE}:\n${problems.join('\n')}`);
});
