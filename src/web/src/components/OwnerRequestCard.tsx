import { createContext, useContext, useEffect, useMemo, useRef, useState, type JSX, type ReactNode } from 'react';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import {
  gitIdentityValueError,
  ownerRequestDisplayTitle,
  WIKI_DEFAULT_MAINTENANCE_SETTINGS,
  type GitIdentityPayload,
  type OwnerCardTranslation,
} from '@orbit/shared';
import {
  CheckCircleFilled,
  CheckOutlined,
  CloseCircleFilled,
  ClockCircleOutlined,
  DownOutlined,
  LockOutlined,
  RollbackOutlined,
} from '@ant-design/icons';
import remarkGfm from 'remark-gfm';
import { api } from '../api';
import { answerRefusedUntranslated } from '../lib/translation';
import { copyText } from '../lib/clipboard';
import { rehypeCodeWords } from '../lib/codeWords';
import { renderSegments, useLocale, type LocaleContextValue } from '../lib/locale';
import { rehypeReferenceGaps } from '../lib/markdownLinks';
import { placeTimelineMarker, type TimelinePlacementInput } from '../lib/decisionReceipt';
import {
  BROWSER_SIGN_IN_COPY,
  askedText,
  browserSignInCopy,
  changeCopy,
  changeNumber,
  deviceLabel,
  expiryText,
  gitIdentityCopy,
  isTaskHeld,
  kindTags,
  multiSecretKeys,
  openableLink,
  pastDeadline,
  snoozeChoices,
  snoozeRequest,
  useSnoozes,
  wakeRequest,
  type AgentRequestKind,
  type OwnerRequest,
  type OwnerRequestSecretGrant,
  type OwnerRequestSecretKey,
  type OwnerRequestSecretSpec,
  type OwnerRequestStep,
  endedBy,
  resolutionProgressCopy,
  type ResolutionTurnProgress,
} from '../lib/ownerRequests';
import { accountSecretsQuery, ownerRequestsQuery, runnersQuery } from '../lib/queries';
import { openRunnerBrowserTab } from '../lib/runnerBrowser';
import { WIKI_CREATE_NOT_HERE, wikiCreateCardFacts } from '../lib/wikiStart';
import { englishTranslator } from '../lib/localeState';
import { linkId, sameResourceId } from '../lib/watches';
import { useTeam } from '../lib/accounts';
import { AnsweredBy, answersToMe, useAnswersToAnother, useWaitingOn } from './accounts/WorkInCharge';
import { CardActionButton, CardActions } from './CardAction';
import { QuestionOptions, RecordOption, optionIndex, type Choice } from './CoordinatorQuestionCard';
import { decisionReceiptTime } from './EvidenceDecisionCard';
import Markdown from './Markdown';
import { OwnerRequestDetails } from './OwnerRequestDetails';
import { MarkdownImage, MarkdownLink, transcriptUrlTransform, type TranscriptInsert } from './Transcript';
import { RefusedAnswerFoot, useOwnerCardTranslation } from './TranslationParts';
import { Alert } from './ui/Alert';
import { Checkbox } from './ui/Checkbox';
import { Input } from './ui/Input';
import { Menu } from './ui/Menu';
import { PasswordInput } from './ui/PasswordInput';
import { Textarea } from './ui/Textarea';
import { Tooltip } from './ui/Tooltip';
import { WikiCreateDialog, sameId, useWikiWorkspaceChoices } from './WikiSetUpDialog';
import { ScheduleWaitingCard, isScheduleWaitingKind } from './ScheduleWaitingCard';
import { ConditionWaitingCard, isConditionWaitingKind } from './ConditionWaitingCard';
import { SettingsChangeCard, SettingsChangeFolded } from './SettingsChangeCard';
import { LandingPolicyChangeAsked, LandingPolicyChangeCard, LandingPolicyChangeFolded } from './LandingPolicyChangeCard';
import { ProjectReopenCard, ProjectReopenFolded } from './ProjectReopenCard';
import './OwnerRequest.css';
import { useMachineName } from '../lib/managedRunner';
import { DECIDED_BY_READER, type DecidedBy, useDecidedBy } from '../lib/teamAccount';

/**
 * What a session asked the owner to do, as a card in the conversation that asked and in the
 * "Waiting on you" inbox: one component reading one door (`/owner-requests`), so the two cannot say
 * different things. Pending it is the whole request; once it has ended it is one line saying how,
 * who and when, at the same place, with what was asked folded under it.
 */

type TranslateFn = LocaleContextValue['t'];

type Ending =
  | { to: 'done'; body: { option?: number; text?: string; sendAsWritten?: true } }
  | { to: 'decline'; body: { reason: string; sendAsWritten?: true } }
  // WIKI_CREATE's Create wiki: the owner's door that makes the wiki and settles the card (design §3.6).
  | { to: 'create-wiki'; body: Record<string, never> }
  // CHANGE's Apply: the owner's door that writes the runner setting and settles the card.
  | { to: 'apply'; body: { maxConcurrent: number } }
  // GIT_IDENTITY's Save and continue: the owner's door that saves the identity to the repository and resumes the writes.
  | { to: 'git-identity'; body: { name: string; email: string } }
  // PUBLIC_PREVIEW's Confirm: the only server door that grants public access.
  | { to: 'confirm-public-preview'; body: Record<string, never> };

/**
 * A request's agent-written words as the card draws them: translated while it is shown translated
 * (board 04-owner-cards.html); a step's command and link, and the option picked, stay the original's.
 */
function shownRequest(request: OwnerRequest, t: OwnerCardTranslation | undefined): OwnerRequest {
  if (!t) return request;
  return {
    ...request,
    title: t.title || request.title,
    why: t.why || request.why,
    ifUnanswered: request.ifUnanswered ? t.ifUnanswered || request.ifUnanswered : request.ifUnanswered,
    verifyHint: request.verifyHint ? t.verifyHint || request.verifyHint : request.verifyHint,
    options: request.options ? request.options.map((o, i) => {
      const to = t.options?.[i];
      if (!to) return o;
      return { ...o, label: to.label || o.label, ...(o.description !== undefined ? { description: to.description || o.description } : {}) };
    }) : request.options,
    steps: request.steps ? request.steps.map((step, i) => ({ ...step, text: t.steps?.[i]?.text || step.text })) : request.steps,
    secretSpecs: request.secretSpecs
      ? request.secretSpecs.map((key, i) => ({ ...key, name: t.secretKeys?.[i]?.name || key.name }))
      : request.secretSpecs,
  };
}

function primaryLabel(kind: AgentRequestKind, t: TranslateFn): string {
  switch (kind) {
    case 'DECISION': return t('sessions.ownerRequestSendAnswer');
    case 'SECRET': return t('sessions.ownerRequestProvideKey');
    case 'MANUAL_STEP': return t('sessions.ownerRequestMarkDone');
    case 'CONFIRM': return t('sessions.ownerRequestConfirm');
    case 'WIKI_CREATE': return t('sessions.ownerRequestCreateWiki');
    case 'LANDING_POLICY_CHANGE': return t('sessions.ownerRequestConfirmPolicy');
    case 'SETTINGS_CHANGE': return t('sessions.ownerRequestSaveChanges');
    case 'PROJECT_REOPEN': return t('sessions.ownerRequestReopen');
    case 'BROWSER_SIGN_IN': return t('sessions.ownerRequestOpenBrowser');
    case 'CHANGE': return t('sessions.ownerRequestApply');
    case 'GIT_IDENTITY': return t('sessions.ownerRequestSaveAndContinue');
    case 'PUBLIC_PREVIEW': return t('sessions.ownerRequestMakePublic');
  }
}

/**
 * GIT_IDENTITY's form: the name and email git commits with in this repository. Saved to the repository's .git/config
 * only; the server refuses a blank or multi-line value in the same words this shows (`gitIdentityValueError`).
 */
function GitIdentityForm({ payload, name, email, onName, onEmail }: {
  payload: GitIdentityPayload;
  name: string;
  email: string;
  onName: (value: string) => void;
  onEmail: (value: string) => void;
}): JSX.Element {
  const { t } = useLocale();
  const copy = gitIdentityCopy(t);
  const paused = payload.paused?.length ?? 0;
  return (
    <div className="owner-request-git-identity">
      <label className="owner-request-git-identity-field">
        <span>{copy.nameLabel}</span>
        <Input aria-label={copy.nameLabel} value={name} autoComplete="name" onChange={(event) => onName(event.target.value)} />
      </label>
      <label className="owner-request-git-identity-field">
        <span>{copy.emailLabel}</span>
        <Input aria-label={copy.emailLabel} type="email" value={email} autoComplete="email" onChange={(event) => onEmail(event.target.value)} />
      </label>
      <p className="owner-request-notice">{copy.where(payload.runnerName, payload.root)}</p>
      {paused > 0 ? <p className="owner-request-notice">{copy.pausedCount(paused)}</p> : null}
    </div>
  );
}

