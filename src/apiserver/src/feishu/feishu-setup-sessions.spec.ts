import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  FEISHU_NOT_ALLOWED,
  FEISHU_SETUP_REPLACE_CONFIRM_REQUIRED,
} from '@orbit/shared';
import {
  FEISHU_SETUP_MAX_PENDING_PER_IP,
  FeishuSetupSessionsService,
  normalizeFeishuSetupCode,
} from './feishu-setup-sessions.service';

const VALID_APP_ID = 'cli_a1b2c3d4e5f60708';
const OTHER_APP_ID = 'cli_1122334455667788';

test('normalizeFeishuSetupCode accepts hyphens, spaces, and lowercase and rejects bad shapes', () => {
  assert.equal(normalizeFeishuSetupCode('wxyz4-8k2qp'), 'WXYZ4-8K2QP');
  assert.equal(normalizeFeishuSetupCode('  WXYZ4 8K2QP  '), 'WXYZ4-8K2QP');
  assert.equal(normalizeFeishuSetupCode('WXYZ48K2QP'), 'WXYZ4-8K2QP');
  assert.equal(normalizeFeishuSetupCode('short'), null);
  assert.equal(normalizeFeishuSetupCode('WXYZ0-8K2QP'), null); // 0 is outside alphabet
  assert.equal(normalizeFeishuSetupCode('WXYZ1-8K2QP'), null); // 1 is outside alphabet
});

function makeHarness() {
  const rows = new Map<string, any>();
  let allowed = true;
  let wakes = 0;
  let existingApp: any = null;
  let connectedReplicas = 0;
  let connectError: Error | null = null;
  let lastConnectedInput: any = null;

  const prisma = {
    $transaction: async (work: (tx: object) => unknown): Promise<unknown> => work(prisma),
    account: { findUnique: async () => ({ kind: 'PERSONAL' }) },
    feishuSetupSession: {
      count: async ({ where }: any) => {
        let n = 0;
        for (const row of rows.values()) {
          if (where.requesterIp && row.requesterIp !== where.requesterIp) continue;
          if (where.status && row.status !== where.status) continue;
          if (where.approvalExpiresAt?.gt && !(row.approvalExpiresAt > where.approvalExpiresAt.gt)) continue;
          n++;
        }
        return n;
      },
      create: async ({ data }: any) => {
        const row = {
          id: `id-${rows.size + 1}`,
          status: 'PENDING',
          decidedById: null,
          decidedAt: null,
          createdAt: new Date(),
          ...data,
        };
        rows.set(row.id, row);
        return row;
      },
      findUnique: async ({ where }: any) => {
        for (const row of rows.values()) {
          if (where.userCode && row.userCode === where.userCode) return row;
          if (where.pollTokenHash && row.pollTokenHash === where.pollTokenHash) return row;
        }
        return null;
      },
      updateMany: async ({ where, data }: any) => {
        const row = rows.get(where.id);
        if (!row) return { count: 0 };
        if (where.status && row.status !== where.status) return { count: 0 };
        if (where.approvalExpiresAt?.gt && !(row.approvalExpiresAt > where.approvalExpiresAt.gt)) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      },
      deleteMany: async () => ({ count: 0 }),
    },
    feishuApp: {
      findUnique: async ({ where }: any) => (existingApp && existingApp.ownerId === where.ownerId ? existingApp : null),
      findFirst: async ({ where }: any) => (
        existingApp && existingApp.ownerId === where.ownerId && existingApp.appId === where.appId ? existingApp : null
      ),
    },
  } as any;

  const apps = {
    allowed: async () => allowed,
    connectedReplicas: async () => connectedReplicas,
    connect: async (ownerId: string, input: any) => {
      if (connectError) throw connectError;
      lastConnectedInput = { ownerId, ...input };
      existingApp = {
        ownerId,
        platform: input.platform,
        appId: input.appId,
        botName: 'Orbitd',
        lastEventAt: null,
        ownerOpenId: null,
        ownerName: null,
        lastError: null,
        _count: { chatRoutes: 0 },
      };
      return { allowed: true, app: existingApp };
    },
  } as any;

  const links = {
    wake: () => {
      wakes += 1;
    },
  } as any;

  const service = new FeishuSetupSessionsService(prisma, apps, links);
  return {
    service,
    rows,
    setAllowed: (v: boolean) => { allowed = v; },
    setExistingApp: (v: any) => { existingApp = v; },
    setConnectedReplicas: (n: number) => { connectedReplicas = n; },
    setConnectError: (e: Error | null) => { connectError = e; },
    getWakes: () => wakes,
    getLastConnectedInput: () => lastConnectedInput,
  };
}

test('start validates allowed switch, SDK App ID format, and per-IP pending cap', async () => {
  const h = makeHarness();
  h.setAllowed(false);
  await assert.rejects(
    () => h.service.start({ platform: 'LARK', appId: VALID_APP_ID }, '10.0.0.1'),
    (err: any) => err.status === 403 && err.getResponse().code === FEISHU_NOT_ALLOWED,
  );
  h.setAllowed(true);

  await assert.rejects(
    () => h.service.start({ platform: 'LARK', appId: 'cli_not_hex' }, '10.0.0.1'),
    (err: any) => err.status === 400,
  );

  for (let i = 0; i < FEISHU_SETUP_MAX_PENDING_PER_IP; i++) {
    await h.service.start({ platform: 'LARK', appId: VALID_APP_ID }, '10.0.0.2');
  }
  await assert.rejects(
    () => h.service.start({ platform: 'LARK', appId: VALID_APP_ID }, '10.0.0.2'),
    (err: any) => err.status === 429,
  );
});

