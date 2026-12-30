import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  AimOutlined,
  ArrowLeftOutlined,
  CheckOutlined,
  DownOutlined,
  GlobalOutlined,
  LeftOutlined,
  RightOutlined,
} from '@ant-design/icons';
import { KIND_SPECS, WIKI_CHALLENGE_TRIAGE, wikiSpaceSettings, type WikiChallengeQuestion, type WikiEntryChanges, type WikiKind } from '@orbit/shared';
import { relTime } from './Transcript';
import { wikiReviewItemAnchor } from '../lib/wikiChat';
import { WikiCard, WikiEmpty } from './WikiCards';
import { WikiTitleSummaryFields } from './WikiEntryDrawer';
import { WikiAim } from './WikiMarks';
import { WikiSourceList } from './WikiSources';
import { Alert } from './ui/Alert';
import { Button } from './ui/Button';
import { Dialog } from './ui/Dialog';
import { Menu } from './ui/Menu';
import { Textarea } from './ui/Textarea';
import { wikiEntriesQuery, wikiEntryQuery, wikiHandledChallengesQuery, wikiReviewQuery, wikiSpacesQuery } from '../lib/queries';
import { PHONE_QUERY, useMediaQuery } from '../lib/useMediaQuery';
import {
  wikiRejectMenu,
  wikiComparedWith,
  wikiFieldRows,
  wikiHandledAnswered,
  wikiHandledChallenges,
  wikiHandledDeferred,
  wikiHandledSuggests,
  wikiQuestionReply,
  wikiQuestionSuggests,
  wikiKindWord,
  wikiOfCount,
  wikiOldest,
  wikiOpPayload,
  wikiProposalsFrom,
  wikiTabOf,
  wikiWebDerivedWarning,
  wikiChangesDiff,
  wikiDecidedToast,
  wikiDecisionRefusal,
  wikiRecordedDecision,
  wikiSpotCheckNote,
  type WikiChangeset,
  type WikiAnchor,
  type WikiChangesetOp,
  type WikiSource,
  wikiAlwaysAsksNote,
} from '../lib/wiki';
import { useToast } from '../lib/toast';
import { decideWikiChangeset, useWikiWrite, wikiEditedChanges, type WikiDecision } from '../lib/wikiWrites';
import {
  wikiBrokenAnchors,
  wikiChallengeRef,
  wikiCheckedOnMain,
} from '../lib/wikiReviewMode';
import { useLocale } from '../lib/locale';
import { currentTranslator } from '../lib/localeState';
import { type DecidedBy, useDecidedBy } from '../lib/teamAccount';

/**
 * Review: the one place an agent's proposal becomes knowledge.
 *
 * ONE CARD PER OP, not per changeset. A session may propose up to five ops in one turn and they are
 * decided one at a time, so a card that carried a batch would make "Accept" mean "accept everything
 * in it" — the opposite of what the owner is being asked.
 *
 * THE BUTTONS ARE THE OWNER'S OWN WORDS, primary first: `Accept · Edit · Reject▾`. Below 600px the
 * app's own `.card-actions` rule turns that row into a full-width column with Accept on top — the
 * same treatment `ApprovalPanel` gets, because at that width the two cards are the same card.
 *
 * A REJECT MUST NAME A REASON. The four are the contract's, the reason goes back to the session that
 * proposed the op, and a rejection nobody can learn from is a proposal silently dropped.
 *
 * THE RED SIDE OF AN AMEND'S DIFF IS REAL. It comes from the entry the op names, read here for the
 * cards that show a diff and for no others: the op payload holds what the proposal would WRITE, and
 * what it would remove is the current revision's own value — which is a fact about the entry, not
 * about the proposal.
 */
