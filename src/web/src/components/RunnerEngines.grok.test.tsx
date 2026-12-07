// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RunnerEngineHealth } from '@orbit/shared';
import { MachineEngines } from './RunnerEngines';
import { RunnerSignIn } from './RunnerSignIn';
import { ProviderConnectPage } from '../pages/ProviderConnectPage';
import type { Runner } from './TasksSidePanel';

function makeRunner(engines: RunnerEngineHealth[]): Runner {
  return {
    id: 'runner-grok-1',
    name: 'grok-box',
    online: true,
    capabilities: [],
    engines,
  } as unknown as Runner;
}

const flush = () => act(() => new Promise((r) => setTimeout(r, 0)));

describe('Grok Build UI surfaces', () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()!();
    vi.unstubAllGlobals();
  });

  it('renders Grok Build status and install button in MachineEngines', async () => {
    const sent: Array<{ method: string; path: string; body?: unknown }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        const path = url.replace(/^\/api/, '');
        const method = init?.method ?? 'GET';
        sent.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : undefined });
        return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }),
    );

    const runner = makeRunner([
      { engine: 'claude', installed: true, auth: 'yes', version: '2.1.0' },
      { engine: 'grok', installed: false, auth: 'unknown' },
    ]);

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    cleanups.push(() => {
      act(() => root.unmount());
      container.remove();
    });

    await act(async () => {
      root.render(
        <MemoryRouter>
          <QueryClientProvider client={qc}>
            <MachineEngines
              runner={runner}
              signIn={null}
              onSignIn={() => {}}
              openAccounts={[]}
              onFoldAccounts={() => {}}
            />
          </QueryClientProvider>
        </MemoryRouter>,
      );
    });
    await flush();

    const row = container.querySelector('[data-engine="grok"]');
    expect(row).not.toBeNull();
    expect(row!.querySelector('.re-name')?.textContent).toBe('Grok Build');
    const installBtn = [...row!.querySelectorAll('button')].find((b) => b.textContent === 'Install');
    expect(installBtn).toBeDefined();
    await act(async () => {
      installBtn!.click();
    });
    await flush();
    expect(
      sent.some(
        (r) => r.method === 'POST' && r.path.endsWith('/install') && (r.body as { engine?: string })?.engine === 'grok',
      ),
    ).toBe(true);
  });

  it('renders Sign in to Grok Build in RunnerSignIn', () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(['runner-login', 'runner-grok-1'], {
      status: 'idle',
      engine: null,
      account: null,
      url: null,
      code: null,
      message: null,
      startedAt: null,
      updatedAt: null,
    });
    const html = renderToStaticMarkup(
      <QueryClientProvider client={qc}>
        <RunnerSignIn runnerId="runner-grok-1" engine="grok" />
      </QueryClientProvider>,
    );
    expect(html).toContain('Sign in to Grok Build');
  });

  it('renders xAI preset connect page with Grok Build copy', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify([]), { status: 200, headers: { 'Content-Type': 'application/json' } })),
    );

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    cleanups.push(() => {
      act(() => root.unmount());
      container.remove();
    });

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/settings/providers/new/xai']}>
          <QueryClientProvider client={qc}>
            <Routes>
              <Route path="/settings/providers/new/:slug" element={<ProviderConnectPage />} />
            </Routes>
          </QueryClientProvider>
        </MemoryRouter>,
      );
    });
    await flush();
    await flush();

    const text = container.textContent ?? '';
    expect(text).toContain('xAI');
    expect(text).toContain('Runs on Grok Build');
    const advBtn = container.querySelector('.provider-adv-head') as HTMLElement | null;
    expect(advBtn).not.toBeNull();
    await act(async () => {
      advBtn!.click();
    });
    await flush();
    expect(container.textContent ?? '').toContain('Provided by the Grok Build CLI on each runner');
  });
});