/** The runner a secret goes to, by the name the owner knows it by. */
function useRunnerName(runnerId: string | undefined): string {
  const runners = useQuery({ ...runnersQuery(), enabled: Boolean(runnerId) });
  const runner = runners.data?.find((row) => runnerId && sameResourceId(row.id, runnerId));
  const machineNameOf = useMachineName();
  const { t } = useLocale();
  return (runner ? machineNameOf(runner) : '') || t('sessions.ownerRequestThisRunner');
}

/** The runner row a CHANGE names: its live Max Concurrent, how many sessions run now, and its name. */
function useChangeRunner(runnerId: string | undefined): { name: string; live: number | null; running: number | null } {
  const runners = useQuery({ ...runnersQuery(), enabled: Boolean(runnerId) });
  const row = runners.data?.find((r) => runnerId && sameResourceId(r.id, runnerId));
  const machineNameOf = useMachineName();
  const { t } = useLocale();
  return {
    name: (row ? machineNameOf(row) : '') || t('sessions.ownerRequestThisRunner'),
    live: typeof row?.maxConcurrent === 'number' ? row.maxConcurrent : null,
    running: typeof row?.activeSessions === 'number' ? row.activeSessions : null,
  };
}

/** A CHANGE card's setting block: live value → editable number, what is running, and what the number would do. */
function ChangeSetting({ spec, value, onValue }: {
  spec: NonNullable<OwnerRequest['changeSpec']>;
  value: string;
  onValue: (value: string) => void;
}): JSX.Element {
  const { name, live, running } = useChangeRunner(spec.runnerId);
  const current = live ?? spec.before;
  const n = changeNumber(value);
  const { t } = useLocale();
  const copy = changeCopy(t);
  return (
    <div className="owner-request-change">
      <div className="owner-request-change-setting">{copy.setting(name)}</div>
      <div className="owner-request-change-row">
        <span className="owner-request-change-live">{current}</span>
        <span aria-hidden="true">→</span>
        <Input
          type="number"
          min={1}
          step={1}
          className="owner-request-change-input"
          aria-label={copy.numberLabel}
          value={value}
          invalid={n === null}
          onChange={(event) => onValue(event.target.value)}
        />
        {running !== null ? <span className="owner-request-change-running">{copy.runningNow(running)}</span> : null}
      </div>
      {current !== spec.before ? <p className="owner-request-change-was">{copy.wasWhenAsked(spec.before)}</p> : null}
      {n !== null && n < current ? <p className="owner-request-change-effect">{copy.lowering(n)}</p> : null}
      {n !== null && n > current ? <p className="owner-request-change-effect">{copy.raising(n)}</p> : null}
    </div>
  );
}

/** The tasks a request holds up, linked by title. A task that cannot be read keeps a link with no name. */
function HoldingUp({ taskIds }: { taskIds: readonly string[] }): JSX.Element {
  const { t } = useLocale();
  const tasks = useQueries({
    queries: taskIds.map((id) => ({
      queryKey: ['owner-request-task', id] as const,
      meta: { entities: ['task'] },
      queryFn: () => api<{ title?: string }>(`/tasks/${encodeURIComponent(id)}`),
      staleTime: 300_000,
      retry: false,
    })),
  });
  return (
    <span className="owner-request-chips">
      {taskIds.map((id, index) => (
        <Link key={id} className="owner-request-chip" to={`/tasks/${encodeURIComponent(linkId(id))}`}>
          {tasks[index]?.data?.title ?? t('sessions.ownerRequestTask')}
        </Link>
      ))}
    </span>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }): JSX.Element {
  return (
    <>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </>
  );
}

/**
 * What a WIKI_CREATE card will make (docs/wiki-explicit-creation-design.md §3.6): the repository, the asking session's
 * workspace it reads it from — offline when its runner is — and the maintenance it starts with.
 */
function WikiCreateFacts({ request }: { request: OwnerRequest }): JSX.Element {
  const { t } = useLocale();
  const { choices } = useWikiWorkspaceChoices();
  const workspaceId = choices.find((choice) => sameId(choice.id, request.workspaceId ?? null))?.id ?? request.workspaceId ?? null;
  const facts = wikiCreateCardFacts({ repoUrlNorm: request.repoUrlNorm, workspaceId }, choices);
  return (
    <dl className="owner-request-facts">
      {facts.repository ? <Fact label={t('sessions.ownerRequestWikiRepository')}>{facts.repository}</Fact> : null}
      <Fact label={t('sessions.ownerRequestWikiReadsFrom')}>
        {facts.readsFrom ?? '—'}
        {facts.offline ? <span className="owner-request-offline">{t('sessions.ownerRequestWikiOffline')}</span> : null}
      </Fact>
      <Fact label={t('sessions.ownerRequestWikiMaintenance')}>
        {t('sessions.ownerRequestWikiMaintenanceOn', {
          runs: WIKI_DEFAULT_MAINTENANCE_SETTINGS.dailyRunLimit,
          days: String(WIKI_DEFAULT_MAINTENANCE_SETTINGS.lookbackDays),
        })}
      </Fact>
    </dl>
  );
}

/** A command or address on a step, with the one thing to do with it. */
function StepValue({ value, action, onAction, href }: {
  value: string;
  action: string;
  onAction?: () => void;
  href?: string;
}): JSX.Element {
  return (
    <span className="owner-request-value">
      <code>{value}</code>
      {href ? (
        <a href={href} target="_blank" rel="noopener noreferrer">{action}</a>
      ) : (
        <button type="button" onClick={onAction}>{action}</button>
      )}
    </span>
  );
}

function CopyValue({ value }: { value: string }): JSX.Element {
  const { t } = useLocale();
  const [copied, setCopied] = useState(false);
  // The "Copied" reset is cancelled when the card goes, so it never updates a card that is gone.
  const reset = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(reset.current), []);
  const copy = () => {
    void copyText(value).then((ok) => {
      if (!ok) return;
      setCopied(true);
      window.clearTimeout(reset.current);
      reset.current = window.setTimeout(() => setCopied(false), 1500);
    });
  };
  return <StepValue value={value} action={t(copied ? 'sessions.ownerRequestStepCopied' : 'sessions.ownerRequestStepCopy')} onAction={copy} />;
}

