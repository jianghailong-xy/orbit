import { createTranslator } from './i18n/generated/keys.js';
import { t as englishT } from './i18n/generated/en.js';

type Translate = ReturnType<typeof createTranslator>['t'];

/**
 * The six system-generated OwnerRequest kinds whose stored `owner_request.title` column remains
 * canonical English in the database, while human-facing surfaces derive a localized display title
 * from `(kind, payload)` at render time (docs/design/language-switching.md §3).
 */
export const SYSTEM_OWNER_REQUEST_TITLE_KINDS = [
  'SETTINGS_CHANGE',
  'BROWSER_SIGN_IN',
  'WIKI_CREATE',
  'GIT_IDENTITY',
  'PROJECT_REOPEN',
  'LANDING_POLICY_CHANGE',
] as const;
export type SystemOwnerRequestTitleKind = (typeof SYSTEM_OWNER_REQUEST_TITLE_KINDS)[number];

export interface OwnerRequestTitleSource {
  kind: string;
  /** Canonical English title stored on the row (fallback for non-system kinds and historical rows). */
  title: string;
  payload?: unknown;
  browserSite?: string | null;
  repoUrlNorm?: string | null;
  /** Optional explicit project title when the caller already has it alongside the request. */
  projectTitle?: string | null;
}

const PROJECT_REOPEN_TITLE_RE = /^Reopen project “(.+)”\?$/;
const LANDING_POLICY_TITLE_RE = /^Update landing policy for “(.+)”\?$/;

function recordOf(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function lastPathSegment(pathOrRepo: string): string {
  return pathOrRepo.split('/').filter(Boolean).at(-1) ?? pathOrRepo;
}

/**
 * Derive a localized display title for a system `OwnerRequest` from `(kind, payload)` (and the
 * structured row columns `browserSite` / `repoUrlNorm`). For agent-authored kinds (`DECISION`,
 * `SECRET`, `MANUAL_STEP`, `CONFIRM`, `CHANGE`) or incomplete payloads, returns `source.title`.
 */
export function ownerRequestDisplayTitle(
  source: OwnerRequestTitleSource,
  t: Translate = englishT,
): string {
  const payload = recordOf(source.payload);

  switch (source.kind) {
    case 'SETTINGS_CHANGE': {
      const changes = payload?.changes;
      if (Array.isArray(changes) && changes.length > 0) {
        return t('server.ownerRequestTitleSettingsChange', { count: changes.length });
      }
      return source.title;
    }
    case 'BROWSER_SIGN_IN': {
      const site =
        nonEmptyString(source.browserSite)
        ?? nonEmptyString(payload?.browserSite)
        ?? nonEmptyString(payload?.site);
      return site ? t('server.ownerRequestTitleBrowserSignIn', { site }) : source.title;
    }
    case 'WIKI_CREATE': {
      const repo =
        nonEmptyString(source.repoUrlNorm)
        ?? nonEmptyString(payload?.repoUrlNorm)
        ?? nonEmptyString(payload?.repository);
      return repo ? t('server.ownerRequestTitleWikiCreate', { repository: lastPathSegment(repo) }) : source.title;
    }
    case 'GIT_IDENTITY': {
      const runner = nonEmptyString(payload?.runnerName);
      const root = nonEmptyString(payload?.root);
      return runner && root
        ? t('server.ownerRequestTitleGitIdentity', { runner, repository: lastPathSegment(root) })
        : source.title;
    }
    case 'PROJECT_REOPEN': {
      const project =
        nonEmptyString(source.projectTitle)
        ?? nonEmptyString(payload?.projectTitle)
        ?? nonEmptyString(PROJECT_REOPEN_TITLE_RE.exec(source.title)?.[1]);
      return project ? t('server.ownerRequestTitleProjectReopen', { project }) : source.title;
    }
    case 'LANDING_POLICY_CHANGE': {
      const project =
        nonEmptyString(source.projectTitle)
        ?? nonEmptyString(payload?.projectTitle)
        ?? nonEmptyString(LANDING_POLICY_TITLE_RE.exec(source.title)?.[1]);
      return project ? t('server.ownerRequestTitleLandingPolicyChange', { project }) : source.title;
    }
    default:
      return source.title;
  }
}
