import { TaskStatus } from '@orbit/shared';
import {
  LANDED_RESULTS,
  // A full ref as a merge receipt spells `target_branch`: the runner reports a branch, not a ref.
  // The landing module's, not a second copy — this file and the panorama both fold refs the same
  // way, and two spellings of that fold is two answers to "did it land".
  branchNameSql,
  deliveredNothingOfItsOwn,
  deliveredNothingOfItsOwnSql,
  type DeliveredNothingFacts,
  LandingReceiptFacts,
  landingBranchesFor,
  taskLanding,
  workOnProjectRepository,
  workOnProjectRepositorySql,
  workStillMovingSql,
} from '../projects/project-criterion-landing';
import { successorChain, TASK_SUPERSESSION_MAX_HOPS, taskNotRetiredSql } from './task-supersession';
import {
  VERIFICATION_EPOCH_GATES_NEEDING_A_HUMAN,
  VerificationEpochEntry,
  VerificationEpochGate,
  verificationEpochOpenSql,
} from './verification-dependency';

/**
 * Where a task sits relative to its prerequisites (the tasks it `dependsOn`). Derived
 * live from the prerequisites' current rows — never stored — so it always reflects the
 * current graph (cf. TasksService.withRunning, which derives `running` the same way).
 *
 *   - no prerequisites                     -> NONE
 *   - any prerequisite CANCELLED / FAILED  -> BLOCKED_FAILED  (terminal failure; needs a human)
 *   - every prerequisite satisfied         -> READY
 *   - otherwise (some still OPEN / IN_PROGRESS) -> BLOCKED (waiting)
 * A prerequisite left at OPEN (e.g. a retryable run hiccup, see reclaimStalledTask) keeps
 * its dependents BLOCKED until it's retried; an explicit CANCELLED or a genuine FAILED run
 * escalates to BLOCKED_FAILED.
 *
 * "Satisfied" was `status === DONE` and nothing else, which is right for work and wrong for a
 * CHECK: a verification task goes DONE when its run ends, whatever it concluded, so a FAIL used to
 * release everything downstream of it. §13.3 DEP answers that from the subject's PASS epoch
 * instead, and `verificationEpochGate` carries which clause said no — see
 * `verification-dependency.ts`.
 */
export type DependencyState = 'NONE' | 'READY' | 'BLOCKED' | 'BLOCKED_FAILED';

/**
 * One prerequisite as this reduction reads it.
 *
 * `verificationGate` is null for an ordinary prerequisite AND for a check whose subject's PASS
 * epoch is open — in both cases the row's own status is the whole answer. It is non-null only when
 * a check is DONE (or on its way there) without a current pass behind it, which is the one case
 * where a `DONE` prerequisite must NOT read as satisfied.
 */
export interface DependencyPrerequisiteFact {
  status: TaskStatus;
  verificationGate?: VerificationEpochGate | null;
  /**
   * `[K5]`: this gate will not resolve without somebody acting — see `verificationLiveness`.
   *
   * Additive, and read only to move an answer from BLOCKED to BLOCKED_FAILED. A caller that does
   * not set it gets exactly the behaviour it had before the field existed, which is what keeps the
   * three spellings of §13.3 (this reduction, the SQL sweep and the chain walk) in agreement about
   * SATISFACTION while only one of them speaks about liveness.
   */
  verificationGateStalled?: boolean;
  /**
   * §2.5 J9: has this prerequisite's work LANDED on its project's integration line?
   *
   * Additive, and absent reads as "nothing to land" — which is what a prerequisite outside a
   * project, one that ran no branch, and every prerequisite of a project that has not started
   * integrating all are (§8.4 C2). Only `false` holds a dependent back, so a caller that does not gather this
   * gets exactly the behaviour it had before the field existed.
   *
   * It is a separate field from `status` because the two answer different questions and fail
   * differently. DONE says the acceptance command agreed with its exit code — inside the task's own
   * worktree, on a branch, with no statement about where that work IS. A dependent started on that
   * alone runs on a baseline that does not contain the thing it depends on.
   */
  landed?: boolean;
  /**
   * The prerequisite this fact is about: the task whose landing `landed` reads — the tail of its
   * successor chain. Additive, and read only to word J9's refusal (§10.9), never to decide it.
   */
  taskId?: string;
}

