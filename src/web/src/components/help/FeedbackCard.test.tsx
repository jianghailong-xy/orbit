// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../api', async (actual) => ({ ...(await actual<typeof import('../../api')>()), api: vi.fn() }));

import { api, type RunEvent } from '../../api';
import { meQuery } from '../../lib/queries';
import { Transcript } from '../Transcript';
import { SessionFeedbackCard } from './FeedbackCard';

const REFERENCE = '[Pasting does nothing](orbit-feedback:fb1)';
const REPORT = {
  id: 'fb1', feedback: 'bug', title: 'Pasting does nothing', status: 'planned', sender: { name: 'Mia Chen', email: 'mia@example.com' },
  images: 1, report: 'What happened\nNothing was pasted.',
};

let root: Root;
let container: HTMLElement;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.mocked(api).mockReset().mockImplementation((async (path: string) =>
    path.includes('/of-session/') ? { report: { id: 'fb1', title: REPORT.title, status: 'planned' } } : REPORT) as typeof api);
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

async function draw(role: string, node: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(meQuery().queryKey, { role } as never);
  await act(async () => {
    root.render(<QueryClientProvider client={client}><MemoryRouter>{node}</MemoryRouter></QueryClientProvider>);
  });
  // An administrator's card asks for the report, after asking which one it is where the message does not say.
  if (role === 'ADMIN') {
    await act(async () => { await vi.waitFor(() => expect(card()?.textContent).toContain('Nothing was pasted.')); });
  } else {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  }
}
const said = (text: string) => <Transcript events={[{ seq: 1, type: 'user', payload: { text } } as RunEvent]} />;
const card = () => container.querySelector('.feedback-start');

describe('the card of the report a session was started from', () => {
  it('stands above the message, with the report and the way to it for an administrator', async () => {
    await draw('ADMIN', said(`Fix it.\n\n${REFERENCE}`));
    for (const words of ['From feedback', 'Planned', 'Pasting does nothing', 'Bug · Mia Chen · 1 screenshot', 'Nothing was pasted.']) {
      expect(card()!.textContent).toContain(words);
    }
    expect(card()!.querySelector('a')!.getAttribute('href')).toBe('/admin/user-feedback/fb1');
    expect(container.querySelector('.chat-user')!.textContent).toBe('Fix it.');
    expect(card()!.compareDocumentPosition(container.querySelector('.chat-user')!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(card()!.querySelector('.tsc-desc.is-folded')).toBeTruthy();
    await act(async () => card()!.querySelector('button')!.click());
    expect(card()!.querySelector('.tsc-desc.is-folded')).toBeNull();
  });

  it('shows anyone else its title alone, and asks for nothing', async () => {
    await draw('USER', said(`Fix it.\n\n${REFERENCE}`));
    expect(card()!.textContent).toBe('✦From feedbackPasting does nothing');
    expect(api).not.toHaveBeenCalled();
  });

  it('is the whole message when nothing was written with it', async () => {
    await draw('ADMIN', said(REFERENCE));
    expect(container.querySelector('.chat-user')).toBeNull();
    expect(card()!.getAttribute('data-seq')).toBe('1');
  });

  it('is found by its session when the message names no report', async () => {
    await draw('ADMIN', <SessionFeedbackCard sessionId="s1" />);
    expect(card()!.textContent).toContain('Nothing was pasted.');
  });
});
