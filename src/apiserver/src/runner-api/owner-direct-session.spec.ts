import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OWNER_SESSION_REQUIRED } from '@orbit/shared';
import { feishuDerivedUuid } from '../feishu/feishu-direct.service';
import { assertOwnerDirectSession } from './owner-direct-session';

interface Fixture {
  sessions: Array<{ id: string; ownerId: string; parentSessionId?: string | null; rootSessionId?: string | null }>;
  turns?: Array<{ id: string; sessionId: string; externalSenderSource?: string | null; senderSessionId?: string | null }>;
  guests?: Array<{ id: string; sessionId: string; removedAt: Date | null }>;
  threads?: Array<{ ownerId: string; appId: string; chatId: string; rootMessageId: string; sessionId: string; openAccessOpenId: string | null }>;
  dingtalkThreads?: Array<{ ownerId: string; sessionId: string; isGroup: boolean }>;
  chatRoutes?: Array<{ id: string; ownerId: string; chatId: string }>;
}

function makePrisma(fx: Fixture) {
  const turns = fx.turns ?? [];
  const guests = fx.guests ?? [];
  const threads = fx.threads ?? [];
  const chatRoutes = fx.chatRoutes ?? [];
  return {
    session: {
      findMany: async ({ where }: any) =>
        fx.sessions.filter((s) => s.ownerId === where.ownerId && where.id.in.includes(s.id)),
    },
    conversationTurn: {
      findMany: async ({ where }: any) =>
        turns.filter((t) => where.sessionId.in.includes(t.sessionId) && t.senderSessionId != null),
      findFirst: async ({ where }: any) =>
        turns.find((t) => where.sessionId.in.includes(t.sessionId) && t.externalSenderSource != null) ?? null,
    },
    sessionGuest: {
      findFirst: async ({ where }: any) =>
        guests.find((g) => where.sessionId.in.includes(g.sessionId) && g.removedAt === null) ?? null,
    },
    feishuThread: {
      findMany: async ({ where }: any) =>
        threads.filter((t) => t.ownerId === where.ownerId && where.sessionId.in.includes(t.sessionId)),
    },
    dingTalkThread: {
      findFirst: async ({ where }: any) =>
        (fx.dingtalkThreads ?? []).find((t) => t.ownerId === where.app.ownerId && where.sessionId.in.includes(t.sessionId) && t.isGroup === where.isGroup) ?? null,
    },
    feishuChatRoute: {
      findFirst: async ({ where }: any) =>
        chatRoutes.find((r) => r.ownerId === where.ownerId && where.chatId.in.includes(r.chatId)) ?? null,
    },
  } as any;
}

const expectRefused = (err: any) => err?.status === 403 && err.getResponse().code === OWNER_SESSION_REQUIRED;

test('allows a plain owner session and an owner Feishu direct-message session', async () => {
  const dmSession = feishuDerivedUuid('feishu-direct-session', 'cli_1111222233334444', 'om_root');
  const prisma = makePrisma({
    sessions: [
      { id: 's-owner', ownerId: 'u1' },
      { id: dmSession, ownerId: 'u1' },
    ],
    threads: [
      { ownerId: 'u1', appId: 'cli_1111222233334444', chatId: 'oc_p2p', rootMessageId: 'om_root', sessionId: dmSession, openAccessOpenId: null },
    ],
  });
  await assertOwnerDirectSession(prisma, 'u1', 's-owner');
  await assertOwnerDirectSession(prisma, 'u1', dmSession);
});

