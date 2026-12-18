import { AGY_HOOKS_TRUST_TOOL_NAME, agyHooksShortPath, delegateEndReceipt, delegateLaunchReceipt, toolResultText, type SubagentRunView, type SubagentSlotWait } from '@orbit/shared';
import { useEffect, useMemo, useState } from 'react';
import { getSessionSubagents } from '../api';
import type { RunEvent } from '../components/Transcript';
import { splitRecordedNote } from './deliveredMessage';
import { parseSubagentFinished, type SubagentEnd } from './subagentFinished';
import { wikiDuration } from './wikiRuns';

/**
 * SubAgents in the transcript (docs/subagent-design.md §6.4): what a `mcp__orbit__delegate` block shows beside
 * its call — tier, model, Why and time (no cost) — read from the session's `subagent_run` rows.
 */

export const DELEGATE_TOOL = 'mcp__orbit__delegate';

const NO_RUNS: ReadonlyMap<string, SubagentRunView> = new Map();

/**
 * What moves a session's SubAgent runs: each top-level delegate call, its result, any SubAgent `background_task`
 * (matched by call id or `subagentRunId`, so fallback `delegate_*` ids and runs started above the loaded window
 * still trigger a refresh), and any `<orbit-subagent-finished>` wake turn (which is the only transcript signal
 * when a remote SubAgent ends after the parent runner restarted). Empty when the transcript holds none of those,
 * so a session that never delegated reads nothing.
 */
export function delegateRunsSignature(events: readonly RunEvent[]): string {
  const calls = new Set<string>();
  const seqs: number[] = [];
  for (const event of events) {
    const p = (event.payload ?? {}) as {
      id?: unknown;
      name?: unknown;
      toolUseId?: unknown;
      parentToolUseId?: unknown;
      subagentRunId?: unknown;
    };
    if (event.type === 'tool_use' && p.name === DELEGATE_TOOL && !p.parentToolUseId && typeof p.id === 'string') {
      calls.add(p.id);
      seqs.push(event.seq);
    } else if (event.type === 'tool_result' && calls.has(String(p.toolUseId))) {
      seqs.push(event.seq);
    } else if (
      event.type === 'background_task' &&
      (calls.has(String(p.toolUseId)) || (typeof p.subagentRunId === 'string' && p.subagentRunId !== ''))
    ) {
      seqs.push(event.seq);
    } else if (event.type === 'user') {
      const note = splitRecordedNote(p)?.note;
      if (note && parseSubagentFinished(note)) seqs.push(event.seq);
    }
  }
  return seqs.join(',');
}

/** A terminal background_task's status as the run's end (runner-go subagent.go writes completed, failed or killed). */
const BG_END: Record<string, SubagentEnd> = { completed: 'DONE', failed: 'FAILED', killed: 'STOPPED', stopped: 'STOPPED' };

/**
 * How each background `delegate` call stands, read off the transcript alone, for a page with no runs to read (a
 * share link): RUNNING from its launch receipt until its terminal background_task ends it, or its end turn
 * (`ended`, by run id) does, which also tells an interrupted run from a stopped one. A foreground call is its
 * answer's end, which its error flag says only for FAILED.
 */
export function delegateStatusesOf(
  events: readonly RunEvent[],
  ended: ReadonlyMap<string, SubagentEnd>,
): ReadonlyMap<string, 'RUNNING' | SubagentEnd> {
  const calls = new Set<string>();
  const byRun = new Map<string, string>();
  const out = new Map<string, 'RUNNING' | SubagentEnd>();
  for (const event of events) {
    const p = (event.payload ?? {}) as Record<string, unknown>;
    if (event.type === 'tool_use' && p.name === DELEGATE_TOOL && !p.parentToolUseId && typeof p.id === 'string') {
      calls.add(p.id);
      continue;
    }
    const id = String(p.toolUseId);
    if (event.type === 'tool_result' && calls.has(id)) {
      const end = delegateEndReceipt(p.content);
      const receipt = p.isError ? null : delegateLaunchReceipt(p.content);
      if (end) out.set(id, end.status);
      else if (receipt) {
        out.set(id, 'RUNNING');
        byRun.set(receipt.runId, id);
      }
    } else if (event.type === 'background_task' && BG_END[String(p.status)]) {
      // Match by toolUseId first, then by subagentRunId when an older runner emitted a fallback `delegate_*` id.
      const target = out.has(id)
        ? id
        : typeof p.subagentRunId === 'string'
          ? byRun.get(p.subagentRunId)
          : undefined;
      if (target && out.get(target) === 'RUNNING') out.set(target, BG_END[String(p.status)]);
    }
  }
  for (const [runId, end] of ended) {
    const id = byRun.get(runId);
    if (id) out.set(id, end);
  }
  return out;
}

