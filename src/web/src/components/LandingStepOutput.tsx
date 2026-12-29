import type { JSX } from 'react';
import { keepPreviousData, queryOptions, useQuery } from '@tanstack/react-query';
import type { ProjectIntegrationLogEntry, ProjectIntegrationLogPage } from '@orbit/shared';
import { api } from '../api';
import { stripAnsi } from '../lib/ansi';
import { useLocale } from '../lib/locale';
import { JobOutput, JobOutputFoot } from './JobOutput';

/** The most lines drawn at once; the server keeps up to 256 KiB of a check's output. */
const MAX_LINES = 1000;

/** The newest run's lines, from the last gap on: the server drops the middle of a long output. */
export function landingStepLines(entries: readonly ProjectIntegrationLogEntry[]): { lines: string[]; earlier: boolean } {
  const last = entries.at(-1);
  if (!last) return { lines: [], earlier: false };
  const run = entries.filter((e) => e.claim === last.claim && e.round === last.round && e.check.index === last.check.index);
  let from = run.length - 1;
  while (from > 0 && run[from - 1]!.seq + 1 === run[from]!.seq) from -= 1;
  const text = stripAnsi(run.slice(from).map((entry) => entry.text).join(''));
  // A progress line redraws itself after a carriage return: what it last said is what a terminal shows.
  const lines = text.replace(/\r+\n/g, '\n').replace(/\n$/, '').split('\n').map((line) => line.slice(line.lastIndexOf('\r') + 1));
  if (text.trim() === '') return { lines: [], earlier: false };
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
export function LandingStepOutput({ sessionId, jobId, running }: {
  sessionId: string;
  jobId: string;
  running: boolean;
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
  const foot = lines.length === 0 ? null
    : log.isError ? t('sessions.jobOutputError') : running ? t('sessions.jobOutputLive') : null;
  return (
    <div className="candidate-step-output" data-step-output={jobId}>
      <div className="candidate-step-sub">{t('sessions.jobOutputLabel')}</div>
      <JobOutput lines={lines} empty={empty} earlier={earlier} tall />
      <JobOutputFoot text={foot} warn={log.isError} />
    </div>
  );
}