export function WikiReviewPage({ spaceSlug }: { spaceSlug: string }) {
  useLocale();
  // Each space is reviewed in its own Review, never across spaces (owner, 2026-12-17): the queue is the
  // space's, and every card is handed how many entries the proposal was compared against.
  const spaces = useQuery(wikiSpacesQuery());
  const space = spaces.data?.find((row) => row.slug === spaceSlug) ?? null;
  const spaceId = space?.id ?? null;
  const review = useQuery({ ...wikiReviewQuery(spaceId), enabled: spaceId !== null });
  const entries = useQuery({ ...wikiEntriesQuery(spaceId), enabled: spaceId !== null });

  const changesets = useMemo(() => review.data ?? [], [review.data]);
  const [tab, setTab] = useState<'all' | 'add' | 'amend' | 'retire'>('all');

  const pending = useMemo(
    () =>
      changesets.flatMap((changeset) =>
        changeset.ops.filter((op) => op.decision === 'pending').map((op) => ({ changeset, op })),
      ),
    [changesets],
  );
  const counts = useMemo(
    () => ({
      all: pending.length,
      add: pending.filter((row) => wikiTabOf(row.op.op) === 'add').length,
      amend: pending.filter((row) => wikiTabOf(row.op.op) === 'amend').length,
      retire: pending.filter((row) => wikiTabOf(row.op.op) === 'retire').length,
    }),
    [pending],
  );
  const shown = tab === 'all' ? pending : pending.filter((row) => wikiTabOf(row.op.op) === tab);
  // The phone shows one card at a time (design §12.1, mock 09): the same cards, the same words, one
  // per screen, with Previous / Next to move between them — because a phone has no hover, no room
  // for a queue, and iOS pages the same way, so the two clients read as one product.
  const phone = useMediaQuery(PHONE_QUERY);
  const [at, setAt] = useState(0);
  // Clamped rather than reset: deciding a card shortens the queue under the reader, and landing on
  // the next one is better than being thrown back to the first.
  const current = shown.length === 0 ? 0 : Math.min(at, shown.length - 1);
  const visible = phone ? shown.slice(current, current + 1) : shown;
  // Opened at one item (`#rv-<changeset>-<seq>`: a chat card whose challenge waits here): that card, in view — on a
  // phone the page turns to it.
  const location = useLocation();
  const item = location.hash.slice(1);
  const asked = item ? shown.findIndex(({ changeset, op }) => wikiReviewItemAnchor(changeset.id, op.seq) === item) : -1;
  useEffect(() => {
    if (asked < 0) return;
    if (phone) setAt(asked);
    document.getElementById(item)?.scrollIntoView?.({ block: 'center' });
  }, [asked, item, phone]);
  // When the card on a phone changes — an answer took the last one away, or Previous / Next — the new one is
  // shown from its top: its head and its reason first, not its answers left under the finger that just pressed
  // one (owner, 2026-11-07: four presses in a row answered four challenges). The card the page opened on stays
  // where the page put it.
  const list = useRef<HTMLDivElement>(null);
  const shownId = phone ? visible[0]?.op.id : undefined;
  const lastShown = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!shownId) return;
    const before = lastShown.current;
    lastShown.current = shownId;
    if (before !== undefined && before !== shownId) list.current?.scrollIntoView?.({ block: 'start' });
  }, [shownId]);
  const sessions = new Set(changesets.map((changeset) => changeset.sessionId).filter(Boolean));
  // The challenges that are maintenance's (`maintenanceChallenges`): in no count above, one quiet line below.
  const handled = (spaces.data ?? [])
    .filter((row) => row.slug === spaceSlug)
    .reduce((sum, row) => sum + (row.maintenanceChallenges ?? 0), 0);
  const oldest = [...changesets].sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1))[0]?.createdAt;

  return (
    <div className="rv-page">
      <div className="wk-crumb wk-crumb--back">
        <Link to={`/wiki/${spaceSlug}`}>
          <ArrowLeftOutlined className="back" />
          {currentTranslator().t('wiki.title')}
        </Link>
        <RightOutlined className="ic" />
        <span>{currentTranslator().t('wiki.reviewTitle')}</span>
      </div>
      <div className="rv-head">
        <div>
          <h1 className="page-title">{currentTranslator().t('wiki.reviewTitle')}</h1>
          <div className="rv-sub">
            {counts.all === 0
              ? currentTranslator().t('wiki.noReview')
              : `${wikiProposalsFrom(counts.all, sessions.size)}${
                  oldest ? ` · ${wikiOldest(relTime(oldest))}` : ''
                }`}
          </div>
        </div>
        <div className="wk-seg" role="tablist">
          {(
            [
              ['all', currentTranslator().t('wiki.tabAll'), counts.all],
              ['add', currentTranslator().t('wiki.tabAdd'), counts.add],
              ['amend', currentTranslator().t('wiki.tabAmend'), counts.amend],
              ['retire', currentTranslator().t('wiki.tabRetire'), counts.retire],
            ] as const
          ).map(([key, label, count]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={tab === key}
              className={tab === key ? 'on' : ''}
              onClick={() => setTab(key)}
            >
              {label}
              <b>{count}</b>
            </button>
          ))}
        </div>
      </div>

      <div className="rv-cols">
        <div className="rv-list" ref={list}>
          {phone && shown.length > 1 && (
            <div className="wk-pager">
              <Button disabled={current === 0} onClick={() => setAt(current - 1)} icon={<LeftOutlined />}>
                {currentTranslator().t('wiki.previous')}
              </Button>
              <span className="pos">
                {wikiOfCount(current + 1, shown.length)}
              </span>
              <Button
                disabled={current >= shown.length - 1}
                onClick={() => setAt(current + 1)}
                icon={<RightOutlined />}
                iconPlacement="end"
              >
                {currentTranslator().t('wiki.next')}
              </Button>
            </div>
          )}
          {shown.length === 0 ? (
            <WikiCard title={currentTranslator().t('wiki.reviewTitle')}>
              <WikiEmpty>{currentTranslator().t('wiki.noReview')}</WikiEmpty>
            </WikiCard>
          ) : (
            visible.map(({ changeset, op }) => (
              <ReviewCard
                key={op.id}
                changeset={changeset}
                op={op}
                comparedTo={entries.data ? entries.data.length : null}
              />
            ))
          )}
          {handled > 0 && spaceId && (
            <HandledChallenges
              spaceId={spaceId}
              count={handled}
              item={review.isSuccess && asked < 0 ? item : ''}
              comparedTo={entries.data ? entries.data.length : null}
            />
          )}
        </div>
        <div className="rv-rail">
          <WikiCard title={currentTranslator().t('wiki.autoAccept')}>
            <div className="project-open-items-hint wk-review-sub">{currentTranslator().t('wiki.autoAcceptHint')}</div>
            <div className="aa-row first">
              <CheckOutlined className="ic" />
              <div>
                <b>{currentTranslator().t('wiki.reinforce')}</b>
                <div className="d">{currentTranslator().t('wiki.reinforceNote')}</div>
              </div>
            </div>
            <div className="aa-row">
              <CheckOutlined className="ic" />
              <div>
                <b>{currentTranslator().t('wiki.challenge')}</b>
                <div className="d">{currentTranslator().t('wiki.challengeNote')}</div>
              </div>
            </div>
            <div className="aa-ask">
              <b>{currentTranslator().t('wiki.alwaysAsks')}</b> · {wikiAlwaysAsksNote(wikiSpaceSettings(space?.settings).reviewMode)}
            </div>
          </WikiCard>
        </div>
      </div>
    </div>
  );
}