test('full lifecycle: start -> lookup -> approve -> wake link -> poll connected & bound -> replaced', async () => {
  const h = makeHarness();
  const started = await h.service.start({ platform: 'LARK', appId: VALID_APP_ID }, '192.168.1.5');
  assert.match(started.userCode, /^[A-Z2-9]{5}-[A-Z2-9]{5}$/);
  assert.ok(started.approveUrl.endsWith(`/settings/integrations/feishu?setup=${started.userCode}`));

  const pendingPoll = await h.service.poll(started.pollToken);
  assert.deepEqual(pendingPoll, { status: 'PENDING' });

  const preview = await h.service.lookup('owner-1', started.userCode.replace('-', ' ').toLowerCase(), '192.168.1.5');
  assert.equal(preview.sameNetworkAsBrowser, true);
  assert.equal(preview.platform, 'LARK');
  assert.equal(preview.appId, VALID_APP_ID);
  assert.equal(preview.existingApp, null);

  // A failed credential check leaves the setup session PENDING so the owner can fix a mistyped secret.
  h.setConnectError(Object.assign(new Error('bad secret'), { status: 400 }));
  await assert.rejects(() => h.service.approve('owner-1', started.userCode, { appSecret: 'wrong' }));
  assert.equal((await h.service.poll(started.pollToken)).status, 'PENDING');
  h.setConnectError(null);

  await h.service.approve('owner-1', started.userCode, { appSecret: 'good-secret' });
  assert.equal(h.getWakes(), 1);
  assert.deepEqual(h.getLastConnectedInput(), { ownerId: 'owner-1', platform: 'LARK', appId: VALID_APP_ID, appSecret: 'good-secret' });

  // Another user cannot look up or replay an already-decided code.
  await assert.rejects(() => h.service.lookup('owner-2', started.userCode, '192.168.1.5'), (e: any) => e.status === 404);
  await assert.rejects(() => h.service.approve('owner-1', started.userCode, { appSecret: 'good-secret' }), (e: any) => e.status === 409);

  h.setConnectedReplicas(1);
  const connectedPoll = await h.service.poll(started.pollToken);
  assert.equal(connectedPoll.status, 'APPROVED');
  assert.equal(connectedPoll.connectedReplicas, 1);
  assert.equal(connectedPoll.botName, 'Orbitd');
  assert.equal(connectedPoll.ownerBound, false);
  assert.equal(connectedPoll.ownerNameReadable, false);

  // If the owner later deletes or replaces the app, poll returns REPLACED and reveals nothing about any new app.
  h.setExistingApp({ ownerId: 'owner-1', platform: 'FEISHU', appId: OTHER_APP_ID, botName: 'SecretBot' });
  assert.deepEqual(await h.service.poll(started.pollToken), { status: 'REPLACED' });
});

test('replacing a different existing app requires confirmReplace: true (Decision D5)', async () => {
  const h = makeHarness();
  h.setExistingApp({
    ownerId: 'owner-1',
    platform: 'FEISHU',
    appId: OTHER_APP_ID,
    botName: 'OldBot',
    _count: { chatRoutes: 3 },
  });
  const started = await h.service.start({ platform: 'LARK', appId: VALID_APP_ID }, '10.0.0.5');
  const preview = await h.service.lookup('owner-1', started.userCode, '10.0.0.9');
  assert.equal(preview.sameNetworkAsBrowser, false);
  assert.deepEqual(preview.existingApp, {
    platform: 'FEISHU',
    appId: OTHER_APP_ID,
    botName: 'OldBot',
    isSameApp: false,
    connectedGroupCount: 3,
  });

  await assert.rejects(
    () => h.service.approve('owner-1', started.userCode, { appSecret: 'sec' }),
    (err: any) => err.status === 409 && err.getResponse().code === FEISHU_SETUP_REPLACE_CONFIRM_REQUIRED,
  );
  await h.service.approve('owner-1', started.userCode, { appSecret: 'sec', confirmReplace: true });
  assert.equal(h.getWakes(), 1);
});

test('deny marks session DENIED and expired codes are refused on approve and poll', async () => {
  const h = makeHarness();
  const s1 = await h.service.start({ platform: 'FEISHU', appId: VALID_APP_ID }, '10.0.0.6');
  assert.deepEqual(await h.service.deny('owner-1', s1.userCode), { status: 'DENIED' });
  assert.deepEqual(await h.service.deny('owner-1', s1.userCode), { status: 'DENIED' }); // idempotent
  assert.deepEqual(await h.service.poll(s1.pollToken), { status: 'DENIED' });

  const s2 = await h.service.start({ platform: 'FEISHU', appId: VALID_APP_ID }, '10.0.0.6');
  for (const row of h.rows.values()) {
    if (row.userCode === s2.userCode) row.approvalExpiresAt = new Date(Date.now() - 1000);
  }
  assert.deepEqual(await h.service.poll(s2.pollToken), { status: 'EXPIRED' });
  await assert.rejects(() => h.service.approve('owner-1', s2.userCode, { appSecret: 'sec' }), (e: any) => e.status === 409);
});