interface SubagentFlight {
  /** True until the request has gone out: callers in the same tick join it. */
  starting: boolean;
  promise: Promise<SubagentRunView[]>;
  /** The one read issued when this one ends, for every caller that asked while it was in flight. */
  trailing: Promise<SubagentRunView[]> | null;
}

const flights = new Map<string, SubagentFlight>();

function beginRead(sessionId: string): Promise<SubagentRunView[]> {
  const flight: SubagentFlight = {
    starting: true,
    trailing: null,
    promise: Promise.resolve().then(() => {
      flight.starting = false;
      return getSessionSubagents(sessionId);
    }),
  };
  const done = () => {
    if (!flight.trailing && flights.get(sessionId) === flight) flights.delete(sessionId);
  };
  flight.promise.then(done, done);
  flights.set(sessionId, flight);
  return flight.promise;
}

/**
 * The one owner of `GET /sessions/:id/subagents`: the delegate view, the workflow view and the page's own read all
 * go through it, with at most one request in flight per session. Callers in the tick that starts a read join it
 * (the request goes out after they have). A caller that asks while it is in flight joins one trailing read, issued
 * when the first ends, so nobody gets an answer older than its own change and a burst is two requests at most.
 */
export function readSessionSubagents(sessionId: string): Promise<SubagentRunView[]> {
  const flight = flights.get(sessionId);
  if (!flight) return beginRead(sessionId);
  if (flight.starting) return flight.promise;
  flight.trailing ??= flight.promise.then(
    () => beginRead(sessionId),
    () => beginRead(sessionId),
  );
  return flight.trailing;
}

const EMPTY_ROWS: readonly SubagentRunView[] = [];

/**
 * Key each SubAgent run by its transcript `delegate` call id. A run recorded with a fallback `delegate_*`
 * `toolUseId` is re-keyed to the loaded `delegate` call whose result named its `runId`, keeping one entry per
 * run so `SessionAgentsStrip` never counts a run twice.
 */
export function indexSubagentRuns(
  rows: readonly SubagentRunView[],
  events: readonly RunEvent[],
): ReadonlyMap<string, SubagentRunView> {
  if (!Array.isArray(rows) || rows.length === 0) return NO_RUNS;
  const calls = new Set<string>();
  const callByRun = new Map<string, string>();
  for (const event of events) {
    const p = (event.payload ?? {}) as {
      id?: unknown;
      name?: unknown;
      toolUseId?: unknown;
      parentToolUseId?: unknown;
      content?: unknown;
    };
    if (event.type === 'tool_use' && p.name === DELEGATE_TOOL && !p.parentToolUseId && typeof p.id === 'string') {
      calls.add(p.id);
    } else if (event.type === 'tool_result' && calls.has(String(p.toolUseId))) {
      const runId = delegateRunId(p.content);
      if (runId) callByRun.set(runId, String(p.toolUseId));
    }
  }
  const out = new Map<string, SubagentRunView>();
  for (const row of rows) {
    const key = !calls.has(row.toolUseId) && row.runId ? (callByRun.get(row.runId) ?? row.toolUseId) : row.toolUseId;
    out.set(key, row);
  }
  return out;
}

/**
 * The session's SubAgent runs by delegate call: read once when the session opens so long sessions
 * whose `delegate` calls scrolled above the loaded tail page still render `SessionAgentsStrip`, and
 * re-read whenever one starts or ends in the loaded transcript.
 */
