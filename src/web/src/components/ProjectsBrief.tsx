import { useEffect, useMemo, useState } from 'react';
import { useQueries } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import {
  briefGroupNote,
  briefRowsUncapped,
  briefView,
  formatUiTime,
  type BriefChip,
  type BriefGroup,
  type BriefInput,
  type BriefItemKind,
  type BriefProject,
  type BriefRow,
  type BriefTarget,
  type UiLanguage,
} from '@orbit/shared';
import { encodeId } from '../lib/idCodec';
import { useLocale } from '../lib/locale';
import { projectBlockersReadQuery, projectOpenItemsQuery } from '../lib/queries';
import {
  briefProjectOf,
  briefReadsFor,
  type BriefListProject,
  type BriefRest,
} from '../lib/projectsBrief';
import { Alert } from './ui/Alert';
import { Button } from './ui/Button';
import { Spinner } from './ui/Spinner';

/** The label colours of board revision 3: red for what is stuck, blue for a start, amber otherwise. */
const KIND_TONE: Record<BriefItemKind, 'error' | 'brand' | 'warning'> = {
  BLOCKER: 'error',
  ESCALATED: 'error',
  FUSE_PAUSED: 'error',
  LANDED_WITHOUT_CONFIRMATION: 'error',
  START_REQUEST: 'brand',
  COORDINATOR_QUESTION: 'warning',
  PROMOTION_APPROVAL: 'warning',
  DONE_REQUEST: 'warning',
};

/** "Checked 40s ago" moves while the page is open; the rows' ages move with it. */
const CLOCK_TICK_MS = 5_000;

function shortClock(at: number, language: UiLanguage): string {
  return formatUiTime(at, language, { timeStyle: 'short' });
}

/** "Open blocker ›" pressed on a row reads as "Open blocker, <project>": the visible words, then whose. */
function accessibleName(label: string, projectTitle: string): string {
  return `${label.replace(/\s*›$/, '')}, ${projectTitle}`;
}

function targetPath(target: Extract<BriefTarget, { surface: 'PROJECT_PAGE' }>): string {
  return `/projects/${encodeURIComponent(encodeId(target.projectId))}#${target.anchor}`;
}

/**
 * Projects › Brief (contract §13, board docs/mocks/projects-brief/board.png revision 3): what every
 * OPEN project is waiting on its owner for, as rows of equal weight in two groups.
 *
 * Grouping, order, the per-project cap and every word come from `briefView` in `@orbit/shared`.
 * This component reads only what the rows need words for, and only for projects the list already
 * says have something (`briefReadsFor`): a project with nothing for its owner costs no request.
 * Nothing here writes: each row opens the review surface that already exists for its item.
 */
export function ProjectsBrief({
  projects,
  matchingProjectIds,
  checkedAt,
  refreshFailed,
  onRetry,
  phone,
  refreshMs,
  restPath,
  onOpenCoordinator,
}: {
  /** All loaded OPEN projects, as GET /projects served them. */
  projects: readonly BriefListProject[];
  /** When a search is active, the matching project ids that remain listed; undefined shows all. */
  matchingProjectIds?: ReadonlySet<string>;
  /** When the list was last read successfully (epoch ms). */
  checkedAt: number;
  refreshFailed: boolean;
  onRetry: () => void;
  phone: boolean;
  refreshMs: number;
  /** All projects, filtered to one half of the rest line. */
  restPath: (rest: BriefRest) => string;
  onOpenCoordinator: (projectId: string, intent: string | null) => void;
}) {
  const { t, resolved } = useLocale();
  const reads = useMemo(
    () => projects.map((project) => ({ project, ...briefReadsFor(project) })),
    [projects],
  );
  const itemReads = reads.filter((read) => read.openItems);
  const blockerReads = reads.filter((read) => read.blockers);
  const openItems = useQueries({
    queries: itemReads.map((read) => ({
      ...projectOpenItemsQuery(read.project.id),
      refetchInterval: refreshMs,
    })),
  });
  const details = useQueries({
    queries: blockerReads.map((read) => ({
      ...projectBlockersReadQuery(read.project.id),
      refetchInterval: refreshMs,
    })),
  });

  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), CLOCK_TICK_MS);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => setNow(Date.now()), [checkedAt]);

  const all = [...openItems, ...details];
  const missing = all.filter((query) => query.data === undefined);
  if (missing.some((query) => query.isPending)) {
    return (
      <div style={{ padding: 48, textAlign: 'center' }}>
        <Spinner aria-busy="true" />
      </div>
    );
  }
  if (missing.length > 0) {
    return (
      <Alert
        type="error"
        title={t('projects.briefLoadFailed')}
        description={missing[0]?.error instanceof Error ? missing[0].error.message : undefined}
        action={
          <Button size="small" danger onClick={() => missing.forEach((query) => query.refetch())}>
            {t('common.retry')}
          </Button>
        }
      />
    );
  }

  const openItemsById = new Map(itemReads.map((read, i) => [read.project.id, openItems[i]?.data]));
  const blockersById = new Map(
    blockerReads.map((read, i) => [read.project.id, details[i]?.data?.blockers?.open ?? []]),
  );
  const briefProjects: BriefProject[] = projects.map((project) =>
    briefProjectOf(project, openItemsById.get(project.id), blockersById.get(project.id)),
  );
  // A wording read that failed to refresh is as stale as the list: the page then shows what was
  // true at the oldest successful read, and its ages stop there rather than run on (§13.7).
  const failed = all.filter((query) => query.isError);
  const stale = refreshFailed || failed.length > 0;
  const shownAt = Math.min(checkedAt, ...failed.map((query) => query.dataUpdatedAt));
  const nowIso = new Date(stale ? shownAt : Math.max(now, checkedAt)).toISOString();
  const input: BriefInput = {
    projects: briefProjects,
    now: nowIso,
    checkedAt: new Date(shownAt).toISOString(),
    refreshFailed: stale,
    checkedClock: shortClock(shownAt, resolved),
  };
  const retry = () => {
    onRetry();
    failed.forEach((query) => query.refetch());
  };
  return (
    <BriefBody
      input={input}
      matchingProjectIds={matchingProjectIds}
      phone={phone}
      onRetry={retry}
      restPath={restPath}
      onOpenCoordinator={onOpenCoordinator}
    />
  );
}