function Steps({ steps }: { steps: readonly OwnerRequestStep[] }): JSX.Element {
  const { t } = useLocale();
  return (
    <ol className="owner-request-steps">
      {steps.map((step, index) => {
        const href = step.link ? openableLink(step.link) : null;
        return (
          <li key={`${index}-${step.text}`}>
            <span className="owner-request-step-number">{index + 1}</span>
            <div>
              <div>{step.text}</div>
              {step.link ? (
                href ? <StepValue value={step.link} action={t('sessions.ownerRequestStepOpen')} href={href} /> : <code>{step.link}</code>
              ) : null}
              {step.command ? <CopyValue value={step.command} /> : null}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

/** The agent's reason. A sign-in's is quoted as its own words, with the session that asked and what signing in means. */
function RequestWhy({ request }: { request: OwnerRequest }): JSX.Element {
  const { t } = useLocale();
  const signIn = browserSignInCopy(t);
  return request.kind === 'BROWSER_SIGN_IN' ? (
    // The agent's reason, quoted as its own words; the session that asked; what signing in here means.
    <>
      <div className="owner-request-why">{t('sessions.ownerRequestQuoted', { text: request.why })}</div>
      {request.askedBySessionTitle?.trim() ? (
        <p className="owner-request-notice">{signIn.fromSession(request.askedBySessionTitle.trim())}</p>
      ) : null}
      <p className="owner-request-notice">{signIn.note}</p>
    </>
  ) : (
    <div className="owner-request-why md">
      <Markdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeCodeWords, rehypeReferenceGaps]}
        urlTransform={transcriptUrlTransform}
        components={{ a: MarkdownLink, img: MarkdownImage }}
      >
        {request.why}
      </Markdown>
    </div>
  );
}

/** What the request holds up, and where a key goes and when it is removed. */
function RequestFacts({ request, runner }: { request: OwnerRequest; runner: string }): JSX.Element | null {
  const { t } = useLocale();
  const keys = multiSecretKeys(request);
  return request.blocksTaskIds.length > 0 || request.secretSpec ? (
    <dl className="owner-request-facts">
      {request.blocksTaskIds.length > 0 ? (
        <Fact label={t('sessions.ownerRequestHoldingUp')}><HoldingUp taskIds={request.blocksTaskIds} /></Fact>
      ) : null}
      {request.secretSpec ? (
        <>
          <Fact label={t('sessions.ownerRequestDeliveredTo')}>
            <Destination keys={keys ?? [request.secretSpec]} runner={runner} />
          </Fact>
          <Fact label={t('sessions.ownerRequestRemoved')}>
            {t(request.secretScope === 'SESSION' ? 'sessions.ownerRequestRemovedWithSession' : 'sessions.ownerRequestRemovedWithTask')}
          </Fact>
        </>
      ) : null}
    </dl>
  ) : null;
}

/**
 * What an ended request asked, to read again: the card's own parts with nothing left to press but a step's Copy and
 * Open. A decision's options are the coordinator question's record rows, the one picked ticked.
 */
function RequestAsked({ request: given, runner }: { request: OwnerRequest; runner: string }): JSX.Element {
  const { t } = useLocale();
  const translated = useOwnerCardTranslation(given.translation);
  const request = shownRequest(given, translated.shown);
  const options = request.options ?? [];
  const picked = request.answer?.option;
  const said = request.answer?.text?.trim() || null;
  const name = useDecidedBy()(request.resolvedByUserId);
  const git = request.kind === 'GIT_IDENTITY' ? (request.payload as GitIdentityPayload | null) : null;
  return (
    <>
      {request.kind === 'LANDING_POLICY_CHANGE'
        ? <LandingPolicyChangeAsked request={request} />
        : <RequestWhy request={request} />}
      {request.kind === 'CHANGE' && request.changeSpec ? (
        <p className="owner-request-notice">
          {changeCopy(t).setting(runner)}: {request.changeSpec.before} → {request.changeSpec.requested}
        </p>
      ) : null}
      {git ? <p className="owner-request-notice">{gitIdentityCopy(t).where(git.runnerName, git.root)}</p> : null}
      <RequestFacts request={request} runner={runner} />
      {request.kind === 'WIKI_CREATE' ? <WikiCreateFacts request={request} /> : null}
      {request.steps?.length ? <Steps steps={request.steps} /> : null}
      {options.length > 0 ? (
        <div>
          {options.map((option, index) => (
            <RecordOption
              key={`${index}-${option.label}`}
              label={option.label}
              why={option.description}
              recommended={index === request.recommendedOption}
              chosen={index === picked}
              said={index === picked ? said : null}
              saidLabel={name ? t('sessions.approvalCoordinatorMemberNote', { name }) : t('sessions.approvalCoordinatorYourNote')}
            />
          ))}
          {picked === undefined && said ? (
            <RecordOption label={t('sessions.approvalCoordinatorOther')} recommended={false} chosen said={said} saidLabel={null} />
          ) : null}
        </div>
      ) : null}
      {request.verifyHint ? <p className="owner-request-hint">{t('sessions.ownerRequestHowToCheck', { hint: request.verifyHint })}</p> : null}
      {request.ifUnanswered ? (
        <p className="owner-request-unanswered">
          <strong>{t('sessions.ownerRequestIfNobodyAnswers')}</strong> {request.ifUnanswered}
        </p>
      ) : null}
      {translated.foot}
    </>
  );
}

/** Where the key goes and what it can do there, in the wording of the secrets design (§7.3). */
function secretNotice(spec: OwnerRequestSecretSpec, runner: string, t: TranslateFn): string {
  return t(spec.filePath ? 'sessions.ownerRequestSecretNoticeFile' : 'sessions.ownerRequestSecretNotice', { runner });
}

/** The notice under a multi-key card's keys: one for all of them. */
function secretKeysNotice(keys: OwnerRequestSecretKey[], runner: string, t: TranslateFn): string {
  return t(keys.some((key) => key.filePath) ? 'sessions.ownerRequestKeysNoticeFile' : 'sessions.ownerRequestKeysNotice', { runner });
}

/** Where every key goes, as the outcome line says it: "as R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY". */
function keysTargets(keys: readonly Pick<OwnerRequestSecretKey, 'envVar' | 'filePath'>[], t: TranslateFn): string {
  // "as" once for a run of env vars: "as A and B", "as A, at ~/k and as C".
  return keys.map((key, index) => {
    const lead = index === 0 ? '' : t(index === keys.length - 1 ? 'sessions.ownerRequestListLast' : 'sessions.ownerRequestListSeparator');
    if (key.filePath) return lead + t('sessions.ownerRequestTargetFile', { path: key.filePath });
    const name = `${key.envVar}`;
    return lead + (index > 0 && !keys[index - 1].filePath ? name : t('sessions.ownerRequestTargetEnv', { name }));
  }).join('');
}

/** The Delivered to fact: the runner, then every key's env var or path. */
function Destination({ keys, runner }: {
  keys: readonly Pick<OwnerRequestSecretKey, 'envVar' | 'filePath'>[];
  runner: string;
}): JSX.Element {
  const { t, segments } = useLocale();
  const code = { 0: (children: ReactNode) => <code>{children}</code> };
  const target = (key: Pick<OwnerRequestSecretKey, 'envVar' | 'filePath'>, index: number): ReactNode => {
    if (key.filePath) return renderSegments(segments('sessions.ownerRequestTargetFile', { path: key.filePath }), code);
    const name = `${key.envVar}`;
    return index > 0 && !keys[index - 1].filePath
      ? <code>{name}</code>
      : renderSegments(segments('sessions.ownerRequestTargetEnv', { name }), code);
  };
  return (
    <>
      {renderSegments(segments('sessions.ownerRequestDestination', { runner, targets: '' }), {
        0: (children) => <strong>{children}</strong>,
        1: () => keys.map((key, index) => (
          <span key={key.filePath ?? key.envVar}>
            {index > 0 ? t('sessions.ownerRequestListSeparator') : ''}
            {target(key, index)}
          </span>
        )),
      })}
    </>
  );
}

/** What the owner has put in so far. Held in this card's state only: never stored, never in a URL, gone on unmount. */
interface SecretDraft {
  value: string;
  save: boolean;
  saveAs: string;
  savedId: string | null;
}

const emptyDraft = (spec: { name: string } | null): SecretDraft =>
  ({ value: '', save: false, saveAs: spec?.name ?? '', savedId: null });

/** The server's note on a key that was not delivered only because another key of its request failed. */
const SIBLING_NOT_DELIVERED = 'Not delivered: another key of this request did not reach the runner.';
/** A multi-key request whose delivery failed: which key did not reach the runner, and that none was delivered. */
function keysDidNotReach(grant: OwnerRequestSecretGrant, runner: string, keys: OwnerRequestSecretKey[], t: TranslateFn): string {
  return t(keys.length === 2 ? 'sessions.ownerRequestTwoKeysDidNotReach' : 'sessions.ownerRequestManyKeysDidNotReach',
    { key: grant.failedKey ?? t('sessions.ownerRequestAKey'), runner });
}
/** The runner's reason, when it gave one (a sibling's own note says only that another key failed). */
function keysFailureNote(grant: OwnerRequestSecretGrant): string {
  return grant.removalNote && grant.removalNote !== SIBLING_NOT_DELIVERED ? `${grant.removalNote} ` : '';
}

/** One key's part of a multi-key Provide, by the key's name as the agent filed it. */
type SecretKeyBody = { name: string; value?: string; saveAs?: string; savedSecretId?: string };

type SecretBody = { value: string; saveAs?: string } | { savedSecretId: string } | { keys: SecretKeyBody[] };

/** Whether a key's draft is enough to send: a saved secret, or a typed key (and, to save it, a name). */
const draftReady = (draft: SecretDraft): boolean =>
  draft.savedId !== null || (draft.value.trim() !== '' && (!draft.save || draft.saveAs.trim() !== ''));

const keyBody = (name: string, draft: SecretDraft): SecretKeyBody => (draft.savedId
  ? { name, savedSecretId: draft.savedId }
  : { name, value: draft.value, ...(draft.save ? { saveAs: draft.saveAs.trim() } : {}) });

/**
 * A secret request's own doors: submit, cancel before delivery, revoke after. Not a mutation, because
 * a mutation keeps its variables in the query client's cache, and the key would be one of them. The
 * answer stands in for the request until the next read of it arrives.
 */
function useSecretDoor(request: OwnerRequest) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [answer, setAnswer] = useState<{ base: OwnerRequest; view: OwnerRequest } | null>(null);
  const post = async (door: 'secret' | 'secret/cancel' | 'secret/revoke', body?: SecretBody) => {
    setBusy(true);
    setFailure(null);
    try {
      const view = await api<OwnerRequest | undefined>(
        `/owner-requests/${encodeURIComponent(request.id)}/${door}`,
        body ? { method: 'POST', body } : { method: 'POST' },
      );
      if (view?.id) setAnswer({ base: request, view });
    } catch (error) {
      setFailure((error as Error).message);
    } finally {
      setBusy(false);
      void qc.invalidateQueries({ queryKey: ['owner-requests'] });
    }
  };
  return { post, busy, failure, current: answer && answer.base === request ? answer.view : request };
}

/** The key's input, a saved secret to use instead, and whether to keep this one for later. */
function SecretEntry({ spec, runner, draft, onDraft, inList = false }: {
  spec: OwnerRequestSecretSpec | OwnerRequestSecretKey;
  runner: string;
  draft: SecretDraft;
  onDraft: (draft: SecretDraft) => void;
  /** One key of a multi-key card: its env var or path beside its label, a tick once filled, and no notice of its own. */
  inList?: boolean;
}): JSX.Element {
  const { t } = useLocale();
  const saved = useQuery(accountSecretsQuery()).data?.secrets ?? [];
  const using = draft.savedId ? saved.find((secret) => secret.id === draft.savedId) : undefined;
  const label = inList ? (
    <span className="owner-request-key-label">
      {spec.name} <code>{spec.envVar ?? spec.filePath}</code>
      {draftReady(draft) ? <CheckOutlined className="owner-request-key-ready" aria-label={t('sessions.ownerRequestKeyFilled')} /> : null}
    </span>
  ) : <span>{spec.name}</span>;
  return (
    <div className={inList ? 'owner-request-secret owner-request-key' : 'owner-request-secret'}>
      {draft.savedId ? (
        <div className="owner-request-field">
          {label}
          <span className="owner-request-saved">
            {t('sessions.ownerRequestUsingSaved', { label: using?.label ?? t('sessions.ownerRequestSavedFallback') })}
            <button type="button" className="owner-request-link" onClick={() => onDraft({ ...draft, savedId: null })}>
              {t('sessions.ownerRequestEnterKeyInstead')}
            </button>
          </span>
        </div>
      ) : (
        <>
          <label className="owner-request-field">
            {label}
            <PasswordInput
              value={draft.value}
              autoComplete="off"
              spellCheck={false}
              placeholder={t('sessions.ownerRequestKeyPlaceholder')}
              onChange={(event) => onDraft({ ...draft, value: event.target.value })}
            />
          </label>
          {saved.length > 0 ? (
            <span className="owner-request-saved">
              {t('sessions.ownerRequestUseSavedPrefix')}
              {saved.map((secret) => (
                <button
                  key={secret.id}
                  type="button"
                  className="owner-request-chip"
                  onClick={() => onDraft({ ...draft, value: '', save: false, savedId: secret.id })}
                >
                  {secret.label}
                </button>
              ))}
            </span>
          ) : null}
          <label className="owner-request-save">
            <Checkbox checked={draft.save} onCheckedChange={(save) => onDraft({ ...draft, save })} />
            <span>{t('sessions.ownerRequestSaveToAccount')}</span>
          </label>
          {draft.save ? (
            <Input
              value={draft.saveAs}
              maxLength={100}
              aria-label={t('sessions.ownerRequestSaveAs')}
              placeholder={t('sessions.ownerRequestSaveAs')}
              onChange={(event) => onDraft({ ...draft, saveAs: event.target.value })}
            />
          ) : null}
        </>
      )}
      {inList ? null : (
        <p className="owner-request-notice">
          <LockOutlined aria-hidden="true" /> {secretNotice(spec as OwnerRequestSecretSpec, runner, t)}
        </p>
      )}
    </div>
  );
}

/** A multi-key card's keys: one entry per key in one box, then one notice for all of them. */
function SecretKeysEntry({ keys, runner, drafts, onDrafts }: {
  keys: OwnerRequestSecretKey[];
  runner: string;
  drafts: SecretDraft[];
  onDrafts: (drafts: SecretDraft[]) => void;
}): JSX.Element {
  const { t } = useLocale();
  return (
    <div className="owner-request-secret">
      <div className="owner-request-keys">
        {keys.map((key, index) => (
          <SecretEntry
            key={key.name}
            spec={key}
            runner={runner}
            inList
            draft={drafts[index] ?? emptyDraft(key)}
            onDraft={(draft) => onDrafts(keys.map((k, i) => (i === index ? draft : drafts[i] ?? emptyDraft(k))))}
          />
        ))}
      </div>
      <p className="owner-request-notice">
        <LockOutlined aria-hidden="true" /> {secretKeysNotice(keys, runner, t)}
      </p>
    </div>
  );
}

/** Submitted, not yet on the runner: the request is done only when the runner says it has the key (design §2, §4.3). */
function SecretOnItsWay({ grant, runner, expiresAt, now }: {
  grant: OwnerRequestSecretGrant;
  runner: string;
  expiresAt: string | null;
  now: number;
}): JSX.Element {
  const { t } = useLocale();
  const until = expiresAt ? decisionReceiptTime(expiresAt, new Date(now)) : null;
  const several = (grant.keyCount ?? 1) > 1;
  return (
    <div className="owner-request-secret">
      <p className="owner-request-delivery">
        <ClockCircleOutlined aria-hidden="true" />{' '}
        {several
          ? t('sessions.ownerRequestKeysOnTheirWay', { count: String(grant.keyCount), runner })
          : t('sessions.ownerRequestKeyOnItsWay', { runner })}
      </p>
      {grant.runnerOnline ? null : (
        <p className="owner-request-notice">
          {until === null
            ? t(several ? 'sessions.ownerRequestOfflineKeys' : 'sessions.ownerRequestOfflineKey', { runner })
            : t(several ? 'sessions.ownerRequestOfflineKeysUntil' : 'sessions.ownerRequestOfflineKeyUntil', { runner, time: until })}
        </p>
      )}
    </div>
  );
}

function RemindLater({ request, now }: { request: OwnerRequest; now: number }): JSX.Element {
  const { t } = useLocale();
  const choices = snoozeChoices(request, now, t);
  return (
    <Menu
      disabled={choices.length === 0}
      trigger={
        <button type="button" className="owner-request-later" disabled={choices.length === 0}>
          {t('sessions.ownerRequestRemindLater')} <DownOutlined aria-hidden="true" />
        </button>
      }
      items={choices.map((choice) => ({
        key: choice.key,
        label: choice.label,
        onSelect: () => snoozeRequest(request.id, Date.now() + choice.ms),
      }))}
    />
  );
}

/** Hands a talk about the request to the conversation's composer. Only a conversation has one, so the inbox passes none. */
type ChatAbout = (request: OwnerRequest) => void;

/** A pending request, whole. */
interface OwnerRequestCardProps {
  request: OwnerRequest;
  now?: number;
  onChat?: ChatAbout;
  /** The conversation drawing the card, so a PROJECT_REOPEN names its askers only outside the asking session. */
  viewedFromSessionId?: string | null;
}
export function OwnerRequestCard(props: OwnerRequestCardProps): JSX.Element {
  return <AnsweredBy decider={props.request.decider}><RequestCard {...props} /></AnsweredBy>;
}

function RequestCard(props: OwnerRequestCardProps): JSX.Element {
  const { t } = useLocale();
  // A scheduled task's items (failed, held, a run's approval, a run's wider envelope) are answered through the door of
  // what they point at, so they draw their own body in the same frame.
  // A proposed change to the owner's Settings is drawn as a confirmation card (docs/settings-from-conversation-design.md
  // §8.1); answered, as its own one-line fold. Expired or withdrawn, it reads as any request does.
  if (props.request.kind === 'LANDING_POLICY_CHANGE') {
    if (props.request.state === 'PENDING') {
      const { request, onChat } = props;
      // The title as this reader's language says it; Chat about this hands on the request as it was filed.
      return (
        <LandingPolicyChangeCard
          request={{ ...request, title: ownerRequestDisplayTitle(request, t) }}
          onChat={onChat && (() => onChat(request))}
        />
      );
    }
    if (props.request.state === 'DONE' || props.request.state === 'DECLINED') {
      return <LandingPolicyChangeFolded request={props.request} />;
    }
  }
  if (props.request.kind === 'SETTINGS_CHANGE') {
    if (props.request.state === 'PENDING') return <SettingsChangeCard request={props.request} />;
    if (props.request.state === 'DONE' || props.request.state === 'DECLINED') return <SettingsChangeFolded request={props.request} />;
  }
  if (props.request.kind === 'PROJECT_REOPEN') {
    if (props.request.state === 'PENDING') return <ProjectReopenCard request={props.request} viewedFromSessionId={props.viewedFromSessionId} />;
    if (props.request.state === 'DONE' || props.request.state === 'DECLINED') return <ProjectReopenFolded request={props.request} now={props.now} />;
  }
  if (props.request.state === 'PENDING' && isConditionWaitingKind(props.request.kind)) {
    return <ConditionWaitingCard request={props.request} now={props.now} />;
  }
  return isScheduleWaitingKind(props.request.kind) && props.request.state === 'PENDING'
    ? <ScheduleWaitingCard request={props.request} now={props.now} />
    : <AgentRequestCard {...props} />;
}

function AgentRequestCard({ request: given, now = Date.now(), onChat }: {
  request: OwnerRequest;
  now?: number;
  onChat?: ChatAbout;
}): JSX.Element {
  const qc = useQueryClient();
  const { t } = useLocale();
  const decidedBy = useDecidedBy();
  const door = useSecretDoor(given);
  const waitingOn = useWaitingOn();
  const theirs = useAnswersToAnother();
  const translated = useOwnerCardTranslation(door.current.translation);
  const request = shownRequest(door.current, translated.shown);
  const [draft, setDraft] = useState<SecretDraft>(() => emptyDraft(request.secretSpec));
  const keys = multiSecretKeys(request);
  const [keyDrafts, setKeyDrafts] = useState<SecretDraft[]>(() => (keys ?? []).map(emptyDraft));
  const [chosen, setChosen] = useState<Choice>(request.recommendedOption ?? null);
  const [text, setText] = useState('');
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState('');
  const [changing, setChanging] = useState(false);
  const [maxValue, setMaxValue] = useState(String(request.changeSpec?.requested ?? ''));
  const [gitName, setGitName] = useState('');
  const [gitEmail, setGitEmail] = useState('');
  const runner = useRunnerName(request.secretSpec?.runnerId);
  const end = useMutation({
    mutationFn: ({ to, body }: Ending) =>
      api<OwnerRequest>(`/owner-requests/${encodeURIComponent(request.id)}/${to}`, { method: 'POST', body }),
    // Ended or refused, the lists are re-read: one somebody ended on another device turns into its summary here.
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ['owner-requests'] });
    },
  });
  if (end.data) return <OwnerRequestResolved request={end.data} now={now} />;
  if (request.state !== 'PENDING') return <OwnerRequestResolved request={request} now={now} />;

  const options = request.options ?? [];
  const closed = pastDeadline(request, now);
  const trimmed = text.trim();
  const chosenOption = optionIndex(chosen);
  const grant = request.kind === 'SECRET' ? request.secretGrant : null;
  const delivering = grant?.state === 'PENDING_DELIVERY';
  // An earlier key the runner fetched and never confirmed is still being removed (§2, §6.4): no new one until it is.
  const removing = grant?.state === 'REMOVING';
  const failed = grant?.state === 'REMOVED' && grant.endReason === 'DELIVERY_FAILED';
  const ready = keys
    ? keys.every((key, index) => draftReady(keyDrafts[index] ?? emptyDraft(key)))
    : request.kind === 'SECRET'
    ? draftReady(draft)
    : request.kind === 'DECISION'
      ? chosenOption !== null || trimmed !== ''
      : request.kind === 'CHANGE'
        ? changeNumber(maxValue) !== null
        : request.kind === 'GIT_IDENTITY'
          ? gitIdentityValueError('name', gitName) === null && gitIdentityValueError('email', gitEmail) === null
          : true;
  const expiry = expiryText(request, now, t);
  const signIn = browserSignInCopy(t);
  const pressPrimary = () => {
    if (keys) {
      // Each key by the name the agent filed it under, not the translated label the card shows.
      const filed = door.current.secretSpecs ?? keys;
      const body: SecretBody = { keys: keys.map((key, index) => keyBody(filed[index]?.name ?? key.name, keyDrafts[index] ?? emptyDraft(key))) };
      setKeyDrafts(keys.map(emptyDraft));
      void door.post('secret', body);
      return;
    }
    if (request.kind === 'SECRET') {
      const body: SecretBody = draft.savedId
        ? { savedSecretId: draft.savedId }
        : { value: draft.value, ...(draft.save ? { saveAs: draft.saveAs.trim() } : {}) };
      setDraft(emptyDraft(request.secretSpec));
      void door.post('secret', body);
      return;
    }
    if (request.kind === 'CHANGE') {
      end.mutate({ to: 'apply', body: { maxConcurrent: changeNumber(maxValue)! } });
      return;
    }
    if (request.kind === 'GIT_IDENTITY') {
      end.mutate({ to: 'git-identity', body: { name: gitName.trim(), email: gitEmail.trim() } });
      return;
    }
    if (request.kind === 'PUBLIC_PREVIEW') {
      end.mutate({ to: 'confirm-public-preview', body: {} });
      return;
    }
    const body = request.kind === 'DECISION'
      ? { ...(chosenOption !== null ? { option: chosenOption } : {}), ...(trimmed ? { text: trimmed } : {}) }
      : {};
    end.mutate({ to: 'done', body });
  };

  return (
    <section className="owner-request-card" id={`owner-request-${request.id}`} data-kind={request.kind}>
      <header className="owner-request-head">
        <span className="owner-request-dot" aria-hidden="true" />
        <span className="owner-request-waiting">{waitingOn}</span>
        <span className="owner-request-age">
          {askedText(request, now, t)}{expiry ? ` · ${expiry}` : ''}
        </span>
      </header>
      <div className="owner-request-body">
        {request.kind === 'BROWSER_SIGN_IN' ? <p className="owner-request-eyebrow">{signIn.eyebrow}</p> : null}
        <div className="owner-request-title-row">
          <h3 className="owner-request-title">{ownerRequestDisplayTitle(request, t)}</h3>
          <span className="owner-request-kind">{kindTags(t)[request.kind]}</span>
        </div>
        <RequestWhy request={request} />
        {request.kind === 'CHANGE' && request.changeSpec ? (
          theirs ? (
            <fieldset disabled className="card-not-mine">
              <ChangeSetting spec={request.changeSpec} value={maxValue} onValue={setMaxValue} />
            </fieldset>
          ) : (
            <ChangeSetting spec={request.changeSpec} value={maxValue} onValue={setMaxValue} />
          )
        ) : null}
        {request.kind === 'GIT_IDENTITY' && request.payload ? (
          theirs ? (
            <fieldset disabled className="card-not-mine">
              <GitIdentityForm
                payload={request.payload as GitIdentityPayload}
                name={gitName}
                email={gitEmail}
                onName={setGitName}
                onEmail={setGitEmail}
              />
            </fieldset>
          ) : (
            <GitIdentityForm
              payload={request.payload as GitIdentityPayload}
              name={gitName}
              email={gitEmail}
              onName={setGitName}
              onEmail={setGitEmail}
            />
          )
        ) : null}
        <RequestFacts request={request} runner={runner} />

        {request.kind === 'WIKI_CREATE' ? <WikiCreateFacts request={request} /> : null}
        {request.kind === 'MANUAL_STEP' ? <Steps steps={request.steps ?? []} /> : null}
        {request.kind === 'SECRET' && request.secretSpec ? (
          delivering ? (
            <SecretOnItsWay grant={grant!} runner={runner} expiresAt={request.expiresAt} now={now} />
          ) : removing && keys && grant!.endReason === 'DELIVERY_FAILED' ? (
            // A key that did not reach the runner ends them all; the one it fetched is removed first (board frame 6).
            <Alert
              type="error"
              title={keysDidNotReach(grant!, runner, keys, t)}
              description={keysFailureNote(grant!) + t(
                keys.length === 2 ? 'sessions.ownerRequestEnterBothAgainOnce' : 'sessions.ownerRequestEnterAllAgainOnce',
                { runner },
              )}
            />
          ) : removing ? (
            <div className="owner-request-secret">
              <p className="owner-request-delivery">
                <ClockCircleOutlined aria-hidden="true" /> {grantLine(grant!, runner, now, t, decidedBy)}
              </p>
              <p className="owner-request-notice">
                {t(keys ? 'sessions.ownerRequestReenterKeys' : 'sessions.ownerRequestReenterKey', { runner })}
              </p>
            </div>
          ) : (
            <>
              {failed && keys ? (
                // Above the keys it asks for again, as the board draws frame 6.
                <Alert
                  type="error"
                  title={keysDidNotReach(grant, runner, keys, t)}
                  description={keysFailureNote(grant)
                    + t(keys.length === 2 ? 'sessions.ownerRequestEnterBothAgain' : 'sessions.ownerRequestEnterAllAgain')}
                />
              ) : removalToTell(grant) ? (
                <p className="owner-request-notice">{grantLine(grant!, runner, now, t, decidedBy)}</p>
              ) : null}
              {keys ? (
                theirs ? (
                  <fieldset disabled className="card-not-mine">
                    <SecretKeysEntry keys={keys} runner={runner} drafts={keyDrafts} onDrafts={setKeyDrafts} />
                  </fieldset>
                ) : (
                  <SecretKeysEntry keys={keys} runner={runner} drafts={keyDrafts} onDrafts={setKeyDrafts} />
                )
              ) : (
                theirs ? (
                  <fieldset disabled className="card-not-mine">
                    <SecretEntry spec={request.secretSpec} runner={runner} draft={draft} onDraft={setDraft} />
                  </fieldset>
                ) : (
                  <SecretEntry spec={request.secretSpec} runner={runner} draft={draft} onDraft={setDraft} />
                )
              )}
            </>
          )
        ) : null}
        {request.kind === 'DECISION' ? (
          theirs ? (
            <fieldset disabled className="card-not-mine">
              <div className="owner-request-decision">
                <QuestionOptions
                  name={`owner-request-${request.id}`}
                  options={options}
                  recommendedOption={request.recommendedOption}
                  chosen={chosen}
                  onChoose={setChosen}
                />
                <Textarea
                  className="coordinator-question-free"
                  value={text}
                  maxLength={4000}
                  autoSize={{ minRows: 2, maxRows: 8 }}
                  placeholder={t(options.length === 0
                    ? 'sessions.ownerRequestYourAnswer'
                    : chosenOption !== null ? 'sessions.ownerRequestAddNote' : 'sessions.ownerRequestOwnAnswer')}
                  onChange={(event) => setText(event.target.value)}
                />
              </div>
            </fieldset>
          ) : (
            <div className="owner-request-decision">
              <QuestionOptions
                name={`owner-request-${request.id}`}
                options={options}
                recommendedOption={request.recommendedOption}
                chosen={chosen}
                onChoose={setChosen}
              />
              <Textarea
                className="coordinator-question-free"
                value={text}
                maxLength={4000}
                autoSize={{ minRows: 2, maxRows: 8 }}
                placeholder={t(options.length === 0
                  ? 'sessions.ownerRequestYourAnswer'
                  : chosenOption !== null ? 'sessions.ownerRequestAddNote' : 'sessions.ownerRequestOwnAnswer')}
                onChange={(event) => setText(event.target.value)}
              />
            </div>
          )
        ) : null}
        {request.verifyHint ? <p className="owner-request-hint">{t('sessions.ownerRequestHowToCheck', { hint: request.verifyHint })}</p> : null}
        {translated.foot}

        {failed && !keys ? (
          <Alert
            type="error"
            title={t('sessions.ownerRequestKeyDidNotReach', { runner })}
            description={grant.removalNote ?? t('sessions.ownerRequestEnterItAgain')}
          />
        ) : null}
        {end.isError && answerRefusedUntranslated(end.error) && end.variables && end.variables.to !== 'create-wiki' && end.variables.to !== 'apply' && end.variables.to !== 'git-identity' ? (
          <RefusedAnswerFoot
            error={end.error}
            resend={(sendAsWritten) => {
              const ending = end.variables!;
              return end.mutateAsync(
                sendAsWritten ? ({ ...ending, body: { ...ending.body, sendAsWritten: true } } as Ending) : ending,
              );
            }}
          />
        ) : end.isError || door.failure ? (
          <Alert type="error" title={t('sessions.ownerRequestNotRecorded')} description={door.failure ?? (end.error as Error).message} />
        ) : null}

        {request.kind === 'WIKI_CREATE' ? (
          <CardActions className="owner-request-actions">
            <CardActionButton
              tone="primary"
              disabled={end.isPending || closed}
              onClick={() => end.mutate({ to: 'create-wiki', body: {} })}
            >
              {primaryLabel('WIKI_CREATE', t)}
            </CardActionButton>
            <CardActionButton disabled={end.isPending || closed} onClick={() => setChanging(true)}>
              {t('sessions.ownerRequestWikiChangeSettings')}
            </CardActionButton>
            {onChat && !closed ? (
              <CardActionButton onClick={() => onChat(request)}>{t('sessions.ownerRequestChat')}</CardActionButton>
            ) : null}
            <button
              type="button"
              className="owner-request-link owner-request-not-here"
              disabled={end.isPending || closed}
              onClick={() => end.mutate({ to: 'decline', body: { reason: request.repoUrlNorm ? WIKI_CREATE_NOT_HERE : englishTranslator.t('sessions.ownerRequestWikiNotThisWorkspace') } })}
            >
              {t(request.repoUrlNorm ? 'sessions.ownerRequestWikiNotHere' : 'sessions.ownerRequestWikiNotThisWorkspace')}
            </button>
            {changing ? <WikiCreateDialog workspaceId={request.workspaceId ?? null} onClose={() => setChanging(false)} /> : null}
          </CardActions>
        ) : request.kind === 'BROWSER_SIGN_IN' ? (
          // Open browser does not answer the card. I'm signed in does, here or on the browser tab's banner: the agent's
          // waiting call reads DONE as SIGNED_IN.
          <CardActions className="owner-request-actions">
            <CardActionButton
              tone="primary"
              disabled={!request.browserRunnerId || closed}
              onClick={() => openRunnerBrowserTab(request.browserRunnerId!, true)}
            >
              {primaryLabel('BROWSER_SIGN_IN', t)}
            </CardActionButton>
            <CardActionButton disabled={end.isPending || closed} onClick={() => end.mutate({ to: 'done', body: {} })}>
              {signIn.imSignedIn}
            </CardActionButton>
            <CardActionButton
              disabled={end.isPending || closed}
              onClick={() => end.mutate({ to: 'decline', body: { reason: BROWSER_SIGN_IN_COPY.notNow } })}
            >
              {signIn.notNow}
            </CardActionButton>
          </CardActions>
        ) : declining ? (
          <div className="owner-request-decline">
            <Textarea
              value={reason}
              maxLength={2000}
              autoSize={{ minRows: 2, maxRows: 6 }}
              placeholder={t('sessions.ownerRequestDeclinePrompt')}
              aria-label={t('sessions.ownerRequestDeclineReasonLabel')}
              onChange={(event) => setReason(event.target.value)}
            />
            <CardActions className="owner-request-actions">
              <CardActionButton
                tone="primary"
                disabled={!reason.trim() || end.isPending || closed}
                onClick={() => end.mutate({ to: 'decline', body: { reason: reason.trim() } })}
              >
                {t('sessions.ownerRequestDecline')}
              </CardActionButton>
              <CardActionButton onClick={() => setDeclining(false)}>{t('sessions.ownerRequestKeepIt')}</CardActionButton>
            </CardActions>
          </div>
        ) : (
          <CardActions className="owner-request-actions">
            {delivering ? (
              <CardActionButton disabled={door.busy} onClick={() => void door.post('secret/cancel')}>
                {t('sessions.ownerRequestCancel')}
              </CardActionButton>
            ) : (
              <CardActionButton
                tone="primary"
                disabled={!ready || end.isPending || door.busy || closed}
                onClick={pressPrimary}
              >
                {keys
                  ? t('sessions.ownerRequestProvideKeys', { count: String(keys.length) })
                  : primaryLabel(request.kind as AgentRequestKind, t)}
              </CardActionButton>
            )}
            {onChat && !closed ? (
              <CardActionButton onClick={() => onChat(request)}>{t('sessions.ownerRequestChat')}</CardActionButton>
            ) : null}
            <button type="button" className="owner-request-link" disabled={closed} onClick={() => setDeclining(true)}>
              {t(request.kind === 'MANUAL_STEP' ? 'sessions.ownerRequestCantDoThis' : 'sessions.ownerRequestDeclineEllipsis')}
            </button>
            <RemindLater request={request} now={now} />
          </CardActions>
        )}

        {request.ifUnanswered ? (
          <p className="owner-request-unanswered">
            <strong>{t('sessions.ownerRequestIfNobodyAnswers')}</strong> {request.ifUnanswered}
          </p>
        ) : null}
      </div>
    </section>
  );
}

