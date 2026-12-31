/**
 * An approval card already sent for a session the member it went to no longer sees (docs/team-design.md §7.1,
 * docs/feishu-bot-design.md §5.3), against a real PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty and the
 * fake open platform. PushService, FeishuTransport and FeishuCardActions as the server builds them, in this process, once
 * for a FEISHU app, whose cards are Chinese, and once for a LARK app, whose cards are English. What it is held to:
 *
 *   (1) a click on such a card answers with a card that has no button and nothing of the session: no title, command,
 *       question, answer or outcome, whether the approval still waits, was answered, or is a question;
 *   (2) somebody who still sees the session gets the answered card with its content and outcome;
 *   (3) the reconcile that closes settled cards draws the same bare card without a click, once;
 *   (4) one of Orbit's own cards, which its decider answers without seeing the session (§7.3), keeps its content;
 *   (5) and stays open, as it was sent, for as long as it waits: through a reconcile, through a change of the session's
 *       visibility either way, and with fewer approvals on it once some are answered. It then says no more of the session
 *       than it did, and it closes once nothing on it waits.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/push/feishu-card-hidden.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';

import type { ConfigService } from '@nestjs/config';
import { type AccountRole, type PrismaClient, RunnerStatus, SessionDispatchOrigin } from '@prisma/client';
import { Client } from 'pg';

import { AccountsService } from '../accounts/accounts.service';
import type { FeishuAlert, FeishuCard } from '../feishu/cards/feishu-cards';
import { FeishuAppService } from '../feishu/feishu-app.service';
import { FeishuCardActions } from '../feishu/feishu-card-actions';
import { FEISHU_TEST_OPEN_PLATFORM_ENV } from '../feishu/feishu-open-platform';
import { FeishuOutbound } from '../feishu/feishu-outbound';
import type { FeishuRouter } from '../feishu/feishu-router';
import { FakeOpenPlatform } from '../feishu/test-support/fake-open-platform';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { encryptSecret } from '../providers/provider-crypto';
import type { QueueService } from '../queue/queue.service';
import { RealtimeService } from '../realtime/realtime.service';
import { APPROVAL_ABANDONED_STATUS } from '../sessions/abandoned-approvals';
import { SessionsService } from '../sessions/sessions.service';
import { FeishuTransport } from './feishu-transport';
import { PushService } from './push.service';

const URL_ = process.env.COORDINATOR_PG_URL;
process.env.PROVIDER_SECRET_KEY = `feishu-card-hidden-${randomUUID()}`;
const RUN = randomBytes(4).toString('hex');

/** What the cards below say of the session, none of which may be left on one. */
const TITLE = 'Rotate the keys';
const COMMAND = 'vault rotate --all';
const QUESTION = 'Which vault goes first?';
const OPTION = 'The payments vault';
const QUESTIONS = { questions: [{ question: QUESTION, header: 'Vault', multiSelect: false, options: [{ label: OPTION, description: 'It is the oldest' }] }] };

const LANGUAGES = [
  { platform: 'FEISHU', title: '审批', closed: /^Orbit 中已无需等待 · \d\d:\d\d UTC$/, allowed: /已在 Orbit 中允许 · 10:32 UTC/, open: '在 Orbit 中打开', stale: '已在 Orbit 中处理。', says: /隐藏|权限|私密|可见|会话/ },
  { platform: 'LARK', title: 'Approval', closed: /^No longer waiting in Orbit · \d\d:\d\d UTC$/, allowed: /Allowed in Orbit · 10:32 UTC/, open: 'Open in Orbit', stale: 'Already answered in Orbit.', says: /hidden|private|permission|access|visible|session/i },
] as const;

