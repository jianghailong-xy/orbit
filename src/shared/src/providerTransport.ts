import { AgentProvider } from './enums';

/**
 * How a built-in runtime's engine process is driven across a session's turns. This mirrors
 * the runner's own table (`src/runner-go/provider_runtime.go`), which is where the answer is
 * actually acted on; it exists here because the control plane has to decide, before the
 * runner ever sees the turn, whether a message can be written into the turn already running.
 */
export type ProviderTransport = 'stream-json' | 'json-rpc' | 'one-shot';

export const PROVIDER_TRANSPORTS: Record<AgentProvider, ProviderTransport> = {
  // One process for the whole session, spoken to in stream-json JSONL over a stdin that
  // stays open: a `result` is a turn boundary, not an exit, so a frame written while the
  // engine is mid-turn reaches the process that is already working.
  [AgentProvider.CLAUDE]: 'stream-json',
  // Also one resident process, driven by a JSON-RPC conversation. Its turn call is
  // outstanding until the turn ends, but the conversation itself stays open beside it —
  // whether a second frame can join that turn is the engine's own question, not the
  // transport's (see MID_TURN_STEER).
  [AgentProvider.CODEX]: 'json-rpc',
  [AgentProvider.KIMI]: 'json-rpc',
  // ACP JSON-RPC over one resident process; a prompt remains outstanding until ordered updates
  // settle. Mid-turn steering is injected via Orbit's loopback `orbit-steer` Cordis plugin
  // calling `agent.steer()` (`SESSION_DSH_STEER_V1`).
  [AgentProvider.DSH]: 'json-rpc',
  // Cursor CLI's own ACP server (`agent acp`), one resident process per session. A second
  // `session/prompt` mid-turn cancels the running turn (docs/cursor-runtime-contract.md §3.2), so it
  // has no mid-turn steer either: Orbit queues the message for the next turn (see MID_TURN_STEER).
  [AgentProvider.CURSOR]: 'json-rpc',
  [AgentProvider.GROK]: 'json-rpc',
  // One resident `pi --mode rpc` process per session, strict LF-delimited JSONL over stdio.
  // Mid-turn steering queues via RPC `steer` and delivers after the current tool batch with a
  // target-bound claim receipt on `message_start(role=user)` (docs/pi-runtime-contract.md §6.3).
  [AgentProvider.PI]: 'json-rpc',
  // One process per turn, carrying that turn's prompt and exiting with it.
  [AgentProvider.OPENCODE]: 'one-shot',
  // One resident `agy acp` process per session, JSON-RPC 2.0 over stdio. A second
  // `session/prompt` sent mid-turn hands off ownership of the running turn to the new prompt
  // (`SESSION_ANTIGRAVITY_STEER_V1`).
  [AgentProvider.ANTIGRAVITY]: 'json-rpc',
};

/**
 * The runner capability a codex steer must be declared under, in the header every runner
 * sends (`X-Orbit-Runner-Capabilities`, stored on `Runner.capabilities` each heartbeat).
 *
 * Codex mid-turn delivery is `turn/steer`, which arrived long after the `steer` kind did:
 * every runner already in the field answers one for codex by refusing it. Filing a codex
 * steer for a runner that has not said this word would turn today's quiet queueing into a
 * visible failure on every mid-turn message — see docs/codex-turn-steer-contract.md §6.1.
 */
export const SESSION_CODEX_STEER_V1 = 'session-codex-steer-v1';

/**
 * The runner capability an Antigravity steer must be declared under (`X-Orbit-Runner-Capabilities`).
 *
 * Antigravity mid-turn delivery runs over `agy acp` (concurrent `session/prompt` handoff), which
 * arrived after the stream-json driver that refused steers; gating on this token keeps older
 * runners safely queueing mid-turn messages.
 */
export const SESSION_ANTIGRAVITY_STEER_V1 = 'session-antigravity-steer-v1';

/**
 * The runner capability a Kimi steer must be declared under (`X-Orbit-Runner-Capabilities`).
 *
 * Kimi mid-turn delivery runs over `kimi server --json` (`POST /api/v1/sessions/{id}/steer`),
 * which arrived after the ACP driver that refused steers; gating on this token keeps older
 * runners safely queueing mid-turn messages.
 */
