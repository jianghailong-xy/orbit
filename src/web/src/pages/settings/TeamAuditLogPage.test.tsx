// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { enterAccount, setAccounts, type Account } from '../../lib/accounts';
import { TeamAuditLogPage } from './TeamAuditLogPage';

vi.mock('../../api', async (original) => ({ ...(await original<typeof import('../../api')>()), api: vi.fn() }));
const { api } = await import('../../api');
const apiMock = vi.mocked(api);

const team = (id: string, name: string, role: string) => ({ id, kind: 'TEAM', name, role });
const MINE = { id: 'me', kind: 'PERSONAL', name: 'Ada', role: 'OWNER' };
const entry = (id: string, name: string, text: string) => ({ id, actor: { id: name, name }, category: 'MEMBERS', text, at: '2026-12-24T04:12:00.000Z' });

let container: HTMLDivElement;
let root: Root;
let accounts: unknown[];
/** What a page of a team's log answers, by the team and the entry it starts below. */
let log: Record<string, unknown>;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.body.appendChild(document.createElement('div'));
  apiMock.mockImplementation(async (path, options) =>
    path === '/accounts' ? accounts : log[`${options?.headers?.['x-orbit-account']} ${path}`] ?? Promise.reject(new Error(`no ${path}`)));
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  enterAccount(null);
  setAccounts(null);
  apiMock.mockReset();
});

async function open(at = '/settings/team/audit-log') {
  root = createRoot(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[at]}><TeamAuditLogPage /></MemoryRouter></QueryClientProvider>);
  });
  await vi.waitFor(() => act(async () => expect(container.querySelector('[aria-busy]')).toBeNull()));
}
const lines = () => [...container.querySelectorAll('.team-audit-entry')].map((row) => row.textContent);

it('says who did what, newest first, and loads what is older on asking', async () => {
  accounts = [MINE, team('t1', 'Harbor', 'ADMIN')];
  log = {
    't1 /account/audit-log': { entries: [entry('e2', 'Ada', 'made Mel an admin, who was a member')], nextBefore: 'e2' },
    't1 /account/audit-log?before=e2': { entries: [entry('e1', 'Olive', 'created the team')], nextBefore: null },
  };
  await open();
  expect(container.textContent).toContain('Who changed what in Harbor');
  expect(lines()).toEqual(['Ada made Mel an admin, who was a member']);
  expect(container.querySelector('.settings-row-description')!.textContent).toMatch(/^Members · Dec 2\d, 2026, \d\d:\d\d$/);
  const older = [...container.querySelectorAll('button')].find((button) => button.textContent === 'Load older changes')!;
  await act(async () => older.click());
  await vi.waitFor(() => expect(lines()).toEqual(['Ada made Mel an admin, who was a member', 'Olive created the team']));
  expect(container.querySelector('.team-audit-more')).toBeNull();
});

it('opens the team its address names, among those the reader runs', async () => {
  accounts = [MINE, team('t1', 'Harbor', 'OWNER'), team('t2', 'Pier', 'ADMIN'), team('t3', 'Dock', 'MEMBER')];
  log = { 't2 /account/audit-log': { entries: [entry('e1', 'Olive', 'created the team')], nextBefore: null } };
  await open('/settings/team/audit-log?team=t2');
  expect(container.textContent).toContain('Who changed what in Pier');
  expect(lines()).toEqual(['Olive created the team']);
});

it('asks for no log for somebody who runs no team, and says why there is none', async () => {
  accounts = [MINE, team('t3', 'Dock', 'MEMBER')];
  log = {};
  await open();
  expect(container.textContent).toContain('Only the owners and admins of a team can read its audit log.');
  expect(apiMock.mock.calls.map(([path]) => path)).toEqual(['/accounts']);
});

it('says so when the log cannot be read, and offers to try again', async () => {
  accounts = [MINE, team('t1', 'Harbor', 'OWNER')];
  log = {};
  await open();
  expect(container.querySelector('[role="alert"]')!.textContent).toContain('Couldn’t load the audit log');
});

it('follows the team Settings is open in without offering a switcher to another team', async () => {
  const harbor: Account = { id: 't1', kind: 'TEAM', name: 'Harbor', slug: 'harbor', role: 'OWNER', memberCount: 3, waitingCount: 0 };
  const pier: Account = { id: 't2', kind: 'TEAM', name: 'Pier', slug: 'pier', role: 'ADMIN', memberCount: 2, waitingCount: 0 };
  const dock: Account = { id: 't3', kind: 'TEAM', name: 'Dock', slug: 'dock', role: 'MEMBER', memberCount: 2, waitingCount: 0 };
  accounts = [MINE, harbor, pier, dock];
  log = { 't2 /account/audit-log': { entries: [entry('e1', 'Olive', 'created Pier')], nextBefore: null } };
  setAccounts([
    { id: 'me', kind: 'PERSONAL', name: 'Ada', slug: 'me', role: 'OWNER', memberCount: 1, waitingCount: 0 },
    harbor,
    pier,
    dock,
  ]);
  enterAccount(pier);
  await open();
  expect(container.textContent).toContain('Who changed what in Pier');
  expect(lines()).toEqual(['Olive created Pier']);
  expect(container.querySelector('[aria-label="Team"]')).toBeNull();

  // In a team where the reader is only a member, another team's audit log does not show in its place.
  act(() => root.unmount());
  enterAccount(dock);
  await open();
  expect(container.textContent).toContain('Only the owners and admins of a team can read its audit log.');
});
