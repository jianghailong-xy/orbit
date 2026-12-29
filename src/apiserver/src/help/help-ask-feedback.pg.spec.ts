/**
 * The guide's Send feedback card (docs/guide-in-ask-design.md §4.9; help/help-ask-feedback.ts, migration 2483), held
 * against the production apiserver — `build/main.js`, the whole AppModule — over a real PostgreSQL that
 * `scripts/run-pg-spec.sh` migrates from empty, with DeepSeek played by a stub on 127.0.0.1:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/help/help-ask-feedback.pg.spec.ts
 *
 * Accounts: `admin` (ADMIN, the instance's longest-standing), `member` and `stranger` (MEMBER).
 *
 *   1. an offered card writes nothing and names who would receive it; a proposal that cannot be read, or that says
 *      nothing, gives no card and tells the person so;
 *   2. nothing but the person's own press sends it: an access token, a request on a session's behalf and another
 *      account are refused, a body that is not a report is refused, and no row or task is written;
 *   3. Send makes one ordinary task in the admin's own list, not started, from the words as edited, with keys taken
 *      out; a second press, and two at once, make no other; the card reads sent and the model is told so;
 *   4. a row whose task was never made, or was made but not recorded, is sent again from its saved words, whatever the
 *      second press says, and makes one task; a report that redaction lengthened can be sent again too;
 *   5. an admin's own feedback is a task of their own; with no enabled admin a report is refused, and not kept;
 *   6. both daily limits refuse, and write nothing;
 *   7. an Ask made with an access token is told of no actions and gets no card.
 *
 * Not destructive: every row belongs to accounts this run creates.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { toUuid, uuidToBase62 } from '@orbit/shared';
import { Client } from 'pg';

import { PAT_SCOPES, PatService } from '../auth/pat.service';
import { call, startApiserver, type Apiserver, type Reply } from '../auth/pat-test-apiserver';
import { hashPassword } from '../common/crypto.util';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { startDeepSeekStub } from '../test-support/deepseek-stub';
import '../test-support/daemon-routes-over-http';
import { FEEDBACK_PER_ADMIN, FEEDBACK_PER_SENDER } from './help-ask-feedback';

const URL_ = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
const KEY = 'sk-proj-Ab12Cd34Ef56Gh78Ij90Kl12Mn34';
const BUG = { kind: 'send-feedback', feedback: 'bug', title: 'Merge spins', did: 'Pressed Merge', happened: 'It spins' };
const propose = (action: object) => `Here is the report.\n<orbit_action>${JSON.stringify(action)}</orbit_action>`;

test('the Send feedback card: one task in an admin\'s list, and only by the person\'s own press', {
  skip: !URL_, concurrency: 1, timeout: 600_000,
}, async (t) => {
  const url = URL_!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const db = prismaClientFor(url);
  let scripted = propose(BUG);
  const deepSeek = await startDeepSeekStub(() => scripted);
  let server: Apiserver | undefined;
  t.after(async () => {
    await server?.stop();
    await deepSeek.stop();
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });

  const account = async (name: string, role: 'ADMIN' | 'MEMBER', createdAt?: string) => {
    const id = randomUUID();
    const password = `pw-${name}-${RUN}`;
    const email = `${name}-${RUN}@guide-feedback.invalid`;
    await sql.query(
      `INSERT INTO "user" (id, email, name, password_hash, role, created_at) VALUES ($1, $2, $3, $4, $5, COALESCE($6::timestamp, now()))`,
      [id, email, `${name} ${RUN}`, hashPassword(password), role, createdAt ?? null],
    );
    return { id, email, password, name: `${name} ${RUN}` };
  };
  const admin = await account('admin', 'ADMIN', '1990-01-01T00:00:00Z');
  const member = await account('member', 'MEMBER');
  const stranger = await account('stranger', 'MEMBER');
  server = await startApiserver(url, `guide-feedback-${randomUUID()}`, { DEEPSEEK_API_KEY: 'test-deepseek-key', DEEPSEEK_BASE_URL: deepSeek.url });
  const api = (method: string, route: string, bearer?: string, body?: unknown, headers?: Record<string, string>): Promise<Reply> =>
    call(server!, method, `/api${route}`, bearer, body, headers);
  const signIn = async (who: { email: string; password: string }) => {
    const reply = await api('POST', '/auth/login', undefined, { email: who.email, password: who.password });
    assert.equal(reply.status, 201, reply.text);
    return reply.json.accessToken as string;
  };
  const [adminToken, memberToken, strangerToken] = [await signIn(admin), await signIn(member), await signIn(stranger)];
  const pat = (await new PatService(db as unknown as PrismaService)
    .issue(member.id, { name: 'every scope', scopes: [...PAT_SCOPES], expiresInDays: 90, createdVia: 'WEB' })).token;

  const ask = async (bearer: string, answer = propose(BUG)) => {
    scripted = answer;
    const made = await api('POST', '/help/ask', bearer, { content: 'Merge is broken', page: { route: '/sessions/abc', label: 'Session', errors: [] } });
    assert.equal(made.status, 201, made.text);
    for (let i = 0; i < 200; i++) {
      const read = await api('GET', `/help/ask/${made.json.id}`, bearer);
      if (read.json?.status !== 'working') return read.json;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error('the Ask was not answered');
  };
  const rows = async () => Number((await sql.query('SELECT count(*) AS n FROM help_ask_feedback WHERE owner_id = ANY($1::uuid[])', [[admin.id, member.id, stranger.id]])).rows[0].n);
  const tasksOf = async (ownerId: string) => (await sql.query('SELECT * FROM task WHERE owner_id = $1::uuid ORDER BY created_at', [ownerId])).rows;
  const body = { feedback: 'bug', title: 'Merge spins forever', report: `What happened\nIt spins with ${KEY}`, includePage: true };
  const send = (made: any, bearer: string, sent: unknown = body, headers?: Record<string, string>) =>
    api('POST', `/help/ask/${made.id}/feedback/${made.feedback[0].id}`, bearer, sent, { 'x-orbit-client': 'web/0.2.5', ...headers });

  let made: any;
  await t.test('1. an offered card writes nothing; an unreadable or empty one says so', async () => {
    made = await ask(memberToken);
    assert.equal(made.messages[1].text, 'Here is the report.');
    assert.equal(made.feedback.length, 1);
    const [card] = made.feedback;
    assert.equal(toUuid(made.messages[1].card.feedbackId), toUuid(card.id), 'the answer names its card');
    assert.deepEqual([card.state, card.feedback, card.title, card.to, card.taskId], ['offered', 'bug', 'Merge spins', { name: admin.name, self: false }, null]);
    assert.match(card.report, /^What I did\nPressed Merge\n\nWhat happened\nIt spins\n\nWhat I expected\nNot given/u);
    for (const answer of ['Here it is.\n<orbit_action>{"kind":"send-feedback","title":"Mer', propose({ kind: 'send-feedback', feedback: 'bug', title: 'x' })]) {
      const lost = await ask(memberToken, answer);
      assert.deepEqual(lost.feedback, []);
      assert.match(lost.messages[1].text, /The report could not be drafted\. Ask again to retry\.$/u);
      assert.ok(!lost.messages[1].text.includes('orbit_action'));
    }
    // Asked and offered at once: the question stands and the card waits for its answer, with nothing said to be lost.
    const asking = await ask(memberToken, propose(BUG).replace('Here is the report.', 'Does it happen every time?'));
    assert.deepEqual([asking.feedback, asking.messages[1].text], [[], 'Does it happen every time?']);
    assert.equal(await rows(), 0);
  });

  await t.test('2. nothing but the person\'s own press sends it', async () => {
    const before = (await tasksOf(admin.id)).length;
    assert.equal((await send(made, pat)).status, 403);
    assert.equal((await send(made, memberToken, body, { 'x-orbit-session-id': randomUUID() })).status, 403);
    assert.equal((await send(made, strangerToken)).status, 404);
    assert.equal((await api('POST', `/help/ask/${made.id}/feedback/${uuidToBase62(randomUUID())}`, memberToken, body)).status, 404);
    for (const wrong of [{}, { ...body, feedback: 'praise' }, { ...body, title: ' ' }, { ...body, title: 'x'.repeat(121) }, { ...body, report: '' }, { ...body, report: 'x'.repeat(4_001) }, { ...body, includePage: 'yes' }]) {
      assert.equal((await send(made, memberToken, wrong)).status, 400, JSON.stringify(wrong).slice(0, 80));
    }
    assert.equal(await rows(), 0);
    assert.equal((await tasksOf(admin.id)).length, before);
  });

  await t.test('3. Send makes one task in the admin\'s list, however often it is pressed', async () => {
    const before = (await tasksOf(admin.id)).length;
    const pressed = await Promise.all([send(made, memberToken), send(made, memberToken)]);
    for (const reply of [...pressed, await send(made, memberToken, { ...body, title: 'Another title' })]) assert.equal(reply.status, 200, reply.text);
    const tasks = await tasksOf(admin.id);
    assert.equal(tasks.length, before + 1);
    const task = tasks.at(-1);
    assert.equal(task.title, 'Bug: Merge spins forever');
    assert.deepEqual([task.status, task.assignee_id, task.auto_run_when_ready, task.creator_id, task.completion_criterion, task.labels],
      ['OPEN', null, false, member.id, 'OWNER_CONFIRMED', ['feedback']]);
    assert.ok(task.description.startsWith(`\`${member.name} (${member.email})\` sent this report from the assistant.`), task.description);
    assert.ok(task.description.includes('Page: `Session`') && !task.description.includes('/sessions/abc') && task.description.includes('Orbit: `web/0.2.5`'));
    assert.ok(!task.description.includes(KEY), 'the key is taken out');
    const read = (await api('GET', `/help/ask/${made.id}`, memberToken)).json;
    assert.deepEqual([read.feedback[0].state, read.feedback[0].title, read.feedback[0].taskId], ['sent', 'Merge spins forever', null]);
    assert.ok(!read.feedback[0].report.includes(KEY), 'the card shows the words as sent');
    scripted = 'Anything else?';
    await api('POST', `/help/ask/${made.id}/messages`, memberToken, { content: 'Thanks' });
    for (let i = 0; i < 100 && !JSON.stringify(deepSeek.calls.at(-1)).includes('Thanks'); i++) await new Promise((resolve) => setTimeout(resolve, 100));
    const prompt = (deepSeek.calls.at(-1)!.body.messages ?? []).map((m) => m.content).join('\n');
    assert.ok(prompt.includes('[{"feedback":"bug","title":"Merge spins forever","sent":true}]'), 'the model is told it was sent');
  });

  await t.test('4. a saved report whose task was never made is sent from its saved words', async () => {
    const saved = await ask(memberToken);
    const id = toUuid(saved.feedback[0].id);
    await sql.query(
      `INSERT INTO help_ask_feedback (id, ask_id, owner_id, admin_id, kind, title, report, description) VALUES ($1, $2, $3, $4, 'bug', 'Saved title', 'Saved words', 'Saved description')`,
      [id, toUuid(saved.id), member.id, admin.id],
    );
    assert.equal((await api('GET', `/help/ask/${saved.id}`, memberToken)).json.feedback[0].state, 'saved');
    const reply = await send(saved, memberToken);
    assert.equal(reply.status, 200, reply.text);
    assert.equal(reply.json.feedback[0].state, 'sent');
    const task = (await tasksOf(admin.id)).at(-1);
    assert.deepEqual([task.title, task.description], ['Bug: Saved title', 'Saved description']);

    const long = await ask(memberToken);
    assert.equal((await send(long, memberToken, { ...body, report: 'password=a\n'.repeat(360) })).status, 200);
    const count = (await tasksOf(admin.id)).length;
    await sql.query('UPDATE help_ask_feedback SET task_id = NULL, sent_at = NULL WHERE id = $1', [toUuid(long.feedback[0].id)]);
    const kept = (await api('GET', `/help/ask/${long.id}`, memberToken)).json.feedback[0];
    assert.deepEqual([kept.state, kept.report.length], ['saved', 4_000]);
    const again = await send(long, memberToken, { feedback: kept.feedback, title: kept.title, report: kept.report, includePage: true });
    assert.deepEqual([again.status, again.json.feedback?.[0].state], [200, 'sent'], again.text);
    assert.equal((await tasksOf(admin.id)).length, count, 'the task already made is the one it gets');
  });

  await t.test('5. an admin\'s own feedback is a task of their own', async () => {
    const own = await ask(adminToken, propose({ kind: 'send-feedback', feedback: 'request', title: 'Saved checks', wish: 'One press' }));
    assert.deepEqual(own.feedback[0].to, { name: admin.name, self: true });
    const reply = await send(own, adminToken, { feedback: 'request', title: 'Saved checks', report: 'One press', includePage: false });
    assert.equal(reply.status, 200, reply.text);
    const task = (await tasksOf(admin.id)).at(-1);
    assert.deepEqual([task.title, task.creator_id, toUuid(reply.json.feedback[0].taskId)], ['Feature request: Saved checks', admin.id, task.id]);
    assert.ok(!task.description.includes('Page:'), 'the page was left out');

    const orphan = await ask(memberToken);
    const before = await rows();
    await sql.query('UPDATE "user" SET disabled_at = now() WHERE id = $1', [admin.id]);
    const refused = await send(orphan, memberToken);
    const read = (await api('GET', `/help/ask/${orphan.id}`, memberToken)).json.feedback[0];
    await sql.query('UPDATE "user" SET disabled_at = NULL WHERE id = $1', [admin.id]);
    assert.deepEqual([refused.status, refused.json.code, read.to, read.state], [503, 'FEEDBACK_NO_ADMIN', null, 'offered']);
    assert.equal(await rows(), before);
  });

  await t.test('6. both daily limits refuse, and write nothing', async () => {
    const fill = (owner: string, askId: string, count: number) => sql.query(
      `INSERT INTO help_ask_feedback (id, ask_id, owner_id, admin_id, kind, title, report, description, sent_at)
       SELECT gen_random_uuid(), $1::uuid, $2::uuid, $3::uuid, 'bug', 'x', 'x', 'x', now() FROM generate_series(1, $4::int)`,
      [askId, owner, admin.id, count]);
    const next = await ask(memberToken);
    await fill(member.id, toUuid(next.id), FEEDBACK_PER_SENDER);
    const before = await rows();
    const mine = await send(next, memberToken);
    assert.deepEqual([mine.status, mine.json.code], [429, 'FEEDBACK_SENDER_LIMIT']);
    assert.equal(await rows(), before);
    const other = await ask(strangerToken);
    assert.equal(other.feedback[0].state, 'offered');
    await fill(member.id, toUuid(next.id), FEEDBACK_PER_ADMIN);
    const theirs = await send(other, strangerToken);
    assert.deepEqual([theirs.status, theirs.json.code], [429, 'FEEDBACK_ADMIN_LIMIT']);
    assert.equal(await rows(), before + FEEDBACK_PER_ADMIN);
  });

  await t.test('7. an Ask made with an access token gets no card', async () => {
    const byToken = await ask(pat);
    assert.deepEqual(byToken.feedback, []);
    assert.equal(byToken.messages[1].card, undefined);
    assert.equal(byToken.messages[1].text, 'Here is the report.');
  });
});