export function useSubagentRuns(
  sessionId: string,
  events: readonly RunEvent[],
  refreshTick = 0,
): ReadonlyMap<string, SubagentRunView> {
  const signature = delegateRunsSignature(events);
  const [state, setState] = useState<{ sessionId: string; rows: readonly SubagentRunView[] }>({
    sessionId,
    rows: EMPTY_ROWS,
  });
  useEffect(() => {
    if (!sessionId) return;
    let closed = false;
    readSessionSubagents(sessionId)
      .then((rows) => {
        if (!closed) setState({ sessionId, rows: Array.isArray(rows) ? rows : EMPTY_ROWS });
      })
      .catch(() => undefined);
    return () => {
      closed = true;
    };
  }, [sessionId, signature, refreshTick]);
  return useMemo(
    () => (state.sessionId === sessionId ? indexSubagentRuns(state.rows, events) : NO_RUNS),
    [state, sessionId, events],
  );
}

/** Whether a SubAgent run is alive and waiting in a runner's FIFO slot queue before starting. */
export const subagentIsQueued = (run: SubagentRunView | undefined): run is SubagentRunView & { slotWait: SubagentSlotWait } =>
  run?.status === 'RUNNING' && run.slotWait != null;

export const SUBAGENT_QUEUED_CHIP = 'queued';

/** Folded single-line slot-wait status: `Waiting for a free slot on orbit-ws05 (2/2) · #1 in queue`. */
export function subagentQueuedLine(wait: SubagentSlotWait): string {
  const where = wait.runnerName?.trim() ? ` on ${wait.runnerName.trim()}` : '';
  const slots = wait.limit > 0 ? ` (${wait.active}/${wait.limit})` : '';
  const pos = wait.position != null ? ` · #${wait.position} in queue` : '';
  return `Waiting for a free slot${where}${slots}${pos}`;
}

/** Opened detail sentence for a queued SubAgent run. */
export function subagentQueuedDetail(wait: SubagentSlotWait): string {
  const slots = wait.limit > 0 ? `${wait.active} of ${wait.limit} slots are in use` : 'All runner slots are in use';
  const pos = wait.position != null ? ` · #${wait.position} in FIFO queue` : '';
  return `${slots}${pos}. Starts automatically as soon as a slot frees.`;
}

/** `waiting 24s`, counting from when the run entered the queue. */
export function subagentWaitingElapsed(since: string, now = Date.now()): string {
  const at = Date.parse(since);
  const secs = Number.isFinite(at) ? Math.max(0, (now - at) / 1000) : 0;
  return `waiting ${wikiDuration(secs)}`;
}

/**
 * The block's grey meta: `M · Opus 5.5 · high`, then ` · on orbit-macos` for a run on another workspace
 * (docs/subagent-design.md §10.3), then ` · 3m 12s` once the run has ended; the run's cost is not shown. Null when there is nothing
 * to say yet.
 */
export function subagentMeta(run: SubagentRunView | undefined): string | null {
  if (!run) return null;
  const parts: string[] = [];
  if (run.level) parts.push(run.level);
  if (run.modelLabel ?? run.model) parts.push((run.modelLabel ?? run.model)!);
  if (run.effort) parts.push(run.effort);
  const place = agentPlace(run);
  if (place) parts.push(`on ${place}`);
  if (run.status !== 'RUNNING' && run.endedAt) {
    parts.push(wikiDuration((Date.parse(run.endedAt) - Date.parse(run.startedAt ?? run.createdAt)) / 1000));
  }
  return parts.length ? parts.join(' · ') : null;
}

/**
 * The opened block's first line, after its bold `Why`: the run's one-clause Why — the tier, the pick with its
 * provider once and why, any move, how many candidates were removed — or, for a row from before it was kept,
 * the router's reasons in order. A run on another workspace starts with how the workspace was chosen.
 */
export function subagentWhy(run: SubagentRunView | undefined): string | null {
  if (!run) return null;
  const why = run.why ?? (run.reasons?.length ? run.reasons.join(' · ') : null);
  // A run on another workspace leads with how that workspace was chosen (§10.3): its first reason.
  const chosen = run.workspaceName ? run.reasons?.[0] : undefined;
  if (chosen && why && !why.startsWith(chosen)) return `${chosen} · ${why}`;
  return why;
}

