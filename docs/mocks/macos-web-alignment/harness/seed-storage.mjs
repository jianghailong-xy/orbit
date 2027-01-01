// Settings → Storage, its Trash and the Drive nearly full (task 358hsWIsWo3Rz4qc4yEs2): rows in Trash and a quota the
// Drive almost fills. Run after every other page is shot (run.sh), so their pictures stay the board's own; only the
// pages of pages.mjs STORAGE_PAGES are shot after it.
//
//   DATABASE_URL=… API=http://127.0.0.1:<port> OUT=<dir with seed.json> node seed-storage.mjs
//
// Trash gets one row of each kind its list draws: a file the owner deleted, a folder with what is in it, two files an
// agent removed in one burst (one row, "2 items") and the earlier version a rewrite left. Deletes go through the
// owner's own door; an agent's delete and a rewrite have no door of the owner's, so they go through the server's
// DriveService, as the runner's Drive routes call it. The quota is the account's own column, as an administrator sets
// it, sized so the Drive reads about 92% full: the amber state of both the pill and the Storage page.
import { createRequire } from 'node:module';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const APISERVER = join(HERE, '../../../../src/apiserver');
const require = createRequire(join(APISERVER, 'package.json'));
const dist = (p) => require(join(APISERVER, 'dist', p));

const API = process.env.API;
const OUT = process.env.OUT;
const DATABASE_URL = process.env.DATABASE_URL;
if (!API || !OUT || !DATABASE_URL) throw new Error('API, OUT and DATABASE_URL are required');
const seed = JSON.parse(readFileSync(join(OUT, 'seed.json'), 'utf8'));
const { toUuid } = require('@orbit/shared');

let token = '';
async function http(method, path, body, headers = {}) {
  const res = await fetch(`${API}/api${path}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined && !(body instanceof Uint8Array) ? { 'content-type': 'application/json' } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : body instanceof Uint8Array ? body : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}: ${text.slice(0, 600)}`);
  return text ? JSON.parse(text) : null;
}
token = (await http('POST', '/auth/login', { email: seed.owner.email, password: seed.owner.password })).accessToken;

const { prismaClientFor } = dist('prisma/prisma-client.js');
const { DriveService, OWNER_WRITER } = dist('drive/drive.service.js');
const db = prismaClientFor(DATABASE_URL);
const drive = new DriveService(db);
const ownerId = seed.owner.id;

/** A file's bytes sent as one chunk of a new upload; answers the upload's id and the chunk list a commit names. */
async function staged(name, text, parentId) {
  const bytes = new TextEncoder().encode(text);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const open = await http('POST', '/drive/uploads', { name, size: bytes.length, ...(parentId ? { parentId } : {}) });
  await http('PUT', `/drive/uploads/${open.id}/chunks/0`, bytes, { 'content-type': 'application/octet-stream', 'x-orbit-chunk-sha256': sha256 });
  return { id: open.id, chunks: [{ idx: 0, sha256, size: bytes.length }] };
}
async function upload(name, text, parentId) {
  const { id } = await staged(name, text, parentId);
  return http('POST', `/drive/uploads/${id}/complete`);
}
const lines = (head, n) => `${head}\n${Array.from({ length: n }, (_, i) => `- line ${i + 1} of ${head}\n`).join('')}`;
const root = (await http('GET', '/drive/entries')).entries;
const named = (name) => root.find((e) => e.name === name) ?? (() => { throw new Error(`no ${name} in the Drive`); })();

// ── an earlier version: release-notes.md rewritten, the first text kept in Trash ────────────────
const notes = named('release-notes.md');
const rewrite = await staged('release-notes.md', '# Release notes\n\n- Exact discounted totals\n- Apple Pay at checkout\n', null);
await drive.commit(ownerId, {
  commitId: randomUUID(), entryId: toUuid(notes.id), handleId: toUuid(rewrite.id), mode: 'OVERWRITE',
  chunks: rewrite.chunks, stagingId: toUuid(rewrite.id), writer: OWNER_WRITER,
});

// ── a folder the owner deleted, with what is in it ──────────────────────────────────────────────
const drafts = await http('POST', '/drive/folders', { name: 'Drafts' });
await upload('checkout-copy.md', lines('Checkout copy', 12), drafts.id);
await upload('pricing-notes.md', lines('Pricing notes', 8), drafts.id);
await http('DELETE', `/drive/entries/${drafts.id}`);

// ── two files an agent removed in one burst: one row in Trash ───────────────────────────────────
const reports = named('Reports');
const exports = [await upload('export-2026-11-28.csv', lines('order,total', 20), reports.id), await upload('export-2026-11-29.csv', lines('order,total', 24), reports.id)];
const agent = { kind: 'AGENT', sessionId: seed.sessions.checkout, runnerId: seed.runners.studio };
for (const file of exports) await drive.moveToTrash(ownerId, toUuid(file.id), { writer: agent, burstKey: 'board-export-cleanup' });

// ── a file the owner deleted, last, so it heads the list ────────────────────────────────────────
const old = await upload('old-roadmap.txt', 'Q3: the v1 checkout\n', null);
await http('DELETE', `/drive/entries/${old.id}`);

// ── the quota: once the usage worker has counted all of it ──────────────────────────────────────
let usage;
for (let i = 0; ; i += 1) {
  usage = await http('GET', '/drive/usage');
  if (!usage.stale && usage.trashBytes > 0) break;
  if (i > 90) throw new Error(`the usage figure never settled: ${JSON.stringify(usage)}`);
  await new Promise((r) => setTimeout(r, 1000));
}
// The owner's personal account holds the quota, and its id is the owner's.
await db.account.update({ where: { id: ownerId }, data: { driveQuotaBytes: BigInt(Math.round(usage.driveBytes / 0.924)) } });
usage = await http('GET', '/drive/usage');
const trash = await http('GET', '/drive/trash');
console.log('usage', JSON.stringify(usage));
console.log('trash', trash.groups.map((g) => `${g.itemCount} item(s) ${g.version ? 'version' : g.items?.[0]?.name}`).join('; '));
await db.$disconnect();
console.log('storage seed done');