export function computeDependencyState(
  prerequisites: readonly DependencyPrerequisiteFact[],
): DependencyState {
  if (prerequisites.length === 0) return 'NONE';
  if (prerequisites.some((p) => p.status === TaskStatus.CANCELLED || p.status === TaskStatus.FAILED))
    return 'BLOCKED_FAILED';
  // A check that concluded NO — or that has no live check left to conclude anything — is terminal
  // in exactly the way a CANCELLED prerequisite is: nothing mechanical advances it, and the
  // sentence a person needs is "go and fix this", not "come back later". Every other gate is a
  // wait, and resolves as the check runs.
  if (prerequisites.some((p) => p.verificationGate != null
    && VERIFICATION_EPOCH_GATES_NEEDING_A_HUMAN.has(p.verificationGate)))
    return 'BLOCKED_FAILED';
  // `[K5]` / `[H0V2]` observation 1. The static set above names the gates that are terminal by
  // their own value; this names the ones that are terminal by the FACTS behind them — a check that
  // is DONE with no verdict, a PASS with no revision to apply, a run that was taken away. The
  // module's own promise about the remainder ("everything else resolves on its own as the check
  // runs") is false for exactly those, and reporting them as an ordinary wait is how a project
  // sits stopped with every liveness check green.
  if (prerequisites.some((p) => p.verificationGateStalled === true)) return 'BLOCKED_FAILED';
  // §2.5 J9: DONE and verified, AND its work is on the line this project integrates into. A wait
  // rather than a refusal — BLOCKED and not BLOCKED_FAILED — because nobody has to do anything
  // about it: the platform lands the prerequisite and the landing receipt releases this task
  // (J10). Telling a person to go and fix something would be advice to intervene in a step that
  // is already under way.
  if (prerequisites.every((p) => p.status === TaskStatus.DONE
    && p.verificationGate == null
    && p.landed !== false))
    return 'READY';
  return 'BLOCKED';
}

/**
 * The same rule as `computeDependencyState`, decided from tallies instead of from one entry per
 * prerequisite — for the callers that count in SQL because hydrating a row per edge is exactly the
 * fan-out they exist to avoid.
 *
 * It lives here, beside the rule it restates, so the two cannot drift apart unnoticed;
 * `task-dependencies.spec.ts` proves they agree on every combination of tallies.
 */
export function dependencyStateFromCounts(counts: {
  /** How many prerequisites the task has at all. Zero is what makes the state `NONE`. */
  prerequisites: number;
  /** Of those, how many are CANCELLED or FAILED — terminal, so waiting will not clear them. */
  terminal: number;
  /** Of those, how many are DONE. */
  done: number;
  /**
   * Of those, how many still have work to land (§2.5 J9) — the tally of `landed === false`.
   *
   * Additive, and absent reads as zero, which is what a caller that counts nothing but statuses
   * has always meant. It is counted over ALL prerequisites rather than over the DONE ones, because
   * that is the cheaper thing to count in SQL and the two cannot differ: a prerequisite that is
   * not DONE already makes this BLOCKED through `done`.
   */
  unlanded?: number;
  /**
   * Of those, how many are held by §13.3 DEP's epoch — the tally of `verificationGate != null`,
   * which is a prerequisite whose check has not opened a current PASS.
   *
   * Additive on the same terms as `unlanded`, and it has to be here for the same reason: the
   * project graph answers from counts, and a count that knew only about statuses drew READY on a
   * task whose prerequisite's check had concluded FAIL — while every door that starts it said
   * `BLOCKED_FAILED` or `BLOCKED`. A wait, not a refusal: the check runs, or somebody re-runs it.
   */
  unverified?: number;
  /**
   * Of those, how many are held by an epoch NOTHING will open without a person
   * (`VERIFICATION_EPOCH_GATES_NEEDING_A_HUMAN`, and the stalls `verificationLiveness` finds).
   *
   * A second tier rather than a second count of the same thing: `BLOCKED_FAILED` is what a person
   * is told to go and fix, and only these earn it.
   *
   * Not derivable from `unverified` — a FAIL and a check still running are both "not verified" and
   * are not the same answer — so the two are counted apart and both are optional.
   */
  stalled?: number;
}): DependencyState {
  if (counts.prerequisites === 0) return 'NONE';
  if (counts.terminal > 0) return 'BLOCKED_FAILED';
  // §13.3 DEP, in the order `computeDependencyState` asks it: the gates a person has to clear
  // first, then the ones that are only a wait.
  if ((counts.stalled ?? 0) > 0) return 'BLOCKED_FAILED';
  if ((counts.unverified ?? 0) > 0) return 'BLOCKED';
  // A wait and not a refusal, for the reason `computeDependencyState` gives one clause over: the
  // platform lands the prerequisite and the landing receipt releases this task (J10), so there is
  // nothing for a person to go and fix.
  if ((counts.unlanded ?? 0) > 0) return 'BLOCKED';
  return counts.done === counts.prerequisites ? 'READY' : 'BLOCKED';
}

