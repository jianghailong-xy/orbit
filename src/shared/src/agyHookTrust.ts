/**
 * Trusting a checkout's own `.agents/hooks.json` for Antigravity sessions (docs/antigravity-runtime-contract.md §3.7).
 *
 * The runner refuses to start agy outside Bypass on a checkout that brings hooks, since agy runs them before every
 * tool call without asking. An owner who put the file there can approve it once, on a card in the session. The
 * approval is a row on the server for the account, the runner, the file's real path and its SHA-256, with the SHA-256
 * of each program its hooks run; the server sends the account's rows with each Antigravity claim, and the runner
 * keeps none.
 *
 * The card's facts are the server's: the runner sends the file's bytes, and the server computes their SHA-256 and
 * reads the hooks out of them ({@link parseTrustableAgyHooks}), so what the owner reads is what the bytes they approve
 * say. The runner's own reading (runner-go antigravity_hook_trust.go) decides whether to ask at all.
 */

import { t as englishT } from './i18n/generated/en.js';
import type { createTranslator } from './i18n/generated/keys.js';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/** The tool name the card is filed under. The runner and every client match on it. */
export const AGY_HOOKS_TRUST_TOOL_NAME = 'orbit_agy_hooks_trust';

/** The largest hooks.json a card shows whole; the runner asks about nothing larger. */
export const AGY_HOOKS_TRUST_MAX_BYTES = 32 * 1024;

/** A program a trusted hook runs, pinned by the SHA-256 of its bytes. */
export interface AgyHookExecutable {
  path: string;
  sha256: string;
}

/** One approval, as a claim and an ALLOWED card's answer carry it. */
export interface AgyHookTrust {
  /** The file's real path on the runner, links resolved. */
  path: string;
  sha256: string;
  executables: AgyHookExecutable[];
}

/** One hook of a hooks.json: the command line agy runs, and which tool calls it runs before. */
export interface AgyHookLine {
  /** The name the file groups it under. */
  group: string;
  /** agy's matcher over tool names; '' is every tool call. */
  matcher: string;
  command: string;
  timeoutSeconds?: number;
}

/** What the stored card holds, and what every client draws it from. */
export interface AgyHooksTrustCardInput {
  path: string;
  sha256: string;
  /** The file as it was when the card was asked: what "Open file" shows, and what the SHA-256 is of. */
  content: string;
  hooks: AgyHookLine[];
  executables: AgyHookExecutable[];
  runnerId: string;
  runnerName: string;
  /** Set when the runner cannot run Bypass (it runs as root): the card's Use Bypass is disabled and refused. */
  bypassUnavailable?: boolean;
  /** Set when the owner answered "Use Bypass for this session". */
  useBypass?: boolean;
}

const plain = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const onlyKeys = (value: Record<string, unknown>, known: readonly string[]): boolean =>
  Object.keys(value).every((key) => known.includes(key));

/**
 * The hooks of a hooks.json that can be trusted, or null when the file cannot be.
 *
 * Trustable is one shape and nothing else: `{"<name>": {"PreToolUse": [{"matcher": "…", "hooks": [{"type": "command",
 * "command": "…", "timeout": 10}]}]}}`, with at least one hook. Measured on agy 1.5.31 over ACP, a PreToolUse hook's
 * "allow" never skips Orbit's own permission request and its "deny" blocks the call, so such a hook can only narrow
 * what runs; no other hook event has been measured. A key this does not know is a setting nobody measured either.
 */
export function parseTrustableAgyHooks(content: string): AgyHookLine[] | null {
  let file: unknown;
  try {
    file = JSON.parse(content);
  } catch {
    return null;
  }
  if (!plain(file)) return null;
  const lines: AgyHookLine[] = [];
  for (const [group, events] of Object.entries(file)) {
    if (!plain(events)) return null;
    for (const [event, entries] of Object.entries(events)) {
      if (event !== 'PreToolUse' || !Array.isArray(entries)) return null;
      for (const entry of entries) {
        if (!plain(entry) || !onlyKeys(entry, ['matcher', 'hooks'])) return null;
        const matcher = entry.matcher ?? '';
        if (typeof matcher !== 'string' || !Array.isArray(entry.hooks)) return null;
        for (const hook of entry.hooks) {
          if (!plain(hook) || !onlyKeys(hook, ['type', 'command', 'timeout'])) return null;
          if (hook.type !== 'command' || typeof hook.command !== 'string' || hook.command.trim() === '') return null;
          if (hook.timeout !== undefined && (typeof hook.timeout !== 'number' || !Number.isFinite(hook.timeout))) return null;
          lines.push({
            group,
            matcher,
            command: hook.command,
            ...(typeof hook.timeout === 'number' ? { timeoutSeconds: hook.timeout } : {}),
          });
        }
      }
    }
  }
  return lines.length > 0 ? lines : null;
}