export const SESSION_KIMI_STEER_V1 = 'session-kimi-steer-v1';

/**
 * The runner capability a DeepSeek Harness steer must be declared under (`X-Orbit-Runner-Capabilities`).
 *
 * DeepSeek Harness mid-turn delivery calls `agent.steer()` through Orbit's authenticated loopback
 * `orbit-steer` Cordis plugin (`dsh --profile acp`), which arrived after the initial ACP driver
 * that refused steers; gating on this token keeps older runners safely queueing mid-turn messages.
 */
export const SESSION_DSH_STEER_V1 = 'session-dsh-steer-v1';

/**
 * The runner capability a PI steer must be declared under (`X-Orbit-Runner-Capabilities`).
 *
 * PI mid-turn delivery runs over `pi --mode rpc` (`{"type":"steer",...}`) with target-bound claim
 * receipts emitted by `orbit-gate.ts` on `message_start(role=user)` (docs/pi-runtime-contract.md §6.3);
 * gating on this token keeps older runners safely queueing mid-turn messages.
 */
export const SESSION_PI_STEER_V1 = 'session-pi-steer-v1';

/**
 * The runner protocol that makes CURRENT_WORK receipts decidable: startup-envelope delivery,
 * target-aware steer delivery, and a durable USER flush before every turn-complete/finalize.
 * API admission and inbox dequeue both require it, so a stale heartbeat cannot authorize an old
 * poller and a mixed runner fleet fails explicitly instead of losing accepted authored input.
 */
export const SESSION_CURRENT_WORK_ROUTING_V1 = 'session-current-work-routing-v1';

export function supportsSessionCurrentWorkRouting(
  declaredCapabilities?: readonly string[],
): boolean {
  return (declaredCapabilities ?? []).some(
    (value) => value.trim().toLowerCase() === SESSION_CURRENT_WORK_ROUTING_V1,
  );
}

/** No declaration needed: this runtime's mid-turn delivery shipped with the `steer` kind
 *  itself, so asking for one would withdraw it from the entire installed fleet. */
const ALWAYS = null;
/** Nothing to fold a message into — a mid-turn message here stays an ordinary queued turn. */
const NEVER = false;

/**
 * Per runtime, whether a message sent mid-turn can be written INTO the running turn, and
 * what the runner holding the session must have declared before one is filed.
 *
 * Keyed on the RUNTIME rather than its transport, because the transport does not answer the
 * question: codex, kimi, antigravity, dsh and cursor are all driven over resident JSON-RPC/server
 * sessions, while only the runtimes with an actual mid-turn delivery method steer.
 */
const MID_TURN_STEER: Record<AgentProvider, string | typeof ALWAYS | typeof NEVER> = {
  [AgentProvider.CLAUDE]: ALWAYS,
  [AgentProvider.CODEX]: SESSION_CODEX_STEER_V1,
  // `kimi server --json` supports mid-turn steering via `POST /api/v1/sessions/{id}/steer` on
  // runners that declare SESSION_KIMI_STEER_V1; older ACP runners keep queueing mid-turn messages.
  [AgentProvider.KIMI]: SESSION_KIMI_STEER_V1,
  // `dsh --profile acp` supports mid-turn steering via Orbit's `orbit-steer` Cordis plugin
  // (`agent.steer()`) on runners that declare SESSION_DSH_STEER_V1; older runners keep queueing.
  [AgentProvider.DSH]: SESSION_DSH_STEER_V1,
  [AgentProvider.OPENCODE]: NEVER,
  // `agy acp` supports mid-turn steering via concurrent `session/prompt` handoff on runners
  // that declare SESSION_ANTIGRAVITY_STEER_V1; older runners keep queueing mid-turn messages.
  [AgentProvider.ANTIGRAVITY]: SESSION_ANTIGRAVITY_STEER_V1,
  // A prompt sent mid-turn would cancel the running turn rather than join it (cursor contract §3.2).
  [AgentProvider.CURSOR]: NEVER,
  [AgentProvider.GROK]: NEVER,
  // `pi --mode rpc` supports after-tool-batch steering via RPC `steer` + claim receipt on runners
  // that declare SESSION_PI_STEER_V1; older runners keep queueing mid-turn messages.
  [AgentProvider.PI]: SESSION_PI_STEER_V1,
};

