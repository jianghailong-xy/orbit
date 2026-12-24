import { useEffect, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';

import { api } from '../api';
import { Button } from '../components/ui/Button';
import { Result } from '../components/ui/Result';
import { Spinner } from '../components/ui/Spinner';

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
  const [params] = useSearchParams();
  const host = params.get('host') ?? '';
  const state = params.get('state') ?? '';
  const valid = host !== '' && state !== '';
  const grant = useQuery({
    queryKey: ['preview-open', host, state] as const,
    queryFn: () => api<{ authorizationUrl: string }>('/previews/grant', { method: 'POST', body: { host, state } }),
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
      ? 'This preview link is incomplete. Open the preview again.'
      : grant.data && !destination
        ? 'The server returned an invalid preview address. Open the preview again.'
        : grant.error instanceof Error ? grant.error.message : 'The preview could not be opened.';
    return (
      <Result
        status="warning"
        title="This preview can’t be opened"
        subTitle={message}
        extra={<Button variant="primary" onClick={() => void grant.refetch()} disabled={!valid}>Try again</Button>}
      />
    );
  }
  return (
    <div role="status" style={{ padding: 48, textAlign: 'center' }}>
      <Spinner aria-busy="true" />
      <h1>Opening preview</h1>
      <p>Confirming that you own this preview…</p>
    </div>
  );
}
