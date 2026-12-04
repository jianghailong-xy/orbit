/**
 * The notifications of the adaptive tiers (docs/model-tier-adaptive-design.md §7.5): the five texts word for word, each
 * sent once to every enabled admin's device per event, through the real PushService.notifyOwner with only Apple's
 * round-trip replaced. That the recipients are read right from PostgreSQL is model-tier-notices.pg.spec.ts.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ConfigService } from '@nestjs/config';

import { PushService } from '../push/push.service';
import { type ModelTierNotice, ModelTierNotices, modelTierNoticeText } from './model-tier-notices';

/** §7.5's table, one notice for each row of it. */
const CASES: Array<{ notice: ModelTierNotice; title: string; message: string }> = [
  {
    notice: { kind: 'PROMOTE', rowName: 'DeepSeek V4.1 Flash', tier: 'L', evidence: { rowRuns: 32, rowPasses: 27, barRuns: 120, barPasses: 96 } },
    title: 'DeepSeek V4.1 Flash now also serves tier L',
    message: 'In its tier trial, 27 of 32 tier L tasks passed first time (84 %), against 80 % for the other models on the same kind of task (96 of 120). Undo or lock it in Admin → Model tiers.',
  },
  {
    notice: {
      kind: 'DEMOTE', rowName: 'Kimi K3', tier: 'XL', tiersBefore: { S: 'low', M: 'high', L: 'high', XL: 'max' }, tiersAfter: { L: 'high', S: 'low', M: 'high' },
      evidence: { rowRuns: 16, rowPasses: 8, barRuns: 110, barPasses: 90 },
    },
    title: 'Kimi K3 no longer serves tier XL',
    message: '8 of 16 first runs at tier XL passed (50 %), against 82 % for the other tier XL models (90 of 110). It still serves S, M and L. Undo or lock it in Admin → Model tiers.',
  },
  {
    notice: { kind: 'BENCH', rowName: 'Claude Haiku 5.5', tier: 'S', evidence: { rowRuns: 21, rowPasses: 6, barRuns: 300, barPasses: 250 } },
    title: 'Claude Haiku 5.5 is no longer routed automatically',
    message: 'At tier S, its only tier, 6 of 21 first runs passed (29 %), against 83 % for the other tier S models (250 of 300). It can still be chosen by name. Put it back in Admin → Model tiers.',
  },
  {
    notice: {
      kind: 'SKIPPED_ENGINES_DISAGREE', rowName: 'DeepSeek V4.1 Flash', tier: 'M',
      evidence: { engines: [{ engine: 'opencode', runs: 14, passes: 4 }, { engine: 'claude', runs: 36, passes: 31 }] },
    },
    title: 'DeepSeek V4.1 Flash was not moved: its results differ by engine',
    message: 'At tier M, 4 of 14 first runs passed on opencode and 31 of 36 on claude. Lock the row, or change which engines its provider runs on.',
  },
  {
    notice: {
      kind: 'SHOWN_WORSE', rowName: 'Gemini 4 Carbon', tier: 'L', tiersAfter: { L: 'high', XL: 'max' },
      evidence: { rowRuns: 16, rowPasses: 7, barRuns: 480, barPasses: 400, presumedTiers: ['XL'] },
    },
    title: 'Gemini 4 Carbon is below the other tier L models',
    message: '7 of 16 first runs at tier L passed (44 %), against 83 % for the other tier L models (400 of 480). It keeps tiers L and XL: only a model\'s top tier is changed automatically, and tier XL has too few runs to judge it there. It now ranks last at both and gets no more exploration runs at L. Change its tiers or lock it in Admin → Model tiers.',
  },
];

