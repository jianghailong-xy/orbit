import { useEffect, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';

import { ApiError, api } from '../api';
import { Button } from '../components/ui/Button';
import { Result } from '../components/ui/Result';
import { Spinner } from '../components/ui/Spinner';
import { ACCOUNT_HEADER, accountsNow, currentAccount, roleAtLeast } from '../lib/accounts';
import { useLocale } from '../lib/locale';

/** Only the server-issued callback on the requested preview host may receive this browser's one-time code. */
export function checkedPreviewAuthorizationUrl(value: unknown, host: string): string | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    const expectedHost = host.trim().toLowerCase().replace(/\.$/, '');
    if (url.protocol !== 'https:' || url.hostname !== expectedHost || (url.port !== '' && url.port !== '443')) return null;
    if (url.username || url.password || url.pathname !== '/.orbit/auth') return null;
    if (!url.searchParams.get('code') || !url.searchParams.get('state')) return null;
    return url.toString();
  } catch {
    return null;
  }
}

/** /preview/open: exchange Orbit's local bearer login for the preview origin's one-time, nonce-bound callback. */
export function PreviewOpenPage() {
  const { t } = useLocale();
  const [params] = useSearchParams();
  const host = params.get('host') ?? '';
  const state = params.get('state') ?? '';
  const valid = host !== '' && state !== '';
  const accountId = currentAccount()?.id ?? null;
  const grant = useQuery({
    queryKey: ['preview-open', accountId, host, state] as const,
    queryFn: async () => {
      try {
        return await api<{ authorizationUrl: string }>('/previews/grant', { method: 'POST', body: { host, state } });
      } catch (err) {
        if (!(err instanceof ApiError) || err.status !== 404) throw err;
        const candidates = (accountsNow() ?? []).filter(
          (account) => account.id !== accountId && (account.kind === 'PERSONAL' || roleAtLeast(account.role, 'ADMIN')),
        );
        for (const candidate of candidates) {
          try {
            return await api<{ authorizationUrl: string }>('/previews/grant', {
              method: 'POST',
              body: { host, state },
              headers: { [ACCOUNT_HEADER]: candidate.id },
            });
          } catch (retryErr) {
            if (!(retryErr instanceof ApiError) || retryErr.status !== 404) throw retryErr;
          }
        }
        throw err;
      }
    },
    enabled: valid,
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
  });
  const destination = grant.data ? checkedPreviewAuthorizationUrl(grant.data.authorizationUrl, host) : null;
  const sent = useRef<string | null>(null);
  useEffect(() => {
    if (!destination || sent.current === destination) return;
    sent.current = destination;
    window.location.replace(destination);
  }, [destination]);

  if (!valid || grant.isError || (grant.data && !destination)) {
    const message = !valid
      ? t('settings.previewOpenIncomplete')
      : grant.data && !destination
        ? t('settings.previewOpenInvalidAddress')
        : grant.error instanceof Error ? grant.error.message : t('settings.previewOpenFailed');
    return (
      <Result
        status="warning"
        title={t('settings.previewOpenErrorTitle')}
        subTitle={message}
        extra={
          <Button variant="primary" onClick={() => void grant.refetch()} disabled={!valid}>
            {t('settings.previewOpenTryAgain')}
          </Button>
        }
      />
    );
  }
  return (
    <div role="status" style={{ padding: 48, textAlign: 'center' }}>
      <Spinner aria-busy="true" />
      <h1>{t('settings.previewOpenTitle')}</h1>
      <p>{t('settings.previewOpenConfirming')}</p>
    </div>
  );
}