/** The summary's second line: what came of it. */
function outcomeLine(request: OwnerRequest, runner: string, t: TranslateFn): string {
  const note = request.resolutionNote?.trim();
  if (request.kind === 'BROWSER_SIGN_IN' && request.state === 'DECLINED') return t('sessions.ownerRequestNotNow');
  if (request.state === 'DECLINED') return note ? t('sessions.ownerRequestDeclinedNote', { note }) : t('sessions.ownerRequestDeclined');
  if (request.state === 'EXPIRED') return t('sessions.ownerRequestExpiredUnanswered');
  if (request.state === 'WITHDRAWN') return note ? t('sessions.ownerRequestWithdrawnNote', { note }) : t('sessions.ownerRequestWithdrawn');
  const keys = multiSecretKeys(request) ?? (request.kind === 'SECRET' && request.secretSpec ? [request.secretSpec] : null);
  if (keys) return t('sessions.ownerRequestDelivered', { runner, targets: keysTargets(keys, t) });
  if (request.kind === 'DECISION') {
    const option = request.answer?.option;
    const label = option === undefined ? undefined : request.options?.[option]?.label;
    const said = request.answer?.text?.trim();
    if (label) return said ? t('sessions.ownerRequestAnsweredWith', { option: label, text: said }) : label;
    return said ? t('sessions.ownerRequestQuoted', { text: said }) : t('sessions.ownerRequestAnswered');
  }
  if (request.kind === 'CHANGE' && request.changeSpec) {
    const { applied, actualBefore } = request.answer ?? {};
    const spec = request.changeSpec;
    return changeCopy(t).applied(runner, actualBefore ?? spec.before, applied ?? spec.requested, spec.requested);
  }
  if (request.kind === 'BROWSER_SIGN_IN') return browserSignInCopy(t).signedIn(request.browserSite ?? '');
  if (request.kind === 'WIKI_CREATE') {
    return request.answer?.name
      ? t('sessions.ownerRequestWikiCreatedNamed', { name: request.answer.name })
      : t('sessions.ownerRequestWikiCreated');
  }
  if (request.kind === 'PUBLIC_PREVIEW') return t('sessions.ownerRequestPublicPreviewApproved');
  if (request.kind === 'GIT_IDENTITY') {
    return request.answer?.name && request.answer.email
      ? gitIdentityCopy(t).saved(request.answer.name, request.answer.email)
      : t('sessions.ownerRequestSaved');
  }
  return t(request.kind === 'CONFIRM' ? 'sessions.ownerRequestConfirmed' : 'sessions.ownerRequestMarkedDone');
}