/** What maintenance last found about a challenge, in a line. */
function handledFinding(op: WikiChangesetOp, decidedBy: DecidedBy): string {
  const { research, researchFailure, question } = wikiOpPayload(op) as {
    research?: { verdict?: string; rationale?: string; method?: number; deferred?: boolean; asked?: boolean };
    researchFailure?: unknown;
    question?: WikiChallengeQuestion;
  };
  if (question?.reply && research?.asked) return wikiHandledAnswered(wikiQuestionReply(question), undefined, decidedBy(null));
  if (!research) return researchFailure ? currentTranslator().t('wiki.handledNoAnswer') : currentTranslator().t('wiki.handledWaits');
  // What research's earlier method found, an escalation among them, is investigated again (`triage.selection`).
  if (!research.verdict || research.method !== WIKI_CHALLENGE_TRIAGE.method) return currentTranslator().t('wiki.handledAgain');
  const found = research.deferred ? wikiHandledDeferred(research.verdict) : wikiHandledSuggests(research.verdict);
  return research.rationale ? `${found} · ${research.rationale}` : found;
}

/**
 * The question maintenance asked about a challenge (contract `reviewModes.challenge.question`): what it found, the answer
 * it suggests and why, the answers with the suggested one first — one press sends it — and the owner's own words. Any
 * answer goes back to maintenance, which continues the investigation from where it stopped; once answered, the card says so.
 */
function ChallengeQuestion({ question, busy, onAnswer }: {
  question: WikiChallengeQuestion;
  busy: boolean;
  onAnswer: (answer: { answer?: number; note?: string }) => void;
}) {
  useLocale();
  // The answer keeps nobody's name: a team says a member did.
  const name = useDecidedBy()(null);
  const [own, setOwn] = useState('');
  if (question.reply) {
    return (
      <div className="wk-question is-answered">
        <div className="chat-q-header">{currentTranslator().t('wiki.questionHead')}</div>
        <div className="chat-q-text">{question.text}</div>
        <p><b>{name ? currentTranslator().t('wiki.questionAnsweredByMember', { name }) : currentTranslator().t('wiki.questionAnswered')}</b> · {wikiQuestionReply(question)}</p>
        <p className="dim">{currentTranslator().t('wiki.questionWentBack')}</p>
      </div>
    );
  }
  const send = () => {
    if (own.trim()) onAnswer({ note: own.trim() });
  };
  return (
    <div className="wk-question chat-q">
      <div className="chat-q-header">{currentTranslator().t('wiki.questionHead')}</div>
      <div className="chat-q-text">{question.text}</div>
      <p className="wk-question-found"><b>{currentTranslator().t('wiki.questionFound')}</b> · {question.found}</p>
      <p className="wk-question-why"><b>{wikiQuestionSuggests(question.answers[0]?.label ?? '')}</b> · {question.why}</p>
      <div className="chat-q-opts">
        {question.answers.map((one, i) => (
          <button type="button" key={i} className={`chat-q-opt chat-q-opt-btn${i === 0 ? ' is-suggested' : ''}`} disabled={busy}
            onClick={() => onAnswer({ answer: i })}>
            <span className="chat-q-opt-label">
              {one.label}
              {i === 0 && <span className="wk-question-suggested">{currentTranslator().t('wiki.questionSuggested')}</span>}
            </span>
            {one.description && <span className="chat-q-opt-desc">{one.description}</span>}
          </button>
        ))}
      </div>
      <form className="wk-question-own" onSubmit={(event) => { event.preventDefault(); send(); }}>
        <input type="text" className="chat-q-custom" placeholder={currentTranslator().t('wiki.questionOwn')} value={own} disabled={busy}
          onChange={(event) => setOwn(event.target.value)} />
        <button type="submit" className="card-action card-action--secondary" disabled={busy || own.trim() === ''}>{currentTranslator().t('wiki.questionSend')}</button>
      </form>
      <p className="dim wk-question-after">{currentTranslator().t('wiki.questionAfter')}</p>
    </div>
  );
}

/**
 * The open challenges that are maintenance's and not the owner's to-do (contract `reviewModes.challenge.ownerQueue`):
 * one quiet line with their number, and behind it a row each — the entry and what maintenance last found — that opens
 * the card a challenge always had. Opened at one of them (`item`, as the page is for its own) when a link names it.
 */