/** The prerequisite facts for a set of plain statuses — no check among them. */
export function statusPrerequisites(
  statuses: readonly TaskStatus[],
): DependencyPrerequisiteFact[] {
  return statuses.map((status) => ({ status }));
}

/**
 * What to tell a person whose run was refused because of this prerequisite gate.
 *
 * One sentence per clause, because "prerequisites are not complete" on a check that concluded FAIL
 * is the message that let the incident run: it names a wait, and what happened was a refusal.
 */
export function verificationGateMessage(gate: VerificationEpochGate): string {
  switch (gate) {
    case 'VERIFICATION_FAILED':
      return 'its verification concluded FAIL — fix what it found and re-run the check';
    case 'VERIFICATION_INCONCLUSIVE':
      return 'its verification concluded INCONCLUSIVE — re-run the check';
    case 'NO_LIVE_VERIFICATION':
      return 'every verification of it was cancelled or replaced — file one that can conclude';
    case 'VERIFICATION_IN_FLIGHT':
      return 'its verification has not concluded yet';
    case 'VERDICT_ABSENT':
      return 'its verification finished without recording a verdict';
    case 'VERDICT_UNREVISIONED':
      return 'its verdict predates revision tracking — re-run the check to record a new one';
    case 'RUN_NOT_SETTLED':
      return 'its verification run has not finished naturally yet';
    case 'SUBJECT_NOT_DONE':
      return 'the work it verified is not DONE any more';
  }
}

/** A task may be executed only when it has no unmet prerequisites. */
export function canRun(state: DependencyState): boolean {
  return state === 'NONE' || state === 'READY';
}

/**
 * The gate a prerequisite's epoch imposes on THIS dependent, or null if it imposes none.
 *
 * Exported so the callers that need to SAY which clause refused (Run Now, the batch path, the
 * planner's skip reason) read the same answer the satisfaction test did, self-exemption included.
 */
export function dependencyEpochGate(
  prerequisiteId: string,
  epochOf: ReadonlyMap<string, VerificationEpochEntry> | undefined,
  dependentVerifiesTaskId?: string | null,
): VerificationEpochGate | null {
  const entry = epochOf?.get(prerequisiteId);
  if (!entry || entry.gate == null) return null;
  // The waiting task is itself a check of this epoch's subject: it cannot be made to wait for the
  // conclusion it exists to reach.
  if (dependentVerifiesTaskId != null && entry.subjectTaskId === dependentVerifiesTaskId) return null;
  return entry.gate;
}

/**
 * `[K5]`: does that same gate need somebody to act, rather than time to pass?
 *
 * A sibling of `dependencyEpochGate` and not a field on its return, because it has to observe the
 * SAME self-exemption: a check waiting on its own subject is not gated at all, so it is not stalled
 * either — telling a person to go and unstick a check that is about to conclude the thing it is
 * waiting for would be advice to break it.
 */
export function dependencyEpochStalled(
  prerequisiteId: string,
  epochOf: ReadonlyMap<string, VerificationEpochEntry> | undefined,
  dependentVerifiesTaskId?: string | null,
): boolean {
  if (dependencyEpochGate(prerequisiteId, epochOf, dependentVerifiesTaskId) == null) return false;
  return epochOf?.get(prerequisiteId)?.stalled === true;
}

/** A dependency edge: `taskId` (the dependent) waits on `dependsOnTaskId` (the prerequisite). */
export interface DependencyEdge {
  taskId: string;
  dependsOnTaskId: string;
}

/**
 * Would adding "`taskId` depends on `dependsOnTaskId`" close a cycle in the existing
 * graph? A self-edge is a trivial cycle. Otherwise a cycle forms iff the prerequisite
 * already (transitively) depends on the dependent — i.e. following dependency edges
 * (dependent -> prerequisite) from `dependsOnTaskId` can reach `taskId`. We must keep
 * the graph a DAG so the completion-triggered runner can never loop forever.
 */
export function wouldCreateCycle(
  edges: DependencyEdge[],
  taskId: string,
  dependsOnTaskId: string,
): boolean {
  if (taskId === dependsOnTaskId) return true;
  const adjacency = new Map<string, string[]>();
  for (const e of edges) {
    const list = adjacency.get(e.taskId);
    if (list) list.push(e.dependsOnTaskId);
    else adjacency.set(e.taskId, [e.dependsOnTaskId]);
  }
  const seen = new Set<string>();
  const stack = [dependsOnTaskId];
  while (stack.length) {
    const node = stack.pop()!;
    if (node === taskId) return true;
    if (seen.has(node)) continue;
    seen.add(node);
    const next = adjacency.get(node);
    if (next) stack.push(...next);
  }
  return false;
}