/** What the Why line opens to: every reason the router gave, then every candidate it removed with its reason. */
export function subagentWhyDetails(run: SubagentRunView | undefined): { reasons: string[]; removed: string[] } {
  const removed = (run?.removed ?? []).map((c) => {
    const engine = c.engine && c.engine !== c.provider ? ` (${c.engine})` : '';
    const model = c.model ? `, ${c.model}${c.effort ? ` · ${c.effort}` : ''}` : '';
    return `${c.provider}${engine}${model}: ${c.reason}`;
  });
  return { reasons: run?.why ? run.reasons : [], removed };
}

/**
 * What the opened block ends with: the text the SubAgent handed back. A foreground call's result is
 * `{ runId, status, result, … }`; a background call's is only its receipt, so its result comes from the run
 * once it has ended. Null while there is nothing to show; anything unrecognised is shown as it came.
 */
export function delegateResultText(content: unknown, run: SubagentRunView | undefined): string | null {
  const text = toolResultText(content);
  let parsed: { result?: unknown } | null = null;
  try {
    const value = JSON.parse(text.trim());
    if (value && typeof value === 'object') parsed = value;
  } catch {
    // The call's JSON clipped to a preview (the server trims a long result): the run's own text, never the
    // receipt's opening brace.
    if (text.trim().startsWith('{')) return run && run.status !== 'RUNNING' && run.resultSummary ? run.resultSummary : null;
    return text;
  }
  if (parsed && typeof parsed.result === 'string' && parsed.result) return parsed.result;
  if (run && run.status !== 'RUNNING' && run.resultSummary) return run.resultSummary;
  if (delegateLaunchReceipt(content)) return null;
  return text;
}

type ToolUsePayload = { id?: unknown; name?: unknown; input?: unknown; parentToolUseId?: unknown; subagentRunId?: unknown };

/**
 * The `delegate` call a SubAgent's approval card was asked from (docs/subagent-design.md §5.3), or null for a card
 * the session asked itself. The card's `toolUseId` is the child's call as the parent's transcript writes it, the
 * run id and the child's own id; that call nests under the delegate call. Before the child's call reaches the
 * transcript, any event of the same run says which delegate call it nests under. A card asked before the child
 * started (Antigravity's hooks trust card) has neither, so it is the one delegate call still waiting for its child's
 * first event, when there is only one.
 */
export function delegateCallOfApproval(
  approval: { subagentRunId?: string; toolUseId?: string },
  events: readonly RunEvent[],
): string | null {
  if (!approval.subagentRunId || !approval.toolUseId) return null;
  const uses = new Map<string, ToolUsePayload>();
  for (const event of events) {
    const p = (event.payload ?? {}) as ToolUsePayload;
    if (event.type === 'tool_use' && typeof p.id === 'string') uses.set(p.id, p);
  }
  let id = uses.get(approval.toolUseId)?.parentToolUseId;
  const colon = approval.toolUseId.indexOf(':');
  if (typeof id !== 'string' && colon > 0) {
    const run = approval.toolUseId.slice(0, colon);
    for (const use of uses.values()) {
      if (use.subagentRunId === run && typeof use.parentToolUseId === 'string' && uses.get(use.parentToolUseId)?.name === DELEGATE_TOOL) {
        return use.parentToolUseId;
      }
    }
    const settled = new Set<unknown>();
    for (const event of events) {
      const p = (event.payload ?? {}) as { toolUseId?: unknown; parentToolUseId?: unknown; content?: unknown };
      if (p.parentToolUseId) settled.add(p.parentToolUseId);
      // A background call returns its launch receipt while its child is still starting.
      if (event.type === 'tool_result' && !delegateLaunchReceipt(p.content)) settled.add(p.toolUseId);
    }
    const starting = [...uses].filter(([callId, use]) => use.name === DELEGATE_TOOL && !settled.has(callId));
    if (starting.length === 1) return starting[0][0];
  }
  // Up through the child's own nesting, if the call was one of its sub-agent's.
  for (let hops = 0; typeof id === 'string' && hops < 8; hops++) {
    const use = uses.get(id);
    if (!use) return null;
    if (use.name === DELEGATE_TOOL) return id;
    id = use.parentToolUseId;
  }
  return null;
}

