import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { AccountRole } from '@prisma/client';
import { Subject } from 'rxjs';
import type { PrismaService } from '../prisma/prisma.service';
import { ACCOUNT_MEMBERSHIPS_RELOAD_MS, AccountMemberships, untilMembershipEnds } from './account-memberships';

// Who is in which account, as JwtAuthGuard and an open stream read it (docs/team-design.md §3.1, §8.2): held per person,
// dropped the moment a membership changes, and never held where a change could not be heard.

const USER = randomUUID();
const TEAM = randomUUID();
type Row = { accountId: string; role: AccountRole };

/** The memberships over a database that says `members`, counting its reads; `answer` replaces the next read. */
function world() {
  const state = { member: true, role: 'MEMBER' as AccountRole, reads: 0, answer: undefined as (() => Promise<Row[]>) | undefined };
  const rows = () => (state.member ? [{ accountId: TEAM, role: state.role }] : []);
  const prisma = {
    accountMember: {
      findMany: async () => {
        state.reads += 1;
        const { answer } = state;
        state.answer = undefined;
        return answer ? answer() : rows();
      },
    },
  };
  return { state, memberships: new AccountMemberships(prisma as unknown as PrismaService) };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));

test('a person is in their own account without a read', async () => {
  const { state, memberships } = world();
  assert.equal(await memberships.has(USER, USER), true);
  assert.equal(state.reads, 0);
});

test('memberships are read once and held until one changes', async () => {
  const { state, memberships } = world();
  memberships.listenerUp();
  assert.equal(await memberships.has(USER, TEAM), true);
  assert.equal(await memberships.has(USER, TEAM), true);
  assert.equal(await memberships.has(USER, randomUUID()), false);
  assert.equal(state.reads, 1);
  state.member = false;
  memberships.changed(USER);
  assert.equal(await memberships.has(USER, TEAM), false);
  assert.equal(state.reads, 2);
});

test('the role in each account is held with it and dropped with it, so a changed role is the one that counts', async () => {
  const { state, memberships } = world();
  memberships.listenerUp();
  assert.equal(await memberships.role(USER, USER), 'OWNER', 'a person owns their own account');
  assert.equal(await memberships.role(USER, TEAM), 'MEMBER');
  state.role = 'VIEWER';
  assert.equal(await memberships.role(USER, TEAM), 'MEMBER', 'held');
  memberships.changed(USER);
  assert.equal(await memberships.role(USER, TEAM), 'VIEWER');
  assert.equal(await memberships.role(USER, randomUUID()), undefined);
});

test('nothing is held while no listener hears the changes', async () => {
  const { state, memberships } = world();
  await memberships.has(USER, TEAM);
  state.member = false;
  assert.equal(await memberships.has(USER, TEAM), false, 'before the listener is up');
  state.member = true;
  memberships.listenerUp();
  assert.equal(await memberships.has(USER, TEAM), true);
  memberships.listenerDown();
  state.member = false;
  assert.equal(await memberships.has(USER, TEAM), false, 'after it is lost');
});

test('a membership that ends while it is being read is not held from that read', async () => {
  const { state, memberships } = world();
  memberships.listenerUp();
  let answer!: (rows: Row[]) => void;
  state.answer = () => new Promise((resolve) => { answer = resolve; });
  const early = memberships.has(USER, TEAM);
  state.member = false;
  memberships.changed(USER);
  answer([{ accountId: TEAM, role: 'MEMBER' }]);
  assert.equal(await early, true, 'the request that asked before the change');
  assert.equal(await memberships.has(USER, TEAM), false, 'the next one');
});

test('a read that fails is not held, and rejects', async () => {
  const { state, memberships } = world();
  memberships.listenerUp();
  state.answer = async () => { throw new Error('no database'); };
  await assert.rejects(memberships.has(USER, TEAM), /no database/);
  assert.equal(await memberships.has(USER, TEAM), true);
});

test('held memberships are read again within half a minute whatever was heard', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const { state, memberships } = world();
  memberships.listenerUp();
  await memberships.has(USER, TEAM);
  state.member = false;
  t.mock.timers.tick(ACCOUNT_MEMBERSHIPS_RELOAD_MS);
  assert.ok(ACCOUNT_MEMBERSHIPS_RELOAD_MS < 30_000);
  assert.equal(await memberships.has(USER, TEAM), false);
});

/** A stream of `ownerId`'s account to USER, and whether it has ended. */
function streamed(memberships: AccountMemberships, ownerId: string) {
  const source = new Subject<number>();
  const seen: number[] = [];
  const stream = { ended: false, seen, source, close: () => sub.unsubscribe() };
  const sub = source
    .pipe(untilMembershipEnds(memberships, { ownerId, actorId: USER, email: '' }))
    .subscribe({ next: (n) => seen.push(n), complete: () => { stream.ended = true; } });
  return stream;
}

test("a stream of a team's account ends when the membership does, and no other stream does", async () => {
  const { state, memberships } = world();
  memberships.listenerUp();
  const team = streamed(memberships, TEAM);
  const own = streamed(memberships, USER);
  await settle();
  memberships.changed(randomUUID());
  memberships.changed(USER);
  await settle();
  team.source.next(1);
  assert.deepEqual([team.ended, team.seen], [false, [1]], 'a change that leaves the membership ends nothing');
  state.member = false;
  memberships.changed(USER);
  await settle();
  team.source.next(2);
  assert.deepEqual([team.ended, team.seen], [true, [1]]);
  assert.equal(own.ended, false);
  own.close();
});

test('a stream ends when the membership ended before it subscribed, and when it ended unheard', async () => {
  const { state, memberships } = world();
  state.member = false;
  const late = streamed(memberships, TEAM);
  await settle();
  assert.equal(late.ended, true, 'checked at subscribe');

  state.member = true;
  memberships.listenerUp();
  const open = streamed(memberships, TEAM);
  await settle();
  memberships.listenerDown();
  state.member = false;
  await settle();
  assert.equal(open.ended, false);
  memberships.listenerUp();
  await settle();
  assert.equal(open.ended, true, 'rechecked once the listener is back');
});

test('an open stream rechecks its membership within half a minute whatever was heard', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: 1_000_000 });
  const { state, memberships } = world();
  memberships.listenerUp();
  const open = streamed(memberships, TEAM);
  await settle();
  state.member = false;
  t.mock.timers.tick(ACCOUNT_MEMBERSHIPS_RELOAD_MS);
  await settle();
  assert.equal(open.ended, true);
});
