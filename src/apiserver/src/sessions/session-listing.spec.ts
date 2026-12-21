import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import {
  buildSessionListing, compareListingKeys, decodeListingCursor, encodeListingCursor, folderPreview, listingPage, listingRowIsQueued,
  listingRowIsRunning, listingRowIsWorking, listingRowNeedsOwner, type ListingCoordinator, type ListingRowFacts,
  type ListingSession,
} from './session-listing';

/**
 * session-listing.ts's rules against contracts/session-listing.fixtures.json with no database: the cases
 * session-listing.pg.spec.ts reads through the route and the web's sessionListingFixture.test.ts feeds
 * through sessionProjectListing. The pg spec is the one that proves the reads; this keeps the rules
 * themselves in the unit suite.
 */
const ROOT = path.resolve(__dirname, '../../../..');

interface FixtureSession {
  id: string; workspace?: string; lifecycle?: string; folder?: string; project?: string; role?: string;
  activity?: string; pinnedAt?: string; listedAt?: string; createdAt?: string; lastTurnAt?: string;
  completedAt?: string; archivedAt?: string;
}
const FIXTURE = JSON.parse(readFileSync(path.join(ROOT, 'contracts/session-listing.fixtures.json'), 'utf8')) as {
  defaultCreatedAt: string;
  rows: Record<string, ListingRowFacts>;
  cases: Array<{
    name: string;
    folders: Array<{ id: string; name: string }>;
    sessions: FixtureSession[];
    reads: Array<{
      view: 'open' | 'completed' | 'all';
      folderId: string | null;
      expected: { folders: unknown[] | null; entries: Array<Record<string, unknown>> };
    }>;
  }>;
};

const date = (iso: string | undefined) => (iso ? new Date(iso) : null);
/** All is Open and Completed together. */
const inView = (lifecycle: string, view: string) => (view === 'all' ? lifecycle !== 'trash' : lifecycle === view);

for (const c of FIXTURE.cases) {
  for (const read of c.reads) {
    test(`fixture: ${c.name} — ${read.view}${read.folderId ? ` in ${read.folderId}` : ''}`, () => {
      const session = (s: FixtureSession): ListingSession => ({
        id: s.id, folderId: s.folder ?? null, pinnedAt: date(s.pinnedAt), listedAt: date(s.listedAt),
        createdAt: new Date(s.createdAt ?? FIXTURE.defaultCreatedAt), lastTurnAt: date(s.lastTurnAt),
        projectId: s.project ?? null, title: s.id,
        completedAt: s.lifecycle === 'completed' ? date(s.completedAt ?? s.archivedAt ?? s.listedAt) : null,
        row: (s.lifecycle ?? 'open') === 'open' ? FIXTURE.rows[s.activity ?? 'none'] : null,
      });
      const coordinators = new Map<string, ListingCoordinator | null>(c.sessions
        .filter((s) => s.role === 'COORDINATOR')
        .map((s) => [s.project!, { ...session(s), workspaceId: s.workspace ?? 'here' }]));
      const scoped = c.sessions.filter((s) => (s.workspace ?? 'here') === 'here' && inView(s.lifecycle ?? 'open', read.view));
      const having = (activity: string) => new Set(scoped.filter((s) => s.activity === activity).map((s) => s.id));
      const built = buildSessionListing({
        view: read.view,
        workspaceId: 'here',
        folderId: read.folderId,
        sessions: scoped.map(session),
        coordinators,
        folders: c.folders,
        activity: { needsYou: having('needsYou'), running: having('running'), jobs: having('jobs') },
      });
      assert.deepEqual(built.entries.map((entry) => entry.kind === 'session'
        ? { kind: 'session', id: entry.id }
        : {
            kind: 'project', id: entry.id, coordinator: entry.coordinatorId, memberCount: entry.memberCount,
            placedAt: entry.placedAtDate.toISOString(), spokeAt: entry.spokeAtDate.toISOString(),
            running: entry.running, jobs: entry.jobs,
          }), read.expected.entries);
      assert.deepEqual(built.folders, read.expected.folders ?? []);
    });
  }
}

