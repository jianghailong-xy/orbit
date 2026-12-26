import { WhyFailure } from '../components/help/HelpLearnMore';
import { sha256 } from '../lib/sha256';
import { CheckOutlined, ClockCircleOutlined, CloseOutlined, CopyOutlined, DesktopOutlined } from '@ant-design/icons';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import {
  ApiError,
  approveDeviceEnrollment,
  clearToken,
  denyDeviceEnrollment,
  getDeviceEnrollment,
  logoutSession,
  type DeviceEnrollment,
} from '../api';
import { SignedOutLanguageSwitcher } from '../components/SignedOutLanguageSwitcher';
import { Alert } from '../components/ui/Alert';
import { Badge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { Spinner } from '../components/ui/Spinner';
import { copyText } from '../lib/clipboard';
import { encodeId } from '../lib/idCodec';
import { renderSegments, useLocale } from '../lib/locale';
import { machineDraftPath } from '../lib/machineSetup';
import { unregisterWebPushOnSignOut } from '../lib/webPush';
import { meQuery } from '../lib/queries';
import { ago } from '../lib/runnerEngines';
import { useToast } from '../lib/toast';
import { OrbitAppIcon } from './LoginPage';

type Decision = 'APPROVED' | 'DENIED';
type Mark = 'pending' | 'approved' | 'denied' | 'expired';

/** What is left of the request's ten minutes, as the page counts it down: `9:41`. */
export function countdown(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** The machine and the account it joins, and a line between them that says how it went. */
function EnrollMark({ mark }: { mark: Mark }) {
  return (
    <div className={`enroll-mark enroll-mark-${mark}`} aria-hidden>
      <span className="login-orbits" />
      <span className="enroll-machine">
        <DesktopOutlined />
      </span>
      <span className="enroll-link">
        {mark !== 'pending' && (
          <span className="enroll-link-badge">
            {mark === 'approved' ? <CheckOutlined /> : mark === 'denied' ? <CloseOutlined /> : <ClockCircleOutlined />}
          </span>
        )}
      </span>
      <OrbitAppIcon />
    </div>
  );
}

/** The login's page — its background, its column — around one state of the request. */
function EnrollShell({ mark, children }: { mark: Mark; children: ReactNode }) {
  return (
    <div className="login-page enroll-page" style={{ position: 'relative' }}>
      <div style={{ position: 'absolute', top: 16, right: 20 }}>
        <SignedOutLanguageSwitcher />
      </div>
      <main className="enroll-form" data-help-error={mark === 'expired' ? 'runner.enrollment-failed' : undefined}>
        <EnrollMark mark={mark} />
        {children}
      </main>
    </div>
  );
}

/**
 * The identity being approved and where it goes: the machine (its hostname only when `--name` chose
 * another name, its labels only when it has some), where the request came from, the account it
 * joins, and how long is left.
 */
export function EnrollmentDetails({
  info,
  account,
  expiresIn,
  onSwitchAccount,
}: {
  info: DeviceEnrollment;
  account?: string;
  expiresIn?: number | null;
  onSwitchAccount?: () => void;
}) {
  const { t } = useLocale();
  return (
    <dl className="enroll-facts">
      <div>
        <dt>{t('auth.enrollMachine')}</dt>
        <dd className="enroll-fact-strong">{info.name}</dd>
      </div>
      {info.hostname && info.hostname !== info.name && (
        <div>
          <dt>{t('auth.enrollHostname')}</dt>
          <dd>{info.hostname}</dd>
        </div>
      )}
      {info.labels.length > 0 && (
        <div>
          <dt>{t('auth.enrollLabels')}</dt>
          <dd>
            {info.labels.map((l) => (
              <Badge key={l}>{l}</Badge>
            ))}
          </dd>
        </div>
      )}
      {info.requesterIp && (
        <div>
          <dt>{t('auth.enrollFrom')}</dt>
          <dd>
            {info.requesterIp}
            {info.sameNetwork && <span className="enroll-fact-ok">{t('auth.enrollSameNetwork')}</span>}
          </dd>
        </div>
      )}
      {account && (
        <div>
          <dt>{t('auth.enrollAccount')}</dt>
          <dd className="enroll-fact-row">
            <span>{account}</span>
            {onSwitchAccount && (
              <button type="button" className="enroll-text-button" onClick={onSwitchAccount}>
                {t('auth.enrollSwitch')}
              </button>
            )}
          </dd>
        </div>
      )}
      {expiresIn != null && (
        <div>
          <dt>{t('auth.enrollExpires')}</dt>
          <dd className={expiresIn < 60_000 ? 'enroll-fact-warning' : undefined}>
            {t('auth.enrollExpiresIn', { time: countdown(expiresIn) })}
          </dd>
        </div>
      )}
    </dl>
  );
}

/**
 * The browser half of `orbit register`, reached via /enroll?code=XXXXX-XXXXX: the machine a terminal
 * asks to add as a runner, approved or denied here. Drawn as the login is, since a person signing in
 * to approve comes straight from it.
 */
export function EnrollPage() {
  const { t, segments } = useLocale();
  const message = useToast();
  const code = new URLSearchParams(window.location.search).get('code') ?? '';
  const { data: me } = useQuery(meQuery());
  const [info, setInfo] = useState<DeviceEnrollment | null>(null);
  const [loading, setLoading] = useState(!!code);
  const [decision, setDecision] = useState<Decision | null>(null);
  const [runnerId, setRunnerId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState<Decision | null>(null);
  // Gone from the server: past its ten minutes, already used, or decided by another account.
  const [gone, setGone] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!code) return;
    getDeviceEnrollment(code)
      .then((found) => {
        setInfo(found);
        if (found.status !== 'PENDING') setDecision(found.status);
        setRunnerId(found.runnerId);
      })
      .catch(() => setGone(true))
      .finally(() => setLoading(false));
  }, [code]);

  const pending = !!info && !decision && !gone;
  useEffect(() => {
    if (!pending) return;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [pending]);

  const expiresIn = info ? Date.parse(info.expiresAt) - now : null;
  const expired = gone || (pending && expiresIn !== null && expiresIn <= 0);

  const decide = async (wanted: Decision) => {
    setSubmitting(wanted);
    try {
      if (wanted === 'APPROVED') setRunnerId((await approveDeviceEnrollment(code)).runnerId);
      else await denyDeviceEnrollment(code);
      setDecision(wanted);
    } catch (e) {
      // Expired, or used up, while the page sat open: say so in place of the request.
      if (e instanceof ApiError && e.status === 404) setGone(true);
      else message.error(wanted === 'APPROVED' ? t('auth.enrollCouldNotRegister') : t('auth.enrollCouldNotDeny'), (e as Error).message);
    } finally {
      setSubmitting(null);
    }
  };

  // Another account: signed out, and back here once signed in — the code lasts its ten minutes.
  const switchAccount = async () => {
    await unregisterWebPushOnSignOut();
    await logoutSession();
    clearToken();
    location.href = `/login?next=${encodeURIComponent('/enroll' + location.search)}`;
  };

  if (loading) {
    return (
      <div className="login-page enroll-page">
        <main className="enroll-form">
          <Spinner />
        </main>
      </div>
    );
  }

  if (!code || expired || !info) {
    // The register code is a credential. Identify the failed enrollment without putting its code in Ask.
    const objectId = code ? Array.from(sha256(new TextEncoder().encode(code)), byte => byte.toString(16).padStart(2, '0')).join('') : null;
    return (
      <EnrollShell mark="expired">
        <h1 className="login-title">{code ? t('auth.enrollLinkExpired') : t('auth.enrollLinkMissingCode')}</h1>
        <p className="login-subtitle">
          {renderSegments(segments(code ? 'auth.enrollExpiredDetail' : 'auth.enrollMissingCodeDetail'), {
            0: (c) => <code>{c}</code>,
          })}
        </p>
        <button
          type="button"
          className="enroll-command"
          aria-label={t('auth.enrollCopyCommand')}
          onClick={() =>
            void copyText('orbit register').then((ok) =>
              ok ? message.success(t('auth.enrollCommandCopied')) : message.error(t('auth.enrollCopyCommandFailed')),
            )
          }
        >
          <span className="enroll-command-prompt">$</span>orbit register
          <CopyOutlined className="enroll-command-copy" />
        </button>
        <a className="enroll-quiet-link" href="/">
          {t('auth.enrollGoToOrbit')}
        </a>
        <a href="/help/machines-and-engines/add-a-machine">{t('common.helpLearnMore')}</a>
        <WhyFailure error="runner.enrollment-failed" object={{ objectKind: 'enrollment', objectId }} />
      </EnrollShell>
    );
  }

  if (decision === 'APPROVED') {
    return (
      <EnrollShell mark="approved">
        <h1 className="login-title">{t('auth.enrollRegisteredTitle')}</h1>
        <p className="login-subtitle">
          {renderSegments(segments('auth.enrollRegisteredDetail', { name: info.name }), {
            0: (c) => <b className="enroll-name">{c}</b>,
          })}
        </p>
        <div className="enroll-next">
          <div className="enroll-next-title">{t('auth.enrollNextTitle')}</div>
          <div className="enroll-next-body">{t('auth.enrollNextBody')}</div>
        </div>
        <div className="enroll-actions">
          <a className="login-submit enroll-submit-link" href={runnerId ? machineDraftPath(runnerId) : '/'}>
            {t('auth.enrollStartSession')}
          </a>
        </div>
        <a className="enroll-quiet-link" href={runnerId ? `/settings/machines/${encodeId(runnerId)}` : '/settings/general'}>
          {t('auth.enrollOpenMachine')}
        </a>
      </EnrollShell>
    );
  }

  if (decision === 'DENIED') {
    return (
      <EnrollShell mark="denied">
        <h1 className="login-title">{t('auth.enrollDeniedTitle')}</h1>
        <p className="login-subtitle">
          {renderSegments(segments('auth.enrollDeniedDetail'), {
            0: (c) => <code>{c}</code>,
          })}
        </p>
        <a className="enroll-quiet-link" href="/">
          {t('auth.enrollGoToOrbit')}
        </a>
      </EnrollShell>
    );
  }

  const conflict = info.nameConflict;
  return (
    <EnrollShell mark="pending">
      <h1 className="login-title">{conflict ? t('auth.enrollReregisterTitle') : t('auth.enrollApproveTitle')}</h1>
      <p className="login-subtitle">
        {renderSegments(segments('auth.enrollPendingSubtitle'), {
          0: (c) => <code>{c}</code>,
        })}
      </p>

      <div className="enroll-code" aria-label={t('auth.enrollVerificationCode')}>
        {info.userCode}
      </div>
      <p className="enroll-code-hint">{t('auth.enrollVerificationCodeHint')}</p>

      <EnrollmentDetails info={info} account={me?.email} expiresIn={expiresIn} onSwitchAccount={() => void switchAccount()} />

      {conflict && (
        <Alert
          type="warning"
          className="enroll-alert"
          title={t('auth.enrollConflictTitle', { name: info.name })}
          description={
            <>
              {info.existingLastSeenAt && t('auth.enrollConflictLastSeen', { ago: ago(info.existingLastSeenAt, now, t) })}
              {renderSegments(segments('auth.enrollConflictDetail', { command: 'orbit register --name <new-name>' }), {
                0: (c) => <code>{c}</code>,
              })}
            </>
          }
        />
      )}

      <div className="enroll-actions">
        <button
          type="button"
          className={`login-submit${conflict ? ' enroll-submit-danger' : ''}`}
          disabled={submitting !== null}
          onClick={() => void decide('APPROVED')}
        >
          {submitting === 'APPROVED' ? t('auth.enrollApproving') : conflict ? t('auth.enrollReregister') : t('auth.enrollApprove')}
        </button>
        <Button
          className="enroll-deny"
          size="large"
          disabled={submitting !== null}
          loading={submitting === 'DENIED'}
          onClick={() => void decide('DENIED')}
        >
          {t('auth.enrollDeny')}
        </Button>
      </div>

      <p className="enroll-note">{t('auth.enrollNote')}</p>
    </EnrollShell>
  );
}
