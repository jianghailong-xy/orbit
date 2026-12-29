import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ConfigService } from '@nestjs/config';
import { fcmData } from './fcm-payload';
import { namingAccount } from './push-account';
import { PushService } from './push.service';
import { webPushMessage } from './web-push-transport';

/**
 * A push names the account it came from, and the badge adds up the person's accounts (docs/team-design.md §8.2), over a
 * modelled membership table; who a team's work waits on is held against PostgreSQL in team-push.pg.spec.ts.
 */
const VALUES: Record<string, string> = {
  APNS_KEY_ID: 'test', APNS_TEAM_ID: 'test', APNS_KEY: Buffer.from('test-only').toString('base64'),
  FCM_PROJECT_ID: 'test', FCM_CLIENT_EMAIL: 'test@example.invalid', FCM_PRIVATE_KEY: Buffer.from('test-only').toString('base64'),
};
const OWN = { id: 'person', name: 'Ada' };
const LAB = { id: 'lab', name: 'Lab' };

function harness(accounts: Array<{ id: string; name: string; role?: 'VIEWER' }> | 'unreadable') {
  const ios = { id: 'ios-row', userId: 'person', token: 'apns-token', platform: 'ios', environment: 'sandbox',
    bundleId: 'io.orbitd.app', updatedAt: new Date(0) };
  const android = { ...ios, id: 'android-row', token: 'fcm-token', platform: 'android', bundleId: 'io.orbitd.android', environment: 'production' };
  const prisma = {
    session: { findFirst: async () => ({ title: 'Fix the build', ownerId: 'person' }) },
    account: { findUnique: async () => ({ kind: 'PERSONAL' }) },
    deviceToken: { findMany: async () => [ios, android], findFirst: async () => ({ id: 'current' }), deleteMany: async () => undefined },
    accountMember: {
      findMany: async ({ where }: { where: { role?: { not: string } } }) => {
        if (accounts === 'unreadable') throw new Error('no database');
        return accounts.filter(({ role }) => !role || role !== where.role?.not).map(({ id, name }) => ({ account: { id, name } }));
      },
    },
  };
  const service = new PushService(prisma as never, { get: (key: string) => VALUES[key] } as unknown as ConfigService);
  const waiting: Record<string, string[]> = { person: ['here'], lab: ['there-1', 'there-2'] };
  const apns: Array<Record<string, any>> = [];
  const fcm: Array<Record<string, any>> = [];
  Object.assign(service as object, {
    needsYouSessions: async ({ ownerId }: { ownerId: string }) => waiting[ownerId],
    claimApprovalAlert: async () => true,
    authToken: () => 'apns-auth',
    send: async (_host: string, _token: string, body: string) => { apns.push(JSON.parse(body)); return { status: 200 }; },
  });
  (service as unknown as { fcm: { send: unknown } }).fcm.send = async (_token: string, data: { payload: string }) => {
    fcm.push(JSON.parse(data.payload));
    return { accepted: true, invalidToken: false };
  };
  return { service, waiting, apns, fcm };
}

test('an alert to someone in two accounts names the one it came from, and its badge counts both', async () => {
  const h = harness([OWN, LAB]);
  await h.service.notifyApprovalRequest('here', 'approval-1', 'Bash');
  assert.deepEqual(h.apns[0].aps.alert, { title: 'Fix the build', body: 'Needs your reply · Bash', subtitle: 'Ada' });
  assert.deepEqual([h.apns[0].accountID, h.apns[0].accountName, h.apns[0].sessionID], ['person', 'Ada', 'here']);
  assert.equal(h.apns[0].aps.badge, 3, 'one here and two in the team');
  assert.deepEqual([h.fcm[0].title, h.fcm[0].accountID, h.fcm[0].badge], ['Fix the build · Ada', 'person', 3]);
});

test('someone in one account gets the alert as it was: no name, and that account\'s count', async () => {
  const h = harness([OWN]);
  await h.service.notifyApprovalRequest('here', 'approval-1', 'Bash');
  assert.deepEqual(h.apns[0], {
    aps: {
      alert: { title: 'Fix the build', body: 'Needs your reply · Bash' }, sound: 'default', badge: 1,
      category: 'ORBIT_APPROVAL', 'thread-id': 'here',
    },
    sessionID: 'here',
    kind: 'approval',
  });
  assert.equal(h.fcm[0].title, 'Fix the build');
});

test('memberships that cannot be read cost the name and the other accounts\' count, never the alert', async () => {
  const h = harness('unreadable');
  await h.service.notifyApprovalRequest('here', 'approval-1', 'Bash');
  assert.equal(h.apns.length, 1);
  assert.equal(h.apns[0].aps.badge, 1);
  assert.equal('accountID' in h.apns[0], false);
});

test('answering in one account syncs a badge that still counts the other, and names no account', async () => {
  const h = harness([OWN, LAB]);
  await h.service.notifyApprovalRequest('here', 'approval-1', 'Bash');
  h.waiting.person = [];
  await (h.service as unknown as { reconcileBadge(ownerId: string): Promise<void> }).reconcileBadge('person');
  assert.deepEqual(h.apns[1], { aps: { 'content-available': 1, badge: 2 }, clearSessions: ['here'] });
});

test('a team somebody only looks on counts nothing for them, and names what they send themselves from it', async () => {
  const h = harness([OWN, { ...LAB, role: 'VIEWER' }]);
  await h.service.notifyApprovalRequest('here', 'approval-1', 'Bash');
  assert.equal(h.apns[0].aps.badge, 1, 'nothing waits on a VIEWER');
  const input = { title: 'Disk over 85%', message: '/ is 91% full', priority: 'normal' as const };
  assert.deepEqual(await h.service.notifyOwner('lab', input, 'person'), { delivered: true, devices: 2 });
  assert.equal(h.apns[1].accountName, 'Lab');
  assert.deepEqual(await h.service.notifyOwner('elsewhere', input, 'person'), { delivered: false, reason: 'NO_DEVICES' }, 'not from a team they are not in');
});

test('the browser and Android say the name in the title', () => {
  const body = namingAccount(JSON.stringify({ aps: { alert: { title: 'Fix the build', body: 'Done' } }, kind: 'finished', sessionID: '0197f0a0-0000-7000-8000-000000000001' }), LAB);
  const web = webPushMessage(body, 'alert', 'settled-x');
  assert.equal(web?.type === 'alert' ? web.title : null, 'Fix the build · Lab');
  assert.equal(JSON.parse(fcmData(body, 'alert', 'e', 'now', 'settled-x').payload).title, 'Fix the build · Lab');
});
