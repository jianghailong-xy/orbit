import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RunEventType } from '@orbit/shared';
import {
  buildRecapTask,
  enqueueRecap,
  estimateTokens,
  fitRecapActivity,
  generateRecap,
  parseRecap,
  recapAfterSettle,
  recapEnabled,
  recapSkipReason,
  recapWindowStart,
  RECAP_CONCURRENCY,
  RECAP_EVENT_CHARS,
  RECAP_INPUT_TOKEN_BUDGET,
  RECAP_MAX_CHARS,
  RECAP_MIN_INTERVAL_MS,
  sanitizeRecap,
} from './recap';

// Recap is off without the server's DeepSeek key; the gate tests below run with one.
process.env.DEEPSEEK_API_KEY ??= 'test-key';

const NOW = new Date('2026-10-10T12:00:00Z');

function restoreEnv(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

/** A one-line event, the shape the recap pass renders. */
function event(seq: number, text: string, type: string = RunEventType.ASSISTANT) {
  return { seq, type, payload: { text } };
}

/** `count` events, seq 1..count, each long enough to exercise the per-event clip. */
function events(count: number, chars = 40) {
  return Array.from({ length: count }, (_, i) => event(i + 1, `step-${i + 1} ${'x'.repeat(chars)}`));
}

interface StoredSession {
  recapText: string | null;
  recapAt: Date | null;
  recapEventSeq: number | null;
  recapClaimedAt: Date | null;
  lastTurnOutcome?: string | null;
}

interface FakeDbInit {
  session?: Partial<StoredSession>;
  events?: Array<{ seq: number; type: string; payload: unknown }>;
  /** Runs as a pass sends its claim, before the row is read for it: where another apiserver's pass lands. */
  beforeClaim?: (stored: StoredSession) => void;
}

/**
 * Prisma's own reading of the clauses a pass sends: a column equal to a value (null matching null,
 * a Date by its instant), `lte`, and AND/OR of those. A column the clause does not name is no
 * filter at all; the id is the one session the fake holds.
 */
function matches(row: Record<string, unknown>, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([key, clause]) => {
    if (key === 'id') return true;
    if (key === 'AND') return (clause as Array<Record<string, unknown>>).every((part) => matches(row, part));
    if (key === 'OR') return (clause as Array<Record<string, unknown>>).some((part) => matches(row, part));
    const value = row[key];
    if (clause instanceof Date) return value instanceof Date && value.getTime() === clause.getTime();
    if (clause !== null && typeof clause === 'object' && 'lte' in clause) {
      return value instanceof Date && value.getTime() <= (clause as { lte: Date }).lte.getTime();
    }
    return value === clause;
  });
}

/**
 * The two tables a recap pass touches, with the CAS the write is: `updateMany` updates only a row
 * still at the cursor the pass read, exactly as the `where` Prisma builds would. `writes` are the
 * recap's own writes; `window` the claims of the two-minute window and their giving back.
 */
function fakeDb(init: FakeDbInit = {}) {
  const stored: StoredSession = {
    recapText: null,
    recapAt: null,
    recapEventSeq: null,
    recapClaimedAt: null,
    lastTurnOutcome: null,
    ...init.session,
  };
  const rows = init.events ?? [];
  const writes: Array<{ where: Record<string, unknown>; data: Record<string, unknown> }> = [];
  const window: Array<{ where: Record<string, unknown>; data: Record<string, unknown> }> = [];
  let claims = 0;
  const db = {
    session: {
      findFirst: async ({ select }: { select: Record<string, boolean> }) => {
        const out: Record<string, unknown> = {};
        for (const key of Object.keys(select)) out[key] = (stored as unknown as Record<string, unknown>)[key];
        return out;
      },
      updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        ('recapText' in data ? writes : window).push({ where, data });
        if (data.recapClaimedAt instanceof Date && claims++ === 0) init.beforeClaim?.(stored);
        if (!matches(stored as unknown as Record<string, unknown>, where)) return { count: 0 };
        Object.assign(stored, data);
        return { count: 1 };
      },
    },
    runEvent: {
      count: async ({ where }: { where: { type: { in: string[] } } }) =>
        rows.filter((row) => where.type.in.includes(row.type)).length,
      findMany: async ({ where, take }: { where: { seq: { gt: number }; type: { in: string[] } }; take: number }) => {
        return rows
          .filter((row) => row.seq > where.seq.gt && where.type.in.includes(row.type))
          .sort((a, b) => b.seq - a.seq)
          .slice(0, take)
          .map((row) => ({ seq: row.seq, type: row.type, payload: row.payload }));
      },
    },
  };
  return { db: db as never, stored, writes, window };
}

function textResponse(content: string): Response {
  return { ok: true, json: async () => ({ choices: [{ message: { content } }] }) } as Response;
}

test('the token estimate is pessimistic on wide scripts and caps the activity at the budget', () => {
  assert.equal(estimateTokens(''), 0);
  assert.equal(estimateTokens('a'.repeat(4)), 1);
  assert.equal(estimateTokens('中'.repeat(4)), 4);

  const budget = 1_000;
  const activity = fitRecapActivity(events(100, RECAP_EVENT_CHARS), budget);
  // The newest events are what a settled session's recap is about; the oldest fall out first.
  assert.ok(estimateTokens(activity.text) <= budget, 'the activity must stay inside the budget');
  assert.equal(activity.lastSeq, 100);
  assert.match(activity.text, /^ASSISTANT: step-/);
  assert.match(activity.text, /step-100 /);
  assert.doesNotMatch(activity.text, /step-90 /);
});

