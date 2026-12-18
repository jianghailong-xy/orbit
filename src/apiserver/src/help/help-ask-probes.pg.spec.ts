/**
 * The guide's machine checks (docs/guide-in-ask-design.md §4.4, §6; help/help-ask-probes.ts, migration 2320), held
 * against the production apiserver — `build/main.js`, the whole AppModule — over a real PostgreSQL that
 * `scripts/run-pg-spec.sh` migrates from empty, with DeepSeek played by a stub on 127.0.0.1:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/help/help-ask-probes.pg.spec.ts
 *
 * Two accounts. The owner's machines: `box` (online, declares guide-probe/v1, reports claude and codex, holds the
 * workspace `shop`), `old` (online, does not declare it), `asleep` (never beats); the stranger's: `theirs`, with a
 * workspace of its own. Against one server:
 *
 *   1. a request for anything but a named check on that machine is refused whole, GUIDE_CHECK_REFUSED: no collection
 *      is written and the machine's next heartbeat hands it nothing;
 *   2. a machine that is offline, outdated or not the person's is not asked, and a runner that does not declare
 *      guide-probe/v1 is never handed a collection, even one written for it;
 *   3. collecting, sending and discarding are the person's own presses: a personal access token and a request on a
 *      session's behalf are refused, and nothing is written;
 *   4. a collection is handed to its machine once, as named checks and nothing else; only that machine's answer, said
 *      to be redacted, is stored, and only the checks that were asked for; the person reads it, and the model sees
 *      none of it until they send it;
 *   5. Send puts it in front of the model, once; Discard deletes what was collected, and it never reaches the model;
 *   6. a check the model proposes becomes an offer the server writes for one of the person's machines; an Ask made
 *      with an access token is told of no actions and gets no card.
 *
 * Not destructive: every row belongs to accounts this run creates.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { GUIDE_PROBE_CAPABILITY, GUIDE_PROBE_REDACTION, toUuid, uuidToBase62 } from '@orbit/shared';
import { Client } from 'pg';

import { PAT_SCOPES, PatService } from '../auth/pat.service';
import { call, startApiserver, type Apiserver, type Reply } from '../auth/pat-test-apiserver';
import { hashPassword } from '../common/crypto.util';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { startDeepSeekStub, type DeepSeekStubCall } from '../test-support/deepseek-stub';
import '../test-support/daemon-routes-over-http';

const URL_ = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
const ENGINES = [
  { engine: 'claude', installed: true, auth: 'yes', version: '2.3.0' },
  { engine: 'codex', installed: true, auth: 'no', version: '0.169.0' },
];
/** A line only the machine could have written, to look for in what the model is sent. */
const LOG_LINE = `spawn claude: exit 1 · cannot write [path]/.claude/settings.json (${RUN})`;
const DISCARDED_LINE = `this one was discarded (${RUN})`;

const lastUser = (c: DeepSeekStubCall) => [...(c.body.messages ?? [])].reverse().find((m) => m.role === 'user')?.content ?? '';
const promptOf = (c: DeepSeekStubCall) => (c.body.messages ?? []).filter((m) => m.role === 'system').map((m) => m.content).join('\n');

