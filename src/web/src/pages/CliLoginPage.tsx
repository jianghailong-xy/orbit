import { useEffect, useState } from 'react';
import { formatUiDate, type UiLanguage } from '@orbit/shared';
import { approveCliLogin, denyCliLogin, getCliLoginRequest, type CliLoginRequest } from '../api';
import { SignedOutLanguageSwitcher } from '../components/SignedOutLanguageSwitcher';
import { Alert } from '../components/ui/Alert';
import { Badge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { Descriptions } from '../components/ui/Descriptions';
import { Result } from '../components/ui/Result';
import { Spinner } from '../components/ui/Spinner';
import { NEVER_EXPIRES, NEVER_EXPIRES_WARNING, scopeSummary } from '../lib/accessTokens';
import { englishTranslator, renderSegments, useLocale, type Translator } from '../lib/locale';
import { useToast } from '../lib/toast';

const DAY_MS = 24 * 60 * 60 * 1000;

/** How long the token would last, said where it is approved; `now` is when the page reads it. */
export function lifetimeLine(
  expiresInDays: number | null,
  now: number,
  t: Translator['t'] = englishTranslator.t,
  locale: UiLanguage = 'en',
): string {
  if (expiresInDays === null) return NEVER_EXPIRES;
  const date = formatUiDate(new Date(now + expiresInDays * DAY_MS), locale, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
  return t('auth.cliLoginLifetime', { days: expiresInDays, date });
}

/** The token being asked for, and from where: everything a person approves it on. */
export function CliLoginDetails({ request, now }: { request: CliLoginRequest; now: number }) {
  const { t, resolved } = useLocale();
  return (
    <Descriptions
      labelWidth={136}
      style={{ marginBottom: 16 }}
      items={[
        { key: 'name', label: t('auth.cliLoginTokenName'), children: request.name },
        {
          key: 'scopes',
          label: t('auth.cliLoginScopes'),
          children: (
            <>
              <div>{scopeSummary(request.scopes)}</div>
              <div style={{ marginTop: 6 }}>
                {request.scopes.map((scope) => (
                  <Badge key={scope} style={{ marginBottom: 4 }}>
                    {scope}
                  </Badge>
                ))}
              </div>
            </>
          ),
        },
        {
          key: 'expires',
          label: t('auth.cliLoginExpires'),
          children:
            request.expiresInDays === null ? (
              <Badge tone="warning">{NEVER_EXPIRES}</Badge>
            ) : (
              lifetimeLine(request.expiresInDays, now, t, resolved)
            ),
        },
        { key: 'host', label: t('auth.cliLoginRequestedFrom'), children: request.hostname ?? t('auth.cliLoginUnknownHost') },
        { key: 'code', label: t('auth.cliLoginCode'), children: request.userCode },
      ]}
    />
  );
}

type Decision = 'APPROVED' | 'DENIED';

const decisionOf = (status: CliLoginRequest['status']): Decision | null =>
  status === 'DENIED' ? 'DENIED' : status === 'PENDING' ? null : 'APPROVED';

/**
 * The browser half of `orbit login` (docs/personal-access-token-design.md §7.3), reached via
 * /cli-login?code=XXXXX-XXXXX the way `orbit register` reaches /enroll. Signed in, a person sees the
 * token a terminal asks for — its name, scopes and lifetime, and the host asking — and approves or
 * denies it. Approving issues nothing here: the terminal collects the token, issued to this account,
 * the next time it asks, and this page never sees it.
 */
export function CliLoginPage() {
  const { t, segments } = useLocale();
  const message = useToast();
  const code = new URLSearchParams(window.location.search).get('code') ?? '';
  const [request, setRequest] = useState<CliLoginRequest | null>(null);
  const [loading, setLoading] = useState(true);
  const [decision, setDecision] = useState<Decision | null>(null);
  const [submitting, setSubmitting] = useState<Decision | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now] = useState(() => Date.now());

  useEffect(() => {
    if (!code) {
      setError(t('auth.cliLoginMissingCode'));
      setLoading(false);
      return;
    }
    getCliLoginRequest(code)
      .then((found) => {
        setRequest(found);
        setDecision(decisionOf(found.status));
      })
      .catch((e) => setError((e as Error).message))
      .finally(() => setLoading(false));
  }, [code]);

  const decide = async (wanted: Decision) => {
    setSubmitting(wanted);
    try {
      await (wanted === 'APPROVED' ? approveCliLogin(code) : denyCliLogin(code));
      setDecision(wanted);
    } catch (e) {
      message.error(wanted === 'APPROVED' ? t('auth.cliLoginApproveFailed') : t('auth.cliLoginDenyFailed'), (e as Error).message);
    } finally {
      setSubmitting(null);
    }
  };

  return (
    <div style={{ display: 'grid', placeItems: 'center', minHeight: '100vh', background: 'var(--bg-base)', position: 'relative' }}>
      <div style={{ position: 'absolute', top: 16, right: 20 }}>
        <SignedOutLanguageSwitcher />
      </div>
      <Card title={t('auth.cliLoginTitle')} style={{ width: 500 }}>
        {loading ? (
          <div style={{ textAlign: 'center', padding: 24 }}>
            <Spinner />
          </div>
        ) : error ? (
          <Result status="warning" title={t('auth.cliLoginCannotApprove')} subTitle={error} />
        ) : decision === 'APPROVED' ? (
          <Result
            status="success"
            title={t('auth.cliLoginApprovedTitle')}
            subTitle={t('auth.cliLoginApprovedDetail', { name: request?.name ?? '' })}
          />
        ) : decision === 'DENIED' ? (
          <Result
            status="info"
            title={t('auth.cliLoginDeniedTitle')}
            subTitle={t('auth.cliLoginDeniedDetail')}
          />
        ) : (
          request && (
            <>
              <p style={{ marginTop: 0 }}>
                {renderSegments(segments('auth.cliLoginPrompt'), {
                  0: (c) => <code>{c}</code>,
                })}
              </p>
              <CliLoginDetails request={request} now={now} />
              {request.expiresInDays === null && (
                <Alert type="warning" style={{ marginBottom: 16 }} title={NEVER_EXPIRES_WARNING} />
              )}
              {request.nameInUse && (
                <Alert
                  type="error"
                  style={{ marginBottom: 16 }}
                  title={t('auth.cliLoginNameInUseTitle', { name: request.name })}
                  description={renderSegments(segments('auth.cliLoginNameInUseDetail'), {
                    0: (c) => <code>{c}</code>,
                  })}
                />
              )}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 8 }}>
                <Button disabled={submitting !== null} loading={submitting === 'DENIED'} onClick={() => decide('DENIED')}>
                  {t('auth.enrollDeny')}
                </Button>
                <Button
                  variant="primary"
                  disabled={request.nameInUse || submitting !== null}
                  loading={submitting === 'APPROVED'}
                  onClick={() => decide('APPROVED')}
                >
                  {t('auth.enrollApprove')}
                </Button>
              </div>
            </>
          )
        )}
      </Card>
    </div>
  );
}