test('an activity with nothing to send covers no seq', () => {
  const activity = fitRecapActivity(
    [
      { seq: 1, type: RunEventType.ASSISTANT, payload: { text: '   ' } },
      { seq: 2, type: RunEventType.TOOL_USE, payload: { input: {} } },
    ],
    8_000,
  );
  assert.deepEqual(activity, { text: '', lastSeq: null });
});

test('a stored recap is one capped line, and a wrapped or fenced answer is still read', () => {
  assert.equal(sanitizeRecap('  fixed   the bug\nand shipped it  '), 'fixed the bug and shipped it');
  assert.equal(sanitizeRecap(''), undefined);
  assert.equal(sanitizeRecap(42), undefined);
  const long = sanitizeRecap('x'.repeat(200))!;
  assert.equal(long.length, RECAP_MAX_CHARS);
  assert.ok(long.endsWith('…'));

  assert.equal(parseRecap('Fixed the login flow, tests pass.'), 'Fixed the login flow, tests pass.');
  assert.equal(parseRecap('{"recap": "Shipped the migration."}'), 'Shipped the migration.');
  assert.equal(parseRecap('```\nShipped the fix.\n```'), 'Shipped the fix.');
  assert.equal(parseRecap('   '), undefined);
});

test('the task carries the previous recap before the new activity', () => {
  assert.equal(
    buildRecapTask('Earlier: parsed the schema.', 'USER: go on\nASSISTANT: done'),
    'Previous recap:\nEarlier: parsed the schema.\n\nNew activity:\nUSER: go on\nASSISTANT: done',
  );
  assert.equal(buildRecapTask(null, 'USER: go on'), 'New activity:\nUSER: go on');
});

test('the throttle window skips a settle within two minutes of the last recap', () => {
  const fresh = { recapAt: new Date(NOW.getTime() - 60_000) };
  assert.equal(recapSkipReason(fresh, 10, { now: NOW }), 'throttled');
  assert.equal(recapSkipReason(fresh, 10, { now: NOW, finalize: true }), null);
  assert.equal(recapSkipReason({ recapAt: new Date(NOW.getTime() - 121_000) }, 10, { now: NOW }), null);
  assert.equal(recapSkipReason({ recapAt: null }, 10, { now: NOW }), null);
});

test('a session with fewer than four events is never recapped', () => {
  assert.equal(recapSkipReason({ recapAt: null }, 3, { now: NOW }), 'too-few-events');
  assert.equal(recapSkipReason({ recapAt: null }, 4, { now: NOW }), null);
});

test('ORBIT_RECAP_ENABLED=0 turns every path off before anything is read or asked', async () => {
  const original = process.env.ORBIT_RECAP_ENABLED;
  process.env.ORBIT_RECAP_ENABLED = '0';
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (() => {
    calls += 1;
    return Promise.resolve(textResponse('never asked'));
  }) as typeof fetch;
  try {
    assert.equal(recapEnabled(), false);
    assert.equal(recapSkipReason({ recapAt: null }, 100, { now: NOW }), 'disabled');

    const { db, writes } = fakeDb({ events: events(10) });
    const outcome = await generateRecap({ db, sessionId: 's1' });
    assert.deepEqual(outcome, { written: false, reason: 'disabled' });
    await recapAfterSettle({ db, sessionId: 's1' });
    assert.deepEqual(await enqueueRecap({ db, sessionId: 's1' }), { written: false, reason: 'disabled' });
    assert.equal(calls, 0);
    assert.equal(writes.length, 0);
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnv('ORBIT_RECAP_ENABLED', original);
  }
});

test('a settle inside the throttle window writes nothing and asks nobody', async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = 'test-key';
  let calls = 0;
  globalThis.fetch = (() => {
    calls += 1;
    return Promise.resolve(textResponse('should never be asked'));
  }) as typeof fetch;
  try {
    const { db, writes } = fakeDb({
      session: { recapAt: new Date(NOW.getTime() - 30_000) },
      events: events(10),
    });
    assert.deepEqual(await generateRecap({ db, sessionId: 's1' }, { now: NOW }), {
      written: false,
      reason: 'throttled',
    });
    assert.equal(calls, 0);
    assert.equal(writes.length, 0);
    // A finalize is the recap the session keeps: it ignores the window.
    assert.equal(
      (await generateRecap({ db, sessionId: 's1', finalize: true }, { now: NOW })).written,
      true,
    );
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnv('DEEPSEEK_API_KEY', originalKey);
  }
});

test('a pass a person asked for ignores the window, and nothing else', async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = 'test-key';
  const { db, stored } = fakeDb({
    session: { recapText: 'Earlier.', recapAt: new Date(NOW.getTime() - 30_000), recapEventSeq: 2 },
    events: events(10),
  });
  globalThis.fetch = (() => Promise.resolve(textResponse('Refreshed by hand.'))) as typeof fetch;
  try {
    assert.deepEqual(await generateRecap({ db, sessionId: 's1', force: true }, { now: NOW, retries: 0 }), {
      written: true,
      recapText: 'Refreshed by hand.',
      recapEventSeq: 10,
    });
    assert.equal(stored.recapAt, NOW);
    assert.equal(recapSkipReason({ recapAt: NOW }, 10, { now: NOW }), 'throttled',
      'the window it just spent is closed again for the next settle');
    // The person's pass is still the deployment's switch and the session's own floor: a refresh
    // buys past the two-minute wait, and nothing else.
    const original = process.env.ORBIT_RECAP_ENABLED;
    process.env.ORBIT_RECAP_ENABLED = '0';
    try {
      assert.deepEqual(await generateRecap({ db, sessionId: 's1', force: true }), {
        written: false,
        reason: 'disabled',
      });
    } finally {
      restoreEnv('ORBIT_RECAP_ENABLED', original);
    }
    const thin = fakeDb({ session: { recapAt: NOW }, events: events(3) });
    assert.deepEqual(await generateRecap({ db: thin.db, sessionId: 's1', force: true }), {
      written: false,
      reason: 'too-few-events',
    });
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnv('DEEPSEEK_API_KEY', originalKey);
  }
});