/** A delegate call's `description`, as the parent wrote it; empty when the transcript does not have it. */
export function delegateDescription(callId: string | null, events: readonly RunEvent[]): string {
  if (!callId) return '';
  for (const event of events) {
    const p = (event.payload ?? {}) as ToolUsePayload;
    if (event.type === 'tool_use' && p.id === callId) {
      const description = (p.input as { description?: unknown } | undefined)?.description;
      return typeof description === 'string' ? description.trim() : '';
    }
  }
  return '';
}

/** What a card asks to do, in a few words, for the SubAgent block's `Waiting for approval · <action>`. */
export function approvalAction(toolName: string, input: unknown): string {
  const i = (input ?? {}) as Record<string, unknown>;
  const path = [i.file_path, i.notebook_path, i.path].find((v): v is string => typeof v === 'string' && v !== '');
  if (typeof i.command === 'string' && i.command.trim()) return `Run ${i.command.trim().split('\n')[0]}`;
  if (path && toolName === AGY_HOOKS_TRUST_TOOL_NAME) return `Trust ${agyHooksShortPath(path)}`;
  if (path) return `${toolName} ${path.split('/').pop()}`;
  return toolName;
}

/** The run a `delegate` call's result names — its launch receipt's or its end's — or null before it has one. */
export function delegateRunId(content: unknown): string | null {
  try {
    const parsed: unknown = JSON.parse(toolResultText(content).trim());
    const runId = parsed && typeof parsed === 'object' ? (parsed as { runId?: unknown }).runId : undefined;
    return typeof runId === 'string' && runId !== '' ? runId : null;
  } catch {
    return null;
  }
}

/** Whether a run that has ended did not finish: failed or interrupted. A stopped run was stopped on purpose, so it is
 *  grey and no failure (docs/mocks/subagent-card-and-end-line D1). */
export const subagentRunFailed = (run: SubagentRunView): boolean =>
  run.status === 'FAILED' || run.status === 'INTERRUPTED';

/** How long a run took, once it has ended (`50s`, `4m 12s`); null while it runs. Uses startedAt when available. */
export function subagentDuration(run: SubagentRunView): string | null {
  if (run.status === 'RUNNING' || !run.endedAt) return null;
  return wikiDuration((Date.parse(run.endedAt) - Date.parse(run.startedAt ?? run.createdAt)) / 1000);
}

/** An engine as an Agent's chip names it: short, since the model follows it (OrbitKit's `SubagentBlock.shortName`). */
export function agentShortName(engine: string): string {
  switch (engine) {
    case 'claude': return 'Claude';
    case 'codex': return 'Codex';
    case 'kimi': return 'Kimi';
    case 'antigravity': return 'Antigravity';
    case 'opencode': return 'OpenCode';
    case 'dsh': return 'DeepSeek';
    case 'cursor': return 'Cursor';
    default: return engine.charAt(0).toUpperCase() + engine.slice(1);
  }
}

/** The session an Agent was started from: its own engine and model. */
export interface AgentParent {
  engine: string | null;
  model: string | null;
}

/** One model the session's Agents ran on, with how many runs took it; `engine` gives the chip its mark. */
export interface AgentModelCount {
  label: string;
  engine: string | null;
  count: number;
}

/** One place the session's Agents ran: a workspace by name, or null for the session's own machine. */
export interface AgentMachineCount {
  name: string | null;
  count: number;
}

/**
 * The session's Agents, as the composer band's line and its list draw them — the web's copy of OrbitKit's
 * `SubagentSessionSummary` (docs/mocks/agents-band-models, revision 3). No cost anywhere.
 */
export interface SubagentSessionSummary {
  count: number;
  running: number;
  /** Runs waiting in a runner's FIFO slot queue before starting. */
  queued: number;
  /** The actively executing ones first, then queued ones, then the rest, each newest first. */
  rows: SubagentRunView[];
  /** The words after "Agents" (see `subagentSessionSummary`). */
  band: string;
  /** The models the runs took, most runs first. */
  models: AgentModelCount[];
  /** Every place the runs ran, most runs first; the session's own machine is `name: null`. */
  machines: AgentMachineCount[];
  /** Whether any run went to another workspace. */
  elsewhere: boolean;
  /** Whether any run went to another workspace or another model than the session's: the band shows where
   *  the work went only then, so a session whose Agents all ran on its own model and machine stays quiet. */
  spread: boolean;
  /** The newest running run, which the band names while one runs; null while none does. */
  current: SubagentRunView | null;
}

