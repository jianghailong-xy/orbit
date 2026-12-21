import { RunEventType } from './enums';

/**
 * Maximum UTF-8 bytes in a foreground tool's transient output snapshot.
 *
 * Unlike a durable tool_result, tool_output has no database row for another API replica to
 * fetch. Keeping its content at 1 KiB guarantees that even the JSON worst case (every byte
 * escaped as `\\u00xx`) fits inside the control plane's 7 KB PostgreSQL NOTIFY envelope.
 * The runner mirrors this value; the API enforces it again at ingress and broadcasts the event
 * with top-level seq 0 so clients never mistake the non-durable snapshot for a resumable cursor.
 * Its canonical payload is `{ toolUseId, content, snapshotSeq }`; snapshotSeq is the runner's
 * original monotonic seq and orders live snapshots only. While a foreground shell is running,
 * unchanged non-empty content is replayed every five seconds so a reconnect can recover it.
 */
export const TOOL_OUTPUT_SNAPSHOT_MAX_BYTES = 1024;

/** Token usage as reported by Claude Code (`result.usage`). */
export interface TokenUsage {
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens: number;
  cache_read_input_tokens: number;
}

/** Per-model cost/token breakdown (`result.modelUsage`). */
export interface ModelUsage {
  inputTokens: number;
  outputTokens: number;
  cacheCreationInputTokens: number;
  cacheReadInputTokens: number;
  costUSD: number;
}

/**
 * One normalized event in a run's stream. The runner translates Claude Code SDK
 * messages (or `claude -p --output-format stream-json` events) into this shape,
 * the control plane persists it (run_events), and the UI replays it over SSE.
 */
export interface NormalizedRunEvent {
  /** Monotonic per-run sequence assigned by the runner; live-only synthesized events use 0. */
  seq: number;
  type: RunEventType;
  /** ISO-8601 timestamp from the runner. */
  ts: string;
  /** conversation_turn.id that produced this event; absent for session-level events. */
  turnId?: string;
  /** Event-type-specific data (text delta, tool name+input, result summary, ...). */
  payload: Record<string, unknown>;
}

export const emptyUsage = (): TokenUsage => ({
  input_tokens: 0,
  output_tokens: 0,
  cache_creation_input_tokens: 0,
  cache_read_input_tokens: 0,
});

/**
 * Does an assistant message / result text carry a Claude Code API error (e.g. content
 * filtering, a 4xx/5xx)? Such errors surface as an `assistant` text block followed by a
 * `result` with subtype `success` and no `is_error` flag — so failure detection that only
 * trusts `is_error`/`subtype` misses them. We key on the stable `API Error:` prefix Claude
 * Code uses. Heuristic, intentionally narrow; keep in sync with the runner's Go check.
 */
export function isApiErrorText(text: string | null | undefined): boolean {
  return !!text && text.trimStart().startsWith('API Error');
}

/**
 * Wording of a failure in the *connection* to the API rather than a credential it rejected:
 * Cloudflare's block page at the edge, and a socket the request died on. Claude Code wraps both in
 * "Failed to authenticate" — the page and the dropped socket arrive as
 * "Failed to authenticate. API Error: 403 …" — so without this the failure reads as a sign-in: the
 * session is moved off its account and told that account was signed out while every credential on
 * the runner is intact. Seen on 2026-11-13: two dozen sessions on three machines inside one
 * 4.5-minute window, every account signed in, all recovered when it lifted.
 *
 * The connection's answer, not the request's: the same request succeeds once it clears, so a text
 * carrying one of these is retried rather than handed to a human as a sign-in failure. Every
 * marker of a group must appear, and the text must *open* as the runtime's own failure (the
 * wrapper or an `API Error` line), so a reply that merely quotes one is an ordinary reply.
 * Kept in sync with the clients and the runner by EngineErrorsParityTests (macOS and Android)
 * and `isConnectionFailure` in the runner.
 */
export const EDGE_BLOCK_MARKERS = ['attention required', 'cloudflare'];
export const CONNECTION_DROPPED_MARKERS = ['econnreset'];
/**
 * A provider's gateway that timed out reaching its own upstream and passed the Go transport error on
 * as the body, under a status that says nothing: "API Error: 406 Post "https://dashscope-intl.aliyuncs.com/
 * apps/anthropic/v1/messages": read tcp [fdbd:…]:38248->[64:ff9b::…]:443: read: connection timed out"
 * (Qwen on DashScope, 2026-11-13). `read: ` is the syscall Go names, so only a transport error says it.
 */