test('a pass assembles the prompt, holds the 8k ceiling and compare-and-sets the cursor', async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = 'test-key';
  let body:
    | { model: string; max_tokens: number; response_format?: unknown; messages: { role: string; content: string }[] }
    | undefined;
  globalThis.fetch = ((_input: unknown, init: { body: string }) => {
    body = JSON.parse(init.body) as typeof body;
    return Promise.resolve(textResponse('Fixed the login flow; tests pass. Next: ship it.'));
  }) as typeof fetch;
  try {
    // A long backlog in a wide script: the pass must both clip and fall back to the newest events.
    const backlog = Array.from({ length: 300 }, (_, i) => event(i + 1, `步骤 ${i + 1} ${'改'.repeat(RECAP_EVENT_CHARS)}`));
    const { db, stored, writes } = fakeDb({
      session: { recapText: 'Earlier: parsed the schema.', recapEventSeq: 2, recapAt: null },
      events: backlog,
    });

    const outcome = await generateRecap({ db, sessionId: 's1' }, { now: NOW, retries: 0 });

    assert.deepEqual(outcome, {
      written: true,
      recapText: 'Fixed the login flow; tests pass. Next: ship it.',
      recapEventSeq: 300,
    });
    assert.equal(stored.recapText, 'Fixed the login flow; tests pass. Next: ship it.');
    assert.equal(stored.recapAt, NOW);
    assert.equal(stored.recapEventSeq, 300);
    assert.deepEqual(writes[0].where, { id: 's1', recapEventSeq: 2 });

    const [system, task] = body!.messages;
    assert.equal(body!.model, 'deepseek-chat', 'the server key is spent on the fixed cheap model');
    assert.equal(body!.response_format, undefined, 'the recap is plain text, not a JSON object');
    assert.match(system!.content, /SAME language as the conversation/);
    assert.match(system!.content, new RegExp(`At most ${RECAP_MAX_CHARS} characters`));
    assert.match(task!.content, /^Previous recap:\nEarlier: parsed the schema\.\n\nNew activity:\n/);
    assert.ok(
      estimateTokens(system!.content) + estimateTokens(task!.content) <= RECAP_INPUT_TOKEN_BUDGET,
      'the whole request must stay inside the 8k ceiling',
    );
    assert.match(task!.content, /步骤 300/, 'the newest event is what the recap is about');
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnv('DEEPSEEK_API_KEY', originalKey);
  }
});

test('without a server key recap is off: no provider is asked and nothing is written', async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.DEEPSEEK_API_KEY;
  delete process.env.DEEPSEEK_API_KEY;
  let calls = 0;
  globalThis.fetch = (() => {
    calls += 1;
    return Promise.resolve(textResponse('never asked'));
  }) as typeof fetch;
  try {
    assert.equal(recapEnabled(), false);
    const { db, writes } = fakeDb({ events: events(8) });
    assert.deepEqual(await generateRecap({ db, sessionId: 's1' }, { now: NOW, retries: 0 }), { written: false, reason: 'disabled' });
    assert.deepEqual(await enqueueRecap({ db, sessionId: 's1', force: true }), { written: false, reason: 'disabled' });
    await recapAfterSettle({ db, sessionId: 's1' });
    assert.equal(calls, 0);
    assert.equal(writes.length, 0);
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnv('DEEPSEEK_API_KEY', originalKey);
  }
});

test('a provider 4xx is a silent skip: no write, no throw, bounded retries', async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = 'test-key';
  let calls = 0;
  let cancelled = 0;
  globalThis.fetch = (() => {
    calls += 1;
    return Promise.resolve({
      ok: false,
      body: {
        cancel: async () => {
          cancelled += 1;
        },
      },
    } as unknown as Response);
  }) as typeof fetch;
  try {
    const { db, stored, writes } = fakeDb({ events: events(10) });
    const outcome = await generateRecap({ db, sessionId: 's1' }, { now: NOW, retries: 1, backoffMs: 0 });

    assert.deepEqual(outcome, { written: false, reason: 'llm-failed' });
    assert.equal(calls, 2, 'the attempt is retried, then given up');
    assert.equal(cancelled, 2);
    assert.equal(stored.recapText, null);
    assert.equal(stored.recapEventSeq, null);
    assert.equal(writes.length, 0);
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnv('DEEPSEEK_API_KEY', originalKey);
  }
});