/** Would atomically replacing one task's prerequisites with `dependsOnTaskIds` form a cycle? */
export function wouldReplacementCreateCycle(
  edges: DependencyEdge[],
  taskId: string,
  dependsOnTaskIds: string[],
): boolean {
  // The old outgoing edges disappear as part of the replacement, so validate against
  // the graph that will remain. Every proposed edge starts at the same task; a cycle
  // exists iff any proposed prerequisite can already reach that task.
  const retainedEdges = edges.filter((edge) => edge.taskId !== taskId);
  return dependsOnTaskIds.some((dependsOnTaskId) =>
    wouldCreateCycle(retainedEdges, taskId, dependsOnTaskId),
  );
}

/**
 * §13.6 SU9: is a PREREQUISITE satisfied, when the attempt it names was replaced?
 *
 * A dependency edge points at an attempt. When that attempt is superseded the work did not stop —
 * it moved to the successor — and the edge, which nobody re-pointed, still names the old row. Read
 * literally (`status = 'DONE'`) it is a prerequisite that can never complete: the old attempt will
 * never be dispatched again, so every task downstream of it is blocked for good, and the project
 * idles with no blocker and nothing to act on. That is the same silent shape this whole unit is
 * about, reached through the relation instead of through the status.
 *
 * So the edge is followed to the END of the supersession chain and answered from there: the work
 * this dependency is waiting on is whatever attempt currently holds it.
 *
 * Fail-closed in every case where the chain cannot be trusted:
 *
 *   - a cycle or an over-long chain (`successorChain` reports `truncated`) — the walk found data
 *     0128's trigger says is unwritable, and guessing about it is worse than waiting;
 *   - a successor this snapshot cannot see — a project-scoped read may not infer a row it did not
 *     read, the same rule an unknown prerequisite already follows;
 *   - `SUCCESSOR_DELETED` (retired with no pointer) and `ABANDONED` — nothing took the work over,
 *     so nothing will complete it. The edge stays unsatisfied and a person has to decide.
 *
 * §13.3 DEP rides on the same walk: `epochOf` carries, per task id, whose PASS epoch that row
 * belongs to and why it is not open, and a non-null gate makes `DONE` stop meaning satisfied. It is
 * applied to the CHAIN TAIL as well as to the named row for the same reason SU9 walks at all — the
 * attempt that currently holds the work is the one whose epoch decides. Omitted (or absent for an
 * id) reads as "nothing checks this", which is what most prerequisites are and what a snapshot
 * taken before DEP recorded.
 *
 * `dependentVerifiesTaskId` is the subject the WAITING task checks, and it breaks the one loop this
 * rule can create: a check that depends on the subject it checks — or on a sibling check of it —
 * would otherwise be waiting on its own conclusion, which nothing can ever produce.
 */
export function dependencySatisfied(
  prerequisiteId: string,
  statusOf: ReadonlyMap<string, string>,
  edges: ReadonlyMap<string, string | null>,
  epochOf?: ReadonlyMap<string, VerificationEpochEntry>,
  dependentVerifiesTaskId?: string | null,
): boolean {
  const satisfied = (id: string): boolean =>
    statusOf.get(id) === 'DONE' && dependencyEpochGate(id, epochOf, dependentVerifiesTaskId) == null;
  if (satisfied(prerequisiteId)) return true;
  const { chain, truncated } = successorChain(prerequisiteId, edges);
  if (truncated) return false;
  const tail = chain.at(-1);
  if (tail === undefined) return false;
  return satisfied(tail);
}

/**
 * §13.6 SU9 as a correlated SQL predicate: every prerequisite of `alias` is satisfied.
 *
 * The legacy sweeps ask this question in SQL, and the Coordinator's pass asks it in TypeScript
 * (`dependencySatisfied`). They have to give the same answer or a task is ready to one and blocked
 * to the other, which is how the two dispatch paths come to disagree about the same row.
 *
 * A prerequisite is satisfied when its chain CONTAINS a DONE. That is the same thing as "its tail
 * is DONE": SU4 only lets a CANCELLED or FAILED task name a successor, so no interior link of a
 * chain can be DONE — only the end of it can. Written this way because it needs no ORDER BY and
 * stops as soon as it finds one.
 *
 * ...and §13.3 DEP, joined onto the chain row rather than bolted on outside it, so "DONE" is
 * qualified for whichever attempt actually holds the work. `verificationEpochOpenSql` is TRUE for
 * every task that is not a check, so ordinary prerequisites are untouched by it.
 *
 * The depth cap mirrors `TASK_SUPERSESSION_MAX_HOPS`: 0128's trigger refuses a cycle, and a walk
 * that reaches the cap has found data no writer here produced, so it stops rather than spinning.
 */
