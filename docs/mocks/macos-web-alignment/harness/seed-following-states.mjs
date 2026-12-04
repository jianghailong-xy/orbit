// The Following states no picture covered (task 358Gy5QkQbp8vRKbtyqSK, owner ruling D of 2026-12-03): a watch that
// resumes a session, and a delivery that is retrying, one whose wake was withdrawn, and one that was not delivered.
// Run after the Following card pages are shot (run.sh), so their pictures stay as they are; only the pages of
// pages.mjs FOLLOWING_STATE_PAGES are shot after it.
//
//   DATABASE_URL=… API=http://127.0.0.1:<port> OUT=<dir with seed.json> node seed-following-states.mjs
//
// Every watch is made at the owner's own door (POST /watches, action RESUME_SESSION with the session it wakes), and
// three of the four states are ones the server reaches itself: a live watch that resumes a session, a wake the owner
// withdraws from the session's queue (DELETE /sessions/:id/turns/:turnId, the turn's id read from its table), and a
// wake refused because its session was moved to Completed (POST /sessions/:id/complete). A failed attempt with more to come is the one nobody can cause
// from a door (a database or network fault), so it is written as the delivery worker writes one (`afterFailedAttempt`
// in watch-delivery.service.ts): two attempts, the next one a day away so no worker takes it before the shots.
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
const { toUuid, uuidToBase62 } = require('@orbit/shared');

let token = '';
// A 5xx is tried again (a busy host times transactions out); anything else is an answer.
async function http(method, path, body, tries = 4) {
  const res = await fetch(`${API}/api${path}`, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (res.status >= 500 && tries > 1) {
    await new Promise((r) => setTimeout(r, 2000));
    return http(method, path, body, tries - 1);
  }
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}: ${text.slice(0, 600)}`);
  return text ? JSON.parse(text) : null;
}
token = (await http('POST', '/auth/login', { email: seed.owner.email, password: seed.owner.password })).accessToken;

const DAY = 24 * 3600;
const pub = (id) => uuidToBase62(id);
const [router, , applePay, stripe] = seed.sessions.extra.map(pub);
const watch = (body) => http('POST', '/watches', { predicateVersion: 1, ttlSeconds: 7 * DAY, ...body });
// A session whose last turn has settled: holds at once, so the watch triggers when it is made.
const settled = { predicate: { kind: 'ALL', over: 'ALL_TARGETS', leaf: 'SESSION_TURN_SETTLED' }, targets: [{ kind: 'SESSION', id: stripe }] };

// ── Retrying: a notification whose delivery failed twice and will be tried again ───────────────────
// Made first, so the not-delivered card is above it on Needs attention (newest first).
const retrying = await watch({ ...settled, action: 'NOTIFY_USER' });

// ── Not delivered: the session it wakes was moved to Completed, and a watch does not reopen it ─────
await http('POST', `/sessions/${applePay}/complete`, {});
const refused = await watch({ ...settled, action: 'RESUME_SESSION', observerSessionId: applePay });

// ── Withdrawn: the wake was queued on its session, and the owner took it off the queue ─────────────
const withdrawn = await watch({ ...settled, action: 'RESUME_SESSION', observerSessionId: router });

// ── Resumes a session: live, waiting on the task Apple Pay, which is still running ─────────────────
const resume = await watch({
  predicate: { kind: 'ALL', over: 'ALL_TARGETS', leaf: 'TASK_DONE' },
  targets: [{ kind: 'TASK', id: seed.pub.tasks[1] }],
  action: 'RESUME_SESSION',
  observerSessionId: seed.pub.sessions.checkout,
});

const read = (id) => http('GET', `/watches/${id}`);
const lastDelivery = (w) => w.matches.at(-1)?.deliveries?.at(-1);
async function until(what, check) {
  for (let i = 0; i < 60; i++) {
    const hit = await check();
    if (hit) return hit;
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error(`${what}: not reached after 2 minutes`);
}

// The worker queues the wake on the router session; the owner withdraws it from there. The owner's queue read leaves
// a watch's wake out (it carries nobody's words), so its turn id is read from the table the worker wrote it to.
await until('the wake queued', async () => lastDelivery(await read(withdrawn.id))?.state === 'DELIVERED');
const db = new Client({ connectionString: DATABASE_URL.replace(/\?.*$/, '') });
await db.connect();
const { rows: [wake] } = await db.query(
  `SELECT id FROM conversation_turn WHERE session_id = $1::uuid AND client_turn_id LIKE $2 AND status = 'PENDING'`,
  [seed.sessions.extra[0], `watch:${toUuid(withdrawn.id)}:%`],
);
if (!wake) throw new Error('no queued wake on the router session');
await http('DELETE', `/sessions/${router}/turns/${wake.id}`);

// The retrying notification: the worker delivered it at once; it is written back to a failed second attempt.
await until('the notification sent', async () => lastDelivery(await read(retrying.id))?.state === 'DELIVERED');
const moved = await db.query(
  `UPDATE watch_delivery d SET state = 'PENDING', attempts = 2, delivered_at = NULL,
          last_error = 'Connection terminated due to connection timeout', next_attempt_at = now() + interval '1 day',
          lease_owner = NULL, lease_generation = NULL, lease_deadline_at = NULL, updated_at = now()
     FROM watch_match m WHERE d.match_id = m.id AND m.watch_id = $1::uuid`,
  [toUuid(retrying.id)],
);
if (moved.rowCount !== 1) throw new Error(`the retrying delivery was not found (${moved.rowCount})`);
await db.end();

const want = [
  [retrying.id, (w) => w.state === 'MATCHED' && lastDelivery(w)?.state === 'PENDING' && lastDelivery(w)?.attempts === 2],
  [refused.id, (w) => w.state === 'MATCHED' && lastDelivery(w)?.state === 'DEAD_LETTER'],
  [withdrawn.id, (w) => w.state === 'MATCHED' && lastDelivery(w)?.state === 'DEAD_LETTER' && /WAKE_WITHDRAWN/.test(lastDelivery(w)?.lastError ?? '')],
  [resume.id, (w) => w.state === 'ACTIVE'],
];
await until('every watch in its state', async () => {
  const rows = await Promise.all(want.map(([id]) => read(id)));
  if (want.some(([, ok], n) => !ok(rows[n]))) return null;
  for (const w of rows) console.log(w.id, w.state, w.action, JSON.stringify(lastDelivery(w) ?? null));
  return true;
});
console.log('following states seeded');
