// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { MANAGED_RUNNER_COPY, managedRunnerDisplay, type ManagedRunnerStatus } from '@orbit/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MODEL_STEP_COMING, MODEL_STEP_SKIP, MODEL_STEP_STARTING } from '../lib/firstRunModelStep';

/** Managed runners are offered, but this account has no runner yet: there is no free-model trial to read. */

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  api: vi.fn(),
}));
vi.mock('./help/HelpAsk', () => ({ AskConversation: () => null, NewAsk: () => null }));

const { api } = await import('../api');
const apiMock = vi.mocked(api);
const { FirstRunGuide } = await import('./FirstRunGuide');

const fixture = JSON.parse(
  readFileSync(resolve(process.cwd(), '../shared/src/managed-runner-states.fixture.json'), 'utf8'),
) as { states: { name: string; status: ManagedRunnerStatus }[] };
const unmapped = fixture.states.find(({ status }) => status.runnerId === null && status.actions.canEnsure)!.status;

let container: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  apiMock.mockReset();
  apiMock.mockImplementation(async (path) => {
    if (path === '/users/me') return { id: 'user-1', name: 'Ada' };
    throw new Error(`unexpected request: ${path}`);
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <FirstRunGuide managed={{ status: unmapped, display: managedRunnerDisplay(unmapped)! }} runners={[]} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const button = (label: string) => [...container.querySelectorAll('button')].find((b) => b.textContent === label);

describe('first run with no managed runner yet', () => {
  it('step 1 offers Skip for now, and does not say Orbit Cloud is starting', () => {
    const step = container.querySelector('[data-step="model"]')!;
    expect(step.querySelector('[data-variant="coming"]')?.textContent).toContain(MODEL_STEP_COMING);
    expect(button(MODEL_STEP_SKIP)).toBeTruthy();
    expect(step.textContent).not.toContain(MODEL_STEP_STARTING);
    expect(step.textContent).toContain(MANAGED_RUNNER_COPY.detail.setup);
    expect(apiMock.mock.calls.some(([path]) => path.startsWith('/free-model-trial'))).toBe(false);
  });

  it('Skip for now reaches step 2, Create workspace, where Orbit Cloud is set up', async () => {
    await act(async () => button(MODEL_STEP_SKIP)!.click());
    expect(container.querySelector('[data-step="model"]')).toBeNull();
    expect(container.querySelector('li[aria-current="step"]')?.textContent).toBe('2 · A workspace');
    expect(container.querySelector('section[aria-label="Create workspace"]')?.textContent).toContain('Step 2 of 2');
    expect(button(MANAGED_RUNNER_COPY.ensure)).toBeTruthy();
  });
});

describe('the setup-progress styling', () => {
  it('draws the progress list as a row of bars, and leaves the lists in a guide answer below it alone', () => {
    const style = document.createElement('style');
    style.textContent = readFileSync(resolve(process.cwd(), 'src/components/FirstRunGuide.css'), 'utf8');
    document.head.appendChild(style);
    const thread = container.querySelector('.first-run-thread')!;
    // An answer is drawn inside the same thread: its numbered steps and its source list.
    const answer = document.createElement('div');
    answer.className = 'help-ask-pane';
    answer.innerHTML = '<ol><li>Check that the computer is awake.</li></ol><ol class="help-ask-sources"><li>A machine is offline</li></ol>';
    thread.appendChild(answer);
    try {
      const progress = thread.querySelector(':scope > ol')!;
      expect(getComputedStyle(progress).display).toBe('flex');
      expect(getComputedStyle(progress.querySelector('li')!).flexGrow).toBe('1');
      for (const list of answer.querySelectorAll('ol')) {
        expect(getComputedStyle(list).display).not.toBe('flex');
        expect(getComputedStyle(list.querySelector('li')!).flexGrow).not.toBe('1');
      }
    } finally {
      answer.remove();
      style.remove();
    }
  });
});
