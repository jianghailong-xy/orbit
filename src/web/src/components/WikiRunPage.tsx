import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { CloseOutlined, DownOutlined, MessageOutlined, RollbackOutlined, SyncOutlined } from '@ant-design/icons';
import type { WikiRejectReason } from '@orbit/shared';
import { relTime } from './Transcript';
import { WikiDot, WikiTrustBadge } from './WikiMarks';
import { Button } from './ui/Button';
import { useConfirm } from './ui/ConfirmDialog';
import { Menu } from './ui/Menu';
import { wikiChangesetQuery } from '../lib/queries';
import {
  wikiRejectMenu,
  wikiEntryPath,
  wikiShowMore,
  type WikiEntry,
} from '../lib/wiki';
import {
  wikiOriginWord,
  wikiAppliedChanges,
  wikiEntryAnswerable,
  wikiRevertBody,
  wikiRunCounts,
  wikiRunKicker,
  wikiRunPath,
  wikiRunSummary,
  wikiRunWhen,
  type WikiRunRow,
  type WikiRunSummary,
  type WikiSettledRow,
} from '../lib/wikiReviewMode';
import { useToast } from '../lib/toast';
import { rejectWikiEntry, revertWikiChangeset, useWikiWrite } from '../lib/wikiWrites';
import { useLocale } from '../lib/locale';
import { currentTranslator } from '../lib/localeState';

/**
 * One run (mock 17 ⑧, 18 ④): what a maintenance run, an import or a session's proposal applied at
 * once, as a drawer over the Wiki home — who it was and when, Revert run… and the session behind it,
 * what it counted, and its entries grouped Added / Amended / Reinforced.
 *
 * READ BY ITS OWN ID (`GET /api/wiki/changesets/:id`), whether or not anything of it still waits in
 * Review: the read carries the entries its ops name, what it did counted, and whether Revert run…
 * would take anything back — which the server works out by the revert's own rules.
 */
export function WikiRunDrawer({
  spaceSlug,
  changesetId,
  onClose,
}: {
  spaceSlug: string;
  changesetId: string;
  onClose: () => void;
}) {
  useLocale();
  const read = useQuery(wikiChangesetQuery(changesetId));
  const changeset = read.data ?? null;
  const byId = useMemo(() => new Map((changeset?.entries ?? []).map((entry) => [entry.id, entry])), [changeset]);
  const summary = useMemo(() => (changeset ? wikiRunSummary(changeset) : null), [changeset]);
  const navigate = useNavigate();
  const [revert, revertConfirmation] = useRevertRun(spaceSlug);

  if (!changeset || !summary) {
    return (
      <aside className="wk-drawer" aria-label={currentTranslator().t('wiki.viewRun')} aria-busy={read.isPending}>
        <div className="tdp-head">
          <div className="tdp-head-main" />
          <Button variant="text" icon={<CloseOutlined />} onClick={onClose} aria-label={currentTranslator().t('wiki.close')} />
        </div>
      </aside>
    );
  }

  return (
    <aside className="wk-drawer wk-run" aria-label={wikiAppliedChanges(summary.applied)}>
      <div className="tdp-head">
        <div className="tdp-head-main">
          <div className="wk-dkind">
            <SyncOutlined />
            {wikiRunKicker(changeset.origin)}
          </div>
          <div className="tdp-title">{wikiAppliedChanges(summary.applied)}</div>
          <div className="wk-run-meta">{wikiRunWhen(changeset.createdAt)}</div>
        </div>
        <Button variant="text" icon={<CloseOutlined />} onClick={onClose} aria-label={currentTranslator().t('wiki.close')} />
      </div>
      <div className="wk-run-actions">
        <Button
          danger
          icon={<RollbackOutlined />}
          disabled={!summary.revertible}
          onClick={() => revert(changeset.id, summary)}
        >
          {currentTranslator().t('wiki.revertRun')}
        </Button>
        {changeset.sessionId && (
          <Button
            icon={<MessageOutlined />}
            onClick={() => navigate(`/sessions/${encodeURIComponent(changeset.sessionId!)}`)}
          >
            {currentTranslator().t('wiki.openSession')}
          </Button>
        )}
      </div>
      {/* A run that only settled challenges has none of these counts: no empty strip. */}
      {wikiRunCounts(summary).length > 0 && (
        <div className="wk-run-counts">
          {wikiRunCounts(summary).map((part) => (
            <span key={part}>{part}</span>
          ))}
        </div>
      )}
      <RunGroup title={currentTranslator().t('wiki.runAdded')} rows={summary.added} spaceSlug={spaceSlug} entries={byId} />
      <RunGroup title={currentTranslator().t('wiki.runAmended')} rows={summary.amended} spaceSlug={spaceSlug} entries={byId} />
      <RunGroup title={currentTranslator().t('wiki.runReinforced')} rows={summary.reinforced} spaceSlug={spaceSlug} entries={byId} />
      <SettledGroup rows={summary.settled} changesetId={changeset.id} spaceSlug={spaceSlug} />
      {revertConfirmation}
    </aside>
  );
}

