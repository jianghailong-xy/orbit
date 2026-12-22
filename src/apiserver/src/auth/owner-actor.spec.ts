import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { ExecutionContext } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { AuthUser } from '../common/current-user.decorator';
import { FeishuRouter } from '../feishu/feishu-router';
import { createImpersonationJwt, Impersonation } from './impersonation';
import { JwtAuthGuard } from './jwt-auth.guard';
import { PatScope } from './pat-scope.decorator';
import { PAT_PREFIX, type PatGrant, type PatService } from './pat.service';

// Every credential carries the account a request acts in (`ownerId`) and the person making it (`actorId`) as two
// values (docs/team-design.md §3.1). Both are the user for a login that names no account and an access token of the
// user's own (a team's are account-membership.pg.spec.ts's); an administrator viewing an account sees it as the viewed user, who is both (the administrator stays in the
// credential); a Feishu event acts as the account its app belongs to.

const SECRET = `owner-actor-${randomUUID()}`;
const USER = randomUUID();
const ADMIN = randomUUID();
const EMAIL = 'owner-actor@example.test';

class Routes {
  @PatScope('tasks:read', { workspaceConfinable: false })
  read(): void {}
}

const grants = new Map<string, PatGrant>();
const pats = { verify: async (token: string) => grants.get(token) ?? null } as unknown as PatService;
const jwt = new JwtService({ secret: SECRET, signOptions: { expiresIn: '1h' } });
const impersonation = new Impersonation(
  createImpersonationJwt({ get: (key: string) => (key === 'JWT_SECRET' ? SECRET : undefined) } as unknown as ConfigService),
);
const guard = new JwtAuthGuard(jwt, new Reflector(), pats, undefined, undefined, impersonation);

/** The user a GET of Routes.read with this bearer token is let through as. */
async function userOf(bearer: string): Promise<AuthUser> {
  const request: Record<string, unknown> = { method: 'GET', headers: { authorization: `Bearer ${bearer}` }, query: {} };
  const context = {
    switchToHttp: () => ({ getRequest: () => request, getResponse: () => ({}) }),
    getHandler: () => Routes.prototype.read,
    getClass: () => Routes,
  } as unknown as ExecutionContext;
  assert.equal(await guard.canActivate(context), true);
  return request.user as AuthUser;
}

test('a login acts in its own account, as its own user', async () => {
  const user = await userOf(await jwt.signAsync({ sub: USER, email: EMAIL }));
  assert.equal(user.credential?.kind, 'LOGIN');
  assert.equal(user.ownerId, USER);
  assert.equal(user.actorId, USER);
  assert.equal('userId' in user, false);
});

test("an access token acts in its user's account, as that user", async () => {
  const token = PAT_PREFIX + randomBytes(32).toString('base64url');
  grants.set(token, { tokenId: randomUUID(), userId: USER, email: EMAIL, scopes: ['tasks:read'], workspaceIds: [] });
  const user = await userOf(token);
  assert.equal(user.credential?.kind, 'PAT');
  assert.equal(user.ownerId, USER);
  assert.equal(user.actorId, USER);
  assert.equal('userId' in user, false);
});

test('an administrator viewing an account acts in the account viewed, as the viewed user', async () => {
  const { accessToken } = await impersonation.issue(ADMIN, { id: USER, email: EMAIL });
  const user = await userOf(accessToken);
  assert.equal(user.credential?.kind, 'IMPERSONATION');
  assert.equal(user.ownerId, USER);
  assert.equal(user.actorId, USER);
  assert.equal(user.credential?.kind === 'IMPERSONATION' ? user.credential.administratorId : null, ADMIN);
  assert.equal('userId' in user, false);
});

test('a Feishu event acts in the account its app belongs to, as that account', async () => {
  const prisma = { feishuApp: { findUnique: async () => ({ ownerId: USER, appId: 'cli_a', ownerOpenId: null }) } };
  const router = new FeishuRouter(
    prisma as never,
    { handleMessage: async () => false, replyTo: async () => null } as never,
    { handleGroupMessage: async () => undefined, botRemoved: async () => undefined } as never,
    { handleMessage: async () => undefined, handleCardAction: async () => null } as never,
    {} as never,
    {} as never,
  );
  (router as unknown as { logger: { log: () => void } }).logger = { log: () => undefined };
  const decision = await router.route({
    appId: 'cli_a',
    eventId: 'ev-1',
    eventType: 'im.message.receive_v1',
    payload: {
      event: {
        sender: { sender_id: { open_id: 'ou_sender' } },
        message: { message_id: 'om_1', chat_type: 'p2p', message_type: 'text', content: '{"text":"hello"}' },
      },
    },
  });
  assert.ok(decision?.actor);
  assert.equal(decision.actor.credential.kind, 'FEISHU');
  assert.equal(decision.actor.ownerId, USER);
  assert.equal(decision.actor.actorId, USER);
  assert.equal('userId' in decision.actor, false);
});
