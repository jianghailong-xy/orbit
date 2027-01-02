import { useEffect, useMemo, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { defaultUrlTransform, type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { CheckOutlined, CloseOutlined, EditOutlined, FileTextOutlined, RightOutlined } from '@ant-design/icons';
import { HELP_ASK_IMAGES, guideObjectLabel, type GuideActionCard, type GuideCheck, type GuideFeedbackCard, type GuideReplyCard, type HelpAskGuideContext, type HelpAskPage } from '@orbit/shared';
import Markdown from '../Markdown';
import { fetchOwnAttachmentObjectUrl, uploadOwnAttachment } from '../../api';
import { AttachmentImage, AttachmentResolverContext } from '../Transcript';
import { SessionComposer, useComposerImages, type ComposerImage } from '../WorkspaceView';
import { forThisPage, routeLabel } from '../../lib/help/drawerArticles';
import { askAnswerId, useHelpVote } from '../../lib/help/helpFeedback';
import { useHelpLanguage } from '../../lib/help/helpLanguage';
import { helpArticlePath, helpIndexQuery } from '../../lib/help/helpQueries';
import { resolveOrbitLink } from '../../lib/help/helpContent';
import {
  HELP_ASK_QUESTION_CHARS,
  askExchanges,
  askPage,
  actionUnder,
  checksUnder,
  citationOf,
  createHelpAsk,
  feedbackUnder,
  followUpHelpAsk,
  helpAskQuery,
  parseAnswer,
  parseDraft,
  replyUnder,
  suggestedQuestions,
  type AskExchange,
  type AskSource,
} from '../../lib/help/helpAsk';
import { useHelpAccount } from '../../lib/help/useHelpAccount';
import {
  askYourAdmin,
  helpAskStuckQuery,
  recordStuck,
} from '../../lib/help/stillStuck';
import { useVisibleHelpErrors } from '../../lib/help/useVisibleHelpErrors';
import { useLocale } from '../../lib/locale';
import { meQuery, runnersQuery } from '../../lib/queries';
import { runnerIsOffline, type AttentionRunner } from '../../lib/runnerAttention';
import { useToast } from '../../lib/toast';
import { GuideActionView, GuideCommandCard } from './GuideActions';
import { GuideCheckOfferCard, GuideCheckView } from './GuideChecks';
import { GuideFeedbackView } from './GuideFeedback';
import { GuideReplyView } from './GuideReply';
import './HelpAsk.css';

type ComposerSelection = { start: number; end: number; direction: 'forward' | 'backward' | 'none' };

export type ComposerAutoFocus = (field: HTMLTextAreaElement | null, state: { disabled: boolean }) => void;

export function isCoarsePointer(): boolean {
  return typeof window !== 'undefined' && !!window.matchMedia?.('(pointer: coarse)').matches;
}

/**
 * The images staged in an Ask's composer (guide-in-ask board 09 part 3): uploaded as they are pasted or dropped, at most
 * HELP_ASK_IMAGES to a message. The line beside Send says where they go while there are any.
 */
function useAskImages(images: ComposerImage[], setImages: Dispatch<SetStateAction<ComposerImage[]>>) {
  const { t } = useLocale();
  const toast = useToast();
  const { addImage, removeImage } = useComposerImages(true, undefined, setImages, { upload: uploadOwnAttachment, imagesOnly: true });
  // Counted ahead of the render, as one paste can bring several.
  const shown = useRef(0);
  const count = useRef(0);
  shown.current = images.length;
  count.current = Math.max(count.current, images.length);
  const add = async (file: File) => {
    if (count.current >= HELP_ASK_IMAGES) {
      toast.error(t('common.helpAskTooManyImages', { count: String(HELP_ASK_IMAGES) }));
      return;
    }
    count.current += 1;
    await addImage(file);
    // Uploaded, refused or failed: what is staged is what counts again.
    count.current = shown.current;
  };
  const clear = () => {
    for (const image of images) if (image.previewUrl) URL.revokeObjectURL(image.previewUrl);
    setImages([]);
    count.current = 0;
  };
  return {
    ids: images.flatMap((image) => (image.id ? [image.id] : [])),
    uploading: images.some((image) => image.status === 'uploading'),
    clear,
    composer: {
      images,
      addImage: add,
      removeImage: (uid: string) => { removeImage(uid); count.current = Math.max(0, shown.current - 1); },
      readOnlyLine: t(images.length > 0 ? 'common.helpAskImagesLine' : 'common.helpAskReadOnly'),
    },
  };
}

/**
 * A new conversation in the guide's panel (docs/mocks/guide-in-ask 04 ④; help-center board 02 ①): the guide says
 * what it does, suggested questions from the page and its errors, and the composer with the page attached as a chip.
 * The server answers on its own DeepSeek key; the person only asks. `query` is a question handed over from a Help
 * center search, `article` the article "Ask the assistant about this" was pressed on.
 */
export function NewAsk({
  query,
  article,
  setupQuestions,
  pageChip = true,
  guide,
  draftText,
  onDraftTextChange,
  draftImages,
  onDraftImagesChange,
  draftSelection,
  onDraftSelectionChange,
  sending: sendingState,
  onSendingChange,
  chipRemoved,
  onChipRemovedChange,
  onAutoFocus,
  onAsked,
}: {
  query: string | null;
  article: string | null;
  setupQuestions?: string[];
  /** The composer's removable page tag; the first-run page's composer goes without it (board
   *  guide-in-ask/05), while the page still rides with the question. */
  pageChip?: boolean;
  /** Present when embedded inside an onboarding page (/guide or /get-started). */
  guide?: HelpAskGuideContext | null;
  /** Optional owner for drafts that must outlive this component's portal mount. */
  draftText?: string;
  onDraftTextChange?: Dispatch<SetStateAction<string>>;
  draftImages?: ComposerImage[];
  onDraftImagesChange?: Dispatch<SetStateAction<ComposerImage[]>>;
  draftSelection?: ComposerSelection;
  onDraftSelectionChange?: (selection: ComposerSelection) => void;
  sending?: boolean;
  onSendingChange?: (sending: boolean) => void;
  chipRemoved?: boolean;
  onChipRemovedChange?: (removed: boolean) => void;
  /** Side-panel focus coordinator: focuses once per user opening rather than per portal mount. */
  onAutoFocus?: ComposerAutoFocus;
  onAsked: (askId: string) => void;
}) {
  const locale = useLocale();
  const { t } = locale;
  const { pathname } = useLocation();
  const me = useQuery(meQuery());
  const firstName = me.data?.name?.trim().split(/\s+/u)[0];
  const errors = useVisibleHelpErrors();
  const { language } = useHelpLanguage();
  const index = useQuery(helpIndexQuery(language));
  const runners = useQuery(runnersQuery());
  const articles = index.data?.articles ?? [];
  const handed = article ? articles.find((a) => a.slug === article) : undefined;
  const [localChipOff, setLocalChipOff] = useState(false);
  const chipOff = chipRemoved ?? localChipOff;
  const setChipOff: Dispatch<SetStateAction<boolean>> = (next) => {
    const removed = typeof next === 'function' ? next(chipOff) : next;
    if (onChipRemovedChange) onChipRemovedChange(removed);
    else setLocalChipOff(removed);
  };
  const page: HelpAskPage | null = chipOff
    ? null
    : handed
      ? askPage(helpArticlePath(handed), t('common.helpAskArticleChip', { title: handed.title }), [])
      : askPage(pathname, routeLabel(pathname, locale), errors);
  const qc = useQueryClient();
  const toast = useToast();
  const [localText, setLocalText] = useState(() => (query ?? '').slice(0, HELP_ASK_QUESTION_CHARS));
  const text = draftText ?? localText;
  const setText: Dispatch<SetStateAction<string>> = onDraftTextChange ?? setLocalText;
  const [localImages, setLocalImages] = useState<ComposerImage[]>([]);
  const staged = useAskImages(draftImages ?? localImages, onDraftImagesChange ?? setLocalImages);
  const [localSelection, setLocalSelection] = useState<ComposerSelection>({ start: text.length, end: text.length, direction: 'none' });
  const selection = draftSelection ?? localSelection;
  const setSelection = onDraftSelectionChange ?? setLocalSelection;
  const [localSending, setLocalSending] = useState(false);
  const sending = onSendingChange ? (sendingState ?? false) : localSending;
  const setSending = onSendingChange ?? setLocalSending;
  const composer = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (draftText === undefined) setLocalText((query ?? '').slice(0, HELP_ASK_QUESTION_CHARS));
  }, [draftText, query]);
  useEffect(() => {
    onAutoFocus?.(composer.current, { disabled: false });
  }, [onAutoFocus, query]);
  const restoreSelection = () => {
    const field = composer.current;
    if (!field || field.ownerDocument.activeElement !== field) return;
    field.setSelectionRange(Math.min(selection.start, field.value.length), Math.min(selection.end, field.value.length), selection.direction);
  };

  // What was handed over, on the pane, as the Help center's links read it back.
  const handedOver = { 'data-help-query': query ?? undefined, 'data-help-article': article ?? undefined };
  const now = Date.now();
  const offlineRunner = ((runners.data ?? []) as Array<AttentionRunner & { name: string; displayName?: string | null }>)
    .find((r) => runnerIsOffline(r, now));
  const offline = offlineRunner ? offlineRunner.displayName?.trim() || offlineRunner.name : null;
  const questions = setupQuestions ?? suggestedQuestions(
    {
      errors,
      articles,
      pageArticles: forThisPage(articles, pathname, errors).map((row) => row.article),
      offlineMachine: offline,
    },
    t,
  );
  const ask = async (content: string, fromComposer = false) => {
    const words = content.trim();
    if (!words || sending || (fromComposer && staged.uploading)) return;
    setSending(true);
    try {
      const surface = handed ? 'article' : pathname === '/help' || pathname.startsWith('/help/') ? 'help-center' : 'drawer';
      const made = await createHelpAsk({
        content: words,
        page,
        ...(guide ? { guide } : {}),
        surface,
        ...(fromComposer && staged.ids.length > 0 ? { attachmentIds: staged.ids } : {}),
      });
      if (fromComposer) {
        setText((current) => current === content ? '' : current);
        staged.clear();
      }
      void qc.invalidateQueries({ queryKey: ['help', 'ask', 'list'] });
      onAsked(made.id);
    } catch (error) {
      toast.error((error as Error).message || t('common.helpAskSendError'));
    } finally {
      setSending(false);
    }
  };
  return (
    <div className="help-ask-pane" data-help-pane="ask" {...handedOver}>
      <div className="help-ask-scroll">
        {!setupQuestions && <div className="help-ask-hero">
          <h3>{firstName ? t('common.helpAskGreeting', { name: firstName }) : t('common.helpAskHeroTitle')}</h3>
          <p>
            {t('common.helpAskHeroDesc')}
          </p>
        </div>}
        <div className="help-ask-suggestions" role="group" aria-label={t('common.helpAskSuggestionsAria')}>
          {questions.map((q) => (
            <button key={q} type="button" className="help-ask-suggestion" disabled={sending} onClick={() => void ask(q)}>
              {q}
            </button>
          ))}
        </div>
      </div>
      <SessionComposer
        role="assistant"
        text={text}
        setText={setText}
        taRef={composer}
        onSelectionChange={setSelection}
        onFocus={restoreSelection}
        attachmentsBefore={
          pageChip && page
            ? assistantChip(
                {
                  label: page.label,
                  icon: handed ? <FileTextOutlined className="composer-file-icon" /> : undefined,
                  onRemove: () => setChipOff(true),
                },
                t('common.helpAskRemoveChipAria', { label: page.label }),
              )
            : null
        }
        composerPlaceholder={t('common.helpAskPlaceholder')}
        composerDisabled={false}
        maxLength={HELP_ASK_QUESTION_CHARS}
        {...staged.composer}
        canSend={!!text.trim() && !sending && !staged.uploading}
        sending={sending}
        onSend={() => void ask(text, true)}
      />
    </div>
  );
}

