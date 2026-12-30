/**
 * `preferences.changed` follows the person whose settings changed (docs/team-design.md §8.2), against the production
 * apiserver (`build/main.js`) on a PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/realtime/preferences-changed-team.pg.spec.ts
 *
 * M and K are in one team, and each holds `GET /api/events` open twice: in their own account, and acting in the team.
 * What M changes in their own settings is told on both of M's streams and on neither of K's, whether M changes it in
 * Settings or saves a session's card. What is about an account stays on that account's streams.
 *
 * That a stream was sent nothing is read once a later event of its own has reached it. Not destructive: every row
 * belongs to a user this run creates.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { JwtService } from '@nestjs/jwt';
import { toUuid } from '@orbit/shared';
import type { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { call, startApiserver, type Apiserver } from '../auth/pat-test-apiserver';
import { censusFixtures, headersOf, runnerTokenOf, type CensusAccount } from '../auth/tenant-isolation-fixtures';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { type HeldStream, openStream } from '../test-support/sse-client';

const URL = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
const PREFERENCES = 'preferences.changed';

test("a person's settings change reaches their devices in every account they act in, and nobody else's", {
  skip: !URL, concurrency: 1, timeout: 180_000,
}, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const db: PrismaClient = prismaClientFor(url);
  const streams: HeldStream[] = [];
  let server: Apiserver | undefined;
  t.after(async () => {
    for (const stream of streams) stream.close();
    await server?.stop();
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  await verifyCoordinatorPgIdentity(sql);
  process.env.PROVIDER_SECRET_KEY = `preferences-changed-${RUN}`;
  const jwtSecret = `preferences-changed-${randomUUID()}`;
  server = await startApiserver(url, jwtSecret, { PROVIDER_SECRET_KEY: process.env.PROVIDER_SECRET_KEY, MODEL_CATALOG_URL: 'http://127.0.0.1:9/' });
  const { port } = server;
  const { api, ok, idOf, account, team, runner, workspace, session } = censusFixtures({
    run: RUN, db, sql, server, jwt: new JwtService({ secret: jwtSecret }),
  });

  const [m, k] = [await account('m', 'MEMBER'), await account('k', 'MEMBER')];
  const teamId = await team('t', [[m, 'MEMBER'], [k, 'OWNER']]);
  const inTeam = (who: CensusAccount): CensusAccount => ({ ...who, accountId: teamId });
  const devices = { mOwn: m, mTeam: inTeam(m), kOwn: k, kTeam: inTeam(k) };
  type Device = keyof typeof devices;
  const names = Object.keys(devices) as Device[];
  const held = Object.fromEntries(await Promise.all(names.map(async (name) => {
    const stream = await openStream(`http://127.0.0.1:${port}/api/events`, headersOf(devices[name]));
    streams.push(stream);
    assert.equal(stream.status, 200, name);
    return [name, stream];
  }))) as Record<Device, HeldStream>;

  const newTag = async (who: CensusAccount) =>
    idOf(await api(who, 'POST', '/api/session-tags', { name: `tag-${randomUUID().slice(0, 8)}`, color: '#336699' }), 'a tag');
  /** What `act` sends to each stream, as `type id`, or the type of one with no id. Ends with a tag made in each account, which each stream is sent last. */
  const sentBy = async (act: () => Promise<unknown>): Promise<Record<Device, string[]>> => {
    const from = names.map((name) => held[name].frames.length);
    await act();
    const [ofM, ofK, ofTeam] = [await newTag(m), await newTag(k), await newTag(inTeam(k))];
    const fence: Record<Device, string> = { mOwn: ofM, mTeam: ofTeam, kOwn: ofK, kTeam: ofTeam };
    return Object.fromEntries(await Promise.all(names.map(async (name, i) => {
      const isFence = (id: string) => (frame: Record<string, any>) => frame.type === 'tag.changed' && toUuid(frame.data.id) === id;
      await held[name].until(isFence(fence[name]), `its own account's tag on ${name}`);
      return [name, held[name].frames.slice(from[i])
        .filter((frame) => frame.type !== 'ping' && !isFence(fence[name])(frame))
        .map((frame) => (frame.data.id ? `${frame.type} ${toUuid(frame.data.id)}` : String(frame.type)))];
    }))) as Record<Device, string[]>;
  };
  const ofM = `${PREFERENCES} ${m.userId}`;
  const toldM = { mOwn: [ofM], mTeam: [ofM], kOwn: [], kTeam: [] };
  const theme = async (who: CensusAccount) =>
    ((await db.user.findUniqueOrThrow({ where: { id: who.userId } })).preferences as Record<string, unknown>).theme;

  const runnerId = await runner(teamId, 'settings-runner');
  const teamSession = await session(teamId, await workspace(teamId, runnerId, 'settings-workspace'), runnerId, 'settings session', m.userId);
  const propose = async (changes: Record<string, unknown>) =>
    idOf(await call(server!, 'POST', '/api/runner/settings-proposals', runnerTokenOf(runnerId, RUN), { changes, why: 'The member asked.' },
      { 'x-orbit-session-id': teamSession }), 'a proposal');
  /** Only `preferences.changed`: settling a card also tells the team's streams that its asking session changed. */
  const preferencesAlone = (sent: Record<Device, string[]>) =>
    Object.fromEntries(names.map((name) => [name, sent[name].filter((event) => event.startsWith(PREFERENCES))]));

  await t.test('changed in Settings, from their own account and from the team', async () => {
    for (const [from, value] of [['mOwn', 'light'], ['mTeam', 'dark']] as const) {
      const sent = await sentBy(async () => ok(await api(devices[from], 'PATCH', '/api/users/me/preferences', { theme: value }), from));
      assert.equal(await theme(m), value);
      assert.deepEqual(sent, toldM, `changed on ${from}`);
    }
  });

  await t.test("saved from a team session's card, it is told to the person and not to the team", async () => {
    const value = (await theme(m)) === 'light' ? 'dark' : 'light';
    const id = await propose({ theme: value });
    const sent = await sentBy(async () => ok(await api(inTeam(m), 'POST', `/api/owner-requests/${id}/apply-settings`), 'saved'));
    assert.equal(await theme(m), value);
    assert.deepEqual(preferencesAlone(sent), toldM);
    assert.deepEqual([sent.mOwn, sent.kOwn], [[ofM], []], "nothing else of the team's reaches a personal account");
  });

  await t.test("the team's own settings are told to the devices in the team, and to no personal account", async () => {
    const id = await propose({ coordinatorLivenessWindowSeconds: 3600 });
    const sent = await sentBy(async () => ok(await api(inTeam(k), 'POST', `/api/owner-requests/${id}/apply-account-settings`), 'applied'));
    const ofTeam = `${PREFERENCES} ${teamId}`;
    assert.deepEqual(preferencesAlone(sent), { mOwn: [], mTeam: [ofTeam], kOwn: [], kTeam: [ofTeam] });
    assert.deepEqual([sent.mOwn, sent.kOwn], [[], []]);
  });

  await t.test("work stays on its account's streams", async () => {
    const work = async (who: CensusAccount) => {
      await newTag(who);
      idOf(await api(who, 'POST', '/api/task-lists', { title: 'work' }), 'a task list');
      idOf(await api(who, 'POST', '/api/tasks', {
        title: 'work', completionCriterion: 'EXECUTABLE', acceptanceCommand: 'true', acceptanceExpectedExitCode: 0, autoRunWhenReady: false,
      }), 'a task');
    };
    const own = await sentBy(() => work(m));
    // The team's session of the cards above may still be settling, which the team's own streams are told of.
    for (const name of ['mTeam', 'kTeam'] as const) own[name] = own[name].filter((event) => event !== `session.updated ${teamSession}`);
    assert.ok(own.mOwn.length >= 2, `M's own stream was sent ${own.mOwn}`);
    assert.deepEqual({ ...own, mOwn: [] }, { mOwn: [], mTeam: [], kOwn: [], kTeam: [] }, "a personal account's work");
    const teams = await sentBy(() => work(inTeam(m)));
    assert.ok(teams.mTeam.length >= 2, `M's stream in the team was sent ${teams.mTeam}`);
    assert.deepEqual([teams.mOwn, teams.kOwn], [[], []], "a team's work");
  });
});
