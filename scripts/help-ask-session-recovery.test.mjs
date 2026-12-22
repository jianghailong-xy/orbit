import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { uuidToBase62 } from '@orbit/shared';
import { sessionRecovery } from './help-ask-session-recovery.mjs';

test('30-minute session recovery before and after Why? on timestamped fixtures', async t => {
  const db = await PGlite.create();
  t.after(() => db.close());
  await db.exec(`CREATE TABLE help_ask_conversation(owner_id uuid, origin jsonb, created_at timestamp);
    CREATE TABLE session(id uuid, owner_id uuid);
    CREATE TABLE conversation_turn(session_id uuid, kind text, outcome text, answered_at timestamp);`);
  const owner = randomUUID();
  const rollout = new Date('2026-12-10T00:00Z');
  const time = minutes => new Date(+rollout + minutes * 60000).toISOString();
  async function observe(opened, recoveryMinutes, extra = {}) {
    const id = randomUUID();
    const origin = { surface: opened < 0 ? 'drawer' : 'failure-card', objectKind: 'session',
      objectId: opened < 0 ? uuidToBase62(id) : id, failureKind: 'session.waiting-to-resume' };
    await db.query('INSERT INTO session VALUES ($1, $2)', [id, owner]);
    for (const delta of [0, 1]) {
      await db.query('INSERT INTO help_ask_conversation VALUES ($1, $2, $3)', [extra.owner ?? owner, origin, time(opened + delta)]);
    }
    await db.query("INSERT INTO conversation_turn VALUES ($1, 'message', $2, $3)", [id, extra.outcome ?? 'ANSWERED', time(opened + recoveryMinutes)]);
  }
  await observe(-100, 30);
  await observe(-90, 31);
  await observe(10, 1);
  await observe(10, 30);
  await observe(10, 5, { outcome: 'FAILED' });
  await observe(10, 5, { owner: randomUUID() });
  await observe(175, 1); // The last window is still open at observation time.
  const result = await sessionRecovery(db, rollout, new Date(time(180)));
  assert.deepEqual(result, [
    { cohort: 'before', observed: 2, recovered: 1, percent: 50 },
    { cohort: 'after', observed: 3, recovered: 2, percent: 66.7 },
  ]);
  t.diagnostic('Fixture comparison: before 1/2 (50.0%), after 2/3 (66.7%); window 30 minutes.');
  assert.deepEqual((await sessionRecovery(db, rollout, rollout)).map(row => row.percent), [null, null]);
});