const GRANT_ENDINGS = {
  TASK_ENDED: 'sessions.ownerRequestGrantTaskEnded',
  SESSION_ENDED: 'sessions.ownerRequestGrantSessionEnded',
  EXPIRED: 'sessions.ownerRequestGrantExpired',
  WITHDRAWN: 'sessions.ownerRequestGrantWithdrawn',
  REVOKED: 'sessions.ownerRequestGrantRevoked',
  MOVED: 'sessions.ownerRequestGrantMoved',
  RUNNER_DELETED: 'sessions.ownerRequestGrantRunnerDeleted',
  KEY_UNREADABLE: 'sessions.ownerRequestGrantKeyUnreadable',
  DELIVERY_FAILED: 'sessions.ownerRequestGrantDeliveryFailed',
} as const;

/**
 * A removal the card must state on any request, not only a DONE one (design §6.1, §6.3, §6.4): one still pending, one
 * that ended without the runner ever confirming it (its runner was deleted after it fetched the key), and one the
 * runner confirmed with a note — a file it could not delete, or another file now standing at the path. A failed
 * delivery has an alert of its own on a pending card.
 */
function removalToTell(grant: OwnerRequestSecretGrant | null | undefined): boolean {
  if (!grant) return false;
  if (grant.state === 'REMOVING') return true;
  if (grant.state !== 'REMOVED' || grant.endReason === 'DELIVERY_FAILED') return false;
  return grant.endReason === 'RUNNER_DELETED' || Boolean(grant.removalNote?.trim());
}