test('a provider that refuses the connection or answers with junk is a silent skip too', async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = 'test-key';
  const { db, stored, writes } = fakeDb({ events: events(10) });
  const shapes: Array<() => Promise<Response>> = [
    () => Promise.reject(new Error('connect ECONNREFUSED 127.0.0.1:1')),
    () => Promise.resolve({ ok: true, json: async () => { throw new SyntaxError('not JSON'); } } as unknown as Response),
  ];
  try {
    for (const shape of shapes) {
      globalThis.fetch = (() => shape()) as typeof fetch;
      assert.deepEqual(await generateRecap({ db, sessionId: 's1' }, { now: NOW, retries: 0 }), {
        written: false,
        reason: 'llm-failed',
      });
    }
    assert.equal(stored.recapText, null);
    assert.equal(writes.length, 0);
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnv('DEEPSEEK_API_KEY', originalKey);
  }
});

test('a hung provider is bounded by the timeout and writes nothing', async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = 'test-key';
  let signal: AbortSignal | undefined;
  globalThis.fetch = ((_input: unknown, init: { signal: AbortSignal }) => {
    signal = init.signal;
    // Deliberately ignore abort and never settle: the explicit race must still release the pass.
    return new Promise<Response>(() => undefined);
  }) as typeof fetch;
  try {
    const { db, stored, writes } = fakeDb({ events: events(10) });
    const startedAt = Date.now();
    const outcome = await generateRecap({ db, sessionId: 's1' }, { now: NOW, retries: 0, timeoutMs: 20 });

    assert.deepEqual(outcome, { written: false, reason: 'llm-failed' });
    assert.equal(signal?.aborted, true);
    assert.ok(Date.now() - startedAt < 2_000, 'the timeout bounds the pass without waiting on the fetch');
    assert.equal(stored.recapText, null);
    assert.equal(writes.length, 0);
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnv('DEEPSEEK_API_KEY', originalKey);
  }
});

test('a pass that loses the cursor race to another writer concedes without writing', async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = 'test-key';
  const { db, stored, writes } = fakeDb({ session: { recapEventSeq: 5 }, events: events(12) });
  globalThis.fetch = (() => {
    // The other pass lands while this one is waiting on the model: the cursor moves on.
    stored.recapEventSeq = 12;
    return Promise.resolve(textResponse('Stale by construction.'));
  }) as typeof fetch;
  try {
    let told = 0;
    const outcome = await generateRecap({ db, sessionId: 's1', onWritten: () => { told += 1; } }, { now: NOW, retries: 0 });

    assert.deepEqual(outcome, { written: false, reason: 'cas-lost' });
    assert.equal(told, 0, 'a pass that wrote nothing tells nobody it did');
    assert.equal(writes.length, 1);
    assert.deepEqual(writes[0].where, { id: 's1', recapEventSeq: 5 });
    assert.equal(stored.recapText, null, 'the newer pass keeps its recap');
    assert.equal(stored.recapEventSeq, 12);
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnv('DEEPSEEK_API_KEY', originalKey);
  }
});

test('a pass with nothing new to fold in asks nobody', async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = 'test-key';
  let calls = 0;
  globalThis.fetch = (() => {
    calls += 1;
    return Promise.resolve(textResponse('unreached'));
  }) as typeof fetch;
  try {
    const { db, writes } = fakeDb({ session: { recapEventSeq: 10 }, events: events(10) });
    assert.deepEqual(await generateRecap({ db, sessionId: 's1' }, { now: NOW }), {
      written: false,
      reason: 'no-events',
    });
    assert.equal(calls, 0);
    assert.equal(writes.length, 0);
    // The settle's gate counts events rather than reading them, so it still queues a pass, and the
    // pass is what finds nothing new.
    await recapAfterSettle({ db, sessionId: 's1' });
    assert.equal(calls, 0);
    assert.equal(writes.length, 0);
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnv('DEEPSEEK_API_KEY', originalKey);
  }
});

test('a settle asks for a pass when one is due, and for nothing a gate refuses', async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = 'test-key';
  let calls = 0;
  globalThis.fetch = (() => {
    calls += 1;
    return Promise.resolve(textResponse('Settled: the suite passes.'));
  }) as typeof fetch;
  try {
    let told = 0;
    const onWritten = () => { told += 1; };
    const due = fakeDb({ events: events(10) });
    await recapAfterSettle({ db: due.db, sessionId: 's-due', onWritten });
    assert.equal(calls, 1, 'a due settle reaches the provider');
    assert.equal(due.stored.recapText, 'Settled: the suite passes.', 'and resolves once the pass wrote');
    assert.equal(told, 1, 'and the pass that wrote says so, for the clients drawing the session');

    const thin = fakeDb({ events: events(3) });
    await recapAfterSettle({ db: thin.db, sessionId: 's-thin', onWritten });
    assert.equal(calls, 1, 'a session with too little to say asks nobody');
    assert.equal(thin.writes.length, 0);
    assert.equal(told, 1);

    const broken = { session: { findFirst: async () => { throw new Error('database is down'); } } } as never;
    await recapAfterSettle({ db: broken, sessionId: 's-broken' });
    assert.deepEqual(await generateRecap({ db: broken, sessionId: 's-broken' }), { written: false, reason: 'error' });
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnv('DEEPSEEK_API_KEY', originalKey);
  }
});

