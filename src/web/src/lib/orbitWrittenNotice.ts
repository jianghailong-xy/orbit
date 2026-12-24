/**
 * Structured, human-readable presentation for turns Orbit wrote in prose (`authoredByOrbit`).
 *
 * The server writes these messages for the AGENT — carrying raw sandbox IDs, pinned image digests,
 * UTC ISO timestamps, or second-person instructions like "your last reply linked a file the user
 * cannot open". Drawing that raw first line verbatim in the transcript hides the actual event
 * behind internal IDs and truncated prose.
 *
 * This module recognises the known templates (sandbox lifecycle from `sandbox-sweep.ts` /
 * `sandbox-queue.ts`, and unreachable reply-file wakes from `runner-go/reply_attachments.go`) and
 * extracts a concise title, scannable summary, semantic tone, and clean key-value facts. Anything
 * unrecognised falls back cleanly to the generic "From Orbit" line with its raw text folded.
 *
 * Mirrored in OrbitKit (`OrbitEvent.swift`) and Android (`OrbitEvent.kt`).
 */

import type { SandboxView } from '@orbit/shared';
import { STOP_WORDS } from './sandboxRows';

export type OrbitEventTone = 'neutral' | 'ok' | 'warn' | 'error';

export type OrbitEventKind = 'orbit' | 'sandbox' | 'reply-file';

export type OrbitEventFact = {
  label: string;
  value: string;
  mono?: boolean;
  /** Quieter words after the value (an image's short digest). */
  detail?: string;
  /** The value names this sandbox: the line offers to copy its id and to open it in the session's Sandboxes. */
  sandboxId?: string;
};

export type OrbitWrittenNotice = {
  title: string;
  summary: string;
  /** A short tag on the line after the summary (`waited 27 s`), when there is one. */
  badge?: string;
  tone: OrbitEventTone;
  kind: OrbitEventKind;
  facts: OrbitEventFact[];
};

/** Live sandbox state used to reconcile historical "Sandbox running" and "Sandbox queued" transcript cards. */
export type SandboxLiveStatus = {
  state: SandboxView['state'];
  kind?: SandboxView['kind'];
  stopReason?: SandboxView['stopReason'];
  failure?: string | null;
};

const RUNNING_SANDBOX_STATES = new Set<SandboxView['state']>(['RUNNING', 'SEEDING']);
const STARTING_SANDBOX_STATES = new Set<SandboxView['state']>(['RESOLVING', 'PROVISIONING', 'UNPACKING', 'STARTING']);

/** Quick check for whether an Orbit-written turn is a "Sandbox <id> is running/queued" notice that reconciles with live state. */
export function isSandboxLiveNoticeText(text: string): boolean {
  return /^Sandbox\s+[A-Za-z0-9-]+\s+(?:is running,|is queued:)/i.test(text.trim());
}

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

/** Strip registry host prefix and pinned `@sha256:...` digest so the image name reads cleanly. */
export function shortSandboxImage(raw: string): string {
  const withoutParenDigest = raw.replace(/\s*\(sha256:[^)]+\)\s*$/, '').trim();
  const withoutAtDigest = withoutParenDigest.replace(/@sha256:[0-9a-f]+$/i, '').trim();
  const slash = withoutAtDigest.indexOf('/');
  if (slash > 0) {
    const firstSegment = withoutAtDigest.slice(0, slash);
    // Drop host/port prefixes (`10.66.0.3:30500/...`, `ghcr.io/...`, `registry/...`).
    if (firstSegment.includes('.') || firstSegment.includes(':') || firstSegment === 'registry' || firstSegment === 'localhost') {
      return withoutAtDigest.slice(slash + 1);
    }
  }
  return withoutAtDigest;
}

/** An image reference's digest, short (`sha256:68ecb629…`), from `@sha256:…` or a trailing `(sha256:…)`. */
export function shortSandboxDigest(raw: string): string | null {
  const hex = raw.match(/sha256:([0-9a-f]{12,})/i)?.[1];
  return hex ? `sha256:${hex.slice(0, 8)}…` : null;
}

