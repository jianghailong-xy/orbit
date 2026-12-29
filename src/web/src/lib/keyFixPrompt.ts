import { AgentProvider } from '@orbit/shared';
import { encodeId } from './idCodec';
import { firstOpenableWorkspace } from './workspaceOrder';

/**
 * Fix with an agent on a key whose connection test failed (docs/mocks/provider-connect-fix-with-agent):
 * the message a New Session opens with, and the one-time hand-off that carries it there.
 *
 * The message holds what an agent can act on and nothing secret: the key's name and slug (an agent
 * changes a key by slug, and a key saved turned off is in no provider list it reads), what kind of key
 * it is, the protocol, the endpoint, the model tested and the error. Never the key — and since an error
 * body or an endpoint can echo a credential back, both are scrubbed before they are put in.
 */

/** The protocol a key's endpoint speaks, named for a person rather than by the engine that speaks it. */
const PROTOCOLS: Readonly<Record<string, string>> = {
  [AgentProvider.CLAUDE]: 'Anthropic Messages protocol',
  [AgentProvider.CODEX]: 'OpenAI Responses protocol',
  [AgentProvider.KIMI]: 'Moonshot protocol',
  [AgentProvider.ANTIGRAVITY]: 'Gemini protocol',
  [AgentProvider.GROK]: 'xAI protocol',
  [AgentProvider.CURSOR]: 'Cursor protocol',
};

const REDACTED = '[redacted]';

/** An endpoint without what a credential could ride in: user info, query string and fragment. */
export function scrubEndpoint(url: string): string {
  try {
    const parsed = new URL(url.trim());
    parsed.username = '';
    parsed.password = '';
    parsed.search = '';
    parsed.hash = '';
    return parsed.toString().replace(/\/$/, '');
  } catch {
    return scrubText(url.trim());
  }
}

/** Text with anything shaped like a credential taken out: the key itself, bearer tokens, `sk-…`-style
 *  keys, `key=`/`token=` values and long opaque strings. */
export function scrubText(text: string, secrets: readonly string[] = []): string {
  let out = text;
  for (const secret of secrets) {
    const s = secret.trim();
    if (s.length >= 6) out = out.split(s).join(REDACTED);
  }
  return out
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, `$1 ${REDACTED}`)
    .replace(/\b(api[_-]?key|key|token|secret|password|authorization)(["']?\s*[:=]\s*["']?)[^\s"'&,;]+/gi, `$1$2${REDACTED}`)
    .replace(/\b(sk|pk|rk|ak)[-_][A-Za-z0-9_-]{8,}/g, REDACTED)
    .replace(/\b[A-Za-z0-9_-]{32,}\b/g, REDACTED);
}

export interface KeyFixFacts {
  label: string;
  slug: string;
  /** `custom endpoint`, or the vendor's name for a vendor key ("DeepSeek key"). */
  kind: string;
  runtime: string;
  baseUrl: string;
  /** The model the test asked with, when there was one. */
  model?: string;
  error: string;
  /** Whether pressing the button saved the key turned off. */
  savedOff: boolean;
}

/** The New Session's first message (board ③). */
export function keyFixPrompt(facts: KeyFixFacts, secrets: readonly string[] = []): string {
  const protocol = PROTOCOLS[facts.runtime] ?? `${facts.runtime} protocol`;
  const tested = facts.model ? ` with model ${facts.model}` : '';
  return [
    `The API key “${facts.label}” (slug ${facts.slug}, ${facts.kind}, ${protocol}, base URL ${scrubEndpoint(facts.baseUrl)})`,
    `failed its connection test${tested}: ${scrubText(facts.error, secrets)}.`,
    facts.savedOff ? 'It is saved as disabled.' : '',
    'Find out why and fix its settings with provider_update (endpoint, protocol or models).',
    "You cannot see the key itself: if the key is what's wrong, tell me instead.",
  ]
    .filter(Boolean)
    .join(' ');
}

// The hand-off: kept for this tab only, read once by the New Session composer (WorkspaceView), and
// gone once it is used or dismissed. A redirect on the way there (no workspace yet) or a switch of
// workspace on the New Session page leaves it in place.
const HANDOFF_KEY = 'orbit.keyFix';

export interface KeyFixHandoff {
  label: string;
  text: string;
  /** Set on a report handed over from Admin → User feedback: which one, and the copies of its screenshots, already uploaded. */
  feedback?: { id: string; images: { id: string; mime: string; name: string }[] };
}

export function setKeyFixHandoff(handoff: KeyFixHandoff): void {
  try {
    sessionStorage.setItem(HANDOFF_KEY, JSON.stringify(handoff));
  } catch {
    // Storage refused (private mode, quota): the New Session simply opens empty.
  }
}

export function readKeyFixHandoff(): KeyFixHandoff | null {
  try {
    const raw = sessionStorage.getItem(HANDOFF_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<KeyFixHandoff>;
    return typeof parsed.text === 'string' && typeof parsed.label === 'string' ? (parsed as KeyFixHandoff) : null;
  } catch {
    return null;
  }
}

export function clearKeyFixHandoff(): void {
  try {
    sessionStorage.removeItem(HANDOFF_KEY);
  } catch {
    // Nothing to clear.
  }
}

/**
 * Where the press lands: a New Session in the workspace this tab was last in outside Settings, else the
 * account's first workspace, else the home page — which finds a machine to draft on, or the way to add
 * one, with the hand-off still waiting in storage.
 */
export function keyFixTarget(returnPath: string, workspaces?: Parameters<typeof firstOpenableWorkspace>[0]): string {
  const visited = /^\/workspaces\/([^/?#]+)/.exec(returnPath);
  if (visited) return `/workspaces/${visited[1]}/new`;
  const first = workspaces ? firstOpenableWorkspace(workspaces) : undefined;
  return first ? `/workspaces/${encodeId(first.id)}/new` : '/';
}
