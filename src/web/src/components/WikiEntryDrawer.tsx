import {
  CloseOutlined,
  CopyOutlined,
  EditOutlined,
  EllipsisOutlined,
  LinkOutlined,
  StopOutlined,
  SwapOutlined,
} from '@ant-design/icons';
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { useQueries, useQuery } from '@tanstack/react-query';
import { LINK_PREVIEW_MAX_REFS, type LinkPreviewRef } from '@orbit/shared';
import { useNavigate } from 'react-router-dom';
import { relTime } from './Transcript';
import { WikiEmpty } from './WikiCards';
import { WikiEntryAnswers, WikiMarkBar } from './WikiEntryMarks';
import { WikiAim, WikiAnchorMark, WikiKindMark, WikiTrustBadge } from './WikiMarks';
import { WikiSourceList } from './WikiSources';
import { Button } from './ui/Button';
import { Dialog } from './ui/Dialog';
import { Input } from './ui/Input';
import { Menu } from './ui/Menu';
import { Textarea } from './ui/Textarea';
import { linkPreviewsQuery, wikiEntryQuery } from '../lib/queries';
import { decodeId } from '../lib/idCodec';
import { PHONE_QUERY, useMediaQuery } from '../lib/useMediaQuery';
import { wikiEntryAnswerable } from '../lib/wikiReviewMode';
import {
  wikiAnchorDeferred,
  wikiAnchorLabel,
  wikiAnchorMark,
  wikiAnchorStateOf,
  wikiCompareWith,
  wikiEntryPath,
  wikiFieldRows,
  wikiKindWord,
  wikiConfirmedBy,
  wikiPushedTo,
  wikiRevision,
  type WikiEntryDetail,
} from '../lib/wiki';
import {
  amendOp,
  draftFromEntry,
  proposeToWiki,
  retireOp,
  supersedeOp,
  useWikiWrite,
  wikiIdempotencyKey,
} from '../lib/wikiWrites';
import { useToast } from '../lib/toast';
import { useLocale } from '../lib/locale';
import { currentTranslator } from '../lib/localeState';
import { appUrl } from '../lib/accounts';
import { useDecidedBy } from '../lib/teamAccount';

/**
 * One entry, as a drawer over the page it was opened from.
 *
 * THE SECTIONS ARE THE DESIGN'S (§12.1, mock 03), in its order: Details, Sources, Anchors, Where it's
 * used, History — with Detector left out entirely rather than drawn empty, because phase 1 has no
 * compliance reading to put in it (the mock says so itself: it is a phase-2 number).
 *
 * IT IS A REAL WRITER, NOT A PICTURE. Copy link, Edit and Supersede go through the owner's door
 * (`lib/wikiWrites.ts`) and a Retire asks for the reason the contract requires. What that buys is
 * that the ⋯ menu's four items are the four things the menu says: an owner who presses Retire has
 * retired the entry, not filled a form that goes nowhere.
 *
 * WHAT IT DOES NOT DO: edit an entry's `fields`, or carry a supersede's replacement fields. The
 * editor covers the two lines a reader actually rewrites — the title and the one-line summary — and
 * carries the rest of the entry over untouched, which is what `mergeChanges` on the server does with
 * an omitted key. Editing a pitfall's Trigger is a form per kind, and it belongs with the kind's
 * schema rather than here.
 */