/** The stored card's input, or null when `input` is not one. */
export function agyHooksTrustCard(toolName: string | null | undefined, input: unknown): AgyHooksTrustCardInput | null {
  if (toolName !== AGY_HOOKS_TRUST_TOOL_NAME || !plain(input)) return null;
  if (typeof input.path !== 'string' || typeof input.sha256 !== 'string' || !Array.isArray(input.hooks)) return null;
  return input as unknown as AgyHooksTrustCardInput;
}

/** `3f9a…c21e`: a SHA-256 short enough to read, long enough to compare. */
export function shortSha256(sha256: string): string {
  return sha256.length > 12 ? `${sha256.slice(0, 4)}…${sha256.slice(-4)}` : sha256;
}

/**
 * Which tool calls a hook runs before, in words. A matcher that is a plain list of tool names (`a|b|c`) is read out
 * as one; anything else is shown as written, since it is a pattern only agy can evaluate.
 */
export function agyHookMatcherWords(matcher: string, t: TranslateFn = englishT): string {
  const trimmed = matcher.trim();
  if (trimmed === '' || trimmed === '*' || trimmed === '.*') return t('sessions.agyHooksMatcherEvery');
  const names = trimmed.split('|').map((name) => name.trim());
  if (names.every((name) => /^[A-Za-z0-9_.:-]+$/.test(name))) {
    const list = names.length === 1
      ? names[0]
      : t('sessions.agyHooksMatcherList', { head: names.slice(0, -1).join(', '), tail: names[names.length - 1]! });
    return t('sessions.agyHooksMatcherCalls', { list });
  }
  return t('sessions.agyHooksMatcherMatching', { matcher: trimmed });
}

/** The card's words, shared by the web client and the server's own text for it. Native clients carry the same. */
export function agyHooksTrustCopy(t: TranslateFn = englishT) {
  return {
    title: t('sessions.agyHooksTrustTitle'),
    lead: (path: string) => t('sessions.agyHooksTrustLead', { path }),
    before: (matcher: string) => t('sessions.agyHooksTrustBefore', { matcher: agyHookMatcherWords(matcher, t) }),
    timeout: (seconds: number) => t('sessions.agyHooksTrustTimeout', { seconds: String(seconds) }),
    pinned: t('sessions.agyHooksTrustPinned'),
    trust: t('sessions.agyHooksTrustAction'),
    openFile: t('sessions.agyHooksTrustOpenFile'),
    hideFile: t('sessions.agyHooksTrustHideFile'),
    useBypass: t('sessions.agyHooksTrustUseBypass'),
    /** The same button where the card is shown on the session that created the one asking. */
    useBypassThere: t('sessions.agyHooksTrustUseBypassThere'),
    useBypassHint: t('sessions.agyHooksTrustUseBypassHint'),
    bypassUnavailable: t('sessions.agyHooksTrustBypassUnavailable'),
    footnote: t('sessions.agyHooksTrustFootnote'),
    waiting: t('sessions.agyHooksTrustWaiting'),
    trusted: (path: string, sha256: string) =>
      t('sessions.agyHooksTrustTrusted', { path: agyHooksShortPath(path), sha256: shortSha256(sha256) }),
    usedBypass: t('sessions.agyHooksTrustUsedBypass'),
    declined: (path: string) => t('sessions.agyHooksTrustDeclined', { path: agyHooksShortPath(path) }),
  } as const;
}
export const AGY_HOOKS_TRUST_COPY = agyHooksTrustCopy();

/** The system-event noticeKinds that tell the owner, on a session that created another, what stopped the other one. */
export const AGY_REFUSAL_NOTICE_KINDS = {
  /** Antigravity refuses to run there beside the checkout's `.agents` configuration. */
  refused: 'antigravity-session-refused',
  /** It holds a message behind a hooks trust card, which this session shows as well (`ApprovalInfo.childSession`). */
  waiting: 'antigravity-session-waiting',
} as const;

export interface AgyRefusalNotice {
  noticeKind: (typeof AGY_REFUSAL_NOTICE_KINDS)[keyof typeof AGY_REFUSAL_NOTICE_KINDS];
  /** What the line is about: one is written per key. */
  noticeKey: string;
  notice: string;
  childSessionId: string;
}

/** `.agents/hooks.json`: the file's last two segments, which is how the card's chip names it. */
export function agyHooksShortPath(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts.slice(-2).join('/') || path;
}