function HandledChallenges({
  spaceId,
  count,
  item,
  comparedTo,
}: {
  spaceId: string;
  count: number;
  item: string;
  comparedTo: number | null;
}) {
  useLocale();
  const decidedBy = useDecidedBy();
  const [pressed, setPressed] = useState<boolean | null>(null);
  const open = pressed ?? item !== '';
  const read = useQuery({ ...wikiHandledChallengesQuery(spaceId), enabled: open });
  const rows = (read.data ?? []).flatMap((changeset) => changeset.ops.map((op) => ({ changeset, op })));
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const linked = item !== '' && rows.some(({ changeset, op }) => wikiReviewItemAnchor(changeset.id, op.seq) === item);
  useEffect(() => {
    if (linked) document.getElementById(item)?.scrollIntoView?.({ block: 'center' });
  }, [linked, item]);

  return (
    <section className="rv-handled">
      <button type="button" className="rv-handled-line" aria-expanded={open} onClick={() => setPressed(!open)}>
        {wikiHandledChallenges(count)}
        {open ? <DownOutlined className="ic" /> : <RightOutlined className="ic" />}
      </button>
      {open && (
        <>
          <p className="rv-handled-hint">{read.isError ? currentTranslator().t('wiki.handledFailed') : currentTranslator().t('wiki.handledHint')}</p>
          {rows.map(({ changeset, op }) => {
            const shown = toggled[op.id] ?? wikiReviewItemAnchor(changeset.id, op.seq) === item;
            return (
              <div className="rv-handled-item" key={op.id}>
                <button
                  type="button"
                  className="rv-handled-row"
                  data-row-focus=""
                  aria-expanded={shown}
                  onClick={() => setToggled((before) => ({ ...before, [op.id]: !shown }))}
                >
                  <span className="t">{op.entryTitle ?? currentTranslator().t('wiki.entryWord')}</span>
                  <span className="d">{handledFinding(op, decidedBy)}</span>
                </button>
                {shown && <ReviewCard changeset={changeset} op={op} comparedTo={comparedTo} handled />}
              </div>
            );
          })}
        </>
      )}
    </section>
  );
}