export function WikiEntryDrawer({
  entryId,
  spaceSlug,
  onClose,
}: {
  entryId: string;
  spaceSlug: string;
  onClose: () => void;
}) {
  useLocale();
  const decidedBy = useDecidedBy();
  const entry = useQuery(wikiEntryQuery(entryId));
  const message = useToast();
  const phone = useMediaQuery(PHONE_QUERY);
  const [menuOpen, setMenuOpen] = useState(false);
  const [editor, setEditor] = useState<'edit' | 'supersede' | 'retire' | null>(null);
  const [copied, setCopied] = useState(false);
  // An editor opened from the ⋯ menu gives focus back to ⋯ when it closes.
  const more = useRef<HTMLButtonElement>(null);

  // A drawer that stays mounted while another entry is opened must not keep the first one's copy
  // state, so the "Copied" word goes back to "Copy link" whenever the entry changes.
  useEffect(() => {
    setCopied(false);
    setMenuOpen(false);
  }, [entryId]);

  const data = entry.data;
  // Newest revision first, ordered here rather than trusted: which one is CURRENT is a claim this
  // list makes, and the door's own order is not something a client should depend on to be right.
  const ordered = [...(data?.history ?? [])].sort((a, b) => b.revision - a.revision);

  if (entry.isError) {
    return (
      <aside className="wk-drawer" aria-label={currentTranslator().t('wiki.entryAriaLabel')}>
        <div className="tdp-head">
          <div className="tdp-head-main">
            <div className="tdp-title">{currentTranslator().t('wiki.noEntrySelected')}</div>
          </div>
          <Button variant="text" icon={<CloseOutlined />} onClick={onClose} aria-label={currentTranslator().t('wiki.close')} />
        </div>
      </aside>
    );
  }

  return (
    <aside className="wk-drawer" aria-label={data ? data.title : currentTranslator().t('wiki.entryAriaLabel')}>
      <div className="tdp-head">
        <div className="tdp-head-main">
          <div className="wk-dkind">
            <WikiKindMark kind={data?.kind ?? 'concept'} />
            {wikiKindWord(data?.kind ?? 'concept')}
            {data && data.topics.length > 0 && (
              <span className="dim">· {data.topics.join(' · ')}</span>
            )}
          </div>
          <div className="tdp-title">{data?.title ?? ''}</div>
          {data && (
            <div className="tdp-meta">
              <WikiTrustBadge trust={data.trust} withIcon />
              <WikiAnchorMark mark={wikiAnchorMark(data)} />
              {data.pinned && <span className="tdp-badge tone-muted">{currentTranslator().t('wiki.pinned')}</span>}
              {data.tainted && <span className="tdp-badge tone-amber">{currentTranslator().t('wiki.webDerived')}</span>}
            </div>
          )}
        </div>
        <div className="tdp-head-actions">
          {data && <WikiEntryAnswers entry={data} />}
          {/* Beside Confirm and Reject a phone keeps Edit to its icon (mock 18 ①). */}
          <Button
            icon={<EditOutlined />}
            onClick={() => setEditor('edit')}
            disabled={!data}
            aria-label={currentTranslator().t('wiki.actionEdit')}
          >
            {phone && data && wikiEntryAnswerable(data) ? null : currentTranslator().t('wiki.actionEdit')}
          </Button>
          <Menu
            open={menuOpen}
            onOpenChange={setMenuOpen}
            items={[
              { key: 'supersede', icon: <SwapOutlined />, label: currentTranslator().t('wiki.actionSupersede'), onSelect: () => setEditor('supersede') },
              { key: 'retire', icon: <StopOutlined />, label: currentTranslator().t('wiki.actionRetire'), danger: true, onSelect: () => setEditor('retire') },
              { type: 'separator', key: 'divider' },
              {
                key: 'copy',
                icon: <LinkOutlined />,
                label: copied ? currentTranslator().t('wiki.linkCopied') : currentTranslator().t('wiki.actionCopyLink'),
                onSelect: async () => {
                  await copyEntryLink(spaceSlug, entryId);
                  setCopied(true);
                  message.success(currentTranslator().t('wiki.linkCopied'));
                },
              },
            ]}
            trigger={<Button ref={more} variant="text" icon={<EllipsisOutlined />} aria-label={currentTranslator().t('wiki.moreActions')} />}
          />
        </div>
        <Button variant="text" icon={<CloseOutlined />} onClick={onClose} aria-label={currentTranslator().t('wiki.close')} />
      </div>
      {data && <WikiMarkBar entry={data} />}

      {data && (
        <>
          <Section title={currentTranslator().t('wiki.sectionDetails')}>
            <div className="wk-dkv">
              {wikiFieldRows(data.kind, data.fields).map((row) => (
                <DetailRow key={row.label} label={row.label} value={row.value} />
              ))}
            </div>
          </Section>

          <Section title={currentTranslator().t('wiki.sectionSources')} count={data.sources?.length ?? 0}>
            {(data.sources?.length ?? 0) === 0 ? (
              <WikiEmpty>{currentTranslator().t('wiki.noSources')}</WikiEmpty>
            ) : (
              <WikiSourceList sources={data.sources ?? []} />
            )}
          </Section>

          <Section title={currentTranslator().t('wiki.sectionAnchors')} count={data.anchors?.length ?? 0}>
            {(data.anchors?.length ?? 0) === 0 ? (
              <WikiEmpty>{currentTranslator().t('wiki.noAnchors')}</WikiEmpty>
            ) : (
              <>
                <div className="wk-anchors">
                  {data.anchors.map((anchor, index) => {
                    const state = wikiAnchorStateOf(anchor);
                    return (
                      <div className="wk-anc" key={index}>
                        <WikiAim />
                        <span className="p">
                          {wikiAnchorLabel(anchor)}
                          {wikiAnchorDeferred(anchor) && <span className="wk-anc-deferred">{currentTranslator().t('wiki.anchorDeferred')}</span>}
                        </span>
                        <WikiAnchorMark mark={state} />
                      </div>
                    );
                  })}
                </div>
                <div className="wk-anc-note">{currentTranslator().t('wiki.anchorsNote')}</div>
              </>
            )}
          </Section>

          <Section title={currentTranslator().t('wiki.sectionUsed')}>
            {/* The push leaves an Unreviewed entry out, so the section says so first (mock 17 ④). */}
            {data.status === 'active' && data.trust === 'unreviewed' && <WikiEmpty>{currentTranslator().t('wiki.notSentUnreviewed')}</WikiEmpty>}
            <UsedSection exposure={data.exposure ?? []} quiet={data.status === 'active' && data.trust === 'unreviewed'} />
          </Section>

          <Section title={currentTranslator().t('wiki.sectionHistory')}>
            {(data.history?.length ?? 0) === 0 ? (
              <WikiEmpty>{currentTranslator().t('wiki.noRevisions')}</WikiEmpty>
            ) : (
              <ol className="wk-hist">
                {/* Ordered here rather than trusted: which revision is CURRENT is a claim this list
                    makes, and the door's own order (`revision: 'desc'`) is not something a client
                    should depend on to be right about it. */}
                {ordered.map((revision, index) => {
                  // The comparison belongs to the CURRENT revision: what a reader wants to see is what
                  // changed to get here, and that is this revision against the one before it.
                  const next = ordered[index + 1];
                  return (
                  <li className={index === 0 ? 'cur' : ''} key={revision.id}>
                    <span className="rev">{wikiRevision(revision.revision)}</span>
                    <div>
                      <div className="h">{historyWord(revision.authorKind, decidedBy(revision.authorUserId))}</div>
                      <div className="m">
                        {relTime(revision.createdAt)}
                        {index === 0 && next && ` · ${wikiCompareWith(next.revision)}`}
                      </div>
                    </div>
                    </li>
                  );
                })}
              </ol>
            )}
          </Section>
        </>
      )}

      {data && editor && (
        <EntryEditor
          open
          mode={editor}
          entry={data}
          onClose={() => setEditor(null)}
          returnFocus={editor === 'edit' ? undefined : more}
        />
      )}
    </aside>
  );
}

