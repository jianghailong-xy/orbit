import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ControlEventType } from './realtime';
import {
  WATCH_ATTENTION_EXPIRED_ACTIONS,
  WATCH_ATTENTION_STATES,
  WATCH_DEAD_LETTER_CODES,
  WATCH_QUIET_DEAD_LETTER_CODES,
  watchDeadLetterNeedsAttention,
} from './watch';

/**
 * The executable half of docs/watch-contract.md: it holds the frozen contract to its own rules so
 * the prose and contracts/watch.contract.json cannot drift apart before the Watch implementation
 * tasks read them. It checks the contract's internal consistency and coverage — it does NOT
 * evaluate predicates, because no evaluator exists yet; that is what the P1 tasks build against
 * these vectors.
 */

const ROOT = path.resolve(__dirname, '../../..');
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const readJson = (relative: string): any => JSON.parse(readFileSync(path.join(ROOT, relative), 'utf8'));
const CONTRACT = readJson('contracts/watch.contract.json');

const STATE_MACHINES = ['watch', 'target', 'delivery'] as const;

describe('watch contract', () => {
  it('is version 2, serves predicate versions 1 to 5, and points at a document that exists', () => {
    expect(CONTRACT.name).toBe('orbit.watch');
    expect(CONTRACT.contractVersion).toBe(2);
    expect(CONTRACT.predicateVersion).toBe(5);
    // The newest grammar is served, and so is every one before it: a stored predicate is decided under
    // the version it was requested with, so dropping one would strand every watch written under it.
    expect(CONTRACT.servedPredicateVersions).toEqual([1, 2, 3, 4, 5]);
    expect(Object.keys(CONTRACT.grammar.versions)).toEqual(['1', '2', '3', '4', '5']);
    expect(existsSync(path.join(ROOT, CONTRACT.doc))).toBe(true);
  });

  it('decides a job\'s silence from the two session columns the runner\'s reports keep, and says what it is not', () => {
    const leaf = CONTRACT.leaves.SESSION_JOB_NO_OUTPUT_FOR;
    expect(leaf.targetKind).toBe('SESSION');
    expect(leaf.sinceVersion).toBe(3);
    // The running set and the last-output instants ingestion writes; no output text, no shell, no log.
    expect(leaf.sourceColumns).toEqual(['session.running_bg_jobs', 'session.running_bg_job_activity']);
    expect(leaf.decidedBy).toMatch(/next_evaluate_at/u);
    // Its shortest window is a limit of its own, and no shorter than the version-2 stall's.
    expect(leaf.params).toMatch(/minNoOutputSeconds\.\.maxTtlSeconds/u);
    expect(CONTRACT.limits.minNoOutputSeconds).toBeGreaterThanOrEqual(CONTRACT.limits.minNoProgressSeconds);
    // Every vector that asks it states what the job's rows say, so a reader can rebuild them.
    const asked = CONTRACT.vectors.filter((v: any) => 'SESSION_JOB_NO_OUTPUT_FOR' in v.expect);
    expect(asked.map((v: any) => v.id)).toEqual(expect.arrayContaining([
      'job-quiet-past-the-window', 'job-output-within-the-window', 'silent-runner-is-heard-as-silence', 'ended-job-is-not-quiet',
    ]));
    for (const v of asked) {
      expect(Array.isArray(v.given.jobs), `${v.id} names no jobs`).toBe(true);
      expect(v.given.params.seconds, `${v.id}'s window is out of range`).toBeGreaterThanOrEqual(CONTRACT.limits.minNoOutputSeconds);
    }
    // And no shell in the grammar it joined.
    expect(CONTRACT.grammar.notes[0]).toMatch(/No shell/u);
  });

  it('introduces every later leaf under a served version', () => {
    for (const [name, leaf] of Object.entries<any>(CONTRACT.leaves)) {
      const since = leaf.sinceVersion ?? 1;
      expect(CONTRACT.servedPredicateVersions, `${name} arrives in an unserved version`).toContain(since);
      // A leaf that takes parameters says what they are, and none of the version-1 leaves takes any.
      if (since === 1) expect(leaf.params, `${name} is a version-1 leaf with params`).toBeUndefined();
    }
  });

  it('declares every leaf against a watchable target kind and named source columns', () => {
    const watchable: string[] = CONTRACT.watchableTargetKinds;
    expect(watchable.length).toBeGreaterThan(0);
    for (const [name, leaf] of Object.entries<any>(CONTRACT.leaves)) {
      expect(watchable, `${name} targets a non-watchable kind`).toContain(leaf.targetKind);
      expect(leaf.definition, `${name} has no definition`).toBeTruthy();
      expect(leaf.sourceColumns.length, `${name} names no source columns`).toBeGreaterThan(0);
    }
  });

  it.each(STATE_MACHINES)('has a consistent %s state machine', (machine) => {
    const sm = CONTRACT.states[machine];
    const values: string[] = sm.values;

    expect(values).toContain(sm.initial);
    for (const terminal of sm.terminal ?? []) expect(values).toContain(terminal);

    for (const t of sm.transitions) {
      expect(values, `${machine}: unknown from-state ${t.from}`).toContain(t.from);
      expect(values, `${machine}: unknown to-state ${t.to}`).toContain(t.to);
      expect(t.trigger, `${machine}: ${t.from}->${t.to} has no trigger`).toBeTruthy();
    }

    // A terminal state is one nothing leaves. A transition out of one would mean the word is a lie.
    for (const terminal of sm.terminal ?? []) {
      const leaving = sm.transitions.filter((t: any) => t.from === terminal);
      expect(leaving, `${machine}: ${terminal} is terminal but has outgoing transitions`).toEqual([]);
    }

    // Every declared state must be reachable, or it is vocabulary nothing can ever produce.
    const reached = new Set<string>([sm.initial]);
    for (let i = 0; i < values.length; i += 1) {
      for (const t of sm.transitions) if (reached.has(t.from)) reached.add(t.to);
    }
    expect([...values].sort(), `${machine}: unreachable states`).toEqual([...reached].sort());
  });

  it('carries at least 12 uniquely named vectors, each with a stated reason', () => {
    const vectors: any[] = CONTRACT.vectors;
    expect(vectors.length).toBeGreaterThanOrEqual(12);
    const ids = vectors.map((v) => v.id);
    expect(new Set(ids).size, 'vector ids are not unique').toBe(ids.length);
    for (const v of vectors) {
      expect(v.given, `${v.id} has no given`).toBeTruthy();
      expect(v.expect, `${v.id} has no expectation`).toBeTruthy();
      expect(v.why, `${v.id} does not say why it matters`).toBeTruthy();
    }
  });

  it('exercises every declared leaf in at least one vector', () => {
    const serialized = JSON.stringify(CONTRACT.vectors);
    for (const name of Object.keys(CONTRACT.leaves)) {
      expect(serialized.includes(name), `no vector exercises ${name}`).toBe(true);
    }
  });

  it('only expects refusals and states the contract declares', () => {
    const codes: string[] = CONTRACT.refusals.map((r: any) => r.code);
    expect(new Set(codes).size).toBe(codes.length);
    for (const v of CONTRACT.vectors) {
      if (v.expect.refusal) expect(codes, `${v.id}`).toContain(v.expect.refusal);
      if (v.expect.watchState) expect(CONTRACT.states.watch.values, `${v.id}`).toContain(v.expect.watchState);
      if (v.expect.targetState) expect(CONTRACT.states.target.values, `${v.id}`).toContain(v.expect.targetState);
    }
  });

  it('keeps the TTL window and delivery budget ordered', () => {
    const l = CONTRACT.limits;
    expect(l.minTtlSeconds).toBeLessThan(l.defaultTtlSeconds);
    expect(l.defaultTtlSeconds).toBeLessThanOrEqual(l.maxTtlSeconds);
    expect(l.maxDeliveryAttempts).toBeGreaterThan(1);
    expect(l.maxPredicateDepth).toBeGreaterThanOrEqual(2);
  });

  it('announces a watch by its id alone, under the name the control plane actually ships', () => {
    const announces = CONTRACT.factSource.announces;
    // The contract names an event; the enum is what the server sends. Drift between them would be a
    // contract describing a channel nobody is on.
    expect(announces.event).toBe(ControlEventType.WATCH_CHANGED);
    // The whole payload. A watch's state, its targets, their states, the snapshot and the Match
    // reason are all redacted elsewhere (deliveryGuards.redaction) and none of them may reach an
    // event the server pushes unasked to every one of an owner's tabs.
    expect(announces.payload).toEqual(['id']);
    // And it stays an accelerant: the moment anything decides from it, factSource's own invariant
    // ("dropping every hint changes only latency") stops being true of this contract.
    expect(announces.correctness).toMatch(/Nothing depends on it/u);
  });

  it('records that the durable session trigger does not cover every leaf it would need to', () => {
    // If migration 0133's column list is ever widened to completed_at, this contract's claim that
    // the sweep is load-bearing stops being true and has to be rewritten deliberately.
    const columns: string[] = CONTRACT.factSource.coverageGap.sessionTriggerColumns;
    expect(columns).toEqual(['status', 'deleted_at', 'merge_status']);
    expect(columns).not.toContain('completed_at');
    expect(CONTRACT.factSource.authoritative).toMatch(/PostgreSQL/u);
  });

  it('builds every agent await preset from declared leaves of its own target kind, inside the grammar', () => {
    const surface = CONTRACT.agentSurface;
    const check = (term: any, depth: number): string[] => {
      expect(depth, 'a preset nests deeper than the grammar allows').toBeLessThanOrEqual(CONTRACT.limits.maxPredicateDepth);
      if (CONTRACT.aggregations.includes(term.kind)) {
        expect(Object.keys(term).sort()).toEqual(['kind', 'leaf', 'over']);
        expect(CONTRACT.targetSelectors).toContain(term.over);
        expect(Object.keys(CONTRACT.leaves)).toContain(term.leaf);
        return [term.leaf];
      }
      expect(CONTRACT.composites, `unknown predicate kind ${term.kind}`).toContain(term.kind);
      expect(Object.keys(term).sort()).toEqual(['kind', 'operands']);
      expect(term.operands.length).toBeGreaterThan(0);
      expect(term.operands.length).toBeLessThanOrEqual(CONTRACT.limits.maxOperandsPerComposite);
      return term.operands.flatMap((operand: any) => check(operand, depth + 1));
    };
    for (const [tool, family] of Object.entries<any>(surface.awaitPresets)) {
      expect(surface.tools, `${tool} is not one of the agent tools`).toContain(tool);
      expect(CONTRACT.watchableTargetKinds).toContain(family.targetKind);
      expect(Object.keys(family.until), `${tool}'s default is not one of its presets`).toContain(family.default);
      for (const [until, predicate] of Object.entries<any>(family.until)) {
        for (const leaf of check(predicate, 1)) {
          expect(CONTRACT.leaves[leaf].targetKind, `${tool} ${until} reads ${leaf}`).toBe(family.targetKind);
        }
      }
    }
    // The request agents make most, "all of these tasks settled or any one failed", is the default.
    const headline = CONTRACT.vectors.find((v: any) => v.id === 'all-terminal-or-any-failed');
    const tasks = surface.awaitPresets.task_await;
    expect(tasks.until[tasks.default]).toEqual(headline.given.predicate);
    // session_create(wait) and session_await wait by default for nothing executing and nothing armed to wake
    // the session, so a child that ended its turn with its own job or subagent still running is not done.
    expect(surface.sessionCreateWait.watch.predicate).toEqual({ kind: 'ALL', over: 'ALL_TARGETS', leaf: 'SESSION_QUIESCENT' });
    const sessions = surface.awaitPresets.session_await;
    expect(JSON.stringify(sessions.until[sessions.default])).toContain('SESSION_QUIESCENT');
    // The older presets stay, each with the meaning it was published with.
    expect(sessions.until.ALL_SETTLED).toEqual({ kind: 'ALL', over: 'ALL_TARGETS', leaf: 'SESSION_TURN_SETTLED' });
    expect(Object.keys(surface.release.outcomes).sort()).toEqual(
      ['ALREADY_WOKEN', 'CANCELLED', 'NOTHING_OWED', 'WAKE_NOT_QUEUED', 'WAKE_WITHDRAWN'],
    );
  });

  it('names exactly one effect per action kind', () => {
    const kinds = CONTRACT.actions.map((a: any) => a.kind);
    expect(new Set(kinds).size).toBe(kinds.length);
    for (const a of CONTRACT.actions) expect(a.effect, `${a.kind} has no effect`).toBeTruthy();
  });

  it('says for every terminal state whether the session waiting on the watch is told, each end under its own turn key', () => {
    const resume = CONTRACT.actions.find((a: any) => a.kind === 'RESUME_SESSION');
    const delivered: Record<string, { clientTurnId: string; payload: string[] }> = resume.endTurns.delivered;
    const notDelivered: Record<string, string> = resume.endTurns.notDelivered;
    // MATCHED is the one end not listed: the Match's own wake tells the session, under the generation key.
    const classified = [...Object.keys(delivered), ...Object.keys(notDelivered)];
    expect([...classified, 'MATCHED'].sort(), 'a terminal state is unclassified, or classified twice').toEqual(
      [...CONTRACT.states.watch.terminal].sort(),
    );
    const keys = [resume.idempotency.clientTurnId, ...Object.values(delivered).map((end) => end.clientTurnId)];
    expect(new Set(keys).size, 'two wakes share a turn key').toBe(keys.length);
    for (const [state, end] of Object.entries(delivered)) {
      expect(end.clientTurnId, `${state}'s key could be read as a generation`).toMatch(/^watch:<watchId>:[a-z]+$/u);
      expect(end.payload.slice(0, 2), `${state}'s turn does not name the watch and its end`).toEqual(['watchId', 'state']);
    }
    // Contract §7: a revoked watch's turn names its end and nothing about what it watched.
    expect(delivered.REVOKED.payload).toEqual(['watchId', 'state']);
    for (const state of classified) {
      const told = state in delivered;
      const pinned = CONTRACT.vectors.some(
        (v: any) => v.expect.watchState === state && typeof v.expect.delivery === 'string' && (v.expect.delivery === 'none') !== told,
      );
      expect(pinned, `no vector pins whether ${state} tells the waiting session`).toBe(true);
    }
  });

  it('says of every dead-letter code whether it needs attention, and shared raises exactly those', () => {
    const codes: Record<string, { retryable: boolean; needsAttention: unknown }> = CONTRACT.deliveryGuards.deadLetterCodes;
    expect(Object.keys(codes)).toEqual([...WATCH_DEAD_LETTER_CODES]);
    for (const [code, entry] of Object.entries(codes)) {
      expect(typeof entry.needsAttention, `${code} does not say whether it needs attention`).toBe('boolean');
    }
    // The web raises through this constant, and OrbitKit's WatchContractTests reads the same table.
    expect(Object.keys(codes).filter((code) => codes[code].needsAttention === false)).toEqual([
      ...WATCH_QUIET_DEAD_LETTER_CODES,
    ]);
    // A dead letter somebody could still redrive is never a quiet one.
    for (const code of WATCH_QUIET_DEAD_LETTER_CODES) expect(codes[code].retryable, code).toBe(false);
  });

  it('raises a dead letter by the code heading its lastError', () => {
    const dead = (lastError: string | null, attempts = 1) => ({ state: 'DEAD_LETTER' as const, lastError, attempts });
    // As a real server wrote it: the wake left the observer's queue unrun because it was withdrawn.
    expect(
      watchDeadLetterNeedsAttention(
        dead("WAKE_WITHDRAWN: the wake was withdrawn from the observer session's queue before a runner took it", 0),
      ),
    ).toBe(false);
    expect(
      watchDeadLetterNeedsAttention(
        dead('OBSERVER_TURN_INTERRUPTED: the observer session was interrupted before a runner took its queued wake'),
      ),
    ).toBe(true);
    // A code counts only where it heads the error; the same word further along is prose.
    expect(watchDeadLetterNeedsAttention(dead('TURN_REFUSED: WAKE_WITHDRAWN: no'))).toBe(true);
    expect(watchDeadLetterNeedsAttention(dead(null, 8))).toBe(true);
    expect(watchDeadLetterNeedsAttention({ state: 'DELIVERED', lastError: null, attempts: 0 })).toBe(false);
  });

  it('says which watches need attention, and shared transcribes exactly those', () => {
    const attention = CONTRACT.attention;
    expect(attention.states).toEqual([...WATCH_ATTENTION_STATES]);
    expect(attention.expiredActions).toEqual([...WATCH_ATTENTION_EXPIRED_ACTIONS]);
    // Filed by its state only once the watch has ended: a live one is read whole by its own state instead.
    for (const state of attention.states) expect(CONTRACT.states.watch.terminal, state).toContain(state);
    // An expiry needs attention exactly for an action whose end reaches nobody: RESUME_SESSION is told under its own
    // turn key, and NOTIFY_USER has no waiting session to tell (actions RESUME_SESSION endTurns).
    const told: string[] = CONTRACT.actions
      .filter((action: any) => action.endTurns?.delivered?.EXPIRED)
      .map((action: any) => action.kind);
    expect(attention.expiredActions).toEqual(
      CONTRACT.actions.map((action: any) => action.kind).filter((kind: string) => !told.includes(kind)),
    );
    // A read of them all, with a cap written down: the point of it is not depending on the newest list.
    expect(attention.read.route).toBe('GET /api/watches?needsAttention=true');
    expect(attention.read.limit).toBeGreaterThan(0);
  });
});
