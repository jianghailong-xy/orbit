import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmodSync } from 'node:fs';
import { test, type TestContext } from 'node:test';

import { FakeMacChannel } from '../test-support/fake-mac-channel';
import { testMacosProfile } from '../test-support/macos-sandbox-profile.fixture';
import { MacChannelClient, MacChannelError, macMachineName, MacChannelUnreachable, sandboxOfMacMachine } from './mac-channel-client';
import { MAC_LOST_AFTER_MS, macHasNoRoom, MacHosts } from './mac-sandbox-hosts';

const OWNER = '0194d1f0-0000-7000-8000-000000000001';
const quiet = { log: () => undefined, warn: () => undefined, error: () => undefined };

async function channel(t: TestContext) {
  const mac = await FakeMacChannel.start();
  t.after(() => mac.stop());
  const clock = { now: new Date('2026-12-02T10:00:00.000Z') };
  const hosts = new MacHosts(testMacosProfile(OWNER, [mac.host]), { now: () => clock.now, log: quiet });
  return { mac, client: new MacChannelClient(mac.host), hosts, clock };
}
const refusedWith = (code: string, noRoom: boolean) => (error: unknown) => {
  assert.ok(error instanceof MacChannelError, String(error));
  assert.deepEqual([error.code, macHasNoRoom(error)], [code, noRoom]);
  return true;
};

test('a machine is named after its sandbox, and nothing else is one', () => {
  const id = randomUUID();
  assert.equal(sandboxOfMacMachine(macMachineName(id)), id);
  for (const name of [id, 'ms-', `ms-${id}x`, `ms-${id.toUpperCase()}`, `sandbox-${id}-run`]) assert.equal(sandboxOfMacMachine(name), null, name);
});

test('create, read, exec and delete; the channel\'s refusals keep their code and say whether there was room', async (t) => {
  const { mac, client } = await channel(t);
  const id = randomUUID();
  assert.equal(await client.machine(macMachineName(id)), null);
  assert.equal((await client.create(id, 'macos26-dev', 5_000)).ready, true);
  assert.equal((await client.create(id, 'macos26-dev', 5_000)).uid, id, 'the same create is the same machine');
  assert.deepEqual((await client.machines()).map((machine) => machine.uid), [id]);
  await assert.rejects(client.create(randomUUID(), 'macos26-dev', 5_000), refusedWith('MACHINE_LIMIT', true));

  const out: Buffer[] = [];
  const status = await client.exec(macMachineName(id), { command: ['status'], onStdout: (chunk) => out.push(chunk) });
  assert.deepEqual(await status.done, { exitCode: 0 });
  assert.equal((JSON.parse(Buffer.concat(out).toString()) as { profile: string }).profile, 'macos26-dev');
  const err: Buffer[] = [];
  const kill = await client.exec(macMachineName(id), { command: ['kill', 'nothing'], onStderr: (chunk) => err.push(chunk) });
  assert.deepEqual(await kill.done, { exitCode: 125 });
  assert.match(Buffer.concat(err).toString(), /^orbit-mac-channel: no command/);

  await client.delete(id, 5_000);
  await client.delete(id, 5_000); // gone already: gone
  assert.equal(mac.machines.size, 0);
  mac.consoleLocked = true;
  await assert.rejects(client.create(id, 'macos26-dev', 5_000), refusedWith('CONSOLE_LOCKED', false));
  mac.consoleLocked = false;
  mac.createFails = { status: 502, code: 'NETWORK_UNCONFINED', message: 'The guest reached 192.168.1.1.' };
  await assert.rejects(client.create(id, 'macos26-dev', 5_000), refusedWith('NETWORK_UNCONFINED', false));
  await assert.rejects(client.exec(macMachineName(id), { command: ['status'] }), /NOT_FOUND/);
});

