/**
 * A PUBLIC_PREVIEW card in a team (docs/team-design.md §5, §7), over HTTP to the production apiserver:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/owner-requests/public-preview-team.pg.spec.ts
 *
 *   (1) in work shared with the team, only its responsible person confirms or declines the card. An ADMIN, the OWNER and
 *       another MEMBER are refused NOT_IN_CHARGE and a VIEWER for their role, and neither the card nor the route changes;
 *   (2) in private work nobody else finds the card: not by its id, not in a list, and not by answering it;
 *   (3) an ADMIN answers the cards of their own work, and a member an ADMIN put in charge answers from then on.
 *
 * The card is filed through `requestPublicPreview`, as the expose door files it (sandbox-control.pg.spec.ts, 15). Not
 * destructive: every row belongs to a user this run creates, but the deployment's switch for public previews.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { JwtService } from '@nestjs/jwt';
import { toUuid } from '@orbit/shared';
import type { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { startApiserver, type Apiserver, type Reply } from '../auth/pat-test-apiserver';
import { TEAM_ROLE_REQUIRED } from '../auth/team-role';
import { censusFixtures, type CensusAccount } from '../auth/tenant-isolation-fixtures';
import { NOT_IN_CHARGE } from '../auth/work-decisions';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { OwnerRequestsService } from './owner-requests.service';
import { OwnerSecretsService } from './owner-secrets.service';

const URL = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
const MINUTES = 60;

test('a public-preview card in a team is answered by the one its work answers to', { skip: !URL, concurrency: 1, timeout: 300_000 }, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const db: PrismaClient = prismaClientFor(url);
  let server: Apiserver | undefined;
  t.after(async () => {
    await server?.stop();
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  await verifyCoordinatorPgIdentity(sql);
  const jwtSecret = `public-preview-team-${randomUUID()}`;
  server = await startApiserver(url, jwtSecret, { MODEL_CATALOG_URL: 'http://127.0.0.1:9/' });
  const { api, ok, account, team, runner, workspace, session } = censusFixtures({ run: RUN, db, sql, server, jwt: new JwtService({ secret: jwtSecret }) });
  await db.sandboxDeploymentSetting.upsert({ where: { id: 1 }, create: { id: 1, publicPreviews: true }, update: { publicPreviews: true } });

  const people = {
    owner: await account('owner', 'MEMBER'), admin: await account('admin', 'MEMBER'), maya: await account('maya', 'MEMBER'),
    noah: await account('noah', 'MEMBER'), viewer: await account('viewer', 'MEMBER'),
  };
  const teamId = await team('preview', [
    [people.owner, 'OWNER'], [people.admin, 'ADMIN'], [people.maya, 'MEMBER'], [people.noah, 'MEMBER'], [people.viewer, 'VIEWER'],
  ]);
  const [owner, admin, maya, noah, viewer] = Object.values(people).map((who): CensusAccount => ({ ...who, accountId: teamId }));
  const runnerId = await runner(teamId, 'preview-host');
  const workspaceId = await workspace(teamId, runnerId, 'preview-ws');
  const requests = new OwnerRequestsService(db as unknown as PrismaService, new OwnerSecretsService(db as unknown as PrismaService));

  /** A session of `person`'s that asked to make a port of its sandbox public, and the card it filed. */
  const asked = async (person: CensusAccount, visibility: 'TEAM' | 'PRIVATE') => {
    const sessionId = await session(teamId, workspaceId, runnerId, `previews of ${person.email}`, person.userId);
    await db.session.update({ where: { id: sessionId }, data: { requestedById: person.userId, responsibleId: person.userId, visibility } });
    const sandboxId = randomUUID();
    await sql.query(
      `INSERT INTO "managed_sandbox"("id","account_id","runs_for_session_id","deployment_id","purpose","image_ref","pvc_name","cpu","memory_mib","disk_gib","state","stopped_at")
       VALUES ($1::uuid,$2,$3,'public-preview-team','a preview','x',$1::text,1000,1024,10,'STOPPED',now())`,
      [sandboxId, teamId, sessionId],
    );
    const { id: routeId } = await db.managedSandboxRoute.create({
      data: { sandboxId, port: 3000, host: `${randomUUID()}.preview.invalid`, createdBySessionId: sessionId, pendingPublicApproval: true },
    });
    const { id: cardId } = await requests.requestPublicPreview(teamId, sessionId, routeId, MINUTES);
    return { sessionId, routeId, cardId };
  };
  type Asked = Awaited<ReturnType<typeof asked>>;
  const confirm = (who: CensusAccount, { cardId }: Asked) => api(who, 'POST', `/api/owner-requests/${cardId}/confirm-public-preview`, {});
  const decline = (who: CensusAccount, { cardId }: Asked) => api(who, 'POST', `/api/owner-requests/${cardId}/decline`, { reason: 'not this one' });
  const stands = async ({ routeId, cardId }: Asked) => {
    const [card, route] = await Promise.all([
      db.ownerRequest.findUniqueOrThrow({ where: { id: cardId } }), db.managedSandboxRoute.findUniqueOrThrow({ where: { id: routeId } }),
    ]);
    return [card.state, card.resolvedByUserId, route.visibility, route.pendingPublicApproval, route.publicUntil !== null];
  };
  const WAITING = ['PENDING', null, 'OWNER', true, false];
  const madePublicBy = (who: CensusAccount) => ['DONE', who.userId, 'PUBLIC', false, true];
  const listedTo = async (who: CensusAccount, scope: 'mine' | 'team'): Promise<string[]> =>
    ok(await api(who, 'GET', `/api/owner-requests?state=all&scope=${scope}`), 'the list').json.requests.map((one: { id: string }) => toUuid(one.id));
  const isAnothers = (reply: Reply, whose: CensusAccount, what: string) =>
    assert.deepEqual([reply.status, reply.json?.code, reply.json?.responsibleId && toUuid(reply.json.responsibleId)], [403, NOT_IN_CHARGE, whose.userId], `${what}: ${reply.text}`);

  await t.test('(1) shared work: only its responsible person confirms or declines, and is named for it', async () => {
    const [toConfirm, toDecline] = [await asked(maya, 'TEAM'), await asked(maya, 'TEAM')];
    for (const [name, who] of Object.entries({ owner, admin, noah })) {
      isAnothers(await confirm(who, toConfirm), maya, `${name} confirms`);
      isAnothers(await decline(who, toConfirm), maya, `${name} declines`);
      const { decider } = ok(await api(who, 'GET', `/api/owner-requests/${toConfirm.cardId}`), `${name} reads the shared card`).json;
      assert.deepEqual([toUuid(decider.userId), decider.admins, decider.you], [maya.userId, false, false], `${name} is told whose it is`);
    }
    for (const send of [confirm, decline]) {
      const reply = await send(viewer, toConfirm);
      assert.deepEqual([reply.status, reply.json?.code], [403, TEAM_ROLE_REQUIRED], reply.text);
    }
    assert.deepEqual(await stands(toConfirm), WAITING, 'no refused answer wrote anything');

    assert.equal(ok(await api(maya, 'GET', `/api/owner-requests/${toConfirm.cardId}`), 'maya reads it').json.decider.you, true);
    const before = Date.now();
    const answered = ok(await confirm(maya, toConfirm), 'maya confirms').json;
    assert.deepEqual([answered.state, toUuid(answered.resolvedByUserId)], ['DONE', maya.userId]);
    assert.deepEqual(await stands(toConfirm), madePublicBy(maya));
    const { publicUntil } = await db.managedSandboxRoute.findUniqueOrThrow({ where: { id: toConfirm.routeId } });
    assert.ok(publicUntil!.getTime() >= before + MINUTES * 60_000 && publicUntil!.getTime() <= Date.now() + MINUTES * 60_000, 'for the time on the card');

    ok(await decline(maya, toDecline), 'maya declines');
    assert.deepEqual(await stands(toDecline), ['DECLINED', maya.userId, 'OWNER', false, false]);
  });

  await t.test('(2) private work: the card is not found by anybody else, an admin and the owner among them', async () => {
    const hidden = await asked(maya, 'PRIVATE');
    for (const [name, who] of Object.entries({ owner, admin, noah })) {
      for (const [what, reply] of [
        ['reads', await api(who, 'GET', `/api/owner-requests/${hidden.cardId}`)], ['confirms', await confirm(who, hidden)], ['declines', await decline(who, hidden)],
      ] as const) {
        assert.equal(reply.status, 404, `${name} ${what}: ${reply.text}`);
        assert.ok(!reply.text.includes('preview.invalid') && !reply.text.includes(maya.userId), `${name} ${what}: says nothing of it`);
      }
      for (const scope of ['mine', 'team'] as const) assert.ok(!(await listedTo(who, scope)).includes(hidden.cardId), `${name} lists ${scope}`);
    }
    assert.deepEqual(await stands(hidden), WAITING);

    assert.ok((await listedTo(maya, 'mine')).includes(hidden.cardId));
    ok(await confirm(maya, hidden), 'maya confirms their own');
    assert.deepEqual(await stands(hidden), madePublicBy(maya));
  });

  await t.test('(3) an admin answers for their own work, and whoever an admin puts in charge answers from then on', async () => {
    const admins = await asked(admin, 'TEAM');
    isAnothers(await confirm(maya, admins), admin, "maya confirms the admin's");
    ok(await confirm(admin, admins), 'the admin confirms their own');
    assert.deepEqual(await stands(admins), madePublicBy(admin));

    const handed = await asked(maya, 'TEAM');
    ok(await api(admin, 'PATCH', `/api/account/work/session/${handed.sessionId}/responsible`, { userId: noah.userId }), 'handed to noah');
    for (const who of [maya, admin]) isAnothers(await confirm(who, handed), noah, 'after the handover');
    assert.deepEqual(await stands(handed), WAITING);
    ok(await confirm(noah, handed), 'noah confirms');
    assert.deepEqual(await stands(handed), madePublicBy(noah));
  });
});