/** How many rows a group shows before `Show N more`. */
const RUN_GROUP_SHOWN = 4;

/** One of the run's three groups: its title and count, and a row per entry. Empty groups are left out. */
function RunGroup({
  title,
  rows,
  spaceSlug,
  entries,
}: {
  title: string;
  rows: WikiRunRow[];
  spaceSlug: string;
  entries: ReadonlyMap<string, WikiEntry>;
}) {
  useLocale();
  const [all, setAll] = useState(false);
  if (rows.length === 0) return null;
  const shown = all ? rows : rows.slice(0, RUN_GROUP_SHOWN);
  return (
    <section className="tdp-section">
      <div className="tdp-section-title">
        {title}
        <span className="c">{rows.length}</span>
      </div>
      <div className="wk-run-rows">
        {shown.map((row) => (
          <RunRow key={row.op.id} row={row} spaceSlug={spaceSlug} entry={row.entryId ? entries.get(row.entryId) : undefined} />
        ))}
      </div>
      {rows.length > RUN_GROUP_SHOWN && (
        <button type="button" className="wk-more" onClick={() => setAll(!all)}>
          {all ? currentTranslator().t('wiki.showLess') : wikiShowMore(rows.length - RUN_GROUP_SHOWN)}
        </button>
      )}
    </section>
  );
}

/**
 * What the run settled about challenged entries, the owner's own among them: each with what was done and why, what it
 * said or pointed at before, and Undo while the server says it can be undone alone — Undone once it was.
 */
function SettledGroup({ rows, changesetId, spaceSlug }: { rows: WikiSettledRow[]; changesetId: string; spaceSlug: string }) {
  useLocale();
  const toast = useToast();
  const write = useWikiWrite((opId: string) => revertWikiChangeset(changesetId, opId));
  if (rows.length === 0) return null;
  const undo = async (row: WikiSettledRow) => {
    try {
      await write.mutateAsync(row.op.id);
      toast.success(currentTranslator().t('wiki.settledUndone'), row.title);
    } catch (error) {
      toast.error(currentTranslator().t('wiki.settledUndo'), error instanceof Error ? error.message : undefined);
    }
  };
  return (
    <section className="tdp-section">
      <div className="tdp-section-title">
        {currentTranslator().t('wiki.runSettled')}
        <span className="c">{rows.length}</span>
      </div>
      <div className="wk-run-rows">
        {rows.map((row) => (
          <div className="wk-run-row wk-run-settled" key={row.op.id}>
            <div className="main">
              <div className="t">
                {row.entryId ? <Link to={wikiEntryPath(spaceSlug, row.entryId)}>{row.title}</Link> : row.title}
              </div>
              <div className="d"><b>{row.did}</b>{row.reason && <> · {row.reason}</>}</div>
              {row.before.map((line, i) => (
                <div className="d wk-run-before" key={i}><b>{currentTranslator().t('wiki.settledBefore')}</b> · {line}</div>
              ))}
            </div>
            {row.trust && <WikiTrustBadge trust={row.trust} />}
            {row.undoable && (
              <button type="button" className="wk-run-undo" disabled={write.isPending} onClick={() => void undo(row)}>
                {currentTranslator().t('wiki.settledUndo')}
              </button>
            )}
            {row.undone && <span className="wk-run-undone">{currentTranslator().t('wiki.settledUndone')}</span>}
          </div>
        ))}
      </div>
    </section>
  );
}

/** One entry of the run: its title and one line, its mark — and, on a pointer, Reject on hover. */
function RunRow({ row, spaceSlug, entry }: { row: WikiRunRow; spaceSlug: string; entry: WikiEntry | undefined }) {
  useLocale();
  const reject = useRejectEntry();
  const answerable = entry ? wikiEntryAnswerable(entry) : false;
  return (
    <div className="wk-run-row">
      <div className="main">
        <div className="t">
          {row.entryId ? <Link to={wikiEntryPath(spaceSlug, row.entryId)}>{row.title}</Link> : row.title}
        </div>
        {row.summary && <div className="d">{row.summary}</div>}
      </div>
      {row.trust && <WikiTrustBadge trust={row.trust} />}
      {answerable && row.entryId && (
        <WikiRejectMenu onReject={(reason) => reject(row.entryId!, reason)}>
          <button type="button" className="wk-run-reject">
            {currentTranslator().t('wiki.reviewReject')}
          </button>
        </WikiRejectMenu>
      )}
    </div>
  );
}

/**
 * Reject's reason menu: the four reasons Review's cards offer, and under them where the reason goes.
 * An entry has no session to send it back to, so it goes on the record.
 */
export function WikiRejectMenu({
  onReject,
  children,
}: {
  onReject: (reason: WikiRejectReason) => void;
  children: React.ReactElement;
}) {
  useLocale();
  return (
    <Menu
      items={[
        ...wikiRejectMenu().map(({ reason, label }) => ({ key: reason, label, onSelect: () => onReject(reason) })),
        { type: 'separator', key: 'divider' },
        { key: 'foot', label: <span className="wk-menu-foot">{currentTranslator().t('wiki.rejectOnRecord')}</span>, disabled: true },
      ]}
      trigger={children}
    />
  );
}

