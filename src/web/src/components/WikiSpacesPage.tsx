import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { DeleteOutlined, EllipsisOutlined, PlusOutlined, SearchOutlined, SettingOutlined } from '@ant-design/icons';
import { wikiSpaceSettings } from '@orbit/shared';
import { openWikiSearch } from './SessionSearch';
import { SidebarNavIcon } from './SidebarNavIcon';
import { WikiCreateDialog } from './WikiSetUpDialog';
import { WikiTrashDialog, useMoveWikiToTrash } from './WikiTrashDialog';
import { PageAccountChip } from './accounts/AccountMark';
import { Button } from './ui/Button';
import { Menu, type MenuItem } from './ui/Menu';
import { Tooltip, TEXT_TOOLTIP_DELAY_MS } from './ui/Tooltip';
import { wikiTrashQuery } from '../lib/queries';
import { ago } from '../lib/runnerEngines';
import { wikiActivityPath, wikiSpacePath, wikiWaitingOnYou, type WikiSpaceRow } from '../lib/wiki';
import { wikiCount } from '../lib/wikiArticles';
import { wikiSettingsPath } from '../lib/wikiReviewMode';
import {
  wikiDirectorySections,
  wikiDirectorySummary,
  wikiSpaceDocsSummary,
  wikiWaitingBreakdown,
  wikiWaitingIn,
} from '../lib/wikiSpace';
import { useLocale } from '../lib/locale';
import { currentTranslator } from '../lib/localeState';

/**
 * The `/wiki` directory (board docs/mocks/wiki-index, Option A): lists every wiki instead of
 * auto-entering one space, grouping wikis that wait on the owner above the rest so their badges
 * reconcile with the sidebar's total.
 */
export function WikiSpacesPage({ spaces }: { spaces: readonly WikiSpaceRow[] }) {
  useLocale();
  const navigate = useNavigate();
  const [creating, setCreating] = useState(false);
  const [trashOpen, setTrashOpen] = useState(false);
  const trash = useQuery(wikiTrashQuery());
  const trashedCount = trash.data?.spaces?.length ?? 0;
  const [moveToTrash, trashConfirmHolder] = useMoveWikiToTrash(() => undefined);

  const now = Date.now();
  const { waiting, rest, names, totalWaiting } = useMemo(() => wikiDirectorySections(spaces), [spaces]);
  const summary = useMemo(() => wikiDirectorySummary(spaces), [spaces]);

  const renderRow = (space: WikiSpaceRow) => {
    const name = names.get(space.id) ?? space.title;
    const count = wikiWaitingIn(space);
    const breakdown = wikiWaitingBreakdown(space);
    const docsText = wikiSpaceDocsSummary(space.docs);
    const maintenanceOff = !wikiSpaceSettings(space.settings).maintenance.enabled;
    const updated = ago(space.updatedAt, now);

    const menuItems: MenuItem[] = [
      {
        key: 'settings',
        label: 'Settings',
        icon: <SettingOutlined />,
        onSelect: () => navigate(wikiSettingsPath(space.slug)),
      },
      { type: 'separator', key: 'sep' },
      {
        key: 'trash',
        label: currentTranslator().t('wiki.trashConfirm'),
        icon: <DeleteOutlined />,
        danger: true,
        onSelect: () => moveToTrash(space, name),
      },
    ];

    return (
      <li key={space.id} className="wk-dir-row">
        <Link className="wk-dir-row-link" to={wikiSpacePath(space.slug)}>
          <span className={`wk-dir-row-ico${count > 0 ? ' warn' : ''}`} aria-hidden="true">
            <SidebarNavIcon name="wiki" />
          </span>
          <span className="wk-dir-row-main">
            <span className="wk-dir-row-top">
              <span className="wk-dir-row-name">{name}</span>
              {space.repoUrlNorm && <span className="wk-dir-row-repo">{space.repoUrlNorm}</span>}
            </span>
            <span className="wk-dir-row-meta">
              {breakdown && (
                <>
                  <span className="wk-dir-row-warn">{breakdown}</span>
                  <span className="wk-dir-row-sep" aria-hidden="true">·</span>
                </>
              )}
              <span className={space.docs?.written ? undefined : 'wk-dir-row-muted'}>{docsText}</span>
              {maintenanceOff && (
                <>
                  <span className="wk-dir-row-sep" aria-hidden="true">·</span>
                  <span className="wk-dir-row-muted">{currentTranslator().t('wiki.maintenanceOff')}</span>
                </>
              )}
            </span>
          </span>
        </Link>
        <div className="wk-dir-row-end">
          {updated && <span className="wk-dir-row-when">{updated}</span>}
          {count > 0 && (
            <Tooltip content={wikiWaitingOnYou(count)} align="end" delay={TEXT_TOOLTIP_DELAY_MS}>
              <Link
                className="tp-count needs-you wk-dir-row-badge"
                to={wikiActivityPath(space.slug)}
                aria-label={`${name}: ${wikiWaitingOnYou(count)}`}
              >
                {count}
              </Link>
            </Tooltip>
          )}
          <Menu
            align="end"
            items={menuItems}
            trigger={
              <button
                type="button"
                className="wk-dir-row-more"
                aria-label={`${name} options`}
              >
                <EllipsisOutlined />
              </button>
            }
          />
        </div>
      </li>
    );
  };

  return (
    <div className="wk-page wk-index-page">
      <div className="wk-index-head">
        <h1 className="page-title">{currentTranslator().t('wiki.title')}</h1>
        <PageAccountChip />
        <div className="wk-index-actions">
          <button type="button" className="wk-index-search" onClick={() => openWikiSearch()}>
            <SearchOutlined className="ic" />
            <span>{currentTranslator().t('wiki.searchAllPlaceholder')}</span>
          </button>
          <Button variant="primary" icon={<PlusOutlined />} onClick={() => setCreating(true)}>
            {currentTranslator().t('wiki.newWikiButton')}
          </Button>
        </div>
      </div>

      {waiting.length > 0 && (
        <section className="wk-index-section" aria-label={currentTranslator().t('wiki.waitingSection')}>
          {spaces.length > 1 && (
            <div className="wk-index-sec-head warn">
              <span>{currentTranslator().t('wiki.waitingSection')}</span>
              <span className="wk-index-sec-sub">
                · {wikiCount(waiting.length)} wiki{waiting.length === 1 ? '' : 's'} · {wikiCount(totalWaiting)} item{totalWaiting === 1 ? '' : 's'}
              </span>
            </div>
          )}
          <ul className="wk-dir-list">{waiting.map(renderRow)}</ul>
        </section>
      )}

      {rest.length > 0 && (
        <section className="wk-index-section" aria-label={currentTranslator().t('wiki.allWikis')}>
          {waiting.length > 0 && (
            <div className="wk-index-sec-head">
              <span>{currentTranslator().t('wiki.allWikis')}</span>
              <span className="wk-index-sec-sub">· {wikiCount(rest.length)}</span>
            </div>
          )}
          <ul className="wk-dir-list">{rest.map(renderRow)}</ul>
        </section>
      )}

      <footer className="wk-index-foot">
        <span>{summary}</span>
        {trashedCount > 0 && (
          <button type="button" className="wk-index-trash" onClick={() => setTrashOpen(true)}>
            {currentTranslator().t('wiki.trashPageTitle')} ({wikiCount(trashedCount)}) ›
          </button>
        )}
      </footer>

      {creating && <WikiCreateDialog onClose={() => setCreating(false)} />}
      {trashOpen && <WikiTrashDialog onClose={() => setTrashOpen(false)} />}
      {trashConfirmHolder}
    </div>
  );
}
