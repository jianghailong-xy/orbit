import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { WikiChatDraftView } from '@orbit/shared';
import { Button } from './ui/Button';
import { useWikiDraftSlot } from './WikiDirectory';
import { wikiChatDraftQuery, wikiPlanVersionQuery } from '../lib/queries';
import { ApiError } from '../api';
import { checkWikiChatDraft, pressWikiChatDraft, wikiChatPressDetails, wikiChatPressError } from '../lib/wikiChat';
import { wikiPlanPath } from '../lib/wikiPlan';
import { clearWikiPlanReview, useWikiPlanReview } from '../lib/wikiPlanDecisions';
import {
  wikiPlanDroppedIds,
  wikiPlanFoldLine,
  wikiPlanFoldPlace,
  wikiPlanListDiff,
  wikiPlanPreview,
  wikiPlanPreviewAnchor,
  wikiPlanPreviewBlocks,
  wikiPlanMapTicks,
  wikiPlanMapWords,
  wikiPlanPreviewChips,
  wikiPlanDirectory,
  wikiPlanDirFoldLine,
  wikiPlanTree,
  wikiPlanTreeFoldLine,
  type WikiPlanDirGroup,
  type WikiPlanDirRow,
  wikiPlanTextDiff,
  type WikiPlanPreview,
  type WikiPlanPreviewDoc,
  type WikiPlanPreviewField,
  type WikiPlanPreviewRow,
  type WikiPlanStopDecision,
} from '../lib/wikiPlanPreview';
import { formatUiNumber } from '@orbit/shared';
import { useLocale } from '../lib/locale';
import { currentLanguage, currentTranslator } from '../lib/localeState';

/**
 * A plan card's change, read the way the owner reviews it (board docs/mocks/wiki-plan-change-diff): on the card, its
 * counts and an outline of each document in its new order (②); in the wiki, Preview in wiki — the plan page with the
 * draft laid over the version it was drafted on, Next through each change, and Keep or Drop for each (③ ④).
 */

/** The preview of a card, once the version it was drafted on is read; null for a card without a draft (an older server). */
export function useWikiPlanPreview(spaceId: string, view: WikiChatDraftView | null | undefined): WikiPlanPreview | null {
  const change = view?.kind === 'plan' ? view.change : null;
  const base = useQuery(wikiPlanVersionQuery(change?.draft ? spaceId : null, change?.draft ? change.baseVersion : null));
  return useMemo(() => (change && base.data ? wikiPlanPreview(base.data, change) : null), [change, base.data]);
}

const MARK: Record<WikiPlanPreviewRow['kind'], string> = { added: '+', removed: '−', changed: '~', same: '' };

/** A document's change map: its ticks, and the same in words for its title and a screen reader. */
function ChangeMap({ doc }: { doc: WikiPlanPreviewDoc }) {
  useLocale();
  const words = wikiPlanMapWords(doc.rows);
  return (
    <span className="ticks" title={words}>
      <span aria-hidden="true" className="tk">
        {wikiPlanMapTicks(doc.rows).map((kind, i) => (
          <i key={i} className={kind} />
        ))}
      </span>
      <span className="sr-only">{words}</span>
    </span>
  );
}

const changesSections = (doc: WikiPlanPreviewDoc) => doc.rows.some((row) => row.kind !== 'same');

/** The most documents the card lists, one row each, before "+N more". */
const CARD_DOCS = 3;

/**
 * A plan card's summary (board wiki-plan-change-diff 04 ①): its counts, then — for one document — its change map, a
 * tick per section shaped by what happens to it, with its section counts; for two or more, a row each (three at most,
 * then "+N more"): number, title, "new", and its map, or a word when none of its sections changes. A document whose
 * sections all stay draws no map: "9 sections, none change". Phrasing content only, since the card draws it inside
 * the button that opens the preview.
 */
export function WikiPlanCardSummary({ preview, id }: { preview: WikiPlanPreview; id?: string }) {
  useLocale();
  const t = currentTranslator().t;
  const one = preview.docs.length === 1 ? preview.docs[0]! : null;
  const rest = preview.docs.slice(CARD_DOCS);
  return (
    <span className="wk-pv-sum" id={id}>
      <span className="wk-pv-chips">
        {wikiPlanPreviewChips(preview).map((chip) => (
          <span key={chip.text} className={`wk-pv-chip ${chip.tone}`}>
            {chip.text}
          </span>
        ))}
      </span>
      {one ? (
        changesSections(one) ? (
          <span className="wk-pv-map">
            <ChangeMap doc={one} />
            <span className="cap">
              {one.added
                ? t('wiki.previewSectionsNew', { count: String(one.sectionsAfter) })
                : t('wiki.previewSectionsWas', { count: String(one.sectionsAfter), before: String(one.sectionsBefore) })}
            </span>
          </span>
        ) : (
          <span className="wk-pv-map">
            <span className="cap">{t('wiki.previewSectionsNoneChange', { count: String(one.sectionsAfter) })}</span>
          </span>
        )
      ) : (
        <span className="wk-pv-docs">
          {preview.docs.slice(0, CARD_DOCS).map((doc) => (
            <span key={doc.slug} className="r">
              <span className="n">{doc.number}</span>
              <span className="t">
                {doc.title}
                {doc.added && <b className="new"> {t('wiki.previewNewBadge')}</b>}
              </span>
              {changesSections(doc) ? (
                <ChangeMap doc={doc} />
              ) : (
                <span className="w">{doc.fields.some((f) => f.field === 'title') ? t('wiki.previewDirRenamed') : t('wiki.previewFieldsBadge')}</span>
              )}
            </span>
          ))}
          {rest.length > 0 && (
            <span className="more">
              {t('wiki.previewMoreDocs', {
                count: String(rest.length),
                list: rest.map((doc) => `${doc.number}${doc.added ? ` ${t('wiki.previewNewBadge')}` : ''}`).join(' · '),
              })}
            </span>
          )}
        </span>
      )}
    </span>
  );
}

