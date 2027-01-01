/**
 * The tenant isolation census (docs/google-sign-in-design.md §5.6, §11 T1), held against the
 * production apiserver — `build/main.js`, the whole AppModule — over a real PostgreSQL that
 * `scripts/run-pg-spec.sh` migrates from empty:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/auth/tenant-isolation.pg.spec.ts
 *
 * Three accounts each hold a full set of objects (`Tenant`): A, an administrator, and B and B2,
 * members, as everybody open sign-up admits is. Every table carries a trigger for the run, so what
 * the database notes between a request and its answer is the whole of what that request wrote. Then:
 *
 *   (1)  every case in TENANT_ISOLATION_CASES, sent by B on A's objects: answered 404 or 403, and no
 *        write at all — nor any after the last of them was answered;
 *   (1b) every one whose path names one object under another, sent by B on its own parent with A's
 *        child in it, and again with an id that names nothing in that place: answered the same, and
 *        nothing written that names anything of A's;
 *   (1c) every case in TENANT_ISOLATION_FIELD_CASES, sent by B with A's object in the field, and by B2
 *        with an id that names nothing there — B's twin, sent each of these requests beside B, so its
 *        objects have had the same done to them: answered the same, and nothing written that names
 *        anything of A's;
 *   (2)  every case again, by its owner on its own objects (A, and B on its own nested and field
 *        cases): NOT answered 401, 403 or 404. The same request answered otherwise for the owner is
 *        what makes B's refusal the account's doing — not a path, a body or a state that refuses
 *        everybody.
 *
 * A TEAM account holds a set of its own, and four people are in it (docs/team-design.md §3.1). M, N, V and O name it in
 * `X-Orbit-Account`; B is in no team:
 *
 *   (3)  B naming the team, on every route behind JwtAuthGuard, the ones that name nothing by path included: 404, and
 *        nothing written;
 *   (4)  the team is one more account to everybody, its members included: N acting in the team on A's objects, and N
 *        acting in their own account on the team's, are answered 404 or 403;
 *   (4b) V, a VIEWER of the team, on the team's own objects (§4): every route team-role-cases.ts keeps from a VIEWER is
 *        403 TEAM_ROLE_REQUIRED and writes nothing; every GET, and every POST that only reads, writes nothing of the
 *        team's; what a VIEWER may write is their comment on shared work, and otherwise nothing of the team's;
 *   (5)  every case, by M acting in the team, on the team's objects: NOT answered 401, 403 or 404, except the few
 *        REFUSED_IN_A_TEAM lists, with the status it names, and what FAILS_IN_A_TEAM lists;
 *   (6)  O's private set in the team, h (§7.1), to M, an OWNER, to N, a MEMBER, and to V (private-work-cases.ts). Every
 *        request that names a piece of it or a row under one is 404 or 403 and writes nothing, and O is answered it. No
 *        route that reads tells any of them a word of it; and what M is told changes when O shares it on the routes the
 *        census lists as lists and counts of work, each of them, and on no other.
 *
 * In (5) and (6) no answer holds a key or a secret of the team's (§6.2, §6.3), whoever asks.
 *
 * A 500 is no answer anywhere here: a route that fails on one says nothing of who may use it.
 *
 * Not destructive: every row belongs to a user this run creates.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { JwtService } from '@nestjs/jwt';
import { uuidToBase62 } from '@orbit/shared';
import type { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { savedSecretAad, sealOwnerSecret } from '../owner-requests/owner-secret-crypto';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { startApiserver, type Apiserver, type Reply } from './pat-test-apiserver';
import {
  LEFT_TO_THE_ROUTE, PRIVATE_ROW_CASES, PRIVATE_ROW_LISTS, PRIVATE_WORD, WORK_OBJECTS, cardsForAdmins, namesWork, reads, workNamedBy,
} from './private-work-cases';
import { jwtRoutes } from './route-census';
import {
  ACCOUNT_STREAMS,
  FAILS_IN_A_TEAM,
  REFUSED_IN_A_TEAM,
  TENANT_ISOLATION_CASES,
  TENANT_ISOLATION_FIELD_CASES,
  paramsOf,
  type Tenant,
  type TenantCase,
  type TenantRequest,
} from './tenant-isolation-cases';
import { TEAM_ROLE_REQUIRED } from './team-role';
import { TEAM_ROLE_CASES, VIEWER_POST_READS, VIEWER_WRITES } from './team-role-cases';
import { WRITE_TRAP, answerOf, censusFixtures, headersOf, listsRemoved, methodOf, pathOf, switchedOn, takeSingletonSweeps, upload, type CensusAccount } from './tenant-isolation-fixtures';
import { reachesHidden } from './work-places';

const URL = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
const PROVIDER_SECRET_KEY = `tenant-isolation-${RUN}`;

const refused = (reply: Reply) => reply.status === 403 || reply.status === 404 || listsRemoved(reply);

test('tenant isolation: every route that names something by path refuses another account its objects, and writes nothing', {
  skip: !URL, concurrency: 1, timeout: 1_800_000,
}, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const db: PrismaClient = prismaClientFor(url);
  let server: Apiserver | undefined;
  // Where the server keeps the files it is sent (ORBIT_DRIVE_DIR, files/file-store.ts): this run's own directory, so an
  // owner's upload is kept and a refused one is seen removed, whatever the host's /var/lib allows.
  const filesDir = mkdtempSync(path.join(tmpdir(), 'tenant-isolation-files-'));
  t.after(async () => {
    await server?.stop();
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
    rmSync(filesDir, { recursive: true, force: true });
  });
  await verifyCoordinatorPgIdentity(sql);
  process.env.PROVIDER_SECRET_KEY = PROVIDER_SECRET_KEY;

  const jwtSecret = `tenant-isolation-${randomUUID()}`;
  const jwt = new JwtService({ secret: jwtSecret });
  server = await startApiserver(url, jwtSecret, {
    ORBIT_WIKI: 'on',
    // It closes a request to hold a branch whose repository is not switched on, which would be read as somebody's write.
    ORBIT_DISABLE_LANDING_REAPER: '1',
    PROVIDER_SECRET_KEY,
    // No reaching models.dev from a spec: the catalogue keeps the lists this build shipped.
    MODEL_CATALOG_URL: 'http://127.0.0.1:9/',
    ORBIT_DRIVE_DIR: filesDir,
    ...switchedOn(filesDir),
  });
  const { api, account, team, tenant, privateSet } = censusFixtures({ run: RUN, db, sql, server, jwt });
  type Account = CensusAccount;

  const userA = await account('a', 'ADMIN');
  const userB = await account('b', 'MEMBER');
  const a = await tenant(userA, 'a');
  const b = await tenant(userB, 'b');
  // B's twin, for what an id that names nothing is answered: a request of B's own changes B's own
  // objects, so the request it is compared with goes to an account that has had the same done to it.
  const userB2 = await account('b2', 'MEMBER');
  const b2 = await tenant(userB2, 'b2');

  // A team of four. M is an administrator of the server, as A is, so that M's own requests reach the admin routes; N is not.
  const userM = await account('m', 'ADMIN');
  const userN = await account('n', 'MEMBER');
  const userV = await account('v', 'MEMBER');
  const userO = await account('o', 'ADMIN');
  const teamId = await team('t', [[userM, 'OWNER'], [userN, 'MEMBER'], [userV, 'VIEWER'], [userO, 'OWNER']]);
  const mInTeam: Account = { ...userM, accountId: teamId };
  const teams = await tenant(mInTeam, 't');
  // O's private set there: nobody else in the team asked for any of it or answers for it.
  const oInTeam: Account = { ...userO, accountId: teamId };
  const h = await privateSet(oInTeam, 'h', teams);
  const n = await tenant(userN, 'n');

  // ── the write trap ─────────────────────────────────────────────────────────────────────────
  await sql.query(WRITE_TRAP);
  const mark = async (): Promise<bigint> =>
    BigInt((await sql.query<{ seq: string }>(`SELECT coalesce(max("seq"), 0)::text AS "seq" FROM "tenant_census_write"`)).rows[0].seq);
  /** Every row written since `since`, as a person reads it: A's and B's ids spelled <A> and <B>. */
  const writtenSince = async (since: bigint) =>
    (await sql.query<{ tbl: string; op: string; row: unknown }>(
      `SELECT "tbl", "op", "row" FROM "tenant_census_write" WHERE "seq" > $1 ORDER BY "seq"`,
      [since.toString()],
    )).rows.map((w) => `${w.op} ${w.tbl} ${JSON.stringify(w.row).split(userA.userId).join('<A>').split(userB.userId).join('<B>')}`);
  /** The same rows, cut short for a failure message. */
  const shown = (written: string[]) => written.map((row) => row.slice(0, 300));
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  /** Resolves once nothing has been written for three seconds. */
  const quietened = async () => {
    // A watch whose task a request wrote is evaluated every minute from then on: not until it expires, as it was made.
    await sql.query(`UPDATE "watch" SET "next_evaluate_at" = "expires_at" WHERE "next_evaluate_at" IS NOT NULL`);
    for (let quiet = 0, last = await mark(); quiet < 3;) {
      await sleep(1_000);
      const now = await mark();
      quiet = now === last ? quiet + 1 : 0;
      last = now;
    }
  };
  await takeSingletonSweeps(sql, db);
  // Quiet before anything is asked: what making the fixtures set going has finished writing.
  await quietened();

  /** A route's request, as JSON or, carrying a file, as multipart. */
  const send = (who: Account, route: string, request: TenantRequest): Promise<Reply> =>
    request.file
      ? upload(server!, methodOf(route), pathOf(route, request), headersOf(who), request.file)
      : api(who, methodOf(route), pathOf(route, request), request.body);
  /** One request from B (or another account), and every row the database recorded while it was answered. */
  const fromB = async (route: string, request: TenantRequest, who: Account = userB) => {
    const before = await mark();
    const reply = await send(who, route, request);
    await sleep(25);
    return { reply, written: await writtenSince(before) };
  };

  const cases = Object.entries(TENANT_ISOLATION_CASES) as Array<[string, TenantCase]>;
  /** The request on B's own objects with A's in the nested params — or, given one, an id that names nothing. */
  const crossed = (kase: TenantCase, nobody?: string): TenantRequest => {
    const own = kase.request(b, b);
    const theirs = kase.request(a, b);
    const params = { ...own.params };
    for (const nested of kase.nested ?? []) params[nested] = nobody ?? theirs.params[nested];
    return { ...own, params };
  };

  /** Every id of A's, as a row would spell it: what a write of B's must never name. */
  const idsOfA = new Set<string>();
  const collect = (value: unknown): void => {
    if (typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-/.test(value)) idsOfA.add(value).add(uuidToBase62(value));
    else if (value && typeof value === 'object') Object.values(value).forEach(collect);
  };
  collect(a);
  const namingA = (written: string[]) =>
    shown(written.filter((row) => row.includes('<A>') || [...idsOfA].some((id) => row.includes(id))));

  // ── (1) B on A's objects: refused, and nothing written ─────────────────────────────────────
  let attacked = await mark();
  for (const [route, kase] of cases) {
    await t.test(`${route}: B on A's is answered 404 or 403 and writes nothing`, async () => {
      const { reply, written } = await fromB(route, kase.request(a, b));
      assert.deepEqual(
        { answered: refused(reply) ? '404 or 403' : reply.status, written: shown(written) },
        { answered: '404 or 403', written: [] },
        reply.text.slice(0, 600),
      );
    });
  }
  await t.test('nothing B asked of A\'s objects was written late either', async () => {
    await sleep(2_000);
    assert.deepEqual(shown(await writtenSince(attacked)), []);
  });

  // ── (1b) B's own parent, A's child: a check on the parent alone lets this through ─────────────
  // What it must answer is exactly what it answers for an id that names nothing — so it says nothing
  // about A's — and nothing it writes may name anything of A's. It may write B's own: a request on
  // B's own task wakes B's own watch on it, as it would for any request there.
  attacked = await mark();
  for (const [route, kase] of cases) {
    if (!kase.nested) continue;
    await t.test(`${route}: B on its own with A's ${kase.nested.join(', ')} writes nothing of A's and is answered as for an id that names nothing`, async () => {
      const theirs = crossed(kase);
      const nobody = crossed(kase, randomUUID());
      const { reply, written } = await fromB(route, theirs);
      const control = await fromB(route, nobody);
      assert.deepEqual(
        { answer: answerOf(reply), writtenOfA: namingA(written) },
        { answer: answerOf(control.reply), writtenOfA: [] },
      );
    });
  }
  // ── (1c) B's own request with A's object in a field of its body or query ─────────────────────
  // Held to the same: answered exactly as the same request with an id that names nothing in that
  // field, and nothing written that names anything of A's.
  /** A tenant whose every object is one nobody has: a fresh id each, the same id each time it is read. */
  const nobody = (): Tenant => {
    const fresh = (cache: Map<PropertyKey, string>) => (_: object, key: PropertyKey) => {
      if (!cache.has(key)) cache.set(key, randomUUID());
      return cache.get(key);
    };
    const spare = new Proxy({}, { get: fresh(new Map()) });
    const own = fresh(new Map());
    return new Proxy({} as Tenant, { get: (target, key) => (key === 'spare' ? spare : own(target, key)) });
  };
  /**
   * B's own receipt of a Run press (`task_run_request`, owner B): it records the ids the press named —
   * A's among them, when B named one — and is answered alike for an id that names nothing. It is B's
   * record of what B sent, and links nothing; it is not a write of A's.
   */
  const ownRunReceipt = (row: string) => /^\w+ task_run_request /.test(row) && row.includes('"owner_id":"<B>"');
  const fieldCases = Object.entries(TENANT_ISOLATION_FIELD_CASES);
  const routeOfField = (key: string) => key.split(' ').slice(0, 2).join(' ');
  for (const [key, kase] of fieldCases) {
    await t.test(`${key}: B's own request with A's in it writes nothing of A's and is answered as for an id that names nothing`, async () => {
      const route = routeOfField(key);
      const { reply, written } = await fromB(route, kase.request(a, b));
      const control = await fromB(route, kase.request(nobody(), b2), userB2);
      assert.deepEqual(
        { answer: answerOf(reply), writtenOfA: namingA(written.filter((row) => !ownRunReceipt(row))) },
        { answer: answerOf(control.reply), writtenOfA: [] },
      );
    });
  }
  await t.test('nothing B asked with A\'s ids in it wrote anything of A\'s late either', async () => {
    await sleep(2_000);
    assert.deepEqual(namingA((await writtenSince(attacked)).filter((row) => !ownRunReceipt(row))), []);
  });

  // ── (3) somebody who is not in the team, naming it ─────────────────────────────────────────
  /** Every answer that `wrong` finds fault with, eight requests at a time, and what they wrote between them (that `counts`). */
  const sweep = async (
    requests: Array<[string, TenantRequest]>, who: Account, wrong: (reply: Reply) => boolean, counts: (row: string) => boolean = () => true,
  ) => {
    const since = await mark();
    const faults: string[] = [];
    const queue = [...requests];
    await Promise.all(Array.from({ length: 8 }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const [route, request] = next;
        const reply = await send(who, route, request);
        if (wrong(reply)) faults.push(`${route}: answered ${reply.status} ${reply.text.slice(0, 200)}`);
      }
    }));
    await sleep(2_000);
    return { faults, written: shown((await writtenSince(since)).filter(counts)) };
  };
  await quietened();
  const bNamingTeam: Account = { ...userB, accountId: teamId };
  await t.test('B naming the team is answered 404 on every route behind JwtAuthGuard, and writes nothing', async (st) => {
    const routes = [...new Set((await jwtRoutes()).map((r) => r.route))];
    assert.ok(routes.length > 250 && cases.every(([route]) => routes.includes(route)), `read ${routes.length} routes`);
    // The index of lists is answered, empty, before anybody is asked who they are.
    const requests = routes.filter((route) => route !== 'GET /task-lists').map((route): [string, TenantRequest] => {
      const kase = TENANT_ISOLATION_CASES[route as keyof typeof TENANT_ISOLATION_CASES] as TenantCase | undefined;
      return [route, kase?.request(teams, teams) ?? { params: Object.fromEntries(paramsOf(route).map((param) => [param, randomUUID()])) }];
    });
    assert.deepEqual(await sweep(requests, bNamingTeam, (reply) => reply.status !== 404 && !listsRemoved(reply)), { faults: [], written: [] });
    st.diagnostic(`${routes.length} routes, ${cases.length} of them on the team's own objects`);
  });

  // ── (4) the team is one more account to its own members ─────────────────────────────────────
  await t.test("N acting in the team is answered 404 or 403 on A's objects, and writes nothing", async () => {
    const requests = cases.map(([route, kase]): [string, TenantRequest] => [route, kase.request(a, teams)]);
    assert.deepEqual(await sweep(requests, { ...userN, accountId: teamId }, (reply) => !refused(reply)), { faults: [], written: [] });
  });
  await t.test("N acting in their own account is answered 404 or 403 on the team's objects, and writes nothing", async () => {
    const requests = cases.map(([route, kase]): [string, TenantRequest] => [route, kase.request(teams, n)]);
    assert.deepEqual(await sweep(requests, userN, (reply) => !refused(reply)), { faults: [], written: [] });
  });

  // ── (4b) a VIEWER of the team, on the team's own objects ────────────────────────────────────
  const vInTeam: Account = { ...userV, accountId: teamId };
  /** A route's request on the team's own objects: its case where it has one, and ids that name nothing where not. */
  const onTheTeams = (route: string): [string, TenantRequest] => {
    const kase = TENANT_ISOLATION_CASES[route as keyof typeof TENANT_ISOLATION_CASES] as TenantCase | undefined;
    return [route, kase?.request(teams, teams) ?? { params: Object.fromEntries(paramsOf(route).map((param) => [param, randomUUID()])) }];
  };
  const refusedToAViewer = Object.values(TEAM_ROLE_CASES).flat();
  await t.test('V is refused, 403 TEAM_ROLE_REQUIRED, on every route that writes and is not theirs, and nothing is written', async (st) => {
    assert.ok(refusedToAViewer.length > 300, `${refusedToAViewer.length} routes`);
    assert.deepEqual(
      await sweep(refusedToAViewer.map(onTheTeams), vInTeam, (reply) => !listsRemoved(reply) && (reply.status !== 403 || reply.json?.code !== TEAM_ROLE_REQUIRED)),
      { faults: [], written: [] },
    );
    st.diagnostic(`${refusedToAViewer.length} routes, ${refusedToAViewer.filter((route) => route in TENANT_ISOLATION_CASES).length} of them on the team's own objects`);
  });
  await t.test('V reads the team: every other GET and every POST that only reads is let through, and none writes', async (st) => {
    // A project's read ends a done request the project has moved past, for whoever reads it, as PLATFORM and not as the
    // reader (projects/project-done-request.ts#supersedeStaleDoneRequest); the count of open items follows it.
    const platformsOwn = (row: string) =>
      /^UPDATE open_list_epoch /.test(row) || (/^UPDATE project_open_item /.test(row) && /"state":"SUPERSEDED"/.test(row) && /"resolved_by":"PLATFORM"/.test(row));
    const reads = [
      ...(await jwtRoutes()).map(({ route }) => route).filter((route) => route.startsWith('GET ') && !refusedToAViewer.includes(route)),
      ...VIEWER_POST_READS.flatMap(({ routes }) => routes),
    ];
    assert.deepEqual(
      await sweep([...new Set(reads)].map(onTheTeams), vInTeam, (reply) => reply.json?.code === TEAM_ROLE_REQUIRED || reply.status === 401,
        (row) => !platformsOwn(row)),
      { faults: [], written: [] },
    );
    st.diagnostic(`${reads.length} routes`);
  });
  await t.test("V's comment on the team's task is written, as V's; one that mentions an agent is refused, and nothing is written", async () => {
    const [route, request] = onTheTeams('POST /tasks/:id/comments');
    const body = { body: 'a viewer comments' };
    const mention = await fromB(route, { ...request, body: { ...body, mentions: [teams.workspaceId] } }, vInTeam);
    assert.deepEqual([mention.reply.status, mention.reply.json?.code, mention.written], [403, TEAM_ROLE_REQUIRED, []]);
    const { reply, written } = await fromB(route, { ...request, body }, vInTeam);
    assert.equal(reply.status, 201, reply.text);
    const comments = written.filter((row) => row.startsWith('INSERT task_comment '));
    assert.equal(comments.length, 1, shown(written).join('\n'));
    assert.ok(comments[0].includes(`"author_id":"${userV.userId}"`), comments[0]);
    // The team's own watch on the task wakes, as for any comment there.
    await quietened();
  });
  await t.test("what else V may write is V's own: nothing of the team's is written", async () => {
    // Leaving and closing the account end V's membership, and are held in accounts/team-accounts.pg.spec.ts.
    const ends = ['POST /account/leave', 'DELETE /users/me', 'POST /tasks/:id/comments'];
    const own = VIEWER_WRITES.flatMap(({ routes }) => routes).filter((route) => !ends.includes(route));
    assert.deepEqual(
      await sweep(own.map(onTheTeams), vInTeam, (reply) => reply.json?.code === TEAM_ROLE_REQUIRED || reply.status >= 500, (row) => row.includes(teamId)),
      { faults: [], written: [] },
    );
  });

  // ── (6) O's private work, to everybody else in the team ─────────────────────────────────────
  /** Whether an answer says a word of the private set. A search gives back what it was asked for. */
  /** Of the team's keys, which the fixtures all end alike, or of its secret (docs/team-design.md §6.2, §6.3). */
  const teamSecret = `census-secret-${randomUUID()}`;
  const teamSecretId = randomUUID();
  await db.accountSecret.create({ data: {
    id: teamSecretId, ownerId: teamId, label: 'census secret', valueEnc: sealOwnerSecret(teamSecret, savedSecretAad(teamSecretId, teamId)),
  } });
  const givesAway = (reply: Reply) => /sk-[\w-]*0123456789/.test(reply.text) || reply.text.includes(teamSecret);
  const tells = (reply: Reply) => reply.text.replace(`"q":"${PRIVATE_WORD}"`, '').includes(PRIVATE_WORD);
  const nInTeam: Account = { ...userN, accountId: teamId };
  const others: ReadonlyArray<readonly [string, Account]> = [['M, an OWNER of the team,', mInTeam], ['N, a MEMBER,', nInTeam], ['V, a VIEWER,', vInTeam]];

  await t.test("the census's list of what is work is the database's: every one of h's objects on it is hidden from M, and no other object of h's or the team's", async () => {
    const hiddenIn = async (of: object, at = ''): Promise<string[]> => (await Promise.all(Object.entries(of).map(async ([key, value]) =>
      value && typeof value === 'object' ? hiddenIn(value, `${at}${key}.`)
        : typeof value === 'string' && /^[0-9a-f]{8}-/.test(value) && await reachesHidden(db, { ownerId: teamId, people: [userM.userId] }, [value]) ? [`${at}${key}`] : []))).flat();
    assert.deepEqual((await hiddenIn(h)).sort(), [...WORK_OBJECTS].filter((key) => !key.startsWith('runner.')).sort());
    assert.deepEqual(await hiddenIn(teams), []);
  });

  const byHand = Object.entries(PRIVATE_ROW_CASES).filter(([route]) => !route.includes(' /runner/'));
  /** Every request that names some of it: the cross-account cases that do, alone and under the team's own parent, a field that does, and the routes read by hand. */
  const naming: Array<[string, TenantRequest]> = [
    ...cases.filter(([route]) => namesWork(route)).map(([route, kase]): [string, TenantRequest] => [route, kase.request(h, teams)]),
    ...cases.filter(([route, kase]) => kase.nested && namesWork(route)).map(([route, kase]): [string, TenantRequest] => {
      const [own, theirs] = [kase.request(teams, teams), kase.request(h, teams)];
      return [route, { ...own, params: { ...own.params, ...Object.fromEntries(kase.nested!.map((param) => [param, theirs.params[param]])) } }];
    }),
    ...fieldCases.filter(([key, kase]) => workNamedBy(kase.request as never).length > 0 && !LEFT_TO_THE_ROUTE.includes(routeOfField(key)))
      .map(([key, kase]): [string, TenantRequest] => [routeOfField(key), kase.request(h, teams)]),
    ...byHand.map(([route, request]): [string, TenantRequest] => [route, request(h)]),
  ];
  const forAdmins = ([, request]: [string, TenantRequest]) => cardsForAdmins(h).some((id) => JSON.stringify(request).includes(id));
  for (const [name, who] of others) {
    await t.test(`${name} is answered 404 or 403 to every request that names O's private work or a row under it, and writes nothing`, async (st) => {
      const asked = who === mInTeam ? naming.filter((each) => !forAdmins(each)) : naming;
      assert.deepEqual(await sweep(asked, who, (reply) => !refused(reply)), { faults: [], written: [] });
      st.diagnostic(`${asked.length} requests to ${new Set(asked.map(([route]) => route)).size} routes`);
    });
  }
  // What M's answer to one writes, and that nobody else's is taken: decisions.pg.spec.ts.
  await t.test("M is shown a card that waits on the team's admins, and nothing of O's private session it was asked in; N and V are not", async () => {
    for (const id of cardsForAdmins(h).filter((card) => card !== h.rows.holdId)) {
      const reply = await send(mInTeam, 'GET /owner-requests/:id', { params: { id } });
      assert.deepEqual([reply.status, reply.json?.requestedById, tells(reply)], [200, uuidToBase62(userO.userId), false], reply.text);
      for (const who of [nInTeam, vInTeam]) assert.equal((await send(who, 'GET /owner-requests/:id', { params: { id } })).status, 404);
    }
    // A request to hold a branch has a list of its own.
    const asked = async (who: Account) => {
      const reply = await send(who, 'GET /landing-holds', { params: {} });
      return [(reply.json.holds as Array<{ id: string }>).some((hold) => hold.id === uuidToBase62(h.rows.holdId)), tells(reply)];
    };
    assert.deepEqual([await asked(mInTeam), await asked(nInTeam), await asked(vInTeam)], [[true, false], [false, false], [false, false]]);
  });

  await t.test("no route that reads tells M, N or V a word of O's private work, and Team lists say more to M once O shares it while Mine badges stay the same", async (st) => {
    const teamLists = new Set([
      'GET /sessions', 'GET /sessions/compact', 'GET /sessions/listing',
      'GET /tasks', 'GET /tasks/page', 'GET /tasks/active', 'GET /tasks/labels',
      'GET /projects', 'GET /projects/sidebar', 'GET /schedules', 'GET /schedules/runs', 'GET /schedules/drafts',
      'GET /schedule-requests', 'GET /owner-requests',
    ]);
    const mineBadges = new Set(['GET /accounts', 'GET /sessions/counts', 'GET /tasks/counts']);
    /** Every route that reads, as the census asks it, and those that name something of the team's of O's own too. */
    const asked = [...new Set((await jwtRoutes()).map(({ route }) => route))].filter((route) => reads(route) && !ACCOUNT_STREAMS.includes(route))
      .flatMap((route): Array<[string, TenantRequest]> => {
        const kase = TENANT_ISOLATION_CASES[route] as TenantCase | undefined;
        const request = PRIVATE_ROW_LISTS[route]?.(teams, h) ?? onTheTeams(route)[1];
        return [
          [route, teamLists.has(route) ? { ...request, query: { ...request.query, scope: 'team' } } : request],
          ...(kase && !namesWork(route) ? [[route, kase.request(h, teams)] as [string, TenantRequest]] : []),
        ];
      });
    const answersTo = async (who: Account): Promise<Reply[]> => {
      const replies: Reply[] = [];
      let next = 0;
      await Promise.all(Array.from({ length: 8 }, async () => {
        for (let at = next++; at < asked.length; at = next++) replies[at] = await send(who, ...asked[at]);
      }));
      return replies;
    };
    const faultsIn = (replies: Reply[]) =>
      asked.flatMap(([route], at) => (tells(replies[at]) || givesAway(replies[at]) || replies[at].status === 500 ? [`${route}: ${replies[at].status} ${replies[at].text.slice(0, 300)}`] : []));
    const share = async (visibility: 'TEAM' | 'PRIVATE') => {
      for (const table of ['session', 'task', 'project', 'schedule']) {
        await sql.query(`UPDATE "${table}" SET visibility = $1 WHERE owner_id = $2 AND requested_by_id = $3`, [visibility, teamId, userO.userId]);
      }
    };
    for (const [name, who] of others.slice(1)) assert.deepEqual(faultsIn(await answersTo(who)), [], name);

    const hidden = await answersTo(mInTeam);
    await share('TEAM');
    const shared = await answersTo(mInTeam);
    await share('PRIVATE');
    const again = await answersTo(mInTeam);
    assert.deepEqual([...faultsIn(hidden), ...faultsIn(again)], [], 'M');
    /** An answer that says more of it, or that another in its place follows. An answer that is never twice the same says nothing by that. */
    const changed = asked.filter((_, at) => tells(shared[at])
      || (answerOf(hidden[at]) === answerOf(again[at]) && answerOf(hidden[at]) !== answerOf(shared[at]))).map(([route]) => route);
    assert.deepEqual([...new Set(changed)].sort(), Object.keys(PRIVATE_ROW_LISTS).filter((route) => !route.includes(' /runner/') && !mineBadges.has(route)).sort(),
      'PRIVATE_ROW_LISTS (private-work-cases.ts) names the routes whose answer is made of work it does not name, with Mine badge counts independent of Team sharing');
    for (const [at, [route]] of asked.entries()) {
      if (mineBadges.has(route)) assert.deepEqual(answerOf(shared[at]), answerOf(hidden[at]), route);
    }
    st.diagnostic(`${asked.length} requests to ${new Set(asked.map(([route]) => route)).size} routes that read`);
  });

  // ── (2) the same requests from the owner: answered by the route itself ──────────────────────
  // The routes read by hand first, on O's private work, deletes last. A session's guests' doors let no member in, and its
  // maker is one: session-guests.pg.spec.ts holds what a guest is answered.
  for (const [route, request] of [...byHand].sort(([x], [y]) => Number(x.startsWith('DELETE ')) - Number(y.startsWith('DELETE ')))) {
    if (route.includes(' /guest-sessions/')) continue;
    await t.test(`${route}: O acting in the team, on their own private work, is answered by the route`, async () => {
      const reply = await send(oInTeam, route, request(h));
      assert.ok(![401, 403, 404, 500].includes(reply.status), `answered ${reply.status}: ${reply.text.slice(0, 600)}`);
    });
  }
  // Deletes last, and a path's deeper deletes before its shallower ones, so that no case takes away
  // what a later one asks for.
  const depth = (route: string) => route.split('/').length;
  const ordered = [...cases].sort(([x], [y]) => {
    const dx = methodOf(x) === 'DELETE' ? 1 : 0;
    const dy = methodOf(y) === 'DELETE' ? 1 : 0;
    return dx - dy || (dx ? depth(y) - depth(x) : 0);
  });
  for (const [route, kase] of ordered) {
    const controls: Array<[string, Account, TenantRequest]> = [['A on its own', userA, kase.request(a, a)]];
    if (kase.nested) controls.push(['B on its own', userB, kase.request(b, b)]);
    // (5) the same, by a member, in the team. Not the delete of a model tier: the row is the server's, and A has just deleted it.
    if (route in REFUSED_IN_A_TEAM || route in FAILS_IN_A_TEAM) {
      await t.test(`${route}: M acting in the team is still refused, or failed`, async () => {
        assert.equal((await send(mInTeam, route, kase.request(teams, teams))).status, route in FAILS_IN_A_TEAM ? 500 : REFUSED_IN_A_TEAM[route].status, FAILS_IN_A_TEAM[route] ?? REFUSED_IN_A_TEAM[route].why);
      });
    } else if (route !== 'DELETE /admin/model-tiers/:id') {
      controls.push(["M acting in the team, on the team's own", mInTeam, kase.request(teams, teams)]);
      if (namesWork(route)) controls.push(['O acting in the team, on their own private work', oInTeam, kase.request(h, teams)]);
    }
    for (const [what, who, request] of controls) {
      await t.test(`${route}: ${what} is answered by the route`, async () => {
        const reply = await send(who, route, request);
        assert.ok(![401, 403, 404, 500].includes(reply.status), `answered ${reply.status}: ${reply.text.slice(0, 600)}`);
        if (who === mInTeam || who === oInTeam) assert.ok(!givesAway(reply), `gives away a key or a secret of the team's: ${reply.text.slice(0, 600)}`);
        if (who === mInTeam) assert.ok(!tells(reply), `tells of O's private work: ${reply.text.slice(0, 600)}`);
      });
    }
  }
  // And each field case with B's own object in its field: read by the route, not stripped before it.
  for (const [key, kase] of fieldCases) {
    await t.test(`${key}: B's own request with its own in it is answered by the route`, async () => {
      const reply = await send(userB, routeOfField(key), kase.request(b, b));
      assert.ok(![401, 403, 404, 500].includes(reply.status), `answered ${reply.status}: ${reply.text.slice(0, 600)}`);
    });
  }
});
