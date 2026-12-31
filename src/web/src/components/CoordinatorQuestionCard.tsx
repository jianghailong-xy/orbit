import { useContext, useEffect, useState, type ComponentProps, type JSX, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import {
  CheckCircleFilled,
  ClockCircleOutlined,
  EyeOutlined,
  PaperClipOutlined,
  QuestionCircleFilled,
  RightOutlined,
  UpOutlined,
  RollbackOutlined,
} from '@ant-design/icons';
import Markdown from './Markdown';
import remarkGfm from 'remark-gfm';
import {
  t as englishT,
  type CoordinatorQuestion,
  type ProjectClosedQuestion,
  type ProjectOpenItemRow,
  type ProjectOpenItemsView,
  type createTranslator,
} from '@orbit/shared';
import { CardActionButton, CardActions } from './CardAction';
import { decisionReceiptTime } from './EvidenceDecisionCard';
import { ReviewCard } from './ReviewCard';
import { AttachmentFile } from './Transcript';
import { Alert } from './ui/Alert';
import { Image } from './ui/Image';
import { Textarea } from './ui/Textarea';
import { RefusedAnswerFoot, useOwnerCardTranslation } from './TranslationParts';
import { api } from '../api';
import { AttachmentResolverContext } from '../lib/attachmentResolver';
import { answerRefusedUntranslated } from '../lib/translation';
import { placeTimelineMarker, type ReceiptPlacement, type TimelinePlacementInput } from '../lib/decisionReceipt';
import { rehypeCodeWords } from '../lib/codeWords';
import { ReferenceLink, gapClass, referenceUrlTransform, rehypeReferenceGaps } from '../lib/markdownLinks';
import { markdownToPlainText } from '../lib/markdownText';
import { projectOpenItemsQuery } from '../lib/queries';
import { cardAgo } from '../lib/cardAgo';
import { chatRefusalLabel, coordinatorChatPath, itemChat, type CoordinatorChatSubject } from '../lib/coordinatorChat';
import { useLocale } from '../lib/locale';
import { streamPoll } from '../lib/listBudget';
import { Tooltip, TEXT_TOOLTIP_DELAY_MS } from './ui/Tooltip';
import { DECIDED_BY_READER, type DecidedBy, myId, useDecidedBy } from '../lib/teamAccount';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/**
 * The question a project's coordinator put to the account owner, as a card (mock 5,
 * `docs/mocks/project-progress/05-exceptions-questions.html`; contract §5.2).
 *
 * WHY A CARD AND NOT A MESSAGE. A coordinator that needs the owner to decide something used to say
 * so in its transcript, where it was a paragraph among the paragraphs it writes itself — the owner
 * had to be reading that conversation at that moment to find it, and nothing recorded that an
 * answer was owed. The question is a durable item with the owner on it (`project_open_item`,
 * kind `COORDINATOR_QUESTION`), so it is drawn where the owner already looks: on the project page
 * beside everything else waiting for them, and in the coordinator's own conversation. Both are this
 * one component reading the one door — a second implementation of the same card is a second place
 * for the wording to drift.
 *
 * WHY IT SAYS WHERE IT CAME FROM. `FROM COORDINATOR`, in the mark the criteria card already uses
 * for the same purpose: an agent's turn can write anything into a conversation, so a card asking
 * the owner to decide has to say that the platform filed it and which coordinator asked.
 *
 * NOTHING HERE DECIDES WHO MAY ANSWER. The answer door takes the owner's own credential and
 * refuses an acting session (§5.2 R10); this draws what that door serves and posts to it.
 *
 * WHY THE OPTIONS END WITH "OTHER". The door has always taken words alone, and the box beside the
 * options has always been able to carry them — but a box beside a CHOSEN option reads as a note on
 * it, and that is how a coordinator received "none of these fits" as agreement with the
 * recommendation plus a caveat, and went on to act on it. Naming the row that means "my own words"
 * makes answering in prose a choice the owner makes rather than something this card infers from
 * where the text happened to be typed. It also replaces the gesture this card used to hide here —
 * pressing the chosen option again to take the choice back — which nothing on the card said.
 * (The two shapes it was chosen over: `docs/mocks/coordinator-question-other.html`.)
 */

/**
 * What `ask_owner` filed and the row that carries it, from the one declaration every client reads
 * (`@orbit/shared`, §7.0). Re-exported here because this card was the first reader of the door and
 * the page, the workspace view and the tests import them through it — one shape, one home, and the
 * partial copy this file used to keep cannot drift from the read model any more.
 */
export type {
  CoordinatorQuestion,
  ProjectClosedQuestion,
  ProjectOpenItemRow,
  ProjectOpenItemsView,
} from '@orbit/shared';

/** What the answer door hands back: the item is closed, and where the answer went (§5.2 R10). */
export interface OwnerAnswerReceipt {
  itemId: string;
  state: 'RESOLVED';
  resolution: 'ANSWERED';
  /** Null when no conversation coordinates the project: the answer waits for the next one (R11). */
  delivery: { sessionId: string; turnId: string } | null;
}

export const COORDINATOR_QUESTION_HEADING = englishT('sessions.approvalCoordinatorHeading');
export const FROM_COORDINATOR = englishT('sessions.approvalCoordinatorFrom');
/** Why the mark is there, in its own title rather than in a footnote somebody has to find. */
export const FROM_COORDINATOR_TITLE = englishT('sessions.approvalCoordinatorFromTitle');
export const SEND_ANSWER = englishT('sessions.ownerRequestSendAnswer');
/** The box beside the options says what its text will be: a note on the choice, or the answer. */
export const NOTE_PROMPT = englishT('sessions.ownerRequestAddNote');
export const OWN_ANSWER_PROMPT = englishT('sessions.ownerRequestOwnAnswer');
/** The row this card adds after the coordinator's own: the words are the answer, not a note. */
export const OTHER_OPTION = englishT('sessions.approvalCoordinatorOther');
export const RECOMMENDED = englishT('sessions.ownerRequestRecommended');
export const ANSWERED_HEADING = englishT('sessions.approvalCoordinatorAnswered');
/** An answer with nobody to tell yet: R11 tells the next coordinator when one is bound. */
export const WAITING_FOR_COORDINATOR = englishT('sessions.approvalCoordinatorWaiting');
/** An answer on the queue behind the turn its coordinator is running: told, but not read yet. */
export const QUEUED_FOR_COORDINATOR = englishT('sessions.approvalCoordinatorQueued');
export const DELIVERED_TO_COORDINATOR = englishT('sessions.approvalCoordinatorDelivered');
/** The box a question asked without options is answered in, and the record's read-only copy of it. */
export const YOUR_ANSWER = englishT('sessions.ownerRequestYourAnswer');

/**
 * The questions on a project's open items. Only the owner's group: a question is filed with the
 * OWNER on it, so one in the coordinator's group would be a row this card cannot be the answer to.
 */
export function coordinatorQuestions(
  items: ProjectOpenItemsView | null | undefined,
): ProjectOpenItemRow[] {
  return (items?.needsYou ?? []).filter(
    (row) => row.kind === 'COORDINATOR_QUESTION' && row.question !== null,
  );
}

/** What the answer door takes; `sendAsWritten` is Send as written after a TRANSLATION_FAILED refusal. */
type AnswerBody = { option?: number; text?: string; sendAsWritten?: boolean };

/** A question's words as the card draws them: translated, index for index, while it is shown
 *  translated (board 04-owner-cards.html, frame 2); the option picked still goes by index. */
function shownQuestion(question: CoordinatorQuestion, shown: { question?: string; options?: Array<{ label?: string; description?: string }> } | undefined): CoordinatorQuestion {
  if (!shown) return question;
  return {
    ...question,
    question: shown.question || question.question,
    options: question.options.map((o, i) => {
      const to = shown.options?.[i];
      if (!to) return o;
      return {
        ...o,
        label: to.label || o.label,
        ...(o.description !== undefined ? { description: to.description || o.description } : {}),
      };
    }),
  };
}

function answerOpenItem(
  projectId: string,
  itemId: string,
  body: AnswerBody,
): Promise<OwnerAnswerReceipt> {
  return api<OwnerAnswerReceipt>(
    `/projects/${encodeURIComponent(projectId)}/open-items/${encodeURIComponent(itemId)}/answer`,
    { method: 'POST', body },
  );
}

/**
 * A picture the coordinator put in the question: `![alt](orbit-attachment:<id>)`, the same Markdown
 * a reply embeds one with (`file_upload` answers an `orbit-attachment:` link for exactly this).
 */
const ATTACHMENT_IMAGE = /!\[([^\]]*)\]\(\s*<?orbit-attachment:([0-9a-zA-Z-]+)>?(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g;

export interface QuestionImage {
  id: string;
  alt: string;
}

/**
 * The question's words, and the pictures it carries.
 *
 * The pictures are read from the question the coordinator ASKED (`asked`), not from the text the
 * card shows: a translation may render `![Option A](orbit-attachment:…)` as `Option A:
 * orbit-attachment:…` — which is exactly what an owner cannot act on. An attachment id is the same
 * in every language, so the picture is drawn wherever the words came from. When the shown text
 * still carries one of those ids (the translation flattened the Markdown), it is taken out of the
 * prose: the picture now stands where it was, and the id says nothing to the person deciding.
 */
export function questionAttachments(asked: string, shown: string = asked): {
  text: string;
  images: QuestionImage[];
} {
  const images: QuestionImage[] = [];
  for (const match of asked.matchAll(ATTACHMENT_IMAGE)) {
    images.push({ id: match[2]!, alt: match[1]!.trim() });
  }
  const drawn = new Set(images.map((image) => image.id));
  const text = shown
    .replace(ATTACHMENT_IMAGE, '')
    .replace(/orbit-attachment:([0-9a-zA-Z-]+)/g, (match, id: string) => (drawn.has(id) ? '' : match))
    // A list item the picture was the whole of keeps its marker pointing at nothing.
    .replace(/^[ \t]*(?:[-*+]|\d+[.)])[ \t]*$/gm, '')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { text, images };
}

/** A file the question links: `[name](orbit-attachment:<id> "title")`. */
const ATTACHMENT_LINK = /\[([^\]]*)\]\(\s*<?orbit-attachment:([0-9a-zA-Z-]+)>?(?:\s+(?:"([^"]*)"|'([^']*)'))?\s*\)/g;
/** An id written as bare prose — not a link's target, not inside code. */
const BARE_ATTACHMENT = /(^|[^(<`\w:/-])orbit-attachment:([0-9a-zA-Z-]+)/g;

/**
 * The files a question links rather than draws (a report, a log), each as a link the card draws as
 * the transcript's file chip. A coordinator often writes the id bare, and a translation may flatten
 * `[the report](orbit-attachment:…)` into prose; either way an id is nothing a person can open. The
 * file's name is read from the question as asked, as the pictures are.
 */
export function linkQuestionFiles(asked: string, shown: string = asked, t: TranslateFn = englishT): string {
  const names = new Map<string, string>();
  for (const match of asked.matchAll(ATTACHMENT_LINK)) {
    const name = (match[3] ?? match[4] ?? match[1] ?? '').trim();
    if (name && !names.has(match[2]!)) names.set(match[2]!, name);
  }
  return shown.replace(BARE_ATTACHMENT, (_match, lead: string, id: string) => {
    const name = (names.get(id) ?? t('sessions.approvalCoordinatorAttachedFile')).replace(/[[\]\\]/g, '\\$&');
    return `${lead}[${name}](orbit-attachment:${id})`;
  });
}

/**
 * The folded card's one line of the question (ReviewCard's `summary`): plain text, so no chip can
 * stand there — but a raw id must not either. Each attachment link, written or made by
 * `linkQuestionFiles`, reads as the name the chip would carry: its title, else its text, else
 * "Attached file".
 */
export function questionFilesLead(asked: string, shown: string = asked, t: TranslateFn = englishT): string {
  return linkQuestionFiles(asked, shown, t).replace(
    ATTACHMENT_LINK,
    (_match, text: string, _id: string, double?: string, single?: string) =>
      (double ?? single ?? '').trim() || text.replace(/\\([[\]\\])/g, '$1'),
  );
}

/** Lets an attachment link through to `QuestionLink`; every other URL goes the usual way. */
function questionUrlTransform(url: string): string {
  const trimmed = url.trim();
  return trimmed.startsWith('orbit-attachment:') ? trimmed : referenceUrlTransform(url);
}

function plainText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(plainText).join('');
  return '';
}

/** A link in a question: an attached file as its download chip, anything else as a reference. */
function QuestionLink(props: ComponentProps<typeof ReferenceLink>): JSX.Element {
  const { t } = useLocale();
  const href = typeof props.href === 'string' ? props.href.trim() : '';
  if (href.startsWith('orbit-attachment:')) {
    const id = href.slice('orbit-attachment:'.length);
    const name = (typeof props.title === 'string' && props.title.trim()) || plainText(props.children).trim();
    const gap = gapClass(props.node);
    const file = <AttachmentFile id={id} name={name || t('sessions.approvalCoordinatorAttachedFile')} inline />;
    return gap ? <span className={`md-link-gap${gap}`}>{file}</span> : file;
  }
  return <ReferenceLink {...props} />;
}

/** One picture, fetched by its attachment id; the tile opens the viewer on tap. */
function QuestionImageTile({ id, alt }: { id: string; alt: string }): JSX.Element {
  const { t } = useLocale();
  const resolve = useContext(AttachmentResolverContext);
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    let made: string | null = null;
    resolve(id)
      .then((resolved) => {
        if (active) {
          made = resolved;
          setUrl(resolved);
        } else {
          URL.revokeObjectURL(resolved);
        }
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [id, resolve]);
  // The bytes are gone or unreadable; the chip is what the card can still say about them.
  if (failed) {
    return (
      <Tooltip content={id} delay={TEXT_TOOLTIP_DELAY_MS} mono>
        <span className="md-image-unavailable">
          <PaperClipOutlined />
          <code>{alt || t('sessions.approvalCoordinatorImage')}</code>
        </span>
      </Tooltip>
    );
  }
  if (!url) return <span className="md-image md-image-loading" />;
  return (
    <Image
      className="md-image"
      src={url}
      alt={alt || t('sessions.approvalCoordinatorImage')}
      cover={
        <span className="chat-image-mask">
          <EyeOutlined /> {t('common.preview')}
        </span>
      }
    />
  );
}

/**
 * The pictures a question carries: one drawn full width, two or more as tiles abreast, each opening
 * the viewer. Kept under the words rather than in line with them — a question often IS the choice
 * between these, and the options and Send answer have to stay one look away.
 */
function QuestionImages({ images }: { images: QuestionImage[] }): JSX.Element | null {
  const { t } = useLocale();
  if (images.length === 0) return null;
  return (
    <>
      <p className="coordinator-question-images-caption">
        {images.length === 1
          ? t('sessions.approvalCoordinatorOneImage')
          : t('sessions.approvalCoordinatorImages', { count: String(images.length) })}
      </p>
      <div className={`coordinator-question-images${images.length === 1 ? ' is-single' : ''}`}>
        {images.map((image, index) => (
          <QuestionImageTile key={`${image.id}-${index}`} id={image.id} alt={image.alt} />
        ))}
      </div>
    </>
  );
}


/**
 * What the owner settled on: one of the coordinator's options by index, the Other row this card
 * adds — where the words in the box are the answer rather than a note — or, on a question that
 * recommended none of its options, nothing at all.
 */
const OTHER = 'other';
export type Choice = number | typeof OTHER | null;

/** The option an answer names, or null when the answer is words alone. */
export function optionIndex(chosen: Choice): number | null {
  return typeof chosen === 'number' ? chosen : null;
}

/**
 * The options as radio rows, the recommendation marked where it was made, then the Other row. A
 * question asked without options draws nothing here: it is prose only. An owner request's DECISION
 * card draws the same rows.
 */
export function QuestionOptions({
  name,
  options,
  recommendedOption,
  chosen,
  onChoose,
}: {
  name: string;
  options: ReadonlyArray<{ label: string; description?: string }>;
  recommendedOption?: number | null;
  chosen: Choice;
  onChoose: (choice: Choice) => void;
}): JSX.Element | null {
  const { t } = useLocale();
  if (options.length === 0) return null;
  return (
    <>
      {options.map((option, index) => (
        <label
          key={`${index}-${option.label}`}
          className={`coordinator-question-option${chosen === index ? ' is-chosen' : ''}`}
        >
          <input type="radio" name={name} checked={chosen === index} onChange={() => onChoose(index)} />
          <span className="coordinator-question-option-text">
            {option.label}
            {index === recommendedOption ? (
              <span className="coordinator-question-recommended">{t('sessions.ownerRequestRecommended')}</span>
            ) : null}
            {option.description ? (
              <span className="coordinator-question-option-why">{option.description}</span>
            ) : null}
          </span>
        </label>
      ))}
      {/* A row rather than a hint because the owner has to be able to SEE that answering in their
          own words is allowed before they type them. Choosing it takes the choice off the
          recommendation: from there the box is the answer. */}
      <label className={`coordinator-question-option${chosen === OTHER ? ' is-chosen' : ''}`}>
        <input type="radio" name={name} checked={chosen === OTHER} onChange={() => onChoose(OTHER)} />
        <span className="coordinator-question-option-text">{t('sessions.approvalCoordinatorOther')}</span>
      </label>
    </>
  );
}

export function CoordinatorQuestionCard({
  projectId,
  row,
  now,
  onChat,
}: {
  projectId: string;
  row: ProjectOpenItemRow;
  /** Passed in so a test reads a fixed clock; the page gives it `Date.now()`. */
  now: number;
  /** The coordinator conversation arms its composer; elsewhere the press opens that conversation. */
  onChat?: (subject: CoordinatorChatSubject) => void;
}): JSX.Element | null {
  const { t } = useLocale();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [reviewOpen, setReviewOpen] = useState(false);
  const original = row.question;
  const translated = useOwnerCardTranslation(row.translation);
  const question = original ? shownQuestion(original, translated.shown) : null;
  const [chosen, setChosen] = useState<Choice>(question?.recommendedOption ?? null);
  const [text, setText] = useState('');
  const answer = useMutation({
    mutationFn: (body: AnswerBody) => answerOpenItem(projectId, row.itemId, body),
    // Answered or refused, the items are re-read: a question somebody answered in another window
    // leaves this page rather than staying pressable.
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: projectOpenItemsQuery(projectId).queryKey });
    },
  });
  if (!question) return null;

  // Answered from this window: until the read publishes the record (`closedQuestions`) — and drops
  // this row, which unmounts the card — the card is the record of what was sent, built from the
  // question it was sent about, so nothing stands empty in between (§5.2 R10).
  if (answer.data && answer.variables) {
    return (
      <AnsweredQuestionCard
        record={answeredHere(row, original!, answer.variables, answer.data, new Date(answer.submittedAt))}
      />
    );
  }

  // The pictures are drawn from the question as asked, so a translation that flattened the
  // Markdown cannot take them away; the words are the ones the card shows.
  const { text: questionText, images: questionImages } = questionAttachments(
    (original ?? question).question,
    question.question,
  );
  const free = question.options.length === 0;
  const trimmed = text.trim();
  const chosenOption = optionIndex(chosen);
  // A choice, some text, or both — the door takes any of them. Beside a choice the text is a note on
  // it; on its own it is the answer, which is what the Other row is for. That row with an empty box
  // is not an answer, and the door refuses it (`an answer needs an option or some text`), so the
  // press stays disabled exactly while there is nothing to take.
  const sendable = chosenOption !== null || trimmed !== '';
  const send = () => {
    if (!sendable || answer.isPending) return;
    answer.mutate({
      ...(chosenOption !== null ? { option: chosenOption } : {}),
      ...(trimmed ? { text: trimmed } : {}),
    });
  };

  const chat = itemChat(row);
  const chatRefusal = chat.refusal ?? (!onChat && !chat.sessionId ? 'NO_COORDINATOR' : null);
  // Talking about it answers nothing: the question stays open, and what is typed below stays typed.
  const talkAbout = () => {
    const subject: CoordinatorChatSubject = { kind: 'item', row };
    setReviewOpen(false);
    if (onChat) onChat(subject);
    else if (chat.sessionId) navigate(coordinatorChatPath(chat.sessionId, subject));
  };

  return (
    <ReviewCard title={t('sessions.approvalCoordinatorHeading')} summary={questionFilesLead((original ?? question).question, questionText, t)}
      meta={t('sessions.approvalCoordinatorMeta', { count: String(question.options.length), ago: cardAgo(row.waitingSince, now, t) })}
      id={`question-${row.itemId}`} open={reviewOpen} onOpenChange={setReviewOpen}>
    <div className="approval-card coordinator-question">
      <div className="approval-head coordinator-question-head">
        <span className="coordinator-question-heading">{t('sessions.approvalCoordinatorHeading')}</span>
        <Tooltip content={t('sessions.approvalCoordinatorFromTitle')} delay={TEXT_TOOLTIP_DELAY_MS}>
          <span className="criteria-provenance prov-brand">
            {t('sessions.approvalCoordinatorFrom')}
          </span>
        </Tooltip>
      </div>
      <div className="approval-body is-questions coordinator-question-body">
        {/* The question as the coordinator wrote it — the same Markdown the approval cards render
            (`ApprovalPanel`), so bullets and emphasis do not arrive as their raw spelling. */}
        <div className="coordinator-question-text md">
          <Markdown
            remarkPlugins={[remarkGfm]}
            rehypePlugins={[rehypeCodeWords, rehypeReferenceGaps]}
            urlTransform={questionUrlTransform}
            components={{ a: QuestionLink }}
          >
            {linkQuestionFiles((original ?? question).question, questionText, t)}
          </Markdown>
        </div>
        <QuestionImages images={questionImages} />
        <QuestionOptions
          name={`question-${row.itemId}`}
          options={question.options}
          recommendedOption={question.recommendedOption}
          chosen={chosen}
          onChoose={setChosen}
        />
        {translated.foot}
        {/* Always there: none of the options may be what the owner wants, and one that is may
            still need a condition said with it. */}
        <Textarea
          className="coordinator-question-free"
          value={text}
          maxLength={2000}
          autoSize={{ minRows: 2, maxRows: 8 }}
          placeholder={
            free ? t('sessions.ownerRequestYourAnswer') : chosenOption !== null ? t('sessions.ownerRequestAddNote') : t('sessions.ownerRequestOwnAnswer')
          }
          onChange={(event) => setText(event.target.value)}
        />
        {/* What it holds up and what happens if nobody answers, in the server's own words — the
            same line the item's row carries, so the card and the list cannot say different things.
            Drawn translated, the server's line built from the translated ifUnanswered. */}
        {(translated.shown?.detailLine ?? row.detailLine) ? (
          <p className="coordinator-question-meta">{translated.shown?.detailLine ?? row.detailLine}</p>
        ) : null}
      </div>
      {answer.isError && answerRefusedUntranslated(answer.error) && answer.variables ? (
        <RefusedAnswerFoot
          error={answer.error}
          resend={(sendAsWritten) =>
            answer.mutateAsync({ ...answer.variables!, ...(sendAsWritten ? { sendAsWritten: true } : {}) })
          }
        />
      ) : answer.isError ? (
        <Alert
          type="error"
          className="coordinator-question-error"
          title={t('sessions.approvalCoordinatorNotRecorded')}
          description={(answer.error as Error).message}
        />
      ) : null}
      <CardActions className="approval-actions coordinator-question-actions">
        <CardActionButton tone="primary" disabled={!sendable || answer.isPending} onClick={send}>
          {t('sessions.ownerRequestSendAnswer')}
        </CardActionButton>
        <CardActionButton disabled={chatRefusal !== null || answer.isPending} onClick={talkAbout}>
          {t('sessions.ownerRequestChat')}
        </CardActionButton>
        {chatRefusal !== null ? (
          <span className="project-open-item-chat-refusal">{chatRefusalLabel(chatRefusal, t)}</span>
        ) : null}
        <span className="coordinator-question-asked">{t('sessions.approvalCoordinatorAsked', { ago: cardAgo(row.waitingSince, now, t) })}</span>
      </CardActions>
    </div>
    </ReviewCard>
  );
}

/**
 * Every question this project has open, drawn wherever the owner is: the project page and the
 * coordinator's own conversation both mount this.
 *
 * It reads nothing without a project — an ordinary session coordinates none and asks the door
 * nothing — and draws nothing while no question is open, so neither host has to know whether there
 * is one.
 */
export function CoordinatorQuestions({
  projectId,
  now = Date.now(),
  onChat,
}: {
  projectId: string | null | undefined;
  now?: number;
  onChat?: (subject: CoordinatorChatSubject) => void;
}): JSX.Element | null {
  const items = useQuery({
    ...projectOpenItemsQuery(projectId ?? ''),
    enabled: Boolean(projectId),
    refetchInterval: streamPoll(20_000),
  });
  const questions = coordinatorQuestions(items.data);
  if (!projectId || questions.length === 0) return null;
  return (
    <>
      {questions.map((row) => (
        <CoordinatorQuestionCard key={row.itemId} projectId={projectId} row={row} now={now} onChat={onChat} />
      ))}
    </>
  );
}

/* ─────────────────────────────────────────────────────────────────────────────────────────────
   THE RECORD A QUESTION BECOMES (§5.2 R10, R12; `docs/mocks/coordinator-question-answered/`)
   ─────────────────────────────────────────────────────────────────────────────────────────────

   Answered — here, at another end, on another device — or withdrawn, a question is no longer drawn
   as a question: the read carries it as a record (`closedQuestions`), and the coordinator's
   conversation draws that record at the moment it ended (`closedQuestionRows`), the way every other
   receipt there is placed (`decisionReceiptAnchor`). The card says what was asked and how it ended;
   its review replays the question and every option as they were asked, with the answer ticked, and
   says who answered, when, and where the answer went where Send answer used to be. The project page
   draws none of these: it lists only the questions still waiting for the owner.

   The words are OrbitKit's too (`CoordinatorQuestions`), held to these declarations by
   `OwnerItemCardsTests`. */

export const WITHDRAWN_HEADING = englishT('sessions.approvalCoordinatorWithdrawn');
/** The review's footer, first line, before its time. */
export const ANSWERED_BY_YOU = englishT('sessions.approvalCoordinatorAnsweredByYou');
export const WITHDRAWN_BY_COORDINATOR = englishT('sessions.approvalCoordinatorWithdrawnByCoordinator');
export const WITHDRAWN_BY_YOU = englishT('sessions.approvalCoordinatorWithdrawnByYou');
/** The withdrawn card's line above its reason. */
export const COORDINATOR_WITHDREW = englishT('sessions.approvalCoordinatorItWithdrew');
export const YOU_WITHDREW = englishT('sessions.approvalCoordinatorYouWithdrew');
/** Over the words the owner wrote beside the option they chose. */
export const YOUR_NOTE = englishT('sessions.approvalCoordinatorYourNote');
/** The card's last row. */
export const VIEW_DETAILS = englishT('sessions.approvalCoordinatorViewDetails');
/** The expanded card's last row, folding it back (board card-ui-polish ③). */
export const HIDE_DETAILS = englishT('sessions.approvalCoordinatorHideDetails');

const withdrawn = (record: ProjectClosedQuestion): boolean => record.resolution === 'WITHDRAWN';

/** The option the owner chose, when it is one the question offered. */
function chosenOptionOf(record: ProjectClosedQuestion): number | null {
  const option = record.answer?.option;
  return typeof option === 'number' && option >= 0 && option < record.question.options.length
    ? option
    : null;
}

/** What the owner wrote, trimmed; null when they wrote nothing. */
function wordsOf(record: ProjectClosedQuestion): string | null {
  const text = record.answer?.text?.trim();
  return text ? text : null;
}

const quoted = (text: string): string => `“${text}”`;

/** The question's opening as one run of plain text, which the card cuts at two lines. */
export function closedQuestionLead(question: CoordinatorQuestion): string {
  return markdownToPlainText(question.question);
}

/**
 * The card's lines under the lead: the option chosen — or, with no option (the Other row, or a
 * question asked without options), the owner's own words in quotes; the note beside a chosen
 * option, in quotes; an answer no coordinator has had yet (R11); or who withdrew it and why.
 */
export function closedQuestionLines(record: ProjectClosedQuestion, t: TranslateFn = englishT, decidedBy: DecidedBy = DECIDED_BY_READER): {
  answer: string | null;
  note: string | null;
  waiting: string | null;
  withdrew: string | null;
  reason: string | null;
} {
  if (withdrawn(record)) {
    const reason = record.withdrawReason?.trim();
    const name = decidedBy(record.resolvedByUserId);
    return {
      answer: null,
      note: null,
      waiting: null,
      withdrew: record.resolvedBy !== 'USER' ? t('sessions.approvalCoordinatorItWithdrew')
        : name ? t('sessions.approvalCoordinatorWithdrawnByMember', { name }) : t('sessions.approvalCoordinatorYouWithdrew'),
      reason: reason ? quoted(reason) : null,
    };
  }
  const option = chosenOptionOf(record);
  const said = wordsOf(record);
  return {
    answer: option !== null ? record.question.options[option]!.label : said ? quoted(said) : null,
    note: option !== null && said ? quoted(said) : null,
    waiting: record.delivery ? null : t('sessions.approvalCoordinatorWaiting'),
    withdrew: null,
    reason: null,
  };
}

/** The review's footer, where Send answer was: who ended it and when, then where the answer went —
 *  or the reason it was withdrawn with. `waiting` marks the line that is still owed somewhere. */
export function closedQuestionFooter(
  record: ProjectClosedQuestion,
  now: Date = new Date(),
  t: TranslateFn = englishT,
  decidedBy: DecidedBy = DECIDED_BY_READER,
): { line: string; detail: string | null; waiting: boolean } {
  const name = decidedBy(record.resolvedByUserId);
  const who = withdrawn(record)
    ? record.resolvedBy !== 'USER' ? t('sessions.approvalCoordinatorWithdrawnByCoordinator')
      : name ? t('sessions.approvalCoordinatorWithdrawnByMember', { name }) : t('sessions.approvalCoordinatorWithdrawnByYou')
    : name ? t('sessions.approvalCoordinatorAnsweredByMember', { name }) : t('sessions.approvalCoordinatorAnsweredByYou');
  const line = `${who} · ${decisionReceiptTime(record.resolvedAt, now)}`;
  if (withdrawn(record)) return { line, detail: closedQuestionLines(record, t, decidedBy).reason, waiting: false };
  return {
    line,
    detail: record.delivery ? t('sessions.approvalCoordinatorDelivered') : t('sessions.approvalCoordinatorWaiting'),
    waiting: !record.delivery,
  };
}

/**
 * The answer THIS window just sent, as the record the read will publish: the question it was sent
 * about, what was chosen and written, and where the door says it went. Drawn from the press until
 * the read comes back with its own copy.
 */
export function answeredHere(
  row: ProjectOpenItemRow,
  question: CoordinatorQuestion,
  body: { option?: number; text?: string },
  receipt: OwnerAnswerReceipt,
  at: Date = new Date(),
): ProjectClosedQuestion {
  const moment = at.toISOString();
  return {
    itemId: row.itemId,
    question,
    askedAt: row.waitingSince,
    resolution: 'ANSWERED',
    resolvedBy: 'USER',
    resolvedByUserId: myId(),
    resolvedAt: moment,
    answer: { option: body.option ?? null, text: body.text ?? null },
    delivery: receipt.delivery ? { sessionId: receipt.delivery.sessionId, at: moment } : null,
    withdrawReason: null,
    ...(row.translation ? { translation: row.translation } : {}),
  };
}

/** One ended question the coordinator's conversation draws, and where in its flow it goes. */
export interface ClosedQuestionRow {
  record: ProjectClosedQuestion;
  placement: ReceiptPlacement;
}

/** The records an open coordinator conversation draws: every ended question the read carries, at
 *  the moment it ended — except one that ended before the conversation was created (`createdAt`,
 *  handoff v2 §4). A stamp nothing can place is not drawn in the wrong place. Oldest first —
 *  the read is newest first — because two answered between the same two messages are drawn after
 *  the same row, in this order, and read top-down in the order they happened. */
export function closedQuestionRows(
  items: ProjectOpenItemsView | null | undefined,
  placementInput: TimelinePlacementInput,
  createdAt?: string | null,
): ClosedQuestionRow[] {
  return [...(items?.closedQuestions ?? [])]
    .sort((a, b) => Date.parse(a.resolvedAt) - Date.parse(b.resolvedAt))
    .flatMap((record) => {
      const placement = placeTimelineMarker(
        placementInput,
        'closed_question',
        record.itemId,
        { at: record.resolvedAt, historical: true, createdAt },
      );
      return placement === null ? [] : [{ record, placement }];
    });
}

/** One option as it was offered, ticked when it is the answer, with the owner's words inside. */
export function RecordOption({ label, why, recommended, chosen, said, saidLabel }: {
  label: string;
  why?: string;
  recommended: boolean;
  chosen: boolean;
  said: string | null;
  saidLabel: string | null;
}): JSX.Element {
  const { t } = useLocale();
  return (
    <div className={`answered-question-option${chosen ? ' is-chosen' : ''}`}>
      <span className="answered-question-mark" aria-hidden="true">
        {chosen ? <CheckCircleFilled /> : null}
      </span>
      <span className="answered-question-option-text">
        <span className="answered-question-option-label">{label}</span>
        {recommended ? <span className="answered-question-recommended">{t('sessions.ownerRequestRecommended')}</span> : null}
        {why ? <span className="coordinator-question-option-why">{why}</span> : null}
        {said ? (
          <span className="answered-question-words">
            {saidLabel ? <span className="answered-question-words-label">{saidLabel}</span> : null}
            {said}
          </span>
        ) : null}
      </span>
    </div>
  );
}

/**
 * An ended question, as the conversation draws it: the card, and the review it opens. `now` is
 * passed in so a test reads a fixed clock.
 *
 * In the neutral frame a decided evidence card takes, with the answer ticked green: the blue is the
 * open question's, which is still waiting on the owner, and the two read apart at a glance
 * (docs/mocks/owner-answer-sent-card/tone.html).
 */
export function AnsweredQuestionCard({
  record: asRecorded,
  now = new Date(),
  handover,
}: {
  record: ProjectClosedQuestion;
  now?: Date;
  /**
   * Drawn as the turn that handed the answer to the coordinator (OwnerAnswerLine): whether that turn
   * still waits on the queue, what to say when its delivery went unconfirmed, and the words the
   * coordinator was told, folded at the foot of the review.
   */
  handover?: { queued: boolean; notice: string | null; told: ReactNode };
}): JSX.Element {
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  // The question in the owner's language as it was translated while open; the owner's words are theirs.
  const translated = useOwnerCardTranslation(asRecorded.translation);
  const record = translated.shown
    ? { ...asRecorded, question: shownQuestion(asRecorded.question, translated.shown) }
    : asRecorded;
  const isWithdrawn = withdrawn(record);
  const heading = isWithdrawn ? t('sessions.approvalCoordinatorWithdrawn') : t('sessions.approvalCoordinatorAnswered');
  const lead = closedQuestionLead(record.question);
  const decidedBy = useDecidedBy();
  const name = decidedBy(record.resolvedByUserId);
  const lines = closedQuestionLines(record, t, decidedBy);
  const footer = closedQuestionFooter(record, now, t, decidedBy);
  const option = isWithdrawn ? null : chosenOptionOf(record);
  const said = isWithdrawn ? null : wordsOf(record);
  const { question } = record;
  const choseOther = option === null && said !== null && question.options.length > 0;
  // Opened in place, not in a sheet (board card-ui-polish ③): the record stays in the conversation
  // it belongs to, and the reader keeps reading around it.
  return (
    <div className={`review-card answered-question-inline${open ? ' is-open' : ''}`} id={`question-record-${record.itemId}`}>
      <button
        type="button"
        className={`review-card-preview answered-question-card${isWithdrawn ? ' is-withdrawn' : ''}${handover?.queued ? ' is-queued' : ''}`}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <span className="answered-question-head">
          <span className="answered-question-icon" aria-hidden="true"><QuestionCircleFilled /></span>
          <span className="answered-question-heading">{heading}</span>
          <span className="answered-question-time">{decisionReceiptTime(record.resolvedAt, now)}</span>
        </span>
        <span className="answered-question-lead">{lead}</span>
        {lines.answer ? (
          <span className="answered-question-answer">
            <span className="answered-question-tick" aria-hidden="true"><CheckCircleFilled /></span>
            <span>{lines.answer}</span>
          </span>
        ) : null}
        {lines.note ? <span className="answered-question-note">{lines.note}</span> : null}
        {lines.waiting ? (
          <span className="answered-question-waiting">
            <ClockCircleOutlined aria-hidden="true" /> {lines.waiting}
          </span>
        ) : null}
        {handover?.queued ? (
          <span className="answered-question-waiting">
            <ClockCircleOutlined aria-hidden="true" /> {t('sessions.approvalCoordinatorQueued')}
          </span>
        ) : null}
        {handover?.notice ? <span className="answered-question-waiting">{handover.notice}</span> : null}
        {lines.withdrew ? <span className="answered-question-withdrew">{lines.withdrew}</span> : null}
        {lines.reason ? <span className="answered-question-reason">{lines.reason}</span> : null}
        {open ? null : (
          <span className="answered-question-open">
            {t('sessions.approvalCoordinatorViewDetails')}
            <RightOutlined aria-hidden="true" />
          </span>
        )}
      </button>
      {/* Mounted while folded, as the sheet kept it: what a test or the page reads off the record does
          not depend on whether it is open. */}
      <div
        className="approval-card coordinator-question answered-question"
        data-question-record={record.itemId}
        hidden={!open}
      >
        <div className="approval-body is-questions coordinator-question-body">
          <div className="answered-question-provenance">
            <Tooltip content={t('sessions.approvalCoordinatorFromTitle')} delay={TEXT_TOOLTIP_DELAY_MS}>
              <span className="criteria-provenance prov-brand">
                {t('sessions.approvalCoordinatorFrom')}
              </span>
            </Tooltip>
            <span className="answered-question-asked">{t('sessions.approvalCoordinatorAskedAt', { time: decisionReceiptTime(record.askedAt, now) })}</span>
          </div>
          {/* The question as it was asked, in the Markdown the open card renders it in. */}
          <div className="coordinator-question-text md">
            <Markdown
              remarkPlugins={[remarkGfm]}
              rehypePlugins={[rehypeCodeWords, rehypeReferenceGaps]}
              urlTransform={questionUrlTransform}
              components={{ a: QuestionLink }}
            >
              {linkQuestionFiles(asRecorded.question.question, question.question, t)}
            </Markdown>
          </div>
          {question.options.map((offered, index) => (
            <RecordOption
              key={`${index}-${offered.label}`}
              label={offered.label}
              why={offered.description}
              recommended={index === question.recommendedOption}
              chosen={option === index}
              said={option === index ? said : null}
              saidLabel={name ? t('sessions.approvalCoordinatorMemberNote', { name }) : t('sessions.approvalCoordinatorYourNote')}
            />
          ))}
          {choseOther ? (
            <RecordOption label={t('sessions.approvalCoordinatorOther')} recommended={false} chosen said={said} saidLabel={null} />
          ) : null}
          {question.options.length === 0 && said ? (
            <span className="answered-question-words is-free">
              <span className="answered-question-words-label">{name ? t('sessions.ownerRequestMemberAnswer', { name }) : t('sessions.ownerRequestYourAnswer')}</span>
              {said}
            </span>
          ) : null}
          {translated.foot}
        </div>
        {handover?.told}
        <div className="card-actions approval-actions answered-question-footer">
          <span className="answered-question-footer-line">
            {isWithdrawn ? <RollbackOutlined aria-hidden="true" /> : <CheckCircleFilled aria-hidden="true" />}
            {footer.line}
          </span>
          {footer.detail ? (
            <span className={`answered-question-footer-detail${footer.waiting ? ' is-waiting' : ''}`}>
              {footer.detail}
            </span>
          ) : null}
        </div>
        <button type="button" className="answered-question-hide" aria-expanded onClick={() => setOpen(false)}>
          {t('sessions.approvalCoordinatorHideDetails')}
          <UpOutlined aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
