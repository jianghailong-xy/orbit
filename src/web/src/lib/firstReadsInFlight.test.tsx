// @vitest-environment jsdom
import { act } from 'react';
import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { useFirstReadsInFlight } from './firstReadsInFlight';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

let seen: boolean[] = [];
function Probe() {
  seen.push(useFirstReadsInFlight());
  return null;
}
function Reader({ queryKey, read }: { queryKey: string; read: () => Promise<string> }) {
  useQuery({ queryKey: [queryKey], queryFn: read });
  return null;
}

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const render = async (node: ReactNode) => {
  const root = createRoot(document.createElement('div'));
  await act(async () => root.render(node));
};
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

describe('useFirstReadsInFlight', () => {
  it('counts a read something draws from until its first answer comes', async () => {
    seen = [];
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const answer = deferred<string>();
    await render(
      <QueryClientProvider client={client}>
        <Probe />
        <Reader queryKey="cards" read={() => answer.promise} />
      </QueryClientProvider>,
    );
    await settle();
    expect(seen.at(-1)).toBe(true);
    await act(async () => answer.resolve('ok'));
    await settle();
    expect(seen.at(-1)).toBe(false);
  });

  it('does not count a refetch of a read that has an answer, nor a read nothing draws from', async () => {
    seen = [];
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(['cards'], 'cached');
    const refetch = deferred<string>();
    void client.prefetchQuery({ queryKey: ['unobserved'], queryFn: () => new Promise<string>(() => {}) });
    await render(
      <QueryClientProvider client={client}>
        <Probe />
        <Reader queryKey="cards" read={() => refetch.promise} />
      </QueryClientProvider>,
    );
    await settle();
    expect(client.isFetching({ queryKey: ['cards'] })).toBe(1);
    expect(seen.every((inFlight) => !inFlight)).toBe(true);
  });
});