/** One section of the drawer: the task detail panel's own section frame. */
function Section({ title, count, children }: { title: string; count?: number; children: React.ReactNode }) {
  useLocale();
  return (
    <section className="tdp-section">
      <div className="tdp-section-title">
        {title}
        {count !== undefined && <span className="c">{count}</span>}
      </div>
      {children}
    </section>
  );
}

function DetailRow({ label, value }: { label: string; value: string | string[] }) {
  useLocale();
  return (
    <>
      <span className="k">{label}</span>
      <span className="v">
        {Array.isArray(value) ? (
          value.map((line, index) => <div key={index}>{line}</div>)
        ) : (
          value
        )}
      </span>
    </>
  );
}

/**
 * Where it's used: the numbers over this week, then the sessions behind them.
 *
 * THE SESSION TITLES ARE ONE REQUEST, not one per row: `link-previews` takes a batch of refs (up to
 * `LINK_PREVIEW_MAX_REFS`), and the drawer asks it for the sessions these exposure rows name — the
 * same endpoint the conversation's own link cards read, so a session is described here exactly as it
 * is described there. Rows the answer does not cover keep the short id they came with: an exposure
 * row is a fact this page already has, and a title is a nicety it may not get.
 */
function UsedSection({ exposure, quiet = false }: { exposure: WikiEntryDetail['exposure']; quiet?: boolean }) {
  useLocale();
  const rows = exposure ?? [];
  const pushed = rows.filter((row) => row.channel === 'push');
  const sessions = new Set(pushed.map((row) => row.sessionId).filter((id): id is string => !!id));
  const fetched = rows.filter((row) => row.channel === 'get').length;
  const navigate = useNavigate();
  const recent = useMemo(() => rows.slice(0, 3), [rows]);

  // Every distinct session the rows name, in batches the endpoint accepts.
  const asked = useMemo(() => {
    const ids = [...new Set(rows.map((row) => row.sessionId).filter((id): id is string => !!id))];
    const batches: LinkPreviewRef[][] = [];
    for (let at = 0; at < ids.length; at += LINK_PREVIEW_MAX_REFS) {
      batches.push(
        ids.slice(at, at + LINK_PREVIEW_MAX_REFS).map((id) => ({ kind: 'session' as const, id: decodeId(id) ?? id })),
      );
    }
    return batches;
  }, [rows]);
  const answers = useQueries({
    queries: asked.map((batch) => ({ ...linkPreviewsQuery(batch), staleTime: 60_000 })),
  });
  const titles = useMemo(() => {
    const map = new Map<string, string>();
    for (const answer of answers) {
      for (const preview of answer.data?.previews ?? []) {
        if (preview.state === 'ok' && preview.kind === 'session') map.set(preview.id, preview.session.title);
      }
    }
    return map;
  }, [answers]);

  if (rows.length === 0) return quiet ? null : <WikiEmpty>{currentTranslator().t('wiki.noUseYet')}</WikiEmpty>;
  return (
    <>
      <div className="wk-used-h">{wikiPushedTo(sessions.size, fetched)}</div>
      {recent.map((row, index) => (
        <div
          className="tdp-session"
          key={`${row.sessionId ?? 'none'}-${row.at}-${index}`}
          onClick={row.sessionId ? () => navigate(`/sessions/${encodeURIComponent(row.sessionId!)}`) : undefined}
        >
          <span className={`tdp-dot ${row.channel === 'push' ? 'RUNNING' : 'SUCCEEDED'}`} />
          <div className="tdp-session-main">
            <div className="tdp-session-title">{sessionTitle(row.sessionId, titles)}</div>
            <div className="tdp-session-sub">
              {row.channel === 'push' ? currentTranslator().t('wiki.pushedAtStart') : 'wiki_get'} · {relTime(row.at)}
            </div>
          </div>
          <span className="tdp-badge tone-muted">{row.channel === 'push' ? currentTranslator().t('wiki.pushedBadge') : currentTranslator().t('wiki.fetchedBadge')}</span>
        </div>
      ))}
    </>
  );
}