/** The removable context chip in `SessionComposer`'s attachment row (current page, article or failed object). */
function assistantChip(
  chip: { label: string; icon?: ReactNode; onRemove: () => void } | null,
  removeLabel: string,
): ReactNode {
  if (!chip) return null;
  return (
    <span className="composer-pill composer-file" data-help-ask-chip>
      {chip.icon ?? <span className="help-ask-chip-page" aria-hidden />}
      <span className="composer-file-name">{chip.label}</span>
      <button type="button" className="composer-file-remove" aria-label={removeLabel} onClick={chip.onRemove}>
        <CloseOutlined />
      </button>
    </span>
  );
}

/**
 * One Ask as a conversation (board 02 ②): each question, the answer with its [n] chips, the source list, the link
 * buttons, and "Did this answer it?" — whose No opens the slot the Still stuck card fills. A follow-up is the next
 * question of the same Ask. Drawn in the guide's panel and on /help → Your questions.
 */
export function AskConversation({
  askId,
  guide,
  embedded = false,
  draftText,
  onDraftTextChange,
  draftImages,
  onDraftImagesChange,
  draftSelection,
  onDraftSelectionChange,
  sending: sendingState,
  onSendingChange,
  onAutoFocus,
  onDetach,
  onOpenArticle,
}: {
  askId: string;
  /** Present when embedded inside an onboarding page (/guide or /get-started). */
  guide?: HelpAskGuideContext | null;
  /** True when rendered inline inside an onboarding thread: omits the duplicate question header. */
  embedded?: boolean;
  /** Optional owner for drafts that must outlive this component's portal mount. */
  draftText?: string;
  onDraftTextChange?: Dispatch<SetStateAction<string>>;
  draftImages?: ComposerImage[];
  onDraftImagesChange?: Dispatch<SetStateAction<ComposerImage[]>>;
  draftSelection?: ComposerSelection;
  onDraftSelectionChange?: (selection: ComposerSelection) => void;
  sending?: boolean;
  onSendingChange?: (sending: boolean) => void;
  onAutoFocus?: ComposerAutoFocus;
  onDetach?: () => void;
  onOpenArticle: (slug: string, path: string) => void;
}) {
  const { t } = useLocale();
  const conversation = useQuery(helpAskQuery(askId));
  const qc = useQueryClient();
  const data = conversation.data;
  const exchanges = useMemo(() => askExchanges(data?.messages ?? []), [data?.messages]);
  const checks = data?.checks ?? [];
  const toast = useToast();
  const [localText, setLocalText] = useState('');
  const text = draftText ?? localText;
  const setText: Dispatch<SetStateAction<string>> = onDraftTextChange ?? setLocalText;
  const [localImages, setLocalImages] = useState<ComposerImage[]>([]);
  const staged = useAskImages(draftImages ?? localImages, onDraftImagesChange ?? setLocalImages);
  const [localSelection, setLocalSelection] = useState<ComposerSelection>({ start: 0, end: 0, direction: 'none' });
  const selection = draftSelection ?? localSelection;
  const setSelection = onDraftSelectionChange ?? setLocalSelection;
  const [localSending, setLocalSending] = useState(false);
  const sending = onSendingChange ? (sendingState ?? false) : localSending;
  const setSending = onSendingChange ?? setLocalSending;
  const bottom = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const working = data?.status === 'working';
  const composerDisabled = working || !data;
  const chipLabel = data?.failure && onDetach ? guideObjectLabel(data.failure, t) : null;
  useEffect(() => {
    onAutoFocus?.(composer.current, { disabled: composerDisabled });
  }, [askId, onAutoFocus, composerDisabled]);
  const restoreSelection = () => {
    const field = composer.current;
    if (!field || field.ownerDocument.activeElement !== field) return;
    field.setSelectionRange(Math.min(selection.start, field.value.length), Math.min(selection.end, field.value.length), selection.direction);
  };
  const draft = working ? data?.draft : undefined;
  // Whether the person is at the end of the conversation: the answer is followed as it is written only then.
  const atEnd = useRef(true);
  useEffect(() => {
    bottom.current?.scrollIntoView?.({ block: 'end' });
  }, [exchanges.length, checks.length]);
  // Down to the newest words, and once more when the answer ends and "Did this answer it?" appears under it.
  useEffect(() => {
    if (atEnd.current) bottom.current?.scrollIntoView?.({ block: 'end' });
  }, [working, draft]);
  const followUp = async () => {
    const sentText = text;
    const words = text.trim();
    if (!words || composerDisabled || sending || staged.uploading) return;
    setSending(true);
    try {
      const next = await followUpHelpAsk(askId, words, staged.ids, guide);
      setText((current) => current === sentText ? '' : current);
      staged.clear();
      qc.setQueryData(helpAskQuery(askId).queryKey, next);
      void qc.invalidateQueries({ queryKey: ['help', 'ask', 'list'] });
    } catch (error) {
      toast.error((error as Error).message || t('common.helpAskFollowUpError'));
    } finally {
      setSending(false);
    }
  };
  return (
    <div
      className="help-ask-pane"
      data-help-pane="ask"
      data-help-ask-session={askId}
      data-help-embedded={embedded ? '' : undefined}
    >
      {!embedded && (
        <div className="help-ask-head">
          <div className="help-ask-head-text">
            <div className="help-ask-title">{data?.title ?? exchanges[0]?.question ?? t('common.helpDrawerTabAsk')}</div>
            {data?.failure && (
              <div data-help-failure-kind={data.failure.failureKind ?? 'unknown'}>
                {data.failure.failureKind ? t('common.helpAskClassifiedCause', { cause: data.failure.failureKind.toLowerCase().replace(/[._-]/g, ' ') }) : t('common.helpAskUnclassifiedCause')}
              </div>
            )}
          </div>
        </div>
      )}
      <div
        className="help-ask-scroll help-ask-thread"
        onScroll={({ currentTarget: el }) => { atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40; }}
      >
        {/* An Ask's images are in the person's own account, whichever one the tab is in. */}
        <AttachmentResolverContext.Provider value={fetchOwnAttachmentObjectUrl}>
        {exchanges.map((ex, i) => (
          <Exchange
            key={ex.index}
            askId={askId}
            exchange={ex}
            working={i === exchanges.length - 1 && working}
            draft={i === exchanges.length - 1 ? draft : undefined}
            last={i === exchanges.length - 1}
            checks={checksUnder(checks, exchanges, i)}
            action={actionUnder(data?.actions ?? [], ex)}
            feedback={feedbackUnder(data?.feedback ?? [], ex)}
            lastFeedbackId={data?.feedback?.at(-1)?.id}
            reply={replyUnder(data?.replies ?? [], ex)}
            lastReplyId={data?.replies?.at(-1)?.id}
            pageLabel={data?.page?.label ?? null}
            onOpenArticle={onOpenArticle}
            unknownCause={!!data?.failure && !data.failure.failureKind && i === 0}
            stillStuck={
              <StillStuck
                askId={askId}
                onTellIt={() => composer.current?.focus()}
              />
            }
          />
        ))}
        </AttachmentResolverContext.Provider>
        {conversation.isError && <div className="help-ask-error">{(conversation.error as Error).message || t('common.helpAskReadError')}</div>}
        <div ref={bottom} />
      </div>
      <SessionComposer
        role="assistant"
        text={text}
        setText={setText}
        taRef={composer}
        onSelectionChange={setSelection}
        onFocus={restoreSelection}
        attachmentsBefore={
          chipLabel && onDetach
            ? assistantChip(
                { label: chipLabel, onRemove: onDetach },
                t('common.helpAskRemoveChipAria', { label: chipLabel }),
              )
            : null
        }
        composerPlaceholder={t('common.helpAskFollowUpPlaceholder')}
        composerDisabled={composerDisabled}
        maxLength={HELP_ASK_QUESTION_CHARS}
        {...staged.composer}
        canSend={!!text.trim() && !composerDisabled && !sending && !staged.uploading}
        sending={sending}
        onSend={() => void followUp()}
      />
    </div>
  );
}