function rowNote(row: WikiPlanPreviewRow): string {
  const t = currentTranslator().t;
  const parts: string[] = [];
  if (row.movedFrom) parts.push(t('wiki.previewRowFrom', { from: row.movedFrom }));
  if (row.movedTo) parts.push(t('wiki.previewRowTo', { to: row.movedTo }));
  if (row.kind === 'removed' && !row.movedTo) parts.push(t('wiki.previewRowRemoved'));
  if (row.kind === 'added' && !row.movedFrom) parts.push(t('wiki.previewNewBadge'));
  if (row.was !== null && row.number !== null && row.was !== row.number) parts.push(t('wiki.previewRowWasSection', { was: String(row.was) }));
  if (row.kind === 'changed') parts.push(row.fields.join(' · '));
  return parts.join(' · ');
}

function TextRows({ before, after }: { before: string; after: string }) {
  useLocale();
  return (
    <div className="wk-pv-diff">
      {wikiPlanTextDiff(before, after).map((line, i) => (
        <div key={i} className={line.op === 'added' ? 'wk-see-ins' : line.op === 'removed' ? 'wk-see-del' : 'wk-pv-same'}>
          {line.text}
        </div>
      ))}
    </div>
  );
}

/** What a changed or added section says: its covers before and after, and its title, length and kind when they change. */
function RowDetail({ row }: { row: WikiPlanPreviewRow }) {
  useLocale();
  const t = currentTranslator().t;
  const lang = currentLanguage();
  if (row.kind === 'same') return null;
  if (row.kind !== 'changed') return <span className="cov">{row.covers}</span>;
  return (
    <span className="wk-pv-detail">
      {row.titleBefore && (
        <span className="wk-pv-was">
          {t('wiki.previewTitleWas')} <del>{row.titleBefore}</del>
        </span>
      )}
      {row.lengthBefore !== null && (
        <span className="wk-pv-was">
          {t('wiki.previewLengthChange', {
            before: formatUiNumber(row.lengthBefore, lang),
            after: formatUiNumber(row.length, lang),
          })}
        </span>
      )}
      {row.coversBefore !== null && <TextRows before={row.coversBefore} after={row.covers} />}
    </span>
  );
}

function FieldValue({ field }: { field: WikiPlanPreviewField }) {
  useLocale();
  if (Array.isArray(field.before) && Array.isArray(field.after)) {
    return (
      <div className="wk-pv-list">
        {wikiPlanListDiff(field.before, field.after).map((item, i) => (
          <span key={i} className={item.op === 'added' ? 'ins' : item.op === 'removed' ? 'del' : 'same'}>
            {item.text}
          </span>
        ))}
      </div>
    );
  }
  return <TextRows before={String(field.before)} after={String(field.after)} />;
}

function PreviewFields({ doc }: { doc: WikiPlanPreviewDoc }) {
  useLocale();
  return (
    <div className="wk-pv-fields">
      {doc.fields.map((field) => (
        <div key={field.field} className="wk-pv-field">
          <span className="l">{field.label}</span>
          <FieldValue field={field} />
        </div>
      ))}
    </div>
  );
}

/** The Apply button's words (board 04 ② a): what it applies — all of the changes, or the ones not dropped. */
export function wikiPlanApplyLabel(total: number, dropped: number, short = false): string {
  const t = currentTranslator().t;
  if (total === 0) return t('wiki.chatActionApplyRebuild');
  if (dropped === 0) return short ? t('wiki.chatActionApplyRebuild') : t('wiki.previewApplyAll', { total: String(total) });
  return t('wiki.previewApplyPartial', { kept: String(total - dropped), total: String(total) });
}

