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
  const { db, prisma, sql, o, m, ownerId, member, workspaceId, session, task, project } = await privateWorkTeam(t, URL);
  const [realFetch, realKey] = [globalThis.fetch, process.env.DEEPSEEK_API_KEY];
  process.env.DEEPSEEK_API_KEY = 'test-key';
  /** Each text sent to the translator, with the languages its instructions name. */
  const asked: Array<{ text: string; system: string }> = [];
  const nameOf = (lang: 'zh-Hans' | 'ja' | 'en') => TRANSLATION_LANGUAGE_NAMES[lang];
  const into = (lang: 'zh-Hans' | 'ja', text: string) => `${lang}[${text}]`;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    if (!String(input).startsWith('https://api.deepseek.com/')) return realFetch(input, init);
    const { messages } = JSON.parse(String(init?.body)) as { messages: Array<{ role: string; content: string }> };
    const said = (role: string) => messages.find((message) => message.role === role)!.content;
    asked.push({ text: said('user'), system: said('system') });
    const lang = said('system').includes(nameOf('ja')) ? 'ja' : 'zh-Hans';
    return { ok: true, json: async () => ({ choices: [{ finish_reason: 'stop', message: { content: into(lang, said('user')) } }] }) } as Response;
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
    await requests.complete(ownerId, id, { text: 'the near one' }, null, m);
    assert.deepEqual(asked.map(({ text }) => text), ['the near one'], '(c)');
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
      decidingSessionId: judging, decision: 'SEND_BACK', evidenceRevision, note: 'check the phones',
    } as never, { door: 'USER', userId: ownerId });
    assert.deepEqual(asked.map(({ text }) => text), ['check the phones'], '(c)');
    assert.ok(asked[0]!.system.includes(nameOf('zh-Hans')), asked[0]!.system);
  });
});