function Exchange({
  askId,
  exchange,
  working,
  draft,
  last,
  checks,
  action,
  feedback,
  lastFeedbackId,
  reply,
  lastReplyId,
  pageLabel,
  unknownCause,
  onOpenArticle,
  stillStuck,
}: {
  askId: string;
  exchange: AskExchange;
  working: boolean;
  /** The answer as far as it is written, while `working`. */
  draft: string | undefined;
  last: boolean;
  /** The machine checks collected after this question, drawn under its answer. */
  checks: readonly GuideCheck[];
  /** The card this answer proposed that waits for, or had, the owner's decision. */
  action: GuideActionCard | null;
  /** The Send feedback card this answer offered. */
  feedback: GuideFeedbackCard | null;
  /** The conversation's newest Send feedback card. */
  lastFeedbackId: string | undefined;
  /** The reply to a report this answer drafted. */
  reply: GuideReplyCard | null;
  /** The conversation's newest drafted reply. */
  lastReplyId: string | undefined;
  /** What the page this Ask was opened from is called, for the card to name. */
  pageLabel: string | null;
  unknownCause: boolean;
  onOpenArticle: (slug: string, path: string) => void;
  /** The Still stuck card, shown under the last answer once it is answered No. */
  stillStuck: ReactNode;
}) {
  const { t } = useLocale();
  const { vote: verdict, choose: setVerdict } = useHelpVote('answer', askAnswerId(askId, exchange.index));
  const text = exchange.answer;
  const parsed = useMemo(() => (draft ? parseDraft(draft) : parseAnswer(text)), [draft, text]);
  const sentReport = feedback?.state === 'sent' || reply?.state === 'sent';
  return (
    <div className="help-ask-exchange">
      <div className="help-ask-question">
        {exchange.images.length > 0 && (
          <div className="help-ask-images">{exchange.images.map((id) => <AttachmentImage key={id} id={id} variant="chip" />)}</div>
        )}
        {exchange.question}
      </div>
      {text || (draft && parsed.body) ? (
        <AskAnswer parsed={parsed} onOpenArticle={onOpenArticle} />
      ) : working ? (
        <div className="help-ask-working">{t('common.helpAskLooking')}</div>
      ) : exchange.error ? (
        <div className="help-ask-error">{exchange.error}</div>
      ) : null}
      {/* The answer's one proposal: an offer to check a machine, while it is the newest answer and nothing was collected from it. */}
      {last && !working && exchange.card?.kind === 'check-machine' && checks.length === 0 && (
        <GuideCheckOfferCard askId={askId} offer={exchange.card.offer} />
      )}
      {checks.map((check) => (
        <GuideCheckView key={check.id} askId={askId} check={check} busy={working} />
      ))}
      {exchange.card?.kind === 'copy-command' && <GuideCommandCard card={exchange.card} />}
      {action && <GuideActionView askId={askId} action={action} />}
      {feedback && <GuideFeedbackView key={feedback.id} askId={askId} card={feedback} pageLabel={pageLabel} superseded={feedback.id !== lastFeedbackId} />}
      {reply && <GuideReplyView key={reply.id} askId={askId} card={reply} superseded={reply.id !== lastReplyId} />}
      {/* Under a sent report it would read as "is the bug fixed?". */}
      {last && !working && text && !sentReport && (
        <div className="help-ask-verdict">
          <span>{t('common.helpAskDidThisAnswer')}</span>
          <button type="button" aria-pressed={verdict === 'yes'} onClick={() => setVerdict('yes')}>{t('common.helpYes')}</button>
          <button type="button" aria-pressed={verdict === 'no'} onClick={() => setVerdict('no')}>{t('common.helpNo')}</button>
        </div>
      )}
      {last && !working && (unknownCause || (verdict === 'no' && !sentReport)) && stillStuck}
    </div>
  );
}

