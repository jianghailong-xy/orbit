import { Fragment, useCallback, type JSX, type ReactNode } from 'react';
import { keepPreviousData, queryOptions, useQuery } from '@tanstack/react-query';
import type { ProjectIntegrationLogEntry, ProjectIntegrationLogPage } from '@orbit/shared';
import { api } from '../api';
import { restoreAnsiEscapes, stripAnsi } from '../lib/ansi';
import { useLocale } from '../lib/locale';
import { spanWords } from '../lib/timeWords';
import { formatSpan } from '../lib/watches';
import { JobOutput } from './JobOutput';
import { CopyIconButton } from './LandingStepTerminal';
import { useNow } from './WatchParts';

/** The most lines drawn at once; the server keeps up to 256 KiB of a check's output. */
const MAX_LINES = 1000;

/** How long a running check may print nothing before the foot says when its last line came. */
const QUIET_FROM_MS = 60_000;

/** The folder a landing's checks run in (`integrateScratchPrefix` in src/runner-go/integrate.go). */
const WORKTREE = /((?:\/[^\s/'"=:()]+)*\/_integrate-[0-9A-Za-z-]+)/;

/** A line's text with the landing's own folder as "…", its full path on hover. */
function shortenWorktree(text: string): ReactNode {
  const parts = text.split(WORKTREE);
  if (parts.length === 1) return text;
  return parts.map((part, i) => (i % 2 ? <span key={i} className="landing-term-path" title={part}>…</span> : <Fragment key={i}>{part}</Fragment>));
}

/** A line that names a failure: a test runner's FAIL or "not ok", or an error with its message. */
export const isFailureLine = (line: string): boolean =>
  /^\s*(?:FAIL\b|--- FAIL\b|not ok\b|[✕✗×] |(?:[A-Za-z]*Error|error)\b.{0,12}: )/.test(stripAnsi(line));

/** The newest run's lines, from the last gap on: the server drops the middle of a long output. */
export function landingStepLines(entries: readonly ProjectIntegrationLogEntry[]): { lines: string[]; earlier: boolean } {
  const last = entries.at(-1);
  if (!last) return { lines: [], earlier: false };
  const run = entries.filter((e) => e.claim === last.claim && e.round === last.round && e.check.index === last.check.index);
  let from = run.length - 1;
  while (from > 0 && run[from - 1]!.seq + 1 === run[from]!.seq) from -= 1;
  const text = restoreAnsiEscapes(run.slice(from).map((entry) => entry.text).join(''));
  // A progress line redraws itself after a carriage return: what it last said is what a terminal shows.
  const lines = text.replace(/\r+\n/g, '\n').replace(/\n$/, '').split('\n').map((line) => line.slice(line.lastIndexOf('\r') + 1));
  if (stripAnsi(text).trim() === '') return { lines: [], earlier: false };
  return { lines: lines.slice(-MAX_LINES), earlier: from > 0 || lines.length > MAX_LINES };
}

/**
 * Everything kept of one shell check's output, every page of it. A re-read asks again only from the page it
 * last ended on, so following a long check does not fetch its whole output each time. `running` is in the key:
 * a check that ended is read once more, whole.
 */
const landingStepLogQuery = (sessionId: string, jobId: string, running: boolean) =>
  queryOptions({
    queryKey: ['session', sessionId, 'landing-step-log', jobId, running] as const,
    meta: { entities: ['session'] },
    queryFn: async ({ client, queryKey }) => {
      const held = client.getQueryData<LandingStepLog>(queryKey);
      const entries = held ? held.entries.slice(0, held.lastPageAt) : [];
      let cursor = held?.lastCursor ?? null;
      for (;;) {
        const query = new URLSearchParams({ jobId });
        if (cursor) query.set('cursor', cursor);
        const page = await api<ProjectIntegrationLogPage>(
          `/sessions/${encodeURIComponent(sessionId)}/landing/log?${query.toString()}`,
        );
        const lastPageAt = entries.length;
        entries.push(...page.entries);
        if (!page.nextCursor) return { entries, lastPageAt, lastCursor: cursor } satisfies LandingStepLog;
        cursor = page.nextCursor;
      }
    },
  });

interface LandingStepLog {
  entries: ProjectIntegrationLogPage['entries'];
  /** Where the last page starts in `entries`, and the cursor that read it. */
  lastPageAt: number;
  lastCursor: string | null;
}

/** What a landing's shell check printed, followed while it runs. */
export function LandingStepOutput({ sessionId, jobId, running, failed = false, exitCode = null }: {
  sessionId: string;
  jobId: string;
  running: boolean;
  failed?: boolean;
  exitCode?: number | null;
}): JSX.Element {
  const { t } = useLocale();
  const log = useQuery({
    ...landingStepLogQuery(sessionId, jobId, running),
    placeholderData: keepPreviousData,
    refetchInterval: (query) => (query.state.status === 'error' ? 30_000 : running ? 5_000 : false),
  });
  const { lines, earlier } = landingStepLines(log.data?.entries ?? []);
  const empty = log.isPending
    ? t('sessions.jobOutputReading')
    : log.isError ? t('sessions.jobOutputError') : running ? t('sessions.jobOutputNoneYet') : t('sessions.jobOutputNone');
  const now = useNow();
  const lastAt = log.data?.entries.at(-1)?.at;
  const quietMs = lastAt ? now - Date.parse(lastAt) : 0;
  const failures = failed ? lines.filter(isFailureLine).length : 0;
  const bad = useCallback((line: string) => failed && isFailureLine(line), [failed]);
  return (
    <div className="candidate-step-output" data-step-output={jobId}>
      <JobOutput lines={lines} empty={empty} earlier={earlier} tall drawText={shortenWorktree} isBad={bad} />
      <div className="landing-term-foot">
        {log.isError ? (
          lines.length > 0 ? <span className="is-warn">{t('sessions.jobOutputError')}</span> : null
        ) : running ? (
          <>
            <span className="landing-term-dot" aria-hidden="true" />
            <span>
              {quietMs >= QUIET_FROM_MS
                ? t('projects.landingDetailsLastLine', { span: spanWords(formatSpan(quietMs), t) })
                : t('projects.landingDetailsLive')}
            </span>
          </>
        ) : (
          <>
            {exitCode !== null ? <span>{t('sessions.transcriptJobExit', { code: String(exitCode) })}</span> : null}
            {failures > 0 ? <span className="is-bad">{t('projects.landingDetailsFailureLines', { count: failures })}</span> : null}
          </>
        )}
        {lines.length > 0 ? <CopyIconButton text={stripAnsi(lines.join('\n'))} label={t('projects.landingDetailsCopyOutput')} /> : null}
      </div>
    </div>
  );
}
