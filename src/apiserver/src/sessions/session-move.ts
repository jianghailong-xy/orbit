/**
 * Moving a session to another workspace (docs/session-folders-move-design.md §5): whether it may
 * go, where it may go, and what its row looks like afterwards. Pure, so the Move panel's
 * `GET /sessions/:id/move-targets` and `POST /sessions/:id/move` — which re-asks every question on
 * the rows it has locked — judge by the same rules and give the same reasons. The reasons are
 * English sentences the clients show exactly as they are.
 */
import { isDeepStrictEqual } from 'node:util';
import type { Session } from '@prisma/client';
import { AgentProvider, ENGINE_CLI_NAMES, type SessionHandoffSeed, type SessionMoveTarget } from '@orbit/shared';
import { sanitizeRunnerEngines } from '../common/runner-engines';
import { reportedRunAccount } from '../providers/plan-usage-accounts';
import { type MachineAdded, machineRefusal } from '../runners/added-runner';
import { SESSION_MACHINE_MOVE_V1 } from './session-machine-move';
import { makeBranchName } from './naming';
import { branchName } from '../projects/project-criterion-landing';
import { isReleased, releaseWasFailure } from '../common/session-release';
import { isParked, type TurnStateFacts, turnStateOf } from './session-turn-state';

/** What a runner declares when it can take in a session moved from another workspace: it checks an
 *  old checkout's repository and branch before reusing it, and carries a Claude conversation over to
 *  the new directory (runner session_move.go). Only such a runner is offered as a place to move to. */
export const SESSION_MOVE_V1 = 'session-move/v1';

/** The runner can seed a new conversation from Orbit's record (runner session_handoff.go). */
export const SESSION_HANDOFF_V1 = 'session-handoff/v1';

const RUNTIME_LABEL: Record<AgentProvider, string> = {
  [AgentProvider.CLAUDE]: 'Claude',
  [AgentProvider.CODEX]: 'Codex',
  [AgentProvider.KIMI]: 'Kimi',
  [AgentProvider.OPENCODE]: 'OpenCode',
  [AgentProvider.ANTIGRAVITY]: 'Antigravity',
  [AgentProvider.DSH]: 'DeepSeek Harness',
  [AgentProvider.GROK]: ENGINE_CLI_NAMES[AgentProvider.GROK],
  [AgentProvider.CURSOR]: ENGINE_CLI_NAMES[AgentProvider.CURSOR],
  [AgentProvider.PI]: ENGINE_CLI_NAMES[AgentProvider.PI],
};

/** Why a session cannot move at all (§5.2, "会话自身"). */
export const MOVE_REFUSAL = {
  TRASH: 'Restore the session from Trash first.',
  COORDINATOR: "A project's coordinator stays in its project's workspace.",
  TASK: "A task run stays in its task's workspace.",
  IMPORTING: 'The session is still being imported.',
  STOP: 'Stop the session first.',
  BACKGROUND: 'Background tasks are still running.',
  MERGE: 'A merge is in progress. Try again when it finishes.',
  COMMIT: 'A commit is in progress. Try again when it finishes.',
  MERGE_REPAIR: 'Finish the merge repair first.',
  RETRY: 'An automatic retry is scheduled. Try again after it runs.',
  /** The move itself only takes a released session, and `POST /sessions/:id/move` releases an idle one first; this
   *  is a session that a new message woke up again in between. */
  END: 'The session is working again. Try again when it’s idle.',
  /** Something changed the session while the new machine fetched its branch: a message, or an edit of the session. */
  CHANGED: 'The session or machine changed during the move. Try again.',
  /** The move asked the session's runner to let it go, and the runner was still committing what the session left
   *  uncommitted when the move stopped waiting. */
  RELEASE_TIMED_OUT: 'The session’s work is still being saved, so it wasn’t moved. Try again in a moment.',
  /** Its engine was never recorded and its provider is gone (sessionEngine answered null), so nothing
   *  says which CLI's conversation would have to be carried over. */
  ENGINE_UNKNOWN: "This session's provider is gone, so Orbit can't tell which engine it runs on.",
} as const;