/** Two letters for the admin's mark: "Alex Li" → "AL". */
const initialsOf = (name: string) =>
  name.trim().split(/\s+/u).slice(0, 2).map((w) => w.charAt(0).toUpperCase()).join('') || '?';

/**
 * Still stuck (board 02 ② right frame, side note 5): under an answer the person said No to. Tell it what's still
 * wrong puts the cursor in this Ask's own composer; Ask your admin — to a person who is not an admin — has the server
 * send the conversation to an admin as a task in their list.
 */
function StillStuck({
  askId,
  onTellIt,
}: {
  askId: string;
  onTellIt: () => void;
}) {
  const { t } = useLocale();
  const stuck = useQuery(helpAskStuckQuery(askId));
  const qc = useQueryClient();
  const toast = useToast();
  const [sent, setSent] = useState<{ adminName: string } | null>(null);
  const [sending, setSending] = useState(false);
  const data = stuck.data;
  const withAdmin = sent ?? data?.sentToAdmin ?? null;
  const sendToAdmin = async () => {
    if (sending || withAdmin) return;
    setSending(true);
    try {
      const made = await askYourAdmin(askId);
      setSent({ adminName: made.adminName });
      void qc.invalidateQueries({ queryKey: ['help', 'ask', 'stuck', askId] });
      void qc.invalidateQueries({ queryKey: ['help', 'ask', 'list'] });
    } catch (error) {
      toast.error((error as Error).message || t('common.helpStuckAdminError'));
    } finally {
      setSending(false);
    }
  };
  return (
    <div className="help-ask-still-stuck" data-help-still-stuck>
      <div className="help-ask-stuck-card">
        <div className="help-ask-stuck-head">
          <div className="help-ask-stuck-title">{t('common.helpStuckTitle')}</div>
          <div className="help-ask-stuck-sub">{t('common.helpStuckSub')}</div>
        </div>
        <button type="button" className="help-ask-stuck-row" data-row-focus="" data-help-stuck="retry" onClick={() => {
          recordStuck(askId, 'retry');
          onTellIt();
        }}>
          <span className="help-ask-stuck-icon" aria-hidden><EditOutlined /></span>
          <span className="help-ask-stuck-text"><span>{t('common.helpStuckRetry')}</span></span>
          <RightOutlined className="help-ask-stuck-chevron" />
        </button>
        {data?.admin && (
          <button
            type="button"
            className="help-ask-stuck-row"
            data-row-focus=""
            data-help-stuck="admin"
            disabled={sending || !!withAdmin}
            onClick={() => void sendToAdmin()}
          >
            <span className="help-ask-stuck-icon is-person" aria-hidden>{initialsOf(withAdmin?.adminName ?? data.admin.name)}</span>
            <span className="help-ask-stuck-text">
              <span>{t('common.helpStuckAskAdmin')}</span>
              <span className="help-ask-stuck-note">
                {withAdmin
                  ? t('common.helpStuckSentToAdmin', { name: withAdmin.adminName })
                  : sending
                    ? t('common.helpStuckSendingToAdmin', { name: data.admin.name })
                    : t('common.helpStuckAdminHint', { name: data.admin.name })}
              </span>
            </span>
            {withAdmin ? <CheckOutlined className="help-ask-stuck-chevron" /> : <RightOutlined className="help-ask-stuck-chevron" />}
          </button>
        )}
      </div>
    </div>
  );
}