/** Two admins (one with two devices), a disabled admin and a member, each with devices. */
function harness(options: { failFor?: string } = {}) {
  const users = [
    { id: 'admin-1', role: 'ADMIN', disabledAt: null },
    { id: 'admin-2', role: 'ADMIN', disabledAt: null },
    { id: 'gone', role: 'ADMIN', disabledAt: new Date(0) },
    { id: 'member', role: 'MEMBER', disabledAt: null },
  ];
  const devices = ['admin-1:phone', 'admin-1:tablet', 'admin-2:phone', 'gone:phone', 'member:phone'].map((token) => ({
    id: token, userId: token.split(':')[0], token, platform: 'ios', environment: 'production', bundleId: 'io.orbitd.app',
    installationId: null, loginSessionId: null, createdAt: new Date(0), updatedAt: new Date(0),
  }));
  const matches = (row: object, where: Record<string, unknown>) =>
    Object.entries(where).every(([key, value]) => key === 'OR' || (row as Record<string, unknown>)[key] === value);
  const prisma = {
    user: { findMany: async ({ where }: { where: Record<string, unknown> }) => users.filter((row) => matches(row, where)) },
    deviceToken: {
      findMany: async ({ where }: { where: Record<string, unknown> }) => {
        if (where.userId === options.failFor) throw new Error('database away');
        return devices.filter((row) => matches(row, where));
      },
      findFirst: async ({ where }: { where: Record<string, unknown> }) => devices.find((row) => matches(row, where)) ?? null,
      deleteMany: async () => ({ count: 0 }),
    },
    refreshToken: { findMany: async () => [] },
  };
  const apns = { APNS_KEY_ID: 'key-id', APNS_TEAM_ID: 'team-id', APNS_KEY: Buffer.from('test-key').toString('base64') };
  const push = new PushService(prisma as never, { get: (key: string) => (apns as Record<string, string>)[key] } as ConfigService);
  const sent: Array<{ token: string; body: Record<string, any> }> = [];
  Object.assign(push as object, {
    authToken: () => 'provider-jwt',
    send: async (_host: string, token: string, body: string) => {
      sent.push({ token, body: JSON.parse(body) });
      return { status: 200 };
    },
  });
  return { notices: new ModelTierNotices(prisma as never, push), sent };
}

for (const { notice, title, message } of CASES) {
  test(`${notice.kind}: its text goes once to every admin, as a notify push linking to Admin → Model tiers`, async () => {
    const { notices, sent } = harness();
    await notices.announce(notice);
    assert.deepEqual(sent.map((s) => s.token).sort(), ['admin-1:phone', 'admin-1:tablet', 'admin-2:phone']);
    for (const { body } of sent) {
      assert.deepEqual(body.aps.alert, { title, body: message });
      assert.equal(body.kind, 'notify');
      assert.equal(body.url, 'http://localhost:2086/admin/model-tiers');
    }
  });
}

test('two events are two notifications to each device', async () => {
  const { notices, sent } = harness();
  await notices.announce(CASES[0].notice);
  await notices.announce(CASES[1].notice);
  assert.equal(sent.length, 6);
  assert.equal(new Set(sent.map((s) => `${s.token} ${s.body.aps.alert.title}`)).size, 6);
});

test('an admin whose send fails costs the others nothing, and announce does not throw', async () => {
  const { notices, sent } = harness({ failFor: 'admin-1' });
  await notices.announce(CASES[2].notice);
  assert.deepEqual(sent.map((s) => s.token), ['admin-2:phone']);
});

test('Shown worse says only what holds when the higher tiers differ', () => {
  const worse = (tiersAfter: Record<string, string>, tier: 'S' | 'M', presumedTiers: Array<'M' | 'L'>) => modelTierNoticeText({
    kind: 'SHOWN_WORSE', rowName: 'X', tier, tiersAfter,
    evidence: { rowRuns: 16, rowPasses: 7, barRuns: 480, barPasses: 400, presumedTiers },
  }).message;
  // The top tier has runs of its own: nothing is presumed there.
  assert.match(worse({ M: 'medium', L: 'high' }, 'M', []),
    /It keeps tiers M and L: only a model's top tier is changed automatically\. It now ranks last at M and gets no more exploration runs at M\./);
  assert.match(worse({ S: 'low', M: 'medium', L: 'high' }, 'S', ['M', 'L']),
    /changed automatically, and tiers M and L have too few runs to judge it there\. It now ranks last at S, M and L and gets no more exploration runs at S\./);
});

test('a demotion of a row that served one tier says which tier it serves now', () => {
  const { message } = modelTierNoticeText({
    kind: 'DEMOTE', rowName: 'Gemini 4 Carbon', tier: 'L', tiersBefore: { L: 'high' }, tiersAfter: { M: 'medium' },
    evidence: { rowRuns: 16, rowPasses: 7, barRuns: 480, barPasses: 400 },
  });
  assert.equal(message, '7 of 16 first runs at tier L passed (44 %), against 83 % for the other tier L models (400 of 480). '
    + 'It now serves tier M instead. Undo or lock it in Admin → Model tiers.');
});

test('a demotion read at a lower tier says so', () => {
  const { title, message } = modelTierNoticeText({
    kind: 'DEMOTE', rowName: 'Gemini 4 Carbon', tier: 'XL', tiersBefore: { L: 'high', XL: 'max' }, tiersAfter: { L: 'high' },
    evidence: { rowRuns: 16, rowPasses: 7, barRuns: 480, barPasses: 400, readTier: 'L' },
  });
  assert.equal(title, 'Gemini 4 Carbon no longer serves tier XL');
  assert.equal(message, 'Tier XL has too few runs of its own, so the row was read at tier L: 7 of 16 first runs at tier L passed (44 %), '
    + 'against 83 % for the other tier L models (400 of 480). It still serves L. Undo or lock it in Admin → Model tiers.');
});
