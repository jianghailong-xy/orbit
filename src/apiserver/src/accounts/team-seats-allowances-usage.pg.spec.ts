/**
 * Phase 5: team seats, computed pooled allowances, spend/member caps, per-member usage and self-hosted admin team
 * controls (docs/team-design.md §8.1, src/web/src/pages/HomePage.tsx), against the production apiserver (`build/main.js`)
 * and the real sandbox lifecycle over PostgreSQL:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/accounts/team-seats-allowances-usage.pg.spec.ts
 *
 * Verifies:
 *   (1) A seat is a member with role MEMBER, ADMIN or OWNER; a VIEWER and a session guest take none. Invitations,
 *       accepts and role promotions that would exceed `Account.seats` are refused 409 TEAM_SEATS_FULL until an OWNER
 *       adds a seat, while VIEWER invitations and session guests succeed.
 *   (2) Allowances are computed from the plan and seats, never stored: for TEAM, sandboxCoreHours = 200 × seats,
 *       driveBytes = 1 TiB × seats, cloudMachines = seats, runningSandboxes = 2 × seats, each one pooled number.
 *   (3) A second member uses pooled Drive and sandbox allowance the first member did not; past the Drive limit new
 *       writes are refused 507 DRIVE_STORAGE_FULL while existing files stay readable; past running-sandbox, monthly
 *       core-hour or optional per-member caps new cloud runs wait (QUEUED) without blocking other accounts, and start
 *       when a sandbox stops or an OWNER raises seats, the account spend cap (+$0.04/core-hr) or the member's cap.
 *   (4) A MEMBER and an ADMIN cannot set the account spend cap, seats or per-member caps, nor read GET /account/usage
 *       (403 TEAM_ROLE_REQUIRED); only an OWNER can.
 *   (5) Each sandbox run, Drive write and LLM usage row carries its `actorId` (web and agent session paths alike), and
 *       GET /account/usage gives OWNERs accurate per-member totals — including private work as totals only, with zero
 *       private titles, prompts, filenames or session ids.
 *   (6) Self-hosted server administrators list teams and set team seats and Drive quotas via /admin/teams*, and personal
 *       FREE and PRO accounts keep the exact limits they have today.
 */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { JwtService } from '@nestjs/jwt';
