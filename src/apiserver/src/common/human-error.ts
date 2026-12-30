import type { ArgumentsHost } from '@nestjs/common';
import {
  englishMessages,
  matchUiLanguage,
  type MessageKey,
  type MessageParams,
  type UiLanguage,
} from '@orbit/shared';
import { machineProtocolOf } from './public-id-body';
import { isRunnerLinkCall } from './runner-link-call';
import { uiTranslator } from './ui-language';

/**
 * Structured localization hint attached to a user-facing `HttpException` body while keeping the
 * exception's own `message` canonical English (docs/design/language-switching.md §3).
 *
 * Translated ONLY at human edges:
 *   - `HumanErrorLocaleFilter` (excluding `/api/runner/*`, `@MachineProtocol()`, `RUNNER_LINK_INTERNAL_PORT`,
 *     and `METRICS_INTERNAL_PORT`);
 *   - Feishu's `refusalWords(error, locale)`.
 *
 * Never read by stored DB columns, runner logs, MCP receipts, or internal listeners.
 */
export interface HumanErrorFields {
  errorKey: MessageKey;
  errorParams?: Record<string, string | number>;
}

type ErrorArgs<K extends MessageKey> = MessageParams[K] extends undefined ? [] : [MessageParams[K]];

/** Attach `{ errorKey, errorParams }` onto an `HttpException` refusal body while keeping canonical English `message`. */
export function withErrorKey<T extends Record<string, unknown>, K extends MessageKey>(
  body: T,
  errorKey: K,
  ...args: ErrorArgs<K>
): T & HumanErrorFields {
  const errorParams = args[0] as Record<string, string | number> | undefined;
  return errorParams ? { ...body, errorKey, errorParams } : { ...body, errorKey };
}

/** Build `{ message, errorKey, errorParams? }` for a simple human-facing `HttpException`. */
export function humanErrorBody<K extends MessageKey>(
  message: string,
  errorKey: K,
  ...args: ErrorArgs<K>
): { message: string } & HumanErrorFields {
  return withErrorKey({ message }, errorKey, ...args);
}

type RequestLike = {
  headers?: Record<string, unknown>;
  originalUrl?: string;
  url?: string;
  route?: { path?: string };
  socket?: { localPort?: number };
};

function headerValue(headers: Record<string, unknown> | undefined, name: string): string | null {
  const raw = headers?.[name];
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === 'string' && item.trim().length > 0) return item.trim();
    }
  }
  return null;
}

/** Parse an `Accept-Language` header into ordered language tags, ignoring quality weights. */
function acceptLanguageCandidates(header: string): string[] {
  return header
    .split(',')
    .map((part) => part.split(';', 1)[0]?.trim() ?? '')
    .filter((tag) => tag.length > 0 && tag !== '*');
}

/**
 * Resolve the UI language requested on an HTTP request: explicit `X-Orbit-Locale` wins over
 * `Accept-Language`, and unsupported or Traditional Chinese locales fall back to `'en'`.
 */
export function resolveRequestLocale(request: RequestLike | undefined): UiLanguage {
  const explicit = headerValue(request?.headers, 'x-orbit-locale');
  if (explicit) return matchUiLanguage([explicit]);
  const accept = headerValue(request?.headers, 'accept-language');
  if (accept) return matchUiLanguage(acceptLanguageCandidates(accept));
  return 'en';
}

function stripQuery(raw: string | undefined): string {
  if (!raw) return '';
  const query = raw.indexOf('?');
  return query >= 0 ? raw.slice(0, query) : raw;
}

function isNonHumanPath(path: string): boolean {
  return (
    path === '/api/runner'
    || path.startsWith('/api/runner/')
    || path === '/runner'
    || path.startsWith('/runner/')
    || path === '/metrics'
    || path.startsWith('/metrics/')
    || path === '/api/metrics'
    || path.startsWith('/api/metrics/')
  );
}

function configuredPort(value: string | undefined): number | null {
  const trimmed = value?.trim() ?? '';
  if (!/^[0-9]{1,5}$/.test(trimmed)) return null;
  const port = Number(trimmed);
  return port > 0 && port <= 65_535 ? port : null;
}

/**
 * Whether an HTTP request is a human-facing API route whose error `message` may be localized.
 * Explicitly excludes `/api/runner/*`, `@MachineProtocol()` controllers, `RUNNER_LINK_INTERNAL_PORT`,
 * and `METRICS_INTERNAL_PORT` / `/metrics`.
 */
export function isHumanHttpRoute(
  request: RequestLike | undefined,
  host: ArgumentsHost,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (host.getType?.() !== 'http') return false;
  if (!request) return false;
  if (isRunnerLinkCall(request)) return false;
  if (machineProtocolOf(host)) return false;

  const localPort = request.socket?.localPort;
  if (typeof localPort === 'number') {
    const runnerLinkPort = configuredPort(env.RUNNER_LINK_INTERNAL_PORT);
    const metricsPort = configuredPort(env.METRICS_INTERNAL_PORT);
    if ((runnerLinkPort !== null && localPort === runnerLinkPort) || (metricsPort !== null && localPort === metricsPort)) {
      return false;
    }
  }

  const paths = [stripQuery(request.originalUrl), stripQuery(request.url), stripQuery(request.route?.path)];
  if (paths.some((p) => p !== '' && isNonHumanPath(p))) return false;
  return true;
}

/**
 * Translate a refusal payload carrying `{ errorKey, errorParams }` into `locale`.
 * Returns `null` when the payload carries no valid catalog key or its parameters do not match,
 * so callers fall back cleanly to canonical English without throwing.
 */
export function localizeErrorPayload(body: unknown, locale: UiLanguage): string | null {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return null;
  const record = body as Record<string, unknown>;
  const key = record.errorKey;
  if (typeof key !== 'string' || !Object.hasOwn(englishMessages, key)) return null;
  const rawParams = record.errorParams;
  const params =
    rawParams !== null && typeof rawParams === 'object' && !Array.isArray(rawParams)
      ? (rawParams as Record<string, string | number>)
      : undefined;
  try {
    const translator = uiTranslator(locale);
    return (translator.t as (k: MessageKey, p?: Record<string, string | number>) => string)(
      key as MessageKey,
      params,
    );
  } catch {
    return null;
  }
}
