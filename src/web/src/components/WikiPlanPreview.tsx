import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { WikiChatDraftView } from '@orbit/shared';
import { Button } from './ui/Button';
import { wikiChatDraftQuery, wikiPlanVersionQuery } from '../lib/queries';
import { ApiError } from '../api';
import { checkWikiChatDraft, pressWikiChatDraft, wikiChatPressDetails, wikiChatPressError } from '../lib/wikiChat';
import { wikiPlanPath } from '../lib/wikiPlan';
import {
  wikiPlanDroppedIds,
  wikiPlanFoldLine,
  wikiPlanFoldPlace,
  wikiPlanListDiff,
  wikiPlanPreview,
  wikiPlanPreviewAnchor,
  wikiPlanPreviewBlocks,
  wikiPlanPreviewChips,
  wikiPlanTally,
  wikiPlanTextDiff,
  type WikiPlanPreview,
  type WikiPlanPreviewDoc,
  type WikiPlanPreviewField,
  type WikiPlanPreviewRow,
  type WikiPlanStopDecision,
} from '../lib/wikiPlanPreview';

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

/** The card's counts and outline (board ②): every document's sections in their new order, kept runs folded. */
export function WikiPlanOutline({ preview, expanded }: { preview: WikiPlanPreview; expanded: boolean }) {
  return (
    <div className="wk-pv-card">
      <div className="wk-pv-chips">
        {wikiPlanPreviewChips(preview.counts).map((chip) => (
          <span key={chip.text} className={`wk-pv-chip ${chip.tone}`}>
            {chip.text}
          </span>
        ))}
      </div>
      {preview.docs.map((doc) => (
        <div key={doc.slug} className="wk-pv-mini">
          {preview.docs.length > 1 && (
            <div className="wk-pv-mini-h">
              {doc.number} {doc.title}
            </div>
          )}
          {expanded && doc.fields.length > 0 && <PreviewFields doc={doc} />}
          {wikiPlanPreviewBlocks(doc.rows).map((block, i) =>
            'fold' in block ? (
              <div key={`f${i}`} className="r fold">
                <span className="m" />
                <span className="n">{wikiPlanFoldPlace(block.fold)}</span>
                <span className="t">{wikiPlanFoldLine(block.fold)}</span>
                <span className="w" />
              </div>
            ) : (
              <div key={`${block.row.kind}${block.row.key}`} className={`r ${block.row.kind}`}>
                <span className="m">{MARK[block.row.kind]}</span>
                <span className="n">§{block.row.number ?? block.row.was}</span>
                <span className="t">
                  {block.row.title}
                  {expanded && <RowDetail row={block.row} />}
                </span>
                <span className="w">{rowNote(block.row)}</span>
              </div>
            ),
          )}
        </div>
      ))}
    </div>
  );
}

function rowNote(row: WikiPlanPreviewRow): string {
  const parts: string[] = [];
  if (row.movedFrom) parts.push(`from ${row.movedFrom}`);
  if (row.movedTo) parts.push(`to ${row.movedTo}`);
  if (row.kind === 'removed' && !row.movedTo) parts.push('removed');
  if (row.kind === 'added' && !row.movedFrom) parts.push('new');
  if (row.was !== null && row.number !== null && row.was !== row.number) parts.push(`was §${row.was}`);
  if (row.kind === 'changed') parts.push(row.fields.join(' · '));
  return parts.join(' · ');
}

function TextRows({ before, after }: { before: string; after: string }) {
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
  if (row.kind === 'same') return null;
  if (row.kind !== 'changed') return <span className="cov">{row.covers}</span>;
  return (
    <span className="wk-pv-detail">
      {row.titleBefore && (
        <span className="wk-pv-was">
          Title was <del>{row.titleBefore}</del>
        </span>
      )}
      {row.lengthBefore !== null && (
        <span className="wk-pv-was">
          Length {row.lengthBefore.toLocaleString('en-US')} → {row.length.toLocaleString('en-US')}
        </span>
      )}
      {row.coversBefore !== null && <TextRows before={row.coversBefore} after={row.covers} />}
    </span>
  );
}