/** The session's own state, as §5.2 judges it. */
export interface SessionMoveFacts extends TurnStateFacts {
  /** The release column (common/session-release.ts): set on an ended session. */
  finishedAt: Date | null;
  /** Why an end was asked for, and the last turn's outcome: with the status and the release column, what "released by a
   *  failure" reads (common/session-release.ts). Null or absent while held. */
  endReason?: string | null;
  lastTurnOutcome?: string | null;
  deletedAt: Date | null;
  completedAt: Date | null;
  importSourceCwd: string | null;
  taskId: string | null;
  dispatchOrigin: string;
  cancelRequestedAt: Date | null;
  engineTurnActive: boolean;
  runningBgShells: readonly string[];
  /** Approvals still being asked (countLiveApprovals). */
  liveApprovals: number;
  /** Messages, steers and shell commands sent to it and not yet answered. */
  queuedTurns: number;
  mergeStatus: string | null;
  commitStatus: string | null;
  /** A merge recovery waiting on its owner (readMergeRecovery). */
  mergeRecoveryOpen: boolean;
  retryAt: Date | null;
  /** The engine that runs it (sessionEngine: Session.engine, or the old rules for a row without
   *  one), which a move never changes; null when nobody can tell. */
  runtime: AgentProvider | null;
  /** It waits in the queue because its runner's Claude connection to Anthropic is in a region Anthropic does not offer
   *  Claude in (docs/claude-region-check-contract.md §11): PENDING with a region sentence, and nothing of it out on a
   *  delivery. Moving it to another machine is one of the ways out of that wait. */
  regionHeld?: boolean;
}

export type SessionMoveVerdict =
  /** It cannot move anywhere now, for `reason`. */
  | { reason: string; needsEnd: false }
  /** It can move: at once when released; when `needsEnd` (idle but still held, or already being let go) the move
   *  releases it first and waits for that. The wire keeps the name `needsEnd` for clients that still end it themselves. */
  | { reason: null; needsEnd: boolean };

/**
 * May this session leave its workspace? Only a released session moves: releasing is when its runner
 * commits what it left uncommitted, and a session moved before that would leave the work on the old
 * machine with nobody to commit it. An idle one is movable: the move releases it first (SessionsService
 * releaseForMove), which the person moving it never sees. So is one whose end was already asked for: its
 * release is under way, and the move waits for it.
 *
 * Except a session the region check holds (§11 of docs/claude-region-check-contract.md): queued, with
 * nothing running and nothing out on a delivery, and waiting on its machine rather than on anybody. It
 * moves as it is, at once, and the message it waits with runs on the machine it moves to; ending it
 * first would take that message with it.
 */
export function sessionMoveVerdict(s: SessionMoveFacts): SessionMoveVerdict {
  const refuse = (reason: string): SessionMoveVerdict => ({ reason, needsEnd: false });
  if (s.deletedAt) return refuse(MOVE_REFUSAL.TRASH);
  // Where these run is the project's or the task's to say, not the session's. A project's coordinator
  // conversation is not one of them: it moves, and its project's coordination workspace moves with it
  // (SessionsService.move). A judgment session the project opened for one fact stays where it was opened.
  if (s.dispatchOrigin === 'PROJECT_COORDINATOR') return refuse(MOVE_REFUSAL.COORDINATOR);
  if (s.taskId) return refuse(MOVE_REFUSAL.TASK);
  if (s.importSourceCwd != null) return refuse(MOVE_REFUSAL.IMPORTING);
  if (s.runtime === null) return refuse(MOVE_REFUSAL.ENGINE_UNKNOWN);
  const ended = isReleased(s);
  const turn = turnStateOf(s);
  // Its end was asked for: whatever it was doing stops, and the runner releases it.
  const releasing = !ended && s.cancelRequestedAt != null;
  // Held for its runner's region: its queue is what moves with it.
  const regionHeld = !releasing && !!s.regionHeld && turn === 'QUEUED' && s.liveApprovals === 0;
  if (!ended && !releasing) {
    // Generating (isSessionGenerating's rule, common/session-generating.ts, on the turn state): a dispatched turn, or
    // the engine's own turn on a parked session.
    const generating = turn === 'IN_FLIGHT' || (turn === null && s.engineTurnActive);
    if (
      !regionHeld &&
      (turn === 'QUEUED' ||
        generating ||
        s.liveApprovals > 0 ||
        s.queuedTurns > 0)
    ) {
      return refuse(MOVE_REFUSAL.STOP);
    }
    if (s.runningBgShells.length > 0) return refuse(MOVE_REFUSAL.BACKGROUND);
  }
  if (s.mergeStatus === 'pending') return refuse(MOVE_REFUSAL.MERGE);
  if (s.commitStatus === 'pending') return refuse(MOVE_REFUSAL.COMMIT);
  if (s.mergeRecoveryOpen) return refuse(MOVE_REFUSAL.MERGE_REPAIR);
  // The auto-retry sweeper's own predicate (AutoRetryService.sweep): a retryAt it would never act
  // on — left on a session that ended some other way — is not a retry anybody is waiting for.
  const retryArmed =
    s.retryAt != null &&
    s.completedAt == null &&
    ((isParked(s) && s.cancelRequestedAt == null)
      || releaseWasFailure({ ...s, endReason: s.endReason ?? null, lastTurnOutcome: s.lastTurnOutcome ?? null }));
  if (retryArmed) return refuse(MOVE_REFUSAL.RETRY);
  return { reason: null, needsEnd: !ended && !regionHeld };
}

