/**
 * What a team's wiki gathers by itself is made only of what everybody there sees (docs/team-design.md §7.1): the
 * projects, sessions and facts its upkeep reads, the documents' and the plan's materials, the reasons a document gives
 * for having changed, and what a proposal is told it resembles. Nobody asks for these, so no route's private row covers
 * them. Each is asked here by itself, with O's work private and with it shared (test-support/private-work-team.ts).
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/wiki/wiki-private-work.pg.spec.ts
 *
 * Not destructive: every row belongs to an account this run creates.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { WIKI_MAINTENANCE_RULES, WIKI_PRIVATE_SOURCE_NOTICE } from '@orbit/shared';

import { privateWorkTeam, WORD } from '../test-support/private-work-team';
import { seedToolCalls } from '../test-support/tool-call-events';
import { followWikiDocsAfterReceipts, followWikiDocsPress } from './wiki-docs-follow';
import { gatherDocMaterial } from './wiki-docs-material';
import { factsAfter, spaceProjectIds, spaceScope, wikiSessionsOfSpace, WikiMaintenance } from './wiki-maintenance';
import { wikiPlanMaterials } from './wiki-plan-job';
import { WikiService } from './wiki.service';

const URL = process.env.COORDINATOR_PG_URL;
const sha = (letter: string) => letter.repeat(40);

test("a team's wiki gathers nothing of one member's private work", { skip: !URL, timeout: 180_000 }, async (t) => {
  const { db, prisma, o, m, ownerId, workspaceId, by, session, task, project, askedTwice, saidTwice } = await privateWorkTeam(t, URL);
  const wiki = new WikiService(prisma);
  /** Read while O's work is private, and again once it is shared. */
  const readTwice = async (what: string, read: () => Promise<unknown>, hidden: unknown, shared: unknown) =>
    assert.deepEqual(await askedTwice(read), [hidden, shared], what);

  const repo = `example.invalid/${ownerId}`;
  await db.workspace.update({ where: { id: workspaceId }, data: { repoUrl: `https://${repo}` } });
  const { id: spaceId } = await db.wikiSpace.create({ data: { ownerId, slug: 'team', title: 'Wiki', repoUrlNorm: repo } });
  await db.wikiSpaceWorkspace.create({ data: { ownerId, spaceId, workspaceId } });
  await db.wikiPlan.create({ data: {
    ownerId, spaceId, version: 1, status: 'confirmed', origin: 'owner', categories: [], docsMin: 1, docsMax: 5, gate: {}, authorUserId: m, confirmedByUserId: m,
    confirmedAt: new Date(),
  } });

  // An hour ago, so that a page of case files does not wait for them to settle.
  const settled = new Date(Date.now() - 3_600_000);
  const { id: theirSchedule } = await db.schedule.create({ data: {
    ...by(o, 'schedule'), workspaceId, intent: 'x', prompt: 'x', rule: { kind: 'DAILY', time: '10:00' }, timezone: 'UTC', startAt: settled, accessLevel: 'CHECK_ONLY',
    envelopeWorkspaceId: workspaceId, envelopeAccessLevel: 'CHECK_ONLY', envelopeRunsPerWeek: 1, state: 'PAUSED',
  } });
  const [ours, theirs] = [await project(m, 'project'), await project(o, 'project')];
  const [ourTask, theirTask] = [await task(m, 'task', { projectId: ours }), await task(o, 'task', { projectId: theirs })];
  const ourSession = await session(m, 'session', { taskId: ourTask, lastTurnAt: settled });
  const theirSession = await session(o, 'session', { taskId: theirTask, lastTurnAt: settled });

  await t.test('the projects a space is made of, and the facts its upkeep reads', async () => {
    await readTwice('the projects that ran here', () => spaceProjectIds(prisma, ownerId, spaceId), [ours], [ours, theirs].sort());
    const assigned = await project(o, 'assigned');
    await task(o, 'assigned', { projectId: assigned, assigneeId: workspaceId });
    const scope = () => spaceScope(prisma, ownerId, spaceId);
    await readTwice('and those with a task assigned here', async () => (await scope()).projectIds, [ours], [ours, theirs, assigned].sort());

    // A shared task that is done, worked on in a conversation that changes a private schedule too.
    const [ourDone, theirDone] = [await task(m, 'done', { status: 'DONE', assigneeId: workspaceId }), await task(o, 'done', { status: 'DONE', assigneeId: workspaceId })];
    const mixed = await session(o, 'mixed', { taskId: ourDone, changeScheduleId: theirSchedule });
    const facts = async () => (await factsAfter(prisma, await scope(), null, new Date(), 100)).map(({ kind, ref, sessionId }) => [kind, ref, sessionId].join(' ')).sort();
    await readTwice('the facts', facts, [
      `session_settled ${ourSession} ${ourSession}`, `task_terminal ${ourDone} `,
    ].sort(), [
      `session_settled ${ourSession} ${ourSession}`, `session_settled ${theirSession} ${theirSession}`, `task_terminal ${ourDone} ${mixed}`, `task_terminal ${theirDone} `,
    ].sort());
    await readTwice('the sessions a backfill may name', async () => [...(await wikiSessionsOfSpace(prisma, await scope(), [ourSession, theirSession]))].sort(),
      [ourSession], [ourSession, theirSession].sort());
  });

  await t.test('a page of case files counts a batch and an error by what everybody sees', async () => {
    const { id: listId } = await db.taskList.create({ data: { ownerId, title: 'List' } });
    const failing = [await session(m, 'batch', { taskId: await task(m, 'one', { title: 'Batch 1', listId }), lastTurnAt: settled })];
    for (let n = 2; n <= WIKI_MAINTENANCE_RULES.batchTemplateMinTasks; n += 1) await task(o, 'more', { title: `Batch ${n}`, listId });
    while (failing.length < WIKI_MAINTENANCE_RULES.errorClusterMinSessions) failing.push(await session(o, 'failing', { lastTurnAt: settled }));
    await seedToolCalls(db, failing.map((sessionId) => ({ sessionId, name: 'Bash', output: 'no such lynx', isError: true })));
    const page = async () => {
      const { batches, errorClusters } = await new WikiMaintenance(prisma).dossierPage(ownerId, spaceId);
      return [batches.map((batch) => batch.tasks), errorClusters.map((cluster) => cluster.sessions)];
    };
    await readTwice('the batches and the errors', page, [[], []], [[WIKI_MAINTENANCE_RULES.batchTemplateMinTasks], [WIKI_MAINTENANCE_RULES.errorClusterMinSessions]]);
  });

  await t.test('why a document changed names no private chat, session, task or project', async () => {
    const follow = async (doing: () => Promise<unknown>) => {
      await db.wikiJob.deleteMany({ where: { ownerId } });
      await doing();
      return (await db.wikiJob.findFirstOrThrow({ where: { ownerId } })).input;
    };
    const press = { ownerId, spaceId, draftId: randomUUID(), chatId: theirSession, sections: [{ doc: 'x', key: 'x' }], entryIds: [] };
    await saidTwice('a press in a chat', () => follow(() => db.$transaction((tx) => followWikiDocsPress(tx, press))));
    for (const [what, detail] of [['a merge', {}], ['a landing', { source: 'integration-job' }]] as const) {
      const { id } = await db.sessionMergeReceipt.create({ data: {
        ownerId, sessionId: theirSession, taskId: theirTask, projectId: theirs, result: 'MERGED', sourceBranch: 'x', sourceSha: sha('a'), targetBranch: 'main',
        targetShaBefore: sha('b'), targetShaAfter: sha('c'), recordedBy: 'SERVER', idempotencyKey: randomUUID(), detail,
      } });
      await saidTwice(what, () => follow(() => followWikiDocsAfterReceipts(prisma, [id])));
    }
  });

  await t.test("a document and the plan are written from everybody's records", async () => {
    const { id: turnId } = await db.conversationTurn.create({ data: {
      sessionId: theirSession, seq: 1, clientTurnId: randomUUID(), content: `the ${WORD} is an axolotl`, status: 'ANSWERED', answeredAt: settled,
    } });
    const { id: entryId } = await db.wikiEntry.create({ data: {
      ownerId, spaceId, kind: 'concept', status: 'active', trust: 'confirmed', currentRevision: 1, title: 'Axolotl', summary: 'x', fields: { definition: 'x', boundaries: 'y' },
    } });
    const { id: revisionId } = await db.wikiEntryRevision.create({ data: {
      ownerId, entryId, revision: 1, title: 'Axolotl', summary: 'x', fields: {}, contentSha256: sha('d').padEnd(64, 'd'), authorKind: 'agent',
    } });
    await db.wikiSource.create({ data: { ownerId, revisionId, kind: 'turn', ref: turnId } });
    const condition = { projects: [ours, theirs], since: null, until: null, keywords: ['axolotl'], anchorPaths: [], entryKinds: [], topics: [], evidence: 'any' };
    await readTwice("a section's records", async () => {
      const { records, unresolved } = await gatherDocMaterial(db, wiki, { ownerId, spaceId, condition, literals: [] });
      return [records.map((record) => record.ref), unresolved.map((record) => record.ref)];
    }, [[], [turnId]], [[turnId], []]);

    const materials = () => wikiPlanMaterials(prisma, ownerId, spaceId);
    await saidTwice("the plan's materials", async () => (await materials()).projects);
    await saidTwice("the plan's materials", async () => (await materials()).sessions.items);
    const [hidden, shared] = await askedTwice(async () => (await materials()).sessions);
    assert.deepEqual([hidden.total, shared.total], [hidden.items.length, shared.items.length]);
  });

  await t.test('a proposal is told of a private one it resembles only in the session that made it', async () => {
    const entry = (title: string) => ({ kind: 'concept', title, summary: 'What a tapir eats at night.', fields: { definition: 'x', boundaries: 'y' } });
    const { id: resultEntryId } = await db.wikiEntry.create({ data: {
      ...entry(`${WORD} tapir`), ownerId, spaceId, status: 'proposed', trust: 'proposed', currentRevision: 1,
    } });
    await db.wikiChangeset.create({ data: {
      ownerId, spaceId, sessionId: theirSession, origin: 'agent', status: 'pending', expiresAt: new Date(Date.now() + 86_400_000),
      ops: { create: { seq: 0, op: 'add', payload: {}, resultEntryId, resultRevision: 1 } },
    } });
    const { id: ref } = await db.conversationTurn.create({ data: {
      sessionId: ourSession, seq: 1, clientTurnId: randomUUID(), content: 'x', status: 'ANSWERED', answeredAt: settled,
    } });
    // The second draft resembles the first, so its neighbours are looked up again once the first is written. An answer
    // names five at most: what was asked before is no longer among them.
    const drafts = ['A tapir', 'One more tapir'];
    const told = (sessionId: string) => async () => {
      await db.wikiEntry.deleteMany({ where: { ownerId, title: { in: drafts } } });
      const { ops } = await wiki.submitChangeset({ origin: 'agent', ownerId, userId: null, sessionId }, spaceId, {
        rationale: 'x', ops: drafts.map((title) => ({ op: 'add', entry: entry(title), sources: [{ kind: 'turn', ref }] })),
      }) as { ops: Array<{ similar?: Array<{ title: string }> }> };
      return ops.map((op) => (op.similar ?? []).some((near) => near.title.includes(WORD)));
    };
    await readTwice('another session', told(ourSession), [false, false], [true, true]);
    assert.deepEqual(await told(theirSession)(), [true, true]);
  });

  await t.test("a private session's proposal says who reads it once accepted, in the answer and in Review", async () => {
    const said = async () => [
      ...(await Promise.all([theirSession, ourSession].map(async (id) => (await wiki.proposalNotice(ownerId, id)).notice))),
      (await wiki.listReview({ ownerId, people: [o] }, spaceId)).find((changeset) => changeset.sessionId === theirSession)?.notice,
    ];
    await readTwice('the notice', said, [WIKI_PRIVATE_SOURCE_NOTICE, undefined, WIKI_PRIVATE_SOURCE_NOTICE], [undefined, undefined, undefined]);
  });
});
