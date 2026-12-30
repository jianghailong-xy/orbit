import { PlusOutlined, SearchOutlined } from '@ant-design/icons';
import { useId, type ReactNode } from 'react';
import { useMediaQuery } from '../lib/useMediaQuery';
import { PageAccountChip } from './accounts/AccountMark';
import { Button } from './ui/Button';
import { Input } from './ui/Input';
import { Segmented } from './ui/Segmented';
import { formatUiNumber, type UiLanguage } from '@orbit/shared';
import { useLocale } from '../lib/locale';

/**
 * Where a projects row's three columns stop fitting on one line.
 *
 * A row is `text | 196px meter | 78px dates`, and on a 393px phone the row is 341px wide — so the
 * two fixed columns and their gaps take 306px and leave the title 35px, which the badges then eat
 * outright. Kept identical to the `@media` block in index.css that folds the row, because the
 * decisions on both sides of that width (fold the row / drop the status tag the section header
 * already states / shrink this button to its icon) have to flip together or they contradict.
 *
 * 640 and not the app's existing 960: 960 is where three columns stop fitting, while this is where
 * 306px of fixed columns stops fitting — a portrait tablet still has a 736px row and reads fine.
 */
export const PROJECTS_PHONE_QUERY = '(max-width: 640px)';

/** The API's three mutually exclusive, persisted project lifecycle states. */
export type ProjectFilter = 'OPEN' | 'DONE' | 'CANCELLED';

/** A local view over the one OPEN response. Running and Ready never become lifecycle states. */
export type OpenProjectView = 'ALL' | 'RUNNING' | 'READY';

/** The two views of the OPEN projects: the Brief (the default) and the list (contract §13). */
export type ProjectsTab = 'BRIEF' | 'ALL';

const HISTORY_OPTIONS = [
  { label: 'common.statusCompleted', value: 'DONE' },
  { label: 'common.statusCancelled', value: 'CANCELLED' },
] as const satisfies readonly { label: string; value: Exclude<ProjectFilter, 'OPEN'> }[];

function counted(label: string, count: number | undefined, language: UiLanguage): string {
  return count === undefined ? label : `${label} ${formatUiNumber(count, language)}`;
}

/**
 * The Projects heading and its controls.
 *
 * Lifecycle and execution are deliberately not one segmented control. Open is the default page
 * scope; All / Running / Ready narrow that scope locally. History is a separate destination and
 * only then exposes Completed / Cancelled. This keeps the everyday surface to one selectable row
 * without pretending Running is a sibling of Open.
 */
export function ProjectsToolbar({
  search,
  onSearchChange,
  filter,
  onFilterChange,
  openView,
  onOpenViewChange,
  runningCount,
  readyCount,
  onNewProject,
  tab = 'ALL',
  onTabChange,
  openCount,
  whose,
}: {
  search: string;
  onSearchChange: (value: string) => void;
  filter: ProjectFilter;
  onFilterChange: (value: ProjectFilter) => void;
  openView: OpenProjectView;
  onOpenViewChange: (value: OpenProjectView) => void;
  runningCount?: number;
  readyCount?: number;
  /** Absent for a person who may not start one here: a team's viewer. */
  onNewProject?: () => void;
  /** Which view of the OPEN projects is showing; the switch is drawn only with `onTabChange`. */
  tab?: ProjectsTab;
  onTabChange?: (value: ProjectsTab) => void;
  /** How many OPEN projects All projects lists. */
  openCount?: number;
  /** Mine | Team, in a team. */
  whose?: ReactNode;
}) {
  const { t, resolved } = useLocale();
  const phone = useMediaQuery(PROJECTS_PHONE_QUERY);
  const scopeHeadingId = useId();
  const open = filter === 'OPEN';
  const brief = open && tab === 'BRIEF';
  const openOptions: { label: string; value: OpenProjectView }[] = [
    { label: t('projects.projectScopeAll'), value: 'ALL' },
    { label: counted(t('common.running'), runningCount, resolved), value: 'RUNNING' },
    { label: counted(t('projects.projectScopeReady'), readyCount, resolved), value: 'READY' },
  ];

  return (
    <>
      <div className={`projects-title-row${open && onTabChange ? ' projects-title-row-tabs' : ''}`}>
        <h1 className="page-title">{t('common.navProjects')}<PageAccountChip /></h1>
        {open && onTabChange ? (
          <Segmented<ProjectsTab>
            className="projects-tab-switch"
            aria-label={t('projects.briefViewSwitchLabel')}
            size="small"
            value={tab}
            onValueChange={onTabChange}
            options={[
              { label: t('projects.briefTab'), value: 'BRIEF' },
              { label: counted(t('projects.briefAllProjectsTab'), openCount, resolved), value: 'ALL' },
            ]}
          />
        ) : null}
        <div className="projects-title-actions">
          {whose}
          <Button
            variant="text"
            className="projects-scope-action"
            onClick={() => onFilterChange(open ? 'DONE' : 'OPEN')}
          >
            {open ? t('projects.projectHistory') : t('projects.projectOpenProjects')}
          </Button>
          {/* The label goes on a phone, the accessible name does not. */}
          {onNewProject && <Button
            className="projects-new-button"
            variant="primary"
            icon={<PlusOutlined />}
            onClick={onNewProject}
            aria-label={phone ? t('projects.projectNew') : undefined}
          >
            {phone ? null : t('projects.projectNew')}
          </Button>}
        </div>
      </div>

      <div className="projects-toolbar">
        <Input
          className="projects-toolbar-search"
          // Titles AND goals, said out loud: the goal is a paragraph the row only shows a line of,
          // so a reader typing a word they remember from it has no other way to know it counts.
          placeholder={t('projects.projectSearchPlaceholder')}
          aria-label={t('projects.projectSearchLabel')}
          prefix={<SearchOutlined style={{ color: 'var(--text-4)' }} />}
          allowClear
          onClear={() => onSearchChange('')}
          value={search}
          onChange={(e) => onSearchChange(e.target.value)}
        />

        {brief ? null : <div className="projects-toolbar-scope">
          <h2 id={scopeHeadingId} className="projects-toolbar-scope-label">
            {open ? t('projects.projectOpenProjects') : t('projects.projectHistoryHeading')}
          </h2>
          {open ? (
            <Segmented<OpenProjectView>
              className="projects-toolbar-filter"
              aria-labelledby={scopeHeadingId}
              value={openView}
              onValueChange={onOpenViewChange}
              options={openOptions}
            />
          ) : (
            <Segmented<Exclude<ProjectFilter, 'OPEN'>>
              className="projects-toolbar-filter"
              aria-labelledby={scopeHeadingId}
              value={filter}
              onValueChange={(value) => onFilterChange(value)}
              options={HISTORY_OPTIONS.map((option) => ({ ...option, label: t(option.label) }))}
            />
          )}
        </div>}
      </div>
    </>
  );
}