/** What a workspace offers as a place to move to (§5.2, "目标 Workspace"). */
export interface MoveTargetFacts {
  enabled: boolean;
  runnerId: string | null;
  runner: { name: string; displayName: string | null; capabilities: string[]; engines: unknown } | null;
  /** Why the machine does not take this session's work: a member's own that is not open to them (runners/added-runner.ts). */
  notTaken?: string;
}

/** The machine `machineId` names, or the first that takes the work of `person`, whose session it is. */
export function moveTargetOf<R extends NonNullable<MoveTargetFacts['runner']>>(
  workspace: { enabled: boolean; machines: (MachineAdded & { id: string; runnerId: string; workDir: string; runner: R; schedulingMode?: string })[] },
  person: string | null,
  machineId?: string,
) {
  const machine = workspace.machines.find(m => machineId ? m.id === machineId : m.schedulingMode !== 'MANUAL' && !machineRefusal(m, person));
  return {
    enabled: workspace.enabled,
    machineId: machine?.id ?? null,
    runnerId: machine?.runnerId ?? null,
    workDir: machine?.workDir ?? null,
    runner: machine?.runner ?? null,
    notTaken: machine && machineRefusal(machine, person)?.message,
  };
}

/** A runner as the panel names it. */
export function runnerLabel(runner: { name: string; displayName: string | null }): string {
  return runner.displayName?.trim() || runner.name;
}

/**
 * Why `session` cannot move to `target`, or null when it can. An offline runner is no reason: the
 * move only changes where the session belongs, and its next message waits for the runner.
 */
export function moveTargetRefusal(
  session: { runtime: AgentProvider | null; assignedRunnerId: string | null },
  target: MoveTargetFacts,
  machine?: { online: boolean; git: boolean },
): string | null {
  if (!target.enabled) return 'This workspace is disabled.';
  if (!target.runnerId || !target.runner) return 'This workspace has no runner.';
  if (session.runtime === null) return MOVE_REFUSAL.ENGINE_UNKNOWN;
  if (target.notTaken) return target.notTaken;
  const runner = runnerLabel(target.runner);
  if (machine) {
    if (target.runnerId === session.assignedRunnerId) return 'This session is already on this machine.';
    if (!machine.online) return `${runner} is offline.`;
    if (!target.runner.capabilities.includes(SESSION_MACHINE_MOVE_V1)) return `Update ${runner} to move sessions here`;
    if (!machine.git) return `${runner} needs a shared Git remote to move sessions here.`;
  }
  // As the New Session picker reads the report: an engine the runner says is not installed. No report,
  // or none for this engine, is a runner too old to say — not one that cannot run it.
  const engine = sanitizeRunnerEngines(target.runner.engines)?.find((entry) => entry.engine === session.runtime);
  if (engine && !engine.installed) return `${runner} can't run ${RUNTIME_LABEL[session.runtime]}`;
  // A move to another workspace needs the checkout checks (§5.5); a machine switch asked for its own capability above.
  // A handoff also needs a runner that reads the seed: a Codex thread lives in the account directory of the machine
  // that ran it, so on another runner it is handed over (moveIsHandoff).
  const { capabilities } = target.runner;
  const handoff = moveIsHandoff(session.runtime, target.runnerId === session.assignedRunnerId);
  if ((!machine && !capabilities.includes(SESSION_MOVE_V1)) || (handoff && !capabilities.includes(SESSION_HANDOFF_V1))) {
    return `Update ${runner} to move sessions here`;
  }
  return null;
}

/** Why a held session can't move now: the move releases it first, which its runner does (commits what it left), and
 *  that runner is away. */
export function moveNeedsRunnerOnline(runner: { name: string; displayName: string | null } | null): string {
  return `${runner ? runnerLabel(runner) : 'Its runner'} has to be online to move this session.`;
}

/**
 * The branch after a move: the same name, which the new workspace checks out afresh from its own
 * repository. Only a change of worktree setting changes it — a session moving into a workspace that
 * isolates its sessions gets a branch of its own, one moving out of it runs in the shared directory.
 */