export const CONNECTION_TIMED_OUT_MARKERS = ['read: connection timed out'];

const CONNECTION_FAILURE_MARKERS = [EDGE_BLOCK_MARKERS, CONNECTION_DROPPED_MARKERS, CONNECTION_TIMED_OUT_MARKERS];

export function isConnectionFailureText(text: string | null | undefined): boolean {
  if (!text) return false;
  const opening = text.trimStart().toLowerCase();
  // The runtime's wrapper, or the raw line when nothing wrapped it.
  if (!opening.startsWith('failed to authenticate') && !opening.startsWith('api error')) return false;
  return CONNECTION_FAILURE_MARKERS.some((markers) => markers.every((marker) => opening.includes(marker)));
}

/**
 * HTTP statuses an `API Error:` line may carry that describe the *provider*, not this request:
 * 529 is Anthropic's "overloaded", 500/502/503/504 are the generic upstream failures, and
 * 408/429 mean the call was early, not wrong. Every one of them succeeds on a plain re-send
 * once the far side recovers.
 *
 * Deliberately not listed: 400 (a prompt over the context limit, or output blocked by content
 * filtering), 401/403 (credentials) and 404. Those are facts about the request that a re-send
 * reproduces exactly — retrying them burns the account's quota and hides the error behind a
 * spinner.
 */
const RETRYABLE_API_ERROR_STATUSES = new Set([408, 429, 500, 502, 503, 504, 529]);

/**
 * Transport-level `API Error:` phrasings that carry no status code — the call never reached a
 * response to have one. As with {@link USAGE_LIMIT_ERROR_MARKERS}, only wording actually
 * observed is listed: an unrecognized error is left alone rather than retried, so a missing
 * entry costs a manual retry while a guessed one costs a silent retry loop.
 *
 * Plain lowercase substrings.
 */
export const RETRYABLE_API_ERROR_MARKERS = [
  // The stream died between the request and the reply. The runtime has several wordings for
  // the one event ("connection closed mid-response", "connection lost mid-response",
  // "response stalled mid-stream"), so key on the part they share rather than enumerating
  // them — both fragments only ever appear in this failure.
  'mid-response',
  'mid-stream',
  // Claude Code's wrapper around a socket/DNS failure.
  'connection error',
  'timed out',
  'timeout',
  // A 500 in prose. The runtime prints the status when it has a response to read one off and
  // just this sentence when it does not, so the codeless spelling needs its own entry.
  'internal server error',
  // A 529 body says `overloaded_error`; the status check already covers that one, but the
  // runtime also prints the bare word when it has no response to read a status off.
  'overloaded',
  // The runtime's last resort failing too. When a stream dies, Claude Code asks again without
  // streaming, and when that answer is not a reply either it says "API returned an empty or
  // malformed response (HTTP 200) — check for a proxy or gateway intercepting the request. …
  // This was the non-streaming retry of streaming request …, which failed with: watchdog; 0
  // stream events received." Seen on DeepSeek (2026-10-02), whose stream stayed silent until
  // the runtime's watchdog gave up on it. The phrase is the runtime's name for this one error
  // and is printed nowhere else; the "(HTTP 200)" is the fallback's, not a leading status.
  'empty or malformed response',
];

/**
 * The same transient failure in a runtime's own words, with no `API Error` prefix to key on.
 * Codex reports what it gives up on as the turn's error (an `error` event), not as a reply, and
 * words it itself. Matched at the start of the text, like the quota sentences: the runtime's
 * sentence is the whole message, and a reply that merely mentions one is not one.
 *
 * Plain lowercase prefixes, and only wording actually observed — the same rule as the lists above.
 */
/**
 * The one entry of the list below that is a rate limit the provider is applying right now — as opposed
 * to a spent quota, which is a reset away and has its own wording, or an overloaded model, which says
 * nothing about the credential.
 *
 * A pool can answer for this one and not the others: when a 429 outlasts the wait the pool gateway may
 * hold a request open for, the gateway records a short throttle on the credential
 * (providers/pool-gateway.service.ts throttledUntil), so the pool knows when the session can run again —
 * and can take it off that credential entirely while another one can serve. Only that answer is worth
 * preferring to the fixed backoff, which is why the two kinds are told apart.
 *
 * The list below spells the same string out a second time, and has to: macos/OrbitKit's
 * EngineErrorsParityTests reads THAT list's source text, so an entry written as a reference to this
 * constant — or arrived at through a spread — is an entry it cannot see, and the two ends then read as
 * drifted (they did, on main, on 2026-10-05). events.spec.ts pins the two spellings together.
 */
