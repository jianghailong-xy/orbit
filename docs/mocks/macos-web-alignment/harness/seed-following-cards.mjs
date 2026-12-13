// The Following cards no board page shows (task 3589zuCVAUraeO1Kouzm8): watches for the Needs attention and
// Triggered history tabs, a watch over five targets, and conditions in the newer grammars (predicateVersion 2 to 4).
// Run after the board's own pages are shot (run.sh), so their pictures and their baseline stay as they are; only the
// `following-*` pages of pages.mjs (FOLLOWING_CARD_PAGES) are shot after it.
//
//   DATABASE_URL=… API=http://127.0.0.1:<port> OUT=<dir with seed.json> node seed-following-cards.mjs
//
// Every watch is made at the owner's own door (POST /watches), and every state is one the server reaches itself: a
// match, a Stop, a deleted target (DELETE /tasks/:id), and an expiry, which the evaluator decides once the watch's
// dates are moved a day back (the one write past a door: nobody can make an hour pass).
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const require = createRequire(join(HERE, '../../../../src/apiserver/package.json'));
const { Client } = require('pg');

const API = process.env.API;
const OUT = process.env.OUT;
const DATABASE_URL = process.env.DATABASE_URL;
if (!API || !OUT || !DATABASE_URL) throw new Error('API, OUT and DATABASE_URL are required');
const seed = JSON.parse(readFileSync(join(OUT, 'seed.json'), 'utf8'));

let token = '';
async function http(method, path, body) {
  const res = await fetch(`${API}/api${path}`, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}: ${text.slice(0, 600)}`);
  return text ? JSON.parse(text) : null;
}
token = (await http('POST', '/auth/login', { email: seed.owner.email, password: seed.owner.password })).accessToken;

const DAY = 24 * 3600;
const leaf = (kind, name, params) => ({ kind, over: 'ALL_TARGETS', leaf: name, ...(params ? { params } : {}) });
const watch = (predicateVersion, predicate, targets) =>
  http('POST', '/watches', { predicateVersion, predicate, targets, action: 'NOTIFY_USER', ttlSeconds: 7 * DAY });
const task = (id) => ({ kind: 'TASK', id });
const session = (id) => ({ kind: 'SESSION', id });
const newTask = async (title) =>
  (await http('POST', '/tasks', { title, description: title, assigneeId: seed.pub.workspaces.api, completionCriterion: 'EXECUTABLE', acceptanceCommand: 'true', acceptanceExpectedExitCode: 0 })).id;
const loose = (await http('GET', '/tasks')).filter((t) => !t.projectId).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
if (loose.length < 4) throw new Error(`expected the board's loose tasks, found ${loose.length}`);

// ── Triggered history ────────────────────────────────────────────────────────────────────────────
// Made before the watch that triggers and stopped after it, so the tab's order (newest end first) is not the order
// the watches were made in.
const stopped = await watch(1, leaf('ALL', 'TASK_TERMINAL'), [task(seed.pub.tasks[2])]);
// Version 4's leaf: the session's turn is over and nothing it started runs, so this triggers at once.
const quiescent = await watch(4, leaf('ALL', 'SESSION_QUIESCENT'), [session(seed.pub.sessions.docs)]);

// ── Needs attention ──────────────────────────────────────────────────────────────────────────────
// Expires with nobody told: a version 3 leaf over a session that has no job.
const expiring = await watch(3, leaf('ANY', 'SESSION_JOB_NO_OUTPUT_FOR', { seconds: 600 }), [session(seed.pub.sessions.migrate)]);
// A live watch that lost one of its four targets: a version 2 quorum.
const quorum = await watch(2, { kind: 'AT_LEAST', count: 2, over: 'ALL_TARGETS', leaf: 'TASK_DONE' }, loose.slice(0, 4).map((t) => task(t.id)));
// Every target deleted: a version 2 leaf with its parameter.
const doomed = await newTask('Draft the refunds runbook');
const unresolvable = await watch(2, leaf('ALL', 'TASK_NO_PROGRESS_FOR', { seconds: 6 * 3600 }), [task(doomed)]);

// ── Active ───────────────────────────────────────────────────────────────────────────────────────
// Two version 2 leaves in one condition, then a watch over more targets than a card names.
const marks = await watch(2, {
  kind: 'ANY_OF',
  operands: [leaf('ALL', 'TASK_PROGRESS_AT_LEAST', { percent: 80 }), leaf('ANY', 'TASK_NO_PROGRESS_FOR', { seconds: 6 * 3600 })],
}, loose.slice(4, 6).map((t) => task(t.id)));
const five = await watch(1, leaf('ALL', 'TASK_TERMINAL'), seed.pub.tasks.map(task));

// ── the states ───────────────────────────────────────────────────────────────────────────────────
await http('POST', `/watches/${stopped.id}/cancel`);
await http('DELETE', `/tasks/${loose[0].id}`);
await http('DELETE', `/tasks/${doomed}`);
const db = new Client({ connectionString: DATABASE_URL.replace(/\?.*$/, '') });
await db.connect();
const { toUuid } = require('@orbit/shared');
const moved = await db.query(
  `UPDATE watch SET created_at = now() - interval '27 hours', expires_at = now() - interval '3 hours',
          next_evaluate_at = now() - interval '3 hours' WHERE id = $1::uuid`,
  [toUuid(expiring.id)],
);
if (moved.rowCount !== 1) throw new Error('the expiring watch was not found');
await db.end();

// The evaluator looks every five seconds: wait until each watch stands where its card needs it.
const want = [
  [stopped.id, (w) => w.state === 'CANCELLED'],
  [quiescent.id, (w) => w.state === 'MATCHED' && w.matches.at(-1)?.deliveries?.[0]?.state === 'DELIVERED'],
  [expiring.id, (w) => w.state === 'EXPIRED'],
  [quorum.id, (w) => w.state === 'ACTIVE' && w.targets.filter((t) => t.state === 'GONE').length === 1],
  [unresolvable.id, (w) => w.state === 'UNRESOLVABLE'],
  [marks.id, (w) => w.state === 'ACTIVE'],
  [five.id, (w) => w.state === 'ACTIVE' && w.targets.length === 5],
];
let pending = want;
for (let i = 0; i < 60 && pending.length; i++) {
  await new Promise((r) => setTimeout(r, 2000));
  const rows = await Promise.all(want.map(([id]) => http('GET', `/watches/${id}`)));
  pending = want.filter(([, ok], n) => !ok(rows[n]));
  if (!pending.length) for (const w of rows) console.log(w.id, w.state, JSON.stringify(w.predicate));
}
if (pending.length) throw new Error(`watches not in their state after 2 minutes: ${pending.map(([id]) => id).join(', ')}`);
console.log('following cards seeded');
