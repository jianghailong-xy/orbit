import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  CheckCircleFilled,
  CheckOutlined,
  CopyOutlined,
  ExclamationCircleFilled,
  ExportOutlined,
  LoadingOutlined,
  WarningFilled,
} from '@ant-design/icons';
import { api, ApiError } from '../api';
import { copyText } from '../lib/clipboard';
import {
  codexLoginPath,
  loginLine,
  loginName,
  poolLogins,
  type CodexLogin,
  type CodexLoginAttempt,
  type CodexLoginPoll,
} from '../lib/codexLogin';
import { renderSegments, useLocale, type Translator } from '../lib/locale';
import { formatResetTime, type ProviderPool } from '../lib/providerPools';
import { ownsPool } from '../lib/sharedPools';
import { ProviderTile } from './ProviderGallery';
import { Button, LinkButton } from './ui/Button';
import { Dialog } from './ui/Dialog';
import { Tooltip } from './ui/Tooltip';

/**
 * "Sign in with ChatGPT": the accounts a Codex pool runs on go in by the official codex CLI's device flow,
 * run on the Orbit server (CodexLoginService) — one account per sign-in, as many as the pool's people
 * sign in (migration 0371; its owner alone before that). First what that means — the account runs the
 * sessions of everyone in the pool, its sign-in stays on the server, and only one's own accounts may go
 * in — then the page to open and the one-time code to enter there, while this polls until the person has
 * approved it; then the account, by its email and `…AB12`, never a token, and how many accounts the pool
 * holds now. The same dialog puts
 * an account OpenAI signed out back in.
 *
 * Closing it before the code is approved gives the sign-in up on the server: nothing half-done is left
 * running there.
 */

/** How often the dialog asks whether the code has been approved. */
const POLL_MS = 2000;

type Step =
  | { kind: 'consent' }
  | { kind: 'code'; url: string; code: string; expiresAt: string }
  | { kind: 'done'; account: CodexLogin | null; logins: CodexLogin[] }
  | { kind: 'expired' }
  | { kind: 'failed'; reason: string }
  | { kind: 'dup'; email: string | null };

/** A reason in the server's words, as a sentence of its own. */
const sentence = (reason: string) => {
  const text = reason.trim();
  const capital = text.charAt(0).toUpperCase() + text.slice(1);
  return /[.!?…]$/.test(capital) ? capital : `${capital}.`;
};

/** The step a poll's answer moves the dialog to, or null while it is still waiting on the person. */
function pollStep(poll: CodexLoginPoll, t: Translator['t']): Step | null {
  switch (poll.status) {
    case 'PENDING':
      return null;
    case 'CONFIRMED':
      return { kind: 'done', account: poll.account, logins: poll.logins ?? (poll.account ? [poll.account] : []) };
    case 'EXPIRED':
      return { kind: 'expired' };
    case 'CANCELLED':
      return { kind: 'failed', reason: t('settings.codexSignInReasonCancelled') };
    case 'FAILED':
      return { kind: 'failed', reason: poll.error ?? t('settings.codexSignInReasonCliStopped') };
    default:
      // Nothing in flight here any more (the server restarted, or another tab finished it): an account
      // that is in and running is the sign-in done; anything else has to start again.
      return poll.account?.state === 'ACTIVE'
        ? { kind: 'done', account: poll.account, logins: poll.logins ?? [poll.account] }
        : { kind: 'failed', reason: t('settings.codexSignInReasonNoSignIn') };
  }
}

/** A refusal the dialog has a step of its own for — the same account signed in twice — or null. */
function refusalStep(e: unknown): Step | null {
  if (!(e instanceof ApiError)) return null;
  if (e.code === 'POOL_CODEX_ACCOUNT_DUPLICATE') {
    // The server names the account this sign-in turned out to be in its refusal's own words; an older
    // one names only the pool, and the sentence then reads without the address.
    const email = e.body?.email;
    return { kind: 'dup', email: typeof email === 'string' ? email : null };
  }
  return null;
}