/** How long until `iso` from `now`, as a running sandbox's time left reads (`in 7 h 59 min`); null once it has passed. */
export function timeLeft(iso: string, now: number): string | null {
  const at = Date.parse(iso);
  if (!ISO_RE.test(iso) || !Number.isFinite(at) || at <= now) return null;
  const minutes = Math.floor((at - now) / 60_000);
  if (minutes < 1) return 'in less than a minute';
  if (minutes < 60) return `in ${minutes} min`;
  const rest = minutes % 60;
  return `in ${Math.floor(minutes / 60)} h${rest ? ` ${rest} min` : ''}`;
}

function formatMaybeIso(value: string, formatTime?: (iso: string) => string): string {
  const trimmed = value.trim().replace(/[.,;]+$/, '');
  if (formatTime && ISO_RE.test(trimmed)) {
    const formatted = formatTime(trimmed);
    if (formatted) return formatted;
  }
  return trimmed;
}

function firstSentence(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  const match = clean.match(/^(.+?[.!?])(?:\s|$)/);
  return (match ? match[1]! : clean).replace(/\.$/, '').trim();
}

/** Parse sandbox lifecycle notices written by `sandbox-sweep.ts` and `sandbox-queue.ts`. */
export function parseSandboxNotice(
  text: string,
  formatTime?: (iso: string) => string,
  lookupSandbox?: (id: string) => SandboxLiveStatus | undefined,
  now?: number,
): OrbitWrittenNotice | null {
  const trimmed = text.trim();
  const head = trimmed.match(/^Sandbox\s+([A-Za-z0-9-]+)\s+([\s\S]+)$/);
  if (!head) return null;
  const id = head[1]!;
  const rest = head[2]!.trim();

  // 1. Running (allow fractional-second ISO timestamps like `2026-12-05T17:36:55.730Z.` before the period)
  const running = rest.match(
    /^is running,\s+(.+?),\s+until\s+(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})|[^.\n]+)\.(.*)$/s,
  );
  if (running) {
    const rawImage = running[1]!.trim();
    const image = shortSandboxImage(rawImage);
    const digest = shortSandboxDigest(rawImage);
    const until = formatMaybeIso(running[2]!, formatTime);
    const left = now === undefined ? null : timeLeft(running[2]!.trim(), now);
    const tail = running[3] ?? '';
    const checkoutIn = tail.match(/Its checkout is in ([^.\n]+)\./)?.[1]?.trim();
    const seedFailure = tail.match(/Its checkout was not copied in:\s*([^.\n]+?)(?:\s+It waited |\s*$)/)?.[1]?.trim();
    const waited = tail.match(/It waited (.+?) for room\./)?.[1]?.trim();

    const live = lookupSandbox?.(id);
    if (live && !RUNNING_SANDBOX_STATES.has(live.state)) {
      const stopWord = live.stopReason ? (STOP_WORDS[live.stopReason] ?? live.stopReason) : null;
      const failureReason = (live.failure ?? '').replace(/^[A-Z_]+:\s*/, '').trim();
      let title: string;
      let tone: OrbitEventTone = 'neutral';
      let statusFact: string;
      const summaryParts = [image];

      if (live.state === 'STOPPING' && (live.kind === 'WINDOWS' || live.kind === 'MACOS' || live.kind === 'ANDROID') && !live.stopReason) {
        // An Android, Windows or macOS reset: a stop with no reason, back to RUNNING with its TTL kept.
        title = 'Sandbox resetting';
        statusFact = 'Resetting';
      } else if (live.state === 'STOPPING') {
        title = 'Sandbox stopping';
        statusFact = 'Stopping';
      } else if (live.state === 'CANCELLED') {
        title = 'Sandbox cancelled';
        summaryParts.push(stopWord ?? 'cancelled');
        statusFact = stopWord ? `Cancelled: ${stopWord}` : 'Cancelled';
      } else if (live.state === 'FAILED') {
        title = 'Sandbox failed';
        tone = 'error';
        if (failureReason) summaryParts.push(firstSentence(failureReason));
        statusFact = failureReason ? `Failed: ${failureReason}` : 'Failed';
      } else if (live.state === 'PURGED' && (live.kind === 'WINDOWS' || live.kind === 'MACOS')) {
        title = 'Sandbox stopped';
        summaryParts.push(stopWord ?? 'files deleted');
        statusFact = stopWord ? `Stopped: ${stopWord} · files deleted` : 'Stopped · files deleted';
      } else if (live.state === 'PURGED' && live.kind !== 'ANDROID') {
        title = 'Sandbox deleted';
        statusFact = 'Deleted';
      } else if (live.state === 'PURGED') {
        title = 'Sandbox stopped';
        summaryParts.push(stopWord ?? 'device discarded');
        statusFact = stopWord ? `Stopped: ${stopWord} · device discarded` : 'Stopped · device discarded';
      } else {
        title = 'Sandbox stopped';
        if (stopWord) summaryParts.push(stopWord);
        statusFact = stopWord ? `Stopped: ${stopWord}` : 'Stopped';
      }
      if (seedFailure && live.state !== 'FAILED') summaryParts.push('checkout not copied');

      const facts: OrbitEventFact[] = [
        { label: 'Status', value: statusFact },
        { label: 'Image', value: image, mono: true },
      ];
      if (checkoutIn) facts.push({ label: 'Checkout', value: checkoutIn, mono: true });
      if (seedFailure) facts.push({ label: 'Checkout', value: `Not copied: ${seedFailure}` });
      if (waited) facts.push({ label: 'Waited', value: `${waited} for room on Orbit Cloud` });
      facts.push({ label: 'Sandbox', value: id, mono: true, sandboxId: id });

      return {
        title,
        summary: summaryParts.join(' · '),
        tone,
        kind: 'sandbox',
        facts,
      };
    }

    const summaryParts = [image];
    if (until) summaryParts.push(`until ${until}`);
    if (seedFailure) summaryParts.push('checkout not copied');

    const facts: OrbitEventFact[] = [];
    if (until) facts.push({ label: 'Runs until', value: left ? `${until}, ${left}` : until });
    if (checkoutIn) facts.push({ label: 'Checkout', value: checkoutIn, mono: true });
    if (seedFailure) facts.push({ label: 'Checkout', value: `Not copied: ${seedFailure}` });
    if (waited) facts.push({ label: 'Waited', value: `${waited} for room on Orbit Cloud` });
    facts.push({ label: 'Image', value: image, mono: true, ...(digest ? { detail: digest } : {}) });
    facts.push({ label: 'Sandbox', value: id, mono: true, sandboxId: id });

    return {
      title: 'Sandbox running',
      summary: summaryParts.join(' · '),
      ...(waited ? { badge: `waited ${waited}` } : {}),
      tone: seedFailure ? 'warn' : 'ok',
      kind: 'sandbox',
      facts,
    };
  }

  // 2. Queued
  const queued = rest.match(/^is queued:\s*([\s\S]+)$/);
  if (queued) {
    const live = lookupSandbox?.(id);
    if (live && live.state !== 'QUEUED') {
      const stopWord = live.stopReason ? (STOP_WORDS[live.stopReason] ?? live.stopReason) : null;
      const failureReason = (live.failure ?? '').replace(/^[A-Z_]+:\s*/, '').trim();
      let title: string;
      let summary: string;
      let tone: OrbitEventTone = 'neutral';
      let statusFact: string;

      if (STARTING_SANDBOX_STATES.has(live.state)) {
        title = 'Sandbox starting';
        summary = 'Left queue · starting';
        statusFact = 'Starting';
      } else if (live.state === 'WAKING') {
        title = 'Sandbox waking';
        summary = 'Left queue · waking';
        statusFact = 'Waking';
      } else if (live.state === 'SEEDING') {
        title = 'Sandbox copying checkout';
        summary = 'Left queue · copying checkout';
        statusFact = 'Copying checkout';
      } else if (live.state === 'RUNNING') {
        title = 'Sandbox running';
        summary = 'Left queue · running';
        tone = 'ok';
        statusFact = 'Running';
      } else if (live.state === 'STOPPING') {
        title = 'Sandbox stopping';
        summary = 'Left queue · stopping';
        statusFact = 'Stopping';
      } else if (live.state === 'CANCELLED') {
        title = 'Sandbox cancelled';
        summary = stopWord ? `Left queue · ${stopWord}` : 'Left queue · cancelled';
        statusFact = stopWord ? `Cancelled: ${stopWord}` : 'Cancelled';
      } else if (live.state === 'FAILED') {
        title = 'Sandbox failed';
        summary = failureReason ? firstSentence(failureReason) : 'Left queue · failed';
        tone = 'error';
        statusFact = failureReason ? `Failed: ${failureReason}` : 'Failed';
      } else if (live.state === 'PURGED' && live.kind !== 'ANDROID') {
        title = 'Sandbox deleted';
        summary = 'Left queue · deleted';
        statusFact = 'Deleted';
      } else if (live.state === 'PURGED') {
        title = 'Sandbox stopped';
        summary = stopWord ? `Left queue · ${stopWord}` : 'Left queue · device discarded';
        statusFact = stopWord ? `Stopped: ${stopWord} · device discarded` : 'Stopped · device discarded';
      } else {
        title = 'Sandbox stopped';
        summary = stopWord ? `Left queue · ${stopWord}` : 'Left queue · stopped';
        statusFact = stopWord ? `Stopped: ${stopWord}` : 'Stopped';
      }

      return {
        title,
        summary,
        tone,
        kind: 'sandbox',
        facts: [
          { label: 'Status', value: statusFact },
          { label: 'Sandbox', value: id, mono: true, sandboxId: id },
        ],
      };
    }

    const detail = queued[1]!.trim();
    const pos = detail.match(/Position\s+(\d+)\./)?.[1];
    const deadlineIso = detail.match(/still no room at\s+(\d{4}-\d{2}-\d{2}T\S+?),/)?.[1];
    const deadline = deadlineIso ? formatMaybeIso(deadlineIso, formatTime) : null;

    const facts: OrbitEventFact[] = [];
    if (pos) facts.push({ label: 'Queue position', value: `#${pos}` });
    facts.push({ label: 'Status', value: 'Waiting for room on Orbit Cloud' });
    if (deadline) facts.push({ label: 'Timeout', value: deadline });
    facts.push({ label: 'Sandbox', value: id, mono: true, sandboxId: id });

    return {
      title: 'Sandbox queued',
      summary: pos ? `Position ${pos} · waiting for room` : 'Waiting for room',
      tone: 'neutral',
      kind: 'sandbox',
      facts,
    };
  }

  // 3. TTL stopping soon
  const ttl = rest.match(/^stops at\s+(\S+?),\s+in\s+([^,.\n]+),\s+when its TTL runs out\./);
  if (ttl) {
    const stopsAt = formatMaybeIso(ttl[1]!, formatTime);
    const duration = ttl[2]!.trim();
    return {
      title: 'Sandbox stopping soon',
      summary: `in ${duration} · files kept`,
      tone: 'warn',
      kind: 'sandbox',
      facts: [
        { label: 'Stops at', value: `${stopsAt} (in ${duration})` },
        { label: 'Files', value: 'Kept' },
        { label: 'Sandbox', value: id, mono: true, sandboxId: id },
      ],
    };
  }

  // 4. Idle stopping soon
  const idle = rest.match(/^has been idle since\s+(\S+?):[\s\S]*?It stops at\s+(\S+?),\s+in\s+([^,.\n]+),/);
  if (idle) {
    const since = formatMaybeIso(idle[1]!, formatTime);
    const stopsAt = formatMaybeIso(idle[2]!, formatTime);
    const duration = idle[3]!.trim();
    return {
      title: 'Sandbox idle',
      summary: `stops in ${duration} · files kept`,
      tone: 'warn',
      kind: 'sandbox',
      facts: [
        { label: 'Idle since', value: since },
        { label: 'Stops at', value: `${stopsAt} (in ${duration})` },
        { label: 'Files', value: 'Kept' },
        { label: 'Sandbox', value: id, mono: true, sandboxId: id },
      ],
    };
  }

  // 5. Out of memory
  const oom = rest.match(/^ran out of memory at\s+([^.\n]+?)\s+and stopped/);
  if (oom) {
    const mem = oom[1]!.trim();
    return {
      title: 'Sandbox out of memory',
      summary: `stopped at ${mem} · files kept`,
      tone: 'error',
      kind: 'sandbox',
      facts: [
        { label: 'Memory limit', value: mem },
        { label: 'Files', value: 'Kept — wake with more CPU' },
        { label: 'Sandbox', value: id, mono: true, sandboxId: id },
      ],
    };
  }

  // 6. Failed
  const failed = rest.match(/^failed:\s*([\s\S]+)$/);
  if (failed) {
    const reason = failed[1]!.trim();
    return {
      title: 'Sandbox failed',
      summary: firstSentence(reason),
      tone: 'error',
      kind: 'sandbox',
      facts: [
        { label: 'Reason', value: reason },
        { label: 'Sandbox', value: id, mono: true, sandboxId: id },
      ],
    };
  }

  // 7. Not woken (no capacity)
  const notWoken = rest.match(/^was not woken:\s*([\s\S]+)$/);
  if (notWoken) {
    const reason = notWoken[1]!.trim();
    return {
      title: 'Sandbox not woken',
      summary: firstSentence(reason),
      tone: 'error',
      kind: 'sandbox',
      facts: [
        { label: 'Reason', value: reason },
        { label: 'Sandbox', value: id, mono: true, sandboxId: id },
      ],
    };
  }

  return null;
}