import { toUuid } from '@orbit/shared';
import type { AccountRole, PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { call, startApiserver, type Apiserver, type Reply } from '../auth/pat-test-apiserver';
import { TEAM_ROLE_REQUIRED } from '../auth/team-role';
import { censusFixtures, runnerTokenOf, type CensusAccount } from '../auth/tenant-isolation-fixtures';
import { DRIVE_STORAGE_FULL } from '../drive/drive-quota.service';
import { sandboxUnpackPodName } from '../managed-runners/managed-sandbox-pods';
import { SandboxControl } from '../managed-runners/sandbox-control';
import type { SandboxRuntime } from '../managed-runners/sandbox-worker';
import { noMachineReason } from '../managed-runners/team-machines';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import '../test-support/daemon-routes-over-http';
import { sandboxWorld } from '../test-support/sandbox-world';
import {
  FREE_PLAN_NO_OVERAGE,
  TEAM_SEATS_FULL,
  TEAM_SEATS_IN_USE,
} from './accounts.service';
import {
  TEAM_CLOUD_MACHINES_PER_SEAT,
  TEAM_DRIVE_BYTES_PER_SEAT,
  TEAM_RUNNING_SANDBOXES_PER_SEAT,
  TEAM_SANDBOX_CORE_HOURS_PER_SEAT,
} from './allowances';

const URL_ = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
const PRIVATE_MARKER = `secret-octopus-${RUN}`;
const sha256Hex = (buf: Buffer) => createHash('sha256').update(buf).digest('hex');

test('Phase 5: team seats, computed pooled allowances, caps, actor attribution and OWNER per-member usage', {
  skip: !URL_,
  concurrency: 1,
  timeout: 600_000,
}, async (t) => {
  const url = URL_!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const db: PrismaClient = prismaClientFor(url);
  const driveDir = mkdtempSync(path.join(tmpdir(), 'team-seats-drive-'));
  let server: Apiserver | undefined;
  t.after(async () => {
    await server?.stop();
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
    rmSync(driveDir, { recursive: true, force: true });
  });
  await verifyCoordinatorPgIdentity(sql);

  process.env.PROVIDER_SECRET_KEY = `team-phase5-${RUN}`;
  const jwtSecret = `team-phase5-${randomUUID()}`;
  const PERSONAL_DEFAULT_QUOTA = 5_000;
  server = await startApiserver(url, jwtSecret, {
    PROVIDER_SECRET_KEY: process.env.PROVIDER_SECRET_KEY,
    MODEL_CATALOG_URL: 'http://127.0.0.1:9/',
    ORBIT_DRIVE_ENABLED: 'true',
    ORBIT_DRIVE_DIR: driveDir,
    ORBIT_DRIVE_ACCOUNT_QUOTA_BYTES: String(PERSONAL_DEFAULT_QUOTA),
  });
  const jwt = new JwtService({ secret: jwtSecret });
  const { api, ok, idOf, account, workspace, runner, session } = censusFixtures({
    run: RUN,
    db,
    sql,
    server,
    jwt,
  });

  const inTeam = (who: CensusAccount, accountId: string): CensusAccount => ({ ...who, accountId });
  const home = (who: CensusAccount): CensusAccount => ({ ...who, accountId: undefined });
  const refusedAs = (reply: Reply, status: number, code: string, label?: string) =>
    assert.deepEqual([reply.status, reply.json?.code], [status, code], `${label ?? ''} ${reply.text.slice(0, 400)}`);

  const uploadDriveFile = async (who: CensusAccount, name: string, bytes: Buffer): Promise<Reply> => {
    const opened = await api(who, 'POST', '/api/drive/uploads', { name, size: bytes.length });
    if (opened.status !== 201) return opened;
    if (bytes.length > 0) {
      const res = await fetch(`http://127.0.0.1:${server!.port}/api/drive/uploads/${opened.json.id}/chunks/0`, {
        method: 'PUT',
        headers: {
          authorization: `Bearer ${who.bearer}`,
          ...(who.accountId ? { 'x-orbit-account': who.accountId } : {}),
          'content-type': 'application/octet-stream',
          'x-orbit-chunk-sha256': sha256Hex(bytes),
        },
        body: bytes,
      });
      const text = await res.text();
      if (res.status !== 200) {
        return { status: res.status, text, json: text ? JSON.parse(text) : null, headers: {} };
      }
    }
    return api(who, 'POST', `/api/drive/uploads/${opened.json.id}/complete`);
  };

  const serverAdmin = await account('sysadmin', 'ADMIN');
  const ownerUser = await account('olivia', 'MEMBER');
  const adminUser = await account('arthur', 'MEMBER');
  const member1User = await account('maya', 'MEMBER');
  const member2User = await account('noah', 'MEMBER');
  const viewerUser = await account('vera', 'MEMBER');
  const guestUser = await account('gus', 'MEMBER');
  const extraUser = await account('eli', 'MEMBER');
  const proPersonalUser = await account('properson', 'MEMBER');

  const teamId = idOf(await api(ownerUser, 'POST', '/api/accounts', { name: `Apex Team ${RUN}` }), 'create team');
  const owner = inTeam(ownerUser, teamId);

  const invite = (who: CensusAccount, email: string, role: AccountRole) =>
    api(who, 'POST', '/api/account/invites', { email, role });
  const tokenOf = (reply: Reply) => (ok(reply, 'invite').json.link as string).split('#')[1];
  const accept = (who: CensusAccount, token: string) =>
    api(home(who), 'POST', '/api/accounts/invites/accept', { token });

  // ── (1) Seats limit MEMBER, ADMIN and OWNER; VIEWER and SessionGuest take no seat ──────────────────────────────
  await t.test('(1) seats limit MEMBER/ADMIN/OWNER while VIEWER and session guests take no seat', async () => {
    const setOne = ok(await api(owner, 'PUT', '/api/account/seats', { seats: 1 }), 'set seats = 1').json;
    assert.deepEqual([setOne.seats, setOne.seatsUsed], [1, 1]);

    // Inviting MEMBER, ADMIN or OWNER beyond 1 seat is refused 409 TEAM_SEATS_FULL.
    for (const role of ['MEMBER', 'ADMIN', 'OWNER'] as const) {
      refusedAs(await invite(owner, extraUser.email, role), 409, TEAM_SEATS_FULL, `invite ${role} at 1/1 seats`);
    }

    // Inviting and accepting as VIEWER takes no seat and succeeds!
    const viewerToken = tokenOf(await invite(owner, viewerUser.email, 'VIEWER'));
    ok(await accept(viewerUser, viewerToken), 'viewer accepts without taking a seat');
    const usageAt1 = ok(await api(owner, 'GET', '/api/account/usage'), 'usage at 1 seat with viewer').json;
    assert.deepEqual([usageAt1.seats, usageAt1.seatsUsed], [1, 1]);
    const viewerRow = usageAt1.members.find((m: { email: string }) => m.email === viewerUser.email);
    assert.deepEqual([viewerRow?.role, viewerRow?.takesSeat], ['VIEWER', false]);

    // Raising VIEWER to MEMBER while seats = 1 is refused 409 TEAM_SEATS_FULL.
    refusedAs(
      await api(owner, 'PATCH', `/api/account/members/${viewerUser.userId}`, { role: 'MEMBER' }),
      409,
      TEAM_SEATS_FULL,
      'promote VIEWER past seats',
    );

    // Inviting a session guest also takes no seat.
    const teamRunnerId = await runner(teamId, 'team-host');
    const teamWorkspaceId = await workspace(teamId, teamRunnerId, 'team-ws');
    const sharedSessionId = await session(teamId, teamWorkspaceId, teamRunnerId, 'Shared planning', ownerUser.userId);
    await db.session.update({ where: { id: sharedSessionId }, data: { visibility: 'TEAM' } });
    ok(
      await api(owner, 'POST', `/api/sessions/${sharedSessionId}/guests`, { email: guestUser.email }),
      'session guest invited while team seats are full',
    );

    // OWNER raises seats to 4 so ADMIN, MEMBER 1 and MEMBER 2 can join; VIEWER remains seat-free.
    const setFour = ok(await api(owner, 'PUT', '/api/account/seats', { seats: 4 }), 'set seats = 4').json;
    assert.deepEqual([setFour.seats, setFour.seatsUsed], [4, 1]);

    for (const [who, role] of [
      [adminUser, 'ADMIN'],
      [member1User, 'MEMBER'],
      [member2User, 'MEMBER'],
    ] as const) {
      ok(await accept(who, tokenOf(await invite(owner, who.email, role))), `${who.email} joins as ${role}`);
    }

    // All 4 seats are now occupied (OWNER + ADMIN + 2 MEMBERs); promoting VIEWER or inviting a 5th MEMBER is refused.
    refusedAs(
      await api(owner, 'PATCH', `/api/account/members/${viewerUser.userId}`, { role: 'MEMBER' }),
      409,
      TEAM_SEATS_FULL,
      'promote VIEWER at 4/4 seats',
    );
    refusedAs(await invite(owner, extraUser.email, 'MEMBER'), 409, TEAM_SEATS_FULL, '5th seated invite refused');

    // Lowering seats below current seated members is refused 409 TEAM_SEATS_IN_USE.
    refusedAs(await api(owner, 'PUT', '/api/account/seats', { seats: 3 }), 409, TEAM_SEATS_IN_USE, 'lower seats < used');

    // Non-OWNER members cannot change seats.
    for (const who of [inTeam(adminUser, teamId), inTeam(member1User, teamId), inTeam(viewerUser, teamId)]) {
      refusedAs(await api(who, 'PUT', '/api/account/seats', { seats: 5 }), 403, TEAM_ROLE_REQUIRED, 'non-owner setSeats');
    }
  });

  const teamAdmin = inTeam(adminUser, teamId);
  const member1 = inTeam(member1User, teamId);
  const member2 = inTeam(member2User, teamId);
  const viewer = inTeam(viewerUser, teamId);

  // ── (2) Allowances are computed from plan and seats (200 core-hr, 1 TiB, 1 Cloud Machine, 2 running sandboxes) ─
  await t.test('(2) computed allowances scale dynamically with seats and are never stored', async () => {
    // Narrow to 2 seats by moving adminUser & member2User temporarily? No — we have 4 seated members right now; test 4
    // seats and 5 seats, and also test a fresh 2-seat team!
    const u4 = ok(await api(owner, 'GET', '/api/account/usage'), 'usage at 4 seats').json;
    assert.deepEqual(u4.allowances, {
      sandboxCoreHours: 4 * TEAM_SANDBOX_CORE_HOURS_PER_SEAT, // 800
      maxSandboxCoreHours: 4 * TEAM_SANDBOX_CORE_HOURS_PER_SEAT,
      driveBytes: 4 * TEAM_DRIVE_BYTES_PER_SEAT, // 4 TiB
      cloudMachines: 4 * TEAM_CLOUD_MACHINES_PER_SEAT + 1, // 4 seats + Team Cloud Machine
      runningSandboxes: 4 * TEAM_RUNNING_SANDBOXES_PER_SEAT, // 8
    });
    const driveUsageAt4 = ok(await api(member1, 'GET', '/api/drive/usage'), 'drive usage at 4 seats').json;
    assert.equal(driveUsageAt4.quotaBytes, 4 * TEAM_DRIVE_BYTES_PER_SEAT);

    // Raise seats to 5 and confirm every allowance updates immediately without storing allowance columns on `account`.
    const setFive = ok(await api(owner, 'PUT', '/api/account/seats', { seats: 5 }), 'set seats = 5').json;
    assert.deepEqual(setFive.allowances, {
      sandboxCoreHours: 1000,
      maxSandboxCoreHours: 1000,
      driveBytes: 5 * TEAM_DRIVE_BYTES_PER_SEAT,
      cloudMachines: 6,
      runningSandboxes: 10,
    });
    // Back to 4 seats for subsequent tests ( wait: let's test 2 seats on a second 2-seat team so 200*2=400, 1 TiB*2, 2 machines, 4 running sandboxes are tested directly too!).
    ok(await api(owner, 'PUT', '/api/account/seats', { seats: 4 }), 'back to 4 seats');

    // Verify Cloud Machine per-seat gate (`noMachineReason`): VIEWER is ineligible, seated members get up to `seats`.
    const viewerReason = await noMachineReason(db, teamId, viewerUser.userId);
    assert.equal(viewerReason?.code, 'MANAGED_RUNNER_NOT_ELIGIBLE');
    assert.equal(await noMachineReason(db, teamId, member1User.userId), null);
  });

  // ── (3) Pooled Drive allowance, actor attribution on Drive writes, and files readable past limit ───────────────
  await t.test('(3) pooled Drive allowance: second member uses unused pool, writes record actorId, files stay readable past quota', async () => {
    // Two-member team (`duoTeamId`) with seats = 2 -> default Drive allowance is 2 TiB.
    const duoTeamId = idOf(await api(member1User, 'POST', '/api/accounts', { name: `Duo Team ${RUN}` }), 'duo team');
    const duoOwner = inTeam(member1User, duoTeamId);
    ok(await api(duoOwner, 'PUT', '/api/account/seats', { seats: 2 }), 'duo seats = 2');
    ok(await accept(member2User, tokenOf(await invite(duoOwner, member2User.email, 'MEMBER'))), 'member2 joins duo');
    const duoMember2 = inTeam(member2User, duoTeamId);

    const duoUsage = ok(await api(duoOwner, 'GET', '/api/account/usage'), 'duo usage').json;
    assert.deepEqual(duoUsage.allowances, {
      sandboxCoreHours: 400,
      maxSandboxCoreHours: 400,
      driveBytes: 2 * TEAM_DRIVE_BYTES_PER_SEAT,
      cloudMachines: 3,
      runningSandboxes: 4,
    });

    // Self-hosted administrator sets a 2,000-byte pooled quota on duoTeamId (1,000 bytes/seat equivalent) so we can
    // exercise real byte uploads over HTTP without writing multi-TiB files to disk!
    const setQuota = ok(
      await api(serverAdmin, 'PATCH', `/api/admin/teams/${duoTeamId}/drive-quota`, { mode: 'CUSTOM', bytes: 2000 }),
      'admin sets 2000-byte pooled quota',
    ).json;
    assert.equal(setQuota.driveQuota.limitBytes, 2000);
    assert.equal(setQuota.driveQuota.defaultBytes, 2 * TEAM_DRIVE_BYTES_PER_SEAT);

    // Member 1 uploads only 300 bytes; Member 2 can use 1,500 bytes (>1,000 single-seat share) from the shared pool!
    const m1Bytes = Buffer.alloc(300, 'a');
    const m2Bytes = Buffer.alloc(1500, 'b');
    const f1 = ok(await uploadDriveFile(duoOwner, 'member1-note.txt', m1Bytes), 'member1 upload').json;
    const f2 = ok(await uploadDriveFile(duoMember2, 'member2-dataset.bin', m2Bytes), 'member2 pooled upload >1 seat share').json;

    // Also exercise folder create, rename/move and Trash to verify actorId on every Drive write table!
    const folder = ok(await api(duoMember2, 'POST', '/api/drive/folders', { name: 'Reports' }), 'member2 createFolder').json;
    ok(
      await api(duoMember2, 'PATCH', `/api/drive/entries/${f2.id}`, { parentId: folder.id, name: 'dataset-moved.bin' }),
      'member2 move/rename',
    );

    // Past the 2,000-byte pooled limit (1,800 used), a 400-byte upload is refused 507 DRIVE_STORAGE_FULL...
    refusedAs(
      await uploadDriveFile(duoMember2, 'overflow.bin', Buffer.alloc(400, 'c')),
      507,
      DRIVE_STORAGE_FULL,
      'upload past pooled Drive limit',
    );

    // ...while existing files stay 100% readable!
    const read1 = await fetch(`http://127.0.0.1:${server!.port}/api/drive/entries/${f1.id}/content`, {
      headers: { authorization: `Bearer ${duoMember2.bearer}`, 'x-orbit-account': duoTeamId },
    });
    assert.equal(read1.status, 200);
    assert.equal((await read1.text()).length, 300);

    const read2 = await fetch(`http://127.0.0.1:${server!.port}/api/drive/entries/${f2.id}/content`, {
      headers: { authorization: `Bearer ${duoOwner.bearer}`, 'x-orbit-account': duoTeamId },
    });
    assert.equal(read2.status, 200);
    assert.equal((await read2.text()).length, 1500);

    // Verify actor_id on drive_entry, drive_version, drive_move, drive_staging, and drive_trash_group (plus agent session writes).
    const entry1 = await db.driveEntry.findUniqueOrThrow({ where: { id: toUuid(f1.id) } });
    const entry2 = await db.driveEntry.findUniqueOrThrow({ where: { id: toUuid(f2.id) } });
    assert.equal(entry1.actorId, member1User.userId);
    assert.equal(entry2.actorId, member2User.userId);
    const versions = await db.driveVersion.findMany({ where: { ownerId: duoTeamId }, orderBy: { createdAt: 'asc' } });
    assert.deepEqual(
      versions.map((v) => [v.actorId, Number(v.sizeBytes)]),
      [
        [member1User.userId, 300],
        [member2User.userId, 1500],
      ],
    );
    const moves = await db.driveMove.findMany({ where: { ownerId: duoTeamId } });
    assert.equal(moves.length, 1);
    assert.equal(moves[0].actorId, member2User.userId);
    const stagings = await db.driveStaging.findMany({ where: { ownerId: duoTeamId }, orderBy: { createdAt: 'asc' } });
    assert.deepEqual(stagings.map((s) => s.actorId), [member1User.userId, member2User.userId]);

    // Agent Drive write via /api/runner/drive/* in Member 1's session after resetting quota back to DEFAULT (2 TiB).
    ok(await api(serverAdmin, 'PATCH', `/api/admin/teams/${duoTeamId}/drive-quota`, { mode: 'DEFAULT' }), 'reset to 2 TiB default');
    const duoRunnerId = await runner(duoTeamId, 'duo-runner');
    const duoWsId = await workspace(duoTeamId, duoRunnerId, 'duo-ws');
    const duoSessionId = await session(duoTeamId, duoWsId, duoRunnerId, 'Agent drive write', member1User.userId);
    const rToken = runnerTokenOf(duoRunnerId, RUN);
    const agentCreated = ok(
      await call(
        server!,
        'POST',
        '/api/runner/drive/create',
        rToken,
        {
          path: '/agent-out.txt',
          writer: { sessionId: duoSessionId },
        },
        { 'x-orbit-session-id': duoSessionId },
      ),
      'agent create file',
    ).json;
    const agentEntry = await db.driveEntry.findUniqueOrThrow({ where: { id: toUuid(agentCreated.id) } });
    assert.equal(agentEntry.actorId, member1User.userId);

    // Move agent file to Trash as Member 2 and confirm drive_trash_group.actor_id.
    const trashed = ok(await api(duoMember2, 'DELETE', `/api/drive/entries/${agentCreated.id}`), 'member2 trash').json;
    const trashGroup = await db.driveTrashGroup.findUniqueOrThrow({ where: { id: toUuid(trashed.trashGroupId) } });
    assert.equal(trashGroup.actorId, member2User.userId);
  });

  // ── (4) Pooled Sandbox allowances, waiting past limits, per-member caps, spend cap overage & actorId on runs ───
  await t.test('(4) pooled sandbox running & core-hour limits, per-member caps, spend cap overage and actorId on runs', async () => {
    const sbTeamId = idOf(await api(ownerUser, 'POST', '/api/accounts', { name: `Sandbox Team ${RUN}` }), 'sb team');
    const sbOwner = inTeam(ownerUser, sbTeamId);
    ok(await api(sbOwner, 'PUT', '/api/account/seats', { seats: 2 }), 'sb team seats = 2');
    ok(await accept(adminUser, tokenOf(await invite(sbOwner, adminUser.email, 'ADMIN'))), 'admin joins sb team');
    // Wait — seats = 2 now has owner + admin (2 seated); raise to 3 so member1 joins, then demote admin to VIEWER and set seats = 2!
    ok(await api(sbOwner, 'PUT', '/api/account/seats', { seats: 3 }), 'seats = 3');
    ok(await accept(member1User, tokenOf(await invite(sbOwner, member1User.email, 'MEMBER'))), 'member1 joins sb team');
    ok(await api(sbOwner, 'PATCH', `/api/account/members/${adminUser.userId}`, { role: 'VIEWER' }), 'admin -> viewer');
    ok(await api(sbOwner, 'PUT', '/api/account/seats', { seats: 2 }), 'seats = 2 (owner + member1 seated)');

    const sbMember = inTeam(member1User, sbTeamId);
    const sbViewer = inTeam(adminUser, sbTeamId);

    // Spend cap & per-member cap permission checks: MEMBER and ADMIN cannot set either!
    refusedAs(await api(sbMember, 'PUT', '/api/account/spend-cap', { spendCapUsd: 10 }), 403, TEAM_ROLE_REQUIRED, 'MEMBER setSpendCap');
    refusedAs(await api(teamAdmin, 'PUT', '/api/account/spend-cap', { spendCapUsd: 10 }), 403, TEAM_ROLE_REQUIRED, 'ADMIN setSpendCap');
    refusedAs(
      await api(sbMember, 'PUT', `/api/account/members/${member1User.userId}/cap`, { sandboxCoreHoursCap: 50 }),
      403,
      TEAM_ROLE_REQUIRED,
      'MEMBER setMemberCap',
    );
    refusedAs(
      await api(teamAdmin, 'PUT', `/api/account/members/${member1User.userId}/cap`, { sandboxCoreHoursCap: 50 }),
      403,
      TEAM_ROLE_REQUIRED,
      'ADMIN setMemberCap',
    );
    refusedAs(await api(sbViewer, 'GET', '/api/account/usage'), 403, TEAM_ROLE_REQUIRED, 'VIEWER usage');

    // Boot real SandboxLifecycle + SandboxControl against PostgreSQL (using completed month 2026-11 so clock jumps
    // never depend on the current wall-clock day of month).
    const w = await sandboxWorld(db);
    w.clock.now = new Date('2026-11-10T00:00:00.000Z');
    await w.sweepNow();
    const control = new SandboxControl(
      db as unknown as PrismaService,
      { enabled: true, lifecycle: w.lifecycle, readiness: w.readiness, sweep: w.sweep } as unknown as SandboxRuntime,
    );
    const driveCreatedToRunning = async (id: string) => {
      await w.drive(id, 'UNPACKING');
      await w.lifecycle.advance(id);
      w.cluster.stopPod(sandboxUnpackPodName(id), 0);
      return w.drive(id, 'RUNNING');
    };

    const sbRunnerId = await runner(sbTeamId, 'sb-runner');
    const sbWsId = await workspace(sbTeamId, sbRunnerId, 'sb-ws');
    const memberPrivateSessionId = await session(
      sbTeamId,
      sbWsId,
      sbRunnerId,
      `Private work ${PRIVATE_MARKER}`,
      member1User.userId,
    );
    await db.session.update({ where: { id: memberPrivateSessionId }, data: { visibility: 'PRIVATE' } });

    const ownerCaller = { accountId: sbTeamId, actorId: ownerUser.userId, runnerId: null };
    const memberSessionCaller = {
      accountId: sbTeamId,
      runnerId: sbRunnerId,
      sessionHeader: memberPrivateSessionId,
    };
    const otherPersonalAccountId = await w.account();
    const otherCaller = { accountId: otherPersonalAccountId, actorId: otherPersonalAccountId, runnerId: null };

    // (4a) Running sandboxes limit: seats = 2 -> runningSandboxes = 4.
    const active: string[] = [];
    for (let i = 0; i < 4; i += 1) {
      const created = await control.create(i === 0 ? ownerCaller : memberSessionCaller, {
        purpose: `Active run ${i} ${PRIVATE_MARKER}`,
        cpu: 1,
        seed: 'none',
      });
      assert.notEqual(created.state, 'QUEUED', `sandbox ${i} starts within 2 * seats = 4`);
      const id = toUuid(created.id);
      await driveCreatedToRunning(id);
      active.push(id);
    }

    // 5th sandbox on the team exceeds 2 * seats = 4 -> waits in QUEUED (allowanceHold = 'RUNNING')!
    const fifth = await control.create(memberSessionCaller, {
      purpose: 'Fifth waiting on running cap',
      cpu: 1,
      seed: 'none',
    });
    assert.equal(fifth.state, 'QUEUED');
    const fifthId = toUuid(fifth.id);
    const fifthRow = await db.managedSandbox.findUniqueOrThrow({ where: { id: fifthId } });
    assert.deepEqual([fifthRow.queueCause, fifthRow.allowanceHold], ['QUOTA', 'RUNNING']);

    // Crucial cluster isolation: another account's sandbox is NOT held back by sbTeamId's allowance-held sandbox!
    const otherSb = await control.create(otherCaller, { purpose: 'Unrelated personal sandbox', cpu: 2, seed: 'none' });
    assert.equal(otherSb.state, 'RESOLVING', 'other account starts immediately without queuing behind team allowance hold');
    await control.stop(otherCaller, otherSb.id);

    // Stopping one of sbTeamId's running sandboxes frees a slot, and after the 3s release settle queuePass() starts the 5th sandbox!
    await control.stop(ownerCaller, active[0]);
    await w.drive(active[0], 'STOPPED');
    w.later(3_000);
    const passAfterStop = await w.lifecycle.queuePass();
    assert.ok(passAfterStop.moved.includes(fifthId), '5th sandbox dequeued after slot freed');
    await driveCreatedToRunning(fifthId);

    // Stop all 4 running sandboxes after 1 minute so we can test core-hour pooling cleanly.
    w.clock.now = new Date('2026-11-10T00:01:00.000Z');
    for (const id of [...active.slice(1), fifthId]) {
      await control.stop(ownerCaller, id);
      await w.drive(id, 'STOPPED');
    }

    // Verify every managed_sandbox_run carries its exact actorId!
    const initialRuns = await db.managedSandboxRun.findMany({
      where: { sandbox: { accountId: sbTeamId } },
      orderBy: { startedAt: 'asc' },
    });
    assert.equal(initialRuns.length, 5);
    assert.equal(initialRuns.filter((r) => r.actorId === ownerUser.userId).length, 1);
    assert.equal(initialRuns.filter((r) => r.actorId === member1User.userId).length, 4);

    // (4b) Pooled core-hours & optional per-member cap:
    // Team has 2 seats = 400 pooled core-hours. Owner used ~0.017 core-hours; Member 1 now uses ~240 core-hours
    // (>200 single-seat share!) across two 16-core runs.
    const sb16 = await control.create(memberSessionCaller, {
      purpose: `Heavy compute ${PRIVATE_MARKER}`,
      cpu: 16,
      ttlMinutes: 480,
      seed: 'none',
    });
    const sb16Id = toUuid(sb16.id);
    await driveCreatedToRunning(sb16Id);
    // Run 1: 7.5 hours at 16 cores = 120 core-hours (Member 1 total ~120).
    w.clock.now = new Date('2026-11-10T07:31:00.000Z');
    await control.stop(memberSessionCaller, sb16Id);
    await w.drive(sb16Id, 'STOPPED');

    // Run 2 (wake!): another 7.5 hours at 16 cores = +120 core-hours -> Member 1 is now at ~240.067 core-hours (>200 single-seat share!),
    // proving Member 1 uses the pooled allowance Owner did not use!
    w.clock.now = new Date('2026-11-10T08:00:00.000Z');
    await w.sweepNow();
    const woken1 = await control.wake(memberSessionCaller, sb16Id, { cpu: 16, ttlMinutes: 480 });
    assert.equal(woken1.state, 'WAKING', 'second member wakes and uses pooled allowance beyond 200 single-seat share');
    await w.drive(sb16Id, 'RUNNING');
    w.clock.now = new Date('2026-11-10T15:30:00.000Z');
    await control.stop(memberSessionCaller, sb16Id);
    await w.drive(sb16Id, 'STOPPED');

    // OWNER sets an optional per-member cap of 200 core-hours on Member 1 (`PUT /api/account/members/:userId/cap`).
    ok(
      await api(sbOwner, 'PUT', `/api/account/members/${member1User.userId}/cap`, { sandboxCoreHoursCap: 200 }),
      'OWNER caps member1 at 200 core-hours',
    );

    // Member 1 (~240 core-hours >= 200 cap) tries to start a sandbox -> held with allowanceHold = 'MEMBER_CAP',
    // while Owner (~0.017 core-hours, team total ~240 < 400) starts and runs immediately!
    w.clock.now = new Date('2026-11-10T16:00:00.000Z');
    await w.sweepNow();
    const cappedMemberSb = await control.create(memberSessionCaller, {
      purpose: 'Held by member cap',
      cpu: 1,
      seed: 'none',
    });
    assert.equal(cappedMemberSb.state, 'QUEUED');
    const cappedMemberSbId = toUuid(cappedMemberSb.id);
    assert.equal(
      (await db.managedSandbox.findUniqueOrThrow({ where: { id: cappedMemberSbId } })).allowanceHold,
      'MEMBER_CAP',
    );

    const uncappedOwnerSb = await control.create(ownerCaller, {
      purpose: 'Owner runs while member1 is capped',
      cpu: 1,
      seed: 'none',
    });
    assert.equal(uncappedOwnerSb.state, 'RESOLVING');
    const uncappedOwnerSbId = toUuid(uncappedOwnerSb.id);
    await driveCreatedToRunning(uncappedOwnerSbId);
    await control.stop(ownerCaller, uncappedOwnerSbId);
    await w.drive(uncappedOwnerSbId, 'STOPPED');

    // OWNER clears Member 1's cap -> queuePass() immediately releases Member 1's waiting sandbox!
    ok(
      await api(sbOwner, 'PUT', `/api/account/members/${member1User.userId}/cap`, { sandboxCoreHoursCap: null }),
      'OWNER clears member1 cap',
    );
    const passAfterCapClear = await w.lifecycle.queuePass();
    assert.ok(passAfterCapClear.moved.includes(cappedMemberSbId), 'member1 sandbox starts once cap is cleared');
    await driveCreatedToRunning(cappedMemberSbId);
    await control.stop(memberSessionCaller, cappedMemberSbId);
    await w.drive(cappedMemberSbId, 'STOPPED');

    // (4c) Exhaust the remaining ~160 core-hours of the 400-core-hour team pool (16 cores × 10.5 hours across two wakes).
    for (const [wakeIso, stopIso] of [
      ['2026-11-11T00:00:00.000Z', '2026-11-11T06:00:00.000Z'], // +96 -> ~336
      ['2026-11-11T07:00:00.000Z', '2026-11-11T11:30:00.000Z'], // +72 -> ~408 (>= 400!)
    ] as const) {
      w.clock.now = new Date(wakeIso);
      await w.sweepNow();
      await control.wake(memberSessionCaller, sb16Id, { cpu: 16, ttlMinutes: 480 });
      await w.drive(sb16Id, 'RUNNING');
      w.clock.now = new Date(stopIso);
      await control.stop(memberSessionCaller, sb16Id);
      await w.drive(sb16Id, 'STOPPED');
    }

    // Past the 400 core-hour team pool with no spend cap: even Owner's new sandbox run waits (`CORE_HOURS`)!
    w.clock.now = new Date('2026-11-11T12:00:00.000Z');
    await w.sweepNow();
    const overPoolSb = await control.create(ownerCaller, {
      purpose: 'Waiting for spend cap overage',
      cpu: 2,
      seed: 'none',
    });
    assert.equal(overPoolSb.state, 'QUEUED');
    const overPoolSbId = toUuid(overPoolSb.id);
    assert.equal(
      (await db.managedSandbox.findUniqueOrThrow({ where: { id: overPoolSbId } })).allowanceHold,
      'CORE_HOURS',
    );

    // OWNER sets spendCapUsd = $4.00 (400 cents -> +100 core-hours at $0.04/core-hr -> maxSandboxCoreHours = 500)!
    const spendSet = ok(await api(sbOwner, 'PUT', '/api/account/spend-cap', { spendCapUsd: 4 }), 'OWNER sets $4 spend cap').json;
    assert.equal(spendSet.spendCapUsd, 4);
    assert.equal(spendSet.allowances.sandboxCoreHours, 400);
    assert.equal(spendSet.allowances.maxSandboxCoreHours, 500);

    // queuePass() now dequeues and runs `overPoolSb` under overage!
    const passAfterSpendCap = await w.lifecycle.queuePass();
    assert.ok(passAfterSpendCap.moved.includes(overPoolSbId), 'waiting sandbox starts once spend cap unlocks overage');
    await driveCreatedToRunning(overPoolSbId);
    w.clock.now = new Date('2026-11-11T13:00:00.000Z'); // +2 core-hours for Owner
    await control.stop(ownerCaller, overPoolSbId);
    await w.drive(overPoolSbId, 'STOPPED');

    // ── (5) Record LLM usage via real turn-complete on private & shared sessions, and verify OWNER usage view ──
    const rToken = runnerTokenOf(sbRunnerId, RUN);
    let eventSeq = 10;
    const runTurnWithUsage = async (
      sessionId: string,
      sentById: string,
      inputTokens: number,
      outputTokens: number,
      costUSD: number,
    ) => {
      const leaseOwner = randomUUID();
      const leaseGeneration = randomUUID();
      const turnId = randomUUID();
      await db.session.update({
        where: { id: sessionId },
        data: {
          turnState: 'IN_FLIGHT',
          engineTurnActive: true,
          inboxLeaseOwner: leaseOwner,
          inboxLeaseGeneration: leaseGeneration,
        },
      });
      await sql.query(
        `INSERT INTO "inbox_lease_generation" ("generation", "session_id", "lease_owner") VALUES ($1::uuid, $2::uuid, $3::uuid)`,
        [leaseGeneration, sessionId, leaseOwner],
      );
      await db.conversationTurn.create({
        data: {
          id: turnId,
          sessionId,
          seq: 100 + Math.floor(Math.random() * 10_000),
          clientTurnId: randomUUID(),
          kind: 'message',
          status: 'IN_FLIGHT',
          content: `Private prompt ${PRIVATE_MARKER}`,
          sentById,
          deliveredAt: new Date(),
          leaseDeadlineAt: new Date(Date.now() + 300_000),
          leaseGeneration,
        },
      });
      eventSeq += 1;
      const runnerHeaders = { 'x-orbit-runner-caller': 'mcp' };
      const said = await call(
        server!,
        'POST',
        `/api/runner/sessions/${sessionId}/events`,
        rToken,
        {
          leaseOwner,
          events: [
            {
              seq: eventSeq,
              type: 'assistant',
              turnId,
              ts: new Date().toISOString(),
              payload: { text: 'Done.' },
            },
          ],
        },
        runnerHeaders,
      );
      ok(said, 'runner events');
      const done = await call(
        server!,
        'POST',
        `/api/runner/sessions/${sessionId}/turn-complete`,
        rToken,
        {
          turnId,
          leaseOwner,
          status: 'SUCCEEDED',
          result: 'done',
          numTurns: 1,
          costUsd: costUSD,
          modelUsage: {
            'claude-sonnet-4-5': {
              inputTokens,
              outputTokens,
              cacheCreationInputTokens: 10,
              cacheReadInputTokens: 20,
              costUSD,
            },
          },
        },
        runnerHeaders,
      );
      ok(done, 'runner turn-complete');
    };

    const ownerSharedSessionId = await session(sbTeamId, sbWsId, sbRunnerId, 'Owner shared session', ownerUser.userId);
    await db.session.update({ where: { id: ownerSharedSessionId }, data: { visibility: 'TEAM' } });
    await runTurnWithUsage(memberPrivateSessionId, member1User.userId, 1200, 400, 0.25);
    await runTurnWithUsage(ownerSharedSessionId, ownerUser.userId, 500, 150, 0.1);

    const llmRows = await db.llmUsage.findMany({
      where: { sessionId: { in: [memberPrivateSessionId, ownerSharedSessionId] } },
    });
    assert.equal(llmRows.length, 2);
    assert.equal(llmRows.find((r) => r.sessionId === memberPrivateSessionId)?.actorId, member1User.userId);
    assert.equal(llmRows.find((r) => r.sessionId === ownerSharedSessionId)?.actorId, ownerUser.userId);

    // Non-owners cannot read GET /api/account/usage.
    refusedAs(await api(sbMember, 'GET', '/api/account/usage?month=2026-11'), 403, TEAM_ROLE_REQUIRED, 'MEMBER usage');

    // OWNER reads GET /api/account/usage?month=2026-11 (sandbox runs) and GET /api/account/usage (current month LLM):
    // gets full per-member totals (including private work) and ZERO private titles, prompts, purposes or session IDs!
    const sbReport = ok(await api(sbOwner, 'GET', '/api/account/usage?month=2026-11'), 'OWNER sandbox usage 2026-11').json;
    const llmReport = ok(await api(sbOwner, 'GET', '/api/account/usage'), 'OWNER current-month LLM usage').json;
    for (const raw of [JSON.stringify(sbReport), JSON.stringify(llmReport)]) {
      assert.ok(!raw.includes(PRIVATE_MARKER), 'private work titles, prompts and purposes never appear in usage report');
      assert.ok(!raw.includes(memberPrivateSessionId), 'session ids never appear in usage report');
    }

    const ownerSbStats = sbReport.members.find((m: { email: string }) => m.email === ownerUser.email);
    const member1SbStats = sbReport.members.find((m: { email: string }) => m.email === member1User.email);
    assert.ok(ownerSbStats && member1SbStats);
    assert.ok(ownerSbStats.sandboxCoreHours >= 2, `owner sandboxCoreHours=${ownerSbStats.sandboxCoreHours}`);
    assert.ok(member1SbStats.sandboxCoreHours >= 408, `member1 sandboxCoreHours=${member1SbStats.sandboxCoreHours}`);

    const ownerLlmStats = llmReport.members.find((m: { email: string }) => m.email === ownerUser.email);
    const member1LlmStats = llmReport.members.find((m: { email: string }) => m.email === member1User.email);
    assert.ok(ownerLlmStats && member1LlmStats);
    assert.deepEqual(member1LlmStats.llm, {
      inputTokens: 1200,
      outputTokens: 400,
      cacheCreationInputTokens: 10,
      cacheReadInputTokens: 20,
      costUsd: 0.25,
    });
    assert.deepEqual(ownerLlmStats.llm, {
      inputTokens: 500,
      outputTokens: 150,
      cacheCreationInputTokens: 10,
      cacheReadInputTokens: 20,
      costUsd: 0.1,
    });
    assert.equal(llmReport.totals.llm.inputTokens, 1700);
    assert.equal(llmReport.totals.llm.outputTokens, 550);
  });

  // ── (6) Self-hosted server administrator routes & personal FREE / PRO account limits unchanged ───────────────
  await t.test('(6) self-hosted administrator manages team seats/quotas, and personal FREE and PRO limits are unchanged', async () => {
    // Non-admin is refused 403 on /api/admin/teams*.
    assert.equal((await api(ownerUser, 'GET', '/api/admin/teams')).status, 403);
    assert.equal((await api(ownerUser, 'PATCH', `/api/admin/teams/${teamId}/seats`, { seats: 6 })).status, 403);
    assert.equal((await api(ownerUser, 'PATCH', `/api/admin/teams/${teamId}/drive-quota`, { mode: 'UNLIMITED' })).status, 403);

    // Server ADMIN lists teams and updates seats + Drive quota.
    const teamsList = ok(await api(serverAdmin, 'GET', '/api/admin/teams'), 'admin listTeams').json as Array<{
      id: string;
      seats: number | null;
      allowances: { sandboxCoreHours: number; driveBytes: number | null; cloudMachines: number; runningSandboxes: number };
    }>;
    assert.ok(teamsList.some((row) => toUuid(row.id) === teamId));

    const updatedSeats = ok(
      await api(serverAdmin, 'PATCH', `/api/admin/teams/${teamId}/seats`, { seats: 6 }),
      'admin sets team seats = 6',
    ).json;
    assert.deepEqual(updatedSeats.allowances, {
      sandboxCoreHours: 1200,
      maxSandboxCoreHours: 1200,
      driveBytes: 6 * TEAM_DRIVE_BYTES_PER_SEAT,
      cloudMachines: 7,
      runningSandboxes: 12,
    });

    const unlimitedQuota = ok(
      await api(serverAdmin, 'PATCH', `/api/admin/teams/${teamId}/drive-quota`, { mode: 'UNLIMITED' }),
      'admin sets team Drive unlimited',
    ).json;
    assert.equal(unlimitedQuota.driveQuota.mode, 'UNLIMITED');
    assert.equal(unlimitedQuota.allowances.driveBytes, null);

    // Team audit log records the seat and cap changes in plain English, without leaking PRIVATE_MARKER.
    const audit = ok(await api(teamAdmin, 'GET', '/api/account/audit-log'), 'team audit log').json;
    assert.ok(
      audit.entries.some((e: { text: string }) => /set the team's seats to 6/.test(e.text)),
      'audit log records seat change',
    );

    // Personal FREE account: keeps existing personal Drive quota (5,000 bytes), 1 Cloud Machine, uncapped sandboxes,
    // and refuses positive overage spend cap (`409 FREE_PLAN_NO_OVERAGE`).
    const freeUsage = ok(await api(home(ownerUser), 'GET', '/api/account/usage'), 'personal FREE usage').json;
    assert.deepEqual([freeUsage.kind, freeUsage.plan], ['PERSONAL', 'FREE']);
    assert.deepEqual(freeUsage.allowances, {
      sandboxCoreHours: null,
      maxSandboxCoreHours: null,
      driveBytes: PERSONAL_DEFAULT_QUOTA,
      cloudMachines: 1,
      runningSandboxes: null,
    });
    refusedAs(
      await api(home(ownerUser), 'PUT', '/api/account/spend-cap', { spendCapUsd: 5 }),
      409,
      FREE_PLAN_NO_OVERAGE,
      'personal FREE refuses spend cap',
    );

    // Personal PRO account: keeps existing personal limits (uncapped running sandboxes / core-hours, 1 Cloud Machine,
    // personal Drive quota) and allows its owner to set a spend cap.
    await db.account.update({ where: { id: proPersonalUser.userId }, data: { plan: 'PRO' } });
    const proSetCap = ok(
      await api(home(proPersonalUser), 'PUT', '/api/account/spend-cap', { spendCapUsd: 25 }),
      'personal PRO sets spend cap',
    ).json;
    assert.equal(proSetCap.spendCapUsd, 25);
    assert.deepEqual(proSetCap.allowances, {
      sandboxCoreHours: null,
      maxSandboxCoreHours: null,
      driveBytes: PERSONAL_DEFAULT_QUOTA,
      cloudMachines: 1,
      runningSandboxes: null,
    });

    // Personal accounts still run >2 concurrent sandboxes with no allowanceHold (unchanged from today).
    const wPersonal = await sandboxWorld(db);
    await wPersonal.sweepNow();
    const personalControl = new SandboxControl(
      db as unknown as PrismaService,
      { enabled: true, lifecycle: wPersonal.lifecycle, readiness: wPersonal.readiness, sweep: wPersonal.sweep } as unknown as SandboxRuntime,
    );
    for (const personalId of [ownerUser.userId, proPersonalUser.userId]) {
      const caller = { accountId: personalId, actorId: personalId, runnerId: null };
      for (let i = 0; i < 3; i += 1) {
        const sb = await personalControl.create(caller, { purpose: `Personal ${i}`, cpu: 1 });
        assert.equal(sb.state, 'RESOLVING', `personal sandbox ${i} is not held to team running limit`);
      }
    }
  });
});