export const RATE_LIMIT_ENGINE_ERROR_PREFIX =
  'exceeded retry limit, last status: 429 too many requests';

/**
 * Antigravity's (agy's) wrapper around a model request its HTTP client could not complete: the connection
 * to Google broke before any answer came back. Seen on production on 2026-12-04, from a runner behind a
 * fake-IP proxy, after six minutes of uploading a 387k-token conversation:
 *
 *   agent executor error: generating and executing: request failed: Post "https://daily-cloudcode-pa
 *   .googleapis.com/v1internal:streamGenerateContent?alt=sse": write tcp …: write: broken pipe
 *
 * The request never reached the model, so nothing ran and a re-send is safe. Google's own refusals come
 * back with a status instead ("… generating and executing: Error 429, Message: …") and are not this.
 * The card words it as the dropped connection it is (`isDroppedConnectionErrorText`). Spelled out again in
 * the list below for the reason RATE_LIMIT_ENGINE_ERROR_PREFIX gives.
 */
export const DROPPED_CONNECTION_ERROR_PREFIX =
  'agent executor error: generating and executing: request failed: ';

/**
 * Antigravity's (agy's) other sentence for a request to Google that failed, its own words with no status or
 * detail: "There was a network issue connecting to the server, please try again." Seen on production on
 * 2026-12-16, three times in one turn, from a runner on the user's own Mac whose connection to
 * daily-cloudcode-pa.googleapis.com kept resetting (TLS resets, EOF on loadCodeAssist). Unlike
 * DROPPED_CONNECTION_ERROR_PREFIX it does not say the model never answered, so the card does not promise that
 * nothing ran (`isNetworkIssueErrorText`); a re-send resumes the conversation either way. Spelled out again in
 * the list below for the reason RATE_LIMIT_ENGINE_ERROR_PREFIX gives.
 */
export const NETWORK_ISSUE_ERROR_PREFIX = 'there was a network issue connecting to the server';
/**
 * The runner's message when `agy` could not reach Google to verify its saved Google sign-in
 * (`antigravityGoogleUnreachableMessage` in runner-go `antigravity_google_session.go`). Not a sign-out;
 * retried like `NETWORK_ISSUE_ERROR_PREFIX` with the "Can't reach Google" card.
 */
export const GOOGLE_SIGN_IN_UNREACHABLE_ERROR_PREFIX = 'antigravity could not check its google sign-in: ';

/**
 * Antigravity (`agy`) exiting abnormally mid-turn (`exitDetail()` in runner-go `antigravity.go` and
 * `antigravity_acp.go`: `"Antigravity exited with code 2 before finishing the turn"`, `"Antigravity exited
 * before finishing the turn"`, `"Antigravity signal: killed before finishing the turn"`) or dying during ACP
 * startup handshake (`initialize agy acp`, `session/new`, `session/resume`). Seen on production on
 * 2026-12-18 when host memory/disk pressure terminated `agy` with exit code 2. A re-send resumes the
 * conversation (`--conversation <id>` / `session/resume`) on a fresh `agy` process. Spelled out again in the
 * list below for the reason RATE_LIMIT_ENGINE_ERROR_PREFIX gives.
 */
export const ANTIGRAVITY_EXITED_ERROR_PREFIXES = [
  'antigravity exited ',
  'antigravity signal: ',
  'failed to start antigravity: initialize agy acp: ',
  'failed to start antigravity: authenticate agy acp: ',
  'failed to start antigravity: session/new: ',
  'failed to start antigravity: session/resume: ',
  'failed to start antigravity: session/set_mode(',
  'failed to start antigravity: session/set_model: ',
  'failed to start antigravity: agy acp returned no sessionid',
  'failed to start antigravity: prepare the private gemini directory: ',
  'failed to start antigravity: remove legacy approval hook: ',
  'failed to start antigravity: remove the approval hook a mode that asked left behind: ',
  'send prompt to antigravity: ',
];

