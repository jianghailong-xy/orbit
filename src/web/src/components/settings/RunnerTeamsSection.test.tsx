// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { RunnerTeamsAnswer, RunnerTeamView } from '@orbit/shared';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { RunnerTeamsSection } from './RunnerTeamsSection';

/**
 * Teams on a runner's page (docs/mocks/team-accounts, board 8): what the runner does for each team its person is in, and the
 * card that adds it, opens it to the rest of the team and takes it back. Every sentence asserted here came with the answer.
 */

vi.mock('../../api', async (original) => ({ ...(await original<typeof import('../../api')>()), api: vi.fn() }));
const { api, ApiError } = await import('../../api');
const apiMock = vi.mocked(api);

const CARD: RunnerTeamsAnswer['card'] = {
  files: 'files and logins', own: 'only yours', open: 'Open it', openHint: 'every member', takeBack: 'any time',
};
const acme: RunnerTeamView = { id: 'acme', name: 'Acme', addedAt: null, opened: false, line: 'Not added.' };
const lab: RunnerTeamView = { id: 'lab', name: 'Lab', addedAt: '2026-12-23T00:00:00.000Z', opened: false, line: 'Yours only' };

let root: Root | null = null;
let host: HTMLDivElement;
/** What GET answers now, and every change sent. */
let teams: RunnerTeamView[];
let sent: Array<{ method: string; path: string; body?: unknown }>;
let refusal: Error | null;

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
afterAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
  apiMock.mockReset();
});

const settle = async () => {
  for (let i = 0; i < 5; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
};

async function mount(rows: RunnerTeamView[]) {
  teams = rows;
  sent = [];
  refusal = null;
  apiMock.mockImplementation(async (path: string, options?: { method?: string; body?: unknown }) => {
    if (!options?.method) return { teams, card: CARD };
    sent.push({ method: options.method, path, ...(options.body !== undefined ? { body: options.body } : {}) });
    if (refusal) throw refusal;
    return {};
  });
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  act(() => root!.render(<QueryClientProvider client={qc}><RunnerTeamsSection runnerId="r1" /></QueryClientProvider>));
  await settle();
}

const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const button = (name: string, within: ParentNode = document.body) => {
  const found = [...within.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent) === name);
  if (!found) throw new Error(`no button named ${name}`);
  return found;
};
const click = async (el: HTMLElement) => {
  await act(async () => el.click());
  await settle();
};
const flip = () => click(dialog()!.querySelector<HTMLElement>('[role="switch"]')!);

describe('Teams on a runner’s page', () => {
  it('is not there for somebody in no team, nor on a runner that is not theirs', async () => {
    await mount([]);
    expect(host.textContent).toBe('');
    apiMock.mockRejectedValue(new ApiError('runner not found', 404));
    act(() => root!.render(<QueryClientProvider client={new QueryClient()}><RunnerTeamsSection runnerId="r2" /></QueryClientProvider>));
    await settle();
    expect(host.textContent).toBe('');
  });

  it('names what the runner does for each team', async () => {
    await mount([acme, lab]);
    expect([...host.querySelectorAll('.settings-row')].map((row) => row.textContent)).toEqual(['AcmeNot added.Add…', 'LabYours onlyChange…']);
    expect(dialog()).toBeNull();
  });

  it('says what adding it means before anything is sent, and adds it for its person alone', async () => {
    await mount([acme]);
    await click(button('Add… Acme'));
    expect(sent).toEqual([]);
    expect(dialog()!.querySelector('h2')?.textContent).toBe('Add to Acme');
    for (const line of [CARD.files, CARD.own, CARD.open, CARD.openHint, CARD.takeBack]) expect(dialog()!.textContent).toContain(line);
    expect([...dialog()!.querySelectorAll('button')].map((b) => b.textContent)).not.toContain('Take back');
    teams = [{ ...acme, addedAt: '2026-12-23T01:00:00.000Z', line: 'Yours only' }];
    await click(button('Add', dialog()!));
    expect(sent).toEqual([{ method: 'PUT', path: '/runners/r1/teams/acme', body: { opened: false } }]);
    expect(host.textContent).toContain('Yours only');
    expect(button('Change… Acme')).toBeTruthy();
  });

  it('opens it to the rest of the team with the second switch, which starts as it is now each time', async () => {
    await mount([lab]);
    await click(button('Change… Lab'));
    expect(button('Save', dialog()!).disabled).toBe(true);
    await flip();
    expect(dialog()!.textContent).not.toContain(CARD.own);
    await click(button('Cancel', dialog()!));
    await click(button('Change… Lab'));
    expect(dialog()!.textContent).toContain(CARD.own);
    await flip();
    await click(button('Save', dialog()!));
    expect(sent).toEqual([{ method: 'PUT', path: '/runners/r1/teams/lab', body: { opened: true } }]);
  });

  it('takes it back from the same card', async () => {
    await mount([lab]);
    await click(button('Change… Lab'));
    await click(button('Take back', dialog()!));
    expect(sent).toEqual([{ method: 'DELETE', path: '/runners/r1/teams/lab' }]);
  });

  it('says a refusal in the card, which stays', async () => {
    await mount([acme]);
    refusal = new ApiError('A Cloud Machine works only for the account it was made for.', 409);
    await click(button('Add… Acme'));
    await click(button('Add', dialog()!));
    expect(dialog()!.querySelector('[role="alert"]')?.textContent).toBe('A Cloud Machine works only for the account it was made for.');
  });
});