test('a settle the window skipped asks once more when the window closes', async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = 'test-key';
  let calls = 0;
  globalThis.fetch = (() => {
    calls += 1;
    return Promise.resolve(textResponse('Caught up with the last turn.'));
  }) as typeof fetch;
  try {
    // The last pass wrote just under two minutes ago, so the window closes in a moment.
    const { db, stored } = fakeDb({
      session: { recapText: 'Before the last turn.', recapAt: new Date(Date.now() - (RECAP_MIN_INTERVAL_MS - 200)) },
      events: events(10),
    });
    let told = 0;
    const onWritten = () => { told += 1; };
    await recapAfterSettle({ db, sessionId: 's-trailing', onWritten });
    // A second turn settles inside the same window: the pass the first one asked for covers it.
    await recapAfterSettle({ db, sessionId: 's-trailing', onWritten });
    assert.equal(calls, 0, 'a settle inside the window reaches no provider then');
    assert.equal(stored.recapText, 'Before the last turn.');

    const deadline = Date.now() + 5_000;
    while (stored.recapText === 'Before the last turn.' && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.equal(stored.recapText, 'Caught up with the last turn.', 'the recap catches up once the window closes');
    assert.equal(stored.recapEventSeq, 10, 'covering every event the skipped settles left behind');
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(calls, 1, 'one pass for both skipped settles');
    assert.equal(told, 1, 'and the late pass tells the clients itself: no settle is left to carry it');
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnv('DEEPSEEK_API_KEY', originalKey);
  }
});

test('the window opens at the last recap or at a pass\'s claim since, whichever is later', () => {
  const earlier = new Date(NOW.getTime() - 90_000);
  assert.equal(recapWindowStart({ recapAt: null, recapClaimedAt: null }), null);
  assert.equal(recapWindowStart({ recapAt: earlier }), earlier, 'a row read without the claim is its recap');
  assert.equal(recapWindowStart({ recapAt: null, recapClaimedAt: NOW }), NOW);
  assert.equal(recapWindowStart({ recapAt: earlier, recapClaimedAt: NOW }), NOW, 'a pass still asking holds it');
  assert.equal(recapWindowStart({ recapAt: NOW, recapClaimedAt: earlier }), NOW);
  assert.equal(recapSkipReason({ recapAt: null, recapClaimedAt: new Date(NOW.getTime() - 30_000) }, 10, { now: NOW }),
    'throttled', 'a claim inside the window throttles a settle as a recap does');
  assert.equal(recapSkipReason({ recapAt: null, recapClaimedAt: new Date(NOW.getTime() - RECAP_MIN_INTERVAL_MS) }, 10,
    { now: NOW }), null, 'and one two minutes old does not');
});

test('a pass that obeys the window claims it before it asks, and the recap it writes keeps the claim', async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = 'test-key';
  let claimedWhenAsked: Date | null | undefined;
  const { db, stored, window } = fakeDb({ session: { recapAt: new Date(NOW.getTime() - RECAP_MIN_INTERVAL_MS) }, events: events(10) });
  globalThis.fetch = (() => {
    claimedWhenAsked = stored.recapClaimedAt;
    return Promise.resolve(textResponse('Claimed, then written.'));
  }) as typeof fetch;
  try {
    const outcome = await generateRecap({ db, sessionId: 's1' }, { now: NOW, retries: 0 });

    assert.equal(outcome.written, true);
    assert.equal(claimedWhenAsked, NOW, 'the window was claimed before the model was asked');
    assert.deepEqual(window.map((w) => w.data), [{ recapClaimedAt: NOW }], 'one claim, and nothing given back');
    assert.equal(stored.recapClaimedAt, NOW);
    assert.equal(stored.recapAt, NOW, 'so the window opens where it always did: at the recap written');
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnv('DEEPSEEK_API_KEY', originalKey);
  }
});

test('a pass whose window another pass claimed asks nobody, whether it read the claim or met it', async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = 'test-key';
  let calls = 0;
  globalThis.fetch = (() => {
    calls += 1;
    return Promise.resolve(textResponse('should never be asked'));
  }) as typeof fetch;
  try {
    // Read: another apiserver's pass claimed the window 30 s ago and is still asking.
    const read = fakeDb({ session: { recapClaimedAt: new Date(NOW.getTime() - 30_000) }, events: events(10) });
    assert.deepEqual(await generateRecap({ db: read.db, sessionId: 's1' }, { now: NOW }), { written: false, reason: 'throttled' });
    assert.equal(read.window.length, 0, 'a claim it read is not even tried');

    // Met: the other pass claims between this pass's read and its own claim.
    const met = fakeDb({
      events: events(10),
      beforeClaim: (row) => {
        row.recapClaimedAt = new Date(NOW.getTime() - 1_000);
      },
    });
    assert.deepEqual(await generateRecap({ db: met.db, sessionId: 's1' }, { now: NOW }), { written: false, reason: 'throttled' });
    assert.equal(calls, 0, 'neither asked a model');
    assert.equal(met.stored.recapClaimedAt?.getTime(), NOW.getTime() - 1_000, 'and the other pass keeps its claim');
    assert.equal(met.writes.length, 0);
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnv('DEEPSEEK_API_KEY', originalKey);
  }
});

