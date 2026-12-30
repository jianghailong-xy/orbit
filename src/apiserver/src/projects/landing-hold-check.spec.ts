import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import type { LandingHold } from '@prisma/client';

import { waitsFor, type BranchWriteKind } from './landing-hold-check';

const HOLDER = 'holder';
const hold = (over: Partial<LandingHold> = {}) => ({ id: 'hold', state: 'HELD', candidateId: HOLDER, turnKind: null, turnId: null, ...over }) as LandingHold;
const landing = { kind: 'PROJECT_LANDING' as const, id: HOLDER, branch: 'main' };
const merge = { kind: 'SESSION_MERGE' as const, id: 'session', branch: 'main' };

test('who may move a held branch', () => {
  const mayGo = (of: LandingHold | null, write: { kind: BranchWriteKind; id: string; branch: string | null }) => waitsFor(of, write) === null;
  assert.equal(mayGo(null, merge), true, 'no hold');
  for (const state of ['TAKING', 'HELD', 'DRAINING']) assert.equal(mayGo(hold({ state }), merge), false, state);
  assert.equal(mayGo(hold({ state: 'TAKING' }), landing), true, 'the holder');
  assert.equal(mayGo(hold(), landing), true, 'the holder');
  assert.equal(mayGo(hold(), { ...landing, id: 'another' }), false, 'another landing');
  assert.equal(mayGo(hold({ state: 'DRAINING' }), landing), false, 'the holder has had its turn');
  const turn = hold({ state: 'DRAINING', turnKind: 'SESSION_MERGE', turnId: 'session' });
  assert.equal(mayGo(turn, merge), true, 'whose turn it is');
  assert.equal(mayGo(turn, { ...merge, id: 'next' }), false, 'and nobody else');
  assert.equal(mayGo(hold({ turnKind: 'SESSION_MERGE', turnId: 'session' }), landing), false, 'the holder waits for a turn under way');
  assert.equal(mayGo(hold(), { ...merge, branch: null }), false, 'no branch named yet');
});

/**
 * Every place that lets a write to a target branch begin, by the code that does it. `asks` is what its code calls to reach
 * the check; null says it does not ask yet, and has to be filled in with the route.
 */
const WRITERS: Array<{ what: string; file: string; begins: RegExp; asks: RegExp | null }> = [
  { what: 'a session merge', file: 'sessions/sessions.service.ts', begins: /mergeStatus: 'pending',/g, asks: /this\.holdMergeWaitsFor\(tx, session, branch\)/ },
  { what: 'a session merge handed to its runner', file: 'realtime/realtime.service.ts', begins: /data: \{ mergeOperationOwner: leaseOwner/g, asks: /moveMergeToLine\(this\.prisma/ },
  { what: 'a project landing', file: 'projects/landing-candidate.service.ts', begins: /kind: 'LAND_CANDIDATE',\n\s+generation/g, asks: /this\.headUnderHoldsInTx\(tx, serialKey\)/ },
  { what: 'a pull request merge', file: 'github/pull-request-door.service.ts', begins: /mergePullRequest\(/g, asks: null },
  { what: 'a push from a main checkout', file: 'workspaces/main-checkout.service.ts', begins: /class MainCheckoutService/g, asks: null },
  { what: 'a landing schedule or promotion', file: 'projects/project-promotion.service.ts', begins: /class ProjectPromotionService/g, asks: null },
];

test('each place that begins a write to a target branch asks the one check, or is listed as not asking yet', () => {
  for (const { what, file, begins, asks } of WRITERS) {
    const source = readFileSync(path.resolve(__dirname, '../../src', file), 'utf8');
    assert.equal([...source.matchAll(begins)].length, 1, `${what}: ${file} begins it in one place`);
    if (asks) assert.match(source, asks, `${what}: ${file} asks landing-hold-check.ts`);
    else assert.doesNotMatch(source, /landing-hold-check/, `${what}: ${file} asks now, so say how here`);
  }
});