/**
 * Whether a message sent while this runtime is mid-turn can be written INTO that turn
 * (filed as a `steer`) instead of queued behind its result.
 *
 * For every other runtime a mid-turn message stays an ordinary queued `message` — which is
 * exactly what it always was, and what its client already knows how to show. Asking this
 * BEFORE filing the turn is what keeps a steer from being handed to a session loop that has
 * no case for it: the turn is leased and never re-leased, so a steer nobody consumes is a
 * message gone for good.
 *
 * `declaredCapabilities` is what the runner that will execute this session says it can do.
 * "This runtime can be steered" and "the runner holding this session can steer it" are
 * different questions, and only the second one is safe to deploy a control plane ahead of:
 * absent capabilities mean not declared, so an unknown can only ever withhold a steer and
 * leave the message queueing exactly as it does today — never invent one.
 *
 * The first argument is a RUNTIME, not a session's declared provider: a configured (BYOK)
 * provider borrows a built-in runtime, so resolve it with `execRuntime` first.
 */
export function supportsMidTurnSteer(runtime: string, declaredCapabilities?: readonly string[]): boolean {
  const required = MID_TURN_STEER[runtime as AgentProvider];
  if (required === ALWAYS) return true;
  if (required === NEVER || required === undefined) return false;
  return (declaredCapabilities ?? []).some((value) => value.trim().toLowerCase() === required);
}

/**
 * Whether this runtime can take a message into a running turn at all, whatever the runner holding
 * it declared: what a client asks before it offers to send a queued message into the turn (the
 * tray's Steer). The server still asks the runner (`supportsTargetBoundCurrentWorkSteer`) and
 * refuses for one too old, so this can only withhold an offer that would always be refused.
 */
export function runtimeTakesMidTurnSteer(runtime: string): boolean {
  const required = MID_TURN_STEER[runtime as AgentProvider];
  return required !== NEVER && required !== undefined;
}

/**
 * Whether an explicit CURRENT_WORK message can be fenced to one exact executable turn.
 *
 * Codex app-server addresses an exact engine turn id. Claude has no provider-side address, so its
 * routing-v1 runner binds the frame to the active Orbit turn and tears down that provider
 * generation if the target result wins before replay acknowledgement. Runtimes with neither
 * mechanism are rejected. This remains deliberately narrower than legacy steering support.
 */
export function supportsTargetBoundCurrentWorkSteer(
  runtime: string,
  declaredCapabilities?: readonly string[],
): boolean {
  return supportsSessionCurrentWorkRouting(declaredCapabilities)
    && supportsMidTurnSteer(runtime, declaredCapabilities);
}

/**
 * The runner capability that makes a steer the engine has not read yet withdrawable: the runner
 * takes a `withdraw` turn and asks the resident engine to drop the message (claude's
 * `cancel_async_message`), and the engine's own answer — dropped, or already read — is the outcome.
 *
 * Claude only. Codex buffers a steer inside the running turn with no call that takes one back, so
 * a codex steer is handed over for good the moment `turn/steer` returns; the other runtimes never
 * steer at all (their mid-turn messages queue, and a queued message is cancelled by the control
 * plane alone).
 */
export const SESSION_CLAUDE_STEER_WITHDRAW_V1 = 'session-claude-steer-withdraw-v1';

/**
 * Whether a steer already handed to this runtime can still be taken back before it is read.
 * Asked of the RUNTIME a session executes on (`execRuntime`), and of what the runner holding it
 * declared: absent capabilities mean not declared, so a runner that predates `withdraw` keeps the
 * refusal every steer has always had rather than being sent a turn it has no arm for.
 */
export function supportsSteerWithdraw(runtime: string, declaredCapabilities?: readonly string[]): boolean {
  return runtime === AgentProvider.CLAUDE
    && (declaredCapabilities ?? []).some((value) => value.trim().toLowerCase() === SESSION_CLAUDE_STEER_WITHDRAW_V1);
}
