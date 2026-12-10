/**
 * Runner presence against a real PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty
 * (migration 0444, docs/runner-link-design.md §5.7 and §6.5), through the production apiserver —
 * `build/main.js`, the whole AppModule — where a route is what is being held to. What it is held to:
 *
 *   (1) 0444 made what it describes: `runner_presence` is UNLOGGED, with its columns, nullability,
 *       primary key, link_state CHECK and a foreign key to `runner` that cascades; 0447 added the two
 *       columns a link heartbeat's fast path reads (`changes`, `reconciled_at`), and 0450 `lost_at`;
 *   (2) RunnerPresenceService.cellLosses counts the cell's runners heard from within the window and
 *       those of them that have since missed a beat — 45 s without one, whether or not they are past
 *       the offline line — with the span of their last beats, while a runner beating every 30 s, a beat
 *       a few seconds late included, is not silent; and when each of them lost contact, by the second:
 *       a silent runner at its last beat, one back already at the last beat it was heard with before
 *       (`lost_at`), inside the window only; it leaves out a runner that signed off and managed runners
 *       their manager is putting to sleep or has — read before anything else here makes runners, so no
 *       other runner of the cell can cross a line between its two reads;
 *   (3) the reaper, sweeping this database through its real SQL and transactions: a RUNNING session
 *       whose runner went quiet is reaped `runner offline` in a cell where nearly every runner is heard,
 *       and still when a fifth or more of the runners signed off or were put to sleep by their manager
 *       (their own runs are reaped too); it is held while a fifth or more of the cell has lost contact
 *       at once — though the run of a runner that signed off is still reaped then — and by a reaper
 *       inside its startup grace; once the cell is heard again, the mass disconnection a sweep kept
 *       (`runner_mass_disconnect`) holds it on for any reaper, while a runner gone quiet on its own since
 *       is reaped; and it is reaped once its runner has been silent for longer than the window. Run before
 *       the apiserver starts, so no second reaper sweeps the same rows;
 *   (4) POST /api/runner/heartbeat upserts the runner's one presence row with every beat — the
 *       process, HTTP, no gateway — and rewrites the runner row's own record only once it is five
 *       minutes old;
 *  (4b) the runners list's `activeSessions` counts the sessions a beat names as held by background jobs
 *       (backgroundJobSessionIds, migration 0780) beside those in a turn, a session both ways once, and a
 *       runner that omits the member as before;
 *   (5) every reading answers from presence: with the runner row's own record ten minutes old and a
 *       presence row ten seconds old, the runners list, the runner's own detail, `orbit status`, the
 *       session list (its row and its queue gate) and the session detail all read the runner as
 *       online and show the presence beat as `lastHeartbeatAt`; after a TRUNCATE — what a crash or a
 *       failover does to an UNLOGGED table — the same readings fall back to the ten-minute-old record
 *       and read it offline;
 *   (6) the SQL reading (runnerLastBeatSql, runnerOfflineSql) and the JS reading (runnerLastBeatAt,
 *       runnerIsOnline) give the same answer, runner by runner;
 *   (7) `lost_at` (migration 0450) is the last instant a runner was heard before it last lost contact:
 *       recordRunnerLinkOpened, which the welcome route runs as the link gateway opens a connection, copies
 *       GREATEST(`last_beat_at`, `last_heard_at`) into it and records the process heard (migration 1750), so a
 *       welcome sent again keeps the first one's heard, and writes nothing when it would change nothing; a
 *       link beat more than 45 s after the one before keeps that one, and a beat on time leaves it as it was;
 *   (8) a runner whose last link Welcome was 5 s ago, its last beat 3 min old, reads online in the runners list, the
 *       runner detail, the session list row and its queue gate, each showing that Welcome as `lastHeartbeatAt`; with its
 *       beat 7 min old it reads offline in all of them, the 5-minute cap (runner-presence-heard.pg.spec.ts holds the rest).
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/runners/runner-presence.pg.spec.ts
 *
 * Not destructive: every row belongs to users this run creates, except (5)'s TRUNCATE, which empties
 * a table every heartbeat refills — on the disposable database the script creates.
 */
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { JwtService } from '@nestjs/jwt';
import { Prisma, SessionDispatchOrigin, type PrismaClient } from '@prisma/client';
import { taskBoundSession } from '../test-support/task-bound-session';
import { RunStatus } from '@orbit/shared';
import { toUuid } from '@orbit/shared';
import { Client } from 'pg';

import { call, startApiserver, type Apiserver } from '../auth/pat-test-apiserver';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from '../projects/coordinator-pg-test-safety';
import { MASS_DISCONNECT_HOLD_MS, ReaperService, RUNNER_REAP_AFTER_MS } from '../realtime/reaper.service';
import { readLinkBeat } from '../runner-api/link-heartbeat';
import { runnerLinkCredential } from '../runner-api/runner-link-token';
import {
  RUNNER_BEATS,
  RUNNER_DURABLE_BEAT_EVERY_MS,
  RunnerPresenceService,
  recordRunnerLinkOpened,
  runnerIsOnline,
  runnerLastBeatAt,
  runnerLastBeatSql,
  runnerOfflineSql,
} from './runner-presence';
import '../test-support/daemon-routes-over-http';
import { turnStateOfWord } from '../sessions/session-turn-state';
import { withWord, WORD_SELECT } from '../test-support/session-word';

const URL = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
const MINUTE = 60_000;

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const ms = (value: unknown) => new Date(value as string).getTime();