/**
 * The runner failing with a filesystem / I/O error while inspecting the checkout's `.agents` or project MCP
 * configuration before starting the engine (`guardAntigravityProjectConfig` in `antigravity_home.go` and
 * `guardKimiProjectMCP` in `kimi_mcp_guard.go`, e.g. `"cannot safely inspect the checkout's .agents
 * configuration: inspect \"/home/orbit/orbit/.git\": stat /home/orbit/orbit/.git: input/output error"` on
 * 2026-12-18). Distinct from `"refusing to start …"`, which is a deliberate policy refusal on a checkout
 * manifest. Nothing ran, so a re-send once the filesystem error clears is safe. Spelled out again in the list
 * below for the reason RATE_LIMIT_ENGINE_ERROR_PREFIX gives.
 */
export const CHECKOUT_INSPECT_ERROR_PREFIX = 'cannot safely inspect ';

export const RETRYABLE_ENGINE_ERROR_PREFIXES = [
  // Codex's `serverOverloaded`: "Selected model is at capacity. Please try a different model."
  // OpenAI shedding load on one model. Codex does not retry it, but the same model answers again
  // minutes later: a task run it killed on 2026-09-29 went on, on the same model, when its owner
  // sent "continue" seven minutes after. Switching models is the fallback once retries run out.
  'selected model is at capacity',
  // Codex's terminal rate-limit error, optionally followed by the upstream request id. Codex does not
  // retry a 429 itself — measured on 0.160: one request, then the turn fails — so a limit that outlasts
  // the pool gateway's own wait reaches codex as this. Spelled out rather than referenced, for the
  // reason RATE_LIMIT_ENGINE_ERROR_PREFIX above gives.
  'exceeded retry limit, last status: 429 too many requests',
  // Antigravity losing the connection to Google before the model answered: DROPPED_CONNECTION_ERROR_PREFIX.
  'agent executor error: generating and executing: request failed: ',
  // Antigravity (agy) giving up a turn after the model's reply failed to generate on every attempt: "agent executor
  // error: generating and executing: A response attempt was discarded due to a generation error Output retries
  // exhausted after 4 attempts" (owner, 2026-12-13). Re-sent like a Claude overload mid-turn: the conversation is
  // resumed, so the model sees whatever its tools already did.
  'agent executor error: generating and executing: a response attempt was discarded due to a generation error',
  // Antigravity (agy) refusing to start on the model and effort it was given: `invalid model selection
  // (--model "gemini-4-neon" --effort "high"): --effort is not supported for model "gemini-4-neon"`.
  // agy checks the flags against the model list Google returns at sign-in, not its own; on production
  // on 2026-12-09 one such list briefly showed gemini-4-neon without thinking levels, and the same
  // flags started 12 seconds later. agy stops before any model request, so nothing ran.
  'invalid model selection (',
  // Antigravity's own sentence for a request to Google that failed: NETWORK_ISSUE_ERROR_PREFIX.
  'there was a network issue connecting to the server',
  // Antigravity unable to reach Google to verify its saved Google sign-in: GOOGLE_SIGN_IN_UNREACHABLE_ERROR_PREFIX.
  'antigravity could not check its google sign-in: ',
  // Antigravity exiting abnormally mid-turn or during ACP handshake: ANTIGRAVITY_EXITED_ERROR_PREFIXES.
  'antigravity exited ',
  'antigravity signal: ',
  'failed to start antigravity: initialize agy acp: ',
  'failed to start antigravity: authenticate agy acp: ',
  'failed to start antigravity: session/new: ',
  'failed to start antigravity: session/resume: ',
  'failed to start antigravity: session/set_mode(',
  'failed to start antigravity: session/set_model: ',
  'failed to start antigravity: agy acp returned no sessionid',
  'failed to start antigravity: prepare the private gemini directory: ',
  'failed to start antigravity: remove legacy approval hook: ',
  'failed to start antigravity: remove the approval hook a mode that asked left behind: ',
  'send prompt to antigravity: ',
  // Runner filesystem error while inspecting the checkout before starting: CHECKOUT_INSPECT_ERROR_PREFIX.
  'cannot safely inspect ',
];

/**
 * Is this a request the runner's own connection dropped before the provider answered? Retryable like the
 * rest of the list; the auto-retry card says so in those words rather than blaming the provider's API.
 */
export function isDroppedConnectionErrorText(text: string | null | undefined): boolean {
  if (!text) return false;
  return text.trimStart().toLowerCase().startsWith(DROPPED_CONNECTION_ERROR_PREFIX);
}

/**
 * Is this Antigravity saying it could not reach Google's server? Retryable like the rest of the list; the
 * auto-retry card names the runner and its network rather than the provider's API.
 */