/** One op, as a card the owner answers. */
function ReviewCard({
  changeset,
  op,
  comparedTo,
  handled = false,
}: {
  changeset: WikiChangeset;
  op: WikiChangesetOp;
  /** How many entries `similar[]` was computed against, or null when the corpus is not known. */
  comparedTo: number | null;
  /** A challenge that is maintenance's: it may be answered, and waits for nobody. */
  handled?: boolean;
}) {
  const payload = wikiOpPayload(op);
  const draft = (payload.entry ?? {}) as Record<string, unknown>;
  const changes = (payload.changes ?? {}) as Record<string, unknown>;
  const retire = op.op === 'retire';
  // A challenge is answered about the entry it names (contract `anchorRules.verify.answers`): Keep it as it is on
  // main (`reconfirm`), Amend it, or Retire it — in words that say what becomes of the entry, none of them filled,
  // the one that cannot be undone red and asking first (owner, 2026-11-07, docs/mocks/wiki-challenge-answers).
  const challenge = op.op === 'challenge';
  const research = challenge && typeof payload.research === 'object' && payload.research !== null
    ? payload.research as Record<string, unknown> : null;
  const diffed = !retire && Object.keys(changes).length > 0;
  // The entry this op is about, read for two reasons: what a proposal would REMOVE is a fact about
  // the entry rather than about the proposal (which is what makes the red lines real rather than
  // invented), and a retirement's own payload names nothing but a reason — the title it retires and
  // the kind it retires are the entry's.
  const target = useQuery({ ...wikiEntryQuery(op.entryId ?? null) });
  const currentResearch = target.data && research?.revision === target.data.currentRevision ? research : null;
  // An amend research concluded and a run had no room to apply: its new summary, in this method's shape or the earlier one's.
  const researchedSummary = currentResearch?.verdict !== 'amend' ? null
    : typeof currentResearch.summary === 'string' ? currentResearch.summary
      : typeof (currentResearch.changes as { summary?: unknown } | undefined)?.summary === 'string'
        ? String((currentResearch.changes as { summary: string }).summary) : null;
  // The question maintenance asked about it, while it is about the entry as it is.
  const question = challenge && typeof payload.question === 'object' && payload.question !== null
    && (!target.data || (payload.question as WikiChallengeQuestion).revision === target.data.currentRevision)
    ? payload.question as WikiChallengeQuestion : null;
  const kind = (draft.kind as string) ?? (target.data?.kind ?? null);
  // Until that read lands, or when it fails, the title Review's own read carries for the entry.
  const title =
    typeof draft.title === 'string' ? draft.title : (target.data?.title ?? op.entryTitle ?? null);
  const kindWord = kind ? wikiKindWord(kind) : currentTranslator().t('wiki.entryWord');
  // Amend… only where an amend can land: a decision is only ever superseded, and the server refuses its amend
  // (`KIND_SPECS.decision.amendable`). A kind this build does not know keeps the answer, as it always had it.
  const amendable = !kind || !(kind in KIND_SPECS) || KIND_SPECS[kind as WikiKind].amendable;

  const write = useWikiWrite((decisions: WikiDecision[]) => decideWikiChangeset(changeset.id, decisions));
  const toast = useToast();

  // The outcome in the answer's own words, and the entry it was about on the line under it: by the
  // time the toast lands the pager has moved on to the next card. An edit names the entry by the
  // title the owner gave it. The words are what the server RECORDED, read off its answer: an op it
  // could not apply is answered 200 too, recorded `conflict` or `withdrawn` (`wikiDecisionRefusal`),
  // and that is said as the refusal it is, never as the answer's own word.
  const decided = (action: WikiDecision['action'], answer: WikiChangeset, about: string | null | undefined = title) => {
    const refusal = wikiDecisionRefusal(wikiRecordedDecision(answer, op.id), op.op, action);
    if (refusal) toast.error(currentTranslator().t('wiki.decideFailed'), refusal);
    else toast.success(wikiDecidedToast(op.op, action), about ?? undefined);
  };
  const decide = async (decision: WikiDecision) => {
    try {
      const answer = await write.mutateAsync([decision]);
      decided(decision.action, answer);
    } catch (error) {
      toast.error(currentTranslator().t('wiki.decideFailed'), error instanceof Error ? error.message : undefined);
    }
  };

  const [editing, setEditing] = useState(false);
  const [amending, setAmending] = useState(false);
  const [retiring, setRetiring] = useState(false);
  // What Edit opens on. An amend's form waits for the entry it amends, because its title and one line
  // are that entry's with the amend's changes over them.
  const proposed = payload.entry || target.data || target.isError ? proposedText(payload, target.data) : null;
  // Edit's answer, from its form. A refusal is thrown back for the form to show rather than toasted
  // here: the reason is about what the owner typed, and the form keeps that open beside it. An answer
  // the server recorded without applying it is not about the words — the op no longer waits, and the
  // re-read that follows takes its card, and the form in it, away — so it is toasted, as Accept's is.
  const acceptEdited = async (edited: WikiEntryChanges) => {
    const answer = await write.mutateAsync([{ opId: op.id, action: 'edit', edited }]);
    decided('edit', answer, edited.title ?? title);
  };

  const sources = sourcesOf(op);
  const hunks = diffed
    ? wikiChangesDiff((target.data ?? {}) as Record<string, unknown>, changes)
    : [];

  return (
    <div className="approval-card wk-prop" id={wikiReviewItemAnchor(changeset.id, op.seq)}>
      <div className="approval-head">
        <WikiOpChip op={op.op} />
        <span className="kind">{kindWord}</span>
        <span className="by">
          · {currentTranslator().t('wiki.proposedBy')}{' '}
          {changeset.sessionId ? (
            <Link to={`/sessions/${encodeURIComponent(changeset.sessionId)}`}>
              {changeset.rationale ? shortRationale(changeset.rationale) : 'a session'}
            </Link>
          ) : (
            <span>{changeset.origin === 'owner' ? currentTranslator().t('wiki.originOwner') : currentTranslator().t('wiki.historyMaintenance')}</span>
          )}
        </span>
        <span className="age">{relTime(changeset.createdAt)}</span>
      </div>
      <div className="approval-body">
        {changeset.notice && <p className="dim">{changeset.notice}</p>}
        {research && typeof research.verdict === 'string' && research.verdict !== 'escalate' && typeof research.rationale === 'string' && (
          <p><b>Research recommends {research.verdict}</b> · {research.rationale}
            {typeof research.ref === 'string' && <span className="dim"> · {research.source === 'folder' ? currentTranslator().t('wiki.folderLabel') : currentTranslator().t('wiki.repositoryLabel')} {research.ref.slice(0, 12)}</span>}
          </p>
        )}
        {question && (
          <ChallengeQuestion question={question} busy={write.isPending}
            onAnswer={(answer) => void decide({ opId: op.id, action: 'answer', question: question.id, ...answer })} />
        )}
        {challenge && <ChallengeLine reason={payload.reason} anchors={target.data?.anchors} />}
        {op.spotCheck && (
          <p className="wk-spot-check">
            <b>{currentTranslator().t('wiki.spotCheckLabel')}</b> · {wikiSpotCheckNote(op.op)}
          </p>
        )}
        {op.tainted && (
          <div className="wk-warn">
            <GlobalOutlined className="ic" />
            <span>
              <b>{currentTranslator().t('wiki.webDerived')}</b> · {wikiWebDerivedWarning()}
              <a href="#sources">{currentTranslator().t('wiki.showThePages')}</a>
            </span>
          </div>
        )}
        <div className="wk-prop-t">
          {retire ? (
            <>
              {currentTranslator().t('wiki.reviewRetire')} <span className="q">“{title ?? currentTranslator().t('wiki.entryWord')}”</span>
            </>
          ) : (
            (title ?? currentTranslator().t('wiki.entryWord'))
          )}
        </div>

        <div className="wk-pkv">
          {retire ? (
            <>
              <span className="k">{currentTranslator().t('wiki.reasonLabel')}</span>
              <span className="v">{typeof payload.reason === 'string' ? payload.reason : currentTranslator().t('wiki.entryWord')}</span>
              <span className="k">{currentTranslator().t('wiki.evidenceLabel')}</span>
              <span className="v">{sources.length === 0 ? DASH : <WikiSourceList sources={sources} />}</span>
              <span className="k">{currentTranslator().t('wiki.afterLabel')}</span>
              <span className="v">{currentTranslator().t('wiki.afterRetire')}</span>
            </>
          ) : (
            <>
              {hunks.length > 0 ? (
                <span className="v wk-diff-cell">
                  <div className="chat-diff">
                    {hunks.map((hunk) => (
                      <div key={hunk.label}>
                        <div className="diff-hunk">{hunk.label}</div>
                        {hunk.lines.map((line, index) => (
                          <div
                            className={`diff-line ${line.sign === '+' ? 'diff-add' : 'diff-del'}`}
                            key={`${hunk.label}-${index}`}
                          >
                            <span className="diff-ln">{index + 1}</span>
                            <span className="diff-sign">{line.sign}</span>
                            <span className="diff-text">{line.text}</span>
                          </div>
                        ))}
                      </div>
                    ))}
                  </div>
                </span>
              ) : (
                kind &&
                wikiFieldRows(kind as never, draft.fields ?? target.data?.fields).map((row) => (
                  <Fragment key={row.label}>
                    <span className="k">{row.label}</span>
                    <span className="v">
                      {Array.isArray(row.value)
                        ? row.value.map((line, index) => <div key={index}>{line}</div>)
                        : row.value}
                    </span>
                  </Fragment>
                ))
              )}
              <span className="k">{currentTranslator().t('wiki.sectionSources')}</span>
              <span className="v">{sources.length === 0 ? DASH : <WikiSourceList sources={sources} />}</span>
              <span className="k">{currentTranslator().t('wiki.sectionAnchors')}</span>
              <span className="v">
                {anchorsOf(draft, target.data?.anchors).length === 0 ? (
                  DASH
                ) : (
                  <div className="wk-anchors">
                    {anchorsOf(draft, target.data?.anchors).map((anchor, index) => (
                      <div className="wk-anc" key={index}>
                        <WikiAim />
                        <span className="p">{anchor}</span>
                      </div>
                    ))}
                  </div>
                )}
              </span>
              <span className="k">{currentTranslator().t('wiki.similarEntries')}</span>
              <span className="v wk-none">
                {op.similar.length === 0 ? (
                  <>
                    {currentTranslator().t('wiki.similarNone')}
                    {comparedTo !== null && <span className="dim"> · {wikiComparedWith(comparedTo)}</span>}
                  </>
                ) : (
                  op.similar.map((similar) => (
                    <div key={similar.id}>
                      {similar.title} <span className="dim">· {wikiKindWord(similar.kind)}</span>
                    </div>
                  ))
                )}
              </span>
              {challenge && (
                <>
                  <span className="k">{currentTranslator().t('wiki.afterLabel')}</span>
                  <span className="v wk-challenge-after">
                    <div>
                      <b>{currentTranslator().t('wiki.reconfirm')}</b> · {currentTranslator().t('wiki.challengeAfterKeep')}
                    </div>
                    {amendable && (
                      <div>
                        <b>{currentTranslator().t('wiki.amend')}</b> · {currentTranslator().t('wiki.challengeAfterAmend')}
                      </div>
                    )}
                    <div>
                      <b className="wk-danger">{currentTranslator().t('wiki.retire')}</b> · {currentTranslator().t('wiki.challengeAfterRetire')}
                    </div>
                  </span>
                </>
              )}
            </>
          )}
        </div>
      </div>

      <div className="card-actions approval-actions">
        {retire ? (
          <>
            <button
              type="button"
              className="card-action card-action--primary"
              onClick={() => decide({ opId: op.id, action: 'accept' })}
            >
              {currentTranslator().t('wiki.reviewRetire')}
            </button>
            <button
              type="button"
              className="card-action card-action--secondary"
              onClick={() => decide({ opId: op.id, action: 'reject', reason: 'not_true' })}
            >
              {currentTranslator().t('wiki.reviewKeep')}
            </button>
          </>
        ) : challenge ? (
          <>
            <button
              type="button"
              className="card-action card-action--secondary"
              onClick={() => decide({ opId: op.id, action: 'reconfirm' })}
            >
              {currentTranslator().t('wiki.reconfirm')}
            </button>
            {amendable && researchedSummary !== null && (
                <button type="button" className="card-action card-action--secondary"
                  onClick={() => decide({ opId: op.id, action: 'amend', edited: { summary: researchedSummary } })}>
                  Apply researched summary · {researchedSummary}
                </button>
              )}
            {amendable && (
              <button
                type="button"
                className="card-action card-action--secondary"
                onClick={() => setAmending(true)}
                disabled={!target.data}
              >
                {currentTranslator().t('wiki.amendAnswer')}
              </button>
            )}
            {currentResearch?.verdict === 'retire' && typeof currentResearch.rationale === 'string' ? (
              <button type="button" className="card-action card-action--danger"
                onClick={() => decide({ opId: op.id, action: 'retire', note: String(currentResearch.rationale) })}>
                Retire as researched
              </button>
            ) : (
              <button type="button" className="card-action card-action--danger" onClick={() => setRetiring(true)}>
                {currentTranslator().t('wiki.retireAnswer')}
              </button>
            )}
            <span className="grow" />
            {!handled && <span className="note wk-challenge-note">{currentTranslator().t('wiki.challengeWaits')}</span>}
          </>
        ) : (
          <>
            <button
              type="button"
              className="card-action card-action--primary"
              onClick={() => decide({ opId: op.id, action: 'accept' })}
            >
              {currentTranslator().t('wiki.reviewAccept')}
            </button>
            <button
              type="button"
              className="card-action card-action--secondary"
              onClick={() => setEditing(true)}
            >
              {currentTranslator().t('wiki.reviewEdit')}
            </button>
            <Menu
              items={wikiRejectMenu().map(({ reason, label }) => ({
                key: reason,
                label,
                onSelect: () => decide({ opId: op.id, action: 'reject', reason: reason as WikiDecision['reason'] }),
              }))}
              trigger={
                <button type="button" className="card-action card-action--secondary">
                  {currentTranslator().t('wiki.reviewReject')}
                  <DownOutlined className="ic" />
                </button>
              }
            />
            <span className="grow" />
            <span className="note">{op.tainted ? currentTranslator().t('wiki.webDerivedNote') : currentTranslator().t('wiki.acceptNote')}</span>
          </>
        )}
      </div>
      {editing && proposed && (
        <ProposalEditor proposed={proposed} onAccept={acceptEdited} onClose={() => setEditing(false)} />
      )}
      {amending && target.data && (
        <ProposalEditor
          proposed={{ title: target.data.title, summary: target.data.summary }}
          onAccept={async (edited) => {
            const answer = await write.mutateAsync([{ opId: op.id, action: 'amend', edited }]);
            decided('amend', answer, edited.title ?? title);
          }}
          onClose={() => setAmending(false)}
          okText={currentTranslator().t('wiki.amend')}
          note={currentTranslator().t('wiki.amendNote')}
        />
      )}
      {retiring && (
        <ChallengeRetireDialog
          reason={typeof payload.reason === 'string' ? payload.reason : ''}
          onRetire={async (note) => {
            const answer = await write.mutateAsync([{ opId: op.id, action: 'retire', note }]);
            decided('retire', answer);
          }}
          onClose={() => setRetiring(false)}
        />
      )}
    </div>
  );
}