/** Where a delivered key stands now (design §6): in, being removed, or gone and why. */
function grantLine(grant: OwnerRequestSecretGrant, runner: string, now: number, t: TranslateFn, decidedBy: DecidedBy): string | null {
  const at = (iso: string) => decisionReceiptTime(iso, new Date(now));
  if (grant.state === 'ACTIVE') {
    return t((grant.keyCount ?? 1) > 1 ? 'sessions.ownerRequestGrantKeysIn' : 'sessions.ownerRequestGrantKeyIn', { time: at(grant.expiresAt) });
  }
  if (grant.state === 'REMOVING') {
    return !grant.runnerOnline && grant.runnerLastSeenAt
      ? t('sessions.ownerRequestRemovalPendingOffline', { runner, time: at(grant.runnerLastSeenAt) })
      : t('sessions.ownerRequestRemovalPending', { runner });
  }
  if (grant.state === 'REMOVED') {
    // The server's own unconfirmed-removal note says it all; a runner's note follows the reason.
    if (/^Removal unconfirmed/.test(grant.removalNote ?? '')) return grant.removalNote!;
    // The grant keeps nobody's name: a team says a member revoked it.
    const member = grant.endReason === 'REVOKED' ? decidedBy(null) : null;
    const reason = member ? t('sessions.ownerRequestGrantRevokedByMember', { name: member }) : t((grant.endReason && GRANT_ENDINGS[grant.endReason as keyof typeof GRANT_ENDINGS]) || 'sessions.ownerRequestGrantRemoved');
    return grant.removalNote ? t('sessions.ownerRequestGrantRemovedNote', { reason, note: grant.removalNote }) : reason;
  }
  return null;
}