export function dependenciesSatisfiedSql(
  alias = 't',
  { ignoreLanding = false }: { ignoreLanding?: boolean } = {},
): string {
  // `ignoreLanding` answers a DIFFERENT question — "would this task be ready if landing were not
  // required" — and it exists for exactly one reader: the run queue, which subtracts the two to say
  // how many tasks are held up by nothing but a landing (§7.2 V6). It is never the dispatch gate.
  const landed = ignoreLanding ? 'TRUE' : prerequisiteLandedSql('chain_task', 'dep');
  return prerequisiteChainsSql(alias, verificationEpochOpenSql('chain_task', alias), landed);
}

/**
 * The walk itself, with whatever qualifies a DONE tail passed in.
 *
 * Both predicates here are this one shape with different qualifiers, and they are written through
 * it rather than beside it so that a change to the walk — the depth cap, the fail-closed cases,
 * the tail function — cannot reach one of them and miss the other.
 */
function prerequisiteChainsSql(alias: string, epochOpen: string, landed: string): string {
  return `NOT EXISTS (
    SELECT 1 FROM task_dependency dep
     WHERE dep.task_id = ${alias}.id
       AND NOT EXISTS (
         SELECT 1
           FROM task chain_task
          WHERE chain_task.id = task_dependency_tail_id(dep.depends_on_task_id)
            AND chain_task.status = 'DONE'
            AND ${epochOpen}
            AND ${landed}
       )
  )`;
}

/**
 * The set of tasks whose chain tail is DONE — `task_dependency_tail_satisfied(id)` as a relation
 * rather than a call per prerequisite.
 *
 * `task_dependency_tail_id` walks FORWARD from its argument along `superseded_by_task_id` and stops
 * where the chain does; this builds the same set BACKWARD from where those walks stop, which is
 * what makes it a relation one hash join can use instead of a plpgsql call per dependency EDGE.
 * That difference is the whole point: the walk is a primary-key probe per call, and the one caller
 * below asks it once for every edge in the deployment — on the 109,875-task project here that is
 * 110,869 calls, 450,860 of the 463,659 blocks the guard costs alone and 95% of /panorama/ready.
 * The closure answering the same question over the same project: 2,182 blocks — one index scan of
 * the DONE rows (1,504 of them, 956 blocks) plus the supersession links, built once per statement
 * and hashed into 88 kB. /panorama/ready goes 471,529 blocks → 23,181, /panorama 1,161,164 →
 * 713,263; the same reads on a 57-edge project pay ~900 blocks more than the walk did, which is
 * that one index scan and is where this stops being the cheaper of the two.
 *
 * Exact, not an approximation of the walk — the two disagree on 0 of the 111,775 tasks in that
 * deployment, and this is why. Read against the loop in `task_dependency_tail_id`, whose branches
 * it reproduces one for one:
 *
 *   - the walk RETURNS its cursor only when the row it just read has `superseded_by_task_id IS
 *     NULL` and a `terminal_reason` that is not `SUPERSEDED` (with a successor, or superseded
 *     without one, it returns NULL — the broken chain 0128's `ON DELETE SET NULL` leaves behind is
 *     deliberately unresolved). So the seed is exactly those rows, filtered to `status = 'DONE'`,
 *     which is why the seed is not simply "every DONE task": a DONE row that names a successor
 *     ends its walk in NULL and satisfies nothing. `task_retirement_status_check` keeps a DONE row
 *     from carrying either one, so on a schema that has it those two conditions are already true;
 *     they are mirrored anyway, as the walk mirrors its own unreachable branches, because the
 *     closure has to be the same SET if that CHECK is ever dropped;
 *   - the walk takes a step only from a row that is FAILED or CANCELLED with
 *     `terminal_reason = 'SUPERSEDED'`, which is the same filter on the recursion — so no OPEN or
 *     DONE row is ever pulled in through a link it happens to carry;
 *   - every row after the first must belong to the walk's ROOT owner (`current_owner <>
 *     root_owner` returns NULL), and `succ.owner_id = chain.owner_id` carries that down the chain;
 *   - the loop's `seen` array and this `UNION` answer the same cycles: a task on one reaches no
 *     seed, so it is in neither.
 *
 * The `depth` column is the loop's other exit: it abandons a walk past `TASK_SUPERSESSION_MAX_HOPS`
 * steps. Here it counts the links back to the seed, which is the same number for the row being
 * decided — a row whose distance to its tail exceeds the cap is one the loop would have given up
 * on, so the recursion stops rather than adding it.
 */