function FieldValue({ field }: { field: WikiPlanPreviewField }) {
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

/**
 * Preview in wiki (board ③ ④): the plan page with a card's draft laid over the version it was drafted on. One bar holds
 * the stepper, Keep and Drop for the change outlined, Discard and Apply. A Drop asks the server first whether the plan
 * takes the change without it (`chat.presses.check`); one it refuses stays undecided, with the gate's reason under it.
 * Undecided changes are kept, so Apply works at any point. Keys: N next, P previous, Esc close.
 */
export function WikiPlanPreviewPage({ spaceId, spaceSlug, draftId }: { spaceId: string; spaceSlug: string; draftId: string }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const read = useQuery(wikiChatDraftQuery(draftId));
  const view = read.data ?? null;
  const preview = useWikiPlanPreview(spaceId, view);
  const [at, setAt] = useState(0);
  const [decisions, setDecisions] = useState<Map<number, WikiPlanStopDecision>>(new Map());
  const [refused, setRefused] = useState<{ stop: number; line: string; details: string[] } | null>(null);
  const [busy, setBusy] = useState<'drop' | 'apply' | 'discard' | null>(null);
  const [failed, setFailed] = useState<{ line: string; details: string[] } | null>(null);
  const stops = preview?.stops ?? [];
  const total = stops.length;
  const close = () => navigate(wikiPlanPath(spaceSlug));

  const go = (next: number) => {
    if (total === 0) return;
    const to = Math.max(0, Math.min(total - 1, next));
    setAt(to);
    setRefused(null);
  };

  // The change outlined comes to the middle of the page.
  useEffect(() => {
    const stop = stops[at];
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

  if (read.isError) return <div className="wk-empty">This draft couldn’t be loaded. Check the connection, then try again.</div>;
  if (!view) return <div className="wk-pl-page" aria-busy />;
  if (view.kind !== 'plan' || (view.state !== 'draft' && view.state !== 'changed')) {
    return (
      <div className="wk-pl-page">
        <div className="wk-empty">
          This chat draft is no longer open, so there is nothing to preview.{' '}
          <button type="button" className="lk" onClick={close}>
            Back to the plan
          </button>
        </div>
      </div>
    );
  }
  if (!preview) return <div className="wk-pl-page" aria-busy />;

  const decide = (decision: WikiPlanStopDecision) => {
    setDecisions((was) => new Map(was).set(at, decision));
    setRefused(null);
    if (at < total - 1) setAt(at + 1);
  };

  const drop = async () => {
    const next = new Map(decisions).set(at, 'dropped' as const);
    setBusy('drop');
    try {
      await checkWikiChatDraft(view.id, wikiPlanDroppedIds(stops, next));
      decide('dropped');
    } catch (error) {
      // The gate's own reason, under the change it refused (a failure to reach the server says so as a press's would).
      const line = error instanceof ApiError && error.status < 500 ? error.message.trim() : wikiChatPressError(error);
      setRefused({ stop: at, line, details: wikiChatPressDetails(error) });
    } finally {
      setBusy(null);
    }
  };

  const press = async (kind: 'apply' | 'discard') => {
    setBusy(kind);
    setFailed(null);
    try {
      const dropped = wikiPlanDroppedIds(stops, decisions);
      const answer = await pressWikiChatDraft(view.id, kind, kind === 'apply' && dropped.length > 0 ? { dropped } : undefined);
      qc.setQueryData(wikiChatDraftQuery(view.id).queryKey, answer.draft);
      void qc.invalidateQueries({ queryKey: ['wiki'] });
      close();
    } catch (error) {
      setFailed({ line: wikiChatPressError(error), details: wikiChatPressDetails(error) });
    } finally {
      setBusy(null);
    }
  };

  const anyDropped = [...decisions.values()].includes('dropped');
  const decision = decisions.get(at) ?? null;
  return (
    <div className="wk-pl-page wk-pv-page">
      <div className="wk-pv-bar" role="toolbar" aria-label="Chat draft preview">
        <b className="ttl">Previewing a chat draft</b>
        <span className="sub">
          over plan v{view.change!.baseVersion} · {total > 0 ? wikiPlanTally(total, decisions) : 'no changes'}
        </span>
        <span className="sp" />
        {total > 0 && (
          <>
            <span className="wk-pv-step">
              <button type="button" className="pv" disabled={at === 0} onClick={() => go(at - 1)} aria-label="Previous change">
                ‹ Previous
              </button>
              <span className="at">
                Change <b>{at + 1}</b> of {total}
              </span>
              <button type="button" className="nx" disabled={at >= total - 1} onClick={() => go(at + 1)} aria-label="Next change">
                Next ›
              </button>
            </span>
            <Button size="small" onClick={() => void drop()} loading={busy === 'drop'} disabled={busy !== null || decision === 'dropped'}>
              Drop
            </Button>
            <Button size="small" variant="primary" className="wk-pv-keep" onClick={() => decide('kept')} disabled={busy !== null || decision === 'kept'}>
              Keep
            </Button>
            <span className="vbar" />
          </>
        )}
        <Button size="small" onClick={() => void press('discard')} loading={busy === 'discard'} disabled={busy !== null}>
          Discard
        </Button>
        <Button size="small" variant="primary" onClick={() => void press('apply')} loading={busy === 'apply'} disabled={busy !== null}>
          {anyDropped ? 'Apply kept & rebuild' : 'Apply & rebuild'}
        </Button>
        <Button size="small" variant="link" onClick={close}>
          Close
        </Button>
      </div>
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
      {preview.docs.map((doc) => (
        <PreviewDoc key={doc.slug} doc={doc} at={at} decisions={decisions} refused={refused} onPick={go} />
      ))}
    </div>
  );
}

function PreviewDoc({
  doc,
  at,
  decisions,
  refused,
  onPick,
}: {
  doc: WikiPlanPreviewDoc;
  at: number;
  decisions: ReadonlyMap<number, WikiPlanStopDecision>;
  refused: { stop: number; line: string; details: string[] } | null;
  onPick: (stop: number) => void;
}) {
  const stateOf = (stop: number | null) => {
    if (stop === null) return '';
    const decision = decisions.get(stop);
    return `${stop === at ? ' cur' : ''}${decision ? ` ${decision}` : ''}`;
  };
  const gate = (stop: number | null) =>
    refused && stop === refused.stop ? (
      <div className="wk-pv-gate" role="alert">
        <b>Can’t drop this change.</b> {refused.line}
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
        <span className={`wk-pv-chip ${doc.added ? 'add' : 'chg'}`}>{doc.added ? 'new' : 'changed'}</span>
        <span className="sp" />
        <span className="ct">
          {doc.sectionsAfter} sections{doc.added ? '' : ` (was ${doc.sectionsBefore})`}
        </span>
      </div>
      {doc.fields.length > 0 && (
        <div
          id={wikiPlanPreviewAnchor(doc.slug, 'fields')}
          className={`wk-pv-fieldbox${stateOf(doc.fieldsStop)}`}
          onClick={() => doc.fieldsStop !== null && onPick(doc.fieldsStop)}
        >
          <PreviewFields doc={doc} />
          {gate(doc.fieldsStop)}
        </div>
      )}
      <div className="wk-pv-secs">
        <div className="h">
          Sections <span className="c">new order</span>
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
              className={`wk-pv-sec ${block.row.kind}${stateOf(block.row.stop)}`}
              onClick={() => block.row.stop !== null && onPick(block.row.stop)}
            >
              <span className="m">{MARK[block.row.kind]}</span>
              <span className="n">{block.row.number ?? block.row.was}</span>
              <span className="t">
                {block.row.title}
                {block.row.kind === 'changed' && <span className="chg-t">{block.row.fields.join(' · ')}</span>}
                {block.row.kind !== 'changed' && <span className="cov">{block.row.covers}</span>}
              </span>
              <span className="ty">{block.row.sectionKind}</span>
              <span className="len">{block.row.length.toLocaleString('en-US')}</span>
              <span className="was">{rowNote(block.row).replace(/ · (title|kind|covers|length|sources).*$/u, '')}</span>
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
  const waiting = (cards ?? []).filter((card) => card.kind === 'plan' && card.state === 'draft' && card.change?.draft);
  if (waiting.length === 0) return null;
  return (
    <div className="wk-pv-waiting" role="status">
      {waiting.map((card) => (
        <div key={card.id} className="row">
          <span className="dot" />
          <span className="t">
            <b>Plan draft waiting</b> · {card.change!.docs.map((doc) => `${doc.number} ${doc.title}`).join(' · ')}
          </span>
          <button type="button" className="lk" onClick={() => onReview(card.id)}>
            Review
          </button>
        </div>
      ))}
    </div>
  );
}
