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
 * A TEAM account holds a set of its own, and three people are in it (docs/team-design.md §3.1). M, N and V name it in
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
 *        REFUSED_IN_A_TEAM lists, which are 404 until teams have what they name.
 *
 * Not destructive: every row belongs to a user this run creates.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { JwtService } from '@nestjs/jwt';
import { uuidToBase62 } from '@orbit/shared';
import type { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { call, startApiserver, type Apiserver, type Reply } from './pat-test-apiserver';
import { jwtRoutes } from './route-census';
import {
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
import { WRITE_TRAP, answerOf, censusFixtures, headersOf, methodOf, pathOf, upload, type CensusAccount } from './tenant-isolation-fixtures';

const URL = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
const PROVIDER_SECRET_KEY = `tenant-isolation-${RUN}`;

const refused = (status: number) => status === 403 || status === 404;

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
  const serverEnv = {
    ORBIT_WIKI: 'on',
    PROVIDER_SECRET_KEY,
    // No reaching models.dev from a spec: the catalogue keeps the lists this build shipped.
    MODEL_CATALOG_URL: 'http://127.0.0.1:9/',
    ORBIT_DRIVE_DIR: filesDir,
  };
  server = await startApiserver(url, jwtSecret, serverEnv);
  const { api, account, team, tenant } = censusFixtures({ run: RUN, db, sql, server, jwt });
  type Account = CensusAccount;

  const userA = await account('a', 'ADMIN');
  const userB = await account('b', 'MEMBER');
  const a = await tenant(userA, 'a');
  const b = await tenant(userB, 'b');
  // B's twin, for what an id that names nothing is answered: a request of B's own changes B's own
  // objects, so the request it is compared with goes to an account that has had the same done to it.
  const userB2 = await account('b2', 'MEMBER');
  const b2 = await tenant(userB2, 'b2');

  // A team of three. M is an administrator of the server, as A is, so that M's own requests reach the admin routes; N is not.
  const userM = await account('m', 'ADMIN');
  const userN = await account('n', 'MEMBER');
  const userV = await account('v', 'MEMBER');
  const teamId = await team('t', [[userM, 'OWNER'], [userN, 'MEMBER'], [userV, 'VIEWER']]);
  const mInTeam: Account = { ...userM, accountId: teamId };
  const teams = await tenant(mInTeam, 't');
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
    for (let quiet = 0, last = await mark(); quiet < 3;) {
      await sleep(1_000);
      const now = await mark();
      quiet = now === last ? quiet + 1 : 0;
      last = now;
    }
  };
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
        { answered: refused(reply.status) ? '404 or 403' : reply.status, written: shown(written) },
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
  const bNamingTeam: Account = { ...userB, accountId: teamId };
  await t.test('B naming the team is answered 404 on every route behind JwtAuthGuard, and writes nothing', async (st) => {
    const routes = [...new Set((await jwtRoutes()).map((r) => r.route))];
    assert.ok(routes.length > 250 && cases.every(([route]) => routes.includes(route)), `read ${routes.length} routes`);
    const requests = routes.map((route): [string, TenantRequest] => {
      const kase = TENANT_ISOLATION_CASES[route as keyof typeof TENANT_ISOLATION_CASES] as TenantCase | undefined;
      return [route, kase?.request(teams, teams) ?? { params: Object.fromEntries(paramsOf(route).map((param) => [param, randomUUID()])) }];
    });
    assert.deepEqual(await sweep(requests, bNamingTeam, (reply) => reply.status !== 404), { faults: [], written: [] });
    st.diagnostic(`${routes.length} routes, ${cases.length} of them on the team's own objects`);
  });

  // ── (4) the team is one more account to its own members ─────────────────────────────────────
  await t.test("N acting in the team is answered 404 or 403 on A's objects, and writes nothing", async () => {
    const requests = cases.map(([route, kase]): [string, TenantRequest] => [route, kase.request(a, teams)]);
    // Refused before it reads anything: it asks for the account's own person, and nobody is a team's.
    const early = (reply: Reply) => reply.status === 400 && reply.json?.message === 'legacy evidence import requires the account owner';
    assert.deepEqual(
      await sweep(requests, { ...userN, accountId: teamId }, (reply) => !refused(reply.status) && !early(reply)),
      { faults: [], written: [] },
    );
  });
  await t.test("N acting in their own account is answered 404 or 403 on the team's objects, and writes nothing", async () => {
    const requests = cases.map(([route, kase]): [string, TenantRequest] => [route, kase.request(teams, n)]);
    assert.deepEqual(await sweep(requests, userN, (reply) => !refused(reply.status)), { faults: [], written: [] });
  });

  // ── (4b) a VIEWER of the team, on the team's own objects ────────────────────────────────────
  const vInTeam: Account = { ...userV, accountId: teamId };
  /** A route's request on the team's own objects: its case where it has one, and ids that name nothing where not. */
  const onTheTeams = (route: string): [string, TenantRequest] => {
    const kase = TENANT_ISOLATION_CASES[route as keyof typeof TENANT_ISOLATION_CASES] as TenantCase | undefined;
    return [route, kase?.request(teams, teams) ?? { params: Object.fromEntries(paramsOf(route).map((param) => [param, randomUUID()])) }];
  };
  const refusedToAViewer = Object.values(TEAM_ROLE_CASES).flat();
  /** Absent from this server, whose sandbox and browser switches are off: asked of one that has them on. */
  const switchedOff = refusedToAViewer.filter((route) => /^\w+ \/(sandboxes|runners\/:id\/browser)(\/|$)/.test(route));
  await t.test('V is refused, 403 TEAM_ROLE_REQUIRED, on every route that writes and is not theirs, and nothing is written', async (st) => {
    assert.ok(refusedToAViewer.length > 300, `${refusedToAViewer.length} routes`);
    assert.deepEqual(
      await sweep(refusedToAViewer.filter((route) => !switchedOff.includes(route)).map(onTheTeams), vInTeam, (reply) => reply.status !== 403 || reply.json?.code !== TEAM_ROLE_REQUIRED),
      { faults: [], written: [] },
    );
    st.diagnostic(`${refusedToAViewer.length} routes, ${refusedToAViewer.filter((route) => route in TENANT_ISOLATION_CASES).length} of them on the team's own objects`);
  });
  await t.test('and so on the sandbox and browser routes, on a server with those switches on', async () => {
    // The two guards that answer 404 while a switch is off, let through: JwtAuthGuard comes after them.
    const preload = path.join(filesDir, 'switches-on.cjs');
    writeFileSync(preload, `require(${JSON.stringify(require.resolve('reflect-metadata'))});
const built = ${JSON.stringify(path.resolve(__dirname, '..', 'managed-runners'))};
require(built + '/sandbox.controller.js').SandboxesAvailableGuard.prototype.canActivate = () => true;
require(built + '/browser-state.js').ManagedRunnerBrowserEnabledGuard.prototype.canActivate = () => true;
`);
    const on = await startApiserver(url, jwtSecret, { ...serverEnv, NODE_OPTIONS: `--require ${preload}` });
    try {
      assert.equal(switchedOff.length, 7, switchedOff.join('\n'));
      // A server that starts moves what attachments still hold in the database to files (files/attachment-copy-at-boot.ts).
      const waiting = async () => (await sql.query(`SELECT 1 FROM "attachment" WHERE "sha256" IS NULL LIMIT 1`)).rowCount;
      for (const until = Date.now() + 120_000; await waiting();) {
        assert.ok(Date.now() < until, 'the copy of old attachments did not finish');
        await sleep(500);
      }
      await quietened();
      const since = await mark();
      for (const route of switchedOff) {
        const reply = await call(on, methodOf(route), pathOf(route, onTheTeams(route)[1]), undefined, undefined, headersOf(vInTeam));
        assert.deepEqual([reply.status, reply.json?.code], [403, TEAM_ROLE_REQUIRED], `${route}: ${reply.text}`);
      }
      await sleep(1_000);
      assert.deepEqual(shown(await writtenSince(since)), []);
    } finally {
      await on.stop();
    }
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

  // ── (2) the same requests from the owner: answered by the route itself ──────────────────────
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
    if (route in REFUSED_IN_A_TEAM) {
      await t.test(`${route}: M acting in the team is still refused`, async () => {
        assert.equal((await send(mInTeam, route, kase.request(teams, teams))).status, 404, REFUSED_IN_A_TEAM[route]);
      });
    } else if (route !== 'DELETE /admin/model-tiers/:id') {
      controls.push(["M acting in the team, on the team's own", mInTeam, kase.request(teams, teams)]);
    }
    for (const [what, who, request] of controls) {
      await t.test(`${route}: ${what} is answered by the route`, async () => {
        const reply = await send(who, route, request);
        assert.ok(![401, 403, 404].includes(reply.status), `answered ${reply.status}: ${reply.text.slice(0, 600)}`);
      });
    }
  }
  // And each field case with B's own object in its field: read by the route, not stripped before it.
  for (const [key, kase] of fieldCases) {
    await t.test(`${key}: B's own request with its own in it is answered by the route`, async () => {
      const reply = await send(userB, routeOfField(key), kase.request(b, b));
      assert.ok(![401, 403, 404].includes(reply.status), `answered ${reply.status}: ${reply.text.slice(0, 600)}`);
    });
  }
});