export function branchAfterMove(
  session: { branch: string | null; title: string },
  fromWorktree: boolean,
  toWorktree: boolean,
): string | null {
  if (fromWorktree === toWorktree) return session.branch;
  return toWorktree ? session.branch ?? makeBranchName(session.title) : null;
}

/**
 * Whether the move hands the conversation over rather than carrying it: its engine cannot take its own conversation
 * to where the session goes, so the session starts a new one there, seeded from Orbit's record of the old one (runner
 * session_handoff.go). Claude's is carried on the same runner and rebuilt natively on another (runner
 * transcript_rebuild.go). A Codex thread, and PI's session file, are the runner's, so they continue on the same runner
 * and are handed over on another. Every other engine's conversation is handed over wherever it goes.
 */
export function moveIsHandoff(runtime: AgentProvider, sameRunner: boolean): boolean {
  if (runtime === AgentProvider.CLAUDE) return false;
  if (runtime === AgentProvider.CODEX || runtime === AgentProvider.PI) return !sameRunner;
  return true;
}

/** How the Move panel says the conversation comes along (SessionMoveTarget.conversation), from the same rule the move
 *  itself follows. An engine nobody can tell cannot move, so what is said of it is never shown. */
export function moveConversation(runtime: AgentProvider | null, sameRunner: boolean): SessionMoveTarget['conversation'] {
  if (runtime !== null && moveIsHandoff(runtime, sameRunner)) return 'handedOver';
  return sameRunner ? 'continues' : 'rebuilt';
}

/**
 * What a move writes when the session's next conversation is a new one, seeded from Orbit's record (moveIsHandoff, or a
 * handoff still waiting from an earlier move). The runtime session id goes, since the conversation it names is not one
 * the engine can open where the session is going, and the seed-from-record flag is set, to where the session came from
 * for the note its handoff opens with. A claim that carries the flag starts the engine's new-session path, and the
 * runner's `session_handoff` event clears it.
 *
 * `fromMachine` names the machine a switch within the workspace (§5.8) leaves: the branch goes with the session, so the
 * flag names the machine instead of the workspace, and the note says the code came along. A move to another workspace
 * leaves the code behind.
 *
 * A flag already set stays as it is: that handoff has not been taken yet, so the conversation, and the work done in it,
 * are still where it says. One a machine switch set is the exception when the session then moves to another workspace:
 * the code that came along is left there after all, so the flag names that workspace.
 */
export function handoffAfterMove(
  session: { seedFromRecord: unknown; branch: string | null; workspace: { name: string } | null },
  fromMachine?: string,
) {
  const waiting = session.seedFromRecord != null;
  const { machine, engine, workspace } = sessionHandoffSeedOf(session.seedFromRecord);
  // So is one an engine switch set: the code was where the session ran, and is left there now.
  const codeLeftNow = (!fromMachine && !!machine) || (!!engine && !machine && !workspace);
  if (waiting && !codeLeftNow) return { runtimeSessionId: null };
  return {
    runtimeSessionId: null,
    seedFromRecord: {
      ...(fromMachine ? { machine: fromMachine } : session.workspace?.name ? { workspace: session.workspace.name } : {}),
      ...(session.branch ? { branch: session.branch } : {}),
      ...(engine ? { engine } : {}),
    },
  };
}

/** A stored seed-from-record flag as the claim hands it to the runner (ClaimedSession.seedFromRecord). */
export function sessionHandoffSeedOf(stored: unknown): SessionHandoffSeed {
  const seed = stored !== null && typeof stored === 'object' ? (stored as Record<string, unknown>) : {};
  return {
    ...(typeof seed.workspace === 'string' && seed.workspace ? { workspace: seed.workspace } : {}),
    ...(typeof seed.machine === 'string' && seed.machine ? { machine: seed.machine } : {}),
    ...(typeof seed.branch === 'string' && seed.branch ? { branch: seed.branch } : {}),
    ...(typeof seed.engine === 'string' && seed.engine ? { engine: seed.engine } : {}),
  };
}

/**
 * The account columns a move writes (§5.1). On the same runner the session stays on the account it
 * actually runs on, written onto the session: an empty column follows the workspace, and a Codex
 * conversation lives in its account's directory (a Claude or Kimi one too). A Cursor CLI conversation
 * lives in the session's own, but is not known to continue on another account (D5,
 * CURSOR_ACCOUNT_MOVE_V1), so it stays where it is too. On another runner the columns are cleared and
 * follow the new workspace — an account id names a slot on one machine only. The account it runs on is
 * read off the runner's report alone (reportedRunAccount): one still on a Default its owner removed from
 * Orbit is written onto that Default, and moved off it, with its transcript told, before its next turn.
 */
