// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api';
import type { TaskAccountHold } from '../lib/accountHealth';
import { TaskAccountHoldLine, TaskAccountHoldNote } from './TaskAccountHold';

vi.mock('../api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../api')>()), api: vi.fn() }));
// The stop card's "Connect your own" opens this dialog; what it is opened with is what says it is the same place.
vi.mock('./ConnectModelDialog', () => ({
  ConnectModelDialog: (p: { open: boolean; runnerId: string; machine: string; signInEngines: string[] }) =>
    p.open ? <div data-testid="connect-dialog">{`${p.runnerId}|${p.machine}|${p.signInEngines.join(',')}`}</div> : null,
}));

const stopped = (code: NonNullable<TaskAccountHold['code']>): TaskAccountHold => ({
  kind: 'ORBIT_MODELS_STOPPED', code, reason: `Held by ${code}.`, until: null, accounts: [],
});

let root: Root;
let host: HTMLDivElement;
let client: QueryClient;
let rowPressed: ReturnType<typeof vi.fn>;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.mocked(api).mockImplementation(async (path: string) => {
    if (path === '/workspaces') return [{ id: 'w1', runnerId: 'r2' }];
    if (path === '/runners') {
      return [{ id: 'r1', name: 'first' }, { id: 'r2', name: 'Build Mac', engines: [{ engine: 'codex', installed: true }] }];
    }
    return {};
  });
  client = new QueryClient();
  rowPressed = vi.fn();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); client.clear(); });

async function draw(node: ReactNode) {
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter><div onClick={() => rowPressed()}>{node}</div></MemoryRouter>
      </QueryClientProvider>,
    );
    await new Promise((r) => setTimeout(r, 20));
  });
}

const connect = () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Connect your own');
const places = [
  ['the task page', (hold: TaskAccountHold) => <TaskAccountHoldNote hold={hold} workspaceId="w1" />],
  ['a list or project row', (hold: TaskAccountHold) => <TaskAccountHoldLine hold={hold} workspaceId="w1" />],
] as const;

describe.each(places)('a task held by Orbit\'s free use, on %s', (_name, render) => {
  it.each(['ORBIT_MODELS_CREDIT_NONE', 'ORBIT_MODELS_CREDIT_USED_UP', 'ORBIT_MODELS_CREDIT_ENDED'] as const)(
    '%s offers to connect a model, on the task\'s machine',
    async (code) => {
      await draw(render(stopped(code)));
      expect(host.querySelector('a')).toBeNull();
      expect(host.textContent).not.toContain('Open account');
      expect(host.querySelector('[data-testid="connect-dialog"]')).toBeNull();
      await act(async () => { connect()!.click(); });
      expect(host.querySelector('[data-testid="connect-dialog"]')!.textContent).toBe('r2|Build Mac|codex');
      // The press is its own: it does not also open the row it sits on.
      expect(rowPressed).not.toHaveBeenCalled();
    },
  );

  it.each(['ORBIT_MODELS_CREDIT_HELD', 'ORBIT_MODELS_FREE_DAILY_LIMIT'] as const)(
    '%s ends by itself and offers nothing',
    async (code) => {
      await draw(render(stopped(code)));
      expect(host.textContent).toContain(`Held by ${code}.`);
      expect(host.querySelectorAll('a, button')).toHaveLength(0);
    },
  );

  it('a hold of another kind keeps its link', async () => {
    await draw(render({ kind: 'ACCOUNT_NEEDS_ACTION', reason: 'Waiting for an account.', until: null, accounts: [] }));
    expect(host.querySelector('a')!.getAttribute('href')).toBe('/settings/machines');
    expect(host.querySelector('a')!.textContent).toBe('Open account');
    expect(connect()).toBeUndefined();
  });
});

it('with no machine to sign in on, the action goes to the Add a key page', async () => {
  vi.mocked(api).mockResolvedValue([]);
  await draw(<TaskAccountHoldNote hold={stopped('ORBIT_MODELS_CREDIT_ENDED')} />);
  // The machine list lands after the first draw.
  await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
  expect(host.querySelector('a')!.getAttribute('href')).toBe('/settings/providers/new');
  expect(host.querySelector('a')!.textContent).toBe('Connect your own');
});