/**
 * One Brief as `briefView` draws it from `input`, with the chips, `Show all` and `+N more` that
 * narrow or open it in place. Exported so the shared parity fixture can be rendered case by case.
 */
export function BriefBody({
  input,
  matchingProjectIds,
  phone,
  onRetry,
  restPath,
  onOpenCoordinator,
}: {
  input: BriefInput;
  matchingProjectIds?: ReadonlySet<string>;
  phone: boolean;
  onRetry: () => void;
  restPath: (rest: BriefRest) => string;
  onOpenCoordinator: (projectId: string, intent: string | null) => void;
}) {
  const { t } = useLocale();
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const expand = (key: string) => setExpanded((previous) => new Set(previous).add(key));
  const [chip, setChip] = useState<BriefChip['kind']>('ALL');
  const pickChip = (kind: BriefChip['kind']) => {
    setChip(kind);
    setExpanded(new Set());
  };

  const severityWords = useMemo(
    () =>
      new Set([
        t('projects.briefSeverityCritical'),
        t('projects.briefSeverityWarning'),
        t('projects.briefSeverityInfo'),
      ]),
    [t],
  );
  const briefProjects = input.projects;
  const titleOf = new Map(briefProjects.map((project) => [project.id, project.title]));
  const nowIso = input.now;
  const view = briefView(input, t);
  // A chip or search narrows the listed rows; the headline, the zero state, the chips' counts
  // and (unless search hides waiting items) the closing line still speak for all open projects.
  const kind = view.chips && view.chips.some((each) => each.kind === chip) ? chip : 'ALL';
  const hiddenBySearch = matchingProjectIds
    ? briefProjects
        .filter((project) => !matchingProjectIds.has(project.id))
        .reduce((sum, project) => sum + project.items.length, 0)
    : 0;
  const visibleProjects = matchingProjectIds
    ? briefProjects.filter((project) => matchingProjectIds.has(project.id))
    : briefProjects;
  const shownProjects = kind === 'ALL'
    ? visibleProjects
    : visibleProjects.map((project) => ({
        ...project,
        items: project.items.filter((item) => item.kind === kind),
      }));
  const groups = kind === 'ALL' && !matchingProjectIds
    ? view.groups
    : briefView({ ...input, projects: shownProjects }, t).groups;
  const closing = !view.stale && hiddenBySearch > 0
    ? t('projects.briefClosingHiddenBySearch', { count: hiddenBySearch })
    : view.closing;

  const rowsOf = (group: BriefGroup, capped: BriefRow[]): BriefRow[] => {
    if (expanded.has(group)) return briefRowsUncapped(shownProjects, group, nowIso, t);
    const opened = capped.filter((row) => row.more && expanded.has(`${group}:${row.projectId}`));
    if (opened.length === 0) return capped;
    const uncapped = briefRowsUncapped(shownProjects, group, nowIso, t);
    return capped.flatMap((row) =>
      opened.includes(row) ? uncapped.filter((each) => each.projectId === row.projectId) : [row],
    );
  };

  return (
    <section
      className={`projects-brief${phone ? ' projects-brief-phone' : ''}${view.stale ? ' projects-brief-stale' : ''}`}
      aria-label={t('projects.briefTab')}
    >
      {view.banner ? (
        <div className="projects-brief-banner" role="status">
          <span>⚠ {view.banner.text}</span>
          <Button size="small" variant="text" onClick={onRetry}>
            {view.banner.action}
          </Button>
        </div>
      ) : null}

      <h2 className="projects-brief-headline">
        <span className={view.state === 'ZERO' ? undefined : 'projects-brief-headline-asking'}>
          {view.headline}
        </span>
        {view.subline ? <span className="projects-brief-subline"> {view.subline}</span> : null}
      </h2>

      {view.chips ? (
        <div className="projects-brief-chips" role="group" aria-label={t('projects.briefFilterByKind')}>
          {view.chips.map((each) => (
            <button
              key={each.kind}
              type="button"
              className={`projects-brief-chip${each.kind === kind ? ' projects-brief-chip-on' : ''}`}
              aria-pressed={each.kind === kind}
              onClick={() => pickChip(each.kind)}
            >
              {each.label}
            </button>
          ))}
        </div>
      ) : null}

      {groups.length === 0 && hiddenBySearch > 0 ? (
        <p className="projects-brief-search-empty">
          {kind === 'ALL'
            ? t('projects.briefSearchEmptyAll')
            : t('projects.briefSearchEmptyKind')}
        </p>
      ) : null}

      {groups.map((group) => {
        const rows = rowsOf(group.group, group.rows);
        const allShown = expanded.has(group.group);
        const cut = !allShown && group.showAll !== null;
        const note = briefGroupNote(group.group, cut, t);
        return (
          <section key={group.group} className="projects-brief-group" aria-label={group.title}>
            <div className="projects-brief-group-head">
              <h3>{group.title}</h3>
              <span className="projects-brief-count">{group.count}</span>
              {!phone || cut ? <span className="projects-brief-note">{note}</span> : null}
            </div>
            <ul className="projects-brief-rows">
              {rows.map((row) => (
                <BriefRowItem
                  key={`${row.kind}:${row.itemId}`}
                  row={row}
                  projectTitle={titleOf.get(row.projectId) ?? ''}
                  phone={phone}
                  severityWords={severityWords}
                  onMore={() => expand(`${group.group}:${row.projectId}`)}
                  onOpenCoordinator={onOpenCoordinator}
                />
              ))}
            </ul>
            {group.showAll && !allShown ? (
              <button type="button" className="projects-brief-link" onClick={() => expand(group.group)}>
                {group.showAll}
              </button>
            ) : null}
          </section>
        );
      })}

      {view.rest ? (
        <nav className="projects-brief-rest" aria-label={t('projects.briefOtherProjects')}>
          {view.rest.movedToday ? <Link to={restPath('moved')}>{view.rest.movedToday}</Link> : null}
          {view.rest.quiet ? <Link to={restPath('quiet')}>{view.rest.quiet}</Link> : null}
        </nav>
      ) : null}
      <div className="projects-brief-closing">
        <span>{closing}</span>
        <span className="projects-brief-checked">{view.checked}</span>
      </div>
    </section>
  );
}