/** Reject an entry a review mode applied, with a reason, and say what happened. */
export function useRejectEntry() {
  const write = useWikiWrite((body: { entryId: string; reason: WikiRejectReason }) =>
    rejectWikiEntry(body.entryId, body.reason),
  );
  const toast = useToast();
  return async (entryId: string, reason: WikiRejectReason) => {
    try {
      await write.mutateAsync({ entryId, reason });
      toast.success(currentTranslator().t('wiki.rejected'));
    } catch (error) {
      toast.error(currentTranslator().t('wiki.entryRejectFailed'), error instanceof Error ? error.message : undefined);
    }
  };
}

/**
 * Revert run…: the confirm that says what will happen — the server's own count of what the revert
 * undoes — then the revert, and back to the space the run was opened from. The confirmation is the
 * second value, rendered where the hook is used.
 */
export function useRevertRun(spaceSlug: string) {
  const [confirm, confirmation] = useConfirm();
  const toast = useToast();
  const navigate = useNavigate();
  const write = useWikiWrite((changesetId: string) => revertWikiChangeset(changesetId));
  const revert = (
    changesetId: string,
    summary: Pick<WikiRunSummary, 'revertAdds' | 'revertAmends' | 'revertRetires' | 'revertSupersedes'>,
  ) => {
    void confirm({
      title: currentTranslator().t('wiki.revertTitle'),
      description: (
        <div className="wk-revert-body">
          <p>{wikiRevertBody(summary)}</p>
          <p>{currentTranslator().t('wiki.revertKeeps')}</p>
        </div>
      ),
      confirmText: currentTranslator().t('wiki.revertRunConfirm'),
      danger: true,
      cancelText: currentTranslator().t('wiki.cancel'),
      onConfirm: async () => {
        try {
          await write.mutateAsync(changesetId);
          toast.success(currentTranslator().t('wiki.reverted'));
          navigate(`/wiki/${spaceSlug}`);
        } catch (error) {
          toast.error(currentTranslator().t('wiki.runRevertFailed'), error instanceof Error ? error.message : undefined);
        }
      },
    });
  };
  return [revert, confirmation] as const;
}

/**
 * A run in Recently changed: who it was, then what it applied and with which marks, then — with a
 * pointer — View run and Revert run… under it. On a phone the row itself is the way in (mock 12 ②).
 *
 * The row names the run by the changeset its items came in and reads it by that id, the read its page
 * shares; until the read answers, the title counts the changes the feed holds of it.
 */
export function WikiRunTimelineRow({
  changesetId,
  origin,
  at,
  changes,
  spaceSlug,
  fresh,
}: {
  changesetId: string;
  origin: string;
  at: string;
  /** How many of the run's changes the feed holds, for the title before the run's read answers. */
  changes: number;
  spaceSlug: string;
  /** Activity's: blue when the run came after the reader last looked, grey when before. */
  fresh?: boolean;
}) {
  const read = useQuery(wikiChangesetQuery(changesetId));
  const summary = useMemo(() => (read.data ? wikiRunSummary(read.data) : null), [read.data]);
  const [revert, revertConfirmation] = useRevertRun(spaceSlug);
  const counts = summary ? wikiRunCounts(summary) : [];
  return (
    <li className="wk-tl-run">
      <WikiDot tone={fresh === undefined ? 'green' : fresh ? 'blue' : 'muted'} />
      <div>
        <div className="wk-tl-h">
          <b>{wikiOriginWord(origin)}</b>
          <span className="when">{relTime(at)}</span>
        </div>
        <div className="wk-tl-t">
          <Link to={wikiRunPath(spaceSlug, changesetId)}>{wikiAppliedChanges(summary?.applied ?? changes)}</Link>
        </div>
        {counts.length > 0 && <div className="wk-tl-n">{counts.join(' · ')}</div>}
        <div className="wk-tl-acts">
          <Link to={wikiRunPath(spaceSlug, changesetId)}>{currentTranslator().t('wiki.viewRun')}</Link>
          {summary?.revertible && (
            <button type="button" className="danger" onClick={() => revert(changesetId, summary)}>
              {currentTranslator().t('wiki.revertRun')}
            </button>
          )}
        </div>
      </div>
      {revertConfirmation}
    </li>
  );
}

/** A reject button that opens the reason menu — the drawer's and the run rows' one control. */
export function WikiRejectButton({ onReject, size }: { onReject: (reason: WikiRejectReason) => void; size?: 'small' }) {
  useLocale();
  return (
    <WikiRejectMenu onReject={onReject}>
      <Button className="wk-reject-btn" danger size={size} icon={<DownOutlined />} iconPlacement="end">
        {currentTranslator().t('wiki.reviewReject')}
      </Button>
    </WikiRejectMenu>
  );
}