export function accountsAfterMove(args: {
  sameRunner: boolean;
  session: {
    provider: string;
    claudeAccount: string | null;
    codexAccount: string | null;
    kimiAccount: string | null;
    cursorAccount: string | null;
  };
  from: {
    env: unknown;
    claudeAccount: string | null;
    codexAccount: string | null;
    kimiAccount: string | null;
    cursorAccount: string | null;
  } | null;
  runnerEngines: unknown;
}): {
  claudeAccount?: string | null;
  claudeAccountPinned?: boolean;
  codexAccount?: string | null;
  codexAccountPinned?: boolean;
  antigravityAccount?: string | null;
  antigravityAccountPinned?: boolean;
  kimiAccount?: string | null;
  kimiAccountPinned?: boolean;
  cursorAccount?: string | null;
  cursorAccountPinned?: boolean;
} {
  if (!args.sameRunner) {
    return {
      claudeAccount: null, claudeAccountPinned: false, codexAccount: null, codexAccountPinned: false,
      antigravityAccount: null, antigravityAccountPinned: false, kimiAccount: null, kimiAccountPinned: false,
      cursorAccount: null, cursorAccountPinned: false,
    };
  }
  // A configured provider or a pool runs on a credential of its own, not on one of the runner's accounts.
  const { session } = args;
  if (session.provider === AgentProvider.CLAUDE) {
    const choice = { claudeAccount: session.claudeAccount ?? args.from?.claudeAccount };
    const current = reportedRunAccount(AgentProvider.CLAUDE, args.from?.env, choice, args.runnerEngines);
    return typeof current === 'string' ? { claudeAccount: current } : {};
  }
  if (session.provider === AgentProvider.CODEX) {
    const choice = { codexAccount: session.codexAccount ?? args.from?.codexAccount };
    const current = reportedRunAccount(AgentProvider.CODEX, args.from?.env, choice, args.runnerEngines);
    return typeof current === 'string' ? { codexAccount: current } : {};
  }
  if (session.provider === AgentProvider.KIMI) {
    const choice = { kimiAccount: session.kimiAccount ?? args.from?.kimiAccount };
    const current = reportedRunAccount(AgentProvider.KIMI, args.from?.env, choice, args.runnerEngines);
    return typeof current === 'string' ? { kimiAccount: current } : {};
  }
  if (session.provider === AgentProvider.CURSOR) {
    const choice = { cursorAccount: session.cursorAccount ?? args.from?.cursorAccount };
    const current = reportedRunAccount(AgentProvider.CURSOR, args.from?.env, choice, args.runnerEngines);
    return typeof current === 'string' ? { cursorAccount: current } : {};
  }
  return {};
}

/** How many files the session's branch changed, as its runner last reported them. */
export function changedFileCount(changedFiles: unknown): number {
  return Array.isArray(changedFiles) ? changedFiles.length : 0;
}

/** Whether the branch's work is already in its merge target: the runner's verdict, or — where the
 *  runner has not given one — the last merge Orbit made of it (as the worktree status bar reads it). */
export function branchIsMerged(session: { branchMerged: boolean | null; mergeStatus: string | null }): boolean {
  return session.branchMerged ?? session.mergeStatus === 'merged';
}

/** The branch the session's work merges into: the one picked for it, its project's integration line
 * when it is a code task, its workspace's remembered one, else what the runner auto-detects (main,
 * else master). */
export function mergeTargetOf(
  session: { mergeTarget: string | null; mergeTargets: string[] },
  workspaceDefault: string | null | undefined,
  projectIntegrationRef?: string | null,
): string {
  if (session.mergeTarget) return session.mergeTarget;
  if (projectIntegrationRef) return branchName(projectIntegrationRef);
  if (workspaceDefault) return workspaceDefault;
  return !session.mergeTargets.includes('main') && session.mergeTargets.includes('master') ? 'master' : 'main';
}

/** Whether a session is as it was at `before`, its recap aside. Ending a session asks for its last recap
 *  (recap.ts), which is written to the row while a switch runs and changes nothing the switch carries. */
export function unchangedButRecap(before: Session, now: Session): boolean {
  const { updatedAt, recapText, recapAt, recapEventSeq, recapClaimedAt } = now;
  return before.updatedAt.getTime() === updatedAt.getTime()
    || isDeepStrictEqual({ ...before, updatedAt, recapText, recapAt, recapEventSeq, recapClaimedAt }, now);
}