test('a pass that writes nothing gives its claim back, so the window stands where the last recap left it', async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = 'test-key';
  const recapAt = new Date(NOW.getTime() - 5 * 60_000);
  try {
    globalThis.fetch = (() => Promise.resolve({ ok: false, body: { cancel: async () => undefined } } as unknown as Response)) as typeof fetch;
    const failed = fakeDb({ session: { recapAt, recapEventSeq: 2 }, events: events(10) });
    assert.deepEqual(await generateRecap({ db: failed.db, sessionId: 's1' }, { now: NOW, retries: 0 }), {
      written: false,
      reason: 'llm-failed',
    });
    assert.deepEqual(failed.window.map((w) => w.data), [{ recapClaimedAt: NOW }, { recapClaimedAt: null }]);
    assert.deepEqual(failed.window[1].where, { id: 's1', recapClaimedAt: NOW }, 'only its own claim');
    assert.equal(failed.stored.recapClaimedAt, null);
    assert.equal(recapSkipReason(failed.stored, 10, { now: NOW }), null, 'the next settle may ask at once, as before');

    // Lost the cursor to a pass that ignores the window (a finalize): given back as well.
    const lost = fakeDb({ session: { recapAt, recapEventSeq: 2 }, events: events(10) });
    globalThis.fetch = (() => {
      lost.stored.recapEventSeq = 10;
      return Promise.resolve(textResponse('Stale by construction.'));
    }) as typeof fetch;
    assert.deepEqual(await generateRecap({ db: lost.db, sessionId: 's1' }, { now: NOW, retries: 0 }), {
      written: false,
      reason: 'cas-lost',
    });
    assert.equal(lost.stored.recapClaimedAt, null);
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnv('DEEPSEEK_API_KEY', originalKey);
  }
});

test('a finalize and a person\'s refresh neither obey a claim nor take one', async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = 'test-key';
  globalThis.fetch = (() => Promise.resolve(textResponse('The recap the session keeps.'))) as typeof fetch;
  try {
    const held = new Date(NOW.getTime() - 10_000);
    for (const flags of [{ finalize: true }, { force: true }]) {
      const { db, stored, window } = fakeDb({ session: { recapClaimedAt: held }, events: events(10) });
      assert.equal((await generateRecap({ db, sessionId: 's1', ...flags }, { now: NOW, retries: 0 })).written, true);
      assert.equal(window.length, 0);
      assert.equal(stored.recapClaimedAt, held, 'the other pass\'s claim is still its own to give back');
    }
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnv('DEEPSEEK_API_KEY', originalKey);
  }
});

test('a settle whose pass meets another pass\'s claim asks once more when that window closes', async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = 'test-key';
  let calls = 0;
  globalThis.fetch = (() => {
    calls += 1;
    return Promise.resolve(textResponse('Caught up after the other pass.'));
  }) as typeof fetch;
  try {
    // The window is open when the settle reads it, and another apiserver's pass claims it just
    // before this one does — with the claim two minutes old less 200 ms, so it closes in a moment.
    const { db, stored } = fakeDb({
      events: events(10),
      beforeClaim: (row) => {
        row.recapClaimedAt = new Date(Date.now() - (RECAP_MIN_INTERVAL_MS - 200));
      },
    });
    await recapAfterSettle({ db, sessionId: 's-met' });
    assert.equal(calls, 0, 'the pass that met the claim asked nobody');

    const deadline = Date.now() + 5_000;
    while (stored.recapText === null && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.equal(stored.recapText, 'Caught up after the other pass.', 'its settle is covered once that window closes');
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnv('DEEPSEEK_API_KEY', originalKey);
  }
});

test('queued recaps bound how many passes are in flight at once', async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = 'test-key';
  const release: Array<() => void> = [];
  let active = 0;
  let maxActive = 0;
  globalThis.fetch = (() =>
    new Promise<Response>((resolve) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      release.push(() => {
        active -= 1;
        resolve(textResponse('queued recap'));
      });
    })) as typeof fetch;
  try {
    let settled = 0;
    const jobs = Array.from({ length: 5 }, (_, i) => {
      const { db } = fakeDb({ events: events(10) });
      const job = enqueueRecap({ db, sessionId: `s${i}` }, { now: NOW, retries: 0 });
      void job.then(() => {
        settled += 1;
      });
      return job;
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(release.length, RECAP_CONCURRENCY, 'only the queue width is in flight');
    // Every answer frees a slot, so the queue keeps starting the jobs still waiting.
    while (settled < jobs.length) {
      await new Promise((resolve) => setImmediate(resolve));
      for (const answer of release.splice(0)) answer();
    }
    const outcomes = await Promise.all(jobs);
    assert.ok(outcomes.every((outcome) => outcome.written));
    assert.equal(maxActive, RECAP_CONCURRENCY);
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnv('DEEPSEEK_API_KEY', originalKey);
  }
});

test('a request followed by a failed turn with no change passes the error and turn outcome to the model', async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = 'test-key';
  let body: { messages: { role: string; content: string }[] } | undefined;
  globalThis.fetch = ((_input: unknown, init: { body: string }) => {
    body = JSON.parse(init.body) as typeof body;
    return Promise.resolve(textResponse('Failed to add dark mode: free usage limit reached.'));
  }) as typeof fetch;
  try {
    const { db, stored } = fakeDb({
      events: [
        { seq: 1, type: RunEventType.USER, payload: { text: 'Add a dark mode toggle to settings.' } },
        { seq: 2, type: RunEventType.ERROR, payload: { code: 'FREE_MODEL_UNAVAILABLE', message: 'Free usage limit reached.' } },
        { seq: 3, type: RunEventType.TURN_END, payload: { subtype: 'error' } },
        { seq: 4, type: RunEventType.USER, payload: { text: 'Please try again.' } },
        { seq: 5, type: RunEventType.ERROR, payload: { code: 'FREE_MODEL_UNAVAILABLE', message: 'Free usage limit reached.' } },
        { seq: 6, type: RunEventType.TURN_END, payload: { subtype: 'error' } },
        { seq: 7, type: RunEventType.USER, payload: { text: 'Try once more.' } },
        { seq: 8, type: RunEventType.ASSISTANT, payload: { text: 'Checking settings file.' } },
        { seq: 9, type: RunEventType.ERROR, payload: { code: 'FREE_MODEL_UNAVAILABLE', message: 'Free usage limit reached.' } },
        { seq: 10, type: RunEventType.TURN_END, payload: { subtype: 'error' } },
      ],
    });
    const outcome = await generateRecap({ db, sessionId: 's-failed' }, { now: NOW, retries: 0 });
    assert.equal(outcome.written, true);
    assert.equal(stored.recapEventSeq, 10);

    const [system, task] = body!.messages;
    assert.match(system!.content, /never state its requested work as done/i);
    assert.match(task!.content, /USER: Add a dark mode toggle to settings\./);
    assert.match(task!.content, /ERROR \[FREE_MODEL_UNAVAILABLE\]: Free usage limit reached\./);
    assert.match(task!.content, /TURN FAILED \(error\)/);
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnv('DEEPSEEK_API_KEY', originalKey);
  }
});