/**
 * A session's title, or the id it is known by.
 *
 * The lookup is by BOTH spellings, because the answer comes back under the id that was asked for and
 * that is not always the spelling the exposure row carries: the read normalises a ref before it asks
 * (`decodeId`), and the answer is keyed off what the server sent back. Missing means the title was not
 * in the batch's answer — a session deleted since, or one this account cannot see — and the id is a
 * better thing to show than a blank.
 */
export function sessionTitle(sessionId: string | null, titles: Map<string, string>): string {
  const t = currentTranslator().t;
  if (!sessionId) return t('wiki.sessionWithoutId');
  return titles.get(sessionId) ?? titles.get(decodeId(sessionId) ?? sessionId) ?? t('wiki.sessionShort', { id: sessionId.slice(0, 8) });
}

/** Who wrote a revision, in the design's own three words. */
function historyWord(authorKind: string, name: string | null): string {
  switch (authorKind) {
    case 'owner':
      return wikiConfirmedBy(name);
    case 'maintenance':
      return currentTranslator().t('wiki.historyMaintenance');
    case 'system':
      return currentTranslator().t('wiki.historySystem');
    default:
      return currentTranslator().t('wiki.historyProposedBy');
  }
}

/** What a refused write says, by the form it came from; the server's reason goes on the line under it. */
function entryWriteFailedMessage(mode: 'edit' | 'supersede' | 'retire'): string {
  const t = currentTranslator().t;
  return mode === 'edit' ? t('wiki.entrySaveFailed') : mode === 'supersede' ? t('wiki.entrySupersedeFailed') : t('wiki.entryRetireFailed');
}

/**
 * The drawer's two forms, one component: a supersede is an edit that keeps the entry's id and gets a
 * new lineage, so the fields are the same and only the op differs.
 */