test('refuses non-owner Feishu turn, ORBIT_GUEST turn, and active guest with zero turns', async () => {
  const prisma = makePrisma({
    sessions: [
      { id: 's-feishu-nonowner', ownerId: 'u1' },
      { id: 's-guest-turn', ownerId: 'u1' },
      { id: 's-guest-live', ownerId: 'u1' },
    ],
    turns: [
      { id: 't1', sessionId: 's-feishu-nonowner', externalSenderSource: 'FEISHU' },
      { id: 't2', sessionId: 's-guest-turn', externalSenderSource: 'ORBIT_GUEST' },
    ],
    guests: [{ id: 'g1', sessionId: 's-guest-live', removedAt: null }],
  });
  await assert.rejects(() => assertOwnerDirectSession(prisma, 'u1', 's-feishu-nonowner'), expectRefused);
  await assert.rejects(() => assertOwnerDirectSession(prisma, 'u1', 's-guest-turn'), expectRefused);
  await assert.rejects(() => assertOwnerDirectSession(prisma, 'u1', 's-guest-live'), expectRefused);
});

test('refuses open-access Feishu DM and group topics even after the group route is deleted', async () => {
  const deletedGroupSession = feishuDerivedUuid('feishu-group-session', 'cli_1111222233334444', 'om_grp_root');
  const prisma = makePrisma({
    sessions: [
      { id: 's-open-dm', ownerId: 'u1' },
      { id: deletedGroupSession, ownerId: 'u1' },
      { id: 's-routed-group', ownerId: 'u1' },
    ],
    threads: [
      { ownerId: 'u1', appId: 'cli_1111222233334444', chatId: 'oc_open', rootMessageId: 'om_open', sessionId: 's-open-dm', openAccessOpenId: 'ou_colleague' },
      { ownerId: 'u1', appId: 'cli_1111222233334444', chatId: 'oc_deleted_grp', rootMessageId: 'om_grp_root', sessionId: deletedGroupSession, openAccessOpenId: null },
      { ownerId: 'u1', appId: 'cli_1111222233334444', chatId: 'oc_live_grp', rootMessageId: 'om_live', sessionId: 's-routed-group', openAccessOpenId: null },
    ],
    chatRoutes: [{ id: 'r1', ownerId: 'u1', chatId: 'oc_live_grp' }],
  });
  await assert.rejects(() => assertOwnerDirectSession(prisma, 'u1', 's-open-dm'), expectRefused);
  await assert.rejects(() => assertOwnerDirectSession(prisma, 'u1', deletedGroupSession), expectRefused);
  await assert.rejects(() => assertOwnerDirectSession(prisma, 'u1', 's-routed-group'), expectRefused);
});

test('refuses child sessions spawned via parentSessionId, rootSessionId, or cross-session senderSessionId', async () => {
  const prisma = makePrisma({
    sessions: [
      { id: 's-guest-root', ownerId: 'u1' },
      { id: 's-child-parent', ownerId: 'u1', parentSessionId: 's-guest-root' },
      { id: 's-child-root', ownerId: 'u1', rootSessionId: 's-guest-root' },
      { id: 's-messaged-target', ownerId: 'u1' },
    ],
    turns: [
      { id: 't-ext', sessionId: 's-guest-root', externalSenderSource: 'FEISHU' },
      { id: 't-cross', sessionId: 's-messaged-target', senderSessionId: 's-child-parent' },
    ],
  });
  await assert.rejects(() => assertOwnerDirectSession(prisma, 'u1', 's-child-parent'), expectRefused);
  await assert.rejects(() => assertOwnerDirectSession(prisma, 'u1', 's-child-root'), expectRefused);
  await assert.rejects(() => assertOwnerDirectSession(prisma, 'u1', 's-messaged-target'), expectRefused);
});

test('refuses a session started in a DingTalk group, by its owner too, and allows one of the owner’s direct chat', async () => {
  const prisma = makePrisma({
    sessions: [{ id: 's-direct', ownerId: 'u1' }, { id: 's-group', ownerId: 'u1' }],
    dingtalkThreads: [
      { ownerId: 'u1', sessionId: 's-direct', isGroup: false },
      { ownerId: 'u1', sessionId: 's-group', isGroup: true },
    ],
  });
  await assertOwnerDirectSession(prisma, 'u1', 's-direct');
  await assert.rejects(() => assertOwnerDirectSession(prisma, 'u1', 's-group'), expectRefused);
});