const tailDoneSetSql = `WITH RECURSIVE self_tail AS (
      SELECT ts.id, ts.owner_id
        FROM task ts
       WHERE ts.status = 'DONE'
         AND ts.superseded_by_task_id IS NULL
         AND ts.terminal_reason IS DISTINCT FROM 'SUPERSEDED'
    ), closure AS (
      SELECT seed.id, seed.owner_id, 0 AS depth FROM self_tail seed
      UNION
      SELECT succ.id, succ.owner_id, chain.depth + 1
        FROM task succ
        JOIN closure chain
          ON succ.superseded_by_task_id = chain.id
         AND succ.owner_id = chain.owner_id
       WHERE succ.status IN ('FAILED', 'CANCELLED')
         AND succ.terminal_reason = 'SUPERSEDED'
         AND chain.depth < ${TASK_SUPERSESSION_MAX_HOPS}
    )
    SELECT DISTINCT id FROM closure`;

/**
 * `dependenciesSatisfiedSql` with both qualifiers dropped: every prerequisite's chain tail is DONE,
 * whatever its epoch and wherever its work is.
 *
 * NOT a readiness answer and never a dispatch gate — it is deliberately WEAKER than both spellings
 * above, which is the only property it is used for. Dropping conjuncts from the inner EXISTS can
 * only make that EXISTS easier to satisfy, so the `NOT EXISTS` around it is harder, so anything
 * `dependenciesSatisfiedSql` calls satisfied — with or without `ignoreLanding` — satisfies this
 * too. It is therefore a necessary condition for both, and a caller that has to evaluate one of
 * them over a whole project can evaluate this first and only ask the real question where it holds.
 * `task-dependency-tail-id.pg.spec` holds this answer against the walk's own, row for row, so the
 * implication above cannot be broken by a change to either one.
 *
 * That matters because the real question is not cheap: the landing and epoch clauses are
 * themselves correlated subqueries, and on the 109,874-task project measured here 170 of its
 * 109,850 OPEN tasks pass this guard — so the subtraction runs on those and not on the project.
 * The two project reads that count "held up by nothing but a landing" (`readProjectPanorama`,
 * `readProjectReadyToRun`) use it exactly that way.
 *
 * Unlike the two predicates above it is NOT written through `prerequisiteChainsSql`: that shape
 * asks `task_dependency_tail_id` once per edge and cannot be asked of a whole project's worth of
 * edges for what it returns (see `tailDoneSetSql`). What it must keep from that shape is the
 * ANSWER, which is what the spec pins.
 */
export function everyPrerequisiteTailDoneSql(alias = 't'): string {
  return `NOT EXISTS (
    SELECT 1 FROM task_dependency dep
     WHERE dep.task_id = ${alias}.id
       AND NOT EXISTS (
         SELECT 1
           FROM (${tailDoneSetSql}) tail_done
          WHERE tail_done.id = dep.depends_on_task_id
       )
  )`;
}

/**
 * A necessary condition for `everyPrerequisiteTailDoneSql`, and so for both spellings of
 * `dependenciesSatisfiedSql`, that never calls the tail function: every prerequisite is DONE or
 * retired.
 *
 * A prerequisite nobody retired is its own chain's tail — `task_dependency_tail_id` returns it
 * after one read — so when it is not DONE its edge cannot be satisfied, whatever the qualifiers
 * say. A retired one passes here and is left to the walk, which is the only thing that knows where
 * its chain ends; reading it as unsatisfied would block every dependent of a replaced attempt.
 *
 * The guard above used to walk every edge, one PL/pgSQL call each. This reads only the edge table
 * and the DONE or retired rows, through their indexes, so the planner asks it of a whole owner as
 * one hashed set. On the 109,875-task project measured here, 109,737 of 110,891 edges name a
 * prerequisite that is neither, and the walk this spares was 6.3s of the project index's 7.3s.
 *
 * Migration 0441's `project_rollup_candidate` triggers restate when this turns TRUE for a task — an
 * edge goes, or a prerequisite becomes DONE or retired — in SQL, because a trigger cannot splice
 * it. A change to what "DONE or retired" means here has to move those triggers with it;
 * `project-rollup-candidate.pg.spec.ts` is what notices when they part.
 */
export function everyPrerequisiteDoneOrRetiredSql(alias = 't'): string {
  return `NOT EXISTS (
    SELECT 1 FROM task_dependency open_edge
     WHERE open_edge.task_id = ${alias}.id
       AND NOT EXISTS (
         SELECT 1 FROM task settled
          WHERE settled.id = open_edge.depends_on_task_id
            AND (settled.status = 'DONE'::task_status OR NOT ${taskNotRetiredSql('settled')})
       )
  )`;
}