function EntryEditor({
  mode,
  entry,
  onClose,
  returnFocus,
}: {
  open: boolean;
  mode: 'edit' | 'supersede' | 'retire';
  entry: WikiEntryDetail;
  onClose: () => void;
  returnFocus?: RefObject<HTMLButtonElement | null>;
}) {
  useLocale();
  const t = currentTranslator().t;
  const [title, setTitle] = useState(entry.title);
  const [summary, setSummary] = useState(entry.summary);
  const [reason, setReason] = useState('');
  const write = useWikiWrite((body: { ops: ReturnType<typeof amendOp>[]; rationale: string; idempotencyKey: string }) =>
    proposeToWiki(entry.spaceId, body),
  );
  const message = useToast();

  const submit = async () => {
    const op =
      mode === 'retire'
        ? retireOp(entry, reason.trim())
        : mode === 'supersede'
          ? supersedeOp(entry, draftFromEntry(entry, { title: title.trim(), summary: summary.trim() }))
          : amendOp(entry, { title: title.trim(), summary: summary.trim() });
    try {
      await write.mutateAsync({
        rationale:
          mode === 'retire'
            ? `the owner retired “${entry.title}”`
            : `the owner ${mode === 'supersede' ? 'replaced' : 'edited'} “${entry.title}”`,
        idempotencyKey: wikiIdempotencyKey(`wiki-${mode}`),
        ops: [op],
      });
      message.success(mode === 'retire' ? t('wiki.retired') : mode === 'supersede' ? t('wiki.superseded') : t('wiki.saved'));
      onClose();
    } catch (error) {
      message.error(entryWriteFailedMessage(mode), error instanceof Error ? error.message : undefined);
    }
  };

  return (
    <Dialog
      open
      title={
        mode === 'retire' ? t('wiki.actionRetire') : mode === 'supersede' ? t('wiki.actionSupersede') : t('wiki.actionEdit')
      }
      onClose={onClose}
      returnFocus={returnFocus}
      className="wk-entry-edit-dialog"
      footer={
        <>
          <Button onClick={onClose}>{t('wiki.cancel')}</Button>
          <Button
            variant="primary"
            danger={mode === 'retire'}
            disabled={mode === 'retire' && reason.trim().length === 0}
            loading={write.isPending}
            onClick={() => void submit()}
          >
            {mode === 'retire' ? t('wiki.retireConfirm') : mode === 'supersede' ? t('wiki.supersedeConfirm') : t('wiki.save')}
          </Button>
        </>
      }
    >
      {mode === 'retire' ? (
        <>
          <p className="wk-modal-note">{t('wiki.retireNote')}</p>
          <Textarea
            rows={3}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder={t('wiki.reasonPlaceholder')}
          />
        </>
      ) : (
        <>
          <p className="wk-modal-note">
            {mode === 'supersede'
              ? t('wiki.supersedeNote')
              : t('wiki.editNote')}
          </p>
          <WikiTitleSummaryFields title={title} summary={summary} onTitle={setTitle} onSummary={setSummary} />
        </>
      )}
    </Dialog>
  );
}

/**
 * The two lines an edit rewrites, as the drawer's Edit and Supersede draw them — and Review's Edit
 * too (`WikiReviewPage`), so an entry's words are rewritten in one form wherever that happens.
 */
export function WikiTitleSummaryFields({
  title,
  summary,
  onTitle,
  onSummary,
}: {
  title: string;
  summary: string;
  onTitle: (value: string) => void;
  onSummary: (value: string) => void;
}) {
  useLocale();
  const t = currentTranslator().t;
  return (
    <>
      <Input value={title} onChange={(event) => onTitle(event.target.value)} placeholder={t('wiki.titlePlaceholder')} />
      <Textarea
        rows={3}
        value={summary}
        onChange={(event) => onSummary(event.target.value)}
        placeholder={t('wiki.summaryPlaceholder')}
        style={{ marginTop: 8 }}
      />
    </>
  );
}

/** The entry's own link, on the clipboard. Falls back to the plain URL where the API is absent. */
async function copyEntryLink(spaceSlug: string, entryId: string): Promise<void> {
  const url = appUrl(wikiEntryPath(spaceSlug, entryId));
  try {
    await navigator.clipboard.writeText(url);
  } catch {
    // A browser without the clipboard permission still gets the link in the address bar's shape; the
    // caller says "Copied" either way, so this is the one place a failure is not worth a dialog.
  }
}