/** How long the copy mark says Copied (the replaced text control's own beat). */
const COPIED_MS = 3000;

/** The one-time code's copy mark: a link-coloured icon button that says what it does on hover, and
 *  turns into a check for a few seconds once the code is on the clipboard. */
function CopyCode({ code }: { code: string }) {
  const { t } = useLocale();
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = () =>
    void copyText(code).then((ok) => {
      if (!ok) return;
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), COPIED_MS);
    });
  const label = copied ? t('settings.codexSignInCopied') : t('settings.codexSignInCopyCode');
  return (
    <Tooltip content={label}>
      <button type="button" className={`cx-code-copy${copied ? ' copied' : ''}`} aria-label={label} onClick={copy}>
        {copied ? <CheckOutlined aria-hidden /> : <CopyOutlined aria-hidden />}
      </button>
    </Tooltip>
  );
}

export function CodexSignInModal({
  pool,
  login = null,
  onClose,
}: {
  /** The pool it adds an account to, or puts one back in. */
  pool: ProviderPool;
  /** The account a sign-in again is for, once OpenAI signed it out; null to add one more. */
  login?: CodexLogin | null;
  onClose: () => void;
}) {
  const { t, segments, resolved } = useLocale();
  const qc = useQueryClient();
  const [step, setStep] = useState<Step>({ kind: 'consent' });
  const [starting, setStarting] = useState(false);
  const held = login;
  const again = held !== null;
  // Whose pool it is, from the view it carries: a pool of one's own (no `shared`) or one the reader is
  // its owner of. The account runs the whole pool's sessions either way (migration 0371).
  const mine = !pool.shared || ownsPool(pool.shared);
  // How many accounts the pool holds now: what the notice says it is adding one to.
  const accounts = poolLogins(pool).length;
  const path = codexLoginPath(pool.id);
  // Whether a sign-in may be running on the server for this dialog: what closing it has to give up.
  const live = useRef(false);
  // The dialog is gone: a start still on its way gives the sign-in it started up rather than show it.
  const closed = useRef(false);

  const start = async () => {
    setStarting(true);
    try {
      const attempt = await api<CodexLoginAttempt>(path, { method: 'POST' });
      if (closed.current) {
        void api(path, { method: 'DELETE' }).catch(() => undefined);
        return;
      }
      live.current = true;
      setStep({ kind: 'code', url: attempt.verificationUrl, code: attempt.userCode, expiresAt: attempt.expiresAt });
    } catch (e) {
      setStep({ kind: 'failed', reason: e instanceof Error && e.message ? e.message : t('common.statusFailed') });
    } finally {
      setStarting(false);
    }
  };

  // While the code is out: ask, every couple of seconds, whether the person approved it.
  const waiting = step.kind === 'code';
  useEffect(() => {
    if (!waiting) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      let next: Step | null = null;
      try {
        next = pollStep(await api<CodexLoginPoll>(path), t);
      } catch (e) {
        // A refusal is an answer; a dropped request is not — ask again.
        next = refusalStep(e);
        if (!next && e instanceof ApiError && e.status === 404) {
          next = { kind: 'failed', reason: t('settings.codexSignInReasonPoolGone') };
        }
      }
      if (stopped) return;
      if (next) {
        live.current = false;
        if (next.kind === 'done') void qc.invalidateQueries({ queryKey: ['providers'] });
        setStep(next);
        return;
      }
      timer = setTimeout(() => void tick(), POLL_MS);
    };
    timer = setTimeout(() => void tick(), POLL_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [waiting, path, qc, t]);

  // Leaving before it was approved gives the sign-in up — the code and the CLI waiting on it with it.
  const close = () => {
    closed.current = true;
    if (live.current) {
      live.current = false;
      void api(path, { method: 'DELETE' }).catch(() => undefined);
    }
    onClose();
  };
  useEffect(
    () => () => {
      closed.current = true;
      if (live.current) void api(path, { method: 'DELETE' }).catch(() => undefined);
    },
    [path],
  );

  const footer =
    step.kind === 'consent' ? (
      // What this step's press is about: the one-time code to enter on OpenAI's page, which is what
      // comes next — not the sign-in itself, which is finished there (03-flows, the notice's press).
      <>
        <Button onClick={close}>{t('common.cancel')}</Button>
        <Button variant="primary" loading={starting} onClick={() => void start()}>
          {t('settings.codexSignInGetCode')}
        </Button>
      </>
    ) : step.kind === 'code' ? (
      <Button onClick={close}>{t('common.cancel')}</Button>
    ) : step.kind === 'done' ? (
      <Button variant="primary" onClick={close}>
        {t('common.done')}
      </Button>
    ) : (
      // Expired, stopped, or the same account signed in twice: the ways out are to close, and to start
      // over — with the same account or, after a duplicate, with a different one.
      <>
        <Button onClick={close}>{t('common.close')}</Button>
        <Button variant="primary" loading={starting} onClick={() => void start()}>
          {step.kind === 'failed' ? t('settings.codexSignInTryAgain') : t('settings.codexSignInNewCode')}
        </Button>
      </>
    );

  // A press on the page behind does not close it: the sign-in happens in another tab, and a stray click on
  // the way back would throw away the code. Cancel and ✕ still do.
  return (
    <Dialog open width={500} className="pool-dialog" title={t('settings.codexSignInTitle')} footer={footer} onClose={close} closeOnOutsideClick={false}>
      {/* Adding one more to a pool that already runs on an account of its own: the notice says what the
          pool runs on now, that everyone in the pool — once it is shared — runs on this account too, and
          what the pool does without it. */}
      {step.kind === 'consent' && !again && accounts > 0 && (
        <div className="pa-consent">
          <div className="pa-lead">
            {renderSegments(segments('settings.codexSignInLeadAnother', { pool: pool.label, count: accounts }), {
              0: (text) => <b>{text}</b>,
            })}
          </div>
          <ul className="pa-facts">
            <li>
              <b>{t('settings.codexSignInAnotherEveryoneLead')}</b>
              {mine
                ? t('settings.codexSignInAnotherEveryoneMineRest', { pool: pool.label })
                : t('settings.codexSignInAnotherEveryoneMemberRest')}
            </li>
            <li>
              <b>{t('settings.codexSignInFactServerLead')}</b>
              {t('settings.codexSignInAnotherServerRest')}
            </li>
            <li>
              <b>{t('settings.codexSignInFactSignOutLead')}</b>
              {t('settings.codexSignInAnotherSignOutRest', { pool: pool.label })}
            </li>
          </ul>
          <div className="pa-risk">
            <WarningFilled />
            <span>
              <b>{t('settings.codexSignInAnotherRiskLead')}</b>
              {t('settings.codexSignInAnotherRiskRest')}
            </span>
          </div>
        </div>
      )}
      {step.kind === 'consent' && (again || accounts === 0) && (
        <div className="pa-consent">
          <div className="pa-lead">
            {again
              ? renderSegments(
                  segments('settings.codexSignInLeadAgain', {
                    account: held?.email ?? t('settings.codexSignInThisAccount'),
                    pool: pool.label,
                  }),
                  { 0: (text) => <b>{text}</b> },
                )
              : renderSegments(segments('settings.codexSignInLeadFirst', { pool: pool.label }), {
                  0: (text) => <b>{text}</b>,
                })}
          </div>
          <ul className="pa-facts">
            <li>
              {mine ? (
                <>
                  <b>{t('settings.codexSignInFactYoursLead')}</b>
                  {t('settings.codexSignInFactYoursRest')}
                </>
              ) : (
                <>
                  <b>{t('settings.codexSignInFactEveryoneThisLead')}</b>
                  {t('settings.codexSignInFactEveryoneThisRest')}
                </>
              )}
            </li>
            <li>
              <b>{t('settings.codexSignInFactServerLead')}</b>
              {t('settings.codexSignInFactServerRest')}
            </li>
            <li>
              <b>{t('settings.codexSignInFactSignOutLead')}</b>
              {t('settings.codexSignInFactSignOutRest')}
            </li>
          </ul>
          <div className="pa-risk">
            <WarningFilled />
            <span>
              <b>{mine ? t('settings.codexSignInRiskMineLead') : t('settings.codexSignInRiskMemberLead')}</b>
              {t('settings.codexSignInRiskRest')}
            </span>
          </div>
        </div>
      )}
      {step.kind === 'code' && (
        <div className="cx-code-step">
          <div className="cx-open">
            <LinkButton variant="primary" icon={<ExportOutlined />} href={step.url} target="_blank" rel="noopener noreferrer">
              {t('settings.codexSignInOpenPage')}
            </LinkButton>
            <a className="cx-url" href={step.url} target="_blank" rel="noopener noreferrer">
              {step.url}
            </a>
          </div>
          <div className="cx-hint">
            {again && held?.email
              ? renderSegments(segments('settings.codexSignInEnterCodeAs', { email: held.email }), {
                  0: (text) => <b>{text}</b>,
                })
              : t('settings.codexSignInEnterCode')}
          </div>
          <div className="cx-code">
            <span className="cx-code-text">{step.code}</span>
            <CopyCode code={step.code} />
          </div>
          <div className="cx-wait">
            <LoadingOutlined /> {t('settings.codexSignInWaiting')}
          </div>
          <div className="cx-expiry">{t('settings.codexSignInExpiry', { time: formatResetTime(step.expiresAt, Date.now(), resolved, t) })}</div>
        </div>
      )}
      {step.kind === 'done' && (
        <div className="pa-added">
          <div className="pa-done">
            <CheckCircleFilled />
            <div>
              <div className="pa-done-t">
                {t('settings.codexSignInDoneTitle', {
                  account: step.account ? loginName(step.account, t) : t('settings.codexSignInYourChatGptAccount'),
                  pool: pool.label,
                })}
              </div>
              <div className="pa-done-s">
                {t('settings.codexSignInDoneDetail', { pool: pool.label, count: step.logins.length })}
              </div>
            </div>
          </div>
          {step.account && (
            <div className="pa-acct">
              <ProviderTile slug="openai" label="ChatGPT" size={28} />
              <div>
                <div className="pa-acct-t">{loginName(step.account, t)}</div>
                <div className="pa-acct-s">
                  {t('settings.codexSignInDoneRow', { line: loginLine(step.account) })}
                </div>
              </div>
            </div>
          )}
        </div>
      )}
      {step.kind === 'expired' && (
        <div className="pa-done pa-dup">
          <ExclamationCircleFilled />
          <div>
            <div className="pa-done-t">{t('settings.codexSignInExpiredTitle')}</div>
            <div className="pa-done-s">{t('settings.codexSignInExpiredDetail')}</div>
          </div>
        </div>
      )}
      {step.kind === 'failed' && (
        <div className="pa-done pa-dup">
          <ExclamationCircleFilled />
          <div>
            <div className="pa-done-t">{t('settings.codexSignInFailedTitle')}</div>
            <div className="pa-done-s">{sentence(step.reason)}</div>
          </div>
        </div>
      )}
      {step.kind === 'dup' && (
        <div className="pa-done pa-dup">
          <ExclamationCircleFilled />
          <div>
            <div className="pa-done-t">{t('settings.codexSignInDupTitle', { pool: pool.label })}</div>
            <div className="pa-done-s">
              {step.email
                ? t('settings.codexSignInDupDetailEmail', { email: step.email })
                : t('settings.codexSignInDupDetailGeneric')}
            </div>
          </div>
        </div>
      )}
    </Dialog>
  );
}