/**
 * §2.5 J9 in SQL, correlated to a PREREQUISITE alias: is there nothing left for it to land?
 *
 * TRUE — nothing to wait for — in four cases, and they are disjuncts rather than a filter because
 * each one means "this prerequisite has no landing to do", not "skip the check":
 *
 *  0. **It delivered nothing of its own** (§12.15 P-M1, `deliveredNothingOfItsOwnSql`): its DONE
 *     froze a branch with no commit past its base, no work session of it reported work, and so the
 *     DONE queued nothing — its dependents are dispatched on that DONE (J10's second edge), or on the
 *     finish that froze it.
 *  1. **Its project has not started integrating** (§8.4 C2), which includes a task filed under no
 *     project at all. Nothing lands work on a line that does not exist yet, so requiring a landing
 *     would hold every dependent of every project in this repository for ever. Except while the
 *     work of a task filed under a project is still moving (§12.15 P-M1): its DONE has not decided
 *     yet whether it lands, and if it does, that decision starts the line — the dependents of the
 *     first committing task wait for its landing, not for its DONE.
 *  2. **It is not code work** (§1.1 `isCodeTask`): its newest work session did not run in a
 *     worktree on a branch, or ran in a repository other than the one the project's line is bound
 *     to (revision 29, §10.5 O-L7). The `codeless` flag is not read (revision 42, §12.15 P-M3): a
 *     codeless run that changed nothing never makes a branch, and one that committed lands. A documentation prerequisite has no commit to land,
 *     and SR27 says the same thing one contract over; work in another repository has none to land on
 *     this line.
 *  3. **A receipt says it landed** on the project's integration line or on its upstream (§1.4
 *     `taskLanding` ∈ {ON_INTEGRATION_LINE, ON_UPSTREAM}) — the upstream counts because work on main
 *     is also everywhere the project branch will ever take it.
 *
 * It reads `project_codebase` and `session_merge_receipt` only, never the integration job table:
 * whether the platform has a job queued is a different fact from whether the work is THERE, and
 * keeping the job table out is what lets this ship before the queue that fills it does.
 */
export function prerequisiteLandedSql(alias = 'chain_task', edgeAlias?: string): string {
  return `(${deliveredNothingOfItsOwnSql(alias)} OR ${prerequisiteLandedOtherwiseSql(alias, edgeAlias)})`;
}

/**
 * `prerequisiteLandedSql` without its §12.15 P-M1 disjunct: cases 1–3 above, which say the prerequisite has
 * no landing to wait for whatever its DONE measured. Spelled apart so a prediction can tell a dependent
 * that J9 releases anyway from one that only the P-M1 fact releases (`landing-regression-repair.ts`).
 *
 * When `edgeAlias` names the `task_dependency` row, `wait_for_upstream = true` narrows receipt matching
 * to `upstream_ref` (`main`) only and holds even before `integration_started_at` is stamped whenever a
 * primary `project_codebase` exists (agent-first-landing.md §5.1). `wait_for_upstream = false` (and
 * callers without an edge alias) accept receipts on `integration_ref` (`refs/heads/project/<slug>`) or
 * `upstream_ref`.
 */
export function prerequisiteLandedOtherwiseSql(alias = 'chain_task', edgeAlias?: string): string {
  const results = LANDED_RESULTS.map((result) => `'${result}'`).join(', ');
  const waitForUpstreamSql = edgeAlias ? `COALESCE(${edgeAlias}."wait_for_upstream", false)` : null;
  const lineActiveSql = waitForUpstreamSql
    ? `(landing_line."integration_started_at" IS NOT NULL OR ${waitForUpstreamSql})`
    : `landing_line."integration_started_at" IS NOT NULL`;
  const targetBranchMatchSql = waitForUpstreamSql
    ? `(
                  landing_receipt."target_branch" = ${branchNameSql('receipt_line."upstream_ref"')}
                  OR (
                    NOT ${waitForUpstreamSql}
                    AND landing_receipt."target_branch" = ${branchNameSql('receipt_line."integration_ref"')}
                  )
                )`
    : `landing_receipt."target_branch" IN (
                  ${branchNameSql('receipt_line."integration_ref"')},
                  ${branchNameSql('receipt_line."upstream_ref"')}
                )`;
  return `(
      (NOT EXISTS (
        SELECT 1 FROM "project_codebase" landing_line
         WHERE landing_line."project_id" = ${alias}."project_id"
           AND landing_line."slot" = 'primary'
           AND ${lineActiveSql}
      ) AND (${alias}."project_id" IS NULL OR NOT ${workStillMovingSql(alias)}))
      OR NOT EXISTS (
        SELECT 1 FROM "session" landing_work
          LEFT JOIN "workspace" landing_workspace ON landing_workspace."id" = landing_work."workspace_id"
         WHERE landing_work."id" = (
                 SELECT newest_work."id" FROM "session" newest_work
                  WHERE newest_work."task_id" = ${alias}."id"
                    AND newest_work."starts_task_work" = true
                    AND newest_work."deleted_at" IS NULL
                  ORDER BY newest_work."created_at" DESC, newest_work."id" DESC
                  LIMIT 1
               )
           AND landing_work."isolation_status" = 'worktree'
           AND landing_work."branch" IS NOT NULL
           AND ${workOnProjectRepositorySql(`${alias}."project_id"`, 'landing_workspace."repo_url"')}
      )
      OR EXISTS (
        SELECT 1 FROM "session_merge_receipt" landing_receipt
          JOIN "project_codebase" receipt_line
            ON receipt_line."project_id" = ${alias}."project_id"
           AND receipt_line."slot" = 'primary'
         WHERE landing_receipt."task_id" = ${alias}."id"
           AND landing_receipt."result" IN (${results})
           AND ${targetBranchMatchSql}
      )
    )`;
}