test('a token others may read is not sent, and an unreachable Mac says whether anything was asked of it', async (t) => {
  const { mac, client } = await channel(t);
  const unreachable = (connected: boolean, said: RegExp) => (error: unknown) => {
    assert.ok(error instanceof MacChannelUnreachable, String(error));
    assert.deepEqual([error.connected, macHasNoRoom(error)], [connected, !connected]);
    assert.match(error.message, said);
    return true;
  };
  chmodSync(mac.host.tokenSecret, 0o644);
  await assert.rejects(client.info(), unreachable(false, /only its owner can read/));
  chmodSync(mac.host.tokenSecret, 0o600);
  assert.equal((await client.info()).instanceId, 'mac-1');
  mac.hold = true;
  await assert.rejects(client.create(randomUUID(), 'macos26-dev', 200), unreachable(true, /no answer within 0\.2 s/));
  await mac.down();
  await assert.rejects(client.info(), unreachable(false, /did not answer/));
});

test('free slots: what runs, what was promised, and why a Mac may offer none', async (t) => {
  const { mac, hosts } = await channel(t);
  mac.maxMachines = 2;
  const [a, b] = [randomUUID(), randomUUID()];
  const free = (promised: string[]) => hosts.free('mac-1', 'macos26-dev', promised);
  assert.equal(await free([]), 2);
  assert.equal(await free([a]), 1);
  assert.equal(await hosts.create('mac-1', a, 'macos26-dev'), null);
  assert.equal(await free([a]), 1, 'a promised one that is there counts once');
  assert.equal(await free([a, b]), 0);
  mac.consoleLocked = null;
  assert.equal(await free([]), 0);
  assert.match(hosts.unusable('mac-1', await hosts.channel('mac-1').info(), 'macos26-dev')!, /in an unknown state/);
  mac.consoleLocked = false;
  mac.baked = false;
  assert.equal(await free([]), 0);
  assert.match(hosts.unusable('mac-1', await hosts.channel('mac-1').info(), 'macos26-dev')!, /no clean state/);
  const info = await hosts.channel('mac-1').info();
  assert.match(hosts.unusable('mac-1', { ...info, instanceId: 'another' }, 'macos26-dev')!, /says it is "another"/);
});

test('a slow create is answered later, and its failure is told once', async (t) => {
  const { mac, hosts } = await channel(t);
  const id = randomUUID();
  const answered = new Promise<string>((resolve) => { hosts.onAnswer = resolve; });
  mac.hold = true;
  mac.createFails = { status: 502, code: 'BOOT_TIMEOUT', message: 'The guest did not answer.' };
  assert.equal(await hosts.create('mac-1', id, 'macos26-dev'), null, 'it goes on');
  assert.equal((await hosts.machinesOn('mac-1').get(macMachineName(id)))?.status?.phase, 'Pending');
  mac.letGo();
  assert.equal(await answered, id);
  assert.equal(await hosts.machinesOn('mac-1').get(macMachineName(id)), null);
  assert.equal((hosts.takeRefusal(id) as MacChannelError).code, 'BOOT_TIMEOUT');
  assert.equal(hosts.takeRefusal(id), null);
});

test('a silent Mac keeps its machines for five minutes of being asked, and a gap in the asking starts it again', async (t) => {
  const { mac, hosts, clock } = await channel(t);
  const id = randomUUID();
  await hosts.create('mac-1', id, 'macos26-dev');
  const read = () => hosts.machinesOn('mac-1').get(macMachineName(id));
  const later = (ms: number) => { clock.now = new Date(clock.now.getTime() + ms); };
  await mac.down();
  await assert.rejects(read(), /did not answer/);
  await assert.rejects(read(), /is not answering/, 'it is not asked again at once');
  later(MAC_LOST_AFTER_MS);
  await assert.rejects(read(), /did not answer/, 'one failed read long ago is not a silence since');
  for (let waited = 0; waited < MAC_LOST_AFTER_MS - 30_000; waited += 30_000) {
    later(30_000);
    await assert.rejects(read(), /did not answer/);
  }
  later(30_000);
  assert.equal(await read(), null);
  await mac.up();
  later(30_000);
  assert.equal((await read())?.metadata.uid, id, 'back, it says what it still runs');
  assert.equal(await hosts.machinesOn(null).get(macMachineName(id)), null);
});