test('an approval card of a session its reader no longer sees names nothing of it', {
  skip: !URL_, concurrency: 1, timeout: 300_000,
}, async (t) => {
  const url = URL_!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const db: PrismaClient = prismaClientFor(url);
  const prisma = db as unknown as PrismaService;
  const fake = new FakeOpenPlatform();
  process.env[FEISHU_TEST_OPEN_PLATFORM_ENV] = await fake.start();
  t.after(async () => {
    await fake.stop();
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });

  const outbound = new FeishuOutbound();
  const transport = new FeishuTransport(prisma, new FeishuAppService(prisma), outbound);
  transport.wait = async () => undefined;
  const push = new PushService(prisma, { get: () => undefined } as unknown as ConfigService, transport);
  const sessions = new SessionsService(prisma, { notifySessionQueued: () => undefined } as unknown as QueueService, new RealtimeService(prisma, push));
  const accounts = new AccountsService(prisma, push, {} as never, { publishForUser: () => undefined } as never);
  const actions = new FeishuCardActions(prisma, {} as FeishuRouter, sessions, transport, outbound);

  for (const words of LANGUAGES) {
    const app = { platform: words.platform, appId: `cli_${randomBytes(8).toString('hex')}`, appSecret: `secret-${randomUUID()}` };
    fake.addApp(app);
    const teamId = randomUUID();
    await db.account.create({ data: { id: teamId, kind: 'TEAM', plan: 'TEAM', name: 'Harbor', slug: `harbor-${words.platform.toLowerCase()}-${RUN}` } });
    await db.feishuApp.create({
      data: { ownerId: teamId, platform: app.platform, appId: app.appId, appSecretEnc: encryptSecret(app.appSecret), alertsInFeishu: true, messageDetail: 'FULL' },
    });
    const member = async (name: string, role: AccountRole) => {
      const id = randomUUID();
      const openId = `ou_${name}_${words.platform}`;
      await db.user.create({ data: { id, email: `${name}-${id}@feishu-card-hidden.invalid`, name, passwordHash: 'x' } });
      await db.accountMember.create({ data: { accountId: teamId, userId: id, role } });
      await db.feishuMember.create({ data: { appId: app.appId, userId: id, openId } });
      return { id, openId };
    };
    const adam = await member('adam', 'ADMIN');
    const mina = await member('mina', 'MEMBER');
    const max = await member('max', 'MEMBER');
    const runnerId = randomUUID();
    await db.runner.create({
      data: { id: runnerId, ownerId: teamId, name: 'team runner', tokenHash: `hash-${runnerId}`, status: RunnerStatus.ONLINE, capabilities: [], capabilitiesReportedAt: new Date(), lastHeartbeatAt: new Date() },
    });
    const workspace = await db.workspace.create({ data: { ownerId: teamId, runnerId, name: `main ${RUN}`, enabled: true } });

    /** An approval in a session of `of`'s, and the live card `to` was sent about it. */
    const card = async (to: typeof mina, of: typeof mina, toolName = 'Bash', input: object = { command: COMMAND }) => {
      const session = await db.session.create({
        data: {
          ownerId: teamId, creatorId: of.id, requestedById: of.id, responsibleId: of.id, workspaceId: workspace.id, assignedRunnerId: runnerId, title: TITLE, prompt: 'the work',
          provider: 'claude', turnState: 'IN_FLIGHT', engineTurnActive: true, dispatchOrigin: SessionDispatchOrigin.USER, startedAt: new Date(), runtimeSessionId: randomUUID(),
        },
      });
      const approval = await db.approval.create({ data: { sessionId: session.id, toolName, input } });
      const messageId = `om_${randomUUID()}`;
      const alert: FeishuAlert = { kind: 'approval', sessionTitle: TITLE, approvals: [{ id: approval.id, toolName, input }] };
      await db.feishuMessage.create({
        data: {
          ownerId: teamId, appId: app.appId, collapseKey: `approval-${approval.id}:${to.id}`, kind: 'approval', receiveId: to.openId, messageId,
          sessionId: session.id, approvalId: approval.id, status: 'SENT', sentAt: new Date(), renderedRevision: 1, alert: alert as object,
        },
      });
      return { sessionId: session.id, approvalId: approval.id, messageId, toolName };
    };
    type Sent = Awaited<ReturnType<typeof card>>;
    const allow = ({ approvalId }: Sent) =>
      db.approval.update({ where: { id: approvalId }, data: { status: 'ALLOWED', decidedAt: new Date('2026-12-01T10:32:00Z'), decidedCredentialKind: 'LOGIN' } });
    const click = (who: typeof mina, { messageId, approvalId, toolName }: Sent) => actions.answer({
      appId: app.appId, eventId: `ev-${randomUUID()}`, eventType: 'card.action.trigger',
      payload: { event: { operator: { open_id: who.openId }, action: { value: { action: toolName === 'AskUserQuestion' ? 'question.answer' : 'approval.allow', approvalId }, form_value: { a0_q0: '0' } } } },
    }, { ownerId: teamId, actorId: who.id, credential: { kind: 'FEISHU', appId: app.appId, openId: who.openId, messageId } as never });
    const statusOf = async ({ messageId }: Sent) => (await db.feishuMessage.findUniqueOrThrow({ where: { messageId } })).status;
    const patches = ({ messageId }: Sent) => fake.messages
      .filter((m) => m.method === 'PATCH' && m.path === `/open-apis/im/v1/messages/${messageId}`)
      .map((m) => JSON.parse((m.body as { content: string }).content) as FeishuCard);
    const reconcile = async () => {
      await (push as unknown as { reconcileBadge(ownerId: string): Promise<void> }).reconcileBadge(teamId);
      await push.feishuIdle();
    };
    const assertBare = (drawn: FeishuCard | undefined, { sessionId, approvalId, toolName }: Sent) => {
      assert.ok(drawn, 'the card is drawn again');
      const all = JSON.stringify(drawn);
      assert.doesNotMatch(all, /"(button|form|input|select_static|multi_select_static)"|callback/, 'nothing to press');
      for (const secret of [TITLE, COMMAND, QUESTION, OPTION, 'Vault', toolName, sessionId, approvalId, '/sessions/', '10:32']) {
        assert.ok(!all.includes(secret), `${secret} is on ${all}`);
      }
      const [line, link, ...more] = drawn.body.elements;
      assert.match(line!.text.content, words.closed, 'one line, the one of any card that no longer waits');
      assert.deepEqual([link, more], [{ tag: 'markdown', content: `[${words.open}](http://localhost:2086/)` }, []]);
      assert.deepEqual(drawn.header, { title: { tag: 'plain_text', content: words.title }, subtitle: { tag: 'plain_text', content: '' }, template: 'grey' });
      assert.doesNotMatch(all, words.says, 'nor why');
    };

    await t.test(`(1) ${words.platform}: a click on a hidden session's card draws it bare`, async () => {
      const waiting = await card(mina, max);
      const answered = await card(mina, max);
      await allow(answered);
      const question = await card(mina, max, 'AskUserQuestion', QUESTIONS);
      for (const [what, sent] of Object.entries({ waiting, answered, question })) {
        const before = await db.approval.findUniqueOrThrow({ where: { id: sent.approvalId } });
        const reply = await click(mina, sent);
        assert.deepEqual(reply.toast, { type: 'info', content: words.stale }, what);
        assertBare(reply.card?.data, sent);
        assert.equal(await statusOf(sent), 'CLOSED', what);
        assert.deepEqual(await db.approval.findUniqueOrThrow({ where: { id: sent.approvalId } }), before, `${what}: the approval is not touched`);
      }
      // A card closed with its outcome before the session was hidden, clicked in a client that still shows its buttons.
      assertBare((await click(mina, answered)).card?.data, answered);
    });

    await t.test(`(2) ${words.platform}: whoever sees the session gets the answered card as before`, async () => {
      const own = await card(mina, mina);
      const shared = await card(mina, max);
      await db.session.update({ where: { id: shared.sessionId }, data: { visibility: 'TEAM' } });
      for (const sent of [own, shared]) {
        await allow(sent);
        const reply = await click(mina, sent);
        assert.deepEqual(reply.toast, { type: 'info', content: words.stale });
        const drawn = reply.card!.data;
        assert.deepEqual([drawn.header.title.content, drawn.header.subtitle.content, drawn.header.template], [TITLE, 'Bash', 'grey']);
        assert.match(drawn.body.elements[0]!.text.content, words.allowed);
        assert.match(JSON.stringify(drawn), new RegExp(COMMAND));
      }
    });

    await t.test(`(3) ${words.platform}: the reconcile draws a hidden session's card bare without a click`, async () => {
      const waiting = await card(mina, max);
      const answered = await card(mina, max);
      const seen = await card(mina, mina);
      await allow(answered);
      await allow(seen);
      await reconcile();
      await reconcile();
      for (const sent of [waiting, answered]) {
        assert.equal(patches(sent).length, 1, 'drawn once');
        assertBare(patches(sent)[0], sent);
        assert.equal(await statusOf(sent), 'CLOSED');
      }
      assert.equal(patches(seen).length, 1);
      assert.match(JSON.stringify(patches(seen)[0]), new RegExp(`${TITLE}.*${COMMAND}`), 'one they see keeps its content');
      assert.match(JSON.stringify(patches(seen)[0]), words.allowed);
    });

    await t.test(`(4) ${words.platform}: Orbit's own card keeps its content for whoever decides it`, async () => {
      const resource = await card(adam, max, 'orbit_agent_create', { name: 'Docs writer' });
      const lost = await card(mina, max, 'orbit_agent_create', { name: 'Docs writer' });
      await allow(resource);
      await allow(lost);
      await reconcile();
      assert.match(JSON.stringify(patches(resource)[0]), /10:32 UTC/, 'its outcome');
      assert.match(JSON.stringify(patches(resource)[0]), /Docs writer/);
      assertBare(patches(lost)[0], lost);
    });

    const DOCS = { name: 'Docs writer' };
    /** As the member in charge does it, up to the end of the reconcile that schedules. */
    const show = async ({ sessionId }: Sent, visibility: 'PRIVATE' | 'TEAM') => {
      await accounts.setWorkVisibility(teamId, max.id, 'session', sessionId, visibility);
      const timers = (push as unknown as { syncTimers: Map<string, NodeJS.Timeout> }).syncTimers;
      assert.ok(timers.has(teamId), 'the change schedules a reconcile');
      clearTimeout(timers.get(teamId));
      timers.delete(teamId);
      await reconcile();
    };
    const assertUntouched = async (sent: Sent, when: string) =>
      assert.deepEqual([await statusOf(sent), patches(sent)], ['SENT', []], `${when}: the card is open, as it was sent`);

    await t.test(`(5a) ${words.platform}: a card its decider can still answer stays open while the session is hidden`, async () => {
      const waiting = await card(adam, max, 'orbit_agent_create', DOCS);
      const lost = await card(mina, max, 'orbit_agent_create', DOCS);
      const mine = async () => push.needsYouSessions({ ownerId: teamId, people: [adam.id] });
      assert.ok((await mine()).includes(waiting.approvalId), 'Orbit lists it as waiting on the admin');
      await reconcile();
      await assertUntouched(waiting, 'a reconcile');
      assertBare(patches(lost)[0], lost);
      await show(waiting, 'TEAM');
      assert.ok((await mine()).includes(waiting.sessionId));
      await assertUntouched(waiting, 'shared with the team');
      await show(waiting, 'PRIVATE');
      await assertUntouched(waiting, 'private again');
      await db.approval.update({ where: { id: waiting.approvalId }, data: { status: 'DENIED', decidedAt: new Date('2026-12-01T10:32:00Z'), decidedCredentialKind: 'LOGIN' } });
      await reconcile();
      const [drawn, ...more] = patches(waiting);
      assert.deepEqual([await statusOf(waiting), more], ['CLOSED', []]);
      assert.match(JSON.stringify(drawn), /10:32 UTC/);
      assert.doesNotMatch(JSON.stringify(drawn), /"tag":"button"/);
    });

    await t.test(`(5b) ${words.platform}: and closes when what it asks is withdrawn`, async () => {
      const waiting = await card(adam, max, 'orbit_agent_create', DOCS);
      await reconcile();
      await assertUntouched(waiting, 'a reconcile');
      await db.approval.update({ where: { id: waiting.approvalId }, data: { status: APPROVAL_ABANDONED_STATUS } });
      await reconcile();
      assert.equal(await statusOf(waiting), 'CLOSED');
      assert.match(patches(waiting)[0]!.body.elements[0]!.text.content, words.closed);
      assert.doesNotMatch(JSON.stringify(patches(waiting)[0]), /"tag":"button"/);
    });

    await t.test(`(5c) ${words.platform}: drawn again with fewer on it, it says no more of the session than it did`, async () => {
      const sent = await card(adam, max, 'orbit_agent_create', DOCS);
      const ask = (name: string) => db.approval.create({ data: { sessionId: sent.sessionId, toolName: 'orbit_agent_create', input: { name } } });
      const second = await ask('Release writer');
      const alert: FeishuAlert = {
        kind: 'approval', sessionTitle: TITLE,
        approvals: [{ id: sent.approvalId, toolName: sent.toolName, input: DOCS }, { id: second.id, toolName: sent.toolName, input: { name: 'Release writer' } }],
      };
      await db.feishuMessage.update({ where: { messageId: sent.messageId }, data: { alert: alert as object } });
      // What happens in the session once it is hidden is not the admin's to read here.
      await db.session.update({ where: { id: sent.sessionId }, data: { title: 'Renamed in private' } });
      await ask('Raised in private');
      await allow(sent);
      await reconcile();
      await reconcile();
      const [drawn, ...more] = patches(sent);
      assert.deepEqual([await statusOf(sent), more], ['SENT', []], 'drawn once, and open');
      const all = JSON.stringify(drawn);
      assert.match(all, /"tag":"button"/);
      assert.match(all, /Release writer/);
      assert.equal(drawn!.header.title.content, TITLE);
      assert.doesNotMatch(all, /Docs writer|in private/);
      await db.approval.update({ where: { id: second.id }, data: { status: 'ALLOWED', decidedAt: new Date('2026-12-01T10:32:00Z') } });
      await reconcile();
      assert.equal(await statusOf(sent), 'CLOSED');
      assert.doesNotMatch(JSON.stringify(patches(sent).at(-1)), /"tag":"button"|in private/);
    });
  }
});