/**
 * A challenge's Retire…: the entry page's own Retire… dialog (`WikiEntryDrawer`), in its words — what retiring
 * does, and that it cannot be undone — with the challenge's reason already in the reason field. The reason goes on
 * the record as the decide's `note`; without one the server writes the challenge's reason itself, so the record is
 * the same and the owner sees it, and may change it, before anything is final. No reason, no Retire, as on the
 * entry's page. Focus starts on Cancel, the safe answer to what cannot be undone, and a refusal stays here.
 */
function ChallengeRetireDialog({
  reason: proposed,
  onRetire,
  onClose,
}: {
  reason: string;
  /** The decide request; it throws what the server refused it with. */
  onRetire: (note: string) => Promise<void>;
  onClose: () => void;
}) {
  useLocale();
  const [reason, setReason] = useState(proposed);
  const [saving, setSaving] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const cancel = useRef<HTMLButtonElement>(null);

  const submit = async () => {
    setSaving(true);
    setRefusal(null);
    try {
      await onRetire(reason.trim());
    } catch (error) {
      setSaving(false);
      setRefusal(error instanceof Error ? error.message : currentTranslator().t('wiki.serverRefused'));
      return;
    }
    onClose();
  };

  return (
    <Dialog
      open
      title={currentTranslator().t('wiki.actionRetire')}
      onClose={onClose}
      initialFocus={cancel}
      className="wk-entry-edit-dialog wk-challenge-retire-dialog"
      footer={
        <>
          <Button ref={cancel} onClick={onClose}>
            {currentTranslator().t('wiki.cancel')}
          </Button>
          <Button
            variant="primary"
            danger
            disabled={reason.trim().length === 0}
            loading={saving}
            onClick={() => void submit()}
          >
            {currentTranslator().t('wiki.retire')}
          </Button>
        </>
      }
    >
      <p className="wk-modal-note">{currentTranslator().t('wiki.retireNote')}</p>
      <Textarea
        rows={6}
        value={reason}
        onChange={(event) => setReason(event.target.value)}
        placeholder={currentTranslator().t('wiki.reasonPlaceholder')}
      />
      {refusal && <Alert type="error" title={refusal} style={{ marginTop: 8 }} />}
    </Dialog>
  );
}

