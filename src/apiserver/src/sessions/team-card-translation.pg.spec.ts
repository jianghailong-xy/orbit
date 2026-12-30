/**
 * Settings › Translation in a team (docs/team-design.md §8.2): an owner request and an evidence revision are translated
 * by the settings of whoever reads them, over a real PostgreSQL with DeepSeek stubbed.
 *
 *   (a) filed, with nobody reading: into the language of the member the work answers to;
 *   (b) read by another member: into theirs, once, and each keeps being given their own, so that two readers never have
 *       a card translated back and forth; one with translation off is given the card as it was written;
 *   (c) what a member answers goes to the agent from the language that member writes in.
 *
 * A personal account is as it was: owner-card-translation.pg.spec.ts and owner-card-translation-more.pg.spec.ts.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/sessions/team-card-translation.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { firstValueFrom, of, take, timeout, toArray } from 'rxjs';

import { ProjectAcceptanceService } from '../projects/project-acceptance.service';
import { ProjectHandoffService } from '../projects/project-handoff.service';
import { ProjectOpenItemService } from '../projects/project-open-item.service';
import { ProjectsService } from '../projects/projects.service';
import { RunnerApiController } from '../runner-api/runner-api.controller';
import { TaskOwnerConfirmationService } from '../tasks/task-owner-confirmation.service';
import { OwnerConfirmationReviewService } from '../tasks/owner-confirmation-review.service';
import { PromptOptimizerController, PromptOptimizerService } from './prompt-optimizer';
import { SessionsController } from './sessions.controller';
import { SessionsService } from './sessions.service';
import { TRANSLATION_LANGUAGE_NAMES } from '@orbit/shared';
import { CreatorType } from '@prisma/client';

import { OwnerRequestsService } from '../owner-requests/owner-requests.service';
import { OwnerSecretsService } from '../owner-requests/owner-secrets.service';
import { privateWorkTeam } from '../test-support/private-work-team';
import { seedToolCalls } from '../test-support/tool-call-events';
import { TaskCompletionEvidenceService } from '../tasks/task-completion-evidence.service';
import { replyTranslationsSettled } from './reply-translation';

const URL = process.env.COORDINATOR_PG_URL;
process.env.PROVIDER_SECRET_KEY ??= 'team-card-translation-pg-spec-key';

test("a team's cards are translated for whoever reads them", { skip: !URL, concurrency: 1, timeout: 180_000 }, async (t) => {
  const { db, prisma, sql, o, m, ownerId, member, runnerId, workspaceId, session, task, project } = await privateWorkTeam(t, URL);
  const [realFetch, realKey] = [globalThis.fetch, process.env.DEEPSEEK_API_KEY];
  process.env.DEEPSEEK_API_KEY = 'test-key';
  /** Each text sent to the translator, with the languages its instructions name. */
  const asked: Array<{ text: string; system: string }> = [];
  const nameOf = (lang: 'zh-Hans' | 'ja' | 'en') => TRANSLATION_LANGUAGE_NAMES[lang];
  const into = (lang: 'zh-Hans' | 'ja', text: string) => `${lang}[${text}]`;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    if (!String(input).startsWith('https://api.deepseek.com/')) return realFetch(input, init);
    const { messages } = JSON.parse(String(init?.body)) as { messages: Array<{ role: string; content: string }> };
    const said = (role: string) => messages.find((message) => message.role === role)!.content.replace(/^<source_text>\n([\s\S]*)\n<\/source_text>$/, '$1');
    asked.push({ text: said('user'), system: said('system') });
    const lang = said('system').includes(nameOf('ja')) ? 'ja' : 'zh-Hans';
    const content = said('system').includes('"segments"')
      ? JSON.stringify({ segments: [{ text: 'Improved' }], language: 'en', gloss: into(lang, 'Improved') })
      : into(lang, said('user'));
    return { ok: true, json: async () => ({ choices: [{ finish_reason: 'stop', message: { content } }] }) } as Response;
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = realFetch;
    if (realKey === undefined) delete process.env.DEEPSEEK_API_KEY;
    else process.env.DEEPSEEK_API_KEY = realKey;
  });
  const settle = async () => {
    for (let i = 0; i < 5; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      await replyTranslationsSettled();
    }
  };

  const off = await member('MEMBER');
  const prefer = (id: string, translationLanguage: string, translationEnabled = true) =>
    db.user.update({ where: { id }, data: { preferences: { translationEnabled, translationLanguage } } });
  await prefer(m, 'zh-Hans');
  await prefer(o, 'ja');
  await prefer(off, 'ja', false);
  const reading = (person: string) => ({ ownerId, people: [person] });
  const quiet = new Proxy({}, { get: (_target, key) => (key === 'then' ? undefined : () => undefined) }) as never;
  const requests = new OwnerRequestsService(prisma, new OwnerSecretsService(prisma), undefined, undefined, quiet);
  const evidence = new TaskCompletionEvidenceService(prisma, undefined, undefined, quiet);

  /** Read by each of the three, before and after O's own translation is made, and again. */
  const readByAll = async (stored: () => Promise<{ lang?: string } | null>, served: (person: string) => Promise<unknown>, expected: (lang: 'zh-Hans' | 'ja') => object) => {
    // Filing resolves responsibility before the background job enters the queue. Wait for that
    // write without opening the card, which would itself enqueue a translation.
    const deadline = Date.now() + 5000;
    while (!(await stored()) && Date.now() < deadline) await settle();
    assert.deepEqual(await stored(), expected('zh-Hans'), '(a) made for the one the work answers to, before anybody read it');
    assert.deepEqual(await served(m), expected('zh-Hans'));
    const before = asked.length;
    assert.equal(await served(off), undefined, '(b) translation off: as it was written');
    assert.equal(await served(o), undefined, 'not in the language of somebody else');
    await settle();
    const made = asked.length - before;
    assert.ok(made > 0);
    for (let i = 0; i < 2; i += 1) {
      assert.deepEqual(await served(o), expected('ja'), 'theirs');
      assert.deepEqual(await served(m), expected('zh-Hans'), "and M's is still there");
      assert.equal(await served(off), undefined);
      await settle();
    }
    assert.equal(asked.length - before, made, 'each language once, however often the two of them read');
  };

  await t.test('an owner request', async () => {
    const asking = await session(m, 'the asking conversation');
    const { id } = await requests.file(ownerId, asking, {
      kind: 'DECISION', title: 'Pick a region', why: 'The deploy needs one.', options: [{ label: 'us-east' }, { label: 'eu-west' }], clientRequestId: randomUUID(),
    });
    await settle();
    await readByAll(
      async () => (await sql.query('SELECT translation FROM owner_request WHERE id = $1', [id])).rows[0].translation,
      async (person) => (await requests.list(reading(person), 'all')).requests.find((row) => row.id === id)!.translation ?? undefined,
      (lang) => ({ lang, title: into(lang, 'Pick a region'), why: into(lang, 'The deploy needs one.'), options: [{ label: into(lang, 'us-east') }, { label: into(lang, 'eu-west') }] }),
    );
    assert.deepEqual((await requests.get(ownerId, id, o)).translation, (await requests.list(reading(o), 'all')).requests.find((row) => row.id === id)!.translation);

    asked.length = 0;
    await requests.complete(ownerId, id, { text: '近的那个' }, null, m);
    assert.deepEqual(asked.map(({ text }) => text), ['近的那个'], '(c)');
    assert.ok(asked[0]!.system.includes(nameOf('zh-Hans')) && asked[0]!.system.includes(nameOf('en')), asked[0]!.system);
  });

  await t.test('an evidence revision', async () => {
    const taskId = await task(m, 'judged work', { acceptanceCriteria: 'it holds', assigneeId: workspaceId, projectId: await project(m, 'project') });
    const working = await session(m, 'the run', { taskId, startsTaskWork: true });
    const toolUseId = `toolu_${randomUUID().slice(0, 8)}`;
    await seedToolCalls(db, { sessionId: working, name: 'Bash', toolUseId, input: { command: 'npm test' }, isError: false });
    const judging = await session(m, 'the judging conversation');
    await evidence.submit(ownerId, taskId, { type: CreatorType.AGENT, id: workspaceId }, {
      sourceSessionId: working, evidence: { claim: 'It is done.', checks: [{ kind: 'TOOL_CALL', ref: toolUseId }], gaps: ['Phones were not checked.'] },
    });
    await settle();
    const rowFor = async (person: string) => {
      const { pending, waitingOnYou } = await evidence.pending(reading(person), judging);
      const row = [...pending, ...waitingOnYou].find((one) => one.taskId === taskId);
      assert.ok(row, 'the revision waits for the judging conversation');
      return row;
    };
    await readByAll(
      async () => (await sql.query('SELECT translation FROM task_completion_evidence WHERE task_id = $1', [taskId])).rows[0].translation,
      async (person) => (await rowFor(person)).translation,
      (lang) => ({ lang, claim: into(lang, 'It is done.'), gaps: [into(lang, 'Phones were not checked.')] }),
    );

    asked.length = 0;
    const { evidenceRevision } = await rowFor(m);
    await evidence.decide(ownerId, taskId, { type: CreatorType.USER, id: m }, {
      decidingSessionId: judging, decision: 'SEND_BACK', evidenceRevision, note: '请检查手机',
    } as never, { door: 'USER', userId: ownerId });
    assert.deepEqual(asked.map(({ text }) => text), ['请检查手机'], '(c)');
    assert.ok(asked[0]!.system.includes(nameOf('zh-Hans')), asked[0]!.system);
  });
  const sessions = new SessionsService(prisma, quiet, quiet);
  const api = new SessionsController(sessions, prisma, quiet, quiet, quiet, quiet);

  await t.test('the sender, not the session requester, chooses the message and reply languages', async () => {
    const sessionId = await session(m, 'shared conversation', { turnState: 'IN_FLIGHT', numTurns: 1, provider: 'claude', engine: 'claude' });
    const sent = await sessions.createTurn(ownerId, sessionId, {
      clientTurnId: randomUUID(), content: '確認してください', intent: 'NEXT_TURN',
    }, { translate: true, sentById: o });
    await sessions.translationsSettled();
    const turn = await db.conversationTurn.findUniqueOrThrow({ where: { id: sent.turnId } });
    assert.equal(turn.translationLang, 'ja');
    assert.equal(turn.content, into('ja', '確認してください'));
    const runner = new RunnerApiController(prisma, quiet, quiet, quiet, quiet, quiet, quiet, undefined, undefined, undefined, undefined, sessions);
    await runner.events({ id: runnerId } as never, sessionId, {
      events: [turn.id, null].map((turnId, i) => ({
        seq: i + 1, type: 'assistant', ts: new Date().toISOString(), ...(turnId ? { turnId } : {}), payload: { text: 'Checked' },
      })),
    } as never);
    await settle();
    const page = async (actorId: string) => (await api.eventPage({ ownerId, actorId } as never, sessionId)).events
      .map(({ payload }) => (payload as { translation?: { lang: string } }).translation?.lang);
    assert.deepEqual(await page(o), ['ja', undefined]);
    assert.deepEqual(await page(m), [undefined, 'zh-Hans']);
    assert.deepEqual(await page(off), [undefined, undefined]);
    assert.deepEqual((await api.eventFull({ ownerId, actorId: off } as never, sessionId, '1')).payload, { text: 'Checked' });
    assert.deepEqual((await sessions.getSharedEventFull(sessionId, 1)).payload, { text: 'Checked' });
    const realtime = {
      turnPrefix: () => ({ text: '', thinking: '' }),
      streamForRun: () => of(
        { seq: 0, type: 'translation', payload: { of: 1, lang: 'ja', text: 'First' } },
        { seq: 0, type: 'translation', payload: { of: 2, lang: 'zh-Hans', text: 'Second' } },
      ),
    };
    const stream = new SessionsController(sessions, prisma, realtime as never, quiet, quiet, quiet);
    const frames = await firstValueFrom(stream.events({ ownerId, actorId: m } as never, sessionId)
      .pipe(take(3), timeout(5000), toArray()));
    const payloads = frames.map(({ data }) => (data as { payload: { lang?: string; translation?: { lang: string } } }).payload);
    assert.deepEqual(payloads.map((p) => p.lang ?? p.translation?.lang), [undefined, 'zh-Hans', 'zh-Hans']);
  });

  await t.test('the optimized draft follows its writer', async () => {
    const optimizer = new PromptOptimizerController(new PromptOptimizerService(prisma, quiet));
    const optimize = (actorId: string) => optimizer.optimize({ ownerId, actorId } as never, { draft: 'Check' });
    assert.equal((await optimize(o)).gloss, into('ja', 'Improved'));
    assert.equal((await optimize(off)).gloss, undefined);
  });

  const asking = await session(m, 'filing conversation');
  await t.test('two members opening an approval together keep both translations', async () => {
    const card = await db.approval.create({ data: { sessionId: asking, toolName: 'Bash', input: { description: 'Check' } } });
    const read = async (person: string) => (await sessions.listApprovals(ownerId, asking, undefined, undefined, undefined, person))
      .find((row) => row.id === card.id)?.translation;
    await Promise.all([read(m), read(o)]);
    await replyTranslationsSettled();
    assert.equal((await read(m))?.description, into('zh-Hans', 'Check'));
    assert.equal((await read(o))?.description, into('ja', 'Check'));
    assert.equal(await read(off), undefined);
  });

  await t.test('an open question keeps both reader languages', async () => {
    const projectId = await project(m, 'Question', { coordinatorSessionId: asking });
    const items = new ProjectOpenItemService(prisma, sessions, undefined, quiet);
    const { id } = await db.projectOpenItem.create({ data: {
      projectId, ownerId, kind: 'COORDINATOR_QUESTION', state: 'OPEN', assignee: 'OWNER', assigneeReason: 'DEFAULT',
      dedupeKey: randomUUID(), title: 'Choose', askedBySessionId: asking,
      payload: { question: 'Ship?', options: [], blocksTaskIds: [], ifUnanswered: null }, waitingSince: new Date(), assignedAt: new Date(),
    } });
    items['translateFiledItem'](ownerId, projectId, id, 'question');
    await settle();
    await readByAll(
      async () => (await sql.query('SELECT translation FROM project_open_item WHERE id = $1', [id])).rows[0].translation,
      async (person) => {
        const view = await items.list(ownerId, projectId, reading(person));
        const translation = view.needsYou.find((item) => item.itemId === id)?.translation;
        return translation && { lang: translation.lang, question: translation.question };
      },
      (lang) => ({ lang, question: into(lang, 'Ship?') }),
    );
  });

  await t.test('a handoff answers to the destination project', async () => {
    const handoffs = new ProjectHandoffService(prisma);
    const from = await project(o, 'Source', { visibility: 'TEAM' });
    const to = await project(m, 'Destination');
    const id = randomUUID();
    await sql.query(`INSERT INTO project_handoff_approval
      (id,owner_id,from_project_id,to_project_id,kind,payload_digest,crossing_key,state,title,reason,requested_by_session_id,requested_at)
      VALUES ($1,$2,$3,$4,'FILE_TASK',$5,$6,'PENDING','Move','Related',$7,now())`,
      [id, ownerId, from, to, 'a'.repeat(64), 'b'.repeat(64), asking]);
    handoffs.translateFiled(ownerId, id);
    await settle();
    await readByAll(
      async () => (await sql.query('SELECT translation FROM project_handoff_approval WHERE id = $1', [id])).rows[0].translation,
      async (readerId) => (await handoffs.listForProject(ownerId, from, { readerId }))[0]?.translation,
      (lang) => ({ lang, title: into(lang, 'Move'), reason: into(lang, 'Related') }),
    );
  });

  await t.test('a criteria proposal follows the project and its readers', async () => {
    const projects = new ProjectsService(prisma, new ProjectAcceptanceService(prisma), undefined, quiet);
    const projectId = await project(m, 'Criteria');
    const verificationMethod = 'Read the report';
    const edit = (items: Array<{ id?: string; text: string }>) => projects.update(ownerId, projectId, {
      acceptanceCriteriaItems: items.map(({ id, text }) => ({ id, text, verificationMethod })),
    } as never, undefined, undefined, m);
    await edit([{ text: 'First' }, { text: 'Second' }]);
    const first = await db.projectAcceptanceCriterionDefinition.findFirstOrThrow({ where: { projectId, text: 'First' } });
    const held = await edit([first]) as { acceptanceCriteriaHold: { intentId: string } };
    await settle();
    await readByAll(
      async () => (await sql.query('SELECT translation FROM project_criteria_change_translation WHERE intent_id = $1', [held.acceptanceCriteriaHold.intentId])).rows[0].translation,
      async (person) => (await projects.pendingCriteriaDecisions(ownerId, projectId, undefined, person)).pending[0]?.translation,
      (lang) => ({ lang, proposed: [{ text: into(lang, 'First'), verificationMethod: into(lang, verificationMethod) }] }),
    );
  });

  await t.test('the confirmation review follows the task and its readers', async () => {
    const taskId = await task(m, 'Confirm', { completionCriterion: 'OWNER_CONFIRMED', acceptanceCriteria: 'It works', assigneeId: workspaceId });
    const sessionId = await session(m, 'Report', { taskId });
    const claim = { taskId, ownerId, sessionId, turnId: randomUUID() };
    const { id: claimId } = await db.taskOwnerConfirmationClaim.create({ data: claim });
    const { id: requestId } = await db.taskOwnerConfirmationRequest.create({ data: { ...claim, claimId } });
    const { id: reviewId } = await db.taskOwnerConfirmationReview.create({ data: {
      requestId, taskId, ownerId, reviewerKind: 'TASK_CREATOR', reviewerSessionId: asking,
      windowSeconds: 600, dueAt: new Date(Date.now() + 600_000),
    } });
    const { id } = await db.taskOwnerConfirmationReviewRecord.create({ data: {
      reviewId, requestId, taskId, ownerId, kind: 'REVIEW', judgment: 'Ready', sessionId: asking,
      turnId: randomUUID(), recordedAt: new Date(), body: { checked: [], notChecked: [], needsYou: [], leftOpen: [] },
    } });
    const reviews = new OwnerConfirmationReviewService(prisma, sessions, quiet);
    reviews['translateLater'](ownerId, taskId, id, sessionId);
    const confirmations = new TaskOwnerConfirmationService(prisma, sessions, undefined, quiet);
    await settle();
    await readByAll(
      async () => (await sql.query('SELECT translation FROM task_owner_confirmation_review_record WHERE id = $1', [id])).rows[0].translation,
      async (person) => (await confirmations.read(ownerId, taskId, person)).waiting?.review?.review?.translation,
      (lang) => ({ lang, judgment: into(lang, 'Ready') }),
    );
  });

  await t.test('secret grant labels follow the reader', async () => {
    const { id: requestId } = await db.ownerRequest.create({ data: {
      ownerId, askedBySessionId: asking, kind: 'SECRET', title: 'Key', why: 'Deploy',
      secretSpec: { name: 'key', runnerId, envVar: 'KEY' },
      translation: { lang: 'ja', title: 'Japanese label', others: [{ lang: 'zh-Hans', title: 'Chinese label' }] },
    } });
    await db.ownerRequestSecret.create({ data: {
      ownerId, requestId, runnerId, sessionId: asking, name: 'KEY', exposure: 'ENV', state: 'REMOVING',
      expiresAt: new Date(Date.now() + 600_000), endReason: 'REVOKED',
    } });
    const secrets = new OwnerSecretsService(prisma);
    const label = async (person: string) => (await secrets.listGrants(reading(person), false)).grants[0]?.label;
    assert.deepEqual(await Promise.all([label(m), label(o), label(off)]), ['Chinese label', 'Japanese label', 'Key']);
  });
});
