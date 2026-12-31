import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { AccountState } from '../auth/disabled-accounts';
import type { PrismaService } from '../prisma/prisma.service';
import { EVERY_ACCOUNT, enabledAccountsOnly, ownerAccountDisabled, type ManagedRunnerEligibility } from './managed-runner-eligibility';

// The decision ManagedRunnerService asks: the rule, about an account an administrator has not
// disabled. A disabled account is never eligible, and the rule is not asked about it.

function accounts(rows: Record<string, AccountState>, reads: string[]) {
  return {
    account: {
      findUnique: async ({ where }: { where: { id: string } }) => {
        reads.push(where.id);
        return rows[where.id] ?? null;
      },
    },
  } as unknown as Pick<PrismaService, 'account'>;
}

test('a disabled account is not eligible whatever the rule says, and the rule is not asked about it', async () => {
  const reads: string[] = [];
  const asked: string[] = [];
  const rule: ManagedRunnerEligibility = {
    eligible: async (ownerId) => {
      asked.push(ownerId);
      return true;
    },
  };
  const prisma = accounts({
    enabled: { closedAt: null, user: { disabledAt: null } }, disabled: { closedAt: null, user: { disabledAt: new Date('2026-10-09T08:00:00Z') } },
    team: { closedAt: null, user: null }, deleted: { closedAt: new Date('2026-12-29T08:00:00Z'), user: null },
  }, reads);
  const decision = enabledAccountsOnly(rule, prisma);
  assert.equal(await decision.eligible('enabled'), true);
  assert.equal(await decision.eligible('disabled'), false);
  assert.deepEqual(asked, ['enabled'], 'the rule was asked about the enabled account only');
  assert.deepEqual(reads, ['enabled', 'disabled'], 'one read of each owner');
  assert.equal(await ownerAccountDisabled(prisma, 'disabled'), true);
  assert.equal(await ownerAccountDisabled(prisma, 'enabled'), false);
  assert.equal(await ownerAccountDisabled(prisma, 'team'), false, 'a team, which has no person of its own');
  assert.equal(await ownerAccountDisabled(prisma, 'deleted'), true, 'a team an owner deleted');
  assert.equal(await ownerAccountDisabled(prisma, 'nobody'), false, 'an account that is not there is not a disabled one');
});

test('the shipped rule, every account, is asked at each call: a rule narrowed in place applies at once', async () => {
  const prisma = accounts({ a: { user: { disabledAt: null } }, b: { user: { disabledAt: null } } }, []);
  const decision = enabledAccountsOnly(EVERY_ACCOUNT, prisma);
  assert.equal(await decision.eligible('b'), true);
  const shipped = EVERY_ACCOUNT.eligible;
  EVERY_ACCOUNT.eligible = async (ownerId) => ownerId !== 'b';
  try {
    assert.equal(await decision.eligible('a'), true);
    assert.equal(await decision.eligible('b'), false);
  } finally {
    EVERY_ACCOUNT.eligible = shipped;
  }
});