/**
 * Edit on a Review card: the owner's version of the proposal's title and one line, accepted as
 * theirs — the iOS form's twin (`WikiProposalForm`), in the drawer's own dialog and fields.
 *
 * ONLY WHAT CHANGED IS SENT (`wikiEditedChanges`), and with nothing changed the button waits: an edit
 * that changes nothing is an Accept, and sending it as an edit would record the proposer's words as
 * the owner's.
 *
 * A REFUSAL STAYS IN THE FORM, and so does the form: the reason is about this version, and closing
 * would throw away the text it is about.
 */
function ProposalEditor({
  proposed,
  onAccept,
  onClose,
  okText = currentTranslator().t('wiki.reviewAccept'),
  note = currentTranslator().t('wiki.acceptNote'),
}: {
  proposed: { title: string; summary: string };
  /** The decide request; it throws what the server refused it with. */
  onAccept: (edited: WikiEntryChanges) => Promise<void>;
  onClose: () => void;
  /** A challenge's Amend says Amend, and what it does, instead of Accept's words. */
  okText?: string;
  note?: string;
}) {
  useLocale();
  // What the form opened on is what "changed" is measured against, held as it was: a re-read of the
  // entry while the owner types must not turn a field they never touched into an edit.
  const [opened] = useState(proposed);
  const [title, setTitle] = useState(opened.title);
  const [summary, setSummary] = useState(opened.summary);
  const [saving, setSaving] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const edited = wikiEditedChanges(opened, { title, summary });

  const submit = async () => {
    setSaving(true);
    setRefusal(null);
    try {
      await onAccept(edited);
    } catch (error) {
      setSaving(false);
      setRefusal(error instanceof Error ? error.message : currentTranslator().t('wiki.serverRefused'));
      return;
    }
    onClose();
  };

  return (
    <Dialog
      open
      title={okText === currentTranslator().t('wiki.reviewAccept') ? currentTranslator().t('wiki.reviewEdit') : okText}
      onClose={onClose}
      className="wk-proposal-dialog"
      footer={
        <>
          <Button onClick={onClose}>{currentTranslator().t('wiki.cancel')}</Button>
          <Button
            variant="primary"
            disabled={Object.keys(edited).length === 0 || title.trim().length === 0}
            loading={saving}
            onClick={() => void submit()}
          >
            {okText}
          </Button>
        </>
      }
    >
      <p className="wk-modal-note">{note}</p>
      <WikiTitleSummaryFields title={title} summary={summary} onTitle={setTitle} onSummary={setSummary} />
      {refusal && <Alert type="error" title={refusal} style={{ marginTop: 8 }} />}
    </Dialog>
  );
}