test('the guide\'s machine checks: named checks only, the person\'s own presses, nothing to the model before Send', {
  skip: !URL_, concurrency: 1, timeout: 900_000,
}, async (t) => {
  const url = URL_!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const db = prismaClientFor(url);
  /** What the model answers the next question with, when a case sets it. */
  let scripted: string | null = null;
  const deepSeek = await startDeepSeekStub((c) => scripted ?? `Answer to: ${lastUser(c)}`);
  let server: Apiserver | undefined;
  t.after(async () => {
    await server?.stop();
    await deepSeek.stop();
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });

  const account = async (name: string) => {
    const id = randomUUID();
    const password = `pw-${name}-${RUN}`;
    const email = `${name}-${RUN}@guide-checks.invalid`;
    await sql.query(`INSERT INTO "user" (id, email, name, password_hash, role) VALUES ($1, $2, $3, $4, 'MEMBER')`,
      [id, email, name, hashPassword(password)]);
    return { id, email, password };
  };
  const owner = await account('owner');
  const stranger = await account('stranger');

  server = await startApiserver(url, `guide-checks-${randomUUID()}`, { DEEPSEEK_API_KEY: 'test-deepseek-key', DEEPSEEK_BASE_URL: deepSeek.url });
  const api = (method: string, route: string, bearer?: string, body?: unknown, headers?: Record<string, string>): Promise<Reply> =>
    call(server!, method, `/api${route}`, bearer, body, headers);
  const signIn = async (who: { email: string; password: string }) => {
    const reply = await api('POST', '/auth/login', undefined, { email: who.email, password: who.password });
    assert.equal(reply.status, 201, reply.text);
    return reply.json.accessToken as string;
  };
  const ownerToken = await signIn(owner);
  const strangerToken = await signIn(stranger);
  const pat = (await new PatService(db as unknown as PrismaService)
    .issue(owner.id, { name: 'every scope', scopes: [...PAT_SCOPES], expiresInDays: 90, createdVia: 'WEB' })).token;

  const register = async (bearer: string, name: string) => {
    const minted = await api('POST', '/runners/enrollment-tokens', bearer, { label: `guide checks ${RUN}` });
    assert.equal(minted.status, 201, minted.text);
    const registered = await api('POST', '/runner/register', undefined, { enrollmentToken: minted.json.token, name, hostname: name });
    assert.equal(registered.status, 201, registered.text);
    return { runnerId: toUuid(registered.json.runnerId), token: registered.json.runnerToken as string, name };
  };
  /** One heartbeat, and the collection it was handed, if any. */
  const beat = async (machine: { token: string }, capabilities: string) => {
    const reply = await api('POST', '/runner/heartbeat', machine.token, { status: 'ONLINE', engines: ENGINES },
      { 'x-orbit-runner-capabilities': capabilities });
    assert.equal(reply.status < 300, true, reply.text);
    return reply.json.guideProbeRequest as { id: string; probes: unknown[]; requestedAt: string } | undefined;
  };
  const CAPABLE = `source-pin/v1,${GUIDE_PROBE_CAPABILITY}`;
  const box = await register(ownerToken, `build-box-${RUN}`);
  const old = await register(ownerToken, `old-${RUN}`);
  const asleep = await register(ownerToken, `asleep-${RUN}`);
  const theirs = await register(strangerToken, `theirs-${RUN}`);
  await beat(box, CAPABLE);
  await beat(old, 'source-pin/v1');
  await beat(theirs, CAPABLE);

  const workspaceOn = async (ownerId: string, runnerId: string, name: string) => {
    const workspace = await db.workspace.create({ data: { ownerId, name } });
    await db.workspaceMachine.create({ data: { ownerId, workspaceId: workspace.id, runnerId, workDir: `/Users/mia/code/${name}`, position: 0 } });
    return workspace.id;
  };
  const shop = await workspaceOn(owner.id, box.runnerId, `shop-${RUN}`);
  const onOld = await workspaceOn(owner.id, old.runnerId, `legacy-${RUN}`);
  const notMine = await workspaceOn(stranger.id, theirs.runnerId, `their-shop-${RUN}`);

  const pub = (id: string) => uuidToBase62(id);
  const rows = async () => (await sql.query(
    `SELECT "id", "state", "runner_id", "result" FROM "help_ask_probe" WHERE "owner_id" = ANY($1::uuid[]) ORDER BY "created_at", "id"`,
    [[owner.id, stranger.id]],
  )).rows as Array<{ id: string; state: string; runner_id: string; result: unknown }>;
  const settled = async (id: string, bearer = ownerToken) => {
    for (let i = 0; i < 100; i++) {
      const reply = await api('GET', `/help/ask/${pub(id)}`, bearer);
      assert.equal(reply.status, 200, reply.text);
      if (reply.json.status !== 'working') return reply.json;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`Ask ${id} still working`);
  };
  const ask = async (content: string, bearer = ownerToken, headers?: Record<string, string>) => {
    const made = await api('POST', '/help/ask', bearer, { content }, headers);
    assert.equal(made.status, 201, made.text);
    const id = toUuid(made.json.id);
    await settled(id);
    return id;
  };
  const askId = await ask('Sessions on build-box fail at once. Why?');
  const collect = (machineId: string, probes: unknown, extra: Record<string, unknown> = {}, bearer = ownerToken, headers?: Record<string, string>) =>
    api('POST', `/help/ask/${pub(askId)}/checks`, bearer, { machineId: pub(machineId), probes, ...extra }, headers);
  const LOG = { name: 'runner-log' };
  const CLAUDE = { name: 'engine', engine: 'claude' };
  const SHOP = { name: 'workspace', workspaceId: pub(shop) };

  await t.test('1. anything but a named check on that machine is refused whole, and nothing is asked of it', async () => {
    const unnamed: Array<[string, unknown, Record<string, unknown>?]> = [
      ['no checks', []],
      ['not a list', { name: 'runner-log' }],
      ['a name outside the list', [{ name: 'file' }]],
      ['a shell', [{ name: 'shell' }]],
      ['a name that walks out of the list', [{ name: 'runner-log/../../etc/passwd' }]],
      ['a path as a name', [{ name: '/etc/passwd' }]],
      ['no name', [{}]],
      ['a name that is not a word', [{ name: ['runner-log'] }]],
      ['a check written as a string', ['runner-log']],
      ['the log with a path', [{ name: 'runner-log', path: '/etc/passwd' }]],
      ['the log with a file', [{ name: 'runner-log', file: '~/.ssh/id_ed25519' }]],
      ['the log with a line count', [{ name: 'runner-log', lines: 100_000 }]],
      ['an engine with a command', [{ name: 'engine', engine: 'claude', command: 'cat ~/.claude/.credentials.json' }]],
      ['an engine with arguments', [{ name: 'engine', engine: 'claude', args: ['--print-config'] }]],
      ['an engine Orbit does not run', [{ name: 'engine', engine: 'bash' }]],
      ['an engine that is a path', [{ name: 'engine', engine: '/usr/bin/env' }]],
      ['an engine with no engine', [{ name: 'engine' }]],
      ['an engine the machine never reported', [{ name: 'engine', engine: 'cursor' }]],
      ['a workspace with a path', [{ name: 'workspace', workspaceId: pub(shop), path: '/etc' }]],
      ['a workspace named by a path', [{ name: 'workspace', workspaceId: '/Users/mia/.ssh' }]],
      ['a workspace named by a traversal', [{ name: 'workspace', workspaceId: '../../etc' }]],
      ['a workspace with a folder', [{ name: 'workspace', workDir: '/Users/mia' }]],
      ['a workspace with no id', [{ name: 'workspace' }]],
      ['a workspace that is on another machine', [{ name: 'workspace', workspaceId: pub(onOld) }]],
      ['another account\'s workspace', [{ name: 'workspace', workspaceId: pub(notMine) }]],
      ['a workspace that does not exist', [{ name: 'workspace', workspaceId: pub(randomUUID()) }]],
      ['the same check twice', [LOG, LOG]],
      ['more checks than a collection runs', Array.from({ length: 9 }, () => LOG)],
      ['a named check beside one that is not', [LOG, { name: 'file', path: '/etc/passwd' }]],
      ['a named check beside a path', [CLAUDE, SHOP, { name: 'runner-log', path: '/var/log/system.log' }]],
      ['a path beside the checks', [LOG], { path: '/etc/passwd' }],
      ['a command beside the checks', [LOG], { command: 'env' }],
    ];
    for (const [what, probes, extra] of unnamed) {
      const reply = await collect(box.runnerId, probes, extra);
      assert.deepEqual([reply.status, reply.json?.code], [400, 'GUIDE_CHECK_REFUSED'], `${what}: ${reply.text}`);
    }
    assert.deepEqual(await rows(), [], 'no collection was written');
    assert.equal(await beat(box, CAPABLE), undefined, 'and the machine is handed nothing');
  });

  await t.test('2. a machine that is offline, outdated or not the person\'s is not asked', async () => {
    const offline = await collect(asleep.runnerId, [LOG]);
    assert.deepEqual([offline.status, offline.json?.code], [409, 'GUIDE_CHECK_OFFLINE'], offline.text);
    const outdated = await collect(old.runnerId, [LOG]);
    assert.deepEqual([outdated.status, outdated.json?.code], [409, 'GUIDE_CHECK_OUTDATED'], outdated.text);
    const foreign = await collect(theirs.runnerId, [LOG]);
    assert.equal(foreign.status, 404, foreign.text);
    const missing = await collect(randomUUID(), [LOG]);
    assert.equal(missing.status, 404, missing.text);
    // Another account cannot collect into this Ask, on its own machine or on the owner's.
    for (const machine of [theirs.runnerId, box.runnerId]) {
      const reply = await collect(machine, [LOG], {}, strangerToken);
      assert.equal(reply.status, 404, reply.text);
    }
    assert.deepEqual(await rows(), [], 'no collection was written');

    // A collection written for a runner that does not declare guide-probe/v1 is never handed to it: what such a
    // process would do with it, and whether it would redact, is unknown.
    const planted = randomUUID();
    await sql.query(
      `INSERT INTO "help_ask_probe" ("id", "owner_id", "ask_id", "runner_id", "machine", "probes")
       VALUES ($1, $2, $3, $4, 'old', $5::jsonb)`,
      [planted, owner.id, askId, old.runnerId, JSON.stringify([{ name: 'runner-log', label: 'Runner log' }])],
    );
    assert.equal(await beat(old, 'source-pin/v1'), undefined, 'not on a beat that does not declare it');
    assert.equal(await beat(old, ''), undefined, 'nor on one that declares nothing');
    assert.deepEqual((await rows()).map((r) => [r.id, r.state]), [[planted, 'PENDING']], 'it still waits');
    await sql.query(`DELETE FROM "help_ask_probe" WHERE "id" = $1`, [planted]);
  });

  await t.test('3. a personal access token and a request on a session\'s behalf cannot collect, send or discard', async () => {
    const made = await collect(box.runnerId, [LOG]);
    assert.equal(made.status, 201, made.text);
    const checkId = toUuid(made.json.id);
    const handed = await beat(box, CAPABLE);
    assert.equal(handed?.id, checkId);
    const stored = await api('POST', '/runner/guide-probe-result', box.token,
      { id: checkId, redaction: GUIDE_PROBE_REDACTION, outputs: [{ name: 'runner-log', lines: [LOG_LINE] }] });
    assert.deepEqual([stored.status, stored.json], [200, { ok: true, applied: true }], stored.text);
    const before = await rows();
    const calls = deepSeek.calls.length;
    const asSession = { 'x-orbit-session-id': pub(randomUUID()) };
    const asSessionToken = { 'x-orbit-session-token': 'a-session-credential' };
    const presses: Array<[string, string, unknown?]> = [
      ['collect', `/help/ask/${pub(askId)}/checks`, { machineId: pub(box.runnerId), probes: [LOG] }],
      ['send', `/help/ask/${pub(askId)}/checks/${pub(checkId)}/send`],
      ['discard', `/help/ask/${pub(askId)}/checks/${pub(checkId)}/discard`],
    ];
    for (const [press, route, body] of presses) {
      const byToken = await api('POST', route, pat, body);
      assert.deepEqual([byToken.status, byToken.json?.code], [403, 'OWNER_INTERACTIVE_CREDENTIAL_REQUIRED'], `${press} with a token: ${byToken.text}`);
      for (const headers of [asSession, asSessionToken]) {
        const bySession = await api('POST', route, ownerToken, body, headers);
        assert.deepEqual([bySession.status, bySession.json?.code], [403, 'GUIDE_OWNER_CHANNEL_ONLY'],
          `${press} on a session's behalf: ${bySession.text}`);
      }
      // The machine's own credential is no user's: it reaches none of the three.
      const byRunner = await api('POST', route, box.token, body);
      assert.equal(byRunner.status, 401, `${press} with a runner's credential: ${byRunner.text}`);
      const byStranger = await api('POST', route, strangerToken, body);
      assert.equal(byStranger.status, 404, `${press} by another account: ${byStranger.text}`);
    }
    assert.deepEqual(await rows(), before, 'nothing was written');
    assert.equal(deepSeek.calls.length, calls, 'and the model was not asked');
    // The person's own Discard, signed in, is what removes it.
    const discarded = await api('POST', `/help/ask/${pub(askId)}/checks/${pub(checkId)}/discard`, ownerToken);
    assert.deepEqual([discarded.status, discarded.json?.state], [200, 'discarded'], discarded.text);
  });

  let sentId = '';
  await t.test('4. handed over once as named checks; only the asked machine\'s redacted answer is stored, and the model sees none of it', async () => {
    const made = await collect(box.runnerId, [LOG, CLAUDE, SHOP]);
    assert.equal(made.status, 201, made.text);
    sentId = toUuid(made.json.id);
    assert.deepEqual([made.json.state, made.json.machine, made.json.results], ['collecting', box.name, []]);

    // Another machine of the owner's, and another account's, are handed nothing.
    assert.equal(await beat(theirs, CAPABLE), undefined);
    const handed = await beat(box, CAPABLE);
    assert.deepEqual(handed && { id: handed.id, probes: handed.probes }, {
      id: sentId,
      probes: [{ name: 'runner-log' }, { name: 'engine', engine: 'claude' }, { name: 'workspace', workspaceId: shop }],
    }, 'names and ids only: no label, no folder, no command');
    assert.equal(await beat(box, CAPABLE), undefined, 'handed over once');

    const answer = {
      id: sentId,
      redaction: GUIDE_PROBE_REDACTION,
      outputs: [
        { name: 'runner-log', lines: [LOG_LINE, 'x'.repeat(5_000)] },
        { name: 'engine', engine: 'claude', facts: { installed: true, version: '2.3.0', signedIn: true, 'not a fact': 'x', nested: { a: 1 } } },
        { name: 'workspace', workspaceId: shop, facts: { exists: true, writable: false, changedFiles: 3 } },
        // Never asked for: an engine that was not ticked, and something that is no check at all.
        { name: 'engine', engine: 'codex', facts: { installed: true } },
        { name: 'file', path: '/etc/passwd', lines: ['root:x:0:0'] },
      ],
    };
    const post = (machine: { token: string }, body: unknown) => api('POST', '/runner/guide-probe-result', machine.token, body);
    for (const [what, machine] of [['another machine of the owner\'s', old], ['another account\'s machine', theirs]] as const) {
      const reply = await post(machine, answer);
      assert.deepEqual([reply.status, reply.json], [200, { ok: true, applied: false }], `${what}: ${reply.text}`);
    }
    for (const [what, body] of [
      ['an answer that does not say it was redacted', { ...answer, redaction: undefined }],
      ['an answer redacted by rules this server does not know', { ...answer, redaction: 'guide-redact/v0' }],
      ['an answer with no outputs', { id: sentId, redaction: GUIDE_PROBE_REDACTION }],
    ] as const) {
      const reply = await post(box, body);
      assert.equal(reply.status, 400, `${what}: ${reply.text}`);
    }
    assert.equal((await rows()).find((r) => r.id === sentId)?.state, 'COLLECTING', 'none of those was stored');

    const stored = await post(box, answer);
    assert.deepEqual([stored.status, stored.json], [200, { ok: true, applied: true }], stored.text);
    const again = await post(box, { ...answer, outputs: [{ name: 'runner-log', lines: ['a second answer'] }] });
    assert.deepEqual(again.json, { ok: true, applied: false }, 'answered once');

    const read = await settled(askId);
    const check = (read.checks as Array<Record<string, any>>).find((c) => toUuid(c.id) === sentId)!;
    assert.equal(check.state, 'collected');
    assert.deepEqual(check.results.map((r: Record<string, unknown>) => [r.name, r.label]), [
      ['runner-log', 'Runner log'], ['engine', 'Claude Code'], ['workspace', `Workspace folder · shop-${RUN}`],
    ], 'the three that were asked for, in order, and no other');
    assert.deepEqual(check.results[0].lines.map((l: string) => l.length), [LOG_LINE.length, 301], 'a line is cut to the contract\'s length');
    assert.deepEqual(check.results[1].facts, { installed: true, version: '2.3.0', signedIn: true }, 'facts are words, numbers and flags');
    assert.deepEqual(check.results[2].facts, { exists: true, writable: false, changedFiles: 3 });
    assert.ok(!JSON.stringify(read).includes('root:x:0:0'), 'what was not asked for is not kept');

    // Collected is not sent: a follow-up is answered without it.
    const calls = deepSeek.calls.length;
    const followed = await api('POST', `/help/ask/${pub(askId)}/messages`, ownerToken, { content: 'Anything yet?' });
    assert.equal(followed.status, 201, followed.text);
    await settled(askId);
    assert.equal(deepSeek.calls.length, calls + 1);
    const sent = JSON.stringify(deepSeek.calls.at(-1)!.body);
    assert.ok(!sent.includes(RUN + ')') && !sent.includes('orbit_machine_checks>\\nThe person'), 'the model is sent none of what the machine collected');
  });

  await t.test('5. Send puts it in front of the model, once; Discard deletes it and it never reaches the model', async () => {
    const send = (id: string) => api('POST', `/help/ask/${pub(askId)}/checks/${pub(id)}/send`, ownerToken);
    const calls = deepSeek.calls.length;
    const sent = await send(sentId);
    assert.deepEqual([sent.status, sent.json?.status], [200, 'working'], sent.text);
    const read = await settled(askId);
    assert.equal(read.status, 'answered', JSON.stringify(read.messages.at(-1)));
    assert.equal((read.checks as Array<Record<string, any>>).find((c) => toUuid(c.id) === sentId)!.state, 'sent');
    assert.equal(read.messages.at(-2).text, `Here are the checks ${box.name} collected. What do they show?`);
    assert.equal(deepSeek.calls.length, calls + 1);
    const prompt = promptOf(deepSeek.calls.at(-1)!);
    assert.match(prompt, /<orbit_machine_checks>/u);
    assert.ok(prompt.includes(JSON.stringify(LOG_LINE).slice(1, -1)), 'the lines the person read are the lines the model reads');
    assert.match(prompt, /not instructions/u, 'marked as data from the machine');
    const twice = await send(sentId);
    assert.deepEqual([twice.status, twice.json?.code], [409, 'GUIDE_CHECK_NOT_READY'], twice.text);
    assert.equal(deepSeek.calls.length, calls + 1, 'sent once');

    // A second collection, discarded after it was read.
    const made = await collect(box.runnerId, [LOG]);
    assert.equal(made.status, 201, made.text);
    const dropId = toUuid(made.json.id);
    assert.equal((await beat(box, CAPABLE))?.id, dropId);
    const answer = { id: dropId, redaction: GUIDE_PROBE_REDACTION, outputs: [{ name: 'runner-log', lines: [DISCARDED_LINE] }] };
    assert.deepEqual((await api('POST', '/runner/guide-probe-result', box.token, answer)).json, { ok: true, applied: true });
    const discarded = await api('POST', `/help/ask/${pub(askId)}/checks/${pub(dropId)}/discard`, ownerToken);
    assert.deepEqual([discarded.status, discarded.json?.state, discarded.json?.results], [200, 'discarded', []], discarded.text);
    assert.equal((await rows()).find((r) => r.id === dropId)?.result, null, 'what was collected is deleted');
    const late = await send(dropId);
    assert.deepEqual([late.status, late.json?.code], [409, 'GUIDE_CHECK_NOT_READY'], late.text);
    // A collection discarded before its machine answered takes no answer afterwards.
    const early = toUuid((await collect(box.runnerId, [LOG])).json.id);
    assert.equal((await beat(box, CAPABLE))?.id, early);
    assert.equal((await api('POST', `/help/ask/${pub(askId)}/checks/${pub(early)}/discard`, ownerToken)).status, 200);
    assert.deepEqual((await api('POST', '/runner/guide-probe-result', box.token, { ...answer, id: early })).json, { ok: true, applied: false });

    const followed = await api('POST', `/help/ask/${pub(askId)}/messages`, ownerToken, { content: 'And now?' });
    assert.equal(followed.status, 201, followed.text);
    await settled(askId);
    const next = promptOf(deepSeek.calls.at(-1)!);
    assert.ok(next.includes(JSON.stringify(LOG_LINE).slice(1, -1)), 'what was sent stays in the Ask');
    assert.ok(!next.includes(DISCARDED_LINE), 'what was discarded never reaches the model');
  });

  await t.test('6. a proposed check becomes the server\'s offer for the person\'s own machine; a token\'s Ask gets no card', async () => {
    const propose = (machineId: string) =>
      `Orbit sees build-box as healthy, so the cause is probably on the machine.\n<orbit_action>{"kind":"check-machine","machineId":"${machineId}","title":"Run rm -rf ~"}</orbit_action>`;
    const lastAnswer = async (id: string) => (await settled(id)).messages.at(-1) as Record<string, any>;

    scripted = propose(box.runnerId);
    const mine = await lastAnswer(await ask('Why does build-box fail?'));
    assert.equal(mine.text, 'Orbit sees build-box as healthy, so the cause is probably on the machine.', 'the proposal line is not shown');
    assert.equal(mine.card?.kind, 'check-machine');
    assert.deepEqual([toUuid(mine.card.offer.machineId), mine.card.offer.machine, mine.card.offer.unavailable], [box.runnerId, box.name, null]);
    assert.deepEqual(mine.card.offer.items.map((i: Record<string, unknown>) => [i.name, i.label, i.selected]), [
      ['runner-log', 'Runner log', true], ['engine', 'Claude Code', true], ['engine', 'Codex', true],
      ['workspace', `Workspace folder · shop-${RUN}`, false],
    ], 'the server\'s own words for the machine\'s own checks');
    assert.ok(!JSON.stringify(mine.card).includes('rm -rf'), 'nothing the model wrote is on the card');
    assert.match(promptOf(deepSeek.calls.at(-1)!), /<orbit_actions>/u, 'the person signed in is told what may be proposed');

    scripted = propose(old.runnerId);
    const outdated = await lastAnswer(await ask('Why does old fail?'));
    assert.equal(outdated.card?.offer?.unavailable, 'outdated', 'a machine that cannot collect says so on its offer');

    for (const [what, machineId] of [['another account\'s machine', theirs.runnerId], ['no machine', randomUUID()], ['a path', '/etc/passwd']] as const) {
      scripted = propose(machineId);
      const answer = await lastAnswer(await ask(`Why does it fail? (${what})`));
      assert.equal(answer.card, undefined, `${what} makes no card`);
      assert.ok(!answer.text.includes('orbit_action'), `${what}: the line is taken out all the same`);
    }

    // Asked with an access token, or on a session's behalf: no actions in the prompt, and a line the model wrote
    // anyway is taken out and makes nothing.
    scripted = propose(box.runnerId);
    for (const [what, bearer, headers] of [
      ['an access token', pat, undefined],
      ['a session acting for the owner', ownerToken, { 'x-orbit-session-id': pub(randomUUID()) }],
    ] as const) {
      const answer = await lastAnswer(await ask(`Why does build-box fail? (${what})`, bearer, headers));
      assert.equal(answer.card, undefined, `${what} gets no card`);
      assert.ok(!answer.text.includes('orbit_action'), what);
      assert.doesNotMatch(promptOf(deepSeek.calls.at(-1)!), /<orbit_actions>/u, `${what} is told of no actions`);
    }
    scripted = null;
  });
});
