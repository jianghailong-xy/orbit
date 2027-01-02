/**
 * The help center's Ask, its machine checks and its action cards in a team (docs/team-design.md §7.1; help/help-ask.ts,
 * help-ask-probes.ts, help-ask-actions.ts), held against the production apiserver — `build/main.js` — over a real
 * PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty, with DeepSeek played by a stub on 127.0.0.1:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/help/help-ask-team.pg.spec.ts
 *
 * An Ask is the person's who asked it, and so are its checks and its cards; what they are about is the account's the
 * request acts in, as that person sees it. A team of O, who asks, A, an ADMIN, and N, a MEMBER, with one machine; O and
 * A each have a private session there that stopped on a failure:
 *
 *   1. what the answer is made from, and a card it proposes, name O's private work and not A's, nor A's sign-in on the
 *      team's machine;
 *   2. A and N are answered 404 at every door of O's Ask, its checks and its cards, and nothing is written;
 *   3. O collects from the team's machine and sends it, and a collection a member left unanswered stands in nobody's way;
 *   4. a card about the team's session is approved in the team only, and one about O's settings in O's own account only;
 *      asked in the team, the guide has no setting to change;
 *   5. a failure card about a session O may not see says nothing of it;
 *   6. a card to send a message again is made for, and approved by, the one member in charge of its session (§5): not for
 *      an owner or an admin who sees that session too;
 *   7. a Send feedback card made in the team is O's alone to read and send, with images of O's own and none of the team's.
 *      It is no task; the instance's admin reads it with O as its sender, and an ADMIN of the team does not;
 *   8. an update on a report is marked read by the person who sent it while they are a VIEWER of the team they act in,
 *      and by nobody else there; sending a report stays closed to a VIEWER;
 *   9. team Get started step context and team setup progress reach the prompt on ask and follow-up without leaking
 *      private work or admin-only invite counts to non-admins, and invalid step enums are refused with 400.
 *
 * Not destructive: every row belongs to accounts this run creates.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { JwtService } from '@nestjs/jwt';
import { GUIDE_PROBE_CAPABILITY, GUIDE_PROBE_REDACTION, settingValueInForce, toUuid, uuidToBase62 } from '@orbit/shared';
import { Client } from 'pg';

import { call, startApiserver, type Apiserver, type Reply } from '../auth/pat-test-apiserver';
import { censusFixtures, type CensusAccount } from '../auth/tenant-isolation-fixtures';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { startDeepSeekStub, type DeepSeekStubCall } from '../test-support/deepseek-stub';
import { signedIn, signedInReport, slotOf } from '../test-support/runner-logins';
import '../test-support/daemon-routes-over-http';

const URL_ = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
const RECAPS = 'recaps';
const LOG_LINE = `spawn claude: exit 1 (${RUN})`;

type Json = Record<string, any>;
const pub = (id: string) => uuidToBase62(id);
const promptOf = (c: DeepSeekStubCall) => (c.body.messages ?? []).filter((m) => m.role === 'system').map((m) => m.content).join('\n');

test("an Ask, its machine checks and its cards are the person's who asked, about the account they asked in", {
  skip: !URL_, concurrency: 1, timeout: 600_000,
}, async (t) => {
  const url = URL_!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const db = prismaClientFor(url);
  /** What the model answers the next question with, when a case sets it. */
  let scripted: string | null = null;
  const deepSeek = await startDeepSeekStub(() => scripted ?? 'An answer.');
  let server: Apiserver | undefined;
  t.after(async () => {
    await server?.stop();
    await deepSeek.stop();
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  const jwtSecret = `help-team-${randomUUID()}`;
  server = await startApiserver(url, jwtSecret, { DEEPSEEK_API_KEY: 'test-deepseek-key', DEEPSEEK_BASE_URL: deepSeek.url });
  const { api: send, account, team, runner, workspace, session } = censusFixtures({ run: RUN, db, sql, server, jwt: new JwtService({ secret: jwtSecret }) });
  const api = (who: CensusAccount, method: string, path: string, body?: unknown): Promise<Reply> => send(who, method, `/api${path}`, body);

  const [ownO, ownA, ownN] = [await account('o', 'MEMBER'), await account('a', 'MEMBER'), await account('n', 'MEMBER')];
  const teamId = await team('help', [[ownO, 'OWNER'], [ownA, 'ADMIN'], [ownN, 'MEMBER']]);
  const [o, a, n] = [ownO, ownA, ownN].map((who): CensusAccount => ({ ...who, accountId: teamId }));
  const others = [['A, an ADMIN', a], ['N, a MEMBER', n]] as const;

  const minted = await api(o, 'POST', '/runners/enrollment-tokens', { label: `help team ${RUN}` });
  assert.equal(minted.status, 201, minted.text);
  const registered = await call(server, 'POST', '/api/runner/register', undefined, { enrollmentToken: minted.json.token, name: 'team-box', hostname: 'team-box' });
  assert.equal(registered.status, 201, registered.text);
  const [runnerId, runnerToken] = [toUuid(registered.json.runnerId), registered.json.runnerToken as string];
  assert.equal((await db.runner.findUniqueOrThrow({ where: { id: runnerId } })).ownerId, teamId, "the fixture: the machine is the team's");
  /** One heartbeat, and the collection it was handed, if any. */
  const beat = async () => {
    const reply = await call(server!, 'POST', '/api/runner/heartbeat', runnerToken,
      { status: 'ONLINE', engines: [{ engine: 'codex', installed: true, auth: 'no' }] }, { 'x-orbit-runner-capabilities': GUIDE_PROBE_CAPABILITY });
    assert.ok(reply.status < 300, reply.text);
    return reply.json.guideProbeRequest as { id: string } | undefined;
  };
  await beat();

  const workspaceId = await workspace(teamId, runnerId, 'team workspace');
  /** A private session of `who`'s in the team, stopped by a failed turn, with a message to send again. */
  const failedSession = async (who: CensusAccount, title: string) => {
    const id = randomUUID();
    await sql.query(
      `INSERT INTO "session"("id","owner_id","creator_id","requested_by_id","workspace_id","assigned_runner_id","title","prompt","provider",
                             "turn_state","num_turns","started_at","runtime_session_id","retry_attempts","updated_at","finished_at","error","last_turn_outcome",
                             "failure_kind")
       VALUES ($1::uuid,$2::uuid,$3::uuid,$3::uuid,$4::uuid,$5::uuid,$6,'an opening prompt','claude',NULL,1,clock_timestamp(),
               gen_random_uuid(),0,clock_timestamp(),clock_timestamp(),'overloaded','FAILED','CAPACITY')`,
      [id, teamId, who.userId, workspaceId, runnerId, title],
    );
    await sql.query(
      `INSERT INTO "run_event"("id","session_id","seq","type","payload") VALUES (gen_random_uuid(),$1::uuid,1,'user',jsonb_build_object('text',$2::text))`,
      [id, `the message of ${title}`],
    );
    return id;
  };
  const mine = await failedSession(o, `osprey ${RUN}`);
  const theirs = await failedSession(a, `quagga ${RUN}`);

  const settled = async (who: CensusAccount, id: string): Promise<Json> => {
    for (let i = 0; i < 100; i++) {
      const reply = await api(who, 'GET', `/help/ask/${pub(id)}`);
      assert.equal(reply.status, 200, reply.text);
      if (reply.json.status !== 'working') return reply.json;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`Ask ${id} still working`);
  };
  /** A new Ask whose answer proposes `action`, and the card it made. */
  const ask = async (who: CensusAccount, action: Json | null = null, attachmentIds: string[] = []) => {
    scripted = action && `Here is what I would do.\n<orbit_action>${JSON.stringify(action)}</orbit_action>`;
    const made = await api(who, 'POST', '/help/ask', { content: 'Why is this happening?', attachmentIds });
    assert.equal(made.status, 201, made.text);
    const id = toUuid(made.json.id);
    const conversation = await settled(who, id);
    scripted = null;
    return { id, conversation, card: conversation.messages.at(-1).card as Json | undefined };
  };
  const resend = (sessionId: string) => ({ kind: 'resend-message', sessionId, reason: 'The provider is back.' });
  const turnOff = { kind: 'change-setting', setting: RECAPS, value: false, reason: 'It is what you describe.' };
  const approve = (who: CensusAccount, askId: string, card: Json) =>
    api(who, 'POST', `/help/ask/${pub(askId)}/actions/${pub(toUuid(card.actionId))}/approve`);
  const collect = (who: CensusAccount, askId: string) =>
    api(who, 'POST', `/help/ask/${pub(askId)}/checks`, { machineId: pub(runnerId), probes: [{ name: 'runner-log' }] });
  const answered = (id: string) =>
    call(server!, 'POST', '/api/runner/guide-probe-result', runnerToken, { id, redaction: GUIDE_PROBE_REDACTION, outputs: [{ name: 'runner-log', lines: [LOG_LINE] }] });
  const turnsOf = async (sessionId: string) => (await db.conversationTurn.findMany({ where: { sessionId } })).map((turn) => turn.content);
  /** Every Ask, check and card of the run's people, as they are written. */
  const written = async () => {
    const ownerId = { in: [ownO.userId, ownA.userId, ownN.userId, teamId] };
    return JSON.stringify([
      await db.helpAskConversation.findMany({ where: { ownerId }, orderBy: { id: 'asc' } }),
      await db.helpAskProbe.findMany({ where: { ownerId }, orderBy: { id: 'asc' } }),
      await db.ownerRequest.findMany({ where: { ownerId }, orderBy: { id: 'asc' } }),
      await db.user.findMany({ where: { id: ownerId }, select: { preferences: true }, orderBy: { id: 'asc' } }),
    ]);
  };

  const asked = await ask(o, resend(mine));

  await t.test("1. the answer and its card are made of the team's work as O sees it", async () => {
    const prompt = promptOf(deepSeek.calls.at(-1)!);
    assert.deepEqual([prompt.includes(`osprey ${RUN}`), prompt.includes(`quagga ${RUN}`), prompt.includes('team-box')], [true, false, true]);
    assert.equal(asked.card?.kind, 'resend-message');
    const other = await ask(o, resend(theirs));
    assert.deepEqual([other.card, other.conversation.actions], [undefined, []], "a private session of A's makes no card");
    const row = await db.ownerRequest.findUniqueOrThrow({ where: { id: toUuid(asked.card!.actionId) } });
    assert.deepEqual([row.ownerId, row.askedByHelpAskId], [ownO.userId, asked.id], "kept under O, as the Ask is");

    // A signs in to Codex on the team's machine: that they are, and what is left of their plan, is told to A alone (§6.2).
    const resetsAt = '2099-08-03T04:05:06.000Z';
    await signedIn(db, runnerId, teamId, 'codex', [a.userId]);
    await db.runner.update({ where: { id: runnerId }, data: {
      engines: [signedInReport('codex', [a.userId])] as never,
      planUsage: { codex: { provider: 'codex', accounts: { [slotOf(a.userId)]: { provider: 'codex', primary: { utilization: 61, resetsAt } } } } },
    } });
    const told = async (who: CensusAccount) => {
      await db.helpAskConversation.delete({ where: { id: (await ask(who)).id } });
      const read = promptOf(deepSeek.calls.at(-1)!);
      return [/"signedIn":\s*"yes"/.test(read), read.includes(resetsAt)];
    };
    assert.deepEqual([await told(a), await told(o)], [[true, true], [false, false]]);
  });

  let checkId = '';
  await t.test("2. another member is answered 404 at every door of O's Ask, and nothing is written", async () => {
    const made = await collect(o, asked.id);
    assert.equal(made.status, 201, made.text);
    checkId = toUuid(made.json.id);
    assert.equal((await beat())?.id, checkId, "the team's machine is handed it");
    assert.equal((await answered(checkId)).json.applied, true);

    const [path, calls, before] = [`/help/ask/${pub(asked.id)}`, deepSeek.calls.length, await written()];
    const actionId = pub(toUuid(asked.card!.actionId));
    const doors: Array<[string, string, unknown?]> = [
      ['GET', path],
      ['POST', `${path}/messages`, { content: 'Mine now?' }],
      ['GET', `${path}/stuck`],
      ['POST', `${path}/stuck`, { choice: 'retry' }],
      ['POST', `${path}/admin`],
      ['POST', `${path}/checks`, { machineId: pub(runnerId), probes: [{ name: 'runner-log' }] }],
      ['POST', `${path}/checks/${pub(checkId)}/send`],
      ['POST', `${path}/checks/${pub(checkId)}/discard`],
      ['POST', `${path}/actions/${actionId}/approve`],
      ['POST', `${path}/actions/${actionId}/dismiss`],
    ];
    for (const [name, who] of others) {
      for (const [method, door, body] of doors) {
        const reply = await api(who, method, door, body);
        assert.equal(reply.status, 404, `${name}: ${method} ${door}: ${reply.text}`);
      }
      assert.deepEqual((await api(who, 'GET', '/help/ask/conversations')).json.questions, [], name);
    }

    // Nor under an Ask of their own.
    const own = await ask(a);
    for (const door of [`checks/${pub(checkId)}/send`, `checks/${pub(checkId)}/discard`, `actions/${actionId}/approve`, `actions/${actionId}/dismiss`]) {
      const reply = await api(a, 'POST', `/help/ask/${pub(own.id)}/${door}`);
      assert.equal(reply.status, 404, `${door} under an Ask of A's: ${reply.text}`);
    }
    assert.deepEqual([own.conversation.checks, own.conversation.actions], [[], []]);
    await db.helpAskConversation.delete({ where: { id: own.id } });
    assert.equal(await written(), before, 'nothing was written');
    assert.equal(deepSeek.calls.length, calls + 1, "the model was asked A's own question only");
  });

  await t.test("3. O sends what the machine collected, and a collection a member left unanswered stands in nobody's way", async () => {
    const sent = await api(o, 'POST', `/help/ask/${pub(asked.id)}/checks/${pub(checkId)}/send`);
    assert.equal(sent.status, 200, sent.text);
    assert.equal((await settled(o, asked.id)).checks[0].state, 'sent');
    const prompt = promptOf(deepSeek.calls.at(-1)!);
    assert.deepEqual([prompt.includes(LOG_LINE), prompt.includes(`osprey ${RUN}`), prompt.includes(`quagga ${RUN}`)], [true, true, false]);

    const [byO, byN] = [await collect(o, asked.id), await collect(n, (await ask(n)).id)];
    assert.deepEqual([byO.status, byN.status], [201, 201], byN.text);
    assert.equal((await beat())?.id, toUuid(byN.json.id), 'the machine is handed the newer one');
    assert.deepEqual((await settled(o, asked.id)).checks.map((check: Json) => check.state), ['sent', 'discarded']);
  });

  await t.test('4. a card is approved in the account it is about', async () => {
    const elsewhere = await approve(ownO, asked.id, asked.card!);
    assert.deepEqual([elsewhere.status, elsewhere.json?.code], [409, 'GUIDE_ACTION_OTHER_ACCOUNT'], elsewhere.text);
    assert.deepEqual(await turnsOf(mine), [], 'nothing was sent');
    const approved = await approve(o, asked.id, asked.card!);
    assert.deepEqual([approved.status, approved.json?.actions?.[0]?.state], [200, 'approved'], approved.text);
    assert.deepEqual(await turnsOf(mine), [`the message of osprey ${RUN}`], 'and now it was, once');

    const inTeam = await ask(o, turnOff);
    assert.deepEqual([inTeam.card, inTeam.conversation.actions], [undefined, []], 'a team has no setting a card could change');
    const inOwn = await ask(ownO, turnOff);
    assert.equal(inOwn.card?.kind, 'change-setting');
    const recaps = async () =>
      settingValueInForce(RECAPS, ((await db.user.findUniqueOrThrow({ where: { id: ownO.userId } })).preferences ?? {}) as Json);
    const fromTeam = await approve(o, inOwn.id, inOwn.card!);
    assert.deepEqual([fromTeam.status, fromTeam.json?.code, await recaps()], [409, 'GUIDE_ACTION_OTHER_ACCOUNT', true], fromTeam.text);
    const fromOwn = await approve(ownO, inOwn.id, inOwn.card!);
    assert.deepEqual([fromOwn.status, await recaps()], [200, false], fromOwn.text);

    // A card about a session its person no longer sees sends nothing.
    const lost = await failedSession(o, `lost ${RUN}`);
    const late = await ask(o, resend(lost));
    await db.session.update({ where: { id: lost }, data: { requestedById: ownA.userId, responsibleId: ownA.userId } });
    const stale = await approve(o, late.id, late.card!);
    assert.deepEqual([stale.status, stale.json?.code, await turnsOf(lost)], [409, 'GUIDE_ACTION_STALE', []], stale.text);
  });

  await t.test('5. a failure card says nothing of a session its person may not see', async () => {
    const why = (who: CensusAccount, sessionId: string) =>
      api(who, 'POST', '/help/ask', { surface: 'failure-card', failure: { objectKind: 'session', objectId: pub(sessionId), failureKind: null } });
    const seen = await why(o, await failedSession(o, `heron ${RUN}`));
    assert.equal(seen.status, 201, seen.text);
    assert.equal((await settled(o, toUuid(seen.json.id))).failure.failureKind, 'CAPACITY', 'their own is read');
    const hidden = await why(o, theirs);
    assert.equal(hidden.status, 404, hidden.text);
    // In their own account the team's session is not one of theirs, whoever it belongs to.
    const outside = await why(ownO, theirs);
    assert.equal(outside.status, 201, outside.text);
    const told = await settled(ownO, toUuid(outside.json.id));
    assert.equal(told.failure.failureKind, null);
    assert.match(told.messages[1].text, /could not classify/u);
  });

  await t.test('6. a card to send a message again is the one member in charge\'s, whatever their role', async () => {
    // N, a MEMBER, shares two sessions with the team.
    const shared = [await failedSession(n, `ibex ${RUN}`), await failedSession(n, `kudu ${RUN}`)];
    await db.session.updateMany({ where: { id: { in: shared } }, data: { visibility: 'TEAM' } });
    for (const [name, who] of [['O, an OWNER', o], ['A, an ADMIN', a]] as const) {
      const made = await ask(who, resend(shared[0]));
      assert.ok(promptOf(deepSeek.calls.at(-1)!).includes(`ibex ${RUN}`), `${name} sees the session`);
      assert.deepEqual([made.card, made.conversation.actions], [undefined, []], `${name} is made no card about it`);
    }
    const [first, second] = [await ask(n, resend(shared[0])), await ask(n, resend(shared[1]))];
    const approved = await approve(n, first.id, first.card!);
    assert.deepEqual([approved.status, approved.json?.actions?.[0]?.state], [200, 'approved'], approved.text);
    assert.deepEqual(await turnsOf(shared[0]), [`the message of ibex ${RUN}`]);

    // The other is handed to A before N approves.
    await db.session.update({ where: { id: shared[1] }, data: { responsibleId: ownA.userId } });
    const refused = await approve(n, second.id, second.card!);
    assert.deepEqual([refused.status, refused.json?.code, refused.json?.responsibleId], [403, 'NOT_IN_CHARGE', pub(ownA.userId)], refused.text);
    const card = await db.ownerRequest.findUniqueOrThrow({ where: { id: toUuid(second.card!.actionId) } });
    assert.deepEqual([card.state, await turnsOf(shared[1])], ['PENDING', []], 'the card waits on, and nothing was sent');
    assert.equal((await ask(n, resend(shared[1]))).card, undefined, 'and N is made no other');
    assert.equal((await ask(a, resend(shared[1]))).card?.kind, 'resend-message', 'A is');
  });

  await t.test("7. a report sent from the team is O's alone, and the instance's admins'", async () => {
    const admin = await account('instance-admin', 'ADMIN');
    const image = async (ownerId: string) => {
      const id = randomUUID();
      await db.attachment.create({ data: { id, ownerId, mimeType: 'image/png', sizeBytes: 6, data: Buffer.from('census') } });
      return id;
    };
    const [own, teams] = [await image(ownO.userId), await image(teamId)];
    assert.equal((await api(o, 'POST', '/help/ask', { content: 'Look at this.', attachmentIds: [pub(teams)] })).status, 400, "an image of the team's");
    const { id, conversation } = await ask(o, { kind: 'send-feedback', feedback: 'bug', title: `Merge spins ${RUN}`, happened: 'It spins' }, [pub(own)]);
    const [offered] = conversation.feedback as Json[];
    assert.deepEqual([offered?.state, offered?.receivable, offered?.attachmentIds], ['offered', true, [pub(own)]]);
    const door = (askId: string) => `/help/ask/${pub(askId)}/feedback/${offered.id}`;
    const body = { feedback: 'bug', title: `Merge spins ${RUN}`, report: 'It spins', includePage: false, attachmentIds: [pub(own)] };
    const reports = () => db.helpAskFeedback.findMany({ where: { id: toUuid(offered.id) } });

    for (const [name, who] of others) {
      assert.equal((await api(who, 'GET', `/help/ask/${pub(id)}`)).status, 404, `${name} reads it`);
      const refused = await api(who, 'POST', door(id), body);
      assert.equal(refused.status, 404, `${name} sends it: ${refused.text}`);
      const under = await api(who, 'POST', door((await ask(who)).id), body);
      assert.equal(under.status, 404, `${name}, under an Ask of their own: ${under.text}`);
    }
    assert.deepEqual(await reports(), [], 'nothing was written');

    const sent = await api(o, 'POST', door(id), body);
    assert.equal(sent.status, 200, sent.text);
    assert.equal(sent.json.feedback[0].state, 'sent');
    assert.deepEqual((await reports()).map((row) => [row.ownerId, row.taskId, row.attachmentIds]), [[ownO.userId, null, [own]]]);
    assert.equal(await db.task.count({ where: { title: { contains: `Merge spins ${RUN}` } } }), 0, 'it is no task');
    // Asked in the team, the answer knows O's own reports; a member's knows none of them.
    for (const [who, knows] of [[o, true], [a, false], [n, false], [ownO, true]] as const) {
      await ask(who);
      const prompt = promptOf(deepSeek.calls.at(-1)!);
      assert.equal(prompt.includes(`"title":"Merge spins ${RUN}"`), knows, who.userId);
      assert.ok(prompt.includes('<orbit_feedback_reports>'));
    }
    const inAdmin = `/admin/user-feedback/${offered.id}`;
    const read = await api(admin, 'GET', inAdmin);
    assert.deepEqual([read.status, read.json.sender?.email], [200, (await db.user.findUniqueOrThrow({ where: { id: ownO.userId } })).email], read.text);
    for (const [name, who] of [['O', o], ...others] as const) assert.equal((await api(who, 'GET', inAdmin)).status, 403, `${name} reads it as an admin`);
  });

  await t.test('8. an update on a report is read by the person who sent it as a VIEWER of the team too, and by nobody else', async () => {
    const [admin, ownV, ownW] = [await account('updates-admin', 'ADMIN'), await account('v', 'MEMBER'), await account('w', 'MEMBER')];
    // Asked and sent in V's own account: the report is V's in every account V acts in.
    const { id, conversation } = await ask(ownV, { kind: 'send-feedback', feedback: 'bug', title: `Dot stays ${RUN}`, happened: 'It stays' });
    const report = (conversation.feedback as Json[])[0].id as string;
    const door = `/help/ask/${pub(id)}/feedback/${report}`;
    const sent = await api(ownV, 'POST', door, { feedback: 'bug', title: `Dot stays ${RUN}`, report: 'It stays', includePage: false, attachmentIds: [] });
    assert.equal(sent.status, 200, sent.text);
    const update = async (note: string) => {
      const added = await api(admin, 'POST', `/admin/user-feedback/${report}/updates`, { note });
      assert.equal(added.status, 200, added.text);
      return ((await api(ownV, 'GET', `/help/ask/${pub(id)}`)).json.feedback[0].updates as Json[]).at(-1)!.id as string;
    };

    const viewing = await team('views', [[ownO, 'OWNER'], [ownV, 'VIEWER'], [ownW, 'VIEWER']]);
    const [v, w, owner] = [ownV, ownW, ownO].map((who): CensusAccount => ({ ...who, accountId: viewing }));
    const unread = async () => ((await api(v, 'GET', '/help/ask/updates')).json.reports as Json[]).map((each) => each.feedbackId);
    const read = (who: CensusAccount, updateId: string) => api(who, 'POST', `${door}/updates/${updateId}/read`);

    const first = await update('Looking.');
    assert.deepEqual(await unread(), [report]);
    const marked = await read(v, first);
    assert.equal(marked.status, 204, `V, a VIEWER, marks their own read: ${marked.text}`);
    assert.deepEqual(await unread(), []);

    const second = await update('Fixed.');
    for (const [name, who] of [['W, another VIEWER,', w], ["the team's OWNER", owner]] as const) {
      const refused = await read(who, second);
      assert.equal(refused.status, 404, `${name} marks it read: ${refused.text}`);
    }
    assert.deepEqual(await unread(), [report], 'it stays unread');
    // The report's own Send stays closed to a VIEWER, as every other write of the Ask does.
    const again = await api(v, 'POST', door, { feedback: 'bug', title: 'x', report: 'x', includePage: false, attachmentIds: [] });
    assert.deepEqual([again.status, again.json?.code], [403, 'TEAM_ROLE_REQUIRED'], again.text);
  });

  await t.test('9. team Get started step context and setup facts update across follow-ups and enforce role and enum bounds', async () => {
    const onboardingId = await team('onboarding', [[ownO, 'OWNER'], [ownN, 'MEMBER']]);
    const [teamOwner, teamMember] = [ownO, ownN].map((who): CensusAccount => ({ ...who, accountId: onboardingId }));
    const onboardingRunnerId = await runner(onboardingId, 'onboarding-box');
    const wsId = await workspace(onboardingId, onboardingRunnerId, 'orbit');
    // Insert a PRIVATE session in this fresh team: hasSharedWork must stay false until work is shared.
    const privateSessionId = await session(onboardingId, wsId, onboardingRunnerId, 'private draft', ownO.userId);

    for (const bad of [{ flow: 'team', step: 'custom-step' }, { flow: 'personal', step: 'invite' }, 'invite']) {
      assert.equal((await api(teamOwner, 'POST', '/help/ask', { content: 'Can I skip this step?', guide: bad })).status, 400);
    }

    const created = await api(teamOwner, 'POST', '/help/ask', {
      content: '这一步是否可以跳过',
      page: { route: '/get-started', label: '开始使用', errors: [] },
      guide: { flow: 'team', step: 'invite' },
    });
    assert.equal(created.status, 201, created.text);
    const askId = toUuid(created.json.id);
    await settled(teamOwner, askId);
    const firstPrompt = promptOf(deepSeek.calls.at(-1)!);
    assert.match(firstPrompt, /<orbit_onboarding_step>[\s\S]*Step 3 of 4: Invite people to the team \(orbit:\/get-started#invite\)/);
    assert.ok(firstPrompt.includes(`"workspaces":[{"id":"${pub(wsId)}","name":"orbit"}]`), firstPrompt);
    assert.ok(firstPrompt.includes('"hasWorkspace":true,"memberCount":2,"pendingInvites":0,"pendingJoinRequests":0,"hasSharedWork":false'), firstPrompt);

    assert.equal(
      (await api(teamOwner, 'POST', `/help/ask/${pub(askId)}/messages`, { content: 'bad', guide: { flow: 'team', step: 'bogus' } })).status,
      400,
    );

    // Once a session is shared with the team and the owner switches to Step 1, both facts update on follow-up.
    await sql.query(`UPDATE "session" SET "visibility" = 'TEAM' WHERE "id" = $1::uuid`, [privateSessionId]);
    const switched = await api(teamOwner, 'POST', `/help/ask/${pub(askId)}/messages`, {
      content: '那第 1 步呢？',
      guide: { flow: 'team', step: 'model' },
    });
    assert.equal(switched.status, 201, switched.text);
    await settled(teamOwner, askId);
    const secondPrompt = promptOf(deepSeek.calls.at(-1)!);
    assert.match(secondPrompt, /<orbit_onboarding_step>[\s\S]*Step 1 of 4: Connect a model for the team \(orbit:\/get-started#model\)/);
    assert.ok(secondPrompt.includes('"hasSharedWork":true'), secondPrompt);

    const elsewhere = await api(teamOwner, 'POST', `/help/ask/${pub(askId)}/messages`, { content: '从问题列表继续追问' });
    assert.equal(elsewhere.status, 201, elsewhere.text);
    await settled(teamOwner, askId);
    const thirdPrompt = promptOf(deepSeek.calls.at(-1)!);
    assert.doesNotMatch(thirdPrompt, /<orbit_onboarding_step>/);
    assert.ok(thirdPrompt.includes('"kind":"TEAM"'));

    // A non-admin MEMBER claiming team Get started gets no onboarding-step prompt and no pending invite/request counts.
    const memberAsk = await api(teamMember, 'POST', '/help/ask', {
      content: 'Can I skip this?',
      guide: { flow: 'team', step: 'invite' },
    });
    assert.equal(memberAsk.status, 201, memberAsk.text);
    await settled(teamMember, toUuid(memberAsk.json.id));
    const memberPrompt = promptOf(deepSeek.calls.at(-1)!);
    assert.doesNotMatch(memberPrompt, /<orbit_onboarding_step>/);
    assert.doesNotMatch(memberPrompt, /"pendingInvites"/);
    assert.doesNotMatch(memberPrompt, /"pendingJoinRequests"/);
  });
});
