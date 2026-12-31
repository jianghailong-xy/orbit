import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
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

// ── Every writer asks ───────────────────────────────────────────────────────────────────────────

const SRC = path.resolve(__dirname, '../../src');
/** What asks the check: a function of landing-hold-check.ts. */
const CHECK = ['mustWaitFor', 'waitsFor', 'holdOnBranch', 'holdsToWaitFor'];

/**
 * Every place that lets a write to a target branch begin, by the code that does it. `begins` is looked for in the whole
 * server, so a second place that does the same is found too. The check is asked there, or in `askedIn`, the one method that
 * calls it: by name, or through `via`.
 */
interface Writer { what: string; at: string; begins: RegExp; askedIn?: string; via?: string }
const WRITERS: Writer[] = [
  { what: 'a session merge', at: 'sessions/sessions.service.ts#queueMerge', via: 'sessions/sessions.service.ts#holdMergeWaitsFor',
    begins: /\bdata: \{(?:(?!\bwhere: \{)[\s\S]){0,400}?\bmergeStatus: 'pending'(?! as const)|SET\b[^`;]*?"merge_status" = 'pending'/g },
  { what: 'a session merge whose turn it is', at: 'sessions/sessions.service.ts#dispatchQueuedMerge',
    begins: /\bitsTurn: true/g },
  { what: 'a session merge handed to its runner', at: 'realtime/realtime.service.ts#drainMergeRequests', via: 'sessions/queued-merge.ts#moveMergeToLine',
    begins: /\bdata: \{[^{}]*\bmergeOperationOwner: (?!null)/g },
  { what: 'a project landing', at: 'projects/landing-candidate.service.ts#enterLandingInTx', askedIn: 'promoteQueueHead', via: 'projects/landing-candidate.service.ts#headUnderHoldsInTx',
    begins: /\bprojectIntegrationJob\.create\w*\(\{(?:(?!\}\);)[\s\S])*?\bkind: 'LAND_CANDIDATE'/g },
  { what: 'a pull request merge', at: 'github/pull-request-door.service.ts#merge', via: 'github/pull-request-door.service.ts#mayMerge',
    begins: /\.mergePullRequest\(/g },
  { what: 'a push from a main checkout, when it is asked for', at: 'workspaces/main-checkout.service.ts#act', begins: /this\.prisma\.mainCheckoutRequest\.create\(\{ data,/g },
  { what: 'a push from a main checkout the owner insists on', at: 'workspaces/main-checkout.service.ts#createWithTurn', begins: /\btx\.mainCheckoutRequest\.create\(\{ data,/g },
  { what: 'a push from a main checkout handed to its runner', at: 'workspaces/main-checkout.service.ts#dispatch', via: 'workspaces/main-checkout.service.ts#mayPush',
    begins: /"main_checkout_request"\s+SET "state" = 'claimed'/g },
  { what: 'a LAND_PROMOTION job claimed', at: 'runner-api/integration-job-relay.ts#claimOne', askedIn: 'dispatchIntegrationJobs', via: 'runner-api/integration-job-relay.ts#promotionsWaitingForHold',
    begins: /UPDATE "project_integration_job"(?:(?!`)[\s\S])*?SET "state" = 'RUNNING'/g },
  { what: 'a LAND_PROMOTION job handed out', at: 'runner-api/integration-job-relay.ts#handOut', via: 'runner-api/integration-job-relay.ts#promotionsWaitingForHold',
    begins: /\basync function handOut\(/g },
];
/** What looks like one and moves no target branch. */
const NO_WRITERS: Record<string, string> = {
  'runner-api/integration-job-relay.ts#claimObservation': 'OBSERVE_LANDING only: it fetches and reads',
};

/** The methods and functions of a file, comments blanked out, by name. */
function bodiesOf(source: string): Array<{ name: string; from: number; body: string }> {
  const found: Array<{ name: string; from: number }> = [];
  let inClass = false;
  let from = 0;
  for (const line of source.split('\n')) {
    if (/^(?:export )?(?:abstract )?class /.test(line)) inClass = true;
    const fn = /^(?:export )?(?:async )?function ([\w$]+)/.exec(line);
    if (fn) inClass = false;
    const name = fn?.[1] ?? (inClass
      ? /^ {2}(?:private |protected |public |static )*(?:async )?([\w$]+)\s*[(<]/.exec(line)?.[1] : undefined);
    if (name) found.push({ name, from });
    from += line.length + 1;
  }
  return found.map((one, index) => ({ ...one, body: source.slice(one.from, found[index + 1]?.from ?? source.length) }));
}

const withoutComments = (source: string) => source
  .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ' '))
  .replace(/(^|\s)\/\/.*$/gm, (line) => line.replace(/[^\n]/g, ' '));

const serverSources = (): Map<string, string> => new Map(readdirSync(SRC, { recursive: true, encoding: 'utf8' })
  .filter((file) => file.endsWith('.ts') && !/\.(spec|e2e|d)\.ts$/.test(file) && !file.startsWith('test-support/'))
  .map((file) => [file, withoutComments(readFileSync(path.join(SRC, file), 'utf8'))]));

/** `name(`, called rather than declared. */
const calls = (body: string, name: string) =>
  [...body.matchAll(new RegExp(`(\\S*\\s*)\\b${name}\\(`, 'g'))].some(([, before]) => !/^(?:function|async|private)\s+$/.test(before!) && before !== '');

/** What is wrong with these writers: begun in a second place, or begun without the check being asked. */
function writersThatDoNotAsk(sources: Map<string, string>, writers = WRITERS): string[] {
  const wrong: string[] = [];
  const asksItself = (body: string) => CHECK.some((name) => calls(body, name));
  for (const { what, at, begins, askedIn, via } of writers) {
    const [file, method] = at.split('#') as [string, string];
    const places = [...sources].flatMap(([where, source]) => [...source.matchAll(begins)].map((match) =>
      `${where}#${bodiesOf(source).filter((one) => one.from < match.index + match[0].length).at(-1)?.name}`));
    for (const place of places) if (place !== at && !(place in NO_WRITERS)) wrong.push(`${what} begins in ${place} too`);
    if (places.filter((place) => place === at).length !== 1) wrong.push(`${what} does not begin once in ${at}`);

    const bodies = bodiesOf(sources.get(file) ?? '');
    const [viaFile, viaName] = via?.split('#') ?? [];
    const asks = (body: string) => (viaName ? calls(body, viaName) : asksItself(body));
    if (!bodies.some((one) => one.name === (askedIn ?? method) && asks(one.body))) wrong.push(`${what}: ${file}#${askedIn ?? method} does not ask`);
    for (const { name, body } of askedIn ? bodies : []) {
      if (name !== askedIn && name !== method && calls(body, method)) wrong.push(`${what}: ${file}#${name} begins it without asking`);
    }
    if (via && !bodiesOf(sources.get(viaFile!) ?? '').some((one) => one.name === viaName && asksItself(one.body))) {
      wrong.push(`${what}: ${via} does not ask landing-hold-check.ts`);
    }
  }
  return wrong;
}

test('every writer of a target branch asks the one check', () => {
  const sources = serverSources();
  assert.deepEqual(writersThatDoNotAsk(sources), []);

  // The guard itself: with any one of those calls taken out, it says whose.
  for (const writer of WRITERS) {
    const [file, method] = writer.at.split('#') as [string, string];
    const asking = `${file}#${writer.askedIn ?? method}`;
    const links = writer.via ? [[asking, [writer.via.split('#')[1]!]], [writer.via, CHECK]] as const : [[asking, CHECK]] as const;
    for (const [inside, called] of links) {
      const [where, name] = inside.split('#') as [string, string];
      const source = sources.get(where)!;
      const { body } = bodiesOf(source).find((one) => one.name === name)!;
      const without = source.replace(body, () => body.replace(new RegExp(`\\b(${called.join('|')})\\(`, 'g'), 'nothing('));
      assert.deepEqual(writersThatDoNotAsk(new Map([...sources, [where, without]]), [writer]),
        [`${writer.what}: ${inside} does not ask${inside === writer.via ? ' landing-hold-check.ts' : ''}`]);
    }
  }
  // And a writer somebody adds elsewhere.
  const added = 'export async function another() {\n  await github.mergePullRequest(token, name, 1, input);\n}\n';
  assert.deepEqual(writersThatDoNotAsk(new Map([...sources, ['github/another.ts', added]])), ['a pull request merge begins in github/another.ts#another too']);
});