export function isNetworkIssueErrorText(text: string | null | undefined): boolean {
  if (!text) return false;
  const opening = text.trimStart().toLowerCase();
  return (
    opening.startsWith(NETWORK_ISSUE_ERROR_PREFIX) ||
    opening.startsWith(GOOGLE_SIGN_IN_UNREACHABLE_ERROR_PREFIX)
  );
}

/**
 * Is this Antigravity (`agy`) exiting abnormally mid-turn or during ACP startup handshake? Retryable like
 * the rest of the list; the auto-retry card names Antigravity and the runner rather than blaming the API.
 */
export function isAntigravityExitedErrorText(text: string | null | undefined): boolean {
  if (!text) return false;
  const opening = text.trimStart().toLowerCase();
  return ANTIGRAVITY_EXITED_ERROR_PREFIXES.some((prefix) => opening.startsWith(prefix));
}

/**
 * Is this the runner failing to read the checkout's `.agents` or project MCP configuration due to a
 * filesystem error before starting the engine? Retryable like the rest of the list; the auto-retry card
 * names the runner's checkout/disk rather than blaming the provider's API.
 */
export function isCheckoutInspectErrorText(text: string | null | undefined): boolean {
  if (!text) return false;
  return text.trimStart().toLowerCase().startsWith(CHECKOUT_INSPECT_ERROR_PREFIX);
}

/**
 * Is this the rate-limit kind of transient failure? Such a failure is the one kind a pool can be asked
 * about, rather than answered with a fixed backoff.
 */
export function isRateLimitApiErrorText(text: string | null | undefined): boolean {
  if (!text) return false;
  return text.trimStart().toLowerCase().startsWith(RATE_LIMIT_ENGINE_ERROR_PREFIX);
}

/**
 * Is this API error the transient kind — the provider being briefly unable to answer, rather
 * than anything about the message? Such a failure carries no information about the work: the
 * same message sent a minute later usually succeeds, which is what makes it safe to re-send
 * on the user's behalf (see the session's armed retry).
 *
 * Default is NOT retryable. An `API Error` line we cannot place stays a plain error in the
 * transcript, because the failure mode of guessing wrong is an automatic loop that re-sends
 * into a wall.
 */
export function isRetryableApiErrorText(text: string | null | undefined): boolean {
  if (!text) return false;
  const opening = text.trimStart().toLowerCase();
  if (RETRYABLE_ENGINE_ERROR_PREFIXES.some((prefix) => opening.startsWith(prefix))) return true;
  // An edge block or a dropped socket is the one 403 a re-send does fix: the connection clears on
  // its own, as it did within minutes on 2026-11-13. A credential 403 below stays non-retryable.
  if (isConnectionFailureText(text)) return true;
  if (!isApiErrorText(text)) return false;
  const lower = text!.toLowerCase();
  // The status, when there is one, is authoritative: a 400 whose message happens to contain
  // the word "timeout" is still a 400. It arrives in two shapes — the raw dump the runtime
  // prints when it has a response to read ("API Error: 429 …"), and its friendlier wrapper
  // for a request the API turned away ("API Error: Request rejected (429) · This request
  // would exceed your account's rate limit. Please try again later.").
  const status =
    lower.match(/^\s*api error:?\s*(\d{3})\b/) ??
    lower.match(/^\s*api error:?\s*request rejected \((\d{3})\)/);
  if (status) return RETRYABLE_API_ERROR_STATUSES.has(Number(status[1]));
  return RETRYABLE_API_ERROR_MARKERS.some((marker) => lower.includes(marker));
}

/**
 * Does an assistant message / result text carry a *sign-in* failure — the runtime's stored
 * credentials being gone, expired or rejected ("Failed to authenticate: OAuth session expired
 * and could not be refreshed")? Like an API error this arrives as plain `assistant` text with a
 * `success` result, so nothing upstream treats the turn as failed; unlike one it is not
 * retryable by the model, and the remedy is a human action on the runner (or in Providers).
 * Kept separate from `isApiErrorText` precisely because the remedy differs — the UI shows
 * sign-in guidance rather than a bare error line.
 *
 * Keys on the runtime's stable `Failed to authenticate` prefix. Heuristic, intentionally
 * narrow; keep in sync with the runner's Go check (isAuthError in claude.go). A failure of the
 * connection — Cloudflare's block page, a dropped socket — is excluded (isConnectionFailureText):
 * the credentials are fine there, and treating it as a sign-in failure moves the session off an
 * account that never left.
 */