function extractBacktickedPaths(segment: string): string[] {
  const matches = [...segment.matchAll(/`([^`]+)`/g)].map((m) => m[1]!.trim()).filter(Boolean);
  if (matches.length > 0) return matches;
  const fallback = segment.trim();
  return fallback ? [fallback] : [];
}

/** Parse reply-file self-fix wakes written by `runner-go/reply_attachments.go`. */
export function parseReplyFileWakeNotice(text: string): OrbitWrittenNotice | null {
  const trimmed = text.trim();
  const match = trimmed.match(
    /^\[Orbit:\s*your last reply linked a file the user cannot open:\s*([\s\S]+?)(?:\.\s+Only a file inside[\s\S]*)?\]?$/,
  );
  if (!match) return null;

  const clauses = match[1]!
    .split(/;\s*/)
    .map((c) => c.trim())
    .filter(Boolean);

  const missing: string[] = [];
  const outside: string[] = [];
  const other: string[] = [];

  for (const clause of clauses) {
    const mMissing = clause.match(/^([\s\S]+?)\s+does not exist$/);
    if (mMissing) {
      missing.push(...extractBacktickedPaths(mMissing[1]!));
      continue;
    }
    const mOutside = clause.match(/^([\s\S]+?)\s+is outside the directories a reply can link from$/);
    if (mOutside) {
      outside.push(...extractBacktickedPaths(mOutside[1]!));
      continue;
    }
    other.push(clause.replace(/`/g, ''));
  }

  const totalFiles = missing.length + outside.length;
  let summary: string;
  if (totalFiles === 1) {
    summary = missing.length === 1
      ? `${missing[0]} · file not found`
      : `${outside[0]} · outside allowed folders`;
  } else if (totalFiles > 1) {
    summary = `${totalFiles} files couldn’t be attached`;
  } else {
    summary = other.join('; ') || 'Unreachable file link';
  }

  const facts: OrbitEventFact[] = [];
  if (missing.length > 0) {
    facts.push({ label: 'File not found', value: missing.join(', '), mono: true });
  }
  if (outside.length > 0) {
    facts.push({ label: 'Outside allowed folders', value: outside.join(', '), mono: true });
  }
  if (other.length > 0 && facts.length === 0) {
    facts.push({ label: 'Issue', value: other.join('; ') });
  }
  facts.push({ label: 'Next step', value: 'Orbit asked the agent to copy and re-link' });

  return {
    title: 'Reply link couldn’t be attached',
    summary,
    tone: 'warn',
    kind: 'reply-file',
    facts,
  };
}

/** Parse any known Orbit-written prose notice into a clean structured presentation. */
export function parseOrbitWrittenNotice(
  text: string,
  formatTime?: (iso: string) => string,
  lookupSandbox?: (id: string) => SandboxLiveStatus | undefined,
  now?: number,
): OrbitWrittenNotice | null {
  return parseSandboxNotice(text, formatTime, lookupSandbox, now) ?? parseReplyFileWakeNotice(text);
}

/** Whether a generic (unparsed) Orbit-written line carries an attention-worthy heading. */
export function orbitWrittenTone(name: string): OrbitEventTone {
  if (/^(?:Nobody has this|Evidence still undecided|Reminder\b)/i.test(name)) return 'warn';
  return 'neutral';
}