/**
 * What a challenge is about, in the amber line a Web-derived card wears: each anchor whose last check
 * found it changed or missing — `symbol foo in src/a.ts`, `path …`, `commit …` — and the commit it was
 * checked on. A challenge a session filed about something else is said with its own reason.
 */
function ChallengeLine({ reason, anchors }: { reason: unknown; anchors: WikiAnchor[] | undefined }) {
  useLocale();
  const broken = wikiBrokenAnchors(anchors);
  const ref = wikiChallengeRef(anchors);
  return (
    <div className="wk-warn wk-challenge-line">
      <AimOutlined className="ic" />
      <span>
        {broken.length > 0 ? (
          <>
            {broken.map((anchor, index) => (
              <span key={`${anchor.label}-${index}`}>
                {index > 0 && '; '}
                <b>{anchor.state === 'changed' ? currentTranslator().t('wiki.anchorChanged') : currentTranslator().t('wiki.anchorMissing')}</b> · {anchor.label}
              </span>
            ))}
            {ref && <span className="dim"> · {wikiCheckedOnMain(ref)}</span>}
          </>
        ) : (
          <>
            <b>{currentTranslator().t('wiki.challenged')}</b> · {typeof reason === 'string' ? reason : currentTranslator().t('wiki.challengeWaits')}
          </>
        )}
      </span>
    </div>
  );
}

/**
 * The title and one line a proposal would leave its entry with: an add's or a supersede's own draft,
 * else the entry the op names with the op's changes over it — the iOS form's reading.
 */
function proposedText(
  payload: Record<string, unknown>,
  entry: { title: string; summary: string } | undefined,
): { title: string; summary: string } {
  const over = (payload.entry ?? payload.changes ?? {}) as Record<string, unknown>;
  return {
    title: typeof over.title === 'string' ? over.title : (entry?.title ?? ''),
    summary: typeof over.summary === 'string' ? over.summary : (entry?.summary ?? ''),
  };
}

/** The op's chip, in the contract's own words. A supersede is the card's AMEND. */
function WikiOpChip({ op }: { op: string }) {
  useLocale();
  const tone = op === 'add' ? 'add' : op === 'amend' || op === 'supersede' ? 'amend' : 'retire';
  return <span className={`wk-op ${tone}`}>{op === 'supersede' ? 'AMEND' : op.toUpperCase()}</span>;
}

/** The sources an op cites. A proposal stores them as they were submitted, before they were resolved. */
function sourcesOf(op: WikiChangesetOp): WikiSource[] {
  const payload = wikiOpPayload(op);
  const raw = Array.isArray(payload.sources) ? payload.sources : [];
  return raw.map((source, index) => {
    const row = (source ?? {}) as Record<string, unknown>;
    return {
      id: `${op.id}-${index}`,
      kind: (typeof row.kind === 'string' ? row.kind : 'note') as WikiSource['kind'],
      ref: typeof row.ref === 'string' ? row.ref : '',
      locator: (row.locator ?? {}) as Record<string, unknown>,
      quote: typeof row.quote === 'string' ? row.quote : null,
      quoteVerified: false,
      state: 'live',
      tainted: false,
      createdAt: '',
    } as WikiSource;
  });
}

/** The anchor lines a draft would carry, or the ones the entry already has. */
function anchorsOf(draft: Record<string, unknown>, fallback: unknown): string[] {
  const raw = Array.isArray(draft.anchors) ? draft.anchors : Array.isArray(fallback) ? fallback : [];
  return raw.flatMap((anchor) => {
    const row = (anchor ?? {}) as Record<string, unknown>;
    const path = typeof row.path === 'string' ? row.path : null;
    if (path) return [typeof row.symbol === 'string' ? `${path} · ${row.symbol}` : path];
    if (typeof row.sha === 'string') return [row.sha];
    if (typeof row.command === 'string') return [row.command];
    if (typeof row.ref === 'string') return [row.ref];
    return [];
  });
}

function shortRationale(rationale: string): string {
  const trimmed = rationale.trim();
  return trimmed.length > 48 ? `${trimmed.slice(0, 47)}…` : trimmed;
}


const DASH = '—';