export function isAuthErrorText(text: string | null | undefined): boolean {
  if (!text || isConnectionFailureText(text)) return false;
  return text.trimStart().startsWith('Failed to authenticate');
}

/**
 * Wording, in the provider's own words, that marks a run as killed by an exhausted account
 * quota rather than by anything about the run itself. Only messages actually observed in the
 * wild are listed (`session.error` on a FAILED run); add one when a new runtime's message
 * shows up rather than guessing at its phrasing.
 *
 * Also used as a SQL `contains` filter, so keep every entry a plain lowercase substring.
 */
export const USAGE_LIMIT_ERROR_MARKERS = [
  // Codex app-server: "You've hit your usage limit. Visit https://chatgpt.com/codex/settings/
  // usage to purchase more credits or try again at Aug 9th, 2026 1:26 PM."
  'hit your usage limit',
  // Claude Code, rolling 5-hour window: "You've hit your session limit · resets 6:20pm
  // (Europe/Berlin)". Arrives as plain `assistant` text with a `success` result — same path
  // as an API error, so nothing upstream treats the turn as failed.
  'hit your session limit',
  // Claude Code 2.1.312 and later, the same window renamed: "You've hit your 5-hour limit ·
  // resets 1:30pm (America/Los_Angeles)".
  'hit your 5-hour limit',
  // Claude Code, 7-day window: "You've hit your weekly limit · resets 1pm (Europe/Berlin)".
  // The date is present only when the reset is not today ("resets Aug 3, 1pm (…)").
  'hit your weekly limit',
  // Claude Code, one model's own allowance: "You've hit your Fable limit · resets Dec 9, 6am
  // (Asia/Shanghai). Switch to another model, or manage usage credits at …". The name in it is the
  // model's and changes with every model, so the marker is the part that doesn't: the limit and its
  // reset. It covers the session, 5-hour and weekly sentences too, which keep their own entries for
  // runtimes that word those differently.
  'limit · resets',
  // Antigravity CLI (agy), Google-account individual quota (production 2026-12-07):
  // "Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 40m27s."
  'individual quota reached',
  // Antigravity CLI (agy), Gemini API-key quota 429 (testdata/antigravity/error-quota-429):
  // "agent executor error: generating and executing: Error 429, Message: You exceeded your current quota, Status: RESOURCE_EXHAUSTED, Details: [map[@type:type.googleapis.com/google.rpc.RetryInfo retryDelay:40s]]"
  'agent executor error: generating and executing: error 429, message: you exceeded your current quota',
];

/** The windows Claude Code names by length rather than by model (quotaLimitModel). */
const QUOTA_WINDOW_NAMES = ['usage', 'session', '5-hour', 'weekly'];

/**
 * The model a usage limit is about, in the runtime's own spelling ("Fable"), or null when it is about
 * the account as a whole (session, 5-hour, weekly, Codex's usage limit) or not a usage limit at all.
 * A model's own limit leaves every other model of the account running, so it is answered by switching
 * model rather than by waiting: nothing is armed for its reset (retryPlanFor), and the quota card
 * offers the switch.
 */
export function quotaLimitModel(text: string | null | undefined): string | null {
  if (!isUsageLimitErrorText(text)) return null;
  const name = /hit your (.{1,30}?) limit · resets/i.exec(text!)?.[1]?.trim();
  if (!name || QUOTA_WINDOW_NAMES.includes(name.toLowerCase())) return null;
  return name;
}

/**
 * How far into a reply the quota sentence may begin. Every phrasing above leads with
 * "You've " and nothing else, so this is an allowance for a variant lead-in ("You have ", a
 * bullet), not a search window: past it the marker is the model *quoting* a quota error — an
 * answer that mentions one is an ordinary reply, and rendering it as the provider refusing
 * to answer replaces it with a card that says the opposite of what it says.
 */
const USAGE_LIMIT_MARKER_MAX_OFFSET = 40;

/**
 * Was this run killed by the account's provider quota running out? Such a failure says
 * nothing about the task — every retry fails identically until the quota window resets — so
 * schedulers must not hold it against the task. Classifies a failure *after* the fact; the
 * authoritative answer to "when can work resume" is the runner's own quota snapshot
 * (`planUsageBlockedUntil`), which reports a machine-readable reset time.
 *
 * The reply must *open* with the provider's sentence, not merely contain it: a spent quota is
 * the entire reply, whereas an answer that investigates one quotes it mid-paragraph.
 */