test('interrupted, cancelled, and partial failed turns render their real outcomes while success stays unchanged', () => {
  const interrupted = fitRecapActivity(
    [
      { seq: 1, type: RunEventType.USER, payload: { text: 'Refactor the parser.' } },
      { seq: 2, type: RunEventType.INTERRUPT, payload: {} },
      { seq: 3, type: RunEventType.INTERRUPT, payload: { reason: 'runner_restart' } },
      { seq: 4, type: RunEventType.TURN_END, payload: { subtype: 'interrupted' } },
    ],
    8_000,
  );
  assert.equal(
    interrupted.text,
    [
      'USER: Refactor the parser.',
      'TURN INTERRUPTED',
      'TURN INTERRUPTED (runner_restart)',
      'TURN INTERRUPTED',
    ].join('\n'),
  );

  const cancelled = fitRecapActivity(
    [
      { seq: 1, type: RunEventType.USER, payload: { text: 'Generate release notes.' } },
      { seq: 2, type: RunEventType.TURN_END, payload: { subtype: 'cancelled' } },
    ],
    8_000,
  );
  assert.equal(cancelled.text, 'USER: Generate release notes.\nTURN CANCELLED');

  const partialFailure = fitRecapActivity(
    [
      { seq: 1, type: RunEventType.USER, payload: { text: 'Update header and footer.' } },
      { seq: 2, type: RunEventType.TOOL_USE, payload: { name: 'Edit', input: { path: 'src/header.ts' } } },
      { seq: 3, type: RunEventType.ERROR, payload: { message: 'Provider overloaded.' } },
      { seq: 4, type: RunEventType.TURN_END, payload: { subtype: 'error_during_execution' } },
    ],
    8_000,
  );
  assert.equal(
    partialFailure.text,
    [
      'USER: Update header and footer.',
      'TOOL Edit {"path":"src/header.ts"}',
      'ERROR: Provider overloaded.',
      'TURN FAILED (error_during_execution)',
    ].join('\n'),
  );

  // A successful turn's TURN_END renders nothing, leaving successful activity byte-for-byte unchanged.
  const succeeded = fitRecapActivity(
    [
      { seq: 1, type: RunEventType.USER, payload: { text: 'Fix typo.' } },
      { seq: 2, type: RunEventType.ASSISTANT, payload: { text: 'Fixed the typo.' } },
      { seq: 3, type: RunEventType.TURN_END, payload: { subtype: 'success' } },
    ],
    8_000,
  );
  assert.equal(succeeded.text, 'USER: Fix typo.\nASSISTANT: Fixed the typo.');
  assert.equal(succeeded.lastSeq, 2);
});

test('an earlier successful recap is kept alongside a subsequent failed turn, and outcome events alone do not pass the floor', async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = 'test-key';
  let body: { messages: { role: string; content: string }[] } | undefined;
  globalThis.fetch = ((_input: unknown, init: { body: string }) => {
    body = JSON.parse(init.body) as typeof body;
    return Promise.resolve(textResponse('Fixed header spacing; footer update failed at usage limit.'));
  }) as typeof fetch;
  try {
    const { db } = fakeDb({
      session: { recapText: 'Fixed header spacing.', recapEventSeq: 4, recapAt: null },
      events: [
        { seq: 1, type: RunEventType.USER, payload: { text: 'Fix header spacing.' } },
        { seq: 2, type: RunEventType.ASSISTANT, payload: { text: 'Done.' } },
        { seq: 3, type: RunEventType.USER, payload: { text: 'Verify.' } },
        { seq: 4, type: RunEventType.ASSISTANT, payload: { text: 'Tests pass.' } },
        { seq: 5, type: RunEventType.USER, payload: { text: 'Update footer too.' } },
        { seq: 6, type: RunEventType.ERROR, payload: { message: 'Usage limit reached.' } },
        { seq: 7, type: RunEventType.TURN_END, payload: { subtype: 'error' } },
      ],
    });
    const outcome = await generateRecap({ db, sessionId: 's-after-ok' }, { now: NOW, retries: 0 });
    assert.equal(outcome.written, true);
    const [, task] = body!.messages;
    assert.equal(
      task!.content,
      [
        'Previous recap:',
        'Fixed header spacing.',
        '',
        'New activity:',
        'USER: Update footer too.',
        'ERROR: Usage limit reached.',
        'TURN FAILED (error)',
      ].join('\n'),
    );

    // 1 user + 3 outcome events = 4 rows, but only 1 substantive event: still too few.
    const thin = fakeDb({
      events: [
        { seq: 1, type: RunEventType.USER, payload: { text: 'Do something.' } },
        { seq: 2, type: RunEventType.ERROR, payload: { message: 'Failed.' } },
        { seq: 3, type: RunEventType.INTERRUPT, payload: {} },
        { seq: 4, type: RunEventType.TURN_END, payload: { subtype: 'error' } },
      ],
    });
    assert.deepEqual(await generateRecap({ db: thin.db, sessionId: 's-thin-fail' }, { now: NOW }), {
      written: false,
      reason: 'too-few-events',
    });
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnv('DEEPSEEK_API_KEY', originalKey);
  }
});

