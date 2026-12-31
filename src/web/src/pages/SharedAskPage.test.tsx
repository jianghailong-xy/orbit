// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SharedAsk } from '../api';
import { SharedLinkPage } from './SharedLinkPage';

/**
 * A link to a conversation with the assistant (`/s/<token>`, kind ASK): its questions, images and answers, read-only.
 * What an answer cites is named and not linked, and the page asks no signed-in door.
 */

vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
const TOKEN = 'nxQG33n2BtxyAMh1D11faZmQKoNUEBfG';
const AT = '2026-12-31T06:00:00.000Z';
let ask: SharedAsk;
let live = true;
let requests: string[];
let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  live = true;
  requests = [];
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    requests.push(url);
    if (live && url.startsWith(`/api/shared/${TOKEN}?`)) {
      return new Response(JSON.stringify({ kind: 'ASK', include: {}, sharedAt: AT, root: ask }));
    }
    if (url.includes('/attachments/')) return new Response(new Blob(['png'], { type: 'image/png' }));
    return new Response('{"message":"shared link not found"}', { status: 404 });
  }));
  URL.createObjectURL = () => 'blob:image';
  URL.revokeObjectURL = () => {};
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

async function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[`/s/${TOKEN}`]}>
          <Routes><Route path="/s/:token" element={<SharedLinkPage />} /></Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  for (let i = 0; i < 8; i += 1) await act(async () => { await vi.advanceTimersByTimeAsync(1); });
}

describe('a shared conversation with the assistant', () => {
  beforeEach(() => { vi.useFakeTimers(); });

  it('shows its questions, images and answers, names what they cite, and asks only the public door', async () => {
    ask = {
      title: 'Why is it offline?',
      working: false,
      messages: [
        { role: 'user', text: 'Why is it offline?', at: AT, attachmentIds: ['img-1'] },
        { role: 'assistant', text: 'It went to sleep [1].\n\nSources:\n[1] [A machine shows Offline](orbit:/help/machines-and-engines/a-machine-shows-offline)', at: AT },
        { role: 'user', text: 'And now?', at: AT },
        { role: 'assistant', text: '', at: AT, failed: true },
      ],
    };
    await mount();
    expect(container.querySelector('h1')!.textContent).toBe('Why is it offline?');
    expect([...container.querySelectorAll('.help-ask-question')].map((q) => q.lastChild!.textContent)).toEqual(['Why is it offline?', 'And now?']);
    expect(container.querySelector('.help-ask-answer-body')!.textContent).toContain('It went to sleep 1.');
    expect(container.querySelector('.help-ask-sources')!.textContent).toBe('1A machine shows Offline');
    expect(container.querySelector('.share-ask')!.querySelector('a, textarea')).toBeNull();
    expect(container.textContent).toContain('This question got no answer.');
    expect(requests).toContain(`/api/shared/${TOKEN}/attachments/img-1`);
    expect(requests.filter((url) => !url.startsWith(`/api/shared/${TOKEN}`))).toEqual([]);
  });

  it('follows an answer being written without counting a view, and says so once the link is turned off', async () => {
    ask = { title: 'Why?', working: true, messages: [{ role: 'user', text: 'Why?', at: AT }] };
    await mount();
    expect(container.textContent).toContain('Looking');
    expect(requests).toHaveLength(1);
    ask = { title: 'Why?', working: false, messages: [...ask.messages, { role: 'assistant', text: 'Because.', at: AT }] };
    await act(async () => { await vi.advanceTimersByTimeAsync(3_100); });
    expect(container.textContent).toContain('Because.');
    expect(requests).toHaveLength(2);
    expect(requests[1]).toContain('preview=1');
    live = false;
    await act(async () => { await vi.advanceTimersByTimeAsync(30_100); });
    expect(container.textContent).toContain('This shared link isn’t available');
  });
});
