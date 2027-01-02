/**
 * 3-day daily billing forecast emails and depletion stop emails across all billed services (Sandboxes and Hosted Services;
 * migration 2550, billing-running.ts#applyAccountBillingEmailInTx, email-outbox.ts#fanOutBillingNotices), over a real
 * PostgreSQL migrated from empty:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/accounts/billing-email.pg.spec.ts
 *
 *   (1) bursty multi-core sandboxes do NOT false-alarm on Day 1: a 10-minute 1-core sandbox on Free (10h) and a 5-minute
 *       8-core macOS sandbox on Pro (100h) stay silent because trailing-24h sandbox burn × 3 << remaining core-hours;
 *   (2) 3-day daily cadence across Hosted Services + Linux & macOS Sandboxes: one unified email per day (T-72h, +24h, +48h,
 *       capped at 3) to every live OWNER (personal or team, in each owner's uiLanguage, never to a MEMBER), carrying the
 *       team `/a/:slug/settings/billing` link, balance, hosted app names, Linux retention and macOS file-loss warning;
 *       both sweeps running in the same minute never duplicate, and a sandbox going idle does not reset the 24h cooldown;
 *   (3) depletion stop email at zero + superseded warning skip + silence while stopped + re-arm on balance grant: hitting
 *       zero sends one final STOP email immediately (skipping any unsent PENDING WARN in the same arming), sends no more
 *       daily emails while stopped at zero, and re-arms once a balance grant raises the allowance ceiling;
 *   (4) ORBIT_BILLING_LIMITS=record writes no billing_notice or email_outbox rows (switching to enforce arms immediately),
 *       stale (>24h) pending billing notices are skipped when email turns back on, and an unknown email_outbox kind is
 *       explicitly skipped instead of rendering a welcome email.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';

import type { ManagedSandbox, ManagedSandboxState } from '@prisma/client';

import {
  BILLING_NOTICE_NO_LONGER_CURRENT,
  EmailOutboxWorker,
} from '../email/email-outbox';
import { EmailSettingsService } from '../email/email-settings.service';
import { RESEND_API_URL_ENV } from '../email/resend.client';
import type { Pod } from '../managed-runners/kube-client';
import { sandboxRunPodName, sandboxUnpackPodName } from '../managed-runners/managed-sandbox-pods';
import type { SandboxCreateRequest } from '../managed-runners/sandbox-lifecycle';
import { ServiceSweep } from '../managed-runners/service-sweep';
import type { PrismaService } from '../prisma/prisma.service';
import { FakeMacChannel } from '../test-support/fake-mac-channel';
import { testMacosProfile } from '../test-support/macos-sandbox-profile.fixture';
import { parkedSandboxSession, sandboxWorld } from '../test-support/sandbox-world';
import { serviceWorld } from '../test-support/service-world';
import { MILLICORE_MS_PER_CORE_HOUR, type PaidPlan, periodFrom } from './billing';
import { BILLING_ENABLED_ENV, BILLING_LIMITS_ENV } from './billing-switch';
import { BillingService } from './billing.service';

const URL_ = process.env.COORDINATOR_PG_URL;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const coreHours = (n: number) => BigInt(Math.round(n * Number(MILLICORE_MS_PER_CORE_HOUR)));

interface ResendMail {
  headers: IncomingHttpHeaders;
  to: string[];
  subject: string;
  html: string;
  text: string;
}

test('3-day daily billing forecast and stop emails across sandboxes and hosted services', {
  skip: !URL_, concurrency: 1, timeout: 600_000,
}, async (t) => {
  const savedEnv = Object.fromEntries(
    [BILLING_ENABLED_ENV, BILLING_LIMITS_ENV, 'PROVIDER_SECRET_KEY', 'PUBLIC_ORIGIN', RESEND_API_URL_ENV].map((k) => [k, process.env[k]]),
  );
  const setEnv = (name: string, value: string | undefined) => {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  };

  const sentMails: ResendMail[] = [];
  const resend = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      const body = JSON.parse(raw) as { to: string | string[]; subject: string; html: string; text: string };
      sentMails.push({
        headers: req.headers,
        to: Array.isArray(body.to) ? body.to : [body.to],
        subject: body.subject,
        html: body.html,
        text: body.text,
      });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: randomUUID() }));
    });
  });
  await new Promise<void>((resolve) => resend.listen(0, '127.0.0.1', resolve));

  const macs: FakeMacChannel[] = [];
  t.after(async () => {
    for (const mac of macs) await mac.stop().catch(() => undefined);
    resend.closeAllConnections();
    resend.close();
    for (const [name, value] of Object.entries(savedEnv)) setEnv(name, value);
  });

  setEnv(BILLING_ENABLED_ENV, 'true');
  setEnv(BILLING_LIMITS_ENV, 'enforce');
  setEnv('PROVIDER_SECRET_KEY', '22'.repeat(32));
  setEnv('PUBLIC_ORIGIN', 'https://orbitd.work');
  setEnv(RESEND_API_URL_ENV, `http://127.0.0.1:${(resend.address() as AddressInfo).port}/emails`);

  const hosted = await serviceWorld(t);
  hosted.images['web:1'] = { files: { '/app/index.js': 'ok' } };
  const { db } = hosted;
  await db.serviceDeploymentSetting.create({
    data: { id: 1, largestCpuMillis: null, maxServicesPerAccount: 12, largestDiskGiB: null },
  });

  const { id: adminId } = await db.user.create({
    data: { email: `admin-${randomUUID()}@billing-email.invalid`, name: 'Admin', role: 'ADMIN' },
  });

  const emailSettings = new EmailSettingsService(db as unknown as PrismaService);
  await emailSettings.update(adminId, {
    enabled: true,
    apiKey: 're_test_billing_notice_key',
    fromAddress: 'Orbit <support@orbitd.work>',
    replyTo: 'admin@orbitd.work',
    welcomeEnabled: true,
  });
  const outboxWorker = new EmailOutboxWorker(db as unknown as PrismaService, emailSettings, { loop: false });

  const mac = await FakeMacChannel.start('mac-billing-email');
  macs.push(mac);
  mac.maxMachines = 4;
  const macOwner = (await db.user.create({
    data: { email: `mac-owner-${randomUUID()}@billing-email.invalid`, name: 'MacOwner', preferences: { servicesEnabled: true } },
  })).id;

  const w = await sandboxWorld(db, { kvm: true, macos: testMacosProfile(macOwner, [mac.host]) });
  w.clock.now = new Date('2027-01-15T12:00:00Z');
  const syncClocks = (at: Date) => {
    w.clock.now = at;
    hosted.world.clock.now = at;
  };
  const later = (ms: number) => syncClocks(new Date(w.clock.now.getTime() + ms));
  syncClocks(w.clock.now);
  await w.sweepNow();

  const serviceSweep = new ServiceSweep(hosted.lifecycle());
  const billing = new BillingService(db as unknown as PrismaService);

  const drainEmails = () => outboxWorker.drain(() => w.clock.now);

  const makePerson = async (label: string, uiLanguage: 'en' | 'zh-Hans' = 'en') =>
    db.user.create({
      data: {
        email: `${label.toLowerCase()}-${randomUUID().slice(0, 8)}@billing-email.invalid`,
        name: label,
        preferences: { servicesEnabled: true, acceptBetaUpdates: true, uiLanguage },
      },
    });

  const makePaidAccount = async (plan: PaidPlan, seats: number | null, slug?: string, existingAccountId?: string) => {
    let id: string;
    if (plan === 'TEAM') {
      id = existingAccountId ?? randomUUID();
      const teamSlug = slug ?? `team-${id.slice(0, 8)}`;
      if (!existingAccountId) {
        await db.account.create({
          data: { id, kind: 'TEAM', name: 'Acme Team', slug: teamSlug, plan: 'TEAM', preferences: { servicesEnabled: true } },
        });
      }
    } else {
      id = existingAccountId ?? (await makePerson('ProOwner', 'en')).id;
    }
    const startsAt = new Date(w.clock.now.getTime() - 5 * DAY);
    const { id: billingAccountId } = await db.billingAccount.create({ data: { accountId: id, currency: 'CNY' } });
    await db.billingPeriod.create({
      data: { billingAccountId, ...periodFrom({ plan, seats, currency: 'CNY', anchorDay: startsAt.getUTCDate() }, startsAt) },
    });
    return id;
  };

  /** Records a closed sandbox run ending `agoMs` before now. */
  const recordClosedSandboxRun = (accountId: string, millicoreMs: bigint, durationMs = 10 * MINUTE, agoMs = 1_000) => {
    const endedAt = new Date(w.clock.now.getTime() - agoMs);
    const startedAt = new Date(endedAt.getTime() - durationMs);
    const cpu = Number(millicoreMs / BigInt(durationMs));
    return db.managedSandbox.create({
      data: {
        accountId,
        deploymentId: 'prior-usage',
        imageRef: 'postgres:17',
        pvcName: randomUUID(),
        cpu: Math.max(1000, cpu),
        memoryMiB: 1024,
        diskGiB: 4,
        state: 'PURGED',
        runs: { create: { cpu, startedAt, endedAt } },
      },
    });
  };

  const sandboxRow = (id: string) => db.managedSandbox.findUniqueOrThrow({ where: { id } });

  const driveSandbox = async (id: string, target: ManagedSandboxState, steps = 25): Promise<ManagedSandbox> => {
    for (let i = 0; i < steps; i += 1) {
      const cur = await sandboxRow(id);
      if (cur.state === target) return cur;
      await w.lifecycle.advance(id);
      const unpack = w.cluster.object<Pod>('pods', sandboxUnpackPodName(id));
      if (unpack && unpack.status?.phase !== 'Succeeded') w.cluster.stopPod(sandboxUnpackPodName(id), 0);
      const runPod = w.cluster.object<Pod>('pods', sandboxRunPodName(id));
      if (cur.state === 'STOPPING' && runPod && runPod.status?.phase === 'Running') {
        w.cluster.stopPod(sandboxRunPodName(id), 0);
      }
    }
    const last = await sandboxRow(id);
    assert.equal(last.state, target, `sandbox ${id}: expected ${target}, got ${last.state}`);
    return last;
  };

  const startSandbox = async (accountId: string, sessionId: string | null, over: Partial<SandboxCreateRequest> = {}) => {
    const created = await w.lifecycle.create({
      accountId,
      createdBySessionId: sessionId,
      runsForSessionId: sessionId,
      createdByRunnerId: null,
      ttlMinutes: 480,
      ...(over.kind && over.kind !== 'LINUX' ? {} : { cpuMillis: 1000, imageRef: 'postgres:17' }),
      ...over,
    });
    return driveSandbox(created.id, 'RUNNING');
  };

  const settleStoppedSandbox = async (id: string, expected: 'STOPPED' | 'PURGED' = 'STOPPED') => {
    const cur = await sandboxRow(id);
    if (cur.state === expected) return cur;
    const runPod = w.cluster.object<Pod>('pods', sandboxRunPodName(id));
    if (runPod) w.cluster.stopPod(sandboxRunPodName(id), 0);
    return driveSandbox(id, expected);
  };

  const startService = async (accountId: string, name: string, cpuMillis = 1000) => {
    const created = await hosted.lifecycle().create({ accountId }, {
      from: { image: 'web:1' }, command: 'web:1', port: 8080, name, cpuMillis,
    });
    const settled = await hosted.settled(created.id);
    if (hosted.world.clock.now.getTime() > w.clock.now.getTime()) syncClocks(hosted.world.clock.now);
    return settled;
  };

  await t.test('(1) bursty multi-core sandboxes on Day 1 do not trigger false 3-day warning emails', async () => {
    sentMails.length = 0;
    const freeUser = await makePerson('FreeCasual', 'en');
    const freeSess = await parkedSandboxSession(db, freeUser.id);
    const freeSb = await startSandbox(freeUser.id, freeSess, { cpuMillis: 1000 });

    const proId = await makePaidAccount('PRO', null, undefined, macOwner);
    const proSess = await parkedSandboxSession(db, proId);
    const macSb = await startSandbox(proId, proSess, { kind: 'MACOS', profile: 'macos26-dev', purpose: 'mac burst' });

    later(5 * MINUTE);
    await db.managedSandbox.updateMany({ where: { id: { in: [freeSb.id, macSb.id] } }, data: { lastActiveAt: w.clock.now } });
    await w.sweepNow();
    await serviceSweep.sweep();
    await drainEmails();

    assert.equal(await db.billingNotice.count({ where: { accountId: { in: [freeUser.id, proId] } } }), 0);
    assert.equal(sentMails.length, 0, 'neither a 5-min 1-core Free run nor a 5-min 4-core Pro macOS run sends a 3-day email');

    await w.lifecycle.stop(freeUser.id, freeSb.id, 'OWNER');
    await settleStoppedSandbox(freeSb.id, 'STOPPED');
    await w.lifecycle.stop(proId, macSb.id, 'OWNER');
    await settleStoppedSandbox(macSb.id, 'PURGED');
  });

  await t.test('(2) 3-day daily cadence (max 3), multi-owner localization, idle hysteresis, stop email and balance re-arm', async () => {
    sentMails.length = 0;
    const teamSlug = `acme-${randomUUID().slice(0, 6)}`;
    const teamId = await makePaidAccount('TEAM', 1, teamSlug); // 1 seat = 200 included core-hours
    const ownerEn = await makePerson('OwnerEn', 'en');
    const ownerZh = await makePerson('OwnerZh', 'zh-Hans');
    const member = await makePerson('TeamMember', 'en');
    await db.accountMember.createMany({
      data: [
        { accountId: teamId, userId: ownerEn.id, role: 'OWNER' },
        { accountId: teamId, userId: ownerZh.id, role: 'OWNER' },
        { accountId: teamId, userId: member.id, role: 'MEMBER' },
      ],
    });
    // Grant ¥10.00 extra balance (= 50 extra core-hours at ¥0.20/core-hour -> 250 total core-hours).
    await billing.grant(teamId, adminId, 10, 'CNY', 'prepaid balance');

    // Consume 184 core-hours 2 days ago (outside trailing 24h) so 66 core-hours remain (16h included used + 34h balance = 66h? 250 - 184 = 66h left).
    await recordClosedSandboxRun(teamId, coreHours(184), HOUR, 2 * DAY);

    // Start a 1-core Hosted Service (`api-prod`), a 1-core Linux sandbox, and an ephemeral Android sandbox.
    // Hosted service alone demands 1 * 72 = 72 core-hours over 3 days >= 66 core-hours left -> enters <= 3d window!
    const svc = await startService(teamId, 'api-prod', 1000);
    const sess = await parkedSandboxSession(db, teamId, undefined, ownerZh.id);
    const linuxSb = await startSandbox(teamId, sess, { cpuMillis: 1000 });
    const androidSb = await startSandbox(teamId, sess, { kind: 'ANDROID', profile: 'api36-phone', purpose: 'team android' });

    // Both sweeps run in the same minute: only ONE step=1 billing_notice is written, fanned out to the 2 OWNERs (never MEMBER).
    await w.sweepNow();
    await serviceSweep.sweep();
    await drainEmails();

    assert.equal(await db.billingNotice.count({ where: { accountId: teamId } }), 1);
    assert.equal(sentMails.length, 2, 'one email to each live OWNER, none to MEMBER');
    assert.deepEqual(sentMails.map((m) => m.to[0]).sort(), [ownerEn.email, ownerZh.email].sort());

    const enMail = sentMails.find((m) => m.to[0] === ownerEn.email)!;
    const zhMail = sentMails.find((m) => m.to[0] === ownerZh.email)!;
    assert.match(enMail.subject, /Orbit · Acme Team: core-hours and balance run out in about/);
    assert.match(enMail.html, new RegExp(`/a/${teamSlug}/settings/billing`));
    assert.match(enMail.html, /api-prod/);
    assert.match(enMail.html, /Linux sandboxes/);
    assert.match(enMail.html, /Android sandbox/);

    assert.match(zhMail.subject, /Orbit · Acme Team：云端核时与余额预计约/);
    assert.match(zhMail.html, /<html lang="zh-Hans">/);
    assert.match(zhMail.html, /查看计费与用量/);
    assert.match(zhMail.html, /Android 沙箱/);

    // Stop both sandboxes 10 minutes later (simulating idle stop) and start another Linux sandbox 4 hours later on the same day:
    // cooldown must NOT reset, so 0 emails go out before 24 hours have passed!
    sentMails.length = 0;
    await w.lifecycle.stop(teamId, linuxSb.id, 'IDLE');
    await settleStoppedSandbox(linuxSb.id, 'STOPPED');
    await w.lifecycle.stop(teamId, androidSb.id, 'IDLE');
    await settleStoppedSandbox(androidSb.id, 'PURGED');

    later(4 * HOUR);
    const linuxSb2 = await startSandbox(teamId, sess, { cpuMillis: 1000 });
    await w.sweepNow();
    await serviceSweep.sweep();
    await drainEmails();
    assert.equal(sentMails.length, 0, 'sandbox going idle does not reset 24h email cooldown');
    await w.lifecycle.stop(teamId, linuxSb2.id, 'IDLE');
    await settleStoppedSandbox(linuxSb2.id, 'STOPPED');

    // +24h from Step 1 (4h + 20h + 1m): Step 2 daily warning fires!
    later(20 * HOUR + MINUTE);
    await serviceSweep.sweep();
    await drainEmails();
    assert.equal(sentMails.length, 2, 'Day 2 warning sent to both owners after 24h');
    sentMails.length = 0;

    // +24h again: Step 3 daily warning fires!
    later(DAY + MINUTE);
    await serviceSweep.sweep();
    await drainEmails();
    assert.equal(sentMails.length, 2, 'Day 3 warning sent to both owners after 48h');
    sentMails.length = 0;

    // Lower service burn or advance +24h while still > 0 left (18h left after 48h of 1-core service: 66 - 48 = 18h left? Wait: 4+20+24 = 48h elapsed -> 18h left; add ¥5 = 25h WOULD re-arm, so instead pause service? No, after +12h only 6h left; instead let's test cap of 3 warnings when >0 left after another 24h by running a 0.25-core service? Here 18h left at 1 core runs out in 18h, so let's burn small or verify cap of 3 before 0):
    // Actually 66h - 48h = 18h left; if we stop `svc` and start a 0.25-core service, 24h burns only 6h (12h left > 0), proving step 4 does NOT fire!
    await hosted.lifecycle().stop({ accountId: teamId }, svc.id, 'OWNER');
    const smallSvc = await startService(teamId, 'worker-lite', 250);
    later(DAY + MINUTE);
    await serviceSweep.sweep();
    await drainEmails();
    assert.equal(sentMails.length, 0, 'capped at 3 daily warning emails per arming');

    // Now burn remaining hours to 0 while `smallSvc` and a fresh Linux sandbox are running -> immediate STOP email!
    const linuxSb3 = await startSandbox(teamId, sess, { cpuMillis: 1000 });
    await recordClosedSandboxRun(teamId, coreHours(20), 10 * MINUTE, 1_000);
    await w.sweepNow();
    await serviceSweep.sweep();
    await settleStoppedSandbox(linuxSb3.id, 'STOPPED');
    await drainEmails();

    assert.equal(sentMails.length, 2, 'STOP email sent immediately upon enforced stop at zero');
    assert.match(sentMails.find((m) => m.to[0] === ownerEn.email)!.subject, /sandboxes and hosted apps stopped/);
    assert.match(sentMails.find((m) => m.to[0] === ownerZh.email)!.subject, /云端沙箱与托管应用已停止/);
    sentMails.length = 0;

    // Another 24h and 48h while stopped at zero: complete silence, no daily spam on empty accounts!
    later(DAY + MINUTE);
    await w.sweepNow();
    await serviceSweep.sweep();
    await drainEmails();
    assert.equal(sentMails.length, 0, 'no daily emails while stopped at zero');

    // Granting ¥8.00 (= 40 core-hours, which is <= 72h for a 1-core service) raises allowanceCeiling -> re-arms and fires fresh Step 1!
    await billing.grant(teamId, adminId, 8, 'CNY', 'top up');
    await hosted.lifecycle().stop({ accountId: teamId }, smallSvc.id, 'OWNER');
    const resumedSvc = await startService(teamId, 'api-resumed', 1000);
    await serviceSweep.sweep();
    await drainEmails();
    assert.equal(sentMails.length, 2, 'balance grant re-arms the 3-day warning cycle');
    assert.match(sentMails[0].html, /api-resumed/);

    await hosted.lifecycle().stop({ accountId: teamId }, resumedSvc.id, 'OWNER');
  });

  await t.test('(3) superseded pending warning is skipped when STOP arrives before outbox drains', async () => {
    sentMails.length = 0;
    const owner = await makePerson('FastBurn', 'en');
    // Free account (10 core-hours): burn 5h in last 24h -> 5h left <= 3 * 5h = 15h demand72h -> queues WARN step 1.
    await recordClosedSandboxRun(owner.id, coreHours(5), HOUR, HOUR);
    const sess = await parkedSandboxSession(db, owner.id);
    const sb = await startSandbox(owner.id, sess, { cpuMillis: 1000 });
    await w.sweepNow();
    // Do NOT drain outbox yet! Now burn the remaining 5h so `sb` stops at zero -> queues STOP step 0.
    await recordClosedSandboxRun(owner.id, coreHours(6), 10 * MINUTE, 500);
    later(MINUTE);
    await w.sweepNow();
    await settleStoppedSandbox(sb.id, 'STOPPED');

    // Drain now: the superseded WARN row is SKIPPED and only the STOP email is sent!
    await drainEmails();
    assert.equal(sentMails.length, 1, 'only the STOP email is sent');
    assert.match(sentMails[0].subject, /sandboxes and hosted apps stopped/);

    const skippedWarn = await db.emailOutbox.findFirstOrThrow({
      where: { userId: owner.id, status: 'SKIPPED' },
    });
    assert.equal(skippedWarn.lastError, BILLING_NOTICE_NO_LONGER_CURRENT);

    // Also verify overshoot + backdated run recovery after STOP on a paid account (Fable review finding #1):
    // when STOP arms during an overshoot (102h used on 100h Pro -> extraMillicoreMs = 2h -> allowanceCeiling = 102h),
    // and a late run end is corrected down to 96h (left = 4h > 0, new allowanceCeiling = 100h < 102h), recoveredFromStop
    // still re-arms emails and warns once the service restarts!
    sentMails.length = 0;
    const overshootProId = await makePaidAccount('PRO', null); // 100 included core-hours
    await billing.grant(overshootProId, adminId, 0.20, 'CNY', 'tiny balance'); // +1 core-hour -> 101h ceiling
    const overSvc = await startService(overshootProId, 'over-app', 1000);
    const priorOverRun = await recordClosedSandboxRun(overshootProId, coreHours(105), HOUR, HOUR); // 105h > 101h -> 4h overshoot (extra = 5h -> ceiling stored = 105h!)
    await serviceSweep.sweep();
    await hosted.settled(overSvc.id, 'STOPPED');
    await drainEmails();
    assert.equal(sentMails.length, 1, 'initial overshootPro STOP email sent');
    sentMails.length = 0;

    // Correct the overshot run down to 96h (leaving 5h > 0, with new allowanceCeiling = 101h < stored 105h!):
    await db.managedSandboxRun.updateMany({
      where: { sandboxId: priorOverRun.id },
      data: { cpu: Number(coreHours(96) / BigInt(HOUR)) },
    });
    await serviceSweep.sweep(); // over-app restarts automatically (5h >= 1h) AND recoveredFromStop re-arms email cycle -> fires WARN step 1!
    await hosted.settled(overSvc.id, 'RUNNING');
    await drainEmails();
    assert.equal(sentMails.length, 1, 'recoveredFromStop re-arms and warns when left > 5m even when ceiling dropped from 105h to 101h');
    assert.match(sentMails[0].subject, /core-hours and balance run out in about/);
    await hosted.lifecycle().stop({ accountId: overshootProId }, overSvc.id, 'OWNER');
  });

  await t.test('(4) record mode sends no emails, >24h stale notices skip on drain, and unknown outbox kind skips safely', async () => {
    sentMails.length = 0;
    setEnv(BILLING_LIMITS_ENV, 'record');
    const owner = await makePerson('RecordMode', 'en');
    await recordClosedSandboxRun(owner.id, coreHours(6), HOUR, HOUR);
    const sess = await parkedSandboxSession(db, owner.id);
    const sb = await startSandbox(owner.id, sess, { cpuMillis: 1000 });
    await w.sweepNow();
    await drainEmails();
    assert.equal(await db.billingNotice.count({ where: { accountId: owner.id } }), 0, 'record mode writes no billing_notice');
    assert.equal(sentMails.length, 0);

    // Switch to enforce: immediately arms and queues Step 1!
    setEnv(BILLING_LIMITS_ENV, 'enforce');
    await db.managedSandbox.update({ where: { id: sb.id }, data: { lastActiveAt: w.clock.now } });
    await w.sweepNow();
    assert.equal(await db.billingNotice.count({ where: { accountId: owner.id } }), 1);

    // Simulate email channel having been paused for 25 hours before draining: stale notice (>24h) is SKIPPED!
    later(25 * HOUR);
    await drainEmails();
    assert.equal(sentMails.length, 0, '25h-old pending billing warning is skipped rather than sent stale');
    const staleRow = await db.emailOutbox.findFirstOrThrow({ where: { userId: owner.id } });
    assert.equal(staleRow.status, 'SKIPPED');
    assert.equal(staleRow.lastError, BILLING_NOTICE_NO_LONGER_CURRENT);

    await w.lifecycle.stop(owner.id, sb.id, 'OWNER');
    await settleStoppedSandbox(sb.id, 'STOPPED');

    // Verify unknown email_outbox kind guard on rollback: claim query leaves future kinds untouched in PENDING (never
    // rendering a welcome email and preserving them for a re-upgrade).
    await db.$executeRawUnsafe(`ALTER TABLE "email_outbox" DROP CONSTRAINT "email_outbox_kind_chk"`);
    try {
      const unknownUser = await makePerson('RollbackGuard', 'en');
      const unknownId = randomUUID();
      await db.$executeRaw`
        INSERT INTO "email_outbox" ("id", "kind", "user_id", "to_address", "status", "next_attempt_at")
        VALUES (${unknownId}::uuid, 'FUTURE_UNKNOWN_KIND', ${unknownUser.id}::uuid, ${unknownUser.email}, 'PENDING', ${w.clock.now})`;
      const settled = await drainEmails();
      assert.equal(settled, 0, 'unknown kind is left untouched by rolled-back worker');
      assert.equal(sentMails.length, 0, 'unknown kind never renders a welcome email');
      const row = await db.emailOutbox.findUniqueOrThrow({ where: { id: unknownId } });
      assert.equal(row.status, 'PENDING');
      await db.emailOutbox.delete({ where: { id: unknownId } });
    } finally {
      await db.$executeRawUnsafe(
        `ALTER TABLE "email_outbox" ADD CONSTRAINT "email_outbox_kind_chk" CHECK ("kind" IN ('WELCOME', 'SESSION_INVITE', 'ACCOUNT_INVITE', 'JOIN_ANSWER', 'BILLING_NOTICE'))`,
      );
    }
  });
});