test('completed and unknown TURN_END subtypes are never treated as failures, and non-terminal errors before a successful end are suppressed', () => {
  const completed = fitRecapActivity(
    [
      { seq: 1, type: RunEventType.USER, payload: { text: 'Run the build.' } },
      { seq: 2, type: RunEventType.ASSISTANT, payload: { text: 'Build succeeded.' } },
      { seq: 3, type: RunEventType.TURN_END, payload: { subtype: 'completed' } },
    ],
    8_000,
  );
  assert.equal(completed.text, 'USER: Run the build.\nASSISTANT: Build succeeded.');
  assert.equal(completed.lastSeq, 2);

  const unknown = fitRecapActivity(
    [
      { seq: 1, type: RunEventType.USER, payload: { text: 'Check status.' } },
      { seq: 2, type: RunEventType.ASSISTANT, payload: { text: 'All checks green.' } },
      { seq: 3, type: RunEventType.TURN_END, payload: { subtype: 'custom_future_subtype' } },
    ],
    8_000,
  );
  assert.equal(unknown.text, 'USER: Check status.\nASSISTANT: All checks green.');
  assert.equal(unknown.lastSeq, 2);

  // e.g. cursor_acp.go:1639 / grok_acp.go:1628: mode-change ERROR before a turn that ends as completed.
  const recoveredError = fitRecapActivity(
    [
      { seq: 1, type: RunEventType.USER, payload: { text: 'Fix lint warning.' } },
      { seq: 2, type: RunEventType.ERROR, payload: { message: 'Could not change mode; retrying.' } },
      { seq: 3, type: RunEventType.ASSISTANT, payload: { text: 'Fixed the lint warning.' } },
      { seq: 4, type: RunEventType.TURN_END, payload: { subtype: 'completed' } },
    ],
    8_000,
  );
  assert.equal(recoveredError.text, 'USER: Fix lint warning.\nASSISTANT: Fixed the lint warning.');

  const recoveredSuccess = fitRecapActivity(
    [
      { seq: 1, type: RunEventType.USER, payload: { text: 'Fix lint warning.' } },
      { seq: 2, type: RunEventType.ERROR, payload: { message: 'Transient warning.' } },
      { seq: 3, type: RunEventType.ASSISTANT, payload: { text: 'Fixed the lint warning.' } },
      { seq: 4, type: RunEventType.TURN_END, payload: { subtype: 'success' } },
    ],
    8_000,
  );
  assert.equal(recoveredSuccess.text, 'USER: Fix lint warning.\nASSISTANT: Fixed the lint warning.');

  // An earlier turn's error followed by a failed turn stays visible.
  const failedWithError = fitRecapActivity(
    [
      { seq: 1, type: RunEventType.USER, payload: { text: 'Run migration.' } },
      { seq: 2, type: RunEventType.ERROR, payload: { message: 'Connection lost.' } },
      { seq: 3, type: RunEventType.TURN_END, payload: { subtype: 'error' } },
    ],
    8_000,
  );
  assert.equal(
    failedWithError.text,
    'USER: Run migration.\nERROR: Connection lost.\nTURN FAILED (error)',
  );
});

test('a Claude-shaped failed turn with subtype success and no ERROR event still reports LATEST TURN STATUS: FAILED from session.lastTurnOutcome', async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = 'test-key';
  let body: { messages: { role: string; content: string }[] } | undefined;
  globalThis.fetch = ((_input: unknown, init: { body: string }) => {
    body = JSON.parse(init.body) as typeof body;
    return Promise.resolve(textResponse('Latest turn failed due to authentication error.'));
  }) as typeof fetch;
  try {
    const { db } = fakeDb({
      session: { lastTurnOutcome: 'FAILED' },
      events: [
        { seq: 1, type: RunEventType.USER, payload: { text: 'Add export button.' } },
        { seq: 2, type: RunEventType.ASSISTANT, payload: { text: 'Checking export view.' } },
        { seq: 3, type: RunEventType.USER, payload: { text: 'Try again.' } },
        { seq: 4, type: RunEventType.ASSISTANT, payload: { text: 'Failed to authenticate.' } },
        { seq: 5, type: RunEventType.TURN_END, payload: { subtype: 'success' } },
      ],
    });
    const outcome = await generateRecap({ db, sessionId: 's-claude-failed' }, { now: NOW, retries: 0 });
    assert.equal(outcome.written, true);
    const [system, task] = body!.messages;
    assert.match(system!.content, /LATEST TURN STATUS: FAILED\/INTERRUPTED\/CANCELLED/);
    assert.match(task!.content, /LATEST TURN STATUS: FAILED$/);
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnv('DEEPSEEK_API_KEY', originalKey);
  }
});