/** Keeps the answer's own schemes for the components below; every other URL goes through the safe transform. */
const keepAskLinks = (url: string) => (url.startsWith('cite:') || url.startsWith('orbit:/') ? url : defaultUrlTransform(url));

function AskAnswer({ parsed, onOpenArticle }: { parsed: ReturnType<typeof parseAnswer>; onOpenArticle: (slug: string, path: string) => void }) {
  const { t } = useLocale();
  const navigate = useNavigate();
  const account = useHelpAccount();
  const bySource = new Map<number, AskSource>(parsed.sources.map((s) => [s.n, s]));
  const components: Components = {
    a: ({ href, children }) => {
      const n = citationOf(href);
      if (n !== null) {
        const source = bySource.get(n);
        return (
          <button
            type="button"
            className="help-ask-cite"
            aria-label={source ? t('common.helpAskSourceTitled', { n: String(n), title: source.title }) : t('common.helpAskSourceNumber', { n: String(n) })}
            onClick={() => source && onOpenArticle(source.slug, source.path)}
          >
            {n}
          </button>
        );
      }
      if (typeof href === 'string' && /^https?:\/\//u.test(href)) {
        return <a href={href} target="_blank" rel="noreferrer">{children}</a>;
      }
      return <>{children}</>;
    },
  };
  const buttons = parsed.buttons
    .map((b) => ({ ...b, to: resolveOrbitLink(b.href, account.links) }))
    .filter((b): b is typeof b & { to: string } => !!b.to);
  return (
    <div className="help-ask-answer">
      <div className="help-ask-answer-body md">
        <Markdown remarkPlugins={[remarkGfm]} urlTransform={keepAskLinks} components={components}>
          {parsed.body}
        </Markdown>
      </div>
      {parsed.sources.length > 0 && (
        <ol className="help-ask-sources" aria-label={t('common.helpAskSourcesAria')}>
          {parsed.sources.map((s) => (
            <li key={s.n}>
              <span className="help-ask-cite is-static" aria-hidden>{s.n}</span>
              <button type="button" className="help-ask-source" onClick={() => onOpenArticle(s.slug, s.path)}>
                {s.title}
              </button>
            </li>
          ))}
        </ol>
      )}
      {buttons.length > 0 && (
        <div className="help-ask-buttons">
          {buttons.map((b) => (
            <button
              key={b.href}
              type="button"
              className="help-ask-button"
              data-orbit-link={b.href}
              onClick={() => navigate(b.to)}
            >
              {b.label} ›
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
