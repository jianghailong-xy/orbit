// @vitest-environment jsdom
import React, { type ReactNode } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { App } from './App';
import { checkedPreviewAuthorizationUrl } from './pages/PreviewOpenPage';

vi.mock('./components/AppShell', async () => {
  const { Outlet } = await import('react-router-dom');
  return {
    AppShell: () => <Outlet />,
    DocView: ({ children }: { children: ReactNode }) => <main>{children}</main>,
    FlushView: ({ children }: { children: ReactNode }) => children,
    BareView: ({ children }: { children: ReactNode }) => children,
  };
});
vi.mock('./lib/webPush', () => ({ resyncWebPush: vi.fn() }));

const HOST = 'p-3000-id.preview.invalid';
const STATE = 'signed-state';
const CALLBACK = `https://${HOST}/.orbit/auth?code=one-time&state=${STATE}`;

let root: Root | null = null;
let container: HTMLDivElement;
let replace: ReturnType<typeof vi.fn>;
let grantCalls: Array<{ method?: string; body: unknown }>;
let grantStatus = 200;
let grantBody: unknown = { authorizationUrl: CALLBACK };

async function settle(): Promise<void> {
  for (let i = 0; i < 8; i += 1) await act(async () => { await new Promise((done) => setTimeout(done, 0)); });
}

async function unmount(): Promise<void> {
  if (!root) return;
  const mounted = root;
  root = null;
  await act(async () => mounted.unmount());
  container.remove();
}

async function visit(signedIn = true, withState = true): Promise<void> {
  await unmount();
  if (signedIn) localStorage.setItem('orbit_token', 'owner-login');
  const path = `/preview/open?host=${encodeURIComponent(HOST)}${withState ? `&state=${STATE}` : ''}`;
  window.history.replaceState(null, '', path);
  container = document.createElement('div');
  document.body.appendChild(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  root = createRoot(container);
  await act(async () => {
    root!.render(
      <React.StrictMode>
        <QueryClientProvider client={client}>
          <BrowserRouter><App /></BrowserRouter>
        </QueryClientProvider>
      </React.StrictMode>,
    );
  });
  await settle();
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  grantCalls = [];
  grantStatus = 200;
  grantBody = { authorizationUrl: CALLBACK };
  replace = vi.fn();
  const real = window.location;
  vi.stubGlobal('location', new Proxy({} as Location, {
    get: (_, key) => key === 'replace' ? replace : (() => {
      const value: unknown = Reflect.get(real, key, real);
      return typeof value === 'function' ? value.bind(real) : value;
    })(),
  }));
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false, media: query, onchange: null,
    addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }));
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    if (url === '/api/previews/grant') {
      grantCalls.push({ method: init.method, body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify(grantBody), { status: grantStatus, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({}), { status: 200, headers: { 'content-type': 'application/json' } });
  }));
});

afterEach(async () => {
  await unmount();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  localStorage.clear();
  window.history.replaceState(null, '', '/');
});

describe('the preview opening page', () => {
  it('posts host and signed state once as the owner and replaces the page with the exact-host HTTPS callback', async () => {
    await visit();
    expect(grantCalls).toEqual([{ method: 'POST', body: { host: HOST, state: STATE } }]);
    expect(replace.mock.calls).toEqual([[CALLBACK]]);
  });

  it('keeps the whole handoff through login when signed out', async () => {
    await visit(false);
    const next = `/preview/open?host=${encodeURIComponent(HOST)}&state=${STATE}`;
    expect(window.location.pathname + window.location.search).toBe(`/login?next=${encodeURIComponent(next)}`);
    expect(grantCalls).toEqual([]);
    expect(replace).not.toHaveBeenCalled();
  });

  it('shows a refusal and never navigates', async () => {
    grantStatus = 404;
    grantBody = { message: 'preview not found' };
    await visit();
    expect(container.textContent).toContain('This preview can’t be opened');
    expect(container.textContent).toContain('preview not found');
    expect(replace).not.toHaveBeenCalled();
  });

  it('refuses an off-origin or non-callback answer from the API', async () => {
    grantBody = { authorizationUrl: `https://evil.invalid/.orbit/auth?code=stolen&state=${STATE}` };
    await visit();
    expect(container.textContent).toContain('invalid preview address');
    expect(replace).not.toHaveBeenCalled();
  });

  it('does not call grant without the signed state', async () => {
    await visit(true, false);
    expect(container.textContent).toContain('This preview link is incomplete');
    expect(grantCalls).toEqual([]);
  });

  it('checks callback protocol, host, path and both handshake parameters', () => {
    expect(checkedPreviewAuthorizationUrl(CALLBACK, HOST)).toBe(CALLBACK);
    for (const bad of [
      CALLBACK.replace('https:', 'http:'), CALLBACK.replace(HOST, `evil.${HOST}`),
      CALLBACK.replace('/.orbit/auth', '/other'), CALLBACK.replace('code=one-time&', ''),
      CALLBACK.replace(`&state=${STATE}`, ''),
    ]) expect(checkedPreviewAuthorizationUrl(bad, HOST)).toBeNull();
  });
});