test('runner presence: an UNLOGGED table every heartbeat upserts, and the one source of every liveness reading', {
  skip: !URL, concurrency: 1, timeout: 600_000,
}, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const db: PrismaClient = prismaClientFor(url);
  const jwtSecret = `runner-presence-spec-${randomUUID()}`;
  const jwt = new JwtService({ secret: jwtSecret, signOptions: { expiresIn: '1h' } });
  let server: Apiserver | null = null;
  t.after(async () => {
    await server?.stop().catch(() => undefined);
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  await verifyCoordinatorPgIdentity(sql);

  async function owner(name: string) {
    const id = randomUUID();
    const email = `${name}-${RUN}@runner-presence.test`;
    await db.user.create({ data: { id, email, name, passwordHash: 'x' } });
    return { id, login: () => jwt.signAsync({ sub: id, email }) };
  }
  async function runner(ownerId: string, name: string, data: Partial<Prisma.RunnerUncheckedCreateInput> = {}) {
    const id = randomUUID();
    const token = randomBytes(32).toString('base64url');
    await db.runner.create({
      data: { id, ownerId, name: `${name}-${RUN}`, tokenHash: sha256(token), status: 'ONLINE', ...data },
    });
    return { id, token };
  }
  /**
   * A managed runner whose manager is putting it to sleep (DRAINING) or has (SLEEPING), last heard
   * `agoMs` ago: its own owner, runner, default workspace and mapping, as the manager keeps one per owner.
   */
  async function managedRunner(state: 'DRAINING' | 'SLEEPING', agoMs: number) {
    const o = await owner(`managed-${randomUUID().slice(0, 8)}`);
    const r = await runner(o.id, `managed-${state.toLowerCase()}`, { lastHeartbeatAt: new Date(Date.now() - 40 * MINUTE) });
    await db.runnerPresence.create({ data: { runnerId: r.id, lastBeatAt: new Date(Date.now() - agoMs), linkState: 'HTTP' } });
    const workspaceId = randomUUID();
    await db.workspace.create({ data: { id: workspaceId, ownerId: o.id, runnerId: r.id, name: `managed-${RUN}`, enabled: true } });
    await db.managedRunner.create({
      data: {
        ownerId: o.id, runnerId: r.id, defaultWorkspaceId: workspaceId, clusterKey: 'presence-spec', namespace: 'orbit',
        pvcName: `mr-data-${r.id}`, desiredState: 'SLEEPING', managementState: state,
      },
    });
    return { runnerId: r.id, ownerId: o.id, workspaceId };
  }

  await t.test('(1) 0444 made an UNLOGGED runner_presence with the columns it describes', async () => {
    const { rows: [table] } = await sql.query(
      `SELECT relpersistence FROM pg_class WHERE oid = 'public.runner_presence'::regclass`,
    );
    assert.equal(table.relpersistence, 'u', 'runner_presence is UNLOGGED: never in the WAL, emptied by a crash');
    const { rows: columns } = await sql.query(
      `SELECT column_name, data_type, is_nullable FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'runner_presence' ORDER BY ordinal_position`,
    );
    assert.deepEqual(columns.map((c) => [c.column_name, c.data_type, c.is_nullable]), [
      ['runner_id', 'uuid', 'NO'],
      ['process_id', 'uuid', 'YES'],
      ['gateway_id', 'text', 'YES'],
      ['last_beat_at', 'timestamp without time zone', 'NO'],
      ['link_state', 'text', 'NO'],
      ['facts_hash', 'text', 'YES'],
      ['reconcile_hash', 'text', 'YES'],
      // 0447: what a link heartbeat answers from this row alone needs (runner-api/link-heartbeat.ts).
      ['changes', 'bigint', 'NO'],
      ['reconciled_at', 'timestamp without time zone', 'YES'],
      // 0450: the last beat before the runner last lost contact, which the reaper reads a mass disconnection off.
      ['lost_at', 'timestamp without time zone', 'YES'],
      // 0720: the machine's CPU, memory and disk and its last hour of them (runners/runner-resources.ts).
      ['resources', 'jsonb', 'YES'],
      // 0780: the sessions its background jobs hold slots for (runners/runner-background-holders.ts).
      ['background_job_session_ids', 'ARRAY', 'NO'],
      // 1750: when the beating process was last heard over the link by a call of its work (runner-presence-heard.pg.spec.ts).
      ['last_heard_at', 'timestamp without time zone', 'YES'],
      // 2254: how many runner maxConcurrent slots executing SubAgents currently hold (runners/runner-subagent-slots.spec.ts).
      ['subagent_slots', 'integer', 'NO'],
      // 2267: SubAgent run IDs waiting in FIFO order for a slot on this runner.
      ['queued_subagent_run_ids', 'ARRAY', 'NO'],
    ]);
    const { rows: [pk] } = await sql.query(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'runner_presence_pkey'`,
    );
    assert.equal(pk.def, 'PRIMARY KEY (runner_id)');
    const { rows: [fk] } = await sql.query(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'runner_presence_runner_id_fkey'`,
    );
    assert.match(fk.def, /FOREIGN KEY \(runner_id\) REFERENCES runner\(id\) ON UPDATE CASCADE ON DELETE CASCADE/);
    const { rows: triggers } = await sql.query(
      `SELECT tgname FROM pg_trigger WHERE tgrelid = 'public.runner_presence'::regclass AND NOT tgisinternal`,
    );
    assert.deepEqual(triggers, [], 'no trigger hangs off it');

    const alice = await owner('alice');
    const r = await runner(alice.id, 'schema');
    await assert.rejects(
      db.runnerPresence.create({ data: { runnerId: r.id, lastBeatAt: new Date(), linkState: 'CARRIER PIGEON' } }),
      /runner_presence_link_state_chk|check constraint/i,
      'link_state is HTTP or LINK',
    );
    await db.runnerPresence.create({ data: { runnerId: r.id, lastBeatAt: new Date(), linkState: 'LINK', gatewayId: 'gw-1' } });
    await db.runner.delete({ where: { id: r.id } });
    assert.equal(await db.runnerPresence.count({ where: { runnerId: r.id } }), 0, 'the row goes with its runner');
  });

  await t.test('(2) cellLosses counts the runners heard from within the window, those that have since missed a beat, and when each lost contact', async () => {
    const erin = await owner('erin');
    const presence = new RunnerPresenceService(db as unknown as PrismaService);
    const window = 10 * MINUTE;
    const before = await presence.cellLosses(window);
    assert.deepEqual(before, { heard: 0, silent: 0, silentFrom: null, silentTo: null, losses: [] }, 'nothing else is heard here yet');
    const now = Date.now();
    // Heard the way a runner beating every 30 s is, a beat a few seconds late included: counted, and not silent.
    const beating = [0, 9_000, 18_000, 27_000, 35_000];
    // A beat missed — most of these well inside the 90 s that calls one runner offline — or many: silent.
    const missed = [50_000, 70_000, 3 * MINUTE, 6 * MINUTE, 10 * MINUTE + 30_000];
    // Quiet for longer than the window past the silence line: in neither count.
    const gone = [11 * MINUTE, 30 * MINUTE];
    for (const [i, ago] of [...beating, ...missed, ...gone].entries()) {
      const r = await runner(erin.id, `fleet-${i}`, { lastHeartbeatAt: new Date(now - 40 * MINUTE) });
      await db.runnerPresence.create({ data: { runnerId: r.id, lastBeatAt: new Date(now - ago), linkState: 'HTTP' } });
    }
    // Heard from only through its own record, five minutes ago: a row the table lost still counts.
    await runner(erin.id, 'fleet-record', { lastHeartbeatAt: new Date(now - 5 * MINUTE) });
    // Quiet on purpose, and counted in neither number: a runner that signed off, and managed runners
    // their manager has put to sleep or is putting to sleep — heard as lately as the counted ones.
    const signedOff = await runner(erin.id, 'fleet-signed-off', { status: 'OFFLINE', lastHeartbeatAt: new Date(now - 40 * MINUTE) });
    await db.runnerPresence.create({ data: { runnerId: signedOff.id, lastBeatAt: new Date(now - 3 * MINUTE), linkState: 'HTTP' } });
    await managedRunner('SLEEPING', 3 * MINUTE);
    await managedRunner('DRAINING', 20_000);
    // Beating again after they lost contact: what is left of each loss is the last beat before it (`lost_at`). One lost
    // contact 3 min ago, inside the window; one 20 min ago, past it.
    for (const [name, lostAgo] of [['fleet-back', 3 * MINUTE], ['fleet-back-long-ago', 20 * MINUTE]] as const) {
      const r = await runner(erin.id, name, { lastHeartbeatAt: new Date(now - 40 * MINUTE) });
      await db.runnerPresence.create({
        data: { runnerId: r.id, lastBeatAt: new Date(now - 5_000), lostAt: new Date(now - lostAgo), linkState: 'LINK' },
      });
    }
    const after = await presence.cellLosses(window);
    const lost = new Map<number, number>();
    for (const ago of [...missed, 5 * MINUTE, 3 * MINUTE]) {
      const second = Math.floor((now - ago) / 1000);
      lost.set(second, (lost.get(second) ?? 0) + 1);
    }
    assert.deepEqual(
      after,
      {
        heard: beating.length + missed.length + 3,
        silent: missed.length + 1,
        silentFrom: now - 10 * MINUTE - 30_000,
        silentTo: now - 50_000,
        losses: [...lost].sort((a, b) => a[0] - b[0]),
      },
      'heard within 45 s + 10 min: the five beating, the five that missed a beat (50 s, 70 s, 3, 6 and 10.5 min ago), '
        + 'the record 5 min ago and the two back again; past the 45 s line: the five that missed a beat and the record, '
        + 'their last beats from 10.5 min to 50 s ago; lost contact inside the window: those six at their last beats, and '
        + 'the runner back from 3 min ago at the beat before it; 11 and 30 min ago are past the window, and so is the loss '
        + '20 min ago; the runner that signed off and the two managed runners put to sleep are not counted',
    );
    // (3) reads a cell of its own: these runners go, before the ones beating here age past the line in it.
    await db.runner.deleteMany({ where: { ownerId: erin.id } });
  });

  await t.test('(3) the reaper on this database: a silent runner’s run is reaped in a quiet cell and among runners quiet on purpose, held while a fifth of the cell is silent, by the disconnection kept after it and by a reaper just started', async () => {
    const fay = await owner('fay');
    const presence = new RunnerPresenceService(db as unknown as PrismaService);
    const realtime = {
      requestCancel: () => undefined,
      publish: () => undefined,
      publishTaskChanged: () => undefined,
      publishQueuedTurnsChanged: () => undefined,
    } as never;
    // A new reaper each time, so no hold one sweep saw is carried into the next case.
    const reaperOf = () => new ReaperService(db as unknown as PrismaService, realtime, undefined, presence);
    const sweep = (reaper: ReaperService) => (reaper as unknown as { sweep(): Promise<void> }).sweep();
    const now = Date.now();
    // The runner that went quiet: its presence row a minute past the reaper's line (RUNNER_REAP_AFTER_MS, five minutes),
    // its own record ten minutes old.
    const silent = await runner(fay.id, 'silent', { lastHeartbeatAt: new Date(now - 10 * MINUTE) });
    await db.runnerPresence.create({ data: { runnerId: silent.id, lastBeatAt: new Date(now - RUNNER_REAP_AFTER_MS - MINUTE), linkState: 'HTTP' } });
    const workspaceId = randomUUID();
    await db.workspace.create({ data: { id: workspaceId, ownerId: fay.id, runnerId: silent.id, name: `reaper-${RUN}`, enabled: true } });
    const running = async (
      title: string,
      on: { runnerId: string; ownerId: string; workspaceId: string } = { runnerId: silent.id, ownerId: fay.id, workspaceId },
    ) => {
      const id = randomUUID();
      await db.session.create({
        data: {
          // On a task: a plain conversation is kept through its runner's silence, and the reap is what this exercises.
          ...(await taskBoundSession(db, on.ownerId, title)),
          id, ownerId: on.ownerId, creatorId: on.ownerId, workspaceId: on.workspaceId, assignedRunnerId: on.runnerId, title, prompt: title,
          provider: 'claude', providerBuiltin: true, turnState: 'IN_FLIGHT', runtimeSessionId: randomUUID(),
          startedAt: new Date(now - 10 * MINUTE), runClaimedAt: new Date(now - 10 * MINUTE),
          dispatchOrigin: SessionDispatchOrigin.USER,
        },
      });
      return id;
    };
    const stateOf = async (id: string) => withWord(await db.session.findUniqueOrThrow({ where: { id }, select: { ...WORD_SELECT, error: true } }));
    // Thirty runners heard five seconds ago: one silent runner among them is a machine, not an outage. They beat again
    // before each reading below that wants them heard, as runners beating every 30 s would: none of them misses a beat.
    const crowd: string[] = [];
    for (let i = 0; i < 30; i += 1) {
      const r = await runner(fay.id, `crowd-${i}`, { lastHeartbeatAt: new Date(now - 10 * MINUTE) });
      await db.runnerPresence.create({ data: { runnerId: r.id, lastBeatAt: new Date(now - 5_000), linkState: 'HTTP' } });
      crowd.push(r.id);
    }
    const crowdBeats = () => db.runnerPresence.updateMany({ where: { runnerId: { in: crowd } }, data: { lastBeatAt: new Date() } });
    const counts = async () => {
      const { heard, silent } = await presence.cellLosses(10 * MINUTE);
      return { heard, silent };
    };
    const quiet = await counts();
    assert.ok(quiet.silent / quiet.heard < 0.2, `the cell is quiet: ${JSON.stringify(quiet)}`);
    const reaped = await running('reaped in a quiet cell');
    await sweep(reaperOf());
    assert.deepEqual(await stateOf(reaped), { status: RunStatus.FAILED, error: 'runner offline' });

    // Fifteen runners sign off: a third of every runner here went quiet together, on purpose. That is
    // no outage — the cell's count leaves them out — and their runs are reaped as they always were.
    await crowdBeats();
    const beforeSignOff = await counts();
    const signedOff: string[] = [];
    for (let i = 0; i < 15; i += 1) {
      const r = await runner(fay.id, `signed-off-${i}`, { status: 'OFFLINE', lastHeartbeatAt: new Date(now - 10 * MINUTE) });
      await db.runnerPresence.create({ data: { runnerId: r.id, lastBeatAt: new Date(Date.now() - 2 * MINUTE), linkState: 'HTTP' } });
      signedOff.push(r.id);
    }
    assert.deepEqual(await counts(), beforeSignOff, 'runners that signed off are not counted');
    const amongSignedOff = await running('reaped while a third of the runners have signed off');
    const ofSignedOff = await running('run of a runner that signed off', { runnerId: signedOff[0], ownerId: fay.id, workspaceId });
    await sweep(reaperOf());
    assert.deepEqual(await stateOf(amongSignedOff), { status: RunStatus.FAILED, error: 'runner offline' });
    assert.deepEqual(await stateOf(ofSignedOff), { status: RunStatus.FAILED, error: 'runner offline' });

    // Twelve managed runners put to sleep, or being put to sleep, by their manager: quiet on purpose too.
    await crowdBeats();
    const beforeSleep = await counts();
    const asleep = [];
    for (let i = 0; i < 12; i += 1) asleep.push(await managedRunner(i % 2 === 0 ? 'SLEEPING' : 'DRAINING', RUNNER_REAP_AFTER_MS + MINUTE));
    assert.deepEqual(await counts(), beforeSleep, 'managed runners put to sleep are not counted');
    const amongAsleep = await running('reaped while a fifth of the runners are asleep');
    const ofAsleep = await running('run of a managed runner put to sleep', asleep[0]);
    await sweep(reaperOf());
    assert.deepEqual(await stateOf(amongAsleep), { status: RunStatus.FAILED, error: 'runner offline' });
    assert.deepEqual(await stateOf(ofAsleep), { status: RunStatus.FAILED, error: 'runner offline' });

    // The crowd goes quiet together — a gateway, the network, this control plane: contact lost.
    await db.runnerPresence.updateMany({ where: { runnerId: { in: crowd } }, data: { lastBeatAt: new Date(Date.now() - 2 * MINUTE) } });
    const loud = await counts();
    assert.ok(loud.silent / loud.heard >= 0.2, `a fifth of the cell is silent: ${JSON.stringify(loud)}`);
    const held = await running('held through a mass silence');
    const signedOffMeanwhile = await running('run of a runner that signed off, during the mass silence', {
      runnerId: signedOff[1], ownerId: fay.id, workspaceId,
    });
    await sweep(reaperOf());
    assert.equal((await stateOf(held)).status, RunStatus.RUNNING, 'nothing silent is reaped while a fifth of the cell is silent');
    assert.deepEqual(await stateOf(signedOffMeanwhile), { status: RunStatus.FAILED, error: 'runner offline' },
      'a runner that signed off said so itself: the hold is over silence, and does not keep its run');

    // The crowd is heard again; a reaper that has only just started still holds.
    await db.runnerPresence.updateMany({ where: { runnerId: { in: crowd } }, data: { lastBeatAt: new Date() } });
    const started = reaperOf();
    started.onModuleInit();
    try {
      await sweep(started);
      assert.equal((await stateOf(held)).status, RunStatus.RUNNING, 'nor inside the startup grace');
    } finally {
      started.onModuleDestroy();
    }
    // A reaper past its grace, in a cell heard again: the sweep that held through the silence kept it as a mass
    // disconnection, and the runner that went quiet in it is held on — by any reaper, since it is kept here.
    const kept = await db.runnerMassDisconnect.findMany();
    assert.equal(kept.length, 1, `the mass silence was kept: ${JSON.stringify(kept, (_, v) => (typeof v === 'bigint' ? String(v) : v))}`);
    await sweep(reaperOf());
    assert.equal((await stateOf(held)).status, RunStatus.RUNNING, 'the disconnection kept holds the runner silent in it');
    // A runner that went quiet on its own a minute before the disconnection's first beat, and so outside it, past the line
    // now: no disconnection holds it.
    const alone = await runner(fay.id, 'alone', { lastHeartbeatAt: new Date(Date.now() - 10 * MINUTE) });
    await db.runnerPresence.create({ data: { runnerId: alone.id, lastBeatAt: new Date(now - RUNNER_REAP_AFTER_MS - 2 * MINUTE), linkState: 'HTTP' } });
    const ofAlone = await running('its runner went quiet on its own', { runnerId: alone.id, ownerId: fay.id, workspaceId });
    await sweep(reaperOf());
    assert.deepEqual(await stateOf(ofAlone), { status: RunStatus.FAILED, error: 'runner offline' });
    assert.equal((await stateOf(held)).status, RunStatus.RUNNING);
    // Silent past the window, the runner held has not come back from that disconnection: its run is reaped.
    const pastTheWindow = new Date(Date.now() - MASS_DISCONNECT_HOLD_MS - 30_000);
    await db.runner.update({ where: { id: silent.id }, data: { lastHeartbeatAt: pastTheWindow } });
    await db.runnerPresence.update({ where: { runnerId: silent.id }, data: { lastBeatAt: pastTheWindow } });
    await sweep(reaperOf());
    assert.deepEqual(await stateOf(held), { status: RunStatus.FAILED, error: 'runner offline' });
  });

  server = await startApiserver(url, jwtSecret);

  await t.test('(4) every heartbeat upserts the presence row; the runner row’s own record moves every five minutes', async () => {
    const bob = await owner('bob');
    const recordedAt = new Date(Date.now() - MINUTE);
    const r = await runner(bob.id, 'beats', { lastHeartbeatAt: recordedAt });
    const leaseOwner = randomUUID();
    const before = Date.now();
    const first = await call(server!, 'POST', '/api/runner/heartbeat', r.token, { status: 'ONLINE', idleCapacity: 1, leaseOwner });
    assert.equal(first.status, 201, first.text);
    const row = await db.runnerPresence.findUniqueOrThrow({ where: { runnerId: r.id } });
    assert.equal(row.processId, leaseOwner);
    assert.equal(row.linkState, 'HTTP');
    assert.equal(row.gatewayId, null);
    assert.equal(row.factsHash, null);
    assert.equal(row.reconcileHash, null);
    assert.ok(row.lastBeatAt.getTime() >= before - 1_000 && row.lastBeatAt.getTime() <= Date.now() + 1_000);
    const own = await db.runner.findUniqueOrThrow({ where: { id: r.id }, select: { lastHeartbeatAt: true } });
    assert.equal(own.lastHeartbeatAt?.getTime(), recordedAt.getTime(), 'a record a minute old is left as it is');

    // A process without a lease owner (an older runner) still beats; the row records that it named none.
    const second = await call(server!, 'POST', '/api/runner/heartbeat', r.token, { status: 'ONLINE', idleCapacity: 1 });
    assert.equal(second.status, 201, second.text);
    const again = await db.runnerPresence.findMany({ where: { runnerId: r.id } });
    assert.equal(again.length, 1, 'one row per runner');
    assert.ok(again[0].lastBeatAt.getTime() >= row.lastBeatAt.getTime());
    assert.equal(again[0].processId, null);

    const stale = await runner(bob.id, 'stale', { lastHeartbeatAt: new Date(Date.now() - RUNNER_DURABLE_BEAT_EVERY_MS - 1_000) });
    const beat = await call(server!, 'POST', '/api/runner/heartbeat', stale.token, { status: 'ONLINE', idleCapacity: 1, leaseOwner });
    assert.equal(beat.status, 201, beat.text);
    const staleRow = await db.runnerPresence.findUniqueOrThrow({ where: { runnerId: stale.id } });
    const staleOwn = await db.runner.findUniqueOrThrow({ where: { id: stale.id }, select: { lastHeartbeatAt: true } });
    assert.equal(staleOwn.lastHeartbeatAt?.getTime(), staleRow.lastBeatAt.getTime(), 'a five-minute-old record takes the beat');
  });

  await t.test('(4b) the runners list counts a session a background job holds a slot for as running, once, and an older runner as before', async () => {
    const dana = await owner('dana');
    const jwtToken = await dana.login();
    const r = await runner(dana.id, 'holders', { maxConcurrent: 16 });
    const workspaceId = randomUUID();
    await db.workspace.create({ data: { id: workspaceId, ownerId: dana.id, runnerId: r.id, name: `holders-${RUN}`, enabled: true } });
    const session = async (status: RunStatus) => {
      const id = randomUUID();
      await db.session.create({
        data: {
          id, ownerId: dana.id, creatorId: dana.id, workspaceId, assignedRunnerId: r.id, title: status, prompt: 'work',
          provider: 'claude', providerBuiltin: true, turnState: turnStateOfWord(status), dispatchOrigin: SessionDispatchOrigin.USER,
        },
      });
      return id;
    };
    const inTurn = await session(RunStatus.RUNNING);
    const jobOnly = await session(RunStatus.AWAITING_INPUT);
    const running = async (beat: Record<string, unknown>) => {
      const answer = await call(server!, 'POST', '/api/runner/heartbeat', r.token, { status: 'ONLINE', idleCapacity: 14, ...beat });
      assert.equal(answer.status, 201, answer.text);
      const runners = await call(server!, 'GET', '/api/runners', jwtToken);
      assert.equal(runners.status, 200, runners.text);
      return (runners.json as Array<Record<string, unknown>>).find((x) => toUuid(String(x.id)) === r.id)!.activeSessions;
    };
    assert.equal(await running({}), 1, 'an older runner, which omits the member: its sessions in a turn, as before');
    assert.equal(await running({ backgroundJobSessionIds: [jobOnly] }), 2, 'a RUNNING session and a background-job holder are 2');
    assert.equal(await running({ backgroundJobSessionIds: [inTurn] }), 1, 'the RUNNING session named by its job too counts once');
    assert.equal(await running({ backgroundJobSessionIds: [inTurn, jobOnly] }), 2);
    const kept = await db.runnerPresence.findUniqueOrThrow({ where: { runnerId: r.id }, select: { backgroundJobSessionIds: true } });
    assert.deepEqual(kept.backgroundJobSessionIds.sort(), [inTurn, jobOnly].sort(), 'the HTTPS beat keeps them on the presence row');
    assert.equal(await running({}), 1, 'the next beat without the member clears them');
    assert.deepEqual((await db.runnerPresence.findUniqueOrThrow({ where: { runnerId: r.id } })).backgroundJobSessionIds, []);
  });

  await t.test('(5) every reading answers from presence, and falls back to the runner’s own record when the table is emptied', async () => {
    const carol = await owner('carol');
    const jwtToken = await carol.login();
    const recordedAt = new Date(Date.now() - 10 * MINUTE);
    const r = await runner(carol.id, 'readings', { lastHeartbeatAt: recordedAt, maxConcurrent: 4 });
    const beatAt = new Date(Date.now() - 10_000);
    await db.runnerPresence.create({ data: { runnerId: r.id, lastBeatAt: beatAt, linkState: 'HTTP' } });
    const workspaceId = randomUUID();
    await db.workspace.create({ data: { id: workspaceId, ownerId: carol.id, runnerId: r.id, name: `presence-${RUN}`, enabled: true } });
    const queuedId = randomUUID();
    const endedId = randomUUID();
    await db.session.create({
      data: {
        id: queuedId, ownerId: carol.id, creatorId: carol.id, workspaceId, assignedRunnerId: r.id, title: 'queued',
        prompt: 'queued', provider: 'claude', providerBuiltin: true, turnState: 'QUEUED',
        dispatchOrigin: SessionDispatchOrigin.USER,
      },
    });
    await db.session.create({
      data: {
        id: endedId, ownerId: carol.id, creatorId: carol.id, workspaceId, assignedRunnerId: r.id, title: 'ended',
        prompt: 'ended', provider: 'claude', providerBuiltin: true, turnState: null, 
        startedAt: new Date(Date.now() - 20 * MINUTE), finishedAt: new Date(Date.now() - 15 * MINUTE),
        numTurns: 1, runtimeSessionId: randomUUID(), dispatchOrigin: SessionDispatchOrigin.USER,
      },
    });

    async function readings() {
      const runners = await call(server!, 'GET', '/api/runners', jwtToken);
      assert.equal(runners.status, 200, runners.text);
      const listed = (runners.json as Array<Record<string, unknown>>).find((x) => toUuid(String(x.id)) === r.id)!;
      const detail = await call(server!, 'GET', `/api/runners/${r.id}`, jwtToken);
      assert.equal(detail.status, 200, detail.text);
      const me = await call(server!, 'GET', '/api/runner/me', r.token);
      assert.equal(me.status, 200, me.text);
      const sessions = await call(server!, 'GET', '/api/sessions?view=open', jwtToken);
      assert.equal(sessions.status, 200, sessions.text);
      const row = (sessions.json as Array<Record<string, any>>).find((x) => toUuid(String(x.id)) === queuedId)!;
      const ended = await call(server!, 'GET', `/api/sessions/${endedId}`, jwtToken);
      assert.equal(ended.status, 200, ended.text);
      return { listed, detail: detail.json, me: me.json, row, ended: ended.json };
    }

    const live = await readings();
    assert.equal(live.listed.online, true, 'the runners list reads the presence row');
    assert.equal(ms(live.listed.lastHeartbeatAt), beatAt.getTime(), 'and shows its beat, not the ten-minute-old record');
    assert.equal('presence' in live.listed, false);
    assert.equal(live.detail.online, true);
    assert.equal(ms(live.detail.lastHeartbeatAt), beatAt.getTime());
    assert.equal(live.me.online, true, '`orbit status` too');
    assert.equal(ms(live.me.lastHeartbeatAt), beatAt.getTime());
    assert.equal(ms(live.row.assignedRunner.lastHeartbeatAt), beatAt.getTime(), 'the session list row');
    assert.notEqual(live.row.queuedReason, 'runner_offline', 'and its queue gate');
    assert.equal(ms(live.ended.assignedRunner.lastHeartbeatAt), beatAt.getTime(), 'the session detail');
    assert.equal('presence' in live.ended.assignedRunner, false);
    assert.equal(live.ended.capabilities.canResume, true, 'whose resume gate reads it online');

    // What a crash or a failover of the primary does to an UNLOGGED table.
    await sql.query('TRUNCATE runner_presence');
    const fallen = await readings();
    assert.equal(fallen.listed.online, false, 'the record alone is ten minutes old');
    assert.equal(ms(fallen.listed.lastHeartbeatAt), recordedAt.getTime(), 'and is what every reading falls back to');
    assert.equal(fallen.me.online, false);
    assert.equal(ms(fallen.me.lastHeartbeatAt), recordedAt.getTime());
    assert.equal(fallen.row.queuedReason, 'runner_offline');
    assert.equal(ms(fallen.row.assignedRunner.lastHeartbeatAt), recordedAt.getTime());
    assert.equal(fallen.ended.capabilities.canResume, false);
    assert.equal(fallen.ended.capabilities.resumeBlockedReason, 'RUNNER_OFFLINE');

    // The runner's next beat is all it takes to be read as present again.
    const beat = await call(server!, 'POST', '/api/runner/heartbeat', r.token, { status: 'ONLINE', idleCapacity: 1 });
    assert.equal(beat.status, 201, beat.text);
    const back = await readings();
    assert.equal(back.listed.online, true);
    assert.notEqual(back.row.queuedReason, 'runner_offline');
  });

  await t.test('(6) the SQL reading and the JS reading agree, runner by runner', async () => {
    const dave = await owner('dave');
    const now = Date.now();
    const cases: Array<{ status: 'ONLINE' | 'OFFLINE'; recordAgo: number | null; beatAgo: number | null }> = [];
    for (const status of ['ONLINE', 'OFFLINE'] as const) {
      for (const recordAgo of [null, 20_000, 10 * MINUTE]) {
        for (const beatAgo of [null, 20_000, 3 * MINUTE]) cases.push({ status, recordAgo, beatAgo });
      }
    }
    const ids: string[] = [];
    for (const [i, c] of cases.entries()) {
      const r = await runner(dave.id, `parity-${i}`, {
        status: c.status,
        lastHeartbeatAt: c.recordAgo === null ? null : new Date(now - c.recordAgo),
      });
      if (c.beatAgo !== null) {
        await db.runnerPresence.create({ data: { runnerId: r.id, lastBeatAt: new Date(now - c.beatAgo), linkState: 'HTTP' } });
      }
      ids.push(r.id);
    }
    const rows = await db.runner.findMany({ where: { id: { in: ids } }, select: { id: true, status: true, ...RUNNER_BEATS } });
    const read = await db.$queryRaw<Array<{ id: string; beat: Date | null; online: boolean }>>(Prisma.sql`
      SELECT r.id, ${runnerLastBeatSql('r')} AS beat, NOT ${runnerOfflineSql('r')} AS online
        FROM runner r WHERE r.id IN (${Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`))})
    `);
    const bySql = new Map(read.map((x) => [x.id, x]));
    for (const [i, id] of ids.entries()) {
      const row = rows.find((x) => x.id === id)!;
      const fromSql = bySql.get(id)!;
      const label = JSON.stringify(cases[i]);
      assert.equal(fromSql.beat?.getTime() ?? null, runnerLastBeatAt(row)?.getTime() ?? null, `beat: ${label}`);
      assert.equal(fromSql.online, runnerIsOnline(row), `online: ${label}`);
    }
    // And the cases say what they should: a fresh presence row makes a runner whose record is stale
    // online; a stale or missing one leaves it to the record; OFFLINE is offline whatever beat it has.
    const verdict = (status: string, recordAgo: number | null, beatAgo: number | null) =>
      bySql.get(ids[cases.findIndex((c) => c.status === status && c.recordAgo === recordAgo && c.beatAgo === beatAgo)])!.online;
    assert.equal(verdict('ONLINE', 10 * MINUTE, 20_000), true);
    assert.equal(verdict('ONLINE', 10 * MINUTE, 3 * MINUTE), false);
    assert.equal(verdict('ONLINE', 20_000, null), true);
    assert.equal(verdict('ONLINE', null, null), false);
    assert.equal(verdict('OFFLINE', 20_000, 20_000), false);
  });

  await t.test('(7) lost_at is the last beat a runner was heard with before it last lost contact', async () => {
    const gil = await owner('gil');
    const r = await runner(gil.id, 'lost-at', { lastHeartbeatAt: new Date(Date.now() - 10 * MINUTE) });
    const { tokenHash } = await db.runner.findUniqueOrThrow({ where: { id: r.id }, select: { tokenHash: true } });
    const presenceRow = () =>
      db.runnerPresence.findUniqueOrThrow({ where: { runnerId: r.id }, select: { lastBeatAt: true, lostAt: true, lastHeardAt: true } });
    const process = randomUUID();
    /** One link beat, as the beat statement takes it for a gateway's heartbeat. */
    const linkBeat = () => readLinkBeat(db as unknown as PrismaService, {
      runnerId: r.id, ownerId: gil.id, credential: runnerLinkCredential(tokenHash), processId: process, gatewayId: 'link-gateway-1',
      namedSessionIds: [], supervisedSessionIds: [], planUsageDigest: null,
    });
    const tuple = async () =>
      (await sql.query<{ ctid: string }>('SELECT ctid::text FROM runner_presence WHERE runner_id = $1', [r.id])).rows[0]?.ctid;

    await recordRunnerLinkOpened(db as unknown as PrismaService, r.id, { leaseOwner: process });
    assert.equal(await db.runnerPresence.count({ where: { runnerId: r.id } }), 0, 'no presence row: nothing kept, nothing made');
    await linkBeat();
    assert.equal((await presenceRow()).lostAt, null, 'its first beat leaves nothing lost');

    // The gateway opens a new connection: the beat before it is kept, and the process is heard now (migration 1750).
    const { lastBeatAt } = await presenceRow();
    await recordRunnerLinkOpened(db as unknown as PrismaService, r.id, { leaseOwner: process });
    const opened = await presenceRow();
    assert.equal(opened.lostAt?.getTime(), lastBeatAt.getTime());
    assert.ok(opened.lastHeardAt !== null && opened.lastHeardAt.getTime() > lastBeatAt.getTime() - 1, 'the welcome is heard');
    // Asked again, the loss it keeps is the last instant the runner was heard before: the first welcome, moments later.
    await recordRunnerLinkOpened(db as unknown as PrismaService, r.id, { leaseOwner: process });
    const again = await presenceRow();
    assert.equal(again.lostAt?.getTime(), opened.lastHeardAt!.getTime(), 'a welcome sent again keeps the first one\'s heard');
    assert.ok(again.lastHeardAt!.getTime() >= opened.lastHeardAt!.getTime());
    // Another process's welcome leaves nothing of it heard, and a row with nothing to change is not written at all.
    await db.runnerPresence.update({ where: { runnerId: r.id }, data: { lostAt: again.lastHeardAt } });
    const kept = await tuple();
    await recordRunnerLinkOpened(db as unknown as PrismaService, r.id, { leaseOwner: randomUUID() });
    assert.equal(await tuple(), kept, 'the same row version: another process, its loss already kept, changes nothing');

    // A beat 30 s after the one before is on time, and leaves lost_at as it was.
    await db.runnerPresence.update({ where: { runnerId: r.id }, data: { lastBeatAt: new Date(Date.now() - 30_000), lostAt: null } });
    await linkBeat();
    assert.equal((await presenceRow()).lostAt, null);
    // One 46 s after missed a beat, the runner not reconnected since it either: the one before is kept. (Welcomed in
    // between, it lost nothing: runner-presence-heard.pg.spec.ts (4).)
    const before = new Date(Date.now() - 46_000);
    await db.runnerPresence.update({ where: { runnerId: r.id }, data: { lastBeatAt: before, lastHeardAt: null } });
    await linkBeat();
    const after = await presenceRow();
    assert.equal(after.lostAt?.getTime(), before.getTime());
    assert.ok(after.lastBeatAt.getTime() > before.getTime() + 45_000, 'and the beat itself is the new last one');
  });

  await t.test('(8) a runner that sent a Welcome 5 s ago with no beat for 3 min reads online in every reading, until the cap', async () => {
    const hal = await owner('hal');
    const jwtToken = await hal.login();
    const r = await runner(hal.id, 'heard', { lastHeartbeatAt: new Date(Date.now() - 10 * MINUTE), maxConcurrent: 4 });
    const beatAt = new Date(Date.now() - 3 * MINUTE);
    const heardAt = new Date(Date.now() - 5_000);
    await db.runnerPresence.create({ data: { runnerId: r.id, lastBeatAt: beatAt, lastHeardAt: heardAt, linkState: 'LINK', processId: randomUUID() } });
    const workspaceId = randomUUID();
    await db.workspace.create({ data: { id: workspaceId, ownerId: hal.id, runnerId: r.id, name: `heard-${RUN}`, enabled: true } });
    const queuedId = randomUUID();
    await db.session.create({
      data: {
        id: queuedId, ownerId: hal.id, creatorId: hal.id, workspaceId, assignedRunnerId: r.id, title: 'queued', prompt: 'queued',
        provider: 'claude', providerBuiltin: true, turnState: 'QUEUED', dispatchOrigin: SessionDispatchOrigin.USER,
      },
    });
    async function readings() {
      const runners = await call(server!, 'GET', '/api/runners', jwtToken);
      assert.equal(runners.status, 200, runners.text);
      const listed = (runners.json as Array<Record<string, unknown>>).find((x) => toUuid(String(x.id)) === r.id)!;
      const detail = await call(server!, 'GET', `/api/runners/${r.id}`, jwtToken);
      assert.equal(detail.status, 200, detail.text);
      const sessions = await call(server!, 'GET', '/api/sessions?view=open', jwtToken);
      assert.equal(sessions.status, 200, sessions.text);
      const row = (sessions.json as Array<Record<string, any>>).find((x) => toUuid(String(x.id)) === queuedId)!;
      const [sql] = await db.$queryRaw<Array<{ online: boolean }>>(Prisma.sql`
        SELECT NOT ${runnerOfflineSql('r')} AS online FROM runner r WHERE r.id = ${r.id}::uuid`);
      return { listed, detail: detail.json, row, sqlOnline: sql!.online };
    }
    const heard = await readings();
    assert.equal(heard.sqlOnline, true, 'runnerOfflineSql reads it present');
    assert.equal(heard.listed.online, true, 'the runners list (runners.service.ts, its hand-written presence select)');
    assert.equal(ms(heard.listed.lastHeartbeatAt), heardAt.getTime(), 'and shows it last present at its Welcome, which clients read offline by');
    assert.equal(heard.detail.online, true, 'the runner detail');
    assert.equal(ms(heard.detail.lastHeartbeatAt), heardAt.getTime());
    assert.equal(ms(heard.row.assignedRunner.lastHeartbeatAt), heardAt.getTime(), 'the session list row');
    assert.notEqual(heard.row.queuedReason, 'runner_offline', 'and its queue gate (runnerOfflineSql)');

    // Its last beat past the cap: present five minutes past it, so offline everywhere however lately it was heard.
    await db.runnerPresence.update({ where: { runnerId: r.id }, data: { lastBeatAt: new Date(Date.now() - 7 * MINUTE), lastHeardAt: new Date() } });
    const capped = await readings();
    assert.equal(capped.sqlOnline, false);
    assert.equal(capped.listed.online, false);
    assert.equal(capped.detail.online, false);
    assert.equal(capped.row.queuedReason, 'runner_offline');
    await db.runner.deleteMany({ where: { ownerId: hal.id } });
  });

});