/** The bar's tally (board 04 ② b): what is still open, since a kept change and one not reviewed apply alike. */
export function wikiPlanReviewTally(total: number, decisions: ReadonlyMap<number, WikiPlanStopDecision>): string {
  const t = currentTranslator().t;
  if (total === 0) return t('wiki.previewNoChanges');
  const dropped = [...decisions.values()].filter((one) => one === 'dropped').length;
  const open = total - decisions.size;
  const rest = open > 0 ? t('wiki.previewOpenNotReviewed', { count: String(open) }) : t('wiki.previewAllReviewed');
  return dropped > 0 ? t('wiki.previewDroppedTally', { dropped: String(dropped), rest }) : rest;
}

/**
 * Preview in wiki (board wiki-plan-change-diff 04 ② ③ ④): the plan page with a card's draft laid over the version it was
 * drafted on. The Documents block, pinned at the top, says what the change does to the plan's documents and is its map;
 * the bar floating at the bottom holds the stepper, Drop and Keep for the change outlined, Apply, Discard draft and
 * Close. A Drop asks the server first whether the plan takes the change without it (`chat.presses.check`); one it refuses
 * stays undecided, with the gate's reason under it. Undecided changes are kept, so Apply works at any point. The review
 * is the card's (`useWikiPlanReview`), so the card's Apply sends the same drops. Keys: N next, P previous, Esc close.
 */