const ENDING_ICON: Readonly<Record<string, ReactNode>> = {
  DONE: <CheckCircleFilled />,
  DECLINED: <CloseCircleFilled />,
  EXPIRED: <ClockCircleOutlined />,
  WITHDRAWN: <RollbackOutlined />,
};

/** A request that has ended, as one row: how, who, when, and from which device. */
export function OwnerRequestResolved({ request, now = Date.now() }: { request: OwnerRequest; now?: number }): JSX.Element {
  if (request.kind === 'SETTINGS_CHANGE' && (request.state === 'DONE' || request.state === 'DECLINED')) {
    return <SettingsChangeFolded request={request} />;
  }
  if (request.kind === 'PROJECT_REOPEN' && (request.state === 'DONE' || request.state === 'DECLINED')) {
    return <ProjectReopenFolded request={request} now={now} />;
  }
  return <AgentRequestResolved request={request} now={now} />;
}

/**
 * Where the turn telling the asking session each of its requests ended stands, by request id (WorkspaceView
 * `resolutionTurns`). Nobody typed that turn, so it is not drawn in the tray: its request's card says it, on the
 * line under who ended it (docs/mocks/owner-request-ended-turn, option A, with Send now). Empty where nothing knows.
 */
export const ResolutionTurnsCtx = createContext<ReadonlyMap<string, ResolutionTurnProgress>>(new Map());

/** The card's line for that turn: waiting (and Send now while a turn runs that can take it), sent in, or read. */
function ResolutionProgressLine({ progress, now }: { progress: ResolutionTurnProgress; now: number }): JSX.Element {
  const copy = resolutionProgressCopy(useLocale().t);
  if (progress.stage === 'read') {
    return <span>{progress.at ? `${copy.read} · ${decisionReceiptTime(progress.at, new Date(now))}` : copy.read}</span>;
  }
  if (progress.stage === 'steered') return <span>{copy.steered}</span>;
  return (
    <span>
      {copy.queued}
      {progress.sending ? <>{' · '}{copy.sending}</> : null}
      {progress.sendNow ? (
        <>
          {' · '}
          <Tooltip content={copy.sendNowTip} align="end">
            <button type="button" className="owner-request-send-now" onClick={progress.sendNow}>{copy.sendNow}</button>
          </Tooltip>
        </>
      ) : null}
    </span>
  );
}

