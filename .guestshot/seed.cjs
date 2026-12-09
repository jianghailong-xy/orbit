// TEMPORARY evidence probe: the rows a guest view reads, written as the apiserver itself would hold them. The owner
// is the bootstrap account (Lin Wei); the guest (Ravi Shah) signs in with the same password. Session A is idle with
// an Auto permission mode and four turns, one of them the guest's own; session B is a second shared session where the
// guest has already used the day's 100 ✦ Optimize (D4), so the next press is the real route's 429.
const { randomUUID } = require('node:crypto');
const api = process.argv[2];
// The apiserver's own client (Prisma 7 with its pg driver adapter), as the pg specs open it.
const { prismaClientFor } = require(`${api}/dist/prisma/prisma-client.js`);
const db = prismaClientFor(process.env.DATABASE_URL);
(async () => {
  const owner = await db.user.findFirstOrThrow({ where: { email: 'lin@guestshot.test' } });
  const guest = await db.user.create({
    data: { id: randomUUID(), email: 'ravi@guestshot.test', name: 'Ravi Shah', passwordHash: owner.passwordHash },
  });
  const runnerId = randomUUID();
  const workspaceId = randomUUID();
  await db.runner.create({
    data: { id: runnerId, ownerId: owner.id, name: 'lin-macbook', tokenHash: `guestshot-${runnerId}`, status: 'ONLINE',
            lastHeartbeatAt: new Date(), capabilities: [], capabilitiesReportedAt: new Date() },
  });
  await db.workspace.create({ data: { id: workspaceId, ownerId: owner.id, runnerId, name: 'reports', enabled: true } });
  const mine = { source: 'ORBIT_GUEST', name: guest.name };
  const at = (min) => new Date(Date.now() - min * 60_000);
  const session = async (title, mode, turns) => {
    const id = randomUUID();
    await db.session.create({
      data: { id, ownerId: owner.id, creatorId: owner.id, workspaceId, assignedRunnerId: runnerId, title, prompt: title,
              provider: 'claude', providerBuiltin: true, model: 'claude-opus-4-1', permissionMode: mode,
              dispatchOrigin: 'USER', turnState: null, numTurns: 2, engineTurnActive: false,
              runtimeSessionId: randomUUID(), startedAt: at(40) },
    });
    await db.runEvent.createMany({
      data: turns.map(([type, text, sender], i) => ({
        sessionId: id, seq: i + 1, type, createdAt: at(30 - i * 5),
        payload: sender ? { text, externalSender: sender } : { text },
      })),
    });
    const row = await db.sessionGuest.create({ data: { sessionId: id, ownerId: owner.id, userId: guest.id } });
    return { id, row: row.id };
  };
  const a = await session('Flaky export tests', 'auto', [
    ['user', "The weekly report's CSV export test fails about one run in five. Can you find out why?"],
    ['assistant', "It's a race: the export reads the report before its last batch is written. I made the test wait for the write, and 5 of 5 runs now pass."],
    ['user', 'Could you also check the PDF export? It flakes on my machine too.', mine],
    ['assistant', 'The PDF export has the same race. Do you want me to fix it the same way and open a pull request?'],
  ]);
  const b = await session('Release notes for 2.4', 'acceptEdits', [
    ['user', 'Draft the release notes for 2.4 from the merged pull requests.'],
    ['assistant', 'Here is a first draft, grouped into Features, Fixes and Internal. The CSV and PDF export fixes are under Fixes.'],
  ]);
  const today = new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00.000Z');
  await db.sessionGuest.update({ where: { id: b.row }, data: { optimizerDay: today, optimizerUsesOnDay: 100 } });
  console.log(`SESSION_A=${a.id}\nSESSION_B=${b.id}`);
  await db.$disconnect();
})().catch((e) => { console.error(e); process.exit(1); });