test('pages neither skip nor repeat entries that share a place, and a cursor round-trips', () => {
  const at = 1_700_000_000_000;
  const id = (n: number) => `00000000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;
  const entries = Array.from({ length: 7 }, (_, i) => ({
    kind: 'session' as const, order: 'placed' as const, rank: 0 as const, id: id(i + 1),
    section: (i < 4 ? i : 3) as 0 | 1 | 2 | 3, placedAt: at, createdAt: at,
  }));
  const seen: string[] = [];
  let after = null;
  for (let pages = 0; pages < 10; pages += 1) {
    const { page, next } = listingPage(entries, after, 3, 'placed');
    seen.push(...page.map((entry) => entry.id));
    if (!next) break;
    after = decodeListingCursor(next);
  }
  assert.deepEqual(seen, entries.map((entry) => entry.id));
  assert.deepEqual(decodeListingCursor(encodeListingCursor(entries[3])), {
    order: 'placed', section: 3, placedAt: at, rank: 0, createdAt: at, id: entries[3].id,
  });
  assert.equal(decodeListingCursor(encodeListingCursor(entries[2])).section, 2, 'Working');
  // A session with neither completion clock sorts last under `completed`, and its cursor reads back.
  const last = { ...entries[2], order: 'completed' as const, section: 3 as const, placedAt: Number.NEGATIVE_INFINITY };
  assert.deepEqual(decodeListingCursor(encodeListingCursor(last)), {
    order: 'completed', section: 3, placedAt: Number.NEGATIVE_INFINITY, rank: 0, createdAt: at, id: last.id,
  });
  // Written under one order and read under the other, a cursor starts again from the top: never a mixed page.
  assert.deepEqual(listingPage(entries, last, 3, 'placed').page.map((e) => e.id), entries.slice(0, 3).map((e) => e.id));
  for (const bad of ['', 'x', 'p.1.2.3.4', 'p.4.1.0.1.abc', 's.4.1.0.1.abc', 's2.5.1.0.1.abc', 'p.-1.1.0.1.abc', 'p.0.1.0.1.!!', 'p.0.NaN.0.1.abc', 'x.0.1.0.1.abc',
    'p.0.-Infinity.0.1.abc', '0.1.0.1.abc']) {
    assert.throws(() => decodeListingCursor(bad), /after is not a cursor/, bad);
  }
  // A legacy `s.` cursor from before the Working running/queued split decodes cleanly and restarts from page 1.
  const legacyCursor = decodeListingCursor(`s.3.${at}.0.${at}.0000000000000000000001`);
  assert.equal(legacyCursor.order, 'sectioned-v1');
  assert.deepEqual(listingPage(entries, legacyCursor, 3, 'sectioned').page.map((e) => e.id), entries.slice(0, 3).map((e) => e.id));
});

test('at the same place, Completed puts a session before a project; Open goes by createdAt as compareListed does', () => {
  const at = 1_700_000_000_000;
  const session = { order: 'placed' as const, section: 3 as const, placedAt: at, rank: 0 as const, createdAt: at - 1,
    id: '00000000-0000-7000-8000-00000000000b' };
  const project = { ...session, rank: 1 as const, createdAt: at, id: '00000000-0000-7000-8000-00000000000a' };
  assert.ok(compareListingKeys(session, project) < 0, 'placed: the session first');
  assert.ok(compareListingKeys({ ...session, order: 'sectioned' }, { ...project, order: 'sectioned' }) > 0,
    'sectioned: the project, created later, first');
  const cursor = encodeListingCursor({ ...project, order: 'sectioned', section: 1 });
  assert.ok(cursor.startsWith('s2.1.'), cursor);
});

test('the attention sections read a row as sessionGrouping.ts does', () => {
  const row = (facts: ListingRowFacts) => ({
    needs: listingRowNeedsOwner(facts),
    working: listingRowIsWorking(facts),
    running: listingRowIsRunning(facts),
  });
  // Failed sessions with no retry stay out of Needs you; a failure with a retry armed is Working.
  assert.deepEqual(row({ phase: 'IDLE', released: true, lastTurnOutcome: 'FAILED', status: 'FAILED' }), { needs: false, working: false, running: false });
  assert.deepEqual(row({ phase: 'RUNNING', released: true, lastTurnOutcome: 'FAILED', status: 'FAILED', retryAt: new Date() }),
    { needs: false, working: true, running: true });
  assert.deepEqual(row({ phase: 'PENDING', released: true, lastTurnOutcome: 'FAILED', status: 'FAILED', retryAt: new Date() }),
    { needs: false, working: true, running: false });
  // A release somebody asked for is no failure, whatever the last turn did.
  assert.deepEqual(row({ phase: 'IDLE', released: true, lastTurnOutcome: 'FAILED', endReason: 'user', status: 'CANCELLED' }),
    { needs: false, working: false, running: false });
  assert.deepEqual(row({ phase: 'PENDING', released: false, status: 'QUEUED' }), { needs: false, working: true, running: false });
  assert.deepEqual(row({ phase: 'IDLE', released: false, status: 'AWAITING_INPUT', sandboxQueued: true }),
    { needs: false, working: true, running: false });
  assert.deepEqual(row({ phase: 'IDLE', released: false, status: 'AWAITING_INPUT', sandboxQueued: false }),
    { needs: false, working: false, running: false });
  // Without them (an unknown phase reads as none), the status word decides.
  assert.deepEqual(row({ phase: 'LATER', status: 'PENDING' }), { needs: false, working: true, running: false });
  assert.deepEqual(row({ phase: 'LATER', status: 'RUNNING' }), { needs: false, working: true, running: true });
  assert.deepEqual(row({ status: 'FAILED' }), { needs: false, working: false, running: false });
  assert.deepEqual(row({ status: 'AWAITING_INPUT', pendingApprovals: 2 }), { needs: true, working: false, running: false });
});

test('a folder lights for a session in it running a task it created, though the session itself is idle', () => {
  const at = new Date('2026-11-30T00:00:00Z');
  const session = (id: string, folderId: string | null): ListingSession => ({
    id, folderId, pinnedAt: null, listedAt: at, createdAt: at, lastTurnAt: at, projectId: null, completedAt: null,
    row: FIXTURE.rows.none,
  });
  const build = (tasks?: ReadonlySet<string>) => buildSessionListing({
    view: 'open', workspaceId: 'here', folderId: null,
    sessions: [session('idle-with-task', 'runner'), session('plain', 'quiet'), session('loose-with-task', null)],
    coordinators: new Map(), folders: [{ id: 'runner', name: 'Orbit Runner' }, { id: 'quiet', name: 'Quiet' }],
    activity: { needsYou: new Set(), running: new Set(), jobs: new Set(), ...(tasks ? { tasks } : {}) },
  }).folders.map((f) => [f.folderId, f.running]);
  assert.deepEqual(build(new Set(['idle-with-task', 'loose-with-task'])), [['runner', true], ['quiet', false]]);
  // Without the set (an older caller), only the sessions' own activity counts.
  assert.deepEqual(build(), [['runner', false], ['quiet', false]]);
});

test('a folder shows the queued clock when a session in it has a queued turn, plain or gated', () => {
  const at = new Date('2026-12-15T00:00:00Z');
  const session = (id: string, folderId: string | null, row: ListingRowFacts): ListingSession => ({
    id, folderId, pinnedAt: null, listedAt: at, createdAt: at, lastTurnAt: at, projectId: null, completedAt: null, row,
  });
  const build = (rows: ListingSession[]) => buildSessionListing({
    view: 'open', workspaceId: 'here', folderId: null,
    sessions: rows,
    coordinators: new Map(), folders: [{ id: 'release', name: 'Release' }, { id: 'quiet', name: 'Quiet' }],
    activity: { needsYou: new Set(), running: new Set(), jobs: new Set() },
  }).folders.map((f) => [f.folderId, f.queued]);
  const plain = { status: 'PENDING', phase: 'PENDING', released: false };
  assert.deepEqual(build([session('queued', 'release', plain), session('idle', 'quiet', { status: 'AWAITING_INPUT', phase: 'IDLE', released: false })]),
    [['quiet', false], ['release', true]]);
  // An armed retry is PENDING in phase but its word is not a queued turn.
  assert.deepEqual(build([session('retry', 'release', { status: 'AWAITING_INPUT', phase: 'PENDING', released: false })]),
    [['quiet', false], ['release', false]]);
  assert.deepEqual(build([session('legacy', 'release', { status: 'QUEUED' })]), [['quiet', false], ['release', true]]);
});

test('listingRowIsQueued reads a queued turn the way the session row does', () => {
  assert.equal(listingRowIsQueued({ status: 'PENDING', phase: 'PENDING' }), true);
  assert.equal(listingRowIsQueued({ status: 'QUEUED' }), true);
  assert.equal(listingRowIsQueued({ status: 'AWAITING_INPUT', phase: 'PENDING' }), false);
  assert.equal(listingRowIsQueued({ status: 'RUNNING', phase: 'RUNNING' }), false);
});

test('a folder waits when a session in it is held by a full runner (board queue-on-folder-and-workspace)', () => {
  const at = new Date('2026-12-03T00:00:00Z');
  const session = (id: string, folderId: string | null): ListingSession => ({
    id, folderId, pinnedAt: null, listedAt: at, createdAt: at, lastTurnAt: at, projectId: null, completedAt: null,
    row: FIXTURE.rows.none,
  });
  const build = (capacityHeld?: ReadonlySet<string>) => buildSessionListing({
    view: 'open', workspaceId: 'here', folderId: null,
    sessions: [session('held', 'release'), session('plain', 'quiet'), session('loose-held', null)],
    coordinators: new Map(), folders: [{ id: 'release', name: 'Release' }, { id: 'quiet', name: 'Quiet' }],
    activity: { needsYou: new Set(), running: new Set(), jobs: new Set(), ...(capacityHeld ? { capacityHeld } : {}) },
  }).folders.map((f) => [f.folderId, f.waiting]);
  assert.deepEqual(build(new Set(['held', 'loose-held'])), [['quiet', false], ['release', true]]);
  // Without the set (an older caller), no folder waits.
  assert.deepEqual(build(), [['quiet', false], ['release', false]]);
});

test('a project with a failed coordinator (no retry) or paused COORDINATOR_ENDED lands in Needs you', () => {
  const older = new Date('2026-12-01T00:00:00Z');
  const newer = new Date('2026-12-02T00:00:00Z');
  const coord = (id: string, projectId: string, folderId: string | null, row: ListingRowFacts): ListingSession => ({
    id, folderId, pinnedAt: null, listedAt: older, createdAt: older, lastTurnAt: older, projectId, completedAt: null, row,
  });
  const worker = (id: string, projectId: string): ListingSession => ({
    id, folderId: null, pinnedAt: null, listedAt: older, createdAt: older, lastTurnAt: older, projectId, completedAt: null,
    row: FIXTURE.rows.none,
  });
  const plain: ListingSession = {
    id: 'plain-newer', folderId: null, pinnedAt: null, listedAt: newer, createdAt: newer, lastTurnAt: newer,
    projectId: null, completedAt: null, row: FIXTURE.rows.none,
  };
  const failedRow: ListingRowFacts = { phase: 'IDLE', released: true, lastTurnOutcome: 'FAILED', endReason: null, retryAt: null };
  const retryingRow: ListingRowFacts = { ...failedRow, retryAt: new Date('2026-12-09T12:00:00Z'), status: 'FAILED' };
  const plainFailed: ListingSession = {
    id: 'plain-failed', folderId: null, pinnedAt: null, listedAt: newer, createdAt: newer, lastTurnAt: newer,
    projectId: null, completedAt: null, row: failedRow,
  };
  const built = buildSessionListing({
    view: 'open',
    workspaceId: 'here',
    folderId: null,
    sessions: [
      plain,
      plainFailed,
      coord('c-failed', 'p-failed', null, failedRow),
      worker('w-failed', 'p-failed'),
      coord('c-retrying', 'p-retrying', null, retryingRow),
      worker('w-ended', 'p-ended'),
      worker('w-ended-folder', 'p-ended-folder'),
    ],
    coordinators: new Map<string, ListingCoordinator | null>([
      ['p-failed', { id: 'c-failed', workspaceId: 'here', folderId: null, pinnedAt: null, createdAt: older }],
      ['p-retrying', { id: 'c-retrying', workspaceId: 'here', folderId: null, pinnedAt: null, createdAt: older }],
      ['p-ended', { id: 'c-ended', workspaceId: 'here', folderId: null, pinnedAt: null, createdAt: older }],
      ['p-ended-folder', { id: 'c-ended-folder', workspaceId: 'here', folderId: 'f1', pinnedAt: null, createdAt: older }],
    ]),
    folders: [{ id: 'f1', name: 'Ops' }],
    pausedCoordinatorEnded: new Set(['p-ended', 'p-ended-folder']),
    activity: { needsYou: new Set(), running: new Set(), jobs: new Set() },
  });
  const byId = new Map(built.entries.map((e) => [e.id, e.section]));
  assert.equal(byId.get('p-failed'), 1, 'failed coordinator project lands in Needs you');
  assert.equal(byId.get('p-ended'), 1, 'COORDINATOR_ENDED paused project lands in Needs you');
  assert.equal(byId.get('p-retrying'), 4, 'retrying coordinator stays out of Needs you');
  assert.equal(byId.get('plain-newer'), 4, 'healthy newer plain session stays in Today behind Needs you');
  assert.equal(byId.get('plain-failed'), 4, 'failed plain session stays in its date section, not Needs you');
  assert.equal(built.folders.find((f) => f.folderId === 'f1')?.needsYou, 0, 'folder badge counts pending approvals only, matching iOS');
});

test('a folder previews the session that needs you, then one running, then the newest (SessionFolderGrouping.preview)', () => {
  const at = (hour: number) => new Date(`2026-12-03T${String(hour).padStart(2, '0')}:00:00Z`);
  const session = (id: string, listedAt: Date | null, more: Partial<ListingSession> = {}): ListingSession => ({
    id, folderId: 'f', pinnedAt: null, listedAt, createdAt: at(1), lastTurnAt: null, projectId: null, completedAt: null,
    title: id, row: FIXTURE.rows.none, ...more,
  });
  const none = { needsYou: new Set<string>(), running: new Set<string>(), jobs: new Set<string>() };
  const sessions = [session('old-asks', at(2)), session('runs', at(3)), session('jobs', at(4)), session('idle-newest', at(9))];

  assert.equal(folderPreview([], none), null, 'an empty folder');
  assert.deepEqual(folderPreview(sessions, { ...none, needsYou: new Set(['old-asks']), running: new Set(['runs']) }),
    { title: 'old-asks', timestamp: null, needsYou: true }, 'needs you first, with no timestamp');
  assert.deepEqual(folderPreview(sessions, { ...none, running: new Set(['runs']), jobs: new Set(['jobs']) }),
    { title: 'jobs', timestamp: at(4).toISOString(), needsYou: false }, 'then the newest running or with a job moving');
  assert.deepEqual(folderPreview(sessions, none),
    { title: 'idle-newest', timestamp: at(9).toISOString(), needsYou: false }, 'else the newest of all');
  assert.deepEqual(folderPreview(sessions, null),
    { title: 'idle-newest', timestamp: at(9).toISOString(), needsYou: false }, 'without activity, the newest');

  // listedAt ?? lastTurnAt ?? updatedAt ?? createdAt dates it; a blank title is Untitled session.
  const clocks = [
    session('turned', null, { lastTurnAt: at(5) }),
    session('updated', null, { updatedAt: at(6), title: '  \n ' }),
    session('created', null, { createdAt: at(4) }),
  ];
  assert.deepEqual(folderPreview(clocks, none), { title: 'Untitled session', timestamp: at(6).toISOString(), needsYou: false });
  assert.deepEqual(folderPreview([session('padded', at(2), { title: '  Fix it  ' })], none)?.title, 'Fix it');
});

test('a folder counts the sessions a full runner holds, and none while one in it runs or has a job', () => {
  const at = new Date('2026-12-03T00:00:00Z');
  const session = (id: string, folderId: string): ListingSession => ({
    id, folderId, pinnedAt: null, listedAt: at, createdAt: at, lastTurnAt: at, projectId: null, completedAt: null,
    row: FIXTURE.rows.none,
  });
  const build = (running: string[], jobs: string[], capacityHeld?: string[]) => buildSessionListing({
    view: 'open', workspaceId: 'here', folderId: null,
    sessions: [session('h1', 'a'), session('h2', 'a'), session('busy', 'a'), session('h3', 'b')],
    coordinators: new Map(), folders: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }],
    activity: { needsYou: new Set(), running: new Set(running), jobs: new Set(jobs), ...(capacityHeld ? { capacityHeld: new Set(capacityHeld) } : {}) },
  }).folders.map((f) => [f.folderId, f.waitingCount, f.waiting]);
  assert.deepEqual(build([], [], ['h1', 'h2', 'h3']), [['a', 2, true], ['b', 1, true]]);
  assert.deepEqual(build(['busy'], [], ['h1', 'h2', 'h3']), [['a', 0, true], ['b', 1, true]], 'running: no count, the boolean kept');
  assert.deepEqual(build([], ['busy'], ['h1', 'h2', 'h3']), [['a', 0, true], ['b', 1, true]], 'a job moving counts as running');
  assert.deepEqual(build([], []), [['a', 0, false], ['b', 0, false]], 'without the set, none');
});