export function WikiPlanPreviewPage({ spaceId, spaceSlug, draftId }: { spaceId: string; spaceSlug: string; draftId: string }) {
  useLocale();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const read = useQuery(wikiChatDraftQuery(draftId));
  const view = read.data ?? null;
  const preview = useWikiPlanPreview(spaceId, view);
  const change = view?.kind === 'plan' ? view.change : null;
  const base = useQuery(wikiPlanVersionQuery(change?.draft ? spaceId : null, change?.draft ? change.baseVersion : null));
  const stops = preview?.stops ?? null;
  const [review, setReview] = useWikiPlanReview(draftId, stops);
  const { decisions } = review;
  const total = stops?.length ?? 0;
  const at = Math.min(review.at, Math.max(0, total - 1));
  const [refused, setRefused] = useState<{ stop: number; line: string; details: string[] } | null>(null);
  const [busy, setBusy] = useState<'drop' | 'apply' | 'discard' | null>(null);
  const [failed, setFailed] = useState<{ line: string; details: string[] } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [menu, setMenu] = useState(false);
  const slot = useWikiDraftSlot();
  const [treeHidden, setTreeHidden] = useState(readTreeHidden);
  const close = () => navigate(wikiPlanPath(spaceSlug));

  // The card says "Previewing" while this page is open; a review left with nothing decided is forgotten.
  const ready = stops !== null;
  useEffect(() => {
    if (!ready) return;
    setReview((was) => ({ ...was, open: true }));
    return () => setReview((was) => (was.decisions.size === 0 ? null : { ...was, open: false }));
  }, [ready, setReview]);

  const go = (next: number) => {
    if (total === 0) return;
    setReview((was) => ({ ...was, at: Math.max(0, Math.min(total - 1, next)) }));
    setRefused(null);
  };

  // The change outlined comes to the middle of the page.
  useEffect(() => {
    const stop = stops?.[at];
    if (!stop) return;
    document.getElementById(stop.anchor)?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
  }, [at, stops]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === 'n' || event.key === 'N') go(at + 1);
      else if (event.key === 'p' || event.key === 'P') go(at - 1);
      else if (event.key === 'Escape') close();
      else return;
      event.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  if (read.isError) return <div className="wk-empty">{currentTranslator().t('wiki.draftLoadFailed')}</div>;
  if (!view) return <div className="wk-pl-page" aria-busy />;
  if (view.kind !== 'plan' || (view.state !== 'draft' && view.state !== 'changed')) {
    return (
      <div className="wk-pl-page">
        <div className="wk-empty">
          {currentTranslator().t('wiki.previewDraftClosed')}{' '}
          <button type="button" className="lk" onClick={close}>
            {currentTranslator().t('wiki.previewBackToPlan')}
          </button>
        </div>
      </div>
    );
  }
  if (!preview || !stops) return <div className="wk-pl-page" aria-busy />;

  const set = (which: readonly number[], decision: WikiPlanStopDecision | null, then?: number) =>
    setReview((was) => {
      const next = new Map(was.decisions);
      for (const stop of which) {
        if (decision) next.set(stop, decision);
        else next.delete(stop);
      }
      return { ...was, decisions: next, at: then ?? was.at };
    });

  const keep = () => {
    setRefused(null);
    set([at], 'kept', at < total - 1 ? at + 1 : at);
  };

  // Drop the change outlined — or, from the Documents block, every change that makes a document — once the server says
  // the plan takes the change without them.
  const drop = async (which: readonly number[] = [at]) => {
    const next = new Map(decisions);
    for (const stop of which) next.set(stop, 'dropped');
    setBusy('drop');
    setRefused(null);
    try {
      await checkWikiChatDraft(view.id, wikiPlanDroppedIds(stops, next));
      set(which, 'dropped', which.length === 1 && which[0] === at && at < total - 1 ? at + 1 : at);
    } catch (error) {
      // The gate's own reason, under the change it refused (a failure to reach the server says so as a press's would).
      const line = error instanceof ApiError && error.status < 500 ? error.message.trim() : wikiChatPressError(error);
      setRefused({ stop: which[0]!, line, details: wikiChatPressDetails(error) });
    } finally {
      setBusy(null);
    }
  };

  const press = async (kind: 'apply' | 'discard') => {
    setBusy(kind);
    setFailed(null);
    setConfirming(false);
    try {
      const dropped = wikiPlanDroppedIds(stops, decisions);
      const answer = await pressWikiChatDraft(view.id, kind, kind === 'apply' && dropped.length > 0 ? { dropped } : undefined);
      qc.setQueryData(wikiChatDraftQuery(view.id).queryKey, answer.draft);
      void qc.invalidateQueries({ queryKey: ['wiki'] });
      clearWikiPlanReview(view.id);
      close();
    } catch (error) {
      setFailed({ line: wikiChatPressError(error), details: wikiChatPressDetails(error) });
    } finally {
      setBusy(null);
    }
  };

  // Discard draft goes at once with nothing decided, as the card's Discard does; after a decision it asks first.
  const discard = () => (decisions.size > 0 ? setConfirming(true) : void press('discard'));

  const dropped = [...decisions.values()].filter((one) => one === 'dropped').length;
  const kept = decisions.size - dropped;
  const decision = decisions.get(at) ?? null;
  const groups = base.data ? wikiPlanDirectory(base.data, change!, preview, new Set([...decisions].filter(([, one]) => one === 'dropped').map(([stop]) => stop))) : [];
  const treed = slot !== null && !treeHidden && groups.length > 0;
  return (
    <div className={`wk-pl-page wk-pv-page${treed ? ' treed' : ''}`}>
      {slot &&
        groups.length > 0 &&
        createPortal(
          <PreviewTree
            groups={wikiPlanTree(base.data!, change!, groups)}
            summary={wikiPlanDirSummary(groups)}
            hidden={treeHidden}
            at={at}
            decisions={decisions}
            busy={busy !== null}
            onHide={(hidden) => {
              setTreeHidden(hidden);
              writeTreeHidden(hidden);
            }}
            onGo={go}
            onDrop={(which) => void drop(which)}
            onUndo={(which) => set(which, null)}
          />,
          slot,
        )}
      <PreviewDirectory
        groups={groups}
        docs={preview.docs.length}
        baseVersion={change!.baseVersion}
        total={total}
        at={at}
        decisions={decisions}
        busy={busy !== null}
        onGo={go}
        onDrop={(which) => void drop(which)}
        onUndo={(which) => set(which, null)}
      />
      {preview.docs.map((doc) => (
        <PreviewDoc
          key={doc.slug}
          doc={doc}
          was={numberWas(groups, doc.slug)}
          at={at}
          decisions={decisions}
          refused={refused}
          onPick={go}
          onUndo={(stop) => set([stop], null)}
        />
      ))}
      {/* Floats at the bottom of the page while it scrolls; a confirm or a failure shows just above it. */}
      <div className="wk-pv-dock">
        {confirming && (
          <div className="wk-pv-confirm" role="alertdialog" aria-labelledby="wk-pv-confirm-h">
            <b id="wk-pv-confirm-h">{currentTranslator().t('wiki.previewDiscardQuestion')}</b>
            <p>
              {currentTranslator().t('wiki.previewDiscardBody', {
                total: String(total),
                kept: String(kept),
                dropped: String(dropped),
                version: String(change!.baseVersion),
              })}
            </p>
            <span className="acts">
              <Button size="small" onClick={() => setConfirming(false)}>
                {currentTranslator().t('wiki.cancel')}
              </Button>
              <Button size="small" variant="primary" danger loading={busy === 'discard'} onClick={() => void press('discard')}>
                {currentTranslator().t('wiki.previewDiscardDraft')}
              </Button>
            </span>
          </div>
        )}
        {failed && (
          <div className="wk-draft-failed" role="alert">
            {failed.line}
            {failed.details.length > 0 && (
              <ul className="wk-draft-failed-list">
                {failed.details.map((detail) => (
                  <li key={detail}>{detail}</li>
                ))}
              </ul>
            )}
          </div>
        )}
        <div className={`wk-pv-bar${menu ? ' menu' : ''}`} role="group" aria-label={currentTranslator().t('wiki.previewAriaLabel')}>
          <b className="ttl">{currentTranslator().t('wiki.previewBannerTitle')}</b>
          <span className="sub">{wikiPlanReviewTally(total, decisions)}</span>
          <span className="sp" />
          {total > 0 && (
            <>
              <span className="wk-pv-step">
                <button type="button" className="pv" disabled={at === 0} onClick={() => go(at - 1)} aria-label={currentTranslator().t('wiki.previewPrevChange')}>
                  ‹
                </button>
                <span className="at" aria-live="polite">
                  <span className="long">
                    {currentTranslator().t('wiki.previewChangeAt', { at: String(at + 1), total: String(total) })}
                  </span>
                  <span className="short">
                    <b>{at + 1}</b> / {total}
                  </span>
                </span>
                <button type="button" className="nx" disabled={at >= total - 1} onClick={() => go(at + 1)} aria-label={currentTranslator().t('wiki.previewNextChange')}>
                  ›
                </button>
              </span>
              <Button size="small" onClick={() => void drop()} loading={busy === 'drop'} disabled={busy !== null || decision === 'dropped'}>
                {currentTranslator().t('wiki.previewDrop')}
              </Button>
              <Button size="small" onClick={keep} disabled={busy !== null || decision === 'kept'}>
                {currentTranslator().t('wiki.previewKeep')}
              </Button>
              <span className="vbar" />
            </>
          )}
          <Button size="small" variant="primary" className="wk-pv-apply" onClick={() => void press('apply')} loading={busy === 'apply'} disabled={busy !== null}>
            {wikiPlanApplyLabel(total, dropped)}
          </Button>
          <Button size="small" variant="link" className="wk-pv-discard" onClick={discard} loading={busy === 'discard'} disabled={busy !== null}>
            {currentTranslator().t('wiki.previewDiscardDraft')}
          </Button>
          <button type="button" className="wk-pv-more" aria-label={currentTranslator().t('wiki.more')} aria-expanded={menu} onClick={() => setMenu((shown) => !shown)}>
            ⋯
          </button>
          <button type="button" className="wk-pv-x" aria-label={currentTranslator().t('wiki.previewClose')} onClick={close}>
            ×
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * The Documents block (board 04 ④): what the change does to the plan's documents, pinned at the top of the preview —
 * each document changed, new or filed elsewhere, where a moved one stood and the numbers that shift behind it — with each
 * document's progress, Drop document for a new one, and Undo for one dropped. Its rows are the preview's map: a row goes
 * to its document's first change not yet decided. Collapsed, it is one line of numbers, as a phone always shows it.
 */
function PreviewDirectory({
  groups,
  docs,
  baseVersion,
  total,
  at,
  decisions,
  busy,
  onGo,
  onDrop,
  onUndo,
}: {
  groups: WikiPlanDirGroup[];
  docs: number;
  baseVersion: number;
  total: number;
  at: number;
  decisions: ReadonlyMap<number, WikiPlanStopDecision>;
  busy: boolean;
  onGo: (stop: number) => void;
  onDrop: (stops: readonly number[]) => void;
  onUndo: (stops: readonly number[]) => void;
}) {
  useLocale();
  const t = currentTranslator().t;
  const [collapsed, setCollapsed] = useState(docs <= 1);
  if (groups.length === 0) return null;
  const rows = groups.flatMap((group) => group.rows.flatMap((one) => ('row' in one ? [one.row] : [])));
  const mine = rows.filter((row) => row.stops.length > 0);
  const summary = wikiPlanDirSummary(groups, t);
  const allDropped = (row: WikiPlanDirRow) => dirRowDropped(row, decisions);
  const progress = (row: WikiPlanDirRow) => {
    const decided = row.stops.filter((stop) => decisions.has(stop)).length;
    return decided === row.stops.length
      ? t('wiki.previewDirProgressDone', { decided: String(decided), total: String(row.stops.length) })
      : t('wiki.previewDirProgressOpen', { decided: String(decided), total: String(row.stops.length) });
  };
  const first = (row: WikiPlanDirRow) => dirRowNext(row, decisions);
  return (
    <div className={`wk-pv-dir${collapsed ? ' collapsed' : ''}`}>
      <div className="hd">
        <b>{t('wiki.planGateDocCount')}</b>
        <span className="sub">
          {t('wiki.previewDirMeta', { summary, version: String(baseVersion), decided: String(decisions.size), total: String(total) })}
        </span>
        <span className="sp" />
        <button type="button" className="lk" aria-expanded={!collapsed} onClick={() => setCollapsed((was) => !was)}>
          {collapsed ? t('wiki.previewExpand') : t('wiki.previewCollapse')}
        </button>
      </div>
      <div className="line" aria-hidden={!collapsed}>
        {mine.map((row, i) => (
          <span key={row.slug}>
            {i > 0 && ' · '}
            <button type="button" className={`lk ${row.kind}${row.stops.includes(at) ? ' cur' : ''}${allDropped(row) ? ' dropped' : ''}`} onClick={() => onGo(first(row))}>
              {row.number}
              {mine.length === 1 && ` ${row.title}`}
              {row.kind === 'added' && ` ${t('wiki.previewNewBadge')}`}
              {row.stops.every((stop) => decisions.has(stop)) && !allDropped(row) && ' ✓'}
            </button>
          </span>
        ))}
      </div>
      <div className="groups">
        {groups.map((group) => (
          <div key={group.key} className="grp">
            <div className={`ch${group.opens ? ' opens' : ''}`}>
              {group.opens && '+ '}
              {group.title}
              {group.opens && <span className="wk-pv-chip add">{t('wiki.previewNewCategory')}</span>}
            </div>
            {group.rows.map((one, i) =>
              'fold' in one ? (
                <div key={`f${i}`} className="wk-pv-dr fold">
                  <span className="m" />
                  <span className="t">{wikiPlanDirFoldLine(one.fold)}</span>
                </div>
              ) : (
                <div
                  key={`${one.row.kind}${one.row.slug}`}
                  className={`wk-pv-dr ${one.row.kind}${one.row.stops.includes(at) ? ' cur' : ''}${allDropped(one.row) ? ' dropped' : ''}`}
                  onClick={one.row.stops.length > 0 ? () => onGo(first(one.row)) : undefined}
                >
                  <span className="m">{DIR_MARK[one.row.kind]}</span>
                  <span className="n">{one.row.number}</span>
                  <span className="t">
                    {one.row.title}
                    {one.row.titleBefore && <del className="was">{one.row.titleBefore}</del>}
                  </span>
                  <span className="note">{one.row.note}</span>
                  <span className="pg">
                    {allDropped(one.row) ? (
                      <span className="wk-pv-tag dropped">{t('wiki.previewDropped')}</span>
                    ) : one.row.stops.length > 0 ? (
                      progress(one.row)
                    ) : null}
                  </span>
                  <span className="act">
                    {allDropped(one.row) ? (
                      <button type="button" className="lk" onClick={(event) => (event.stopPropagation(), onUndo(one.row.stops))}>
                        {t('wiki.settledUndo')}
                      </button>
                    ) : one.row.kind === 'added' ? (
                      <Button size="small" disabled={busy} onClick={(event) => (event.stopPropagation(), onDrop(one.row.stops))}>
                        {t('wiki.previewDropDocument')}
                      </Button>
                    ) : null}
                  </span>
                </div>
              ),
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

const DIR_MARK: Record<WikiPlanDirRow['kind'], string> = { changed: '~', added: '+', moved: '→', ghost: '', shifted: '', same: '' };

/** "3 change, 2 new, 1 new category": what the change does to the plan's documents, counted. */
function wikiPlanDirSummary(
  groups: readonly WikiPlanDirGroup[],
  t: ReturnType<typeof currentTranslator>['t'] = currentTranslator().t,
): string {
  const rows = groups.flatMap((group) => group.rows.flatMap((one) => ('row' in one ? [one.row] : [])));
  const changed = rows.filter((row) => row.kind === 'changed' || row.kind === 'moved').length;
  const added = rows.filter((row) => row.kind === 'added').length;
  const opens = groups.filter((group) => group.opens).length;
  return [
    changed > 0 ? t('wiki.previewDirChangeCount', { count: String(changed) }) : null,
    added > 0 ? t('wiki.previewDirNewCount', { count: String(added) }) : null,
    opens > 0 ? t('wiki.previewDirNewCategoryCount', { count: opens }) : null,
  ].filter(Boolean).join(', ');
}

type Decisions = ReadonlyMap<number, WikiPlanStopDecision>;
const dirRowDropped = (row: WikiPlanDirRow, decisions: Decisions) => row.stops.length > 0 && row.stops.every((stop) => decisions.get(stop) === 'dropped');
/** Where a row goes: its first change not yet decided, else its first. */
const dirRowNext = (row: WikiPlanDirRow, decisions: Decisions) => row.stops.find((stop) => !decisions.has(stop)) ?? row.stops[0]!;

// Hide on the draft directory stays, in this browser, until Show.
const TREE_HIDDEN_KEY = 'orbit.wikiDraftDirectoryHidden';
function readTreeHidden(): boolean {
  try {
    return localStorage.getItem(TREE_HIDDEN_KEY) === '1';
  } catch {
    return false;
  }
}
function writeTreeHidden(hidden: boolean): void {
  try {
    if (hidden) localStorage.setItem(TREE_HIDDEN_KEY, '1');
    else localStorage.removeItem(TREE_HIDDEN_KEY);
  } catch {
    // Without storage it holds while the preview is open.
  }
}

/**
 * The draft directory (board 04 ⑤): the wiki's own directory column while a preview is open, listing the plan as the
 * change leaves it. It has the Documents block's rows and actions, shorter, so where the column shows, the block is only
 * its heading; Hide brings back the wiki's directory and the block.
 */
function PreviewTree({
  groups,
  summary,
  hidden,
  at,
  decisions,
  busy,
  onHide,
  onGo,
  onDrop,
  onUndo,
}: {
  groups: WikiPlanDirGroup[];
  summary: string;
  hidden: boolean;
  at: number;
  decisions: Decisions;
  busy: boolean;
  onHide: (hidden: boolean) => void;
  onGo: (stop: number) => void;
  onDrop: (stops: readonly number[]) => void;
  onUndo: (stops: readonly number[]) => void;
}) {
  useLocale();
  const t = currentTranslator().t;
  const word = (row: WikiPlanDirRow): string => {
    if (row.stops.length === 0) return row.note;
    const decided = row.stops.filter((stop) => decisions.has(stop)).length;
    if (decided === row.stops.length) return '✓';
    if (decided === 0 && row.kind === 'added') return t('wiki.previewNewBadge');
    if (decided === 0 && row.kind === 'moved') return t('wiki.previewTreeFrom', { was: row.was ?? '' });
    return t('wiki.previewTreeProgress', { decided: String(decided), total: String(row.stops.length) });
  };
  return (
    <>
      <div className="wk-pv-strip">
        <b>{t('wiki.previewDraftDirectory')}</b>
        <span className="sub">{hidden ? t('wiki.previewHidden') : summary}</span>
        <button type="button" className="lk" onClick={() => onHide(!hidden)}>
          {hidden ? t('wiki.previewShow') : t('wiki.previewHide')}
        </button>
      </div>
      {!hidden && (
        <div className="wk-pv-tree">
          {groups.map((group) => (
            <div key={group.key}>
              <div className={`wk-toc-cat${group.opens ? ' opens' : ''}`}>
                {group.opens && '+ '}
                {group.title}
                {group.opens && <span className="wk-pv-chip add">{t('wiki.previewNewCategory')}</span>}
              </div>
              {group.rows.map((one, i) => {
                if ('fold' in one) return <div key={`f${i}`} className="wk-pv-tr fold">{wikiPlanTreeFoldLine(one.fold)}</div>;
                const { row } = one;
                const gone = dirRowDropped(row, decisions);
                const cur = row.stops.includes(at);
                const label = (
                  <>
                    <span className="m">{DIR_MARK[row.kind]}</span>
                    <span className="n">{row.number}</span>
                    <span className="t" title={row.title}>
                      {row.title}
                      {row.titleBefore && <del className="was">{row.titleBefore}</del>}
                    </span>
                  </>
                );
                return (
                  <div key={`${row.kind}${row.slug}`} className={`wk-pv-tr ${row.kind}${cur ? ' cur' : ''}${gone ? ' dropped' : ''}`}>
                    {row.stops.length > 0 ? (
                      <button type="button" className="go" aria-current={cur || undefined} onClick={() => onGo(dirRowNext(row, decisions))}>
                        {label}
                      </button>
                    ) : (
                      <span className="go">{label}</span>
                    )}
                    <span className="w">{gone ? t('wiki.previewTreeDropped') : word(row)}</span>
                    {gone ? (
                      <button type="button" className="lk" onClick={() => onUndo(row.stops)}>
                        {t('wiki.settledUndo')}
                      </button>
                    ) : row.kind === 'added' ? (
                      <button
                        type="button"
                        className="lk drop"
                        aria-label={t('wiki.previewDropDocAria', { number: row.number, title: row.title })}
                        disabled={busy}
                        onClick={() => onDrop(row.stops)}
                      >
                        {t('wiki.previewDrop')}
                      </button>
                    ) : null}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      )}
    </>
  );
}

/** The number a document had, where the change gives it another. */
function numberWas(groups: readonly WikiPlanDirGroup[], slug: string): string | null {
  const rows = groups.flatMap((group) => group.rows.flatMap((one) => ('row' in one ? [one.row] : [])));
  return rows.find((row) => row.slug === slug && row.kind !== 'ghost')?.was ?? null;
}

function PreviewDoc({
  doc,
  was,
  at,
  decisions,
  refused,
  onPick,
  onUndo,
}: {
  doc: WikiPlanPreviewDoc;
  was: string | null;
  at: number;
  decisions: ReadonlyMap<number, WikiPlanStopDecision>;
  refused: { stop: number; line: string; details: string[] } | null;
  onPick: (stop: number) => void;
  onUndo: (stop: number) => void;
}) {
  useLocale();
  const t = currentTranslator().t;
  const lang = currentLanguage();
  const stateOf = (stop: number | null) => {
    if (stop === null) return '';
    const decision = decisions.get(stop);
    return `${stop === at ? ' cur' : ''}${decision ? ` ${decision}` : ''}`;
  };
  // A change's decision at full contrast (board 04 ③): Kept, Dropped with Undo, or Not reviewed.
  const tag = (stop: number | null) => {
    if (stop === null) return null;
    const decision = decisions.get(stop);
    if (decision === 'kept') return <span className="wk-pv-tag kept">{t('wiki.previewKept')}</span>;
    if (decision === 'dropped') {
      return (
        <span className="dec">
          <span className="wk-pv-tag dropped">{t('wiki.previewDropped')}</span>
          <button type="button" className="lk" onClick={(event) => (event.stopPropagation(), onUndo(stop))}>
            {t('wiki.settledUndo')}
          </button>
        </span>
      );
    }
    return <span className="wk-pv-tag open">{t('wiki.previewNotReviewed')}</span>;
  };
  const gate = (stop: number | null) =>
    refused && stop === refused.stop ? (
      <div className="wk-pv-gate" role="alert">
        <b>{t('wiki.previewCantDrop')}</b> {refused.line}
        {refused.details.length > 0 && (
          <ul>
            {refused.details.map((detail) => (
              <li key={detail}>{detail}</li>
            ))}
          </ul>
        )}
      </div>
    ) : null;
  return (
    <div className="wk-pv-doc">
      <div className="dh">
        <span className="no">{doc.number}</span>
        <span className="tt">{doc.title}</span>
        <span className={`wk-pv-chip ${doc.added ? 'add' : 'chg'}`}>{doc.added ? t('wiki.previewNewBadge') : t('wiki.previewChangedBadge')}</span>
        <span className="sp" />
        <span className="ct">
          {was && `${t('wiki.previewDirWas', { was })} · `}
          {doc.added
            ? t('wiki.previewDocSectionsCount', { after: String(doc.sectionsAfter) })
            : t('wiki.previewDocSectionsWas', { after: String(doc.sectionsAfter), before: String(doc.sectionsBefore) })}
        </span>
      </div>
      {doc.fields.length > 0 && (
        <div
          id={wikiPlanPreviewAnchor(doc.slug, 'fields')}
          className={`wk-pv-fieldbox${stateOf(doc.fieldsStop)}`}
          onClick={() => doc.fieldsStop !== null && onPick(doc.fieldsStop)}
        >
          <div className="fh">
            <span>{t('wiki.previewDocumentFields')}</span>
            {tag(doc.fieldsStop)}
          </div>
          <PreviewFields doc={doc} />
          {gate(doc.fieldsStop)}
        </div>
      )}
      <div className="wk-pv-secs">
        <div className="h">
          {t('wiki.planSections')} <span className="c">{t('wiki.previewNewOrder')}</span>
        </div>
        {wikiPlanPreviewBlocks(doc.rows).map((block, i) =>
          'fold' in block ? (
            <div key={`f${i}`} className="wk-pv-sec fold">
              <span className="m" />
              <span className="n">{wikiPlanFoldPlace(block.fold).slice(1)}</span>
              <span className="t">
                {block.fold.map((row) => row.title).join(' · ')} — {wikiPlanFoldLine(block.fold)}
              </span>
            </div>
          ) : (
            <div
              key={`${block.row.kind}${block.row.key}`}
              id={wikiPlanPreviewAnchor(doc.slug, block.row.key + (block.row.kind === 'removed' ? '-was' : ''))}
              className={`wk-pv-sec ${block.row.kind}${block.row.movedFrom || block.row.movedTo ? ' moved' : ''}${stateOf(block.row.stop)}`}
              onClick={() => block.row.stop !== null && onPick(block.row.stop)}
            >
              <span className="m">{block.row.movedFrom || block.row.movedTo ? '→' : MARK[block.row.kind]}</span>
              <span className="n">{block.row.number ?? block.row.was}</span>
              <span className="t">
                {block.row.title}
                {block.row.kind === 'changed' && <span className="chg-t">{block.row.fields.join(' · ')}</span>}
                {block.row.kind !== 'changed' && <span className="cov">{block.row.covers}</span>}
              </span>
              <span className="ty">{block.row.sectionKind}</span>
              <span className="len">{formatUiNumber(block.row.length, lang)}</span>
              <span className="was">{rowNote(block.row).replace(/ · (title|kind|covers|length|sources).*$/u, '')}</span>
              {tag(block.row.stop) ?? <span />}
              {block.row.kind === 'changed' && (
                <div className="body">
                  <RowDetail row={block.row} />
                </div>
              )}
              {gate(block.row.stop)}
            </div>
          ),
        )}
      </div>
    </div>
  );
}

/** The strip above the chat's composer (board ③, from the reference's Edited list): its plan drafts not yet decided. */
export function WikiPlanDraftsWaiting({ cards, onReview }: { cards: readonly WikiChatDraftView[] | null; onReview: (draftId: string) => void }) {
  useLocale();
  const t = currentTranslator().t;
  const waiting = (cards ?? []).filter((card) => card.kind === 'plan' && card.state === 'draft' && card.change?.draft);
  if (waiting.length === 0) return null;
  return (
    <div className="wk-pv-waiting" role="status">
      {waiting.map((card) => (
        <div key={card.id} className="row">
          <span className="dot" />
          <span className="t">
            <b>{t('wiki.previewPlanDraftWaiting')}</b> · {card.change!.docs.map((doc) => `${doc.number} ${doc.title}`).join(' · ')}
          </span>
          <button type="button" className="lk" onClick={() => onReview(card.id)}>
            {t('wiki.reviewTitle')}
          </button>
        </div>
      ))}
    </div>
  );
}
