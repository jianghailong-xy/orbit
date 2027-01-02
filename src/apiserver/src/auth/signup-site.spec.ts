import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JwtService } from '@nestjs/jwt';
import { AuthService } from './auth.service';

test('only the first recognized login Host claims the account, without changing the token response', async () => {
  const user = { id: 'owner', name: 'Owner', email: 'owner@example.invalid' };
  let site: string | null = null;
  const prisma = {
    user: {
      updateMany: async ({ where, data }: { where: unknown; data: { signupSite: string } }) => {
        assert.deepEqual(where, { id: user.id, signupSite: null });
        site ??= data.signupSite;
      },
    },
    refreshToken: { create: async () => undefined },
  };
  const auth = new AuthService(prisma as never, new JwtService({ secret: 'signup-site' }), {} as never);
  for (const host of [undefined, 'localhost', 'orbitd.work.example', 'sub.orbitd.work']) {
    await auth.completeLogin(user, host);
    assert.equal(site, null);
  }
  assert.deepEqual((await auth.completeLogin(user, 'ORBITD.WORK:443')).user, user);
  await auth.completeLogin(user, 'orbitd.io');
  assert.equal(site, 'orbitd.work');
  site = null;
  await auth.completeLogin(user, 'WWW.ORBITD.WORK:443');
  assert.equal(site, 'orbitd.work');
  site = null;
  await auth.completeLogin(user, 'orbitd.io');
  await auth.completeLogin(user, 'orbitd.work');
  assert.equal(site, 'orbitd.io');
});