function BriefRowItem({
  row,
  projectTitle,
  phone,
  severityWords,
  onMore,
  onOpenCoordinator,
}: {
  row: BriefRow;
  projectTitle: string;
  phone: boolean;
  severityWords: ReadonlySet<string>;
  onMore: () => void;
  onOpenCoordinator: (projectId: string, intent: string | null) => void;
}) {
  const label = phone ? row.buttonCompact : row.button;
  const target = row.target;
  const name = accessibleName(label, projectTitle);
  // Each press is its own control: the row itself is not a link, so nothing else on it navigates.
  const primary = target.surface === 'PROJECT_PAGE' ? (
    <Link className="projects-brief-button" to={targetPath(target)} aria-label={name}>
      {label}
    </Link>
  ) : (
    <button
      type="button"
      className="projects-brief-button"
      aria-label={name}
      onClick={() => onOpenCoordinator(target.projectId, target.intent)}
    >
      {label}
    </button>
  );
  const segments = row.context ? row.context.split(' · ') : [];
  const context = (
    <span className="projects-brief-context">
      {segments.map((segment, i) => (
        <span key={i}>
          {i > 0 ? ' · ' : null}
          <span className={severityWords.has(segment) ? 'projects-brief-severity' : undefined}>
            {segment}
          </span>
        </span>
      ))}
      {row.more ? (
        <>
          {segments.length > 0 ? ' · ' : null}
          <button type="button" className="projects-brief-link" onClick={onMore}>
            {row.more}
          </button>
        </>
      ) : null}
    </span>
  );
  const secondary = row.secondary && row.secondaryTarget?.surface === 'COORDINATOR' ? (
    <button
      type="button"
      className="projects-brief-secondary"
      aria-label={accessibleName(row.secondary, projectTitle)}
      onClick={() => onOpenCoordinator(row.projectId, null)}
    >
      {row.secondary}
    </button>
  ) : null;
  const actions = (
    <div className="projects-brief-actions">
      {secondary}
      {primary}
    </div>
  );
  return (
    <li className="projects-brief-row" data-kind={row.kind}>
      <span className={`projects-brief-kind projects-brief-kind-${KIND_TONE[row.kind]}`}>{row.kindLabel}</span>
      <div className="projects-brief-text">
        {/* Two lines at most, so no row outweighs another; the whole question is its title. */}
        <span className="projects-brief-question" title={row.question}>{row.question}</span>
        {phone ? (
          <div className="projects-brief-foot">
            {context}
            {actions}
          </div>
        ) : (
          context
        )}
      </div>
      {phone ? null : actions}
    </li>
  );
}