/** One prerequisite's rows, as the TypeScript spelling of J9 reads them. */
export interface PrerequisiteLandingFacts extends DeliveredNothingFacts {
  /** Whether a work session of it has not finished (`workStillMovingSql`). Absent reads as settled. */
  workStillMoving?: boolean;
  /**
   * Edge-level strictness (`task_dependency.wait_for_upstream`, agent-first-landing.md §5.1).
   * When false or absent, accepts receipts on `integrationRef` (`refs/heads/project/<slug>`) or
   * `upstreamRef`. When true, requires a receipt on `upstreamRef` (`main`).
   */
  waitForUpstream?: boolean;
  projectId: string | null;
  /** The project's primary binding, or null when it has none. */
  codebase: {
    upstreamRef: string;
    integrationRef: string;
    integrationStartedAt: Date | null;
    canonicalRepoUrl?: string | null;
  } | null;
  /** Its newest work session — §1.1's whole evidence that a task is code work — and the `repo_url`
   *  of the workspace it ran in. */
  work: { isolationStatus: string | null; branch: string | null; repoUrl?: string | null } | null;
  /** Read with `LANDING_SERVING_WORK_SELECT.mergeReceipts`, so `taskLanding` sees sourceSha,
   *  createdAt and detail and answers by its full rule rather than the coarser two-field one. */
  receipts: readonly LandingReceiptFacts[];
}

/**
 * §2.5 J9 as a pure function, so the dispatch paths that read rows and the sweeps that count in SQL
 * cannot answer differently — the same hazard `dependenciesSatisfiedSql` names about SU9, one
 * clause further along. The disjuncts are `prerequisiteLandedSql`'s, in the same order.
 */
export function prerequisiteLanded(facts: PrerequisiteLandingFacts): boolean {
  if (deliveredNothingOfItsOwn(facts)) return true;
  const waitForUpstream = facts.waitForUpstream === true;
  const lineActive = facts.codebase !== null && (facts.codebase.integrationStartedAt !== null || waitForUpstream);
  if (!lineActive && (facts.projectId === null || !facts.workStillMoving)) return true;
  if (facts.projectId === null) return true;
  if (facts.work?.isolationStatus !== 'worktree' || !facts.work.branch) return true;
  if (!workOnProjectRepository(facts.work.repoUrl, facts.codebase)) return true;
  // Reached with no binding only for work still moving in a project with no line: no receipt can be
  // on a line that does not exist, as the SQL's join on the binding says.
  if (!facts.codebase) return false;
  const landing = taskLanding(facts.receipts, landingBranchesFor(facts.codebase));
  return waitForUpstream ? landing === 'ON_UPSTREAM' : landing !== 'NOT_KNOWN';
}

/**
 * What to tell a person whose run was refused because a prerequisite is finished but not yet on the
 * line. A wait, and one nobody has to act on — so it says who is doing it, rather than sending the
 * reader to look for something to fix.
 */
export const PREREQUISITE_NOT_LANDED_MESSAGE =
  'A prerequisite is finished but its work has not landed on this project\'s integration line yet '
  + '— it starts by itself once the landing is recorded';

/**
 * The same refusal when an OPEN `LANDING_UNOBSERVED` is what the wait is about (§10.9): it says what
 * it is waiting for and where to look — the item's title starts with the same words. `branch` is the
 * line's short name, the one that title names. While a job is in flight to answer it, the sentence
 * above stands.
 */
export function prerequisiteNotOnLineMessage(branch: string): string {
  return `A prerequisite is finished but its work is not on ${branch} yet — see “Not on ${branch} yet” in open items`;
}