function AgentRequestResolved({ request: given, now }: { request: OwnerRequest; now: number }): JSX.Element {
  const { t } = useLocale();
  const decidedBy = useDecidedBy();
  const door = useSecretDoor(given);
  const request = door.current;
  // A delivered key's whole story on a DONE request; on any other ending, only a removal the owner must be told of —
  // pending, or never to be confirmed (§2, §6.1, §6.4) — so the card never implies gone while a copy may remain.
  const held = request.kind === 'SECRET' ? request.secretGrant : null;
  const grant = held && (request.state === 'DONE' || removalToTell(held)) ? held : null;
  const runner = useRunnerName(request.kind === 'SECRET' ? request.secretSpec?.runnerId : request.kind === 'CHANGE' ? request.changeSpec?.runnerId : undefined);
  const when = request.resolvedAt ? decisionReceiptTime(request.resolvedAt, new Date(now)) : null;
  const by = [endedBy(request, t, decidedBy), when].filter(Boolean).join(' · ');
  const device = deviceLabel(request.resolvedClient, t);
  const via = device ? t('sessions.ownerRequestVia', { device }) : null;
  const progress = useContext(ResolutionTurnsCtx).get(request.id);
  return (
    <div className={`owner-request-resolved is-${request.state.toLowerCase()}`} id={`owner-request-${request.id}`}>
      <span className="owner-request-resolved-icon" aria-hidden="true">{ENDING_ICON[request.state]}</span>
      <span className="owner-request-resolved-text">
        <span className="owner-request-resolved-title">{ownerRequestDisplayTitle(request, t)}</span>
        <span className="owner-request-resolved-outcome">{outcomeLine(request, runner, t)}</span>
        {grant ? <span className="owner-request-resolved-outcome">{grantLine(grant, runner, now, t, decidedBy)}</span> : null}
        {door.failure ? <span className="owner-request-resolved-error">{door.failure}</span> : null}
      </span>
      {grant?.state === 'ACTIVE' ? (
        <button type="button" className="owner-request-link" disabled={door.busy} onClick={() => void door.post('secret/revoke')}>
          {t('sessions.ownerRequestRevoke')}
        </button>
      ) : null}
      <span className="owner-request-resolved-by">
        {/* With the turn's progress under it, the device moves into the tip, so the column stays two lines. */}
        {progress && via ? <Tooltip content={via} align="end"><span>{by}</span></Tooltip> : <span>{by}</span>}
        {progress ? <ResolutionProgressLine progress={progress} now={now} /> : via ? <span>{via}</span> : null}
      </span>
      <OwnerRequestDetails><RequestAsked request={request} runner={runner} /></OwnerRequestDetails>
    </div>
  );
}

/** A request put off with Remind me later, folded in the conversation until it comes back. */
function SnoozedRequest({ request, until, now }: { request: OwnerRequest; until: number; now: number }): JSX.Element {
  const { t } = useLocale();
  return (
    <div className="owner-request-snoozed" id={`owner-request-${request.id}`}>
      <ClockCircleOutlined aria-hidden="true" />
      <span className="owner-request-snoozed-title">{ownerRequestDisplayTitle(request, t)}</span>
      <span className="owner-request-age">{t('sessions.ownerRequestReminder', { time: decisionReceiptTime(new Date(until).toISOString(), new Date(now)) })}</span>
      <button type="button" className="owner-request-link" onClick={() => wakeRequest(request.id)}>{t('sessions.ownerRequestShowNow')}</button>
    </div>
  );
}

/** One request where a conversation draws it: whole, folded for later, or as its summary. */
function ConversationRequest({ request, onChat }: { request: OwnerRequest; onChat?: ChatAbout }): JSX.Element {
  // A transcript only draws the requests its own session filed, so the card never names that session as the asker.
  const snoozes = useSnoozes();
  const now = Date.now();
  if (request.state !== 'PENDING') return <OwnerRequestResolved request={request} now={now} />;
  const until = snoozes[request.id] ?? 0;
  if (until > now) return <SnoozedRequest request={request} until={until} now={now} />;
  return <OwnerRequestCard request={request} now={now} onChat={onChat} viewedFromSessionId={request.askedBySessionId} />;
}

/**
 * This session's requests as transcript inserts, each where it was filed. Pending ones come from
 * their own read as well, so one older than the newest 200 of every state is still drawn.
 */
export function useSessionOwnerRequestInserts(
  sessionId: string | null | undefined,
  placement: TimelinePlacementInput,
  onChat?: ChatAbout,
): TranscriptInsert[] {
  const open = useQuery({ ...ownerRequestsQuery('open'), enabled: Boolean(sessionId) });
  const all = useQuery({ ...ownerRequestsQuery('all'), enabled: Boolean(sessionId) });
  // In a shared conversation the cards of whoever is in charge of it are drawn too, with their buttons off.
  const team = useTeam();
  const theirs = useQuery({ ...ownerRequestsQuery('open', 'team'), enabled: Boolean(sessionId) && !!team });
  return useMemo(() => {
    if (!sessionId) return [];
    const byId = new Map<string, OwnerRequest>();
    for (const request of [...(all.data?.requests ?? []), ...(theirs.data?.requests ?? []), ...(open.data?.requests ?? [])]) {
      if (sameResourceId(request.askedBySessionId, sessionId)) byId.set(request.id, request);
    }
    // Oldest first — the read is newest first — so two filed between the same two events read in the order they were asked.
    const asked = [...byId.values()].sort((x, y) => Date.parse(x.createdAt) - Date.parse(y.createdAt));
    return asked.flatMap((request) => {
      const live = request.state === 'PENDING';
      const anchor = placeTimelineMarker(
        placement,
        'owner_request',
        request.id,
        { at: request.createdAt, historical: false, live },
      );
      return anchor === null
        ? []
        : [{
            anchor,
            moment: request.createdAt,
            live,
            key: `owner-request:${request.id}`,
            needsReader: live,
            element: <ConversationRequest request={request} onChat={onChat} />,
          }];
    });
  }, [sessionId, placement, open.data, all.data, theirs.data, onChat]);
}

/** One of this session's requests still waiting on its card, for the pinned strip to point at. */
export interface OwnerRequestPointer {
  id: string;
  /** The card's own title. */
  title: string;
  ageSeconds: number | null;
  createdAt?: string;
}

/**
 * The pending requests whose full card this conversation draws (`useSessionOwnerRequestInserts`),
 * oldest first: a snoozed one is drawn as a line and an ended one as its summary, so neither is a
 * card to go to (docs/mocks/owner-request-strip-jump). Same reads, so the strip and the cards agree.
 */
export function useSessionOwnerRequestPointers(sessionId: string | null | undefined): OwnerRequestPointer[] {
  const open = useQuery({ ...ownerRequestsQuery('open'), enabled: Boolean(sessionId) });
  const snoozes = useSnoozes();
  const { t } = useLocale();
  return useMemo(() => {
    if (!sessionId) return [];
    const now = Date.now();
    return (open.data?.requests ?? [])
      .filter((request) => sameResourceId(request.askedBySessionId, sessionId)
        && request.state === 'PENDING'
        && answersToMe(request)
        && !((snoozes[request.id] ?? 0) > now)
        && Number.isFinite(Date.parse(request.createdAt)))
      .sort((x, y) => Date.parse(x.createdAt) - Date.parse(y.createdAt))
      .map((request) => ({
        id: request.id,
        title: ownerRequestDisplayTitle(request, t),
        ageSeconds: Math.max(0, Math.floor((now - Date.parse(request.createdAt)) / 1000)),
        createdAt: request.createdAt,
      }));
  }, [sessionId, open.data, snoozes, t]);
}

/** On a task a pending request holds up, wherever a task is listed or opened. */
export function WaitingOnYouTaskBadge({ taskId }: { taskId: string }): JSX.Element | null {
  const { t } = useLocale();
  const held = useQuery({
    ...ownerRequestsQuery('open'),
    select: (data) => isTaskHeld(data.requests.filter(answersToMe), taskId),
  });
  return held.data ? <span className="owner-request-task-badge">{t('sessions.ownerRequestWaitingOnYou')}</span> : null;
}