export function isUsageLimitErrorText(text: string | null | undefined): boolean {
  if (!text) return false;
  const lower = text.trimStart().toLowerCase();
  return USAGE_LIMIT_ERROR_MARKERS.some((marker) => {
    const at = lower.indexOf(marker);
    return at >= 0 && at <= USAGE_LIMIT_MARKER_MAX_OFFSET;
  });
}

/**
 * Does an engine's stderr line say nothing about this session? Both lines below are noise Orbit's
 * own env injection provokes. A configured ModelProvider (DeepSeek, …) borrows the claude runtime:
 * the control plane injects ANTHROPIC_AUTH_TOKEN/ANTHROPIC_BASE_URL so the CLI talks to the
 * provider's endpoint, and names that provider's model (custom-provider.ts). The CLI then remarks
 * on both, and stderr renders as an error line — so every such session opened, and every turn ran,
 * on what looked like a failed turn.
 *
 *  - "⚠ claude.ai connectors are disabled because ANTHROPIC_API_KEY or another auth source is
 *    set …", once per start. Its advice — unset the key — would break the very provider the user
 *    picked.
 *  - `[claude-code:unrecognized_model] {"model":"deepseek-v4-pro","query_source":"sdk"}`, once per
 *    request the CLI issues, including the ones it makes for itself ("generate_session_title" —
 *    the CLI's own resume-list naming, which Orbit does not use; it names sessions in naming.ts).
 *    It reports an id absent from the CLI's built-in model table, not a request that failed: the
 *    endpoint is the provider's own and answers for it. A model the endpoint really rejects comes
 *    back as an API error, on a different path than this.
 *
 * Deliberately a list of known lines rather than a "warnings aren't errors" rule: the reason stderr
 * is surfaced at all is that a runtime's only account of why it failed to come up arrives there.
 */
const BENIGN_ENGINE_STDERR_MARKERS = [
  'claude.ai connectors are disabled',
  '[claude-code:unrecognized_model]',
];

export function isBenignEngineStderr(line: string | null | undefined): boolean {
  return !!line && BENIGN_ENGINE_STDERR_MARKERS.some((marker) => line.includes(marker));
}

/**
 * A tool_result payload's text, flattened. Claude Code delivers `content` as either a plain
 * string or an array of `{ type, text }` blocks; both collapse to one string here.
 */
export function toolResultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content))
    return content
      .map((b) => (b && typeof b === 'object' ? String((b as { text?: unknown }).text ?? '') : ''))
      .join('');
  return '';
}

/**
 * Does a top-level tool_result mark the *launch* of an async sub-agent (a Task/Agent run in the
 * background) rather than a real completion? Claude Code returns "Async agent launched
 * successfully. …" as internal metadata the instant a background agent starts; that agent runs on
 * and reports completion later via a <task-notification> (a background_task event). A synchronous
 * sub-agent has no such ack — its only top-level tool_result IS the completion. This tells the two
 * apart when deciding whether a tracked sub-agent is still in flight.
 */
export function isAsyncAgentLaunchAck(content: unknown): boolean {
  return toolResultText(content).includes('Async agent launched');
}

/**
 * The agent id an async-agent launch ack names ("… agentId: a05fc3596d22b3d3e …") — the id its
 * <task-notification> later reports as `<task-id>`. Null for anything that is not that ack.
 */
export function asyncAgentLaunchId(content: unknown): string | null {
  const text = toolResultText(content);
  if (!text.includes('Async agent launched')) return null;
  return /agentId:\s*([A-Za-z0-9_-]+)/.exec(text)?.[1] ?? null;
}

/**
 * The receipt Claude Code's Workflow tool returns the instant a workflow starts: "Workflow
 * launched in background. Task ID: <id>\nSummary: <text>\n…". A workflow always runs in the
 * background — this is the only top-level tool_result it ever gets — and it reports its end later
 * through a <task-notification> (a background_task event carrying the Workflow call's tool_use
 * id), exactly like an async sub-agent. Null for anything else, including a call the tool refused.
 */
export function workflowLaunchReceipt(content: unknown): { taskId: string; summary?: string } | null {
  const text = toolResultText(content);
  const launched = /^Workflow launched in background\. Task ID: (\S+)/.exec(text.trimStart());
  if (!launched) return null;
  const summary = /^Summary: (.+)$/m.exec(text)?.[1]?.trim();
  return { taskId: launched[1], ...(summary ? { summary } : {}) };
}