/**
 * Where a run ran, as its chip names it: the machine when its workspace has several (the server sends
 * `machineName` only then), else the workspace; null on the session's own machine.
 */
export function agentPlace(run: SubagentRunView): string | null {
  return run.machineName ?? run.workspaceName ?? null;
}

/** The model a run took, as its chip names it: the catalogue's label, the id, else its engine's name. */
export function agentModelLabel(run: SubagentRunView): string | null {
  return run.modelLabel ?? run.model ?? (run.engine ? agentShortName(run.engine) : null);
}

/**
 * Whether a run ran on the session's own machine and model: a shadow row (no engine of its own) runs on the
 * parent's, and a run on the parent's engine with the parent's model is no different from the parent.
 */
export function agentRunIsOwn(run: SubagentRunView, parent: AgentParent | undefined): boolean {
  if (run.workspaceName) return false;
  if (!run.engine) return true;
  return !!parent && run.engine === parent.engine && (run.model ?? null) === (parent.model ?? null);
}

/**
 * Null when the session started no Agent. While one runs the band says what it is doing, by its `delegate`
 * description; several running lead with how many (`2 running · Deploy …`), naming the newest; a running run
 * with no description keeps the counts (`2 · 1 running`). With none running it is the count alone: the
 * models and machines say what was done, and each run's title is on its row in the list.
 */
export function subagentSessionSummary(
  runs: Iterable<SubagentRunView>,
  parent?: AgentParent,
): SubagentSessionSummary | null {
  const all = [...runs];
  if (all.length === 0) return null;
  const newestFirst = (a: SubagentRunView, b: SubagentRunView) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0);
  const executing = all.filter((run) => run.status === 'RUNNING' && !run.slotWait).sort(newestFirst);
  const waiting = all.filter((run) => run.status === 'RUNNING' && !!run.slotWait).sort(newestFirst);
  const going = [...executing, ...waiting];
  const rows = [...going, ...all.filter((run) => run.status !== 'RUNNING').sort(newestFirst)];
  const count = all.length;
  const running = executing.length;
  const queued = waiting.length;
  const described = (run: SubagentRunView | undefined) => run?.description?.trim() ?? '';
  let band: string;
  if (running === 0 && queued === 0) {
    band = `${count}`;
  } else if (running === 0 && queued > 0) {
    const newest = described(waiting[0]);
    band = !newest
      ? `${count} · ${queued} queued`
      : queued > 1
        ? `${queued} queued · ${newest}`
        : `Waiting for a free slot · ${newest}`;
  } else if (queued > 0) {
    band = `${running} running · ${queued} queued`;
  } else {
    const newest = described(executing[0]);
    band = !newest ? `${count} · ${running} running` : running > 1 ? `${running} running · ${newest}` : newest;
  }
  const models = new Map<string, AgentModelCount>();
  const machines = new Map<string | null, AgentMachineCount>();
  // Oldest first, so a tie keeps the order the runs were started in.
  for (const run of [...rows].reverse()) {
    const label = agentModelLabel(run);
    if (label) {
      const engine = run.engine ?? parent?.engine ?? null;
      const key = `${engine ?? ''}\u0000${label}`;
      const seen = models.get(key);
      if (seen) seen.count++;
      else models.set(key, { label, engine, count: 1 });
    }
    const name = agentPlace(run);
    const place = machines.get(name);
    if (place) place.count++;
    else machines.set(name, { name, count: 1 });
  }
  const byCount = <T extends { count: number }>(list: T[]) => list.sort((a, b) => b.count - a.count);
  return {
    count,
    running,
    queued,
    rows,
    band,
    models: byCount([...models.values()]),
    machines: byCount([...machines.values()]),
    elsewhere: all.some((run) => !!run.workspaceName),
    spread: all.some((run) => !agentRunIsOwn(run, parent)),
    current: going[0] ?? null,
  };
}