/**
 * The receipt `mcp__orbit__delegate` returns the instant a background SubAgent starts:
 * `{ "runId": "…", "status": "running" }` (docs/subagent-design.md §2). Like a workflow's receipt it is
 * the call's only top-level tool_result, and the run's end is reported later by a terminal
 * background_task carrying the delegate call's tool_use id. A foreground delegate's result carries a
 * terminal status and is the completion itself. Null for anything else.
 */
export function delegateLaunchReceipt(content: unknown): { runId: string } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(toolResultText(content).trim());
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const { runId, status } = parsed as { runId?: unknown; status?: unknown };
  return typeof runId === 'string' && runId && status === 'running' ? { runId } : null;
}

/**
 * How a foreground `mcp__orbit__delegate` call's SubAgent ended, as its answer says: `{ "runId": "…", "status": "DONE"
 * | "FAILED" | "STOPPED" | "INTERRUPTED", "result": … }` (runner-go subagent.go `delegateResult`). Only FAILED marks the
 * answer an error, so its end is read here rather than off the call. Null for anything else, a launch receipt among them.
 */
export function delegateEndReceipt(content: unknown): { runId: string; status: 'DONE' | 'FAILED' | 'STOPPED' | 'INTERRUPTED' } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(toolResultText(content).trim());
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const { runId, status } = parsed as { runId?: unknown; status?: unknown };
  if (typeof runId !== 'string' || !runId) return null;
  return status === 'DONE' || status === 'FAILED' || status === 'STOPPED' || status === 'INTERRUPTED' ? { runId, status } : null;
}

/** The tool name of Orbit's own workflow (docs/subagent-workflow-design.md), as engines report it. */
export const ORBIT_WORKFLOW_TOOL = 'mcp__orbit__workflow';

/**
 * The receipt `mcp__orbit__workflow` returns the instant a workflow starts: `{ "workflowRunId": "…", "status":
 * "running" }`. A workflow always runs in the background: this is its only top-level tool_result, and its end is
 * reported later by a terminal background_task carrying the workflow call's tool_use id, as a background delegate's
 * is. The server reads the same receipt (runner-api workflow-run.ts). Null for anything else.
 */
export function orbitWorkflowLaunchReceipt(content: unknown): { workflowRunId: string } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(toolResultText(content).trim());
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const { workflowRunId, status } = parsed as { workflowRunId?: unknown; status?: unknown };
  return typeof workflowRunId === 'string' && workflowRunId && status === 'running' ? { workflowRunId } : null;
}

/**
 * What a failed run's error text says was actually wrong.
 *
 * The point is routing, not labelling. Each cause has a different lever, and the expensive
 * mistake is reaching for the wrong one: a campaign whose runs all die on a spent quota does not
 * have a prompt problem, and rewriting its instructions changes nothing while the window is shut.
 *
 * Measured on this deployment before it was written — of 1,710 failed task runs, 1,571 were a
 * usage limit, 126 a dead runner, 9 content filtering, 4 unrecorded. 99.3% is two buckets a
 * regex can separate, and **none of them is a defective instruction**. That is the finding this
 * exists to make visible, and the reason it is a classifier rather than a model reading
 * trajectories: there was nothing in them to read.
 */
export type FailureCause = 'quota' | 'infrastructure' | 'contentFilter' | 'unattributed';

// Plain lowercase substrings, and only wording actually observed here — the same rule as the
// marker lists above. An unrecognised error becomes `unattributed`, which is honest; guessing
// would file it under a lever nobody should pull.
const INFRASTRUCTURE_ERROR_MARKERS = ['runner offline', 'no runner', 'runner went offline'];
const CONTENT_FILTER_ERROR_MARKERS = ['content filtering', 'output blocked'];

/**
 * Classify one failed run by its error text. `unattributed` covers both an empty error and
 * wording nobody has catalogued yet, deliberately: those are the ones worth a human's attention,
 * and folding them into a known bucket would hide exactly that.
 */
export function classifyFailure(error: string | null | undefined): FailureCause {
  if (isUsageLimitErrorText(error)) return 'quota';
  if (!error) return 'unattributed';
  const lower = error.toLowerCase();
  if (INFRASTRUCTURE_ERROR_MARKERS.some((m) => lower.includes(m))) return 'infrastructure';
  if (CONTENT_FILTER_ERROR_MARKERS.some((m) => lower.includes(m))) return 'contentFilter';
  return 'unattributed';
}
